const projectUrl = Deno.env.get("SUPABASE_URL") || "";
const publishableKey = Deno.env.get("SUPABASE_PUBLISHABLE_KEY") || Deno.env.get("SUPABASE_ANON_KEY") || "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const pagesOrigin = Deno.env.get("PAGES_ORIGIN") || "https://wutheringwavelongs-cell.github.io";
const roomAwayGraceMs = 60_000;
const games = [
  { id: "tien-len", name: "Tiến lên", subtitle: "Miền Nam", min: 2, max: 4, image: "cards", theme: "red" },
  { id: "xi-dach", name: "Xì dách", subtitle: "21 điểm", min: 2, max: 7, image: "blackjack", theme: "green" },
  { id: "bau-cua", name: "Bầu cua", subtitle: "Lắc xúc xắc", min: 2, max: 12, image: "baucua", theme: "gold" },
  { id: "lo-to", name: "Lô tô", subtitle: "Rút số vui", min: 2, max: 20, image: "loto", theme: "pink" },
  { id: "ma-soi", name: "Ma sói", subtitle: "Đêm làng bí ẩn", min: 6, max: 16, image: "werewolf", theme: "purple" },
];
const gameById = new Map(games.map((item) => [item.id, item]));

function corsHeaders(origin: string | null) {
  const local = origin?.startsWith("http://localhost:") || origin?.startsWith("http://127.0.0.1:");
  const allowed = origin === pagesOrigin || local;
  return {
    "Access-Control-Allow-Origin": allowed && origin ? origin : pagesOrigin,
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

function response(status: number, body: unknown, origin: string | null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(origin), "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function fail(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

function cleanText(value: unknown, maxLength: number): string {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function publicUser(user: Record<string, unknown>) {
  return { id: user.user_id, username: user.username, coins: user.coins, avatar: user.avatar || "", role: user.role };
}

function removeRoomPlayer(room: Record<string, any>, userId: string): boolean {
  const previousCount = room.players.length;
  room.players = room.players.filter((player: Record<string, any>) => player.userId !== userId);
  if (room.players.length === previousCount) return false;
  if (room.players.length === 0) return true;
  if (room.hostId === userId) {
    room.hostId = room.players[0].userId;
    room.currentTurn = room.hostId;
  }
  return false;
}

function pruneAwayPlayers(store: Record<string, any>, now = Date.now()): boolean {
  let changed = false;
  store.rooms = store.rooms.filter((room: Record<string, any>) => {
    for (const player of [...room.players]) {
      if (Number.isFinite(player.awaySince) && now - player.awaySince >= roomAwayGraceMs) {
        removeRoomPlayer(room, player.userId);
        changed = true;
      }
    }
    return room.players.length > 0;
  });
  return changed;
}

function randomInt(max: number): number {
  const value = new Uint32Array(1);
  crypto.getRandomValues(value);
  return value[0] % max;
}

function shuffle<T>(items: T[]): T[] {
  for (let index = items.length - 1; index > 0; index -= 1) {
    const swap = randomInt(index + 1);
    [items[index], items[swap]] = [items[swap], items[index]];
  }
  return items;
}

function makeDeck(): string[] {
  const suits = ["♠", "♥", "♦", "♣"];
  const ranks = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
  return shuffle(suits.flatMap((suit) => ranks.map((rank) => `${rank}${suit}`)));
}

function handScore(hand: string[] = []): number {
  let aces = 0;
  let score = hand.reduce((total, card) => {
    const rank = card.slice(0, -1);
    if (rank === "A") aces += 1;
    return total + (rank === "A" ? 11 : ["J", "Q", "K"].includes(rank) ? 10 : Number(rank));
  }, 0);
  while (score > 21 && aces > 0) {
    score -= 10;
    aces -= 1;
  }
  return score;
}

async function hashText(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function usernameEmail(username: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(username.toLocaleLowerCase("vi")));
  const localPart = Array.from(new Uint8Array(digest).slice(0, 20), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `u-${localPart}@players.tet-vui.invalid`;
}

async function database(path: string, init: RequestInit = {}) {
  const result = await fetch(`${projectUrl}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
  const text = await result.text();
  let data;
  try { data = text ? JSON.parse(text) : null; }
  catch { data = text; }
  if (!result.ok) throw Object.assign(new Error(typeof data === "object" ? data?.message || "Lỗi cơ sở dữ liệu." : "Lỗi cơ sở dữ liệu."), { status: result.status });
  return data;
}

async function authenticate(request: Request) {
  const authorization = request.headers.get("authorization") || "";
  if (!authorization.startsWith("Bearer ")) fail("Vui lòng đăng nhập để tiếp tục.", 401);
  const result = await fetch(`${projectUrl}/auth/v1/user`, {
    headers: { apikey: publishableKey, Authorization: authorization },
  });
  if (!result.ok) fail("Phiên đăng nhập đã hết hạn.", 401);
  const authUser = await result.json();
  const profiles = await database(`game_profiles?user_id=eq.${encodeURIComponent(authUser.id)}&select=*`);
  if (!profiles?.[0]) fail("Không tìm thấy hồ sơ tài khoản.", 401);
  return { authUser, profile: profiles[0] };
}

function safeRoom(room: Record<string, any>, currentUserId: string, users: Record<string, any>[]) {
  const byId = new Map(users.map((user) => [user.user_id, user]));
  return {
    id: room.id,
    gameId: room.gameId,
    name: room.name,
    status: room.status,
    maxPlayers: room.maxPlayers,
    minPlayers: room.minPlayers,
    private: Boolean(room.passwordHash),
    hostId: room.hostId,
    hostName: byId.get(room.hostId)?.username || "Chủ phòng",
    round: room.round,
    players: room.players.map((player: Record<string, any>) => {
      const user = byId.get(player.userId) || { user_id: player.userId, username: "Người chơi", coins: 0 };
      return {
        ...publicUser(user),
        seat: player.seat,
        state: player.state,
        isHost: player.userId === room.hostId,
        role: room.gameId === "ma-soi" && room.status === "playing" && player.userId === currentUserId ? player.role : undefined,
        hand: ["tien-len", "xi-dach"].includes(room.gameId) && room.status === "playing" && player.userId === currentUserId ? player.hand : undefined,
        ticket: room.gameId === "lo-to" && room.status === "playing" && player.userId === currentUserId ? player.ticket : undefined,
        score: player.score,
        hasVoted: room.gameId === "ma-soi" && Boolean(room.votes?.[currentUserId]),
      };
    }),
    center: room.center,
    bets: room.bets,
    votes: room.gameId === "ma-soi" && room.status === "playing" ? undefined : room.votes,
    currentTurn: room.currentTurn,
    notice: room.notice,
    isHost: room.hostId === currentUserId,
    currentPlayerState: room.players.find((player: Record<string, any>) => player.userId === currentUserId)?.state,
  };
}

function startRound(room: Record<string, any>) {
  room.status = "playing";
  room.round += 1;
  room.notice = `Ván ${room.round} bắt đầu!`;
  room.votes = {};
  room.bets = {};
  for (const player of room.players) {
    player.state = "playing";
    player.score = 0;
  }
  if (room.gameId === "tien-len") {
    const deck = makeDeck();
    room.players.forEach((player: Record<string, any>, index: number) => { player.hand = deck.slice(index * 13, (index + 1) * 13).sort(); });
    room.center = { type: "cards", cards: [], message: "Chủ phòng đi trước" };
    room.currentTurn = room.players[0].userId;
  } else if (room.gameId === "xi-dach") {
    room.deck = makeDeck();
    room.center = { type: "cards", cards: [], message: "Chọn rút bài hoặc dằn bài" };
    room.players.forEach((player: Record<string, any>) => { player.hand = [room.deck.pop(), room.deck.pop()]; player.score = handScore(player.hand); });
    room.currentTurn = room.hostId;
  } else if (room.gameId === "bau-cua") {
    room.center = { type: "baucua", results: [], message: "Đặt cửa rồi chờ chủ phòng lắc" };
    room.currentTurn = room.hostId;
  } else if (room.gameId === "lo-to") {
    room.center = { type: "loto", drawn: [], message: "Sẵn sàng nhận số may mắn!" };
    room.players.forEach((player: Record<string, any>) => { player.ticket = shuffle(Array.from({ length: 90 }, (_, index) => index + 1)).slice(0, 15).sort((a: number, b: number) => a - b); });
    room.currentTurn = room.hostId;
  } else {
    const shuffled = shuffle([...room.players]);
    const wolves = Math.max(1, Math.floor(room.players.length / 4));
    shuffled.forEach((player: Record<string, any>, index: number) => { player.role = index < wolves ? "Ma sói" : "Dân làng"; });
    room.center = { type: "werewolf", phase: "Đêm", message: "Trời tối, cả làng nhắm mắt..." };
    room.currentTurn = room.hostId;
  }
}

function advanceTurn(room: Record<string, any>, users: Record<string, any>[]) {
  const active = room.players.filter((player: Record<string, any>) => player.state === "playing");
  const index = active.findIndex((player: Record<string, any>) => player.userId === room.currentTurn);
  const next = active.slice(index + 1).concat(active.slice(0, index + 1)).find((player: Record<string, any>) => player.userId !== room.currentTurn);
  if (next) room.currentTurn = next.userId;
  else {
    room.status = "finished";
    const winner = room.gameId === "xi-dach"
      ? room.players.filter((player: Record<string, any>) => player.state !== "quắc").sort((left: Record<string, any>, right: Record<string, any>) => right.score - left.score)[0]
      : null;
    room.center.message = winner
      ? `${users.find((user) => user.user_id === winner.userId)?.username || "Người chơi"} thắng với ${winner.score} điểm!`
      : "Ván đã kết thúc!";
  }
}

function roomAction(room: Record<string, any>, user: Record<string, any>, body: Record<string, any>, users: Record<string, any>[]) {
  const player = room.players.find((entry: Record<string, any>) => entry.userId === user.user_id);
  if (!player) fail("Bạn không ở trong phòng này.", 403);
  if (body.action === "start") {
    if (room.hostId !== user.user_id) fail("Chỉ chủ phòng mới bắt đầu được.", 403);
    const count = room.players.filter((entry: Record<string, any>) => entry.state === "playing").length;
    if (room.status === "waiting" && count < room.minPlayers) fail(`Cần ít nhất ${room.minPlayers} người để bắt đầu.`);
    if (room.status === "playing" && !["xi-dach", "lo-to"].includes(room.gameId)) fail("Ván đang diễn ra.");
    startRound(room);
    return;
  }
  if (body.action === "next" && room.hostId === user.user_id) {
    if (room.status !== "finished") fail("Ván chưa kết thúc.");
    startRound(room);
    return;
  }
  if (room.status !== "playing") fail("Phòng chưa bắt đầu ván.");
  if (player.state === "waiting-next") fail("Bạn sẽ vào chơi từ ván tiếp theo.");
  if (body.action === "hit" || body.action === "stand") {
    if (room.gameId !== "xi-dach") fail("Hành động này không dành cho trò chơi.");
    if (room.currentTurn !== user.user_id) fail("Chờ đến lượt của bạn nhé.");
    if (body.action === "hit") {
      if (!room.deck?.length) room.deck = makeDeck();
      player.hand.push(room.deck.pop());
      player.score = handScore(player.hand);
    }
    const busted = player.score > 21;
    if (body.action === "stand" || busted) {
      player.state = busted ? "quắc" : "đã dằn";
      room.center = { type: "cards", cards: [], message: busted ? `${user.username} quắc ${player.score} điểm` : `${user.username} đã dằn bài` };
      advanceTurn(room, users);
    } else room.center = { type: "cards", cards: [], message: `${user.username} rút thêm · ${player.score} điểm` };
    room.notice = room.center.message;
    return;
  }
  if (body.action === "play-card" || body.action === "pass") {
    if (room.gameId !== "tien-len") fail("Hành động này không dành cho trò chơi.");
    if (room.currentTurn !== user.user_id) fail("Chờ đến lượt của bạn nhé.");
    if (body.action === "play-card") {
      const card = cleanText(body.card, 4);
      const index = player.hand.indexOf(card);
      if (index < 0) fail("Lá bài không hợp lệ.");
      player.hand.splice(index, 1);
      room.center = { type: "cards", cards: [card], message: `${user.username} đánh một lá` };
      if (!player.hand.length) {
        room.status = "finished";
        room.center.message = `${user.username} đã hết bài và thắng ván!`;
      } else advanceTurn(room, users);
    } else {
      room.center = { type: "cards", cards: room.center.cards || [], message: `${user.username} bỏ lượt` };
      advanceTurn(room, users);
    }
    room.notice = room.center.message;
    return;
  }
  if (body.action === "bet") {
    if (room.gameId !== "bau-cua") fail("Hành động này không dành cho trò chơi.");
    if (!["Bầu", "Cua", "Tôm", "Cá", "Gà", "Nai"].includes(body.choice)) fail("Cửa cược không hợp lệ.");
    room.bets[user.user_id] = body.choice;
    room.notice = `${user.username} đã chọn một cửa.`;
    return;
  }
  if (body.action === "draw") {
    if (room.gameId !== "lo-to") fail("Hành động này không dành cho trò chơi.");
    if (room.hostId !== user.user_id) fail("Chỉ chủ phòng mới gọi số được.", 403);
    const drawn = room.center.drawn || [];
    if (drawn.length >= 90) fail("Đã rút hết số.");
    const remaining = Array.from({ length: 90 }, (_, index) => index + 1).filter((value) => !drawn.includes(value));
    const number = remaining[randomInt(remaining.length)];
    room.center = { ...room.center, drawn: [...drawn, number], message: `Số vừa gọi: ${number}` };
    if (room.center.drawn.length === 90) {
      room.status = "finished";
      room.center.message = "Đã gọi hết 90 số!";
    }
    room.notice = `Số ${number} vừa được gọi!`;
    return;
  }
  if (body.action === "claim") {
    if (room.gameId !== "lo-to") fail("Hành động này không dành cho trò chơi.");
    if (!player.ticket?.every((number: number) => room.center.drawn.includes(number))) fail("Vé của bạn chưa đủ số để báo lô tô.");
    room.status = "finished";
    room.center = { ...room.center, message: `${user.username} đã báo lô tô và thắng ván!` };
    room.notice = room.center.message;
    return;
  }
  if (body.action === "vote") {
    if (room.gameId !== "ma-soi") fail("Hành động này không dành cho trò chơi.");
    if (player.state !== "playing") fail("Người chơi đã bị loại khỏi ván.");
    if (room.votes[user.user_id]) fail("Bạn đã bỏ phiếu trong lượt này.");
    const target = room.players.find((entry: Record<string, any>) => entry.userId === body.target && entry.userId !== user.user_id && entry.state === "playing");
    if (!target) fail("Người chơi được chọn không hợp lệ.");
    room.votes[user.user_id] = target.userId;
    const active = room.players.filter((entry: Record<string, any>) => entry.state === "playing");
    if (active.every((entry: Record<string, any>) => room.votes[entry.userId])) {
      const tally = Object.values(room.votes).reduce((counts: Record<string, number>, id: unknown) => {
        counts[id as string] = (counts[id as string] || 0) + 1;
        return counts;
      }, {});
      const high = Math.max(...Object.values(tally));
      const selected = Object.entries(tally).filter(([, count]) => count === high);
      if (selected.length === 1) {
        const eliminated = room.players.find((entry: Record<string, any>) => entry.userId === selected[0][0]);
        eliminated.state = "bị loại";
        const wolves = room.players.filter((entry: Record<string, any>) => entry.state === "playing" && entry.role === "Ma sói").length;
        const villagers = room.players.filter((entry: Record<string, any>) => entry.state === "playing" && entry.role !== "Ma sói").length;
        room.center = { type: "werewolf", phase: "Kết quả", message: `${users.find((entry) => entry.user_id === eliminated.userId)?.username || "Một người chơi"} bị loại!` };
        if (wolves === 0) {
          room.status = "finished";
          room.center.message = "Dân làng chiến thắng!";
        } else if (wolves >= villagers) {
          room.status = "finished";
          room.center.message = "Ma sói chiến thắng!";
        }
      } else room.center = { type: "werewolf", phase: "Hòa phiếu", message: "Phiếu hòa, chưa ai bị loại." };
      room.votes = {};
      room.round += 1;
      room.notice = room.center.message;
    } else room.notice = `${user.username} đã bỏ phiếu.`;
    return;
  }
  if (body.action === "roll") {
    if (room.gameId !== "bau-cua" || room.hostId !== user.user_id) fail("Chỉ chủ phòng Bầu cua mới lắc được.", 403);
    const faces = ["Bầu", "Cua", "Tôm", "Cá", "Gà", "Nai"];
    const results = Array.from({ length: 3 }, () => faces[randomInt(faces.length)]);
    if (room.center.results?.length) room.round += 1;
    room.center = { type: "baucua", results, message: `Kết quả: ${results.join(" · ")}` };
    room.bets = {};
    room.notice = room.center.message;
    return;
  }
  fail("Hành động không được hỗ trợ.");
}

async function handleApi(path: string, method: string, body: Record<string, any>, user: Record<string, any>, authUser: Record<string, any>, profiles: Record<string, any>[], store: Record<string, any>) {
  const changed = { value: pruneAwayPlayers(store) };
  const result = (status: number, data: unknown, afterCommit?: () => Promise<void>) => ({ status, data, changed: changed.value, afterCommit });
  const admin = () => { if (user.role !== "admin") fail("Bạn không có quyền quản trị.", 403); };

  if (method === "POST" && path === "/api/presence") {
    for (const room of store.rooms) {
      const player = room.players.find((entry: Record<string, any>) => entry.userId === user.user_id);
      if (!player) continue;
      if (body.active === false && !Number.isFinite(player.awaySince)) {
        player.awaySince = Date.now();
        changed.value = true;
      } else if (body.active === true && Number.isFinite(player.awaySince)) {
        delete player.awaySince;
        changed.value = true;
      }
    }
    return result(200, { ok: true });
  }
  if (method === "GET" && path === "/api/me") return result(200, { user: publicUser(user) });
  if (method === "PATCH" && path === "/api/profile") {
    if (typeof body.avatar !== "string" || (body.avatar && !/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(body.avatar))) fail("Ảnh đại diện không hợp lệ.");
    if (body.avatar.length > 350_000) fail("Ảnh đại diện tối đa 250 KB.", 413);
    const rows = await database(`game_profiles?user_id=eq.${user.user_id}`, { method: "PATCH", body: JSON.stringify({ avatar: body.avatar }), headers: { Prefer: "return=representation" } });
    return result(200, { user: publicUser(rows[0]) });
  }
  if (method === "GET" && path === "/api/rooms") return result(200, { rooms: store.rooms.map((room: Record<string, any>) => safeRoom(room, user.user_id, profiles)) });
  if (method === "POST" && path === "/api/rooms") {
    const game = gameById.get(body.gameId);
    if (!game) fail("Trò chơi không tồn tại.");
    const roomName = cleanText(body.name, 36) || `Phòng ${game.name}`;
    const maxPlayers = Number(body.maxPlayers || game.max);
    if (!Number.isInteger(maxPlayers) || maxPlayers < game.min || maxPlayers > game.max) fail(`Số chỗ phải từ ${game.min} đến ${game.max}.`);
    const password = cleanText(body.password, 32);
    if (password && password.length < 4) fail("Mật mã phòng cần ít nhất 4 ký tự.");
    const room = {
      id: crypto.randomUUID(), gameId: game.id, name: roomName, status: "waiting", maxPlayers,
      minPlayers: game.min, hostId: user.user_id, passwordHash: password ? await hashText(password) : "",
      round: 0, createdAt: Date.now(), players: [{ userId: user.user_id, seat: 0, state: "playing", score: 0 }],
      center: { type: "waiting", message: "Đang chờ người chơi..." }, bets: {}, votes: {}, notice: "Phòng mới đã mở!",
    };
    store.rooms.unshift(room);
    changed.value = true;
    return result(201, { room: safeRoom(room, user.user_id, profiles) });
  }
  const join = path.match(/^\/api\/rooms\/([^/]+)\/join$/);
  if (method === "POST" && join) {
    const room = store.rooms.find((entry: Record<string, any>) => entry.id === join[1]);
    if (!room) fail("Không tìm thấy phòng.", 404);
    const existing = room.players.find((entry: Record<string, any>) => entry.userId === user.user_id);
    if (existing) {
      if (Number.isFinite(existing.awaySince)) {
        delete existing.awaySince;
        changed.value = true;
      }
      return result(200, { room: safeRoom(room, user.user_id, profiles) });
    }
    if (room.status === "playing" && !["xi-dach", "lo-to"].includes(room.gameId)) fail("Ván đã bắt đầu, phòng này không nhận thêm người.");
    if (room.players.length >= room.maxPlayers) fail("Phòng đã đủ người.");
    if (room.passwordHash && await hashText(cleanText(body.password, 32)) !== room.passwordHash) fail("Mật mã phòng chưa đúng.", 403);
    const state = room.status === "playing" ? "waiting-next" : "playing";
    room.players.push({ userId: user.user_id, seat: room.players.length, state, score: 0 });
    room.notice = state === "waiting-next" ? `${user.username} đã vào, sẽ chơi từ ván sau.` : `${user.username} đã vào phòng.`;
    changed.value = true;
    return result(200, { room: safeRoom(room, user.user_id, profiles) });
  }
  const action = path.match(/^\/api\/rooms\/([^/]+)\/action$/);
  if (method === "POST" && action) {
    const room = store.rooms.find((entry: Record<string, any>) => entry.id === action[1]);
    if (!room) fail("Không tìm thấy phòng.", 404);
    roomAction(room, user, body, profiles);
    changed.value = true;
    return result(200, { room: safeRoom(room, user.user_id, profiles) });
  }
  const leave = path.match(/^\/api\/rooms\/([^/]+)\/leave$/);
  if (method === "POST" && leave) {
    const index = store.rooms.findIndex((entry: Record<string, any>) => entry.id === leave[1]);
    if (index < 0) return result(200, { ok: true });
    const room = store.rooms[index];
    const removed = removeRoomPlayer(room, user.user_id);
    if (room.players.length === 0) store.rooms.splice(index, 1);
    if (removed) changed.value = true;
    return result(200, { ok: true });
  }
  if (method === "GET" && path === "/api/admin/users") {
    admin();
    return result(200, { users: profiles.map(publicUser) });
  }
  const adminUser = path.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (adminUser && method === "PATCH") {
    admin();
    const target = profiles.find((entry) => entry.user_id === adminUser[1]);
    if (!target) fail("Không tìm thấy tài khoản.", 404);
    const updates: Record<string, unknown> = {};
    if (body.username !== undefined) {
      const username = cleanText(body.username, 24);
      if (!/^[\p{L}\p{N}_-]{3,24}$/u.test(username)) fail("Tên tài khoản không hợp lệ.");
      if (profiles.some((entry) => entry.user_id !== target.user_id && entry.username.toLocaleLowerCase() === username.toLocaleLowerCase())) fail("Tên tài khoản đã được sử dụng.", 409);
      updates.username = username;
    }
    if (body.coins !== undefined && (!Number.isSafeInteger(body.coins) || body.coins < 0 || body.coins > 2_000_000_000)) fail("Số dư cần là số nguyên từ 0 đến 2 tỷ.");
    if (body.coins !== undefined) updates.coins = body.coins;
    if (Object.keys(updates).length || body.password) {
      const authUpdates: Record<string, unknown> = {};
      if (updates.username) authUpdates.email = await usernameEmail(String(updates.username));
      if (body.password) {
        if (typeof body.password !== "string" || body.password.length < 8 || body.password.length > 128) fail("Mật khẩu cần từ 8 đến 128 ký tự.");
        authUpdates.password = body.password;
      }
      if (Object.keys(authUpdates).length) {
        if (authUpdates.email) authUpdates.email_confirm = true;
        const authResult = await fetch(`${projectUrl}/auth/v1/admin/users/${target.user_id}`, {
          method: "PUT",
          headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}`, "Content-Type": "application/json" },
          body: JSON.stringify(authUpdates),
        });
        if (!authResult.ok) fail("Không thể cập nhật thông tin đăng nhập.", authResult.status);
      }
      const rows = await database(`game_profiles?user_id=eq.${target.user_id}`, { method: "PATCH", body: JSON.stringify(updates), headers: { Prefer: "return=representation" } });
      return result(200, { user: publicUser(rows[0]) });
    }
    return result(200, { user: publicUser(target) });
  }
  if (adminUser && method === "DELETE") {
    admin();
    if (adminUser[1] === user.user_id) fail("Không thể xoá tài khoản quản trị đang sử dụng.");
    const target = profiles.find((entry) => entry.user_id === adminUser[1]);
    if (!target) fail("Không tìm thấy tài khoản.", 404);
    store.rooms = store.rooms.filter((room: Record<string, any>) => room.hostId !== adminUser[1]).map((room: Record<string, any>) => ({
      ...room,
      players: room.players.filter((player: Record<string, any>) => player.userId !== adminUser[1]),
    }));
    changed.value = true;
    return result(200, { ok: true }, async () => {
      const deletion = await fetch(`${projectUrl}/auth/v1/admin/users/${adminUser[1]}`, {
        method: "DELETE",
        headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
      });
      if (!deletion.ok) throw new Error("Không thể xoá tài khoản đăng nhập Supabase.");
    });
  }
  fail("Không tìm thấy nội dung.", 404);
}

