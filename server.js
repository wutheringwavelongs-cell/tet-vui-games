const http = require("node:http");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const PORT = Number(process.env.PORT || 3000);
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, "data", "store.json");
const PUBLIC_DIR = path.join(__dirname, "public");
const SESSION_TTL = 1000 * 60 * 60 * 24 * 7;
const ROOM_AWAY_GRACE_MS = 60_000;
const games = [
  { id: "tien-len", name: "Tiến lên", subtitle: "Miền Nam", min: 2, max: 4, image: "cards", theme: "red" },
  { id: "xi-dach", name: "Xì dách", subtitle: "21 điểm", min: 2, max: 7, image: "blackjack", theme: "green" },
  { id: "bau-cua", name: "Bầu cua", subtitle: "Lắc xúc xắc", min: 2, max: 12, image: "baucua", theme: "gold" },
  { id: "lo-to", name: "Lô tô", subtitle: "Rút số vui", min: 2, max: 20, image: "loto", theme: "pink" },
  { id: "ma-soi", name: "Ma sói", subtitle: "Đêm làng bí ẩn", min: 6, max: 16, image: "werewolf", theme: "purple" },
];
const gameById = new Map(games.map((game) => [game.id, game]));
const sessions = new Map();
let store = { users: [], rooms: [] };
let persistQueue = Promise.resolve();

function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

function publicUser(user) {
  return { id: user.id, username: user.username, coins: user.coins, avatar: user.avatar || "", role: user.role };
}

function safeRoom(room, userId) {
  return {
    id: room.id,
    gameId: room.gameId,
    name: room.name,
    status: room.status,
    maxPlayers: room.maxPlayers,
    minPlayers: room.minPlayers,
    private: Boolean(room.password),
    hostId: room.hostId,
    hostName: store.users.find((user) => user.id === room.hostId)?.username || "Chủ phòng",
    round: room.round,
    players: room.players.map((player) => ({
      ...publicUser(store.users.find((user) => user.id === player.userId) || { id: player.userId, username: "Người chơi", coins: 0 }),
      seat: player.seat,
      state: player.state,
      isHost: player.userId === room.hostId,
      role: room.gameId === "ma-soi" && room.status === "playing" && player.userId === userId ? player.role : undefined,
      hand: ["tien-len", "xi-dach"].includes(room.gameId) && room.status === "playing" && player.userId === userId ? player.hand : undefined,
      ticket: room.gameId === "lo-to" && room.status === "playing" && player.userId === userId ? player.ticket : undefined,
      score: player.score,
      hasVoted: room.gameId === "ma-soi" && Boolean(room.votes[userId]),
    })),
    center: room.center,
    bets: room.bets,
    votes: room.gameId === "ma-soi" && room.status === "playing" ? undefined : room.votes,
    currentTurn: room.currentTurn,
    notice: room.notice,
    isHost: room.hostId === userId,
    currentPlayerState: room.players.find((player) => player.userId === userId)?.state,
  };
}

function removeRoomPlayer(room, userId) {
  const previousCount = room.players.length;
  room.players = room.players.filter((player) => player.userId !== userId);
  if (room.players.length === previousCount) return false;
  if (room.players.length === 0) return true;
  if (room.hostId === userId) {
    room.hostId = room.players[0].userId;
    room.currentTurn = room.hostId;
  }
  return false;
}

function pruneAwayPlayers(now = Date.now()) {
  let changed = false;
  store.rooms = store.rooms.filter((room) => {
    for (const player of [...room.players]) {
      if (Number.isFinite(player.awaySince) && now - player.awaySince >= ROOM_AWAY_GRACE_MS) {
        removeRoomPlayer(room, player.userId);
        changed = true;
      }
    }
    return room.players.length > 0;
  });
  return changed;
}

