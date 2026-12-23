(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const app = {
    user: null,
    games: [],
    rooms: [],
    page: "lobby",
    gameId: null,
    roomId: sessionStorage.getItem("tet-vui-room-id") || null,
    authMode: "login",
    refreshTimer: null,
    refreshErrorShown: false,
    selectedBet: "",
    soundEnabled: localStorage.getItem("tet-vui-sound") === "on",
    audioContext: null,
    hiddenAt: Number(sessionStorage.getItem("tet-vui-away-at")) || 0,
    departureTimer: null,
    expiringSession: false,
    fullscreenFallback: false,
  };
  const faces = ["Bầu", "Cua", "Tôm", "Cá", "Gà", "Nai"];
  const icons = { "tien-len": "♠", "xi-dach": "21", "bau-cua": "⚄", "lo-to": "90", "ma-soi": "☾" };
  const supabaseConfig = window.APP_CONFIG || {};
  const supabaseUrl = (supabaseConfig.supabaseUrl || "").replace(/\/rest\/v1\/?$/, "").replace(/\/+$/, "");
  const supabaseKey = supabaseConfig.supabasePublishableKey || "";
  const isLocalNodeServer = ["localhost", "127.0.0.1"].includes(window.location.hostname);
  const supabaseEnabled = Boolean(supabaseUrl && supabaseKey && !isLocalNodeServer);
  const staticGames = [
    { id: "tien-len", name: "Tiến lên", subtitle: "Miền Nam", min: 2, max: 4, image: "cards", theme: "red" },
    { id: "xi-dach", name: "Xì dách", subtitle: "21 điểm", min: 2, max: 7, image: "blackjack", theme: "green" },
    { id: "bau-cua", name: "Bầu cua", subtitle: "Lắc xúc xắc", min: 2, max: 12, image: "baucua", theme: "gold" },
    { id: "lo-to", name: "Lô tô", subtitle: "Rút số vui", min: 2, max: 20, image: "loto", theme: "pink" },
    { id: "ma-soi", name: "Ma sói", subtitle: "Đêm làng bí ẩn", min: 6, max: 16, image: "werewolf", theme: "purple" },
  ];
  const accessTokenKey = "tet-vui-access-token";
  const refreshTokenKey = "tet-vui-refresh-token";

  function escapeHtml(value = "") {
    return String(value).replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[character]);
  }
  function number(value) { return new Intl.NumberFormat("vi-VN").format(Number(value || 0)); }
  function game(gameId) { return app.games.find((item) => item.id === gameId); }
  function room(roomId = app.roomId) { return app.rooms.find((item) => item.id === roomId); }
  function initials(name = "?") { return Array.from(name.trim())[0]?.toLocaleUpperCase("vi") || "?"; }
  function avatar(user, extraClass = "") {
    const image = user?.avatar ? `<img src="${escapeHtml(user.avatar)}" alt="">` : escapeHtml(initials(user?.username));
    return `<span class="avatar ${extraClass}">${image}</span>`;
  }
  function toast(message, type = "") {
    const element = document.createElement("div");
    element.className = `toast ${type}`;
    element.textContent = message;
    $("#toast-root").append(element);
    window.setTimeout(() => element.remove(), 3100);
  }
  function cardImageUrl(card) {
    const rank = card.slice(0, -1) === "10" ? "0" : card.slice(0, -1);
    const suit = { "♠": "S", "♥": "H", "♦": "D", "♣": "C" }[card.slice(-1)];
    return `https://deckofcardsapi.com/static/img/${rank}${suit}.png`;
  }
  function playSound(kind = "tap") {
    if (!app.soundEnabled) return;
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) return;
      app.audioContext ||= new AudioContext();
      if (app.audioContext.state === "suspended") app.audioContext.resume();
      const oscillator = app.audioContext.createOscillator();
      const gain = app.audioContext.createGain();
      const now = app.audioContext.currentTime;
      const tones = { tap: [660, 880], card: [520, 720], win: [523, 659, 784] }[kind] || [660];
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(tones[0], now);
      tones.slice(1).forEach((tone, index) => oscillator.frequency.setValueAtTime(tone, now + (index + 1) * 0.055));
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.045, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
      oscillator.connect(gain);
      gain.connect(app.audioContext.destination);
      oscillator.start(now);
      oscillator.stop(now + 0.23);
    } catch (error) {
      console.warn("Không thể phát hiệu ứng âm thanh.", error);
    }
  }
  function getSupabaseSession() {
    return {
      accessToken: sessionStorage.getItem(accessTokenKey) || "",
      refreshToken: sessionStorage.getItem(refreshTokenKey) || "",
    };
  }
  function saveSupabaseSession(session) {
    if (session?.access_token) sessionStorage.setItem(accessTokenKey, session.access_token);
    if (session?.refresh_token) sessionStorage.setItem(refreshTokenKey, session.refresh_token);
  }
  function clearSupabaseSession() {
    sessionStorage.removeItem(accessTokenKey);
    sessionStorage.removeItem(refreshTokenKey);
  }
  async function supabaseAuth(path, body, accessToken = "") {
    const response = await fetch(`${supabaseUrl}/auth/v1/${path}`, {
      method: "POST",
      headers: { apikey: supabaseKey, "Content-Type": "application/json", ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    const data = text ? JSON.parse(text) : {};
    if (!response.ok) throw new Error(data.msg || data.message || data.error_description || data.error || "Không thể đăng nhập Supabase.");
    return data;
  }
  async function usernameEmail(username) {
    const normalized = username.trim().toLocaleLowerCase("vi");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalized));
    const localPart = Array.from(new Uint8Array(digest).slice(0, 20), (byte) => byte.toString(16).padStart(2, "0")).join("");
    return `u-${localPart}@players.tet-vui.invalid`;
  }
  async function supabaseApi(path, options = {}) {
    const method = options.method || "GET";
    const body = options.body ? JSON.parse(options.body) : {};
    if (path === "/api/games") return { games: staticGames };
    const invoke = async (token) => {
      const response = await fetch(`${supabaseUrl}/functions/v1/api?path=${encodeURIComponent(path)}`, {
        method,
        headers: {
          apikey: supabaseKey,
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(options.headers || {}),
        },
        ...(options.body ? { body: options.body } : {}),
        ...(options.keepalive ? { keepalive: true } : {}),
      });
      const data = response.status === 204 ? {} : await response.json();
      return { response, data };
    };
    if (path === "/api/register") {
      if (!/^[\p{L}\p{N}_-]{3,24}$/u.test(body.username || "")) throw new Error("Tên tài khoản cần 3–24 ký tự, chỉ gồm chữ, số, _ hoặc -.");
      if (typeof body.password !== "string" || body.password.length < 8 || body.password.length > 128) throw new Error("Mật khẩu cần từ 8 đến 128 ký tự.");
      if (body.password !== body.confirmPassword) throw new Error("Mật khẩu nhập lại chưa khớp. Bật “Hiện mật khẩu để kiểm tra” rồi nhập lại cho giống hệt.");
      const created = await invoke("");
      if (!created.response.ok) throw new Error(created.data.error || "Không thể tạo tài khoản.");
      let login;
      try {
        login = await supabaseAuth("token?grant_type=password", { email: await usernameEmail(body.username), password: body.password });
      } catch {
        throw new Error("Tài khoản đã được tạo. Hãy chuyển sang Đăng nhập và thử lại sau ít phút.");
      }
      saveSupabaseSession(login);
      const result = await supabaseApi("/api/me");
      return { user: result.user };
    }
    if (path === "/api/login") {
      const login = await supabaseAuth("token?grant_type=password", { email: await usernameEmail(body.username || ""), password: body.password || "" });
      saveSupabaseSession(login);
      const result = await supabaseApi("/api/me");
      return { user: result.user };
    }
    if (path === "/api/logout") {
      const session = getSupabaseSession();
      try {
        if (session.accessToken) await supabaseAuth("logout", {}, session.accessToken);
      } finally { clearSupabaseSession(); }
      return { ok: true };
    }
    if (path === "/api/me" && !getSupabaseSession().accessToken) return { user: null };
    let session = getSupabaseSession();
    let result = await invoke(session.accessToken);
    if (result.response.status === 401 && session.refreshToken) {
      const refreshed = await supabaseAuth("token?grant_type=refresh_token", { refresh_token: session.refreshToken });
      saveSupabaseSession(refreshed);
      session = getSupabaseSession();
      result = await invoke(session.accessToken);
    }
    if (result.response.status === 401 && path === "/api/me") {
      clearSupabaseSession();
      return { user: null };
    }
    if (!result.response.ok) throw new Error(result.data.error || "Không thể hoàn tất thao tác.");
    return result.data;
  }
  async function api(path, options = {}) {
    if (supabaseEnabled) return supabaseApi(path, options);
    const response = await fetch(path, {
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
    });
    const data = response.status === 204 ? {} : await response.json();
    if (!response.ok) throw new Error(data.error || "Không thể hoàn tất thao tác.");
    return data;
  }
  function updateHeader() {
    $("#header-coins").textContent = number(app.user?.coins);
    $("#header-name").textContent = app.user?.username || "";
    $("#header-avatar").innerHTML = app.user?.avatar ? `<img src="${escapeHtml(app.user.avatar)}" alt="">` : escapeHtml(initials(app.user?.username));
    $("#admin-open").classList.toggle("hidden", app.user?.role !== "admin");
    $(".coin-pill").classList.toggle("hidden", ["game", "room"].includes(app.page));
    const soundButton = $("#sound-toggle");
    soundButton.setAttribute("aria-pressed", String(app.soundEnabled));
    soundButton.setAttribute("aria-label", app.soundEnabled ? "Tắt âm thanh" : "Bật âm thanh");
    soundButton.innerHTML = `<span class="sound-icon" aria-hidden="true">${app.soundEnabled ? "♫" : "♪"}</span><span>${app.soundEnabled ? "Âm thanh bật" : "Âm thanh tắt"}</span>`;
  }
  async function refresh() {
    const [me, roomData] = await Promise.all([api("/api/me"), api("/api/rooms")]);
    if (!me.user) {
      app.user = null;
      app.roomId = null;
      sessionStorage.removeItem("tet-vui-room-id");
      sessionStorage.removeItem("tet-vui-away-at");
      $("#main-screen").classList.add("hidden");
      $("#auth-screen").classList.remove("hidden");
      return;
    }
    app.user = me.user;
    app.rooms = roomData.rooms;
    app.refreshErrorShown = false;
    updateHeader();
    if (app.page === "room" && !room(app.roomId)) {
      app.page = "lobby";
      app.roomId = null;
      sessionStorage.removeItem("tet-vui-room-id");
      toast("Phòng đã đóng.", "error");
    }
    render();
  }
  async function initialize() {
    const [me, games] = await Promise.all([api("/api/me"), api("/api/games")]);
    app.user = me.user;
    app.games = games.games;
    if (app.user) {
      if (app.roomId) app.page = "room";
      $("#auth-screen").classList.add("hidden");
      $("#main-screen").classList.remove("hidden");
      if (app.hiddenAt && Date.now() - app.hiddenAt >= 60_000) {
        await expireHiddenSession();
        return;
      }
      await refresh();
      await sendPresence(true);
      app.refreshTimer = window.setInterval(poll, 2200);
    } else {
      app.roomId = null;
      sessionStorage.removeItem("tet-vui-room-id");
      sessionStorage.removeItem("tet-vui-away-at");
    }
  }
  function poll() {
    refresh().catch(() => {
      if (!app.refreshErrorShown) toast("Mất kết nối máy chủ. Đang thử kết nối lại…", "error");
      app.refreshErrorShown = true;
    });
  }
  function render() {
    if (!app.user) return;
    $("#auth-screen").classList.add("hidden");
    $("#main-screen").classList.remove("hidden");
    updateHeader();
    if (app.page === "room" && document.fullscreenElement) {
      const stage = $("#table-stage");
      const template = document.createElement("template");
      template.innerHTML = renderRoom();
      const updatedStage = template.content.querySelector("#table-stage");
      if (stage && updatedStage) stage.innerHTML = updatedStage.innerHTML;
      updateFullscreenButton();
      return;
    }
    const content = $("#page-content");
    if (app.page === "game") content.innerHTML = renderGamePage();
    else if (app.page === "room") content.innerHTML = renderRoom();
    else content.innerHTML = renderLobby();
  }
  function renderGameArt(item) {
    const artClass = { red: "art-red", green: "art-green", gold: "art-gold", pink: "art-pink", purple: "art-purple" }[item.theme];
    const scenes = {
      cards: `<img class="mini-card-photo photo-one" src="${cardImageUrl("A♥")}" alt="Át cơ" loading="lazy"><img class="mini-card-photo photo-two" src="${cardImageUrl("9♠")}" alt="Chín bích" loading="lazy">`,
      blackjack: `<img class="mini-card-photo photo-one" src="${cardImageUrl("K♣")}" alt="Già tép" loading="lazy"><img class="mini-card-photo photo-two" src="${cardImageUrl("A♥")}" alt="Át cơ" loading="lazy">`,
      baucua: '<div class="dice">⚄</div><div class="dice dice-two">⚅</div>',
      loto: '<div class="loto-ball">24</div><div class="loto-ball ball-two">68</div>',
      werewolf: '<div class="wolf-moon"></div><div class="wolf-silhouette">♟</div>',
    };
    return `<div class="game-art ${artClass}">${scenes[item.image]}</div>`;
  }
  function renderLobby() {
    const roomCounts = Object.fromEntries(app.games.map((item) => [item.id, app.rooms.filter((entry) => entry.gameId === item.id && entry.status === "waiting").length]));
    return `
      <section class="hero-banner">
        <div class="hero-copy"><p class="hero-kicker">HỘI XUÂN ĐANG RỘN RÀNG</p><h1>Gom bạn bè, mở cuộc vui.</h1><p>Tiếng cười quanh bàn, những ván chơi thân tình. Chọn trò yêu thích và vào hội ngay thôi.</p></div>
        <div class="hero-stat"><strong>${app.rooms.filter((entry) => entry.status === "playing").length}</strong><span>phòng đang<br>vào cuộc</span></div>
      </section>
      <section class="section-heading"><div><h2>Chọn trò, gặp hội</h2><p>Năm trò chơi quen mà vui, dành cho cả nhóm bạn.</p></div><span class="section-label">GÓC VUI NGÀY TẾT</span></section>
      <section class="game-list">${app.games.map((item) => `
        <article class="game-row">
          ${renderGameArt(item)}
          <div class="game-info"><div class="game-name"><span class="live-dot"></span>${escapeHtml(item.name)}</div><div class="game-subtitle">${escapeHtml(item.subtitle)}</div><div class="game-meta"><span>${item.min}–${item.max} người</span><span>${item.id === "ma-soi" ? "Suy luận" : "Vui cùng bạn"}</span></div></div>
          <div class="game-actions"><span class="room-count"><strong>${roomCounts[item.id]}</strong> phòng chờ</span><button class="button button-primary game-open" data-open-game="${item.id}">Vào trò <span>→</span></button></div>
        </article>`).join("")}</section>
      <div class="quick-links"><button class="text-link" data-open-profile="1">Chỉnh sửa hồ sơ</button>${app.user.role === "admin" ? '<button class="text-link" data-open-admin="1">Quản lý tài khoản</button>' : ""}</div>`;
  }
  function renderGamePage() {
    const currentGame = game(app.gameId);
    if (!currentGame) return renderLobby();
    const rooms = app.rooms.filter((item) => item.gameId === currentGame.id);
    const waiting = rooms.filter((item) => item.status === "waiting");
    const playing = rooms.filter((item) => item.status === "playing");
    return `
      <div class="page-title-row"><button class="back-button" data-nav="lobby" aria-label="Quay lại sảnh">‹</button><div><h1>${escapeHtml(currentGame.name)}</h1><p>${escapeHtml(currentGame.subtitle)} · ${currentGame.min}–${currentGame.max} người mỗi bàn</p></div><span class="subtle-badge">${rooms.length} phòng</span></div>
      <div class="game-page-grid">
        <section class="game-page-card"><h2>Phòng đang mở</h2><p class="card-caption">Chọn một bàn để vào chơi cùng mọi người.</p><div class="room-list">
          ${rooms.length ? rooms.map((entry) => `
            <article class="room-item"><span class="room-symbol">${icons[entry.gameId]}</span><div class="room-details"><strong>${escapeHtml(entry.name)}${entry.private ? " · Có mật mã" : ""}</strong><small>Chủ phòng ${escapeHtml(entry.hostName)} · ${entry.players.length}/${entry.maxPlayers} người · Ván ${entry.round || 1}</small></div><span class="room-state ${entry.status === "playing" ? "playing" : ""}">${entry.status === "playing" ? "Đang chơi" : "Đang chờ"}</span><button class="button button-outline button-small" data-join-room="${entry.id}">${entry.status === "playing" && !["xi-dach", "lo-to"].includes(entry.gameId) ? "Đang chơi" : "Vào phòng"}</button></article>`).join("") : '<div class="empty-state"><div class="empty-mark">◌</div><strong>Chưa có bàn nào đang mở</strong>Hãy tạo phòng đầu tiên và gọi bạn bè vào chơi.</div>'}
        </div></section>
        <aside class="side-card"><h3>Mở một bàn mới</h3><p class="card-caption">Tùy chỉnh nhanh trước khi mời bạn bè.</p>
          <form data-create-room="${currentGame.id}">
            <label class="field-label">Tên phòng<input class="field-input" name="name" maxlength="36" placeholder="Ví dụ: Hội bạn thân"></label>
            <label class="field-label">Số chỗ chơi<select class="field-select" name="maxPlayers">${Array.from({ length: currentGame.max - currentGame.min + 1 }, (_, index) => currentGame.min + index).map((count) => `<option value="${count}" ${count === Math.min(currentGame.max, 4) ? "selected" : ""}>${count} người</option>`).join("")}</select></label>
            <label class="field-label">Mật mã phòng <input class="field-input" name="password" maxlength="32" placeholder="Để trống nếu mở"></label>
            <p class="field-hint">${currentGame.id === "xi-dach" || currentGame.id === "lo-to" ? "Có thể vào giữa ván và chờ lượt kế tiếp." : `Cần ít nhất ${currentGame.min} người để bắt đầu.`}</p>
            <button class="button button-primary button-wide" type="submit">Tạo phòng <span>→</span></button>
          </form>
        </aside>
      </div>
      <section class="game-page-card" style="margin-top:14px"><h2>Đang diễn ra</h2><p class="card-caption">Phòng đã bắt đầu ván chơi.</p><div class="room-list">${playing.length ? playing.map((entry) => `<article class="room-item"><span class="room-symbol">${icons[entry.gameId]}</span><div class="room-details"><strong>${escapeHtml(entry.name)}</strong><small>${entry.players.length}/${entry.maxPlayers} người đang có mặt</small></div><span class="room-state playing">Đang chơi</span>${["xi-dach", "lo-to"].includes(entry.gameId) || entry.players.some((player) => player.id === app.user.id) ? `<button class="button button-outline button-small" data-join-room="${entry.id}">Vào phòng</button>` : ""}</article>`).join("") : '<div class="empty-state">Chưa có ván nào đang diễn ra.</div>'}</div></section>`;
  }
  function renderCenter(currentRoom) {
    const center = currentRoom.center || {};
    let contents = "";
    if (center.type === "cards") {
      const me = currentRoom.players.find((player) => player.id === app.user.id);
      const hand = me?.hand;
      contents = (currentRoom.gameId === "tien-len" && hand ? hand : hand || center.cards || []).slice(0, currentRoom.gameId === "tien-len" ? 13 : 8).map((card) => {
        const cardMarkup = `<span class="playing-card card-photo ${/[♠♣]/.test(card) ? "black" : ""}"><img src="${cardImageUrl(card)}" alt="${escapeHtml(card)}" loading="lazy"><span class="card-fallback" aria-hidden="true">${escapeHtml(card.slice(0, -1))}<small>${escapeHtml(card.slice(-1))}</small></span></span>`;
        return currentRoom.gameId === "tien-len" && currentRoom.currentTurn === app.user.id && currentRoom.status === "playing" ? `<button class="hand-card" data-play-card="${escapeHtml(card)}" aria-label="Đánh lá ${escapeHtml(card)}">${cardMarkup}</button>` : cardMarkup;
      }).join("");
    } else if (center.type === "baucua") {
      contents = (center.results || []).map((face) => `<span class="result-chip">${escapeHtml(face)}</span>`).join("");
    } else if (center.type === "loto") {
      const drawn = center.drawn || [];
      const ticket = currentRoom.players.find((player) => player.id === app.user.id)?.ticket || [];
      contents = `${drawn.slice(-8).map((number) => `<span class="result-chip">${number}</span>`).join("")}${ticket.length ? `<div class="ticket-grid">${ticket.map((number) => `<span class="${drawn.includes(number) ? "drawn" : ""}">${number}</span>`).join("")}</div>` : ""}`;
    } else if (center.type === "werewolf") {
      contents = `<span class="result-chip">${escapeHtml(center.phase || "Đêm")}</span>`;
    }
    let controls = "";
    const isHost = currentRoom.isHost;
    if (currentRoom.status === "finished") {
      controls = isHost ? '<button class="button button-light button-small" data-room-action="next">Ván tiếp theo</button>' : '<span class="table-message">Chờ chủ phòng mở ván tiếp theo</span>';
    } else if (currentRoom.currentPlayerState === "waiting-next") {
      controls = `<span class="table-message">Bạn sẽ vào chơi từ ván tiếp theo</span>`;
    } else if (currentRoom.status === "waiting") {
      controls = isHost ? `<button class="button button-primary button-small" data-room-action="start">Bắt đầu ván</button>` : `<span class="table-message">Đang chờ chủ phòng bắt đầu</span>`;
    } else if (currentRoom.gameId === "xi-dach") {
      controls = currentRoom.currentTurn === app.user.id ? '<button class="button button-light button-small" data-room-action="hit">Rút bài</button><button class="button button-outline button-small" data-room-action="stand">Dằn bài</button>' : '<span class="table-message">Đang chờ lượt người chơi</span>';
    } else if (currentRoom.gameId === "bau-cua") {
      controls = `${faces.map((face) => `<button class="choice-button ${app.selectedBet === face ? "selected" : ""}" data-bet="${face}">${face}</button>`).join("")}${isHost ? '<button class="button button-light button-small" data-room-action="roll">Lắc</button>' : ""}`;
    } else if (currentRoom.gameId === "lo-to") {
      const ticket = currentRoom.players.find((player) => player.id === app.user.id)?.ticket || [];
      const hasLoto = ticket.length > 0 && ticket.every((number) => (currentRoom.center.drawn || []).includes(number));
      controls = `${hasLoto ? '<button class="button button-light button-small" data-room-action="claim">Báo lô tô</button>' : ""}${isHost ? '<button class="button button-light button-small" data-room-action="draw">Gọi số</button>' : '<span class="table-message">Chờ chủ phòng gọi số</span>'}`;
    } else if (currentRoom.gameId === "ma-soi") {
      controls = currentRoom.currentPlayerState !== "playing" ? '<span class="table-message">Bạn đã bị loại khỏi ván</span>' : currentRoom.players.find((player) => player.id === app.user.id)?.hasVoted ? '<span class="table-message">Đã nhận phiếu của bạn, chờ mọi người</span>' : currentRoom.players.filter((player) => player.id !== app.user.id && player.state === "playing").map((player) => `<button class="choice-button" data-vote="${player.id}">${escapeHtml(player.username)}</button>`).join("");
    } else if (currentRoom.gameId === "tien-len") {
      controls = currentRoom.status === "finished" && isHost ? '<button class="button button-light button-small" data-room-action="next">Ván tiếp</button>' : currentRoom.currentTurn === app.user.id ? '<button class="button button-outline button-small" data-room-action="pass">Bỏ lượt</button>' : '<span class="table-message">Đang chờ lượt người chơi</span>';
    }
    return `<div class="table-center"><div class="table-round">${currentRoom.status === "playing" ? `VÁN ${currentRoom.round}` : "BÀN ĐANG CHỜ"}</div><h2>${escapeHtml(game(currentRoom.gameId)?.name || "Bàn chơi")}</h2><p class="table-message">${escapeHtml(center.message || currentRoom.notice || "")}</p><div class="center-content">${contents}</div><div class="game-controls">${controls}</div></div>`;
  }
  function renderRoom() {
    const currentRoom = room();
    if (!currentRoom) return renderLobby();
    const currentGame = game(currentRoom.gameId);
    const hostTitle = currentRoom.gameId === "ma-soi" ? "QUẢN TRÒ" : "NHÀ CÁI";
    const seats = currentRoom.players.map((player, index) => {
      const angle = -Math.PI / 2 + (index * Math.PI * 2) / currentRoom.players.length;
      const left = 50 + 41 * Math.cos(angle);
      const top = 50 + 40 * Math.sin(angle);
      return `<div class="seat ${currentRoom.players.length > 8 ? "compact-seat" : ""}" style="left:${left}%;top:${top}%;transform:translate(-50%,-50%)">${avatar(player)}<div class="seat-info"><strong>${escapeHtml(player.username)}${player.id === app.user.id ? " (bạn)" : ""}</strong><small>${player.state === "waiting-next" ? '<span class="waiting-next">Chờ ván sau</span>' : `${currentRoom.gameId === "xi-dach" && currentRoom.status === "playing" ? `${player.score} điểm · ` : ""}${number(player.coins)} xu`}${player.role ? ` · ${escapeHtml(player.role)}` : ""}</small></div>${player.isHost ? `<span class="seat-host">${hostTitle}</span>` : ""}</div>`;
    }).join("");
    return `
      <div class="page-title-row"><button class="back-button" data-back-game="${currentRoom.gameId}" aria-label="Quay lại">‹</button><div><h1>${escapeHtml(currentRoom.name)}</h1><p>${escapeHtml(currentGame?.name || "")} · ${currentRoom.players.length}/${currentRoom.maxPlayers} người</p></div><span class="subtle-badge">${currentRoom.status === "playing" ? "Đang chơi" : currentRoom.status === "finished" ? "Ván kết thúc" : "Đang chờ"}</span><button class="button button-outline fullscreen-button" id="room-fullscreen" type="button" data-fullscreen aria-pressed="false">Toàn màn hình</button></div>
      <div class="room-layout"><section class="table-stage" id="table-stage"><div class="table-fullscreen-exit"><button class="button button-outline button-small" type="button" data-fullscreen>Thu nhỏ</button></div>${seats}${renderCenter(currentRoom)}</section>
        <aside class="room-sidebar">
          <section class="side-card"><h3>Người chơi</h3><p class="card-caption">${currentRoom.players.length} / ${currentRoom.maxPlayers} chỗ ngồi</p><div class="player-list">${currentRoom.players.map((player) => `<div class="player-line">${avatar(player)}<div><strong>${escapeHtml(player.username)}${player.isHost ? ` · ${currentRoom.gameId === "ma-soi" ? "Quản trò" : "Nhà cái"}` : ""}</strong><small>${player.state === "waiting-next" ? "Chờ ván sau" : player.state === "playing" ? "Đang ở bàn" : escapeHtml(player.state)}</small></div><span class="player-coins">${number(player.coins)} xu</span></div>`).join("")}</div>${currentRoom.status === "waiting" ? `<p class="field-hint">Cần ${currentRoom.minPlayers} người để bắt đầu ván.</p>` : ""}</section>
          <section class="side-card"><h3>Thông tin bàn</h3><div class="player-list"><div class="player-line"><div><strong>Chủ phòng</strong><small>${escapeHtml(currentRoom.hostName)}</small></div></div><div class="player-line"><div><strong>Luật bàn</strong><small>${currentRoom.minPlayers}–${currentRoom.maxPlayers} người</small></div></div><div class="player-line"><div><strong>Ván hiện tại</strong><small>${currentRoom.round || "Chưa bắt đầu"}</small></div></div></div><div class="room-actions">${currentRoom.isHost && currentRoom.status === "finished" ? '<button class="button button-outline button-small" data-room-action="next">Mở ván mới</button>' : ""}<button class="button button-danger button-small" data-leave-room="1">Rời phòng</button></div></section>
        </aside>
      </div>`;
  }
  async function createRoom(form) {
    const values = Object.fromEntries(new FormData(form));
    const result = await api("/api/rooms", { method: "POST", body: JSON.stringify({ ...values, maxPlayers: Number(values.maxPlayers), gameId: form.dataset.createRoom }) });
    app.roomId = result.room.id;
    sessionStorage.setItem("tet-vui-room-id", app.roomId);
    app.page = "room";
    app.selectedBet = "";
    await refresh();
  }
  async function joinRoom(roomId) {
    const entry = app.rooms.find((item) => item.id === roomId);
    const password = entry?.private ? window.prompt("Nhập mật mã phòng") : "";
    if (entry?.private && password === null) return;
    const result = await api(`/api/rooms/${encodeURIComponent(roomId)}/join`, { method: "POST", body: JSON.stringify({ password }) });
    app.roomId = result.room.id;
    sessionStorage.setItem("tet-vui-room-id", app.roomId);
    app.page = "room";
    app.selectedBet = "";
    await refresh();
    if (result.room.players.find((player) => player.id === app.user.id)?.state === "waiting-next") toast("Bạn đã vào phòng, ván sau sẽ bắt đầu cùng mọi người.");
  }
  async function roomAction(action, extra = {}) {
    const result = await api(`/api/rooms/${encodeURIComponent(app.roomId)}/action`, { method: "POST", body: JSON.stringify({ action, ...extra }) });
    app.rooms = app.rooms.map((entry) => entry.id === result.room.id ? result.room : entry);
    render();
  }
  async function toggleRoomFullscreen() {
    const stage = $("#table-stage");
    if (!stage) return;
    if (document.fullscreenElement) {
      await document.exitFullscreen();
      return;
    }
    if (app.fullscreenFallback) {
      app.fullscreenFallback = false;
      document.body.classList.remove("room-fullscreen");
      updateFullscreenButton();
      return;
    }
    if (stage.requestFullscreen) {
      try {
        await stage.requestFullscreen();
        return;
      } catch (error) {
        console.warn("Native fullscreen unavailable; using the expanded table view.", error);
      }
    }
    app.fullscreenFallback = true;
    document.body.classList.add("room-fullscreen");
    updateFullscreenButton();
  }
  function updateFullscreenButton() {
    const expanded = Boolean(document.fullscreenElement) || app.fullscreenFallback;
    document.querySelectorAll("[data-fullscreen]").forEach((button) => {
      button.setAttribute("aria-pressed", String(expanded));
      if (button.id === "room-fullscreen") button.textContent = expanded ? "Thu nhỏ bàn" : "Toàn màn hình";
    });
  }
  async function sendPresence(active, keepalive = false) {
    if (!app.user) return;
    await api("/api/presence", {
      method: "POST",
      body: JSON.stringify({ active }),
      keepalive,
    });
  }
  async function expireHiddenSession() {
    if (!app.user || app.expiringSession || !app.hiddenAt || Date.now() - app.hiddenAt < 60_000) return;
    app.expiringSession = true;
    window.clearInterval(app.refreshTimer);
    try {
      if (app.roomId) await api(`/api/rooms/${encodeURIComponent(app.roomId)}/leave`, { method: "POST", keepalive: true });
    } catch (error) {
      console.warn("Unable to leave the room before the idle session expires.", error);
    }
    try {
      await api("/api/logout", { method: "POST", keepalive: true });
    } catch (error) {
      console.warn("Unable to end the idle session on the server.", error);
    }
    app.user = null;
    app.roomId = null;
    app.page = "lobby";
    app.hiddenAt = 0;
    app.expiringSession = false;
    sessionStorage.removeItem("tet-vui-room-id");
    sessionStorage.removeItem("tet-vui-away-at");
    $("#main-screen").classList.add("hidden");
    $("#auth-screen").classList.remove("hidden");
    toast("Bạn đã được đăng xuất vì rời ứng dụng hơn 1 phút.");
  }
  function handleVisibilityChange() {
    if (!app.user) return;
    if (document.hidden) {
      if (app.hiddenAt) return;
      app.hiddenAt = Date.now();
      sessionStorage.setItem("tet-vui-away-at", String(app.hiddenAt));
      window.clearInterval(app.refreshTimer);
      sendPresence(false).catch((error) => console.warn("Unable to mark the player as away.", error));
      app.departureTimer = window.setTimeout(() => { expireHiddenSession(); }, 60_000);
      return;
    }
    if (!app.hiddenAt) {
      sendPresence(true).catch((error) => console.warn("Unable to restore player presence.", error));
      return;
    }
    const awayFor = Date.now() - app.hiddenAt;
    window.clearTimeout(app.departureTimer);
    app.departureTimer = null;
    if (awayFor >= 60_000) {
      expireHiddenSession();
      return;
    }
    app.hiddenAt = 0;
    sessionStorage.removeItem("tet-vui-away-at");
    sendPresence(true).catch((error) => console.warn("Unable to restore player presence.", error));
    app.refreshTimer = window.setInterval(poll, 2200);
  }
  function showModal(content, wide = false) {
    $("#modal-root").innerHTML = `<div class="modal-backdrop"><section class="modal ${wide ? "modal-wide" : ""}" role="dialog" aria-modal="true">${content}</section></div>`;
    $(".modal-backdrop").addEventListener("click", (event) => {
      if (event.target.classList.contains("modal-backdrop") || event.target.closest("[data-close-modal]")) $("#modal-root").innerHTML = "";
    });
  }
  function openProfile() {
    showModal(`<div class="modal-header"><div><h2>Hồ sơ của bạn</h2><p>Chỉnh ảnh đại diện của ${escapeHtml(app.user.username)}.</p></div><button class="modal-close" data-close-modal aria-label="Đóng">×</button></div>
      <form class="profile-form" id="profile-form"><div class="avatar-edit">${avatar(app.user)}<label class="field-label">Ảnh đại diện<input type="file" name="avatar" accept="image/png,image/jpeg,image/webp,image/gif"><span class="field-hint">Tùy chọn · PNG, JPG, WebP hoặc GIF · tối đa 250 KB</span></label></div><button class="button button-outline button-small" type="button" data-clear-avatar="1">Bỏ ảnh</button><button class="button button-primary" type="submit">Lưu hồ sơ</button></form>`);
    const form = $("#profile-form");
    let avatarValue = app.user.avatar;
    form.elements.avatar.addEventListener("change", () => {
      const file = form.elements.avatar.files[0];
      if (!file) return;
      if (file.size > 250 * 1024) { toast("Ảnh đại diện tối đa 250 KB.", "error"); form.elements.avatar.value = ""; return; }
      const reader = new FileReader();
      reader.onload = () => { avatarValue = reader.result; };
      reader.readAsDataURL(file);
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      try { const result = await api("/api/profile", { method: "PATCH", body: JSON.stringify({ avatar: avatarValue }) }); app.user = result.user; $("#modal-root").innerHTML = ""; updateHeader(); render(); toast("Đã lưu hồ sơ.", "success"); }
      catch (error) { toast(error.message, "error"); }
    });
    $('[data-clear-avatar="1"]', form).addEventListener("click", () => { avatarValue = ""; form.elements.avatar.value = ""; });
  }
  async function openAdmin() {
    try {
      const result = await api("/api/admin/users");
      showModal(`<div class="modal-header"><div><h2>Quản lý tài khoản</h2><p>Điều chỉnh số dư xu, tên tài khoản hoặc xoá tài khoản.</p></div><button class="modal-close" data-close-modal aria-label="Đóng">×</button></div>      <div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Tài khoản</th><th>Số dư xu</th><th>Cộng / trừ</th><th></th></tr></thead><tbody>${result.users.map((user) => `<tr data-admin-user="${user.id}"><td><input data-username value="${escapeHtml(user.username)}" aria-label="Tên tài khoản"><input data-password type="password" placeholder="Mật khẩu mới" aria-label="Mật khẩu mới">${user.role === "admin" ? "<br>Quản trị" : ""}<br><small>${escapeHtml(user.id.slice(0, 8))}</small></td><td><input data-coins type="number" min="0" step="1" value="${user.coins}" aria-label="Số xu"></td><td><input data-adjust type="number" step="1" placeholder="+/-" aria-label="Số xu cộng hoặc trừ"></td><td><div class="admin-actions"><button class="button button-outline button-small" data-save-user>Lưu</button>${user.id !== app.user.id ? '<button class="button button-danger button-small" data-delete-user>Xoá</button>' : ""}</div></td></tr>`).join("")}</tbody></table></div>`, true);
      $("#modal-root").addEventListener("click", async (event) => {
        const row = event.target.closest("[data-admin-user]");
        if (!row) return;
        try {
          if (event.target.closest("[data-save-user]")) {
            const current = Number(row.querySelector("[data-coins]").value);
            const deltaField = row.querySelector("[data-adjust]");
            const delta = deltaField.value === "" ? 0 : Number(deltaField.value);
            const coins = deltaField.value === "" ? current : current + delta;
            if (!Number.isSafeInteger(coins) || coins < 0) throw new Error("Số dư sau điều chỉnh không thể âm.");
            const password = row.querySelector("[data-password]").value;
            const result = await api(`/api/admin/users/${row.dataset.adminUser}`, { method: "PATCH", body: JSON.stringify({ coins, username: row.querySelector("[data-username]").value, ...(password ? { password } : {}) }) });
            row.querySelector("[data-coins]").value = result.user.coins;
            row.querySelector("[data-username]").value = result.user.username;
            row.querySelector("[data-password]").value = "";
            deltaField.value = "";
            if (result.user.id === app.user.id) { app.user = result.user; updateHeader(); }
            toast("Đã cập nhật tài khoản.", "success");
          }
          if (event.target.closest("[data-delete-user]") && window.confirm("Bạn chắc chắn muốn xoá tài khoản này?")) {
            await api(`/api/admin/users/${row.dataset.adminUser}`, { method: "DELETE" });
            row.remove();
            toast("Đã xoá tài khoản.", "success");
          }
        } catch (error) { toast(error.message, "error"); }
      });
    } catch (error) { toast(error.message, "error"); }
  }

  document.addEventListener("click", async (event) => {
    const target = event.target.closest("button");
    if (!target) return;
    if (target.id === "sound-toggle") {
      app.soundEnabled = !app.soundEnabled;
      localStorage.setItem("tet-vui-sound", app.soundEnabled ? "on" : "off");
      updateHeader();
      if (app.soundEnabled) playSound("win");
      return;
    }
    if (target.hasAttribute("data-fullscreen")) {
      playSound("tap");
      toggleRoomFullscreen().catch((error) => toast(error.message || "Không thể mở toàn màn hình.", "error"));
      return;
    }
    playSound(target.hasAttribute("data-play-card") ? "card" : "tap");
    try {
      if (target.dataset.authTab) {
        app.authMode = target.dataset.authTab;
        document.querySelectorAll(".auth-tab").forEach((tab) => {
          const active = tab.dataset.authTab === app.authMode;
          tab.classList.toggle("active", active);
          tab.setAttribute("aria-selected", String(active));
        });
        const confirm = $(".confirm-field");
        confirm.classList.toggle("hidden", app.authMode !== "register");
        confirm.querySelector("input").required = app.authMode === "register";
        const form = $("#auth-form");
        form.elements.password.autocomplete = app.authMode === "register" ? "new-password" : "current-password";
        form.querySelectorAll('input[type="password"], input[type="text"][name="password"], input[type="text"][name="confirmPassword"]').forEach((input) => { input.type = "password"; });
        form.querySelector("[data-show-password]").checked = false;
        $("#auth-submit").innerHTML = app.authMode === "register" ? "Tạo tài khoản <span>→</span>" : "Vào sảnh <span>→</span>";
        updatePasswordMatch();
        $("#auth-error").textContent = "";
      } else if (target.dataset.nav === "lobby") {
        if (app.roomId) await api(`/api/rooms/${encodeURIComponent(app.roomId)}/leave`, { method: "POST" });
        sessionStorage.removeItem("tet-vui-room-id");
        app.page = "lobby"; app.roomId = null; render();
      } else if (target.dataset.openGame) {
        app.gameId = target.dataset.openGame; app.page = "game"; render();
      } else if (target.dataset.joinRoom) await joinRoom(target.dataset.joinRoom);
      else if (target.dataset.backGame) {
        if (app.roomId) await api(`/api/rooms/${encodeURIComponent(app.roomId)}/leave`, { method: "POST" });
        sessionStorage.removeItem("tet-vui-room-id");
        app.gameId = target.dataset.backGame; app.page = "game"; app.roomId = null; render();
      }
      else if (target.dataset.roomAction) await roomAction(target.dataset.roomAction);
      else if (target.dataset.playCard) await roomAction("play-card", { card: target.dataset.playCard });
      else if (target.dataset.bet) { app.selectedBet = target.dataset.bet; await roomAction("bet", { choice: app.selectedBet }); }
      else if (target.dataset.vote) await roomAction("vote", { target: target.dataset.vote });
      else if (target.dataset.leaveRoom) {
        await api(`/api/rooms/${encodeURIComponent(app.roomId)}/leave`, { method: "POST" });
        sessionStorage.removeItem("tet-vui-room-id");
        app.page = "game"; app.roomId = null; await refresh();
      } else if (target.id === "profile-open" || target.dataset.openProfile) openProfile();
      else if (target.id === "admin-open" || target.dataset.openAdmin) await openAdmin();
      else if (target.id === "logout-button") {
        if (app.roomId) await api(`/api/rooms/${encodeURIComponent(app.roomId)}/leave`, { method: "POST" });
        await api("/api/logout", { method: "POST" });
        window.clearInterval(app.refreshTimer);
        window.clearTimeout(app.departureTimer);
        sessionStorage.removeItem("tet-vui-room-id");
        sessionStorage.removeItem("tet-vui-away-at");
        app.hiddenAt = 0;
        app.user = null; app.page = "lobby";
        $("#main-screen").classList.add("hidden"); $("#auth-screen").classList.remove("hidden");
      }
    } catch (error) { toast(error.message, "error"); }
  });
  document.addEventListener("error", (event) => {
    if (!(event.target instanceof HTMLImageElement) || !event.target.closest(".card-photo, .game-art")) return;
    event.target.classList.add("image-unavailable");
  }, true);
  document.addEventListener("submit", async (event) => {
    if (event.target.id === "auth-form") {
      event.preventDefault();
      const form = event.target;
      const body = Object.fromEntries(new FormData(form));
      const path = app.authMode === "register" ? "/api/register" : "/api/login";
      if (app.authMode === "register" && body.password !== body.confirmPassword) {
        updatePasswordMatch();
        $("#auth-error").textContent = "Hai mật khẩu chưa khớp. Hãy nhập lại cho giống hệt.";
        return;
      }
      try {
        const result = await api(path, { method: "POST", body: JSON.stringify(body) });
        app.user = result.user;
        $("#auth-error").textContent = "";
        $("#auth-screen").classList.add("hidden"); $("#main-screen").classList.remove("hidden");
        if (!app.games.length) app.games = (await api("/api/games")).games;
        await refresh();
        window.clearInterval(app.refreshTimer);
        app.refreshTimer = window.setInterval(poll, 2200);
      } catch (error) { $("#auth-error").textContent = error.message; }
    }
    if (event.target.matches("[data-create-room]")) {
      event.preventDefault();
      try { await createRoom(event.target); } catch (error) { toast(error.message, "error"); }
    }
  });
  document.addEventListener("change", (event) => {
    if (!event.target.matches("[data-show-password]")) return;
    $("#auth-form").querySelectorAll('input[name="password"], input[name="confirmPassword"]').forEach((input) => {
      input.type = event.target.checked ? "text" : "password";
    });
  });
  document.addEventListener("visibilitychange", handleVisibilityChange);
  window.addEventListener("pagehide", () => {
    if (app.user && !app.hiddenAt) {
      app.hiddenAt = Date.now();
      sessionStorage.setItem("tet-vui-away-at", String(app.hiddenAt));
      sendPresence(false, true).catch((error) => console.warn("Unable to preserve departure time.", error));
    }
  });
  window.addEventListener("pageshow", handleVisibilityChange);
  document.addEventListener("fullscreenchange", () => {
    app.fullscreenFallback = false;
    document.body.classList.remove("room-fullscreen");
    updateFullscreenButton();
    if (!document.fullscreenElement && app.user) render();
  });
  function updatePasswordMatch() {
    if (app.authMode !== "register") {
      $("#password-match").textContent = "";
      $("#password-match").className = "password-match";
      $("#auth-submit").disabled = false;
      return;
    }
    const form = $("#auth-form");
    const password = form.elements.password.value;
    const confirmation = form.elements.confirmPassword.value;
    const match = Boolean(password && confirmation && password === confirmation);
    const message = !confirmation ? "Nhập lại mật khẩu để xác nhận." : match ? "Hai mật khẩu khớp." : "Hai mật khẩu chưa khớp.";
    $("#password-match").textContent = message;
    $("#password-match").className = `password-match ${match ? "matched" : "not-matched"}`;
    $("#auth-submit").disabled = !match;
  }
  document.addEventListener("input", (event) => {
    if (event.target.matches('#auth-form input[name="password"], #auth-form input[name="confirmPassword"]')) updatePasswordMatch();
  });
  initialize().catch((error) => {
    $("#auth-error").textContent = error.message;
    if (!navigator.onLine) $("#auth-error").textContent = "Không thể kết nối máy chủ. Vui lòng tải lại trang khi máy chủ sẵn sàng.";
  });
})();