Deno.serve(async (request) => {
  const origin = request.headers.get("origin");
  const cors = corsHeaders(origin);
  if (request.method === "OPTIONS") {
    if (origin && cors["Access-Control-Allow-Origin"] !== origin) return new Response("Origin không được phép.", { status: 403 });
    return new Response("ok", { headers: cors });
  }
  if (origin && cors["Access-Control-Allow-Origin"] !== origin) return response(403, { error: "Origin không được phép." }, origin);
  if (!projectUrl || !publishableKey || !serviceRoleKey) return response(500, { error: "Supabase Edge Function chưa được cấu hình đầy đủ." }, origin);

  try {
    const url = new URL(request.url);
    const path = url.searchParams.get("path") || "/";
    let body: Record<string, any> = {};
    if (request.method !== "GET" && request.method !== "HEAD") {
      const raw = await request.text();
      if (raw.length > 1_000_000) fail("Dữ liệu gửi lên quá lớn.", 413);
      try { body = raw ? JSON.parse(raw) : {}; }
      catch { fail("Dữ liệu không đúng định dạng.", 400); }
    }
    if (path === "/api/register") {
      if (request.method !== "POST") fail("Phương thức không được hỗ trợ.", 405);
      const username = cleanText(body.username, 24);
      if (!/^[\p{L}\p{N}_-]{3,24}$/u.test(username)) fail("Tên tài khoản cần 3–24 ký tự, chỉ gồm chữ, số, _ hoặc -.");
      if (typeof body.password !== "string" || body.password.length < 8 || body.password.length > 128) fail("Mật khẩu cần từ 8 đến 128 ký tự.");
      if (body.password !== body.confirmPassword) fail("Mật khẩu nhập lại chưa khớp. Hãy kiểm tra để cả hai ô giống hệt nhau.");
      const email = await usernameEmail(username);
      const created = await fetch(`${projectUrl}/auth/v1/admin/users`, {
        method: "POST",
        headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ email, password: body.password, email_confirm: true, user_metadata: { username } }),
      });
      if (!created.ok) {
        const error = await created.json().catch(() => ({}));
        if (created.status === 422 || created.status === 409) fail("Tên tài khoản đã được sử dụng.", 409);
        console.error("Supabase admin account creation failed.", error);
        fail("Không thể tạo tài khoản ngay bây giờ. Vui lòng thử lại.", 502);
      }
      return response(201, { ok: true }, origin);
    }
    const { authUser, profile } = await authenticate(request);
    const profiles = await database("game_profiles?select=user_id,username,coins,avatar,role,created_at");

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const rows = await database("game_state?id=eq.true&select=version,rooms");
      if (!rows?.[0]) fail("Chưa cài đặt bảng dữ liệu trò chơi.", 500);
      const store = { rooms: rows[0].rooms || [] };
      const result = await handleApi(path, request.method, body, profile, authUser, profiles, store);
      if (!result.changed) {
        if (result.afterCommit) await result.afterCommit();
        return response(result.status, result.data, origin);
      }
      const saved = await database(`game_state?id=eq.true&version=eq.${rows[0].version}`, {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({ rooms: store.rooms, version: rows[0].version + 1, updated_at: new Date().toISOString() }),
      });
      if (saved?.length) {
        if (result.afterCommit) await result.afterCommit();
        return response(result.status, result.data, origin);
      }
    }
    return response(409, { error: "Phòng vừa được cập nhật bởi người khác. Vui lòng thử lại." }, origin);
  } catch (error) {
    const status = Number((error as { status?: number }).status) || 500;
    console.error(error);
    return response(status, { error: status === 500 ? "Máy chủ trò chơi gặp lỗi. Vui lòng thử lại." : (error as Error).message }, origin);
  }
});