function persist() {
  const snapshot = JSON.stringify(store, null, 2);
  persistQueue = persistQueue.then(async () => {
    await fs.mkdir(path.dirname(DATA_FILE), { recursive: true });
    const temp = `${DATA_FILE}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(temp, snapshot, { mode: 0o600 });
    await fs.rename(temp, DATA_FILE);
  });
  return persistQueue;
}

function passwordHash(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return { salt, hash };
}

function checkPassword(password, salt, hash) {
  const actual = Buffer.from(passwordHash(password, salt).hash, "hex");
  const expected = Buffer.from(hash, "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function cookieValue(req, name) {
  const cookie = req.headers.cookie || "";
  const item = cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  return item ? decodeURIComponent(item.slice(name.length + 1)) : "";
}

function authenticated(req, res) {
  const token = cookieValue(req, "tet_session");
  const session = sessions.get(token);
  if (!session || session.expiresAt < Date.now()) {
    if (token) sessions.delete(token);
    json(res, 401, { error: "Vui lòng đăng nhập để tiếp tục." });
    return null;
  }
  const user = store.users.find((item) => item.id === session.userId);
  if (!user) {
    sessions.delete(token);
    json(res, 401, { error: "Tài khoản không còn tồn tại." });
    return null;
  }
  session.expiresAt = Date.now() + SESSION_TTL;
  return user;
}

function adminOnly(user, res) {
  if (user.role !== "admin") {
    json(res, 403, { error: "Bạn không có quyền quản trị." });
    return false;
  }
  return true;
}

async function readBody(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1_000_000) throw Object.assign(new Error("Dữ liệu gửi lên quá lớn."), { status: 413 });
  }
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw Object.assign(new Error("Dữ liệu không đúng định dạng."), { status: 400 });
  }
}

function cleanText(value, maxLength, fallback = "") {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : fallback;
}

function shuffle(items) {
  for (let index = items.length - 1; index > 0; index -= 1) {
    const swapIndex = crypto.randomInt(index + 1);
    [items[index], items[swapIndex]] = [items[swapIndex], items[index]];
  }
  return items;
}

function makeDeck() {
  const suits = ["♠", "♥", "♦", "♣"];
  const ranks = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
  return shuffle(suits.flatMap((suit) => ranks.map((rank) => `${rank}${suit}`)));
}

function startRound(room) {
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
    room.players.forEach((player, index) => { player.hand = deck.slice(index * 13, (index + 1) * 13).sort(); });
    room.center = { type: "cards", cards: [], message: "Chủ phòng đi trước" };
    room.currentTurn = room.players[0].userId;
  } else if (room.gameId === "xi-dach") {
    room.deck = makeDeck();
    room.center = { type: "cards", cards: [], message: "Chọn rút bài hoặc dằn bài" };
    room.players.forEach((player) => { player.hand = [room.deck.pop(), room.deck.pop()]; player.score = handScore(player.hand); });
    room.currentTurn = room.hostId;
  } else if (room.gameId === "bau-cua") {
    room.center = { type: "baucua", results: [], message: "Đặt cửa rồi chờ chủ phòng lắc" };
    room.currentTurn = room.hostId;
  } else if (room.gameId === "lo-to") {
    room.center = { type: "loto", drawn: [], message: "Sẵn sàng nhận số may mắn!" };
    room.players.forEach((player) => { player.ticket = shuffle(Array.from({ length: 90 }, (_, index) => index + 1)).slice(0, 15).sort((left, right) => left - right); });
    room.currentTurn = room.hostId;
  } else {
    const shuffled = shuffle([...room.players]);
    const wolfCount = Math.max(1, Math.floor(room.players.length / 4));
    shuffled.forEach((player, index) => { player.role = index < wolfCount ? "Ma sói" : "Dân làng"; });
    room.center = { type: "werewolf", phase: "Đêm", message: "Trời tối, cả làng nhắm mắt..." };
    room.currentTurn = room.hostId;
  }
}

function handScore(hand = []) {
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

function advanceTurn(room) {
  const playing = room.players.filter((item) => item.state === "playing");
  const currentIndex = playing.findIndex((item) => item.userId === room.currentTurn);
  const next = playing.slice(currentIndex + 1).concat(playing.slice(0, currentIndex + 1)).find((item) => item.userId !== room.currentTurn);
  if (next) room.currentTurn = next.userId;
  else {
    room.status = "finished";
    const winner = room.gameId === "xi-dach"
      ? room.players.filter((item) => item.state !== "quắc").sort((left, right) => right.score - left.score)[0]
      : null;
    room.center.message = winner ? `${winner.username} thắng với ${winner.score} điểm!` : "Ván đã kết thúc!";
  }
}

function roomAction(room, user, body) {
  const player = room.players.find((item) => item.userId === user.id);
  if (!player) throw Object.assign(new Error("Bạn không ở trong phòng này."), { status: 403 });
  if (body.action === "start") {
    if (room.hostId !== user.id) throw Object.assign(new Error("Chỉ chủ phòng mới bắt đầu được."), { status: 403 });
    const activeCount = room.players.filter((item) => item.state === "playing").length;
    if (room.status === "waiting" && activeCount < room.minPlayers) throw Object.assign(new Error(`Cần ít nhất ${room.minPlayers} người để bắt đầu.`), { status: 400 });
    if (room.status === "playing" && room.gameId !== "xi-dach" && room.gameId !== "lo-to") throw Object.assign(new Error("Ván đang diễn ra."), { status: 400 });
    startRound(room);
  } else if (body.action === "next" && room.hostId === user.id) {
    if (room.status !== "finished") throw Object.assign(new Error("Ván chưa kết thúc."), { status: 400 });
    startRound(room);
  } else {
    if (room.status !== "playing") throw Object.assign(new Error("Phòng chưa bắt đầu ván."), { status: 400 });
    if (player.state === "waiting-next") {
      throw Object.assign(new Error("Bạn sẽ vào chơi từ ván tiếp theo."), { status: 400 });
    } else if (body.action === "hit" || body.action === "stand") {
      if (room.gameId !== "xi-dach") throw Object.assign(new Error("Hành động này không dành cho trò chơi."), { status: 400 });
      if (room.currentTurn !== user.id) throw Object.assign(new Error("Chờ đến lượt của bạn nhé."), { status: 400 });
      if (body.action === "hit") {
        if (!room.deck?.length) room.deck = makeDeck();
        player.hand.push(room.deck.pop());
        player.score = handScore(player.hand);
      }
      const busted = player.score > 21;
      if (body.action === "stand" || busted) {
        player.state = busted ? "quắc" : "đã dằn";
        room.center = { type: "cards", cards: [], message: busted ? `${user.username} quắc ${player.score} điểm` : `${user.username} đã dằn bài` };
        advanceTurn(room);
      } else {
        room.center = { type: "cards", cards: [], message: `${user.username} rút thêm · ${player.score} điểm` };
      }
      room.notice = room.center.message;
    } else if (body.action === "play-card" || body.action === "pass") {
      if (room.gameId !== "tien-len") throw Object.assign(new Error("Hành động này không dành cho trò chơi."), { status: 400 });
      if (room.currentTurn !== user.id) throw Object.assign(new Error("Chờ đến lượt của bạn nhé."), { status: 400 });
      if (body.action === "play-card") {
        const card = cleanText(body.card, 4);
        const cardIndex = player.hand.indexOf(card);
        if (cardIndex < 0) throw Object.assign(new Error("Lá bài không hợp lệ."), { status: 400 });
        player.hand.splice(cardIndex, 1);
        room.center = { type: "cards", cards: [card], message: `${user.username} đánh một lá` };
        if (player.hand.length === 0) {
          room.status = "finished";
          room.center.message = `${user.username} đã hết bài và thắng ván!`;
        } else advanceTurn(room);
      } else {
        room.center = { type: "cards", cards: room.center.cards || [], message: `${user.username} bỏ lượt` };
        advanceTurn(room);
      }
      room.notice = room.center.message;
    } else if (body.action === "bet") {
      if (room.gameId !== "bau-cua") throw Object.assign(new Error("Hành động này không dành cho trò chơi."), { status: 400 });
      const choices = ["Bầu", "Cua", "Tôm", "Cá", "Gà", "Nai"];
      if (!choices.includes(body.choice)) throw Object.assign(new Error("Cửa cược không hợp lệ."), { status: 400 });
      room.bets[user.id] = body.choice;
      room.notice = `${user.username} đã chọn một cửa.`;
    } else if (body.action === "draw") {
      if (room.gameId !== "lo-to") throw Object.assign(new Error("Hành động này không dành cho trò chơi."), { status: 400 });
      const drawn = room.center.drawn || [];
      if (drawn.length >= 90) throw Object.assign(new Error("Đã rút hết số."), { status: 400 });
      const remaining = Array.from({ length: 90 }, (_, index) => index + 1).filter((number) => !drawn.includes(number));
      const number = remaining[crypto.randomInt(remaining.length)];
      room.center = { ...room.center, drawn: [...drawn, number], message: `Số vừa gọi: ${number}` };
      if (room.center.drawn.length === 90) {
        room.status = "finished";
        room.center.message = "Đã gọi hết 90 số!";
      }
      room.notice = `Số ${number} vừa được gọi!`;
    } else if (body.action === "claim") {
      if (room.gameId !== "lo-to") throw Object.assign(new Error("Hành động này không dành cho trò chơi."), { status: 400 });
      if (!player.ticket?.every((number) => room.center.drawn.includes(number))) throw Object.assign(new Error("Vé của bạn chưa đủ số để báo lô tô."), { status: 400 });
      room.status = "finished";
      room.center = { ...room.center, message: `${user.username} đã báo lô tô và thắng ván!` };
      room.notice = room.center.message;
    } else if (body.action === "vote") {
      if (room.gameId !== "ma-soi") throw Object.assign(new Error("Hành động này không dành cho trò chơi."), { status: 400 });
      if (player.state !== "playing") throw Object.assign(new Error("Người chơi đã bị loại khỏi ván."), { status: 400 });
      if (room.votes[user.id]) throw Object.assign(new Error("Bạn đã bỏ phiếu trong lượt này."), { status: 400 });
      const target = room.players.find((item) => item.userId === body.target && item.userId !== user.id && item.state === "playing");
      if (!target) throw Object.assign(new Error("Người chơi được chọn không hợp lệ."), { status: 400 });
      room.votes[user.id] = target.userId;
      const activePlayers = room.players.filter((item) => item.state === "playing");
      if (activePlayers.every((item) => room.votes[item.userId])) {
        const tally = Object.values(room.votes).reduce((counts, targetId) => {
          counts[targetId] = (counts[targetId] || 0) + 1;
          return counts;
        }, {});
        const highScore = Math.max(...Object.values(tally));
        const selected = Object.entries(tally).filter(([, count]) => count === highScore);
        if (selected.length === 1) {
          const eliminated = room.players.find((item) => item.userId === selected[0][0]);
          eliminated.state = "bị loại";
          const wolves = room.players.filter((item) => item.state === "playing" && item.role === "Ma sói").length;
          const villagers = room.players.filter((item) => item.state === "playing" && item.role !== "Ma sói").length;
          room.center = { type: "werewolf", phase: "Kết quả", message: `${store.users.find((item) => item.id === eliminated.userId)?.username || "Một người chơi"} bị loại!` };
          if (wolves === 0) {
            room.status = "finished";
            room.center.message = "Dân làng chiến thắng!";
          } else if (wolves >= villagers) {
            room.status = "finished";
            room.center.message = "Ma sói chiến thắng!";
          }
        } else {
          room.center = { type: "werewolf", phase: "Hòa phiếu", message: "Phiếu hòa, chưa ai bị loại." };
        }
        room.votes = {};
        room.round += 1;
        room.notice = room.center.message;
      } else {
        room.notice = `${user.username} đã bỏ phiếu.`;
      }
    } else if (body.action === "roll") {
      if (room.gameId !== "bau-cua" || room.hostId !== user.id) throw Object.assign(new Error("Chỉ chủ phòng Bầu cua mới lắc được."), { status: 403 });
      const faces = ["Bầu", "Cua", "Tôm", "Cá", "Gà", "Nai"];
      const results = Array.from({ length: 3 }, () => faces[crypto.randomInt(faces.length)]);
      if (room.center.results?.length) room.round += 1;
      room.center = { type: "baucua", results, message: `Kết quả: ${results.join(" · ")}` };
      room.bets = {};
      room.notice = room.center.message;
    } else {
      throw Object.assign(new Error("Hành động không được hỗ trợ."), { status: 400 });
    }
  }
}

async function route(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const pathname = decodeURIComponent(url.pathname);
  const method = req.method;

  if (method === "GET" && pathname === "/api/games") return json(res, 200, { games });
  if (method === "POST" && pathname === "/api/register") {
    const body = await readBody(req);
    const username = cleanText(body.username, 24);
    if (!/^[\p{L}\p{N}_-]{3,24}$/u.test(username)) return json(res, 400, { error: "Tên tài khoản cần 3–24 ký tự, chỉ gồm chữ, số, _ hoặc -." });
    if (typeof body.password !== "string" || body.password.length < 8 || body.password.length > 128) return json(res, 400, { error: "Mật khẩu cần từ 8 đến 128 ký tự." });
    if (body.password !== body.confirmPassword) return json(res, 400, { error: "Mật khẩu nhập lại chưa khớp. Hãy kiểm tra để cả hai ô giống hệt nhau." });
    if (store.users.some((user) => user.username.toLocaleLowerCase() === username.toLocaleLowerCase())) return json(res, 409, { error: "Tên tài khoản đã được sử dụng." });
    const credentials = passwordHash(body.password);
    const user = { id: crypto.randomUUID(), username, coins: 2000, role: "member", avatar: "", ...credentials, createdAt: new Date().toISOString() };
    store.users.push(user);
    const token = crypto.randomBytes(32).toString("hex");
    sessions.set(token, { userId: user.id, expiresAt: Date.now() + SESSION_TTL });
    await persist();
    res.setHeader("Set-Cookie", `tet_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL / 1000}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`);
    return json(res, 201, { user: publicUser(user) });
  }
  if (method === "POST" && pathname === "/api/login") {
    const body = await readBody(req);
    const user = store.users.find((item) => item.username.toLocaleLowerCase() === cleanText(body.username, 24).toLocaleLowerCase());
    if (!user || typeof body.password !== "string" || !checkPassword(body.password, user.salt, user.hash)) return json(res, 401, { error: "Tên tài khoản hoặc mật khẩu chưa đúng." });
    const token = crypto.randomBytes(32).toString("hex");
    sessions.set(token, { userId: user.id, expiresAt: Date.now() + SESSION_TTL });
    res.setHeader("Set-Cookie", `tet_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL / 1000}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`);
    return json(res, 200, { user: publicUser(user) });
  }
  if (method === "POST" && pathname === "/api/logout") {
    sessions.delete(cookieValue(req, "tet_session"));
    res.setHeader("Set-Cookie", "tet_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
    return json(res, 200, { ok: true });
  }
  if (method === "GET" && pathname === "/api/me") {
    const token = cookieValue(req, "tet_session");
    const session = sessions.get(token);
    const user = session && session.expiresAt > Date.now() ? store.users.find((item) => item.id === session.userId) : null;
    return json(res, 200, { user: user ? publicUser(user) : null });
  }

  const user = authenticated(req, res);
  if (!user) return;
  if (method === "PATCH" && pathname === "/api/profile") {
    const body = await readBody(req);
    if (typeof body.avatar !== "string" || (body.avatar && !/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(body.avatar))) return json(res, 400, { error: "Ảnh đại diện không hợp lệ." });
    if (body.avatar.length > 350_000) return json(res, 413, { error: "Ảnh đại diện tối đa 250 KB." });
    user.avatar = body.avatar;
    await persist();
    return json(res, 200, { user: publicUser(user) });
  }
  if (method === "GET" && pathname === "/api/rooms") {
    if (pruneAwayPlayers()) await persist();
    return json(res, 200, { rooms: store.rooms.map((room) => safeRoom(room, user.id)) });
  }
  if (method === "POST" && pathname === "/api/presence") {
    const body = await readBody(req);
    let changed = false;
    for (const room of store.rooms) {
      const player = room.players.find((entry) => entry.userId === user.id);
      if (!player) continue;
      if (body.active === false && !Number.isFinite(player.awaySince)) {
        player.awaySince = Date.now();
        changed = true;
      } else if (body.active === true && Number.isFinite(player.awaySince)) {
        delete player.awaySince;
        changed = true;
      }
    }
    if (changed) await persist();
    return json(res, 200, { ok: true });
  }
  if (method === "POST" && pathname === "/api/rooms") {
    const body = await readBody(req);
    const game = gameById.get(body.gameId);
    if (!game) return json(res, 400, { error: "Trò chơi không tồn tại." });
    const roomName = cleanText(body.name, 36) || `Phòng ${game.name}`;
    const maxPlayers = Number(body.maxPlayers || game.max);
    if (!roomName || !Number.isInteger(maxPlayers) || maxPlayers < game.min || maxPlayers > game.max) return json(res, 400, { error: `Số chỗ phải từ ${game.min} đến ${game.max}.` });
    const password = cleanText(body.password, 32);
    if (password && password.length < 4) return json(res, 400, { error: "Mật mã phòng cần ít nhất 4 ký tự." });
    const room = {
      id: crypto.randomUUID(), gameId: game.id, name: roomName, status: "waiting",
      maxPlayers, minPlayers: game.min, hostId: user.id, password, round: 0,
      createdAt: Date.now(), players: [{ userId: user.id, seat: 0, state: "playing", score: 0 }],
      center: { type: "waiting", message: "Đang chờ người chơi..." }, bets: {}, votes: {}, notice: "Phòng mới đã mở!",
    };
    store.rooms.unshift(room);
    await persist();
    return json(res, 201, { room: safeRoom(room, user.id) });
  }
  const joinMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/join$/);
  if (method === "POST" && joinMatch) {
    const body = await readBody(req);
    const room = store.rooms.find((item) => item.id === joinMatch[1]);
    if (!room) return json(res, 404, { error: "Không tìm thấy phòng." });
    const existing = room.players.find((item) => item.userId === user.id);
    if (existing) {
      delete existing.awaySince;
      await persist();
      return json(res, 200, { room: safeRoom(room, user.id) });
    }
    if (room.status === "playing" && !["xi-dach", "lo-to"].includes(room.gameId)) return json(res, 400, { error: "Ván đã bắt đầu, phòng này không nhận thêm người." });
    if (room.players.length >= room.maxPlayers) return json(res, 400, { error: "Phòng đã đủ người." });
    if (room.password && body.password !== room.password) return json(res, 403, { error: "Mật mã phòng chưa đúng." });
    const state = room.status === "playing" ? "waiting-next" : "playing";
    room.players.push({ userId: user.id, seat: room.players.length, state, score: 0 });
    room.notice = state === "waiting-next" ? `${user.username} đã vào, sẽ chơi từ ván sau.` : `${user.username} đã vào phòng.`;
    await persist();
    return json(res, 200, { room: safeRoom(room, user.id) });
  }
  const actionMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/action$/);
  if (method === "POST" && actionMatch) {
    const body = await readBody(req);
    const room = store.rooms.find((item) => item.id === actionMatch[1]);
    if (!room) return json(res, 404, { error: "Không tìm thấy phòng." });
    roomAction(room, user, body);
    await persist();
    return json(res, 200, { room: safeRoom(room, user.id) });
  }
  const leaveMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/leave$/);
  if (method === "POST" && leaveMatch) {
    const roomIndex = store.rooms.findIndex((item) => item.id === leaveMatch[1]);
    if (roomIndex < 0) return json(res, 200, { ok: true });
    const room = store.rooms[roomIndex];
    const roomEmpty = removeRoomPlayer(room, user.id);
    if (roomEmpty) store.rooms.splice(roomIndex, 1);
    await persist();
    return json(res, 200, { ok: true });
  }
  if (method === "GET" && pathname === "/api/admin/users") {
    if (!adminOnly(user, res)) return;
    return json(res, 200, { users: store.users.map(publicUser) });
  }
  const adminUserMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (adminUserMatch && method === "PATCH") {
    if (!adminOnly(user, res)) return;
    const target = store.users.find((item) => item.id === adminUserMatch[1]);
    if (!target) return json(res, 404, { error: "Không tìm thấy tài khoản." });
    const body = await readBody(req);
    if (body.username !== undefined) {
      const username = cleanText(body.username, 24);
      if (!/^[\p{L}\p{N}_-]{3,24}$/u.test(username)) return json(res, 400, { error: "Tên tài khoản không hợp lệ." });
      if (store.users.some((item) => item.id !== target.id && item.username.toLocaleLowerCase() === username.toLocaleLowerCase())) return json(res, 409, { error: "Tên tài khoản đã được sử dụng." });
      target.username = username;
    }
    if (body.coins !== undefined && (!Number.isSafeInteger(body.coins) || body.coins < 0 || body.coins > 2_000_000_000)) return json(res, 400, { error: "Số dư cần là số nguyên từ 0 đến 2 tỷ." });
    if (body.coins !== undefined) target.coins = body.coins;
    if (body.password) {
      if (typeof body.password !== "string" || body.password.length < 8 || body.password.length > 128) return json(res, 400, { error: "Mật khẩu cần từ 8 đến 128 ký tự." });
      Object.assign(target, passwordHash(body.password));
    }
    await persist();
    return json(res, 200, { user: publicUser(target) });
  }
  if (adminUserMatch && method === "DELETE") {
    if (!adminOnly(user, res)) return;
    const targetId = adminUserMatch[1];
    if (targetId === user.id) return json(res, 400, { error: "Không thể xoá tài khoản quản trị đang sử dụng." });
    store.users = store.users.filter((item) => item.id !== targetId);
    store.rooms = store.rooms.filter((room) => room.hostId !== targetId).map((room) => ({ ...room, players: room.players.filter((player) => player.userId !== targetId) }));
    for (const [token, session] of sessions) if (session.userId === targetId) sessions.delete(token);
    await persist();
    return json(res, 200, { ok: true });
  }

  return json(res, 404, { error: "Không tìm thấy nội dung." });
}

async function serveStatic(req, res) {
  const pathname = new URL(req.url, `http://${req.headers.host || "localhost"}`).pathname;
  let file = pathname === "/" ? "index.html" : pathname.slice(1);
  const resolved = path.resolve(PUBLIC_DIR, file);
  if (!resolved.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }
  try {
    const content = await fs.readFile(resolved);
    const type = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml" }[path.extname(file)] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": type, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin" });
    res.end(content);
  } catch {
    res.writeHead(404);
    res.end("Không tìm thấy trang.");
  }
}

async function main() {
  try {
    store = JSON.parse(await fs.readFile(DATA_FILE, "utf8"));
    store.users ||= [];
    store.rooms ||= [];
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (process.env.ADMIN_USERNAME && process.env.ADMIN_PASSWORD && !store.users.some((user) => user.role === "admin")) {
    const username = cleanText(process.env.ADMIN_USERNAME, 24);
    if (!/^[\p{L}\p{N}_-]{3,24}$/u.test(username) || process.env.ADMIN_PASSWORD.length < 12) throw new Error("ADMIN_USERNAME cần hợp lệ và ADMIN_PASSWORD cần ít nhất 12 ký tự.");
    if (store.users.some((user) => user.username.toLocaleLowerCase() === username.toLocaleLowerCase())) throw new Error("ADMIN_USERNAME đã được đăng ký làm tài khoản thường.");
    store.users.push({ id: crypto.randomUUID(), username, coins: 2000, role: "admin", avatar: "", ...passwordHash(process.env.ADMIN_PASSWORD), createdAt: new Date().toISOString() });
    await persist();
  }
  const server = http.createServer(async (req, res) => {
    try {
      if (req.url.startsWith("/api/")) await route(req, res);
      else if (req.method === "GET" || req.method === "HEAD") await serveStatic(req, res);
      else json(res, 405, { error: "Phương thức không được hỗ trợ." });
    } catch (error) {
      console.error(error);
      if (!res.headersSent) json(res, error.status || 500, { error: error.status ? error.message : "Đã có lỗi máy chủ. Vui lòng thử lại." });
      else res.end();
    }
  });
  server.listen(PORT, () => console.log(`Tết Vui Games đang chạy tại http://localhost:${PORT}`));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
