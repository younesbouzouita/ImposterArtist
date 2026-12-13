'use strict';
/* الرسّام الدخيل — خادم اللعبة (Node.js بلا أي اعتماديات)
   HTTP للملفات الثابتة + WebSocket يدوي للّعب الفوري. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Words = require('./server/words');

const PORT = process.env.PORT || 3000;
const PUB = path.join(__dirname, 'public');
const MAX_PLAYERS = 8, MIN_PLAYERS = 2;
const COLORS = 8, AVATARS = 8;
const EMOJIS = ['😂', '😮', '🤔', '😈', '👍', '🔥', '😱', '🤐'];

/* ───────── ملفات ثابتة ───────── */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
};
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/healthz') { res.writeHead(200); return res.end('ok'); }
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(PUB, p));
  if (!file.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('404'); }
    const ext = path.extname(file).toLowerCase();
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': st.size };
    headers['Cache-Control'] = ext === '.html' || ext === '.js' || ext === '.css' ? 'no-cache' : 'public, max-age=86400';
    res.writeHead(200, headers);
    fs.createReadStream(file).pipe(res);
  });
});

/* ───────── WebSocket يدوي (RFC 6455) ───────── */
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
function wsFrame(op, data) {
  const len = data.length; let h;
  if (len < 126) h = Buffer.from([0x80 | op, len]);
  else if (len < 65536) { h = Buffer.alloc(4); h[0] = 0x80 | op; h[1] = 126; h.writeUInt16BE(len, 2); }
  else { h = Buffer.alloc(10); h[0] = 0x80 | op; h[1] = 127; h.writeBigUInt64BE(BigInt(len), 2); }
  return Buffer.concat([h, data]);
}

class Conn {
  constructor(socket) {
    this.socket = socket; this.buf = Buffer.alloc(0); this.frag = []; this.alive = true;
    this.lastPong = Date.now(); this.player = null; this.room = null; this.msgCount = 0; this.msgWin = Date.now();
    socket.setNoDelay(true);
    socket.on('data', d => this.onData(d));
    socket.on('close', () => this.onClose());
    socket.on('error', () => this.onClose());
  }
  send(obj) {
    if (!this.alive) return;
    try { this.socket.write(wsFrame(1, Buffer.from(JSON.stringify(obj)))); } catch (e) { /* ignore */ }
  }
  close() { if (!this.alive) return; try { this.socket.write(wsFrame(8, Buffer.alloc(0))); } catch (e) { /* */ } this.socket.destroy(); this.onClose(); }
  onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    for (;;) {
      const b = this.buf; if (b.length < 2) return;
      const fin = !!(b[0] & 0x80), op = b[0] & 0x0f, masked = !!(b[1] & 0x80);
      let len = b[1] & 0x7f, off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10; }
      if (len > 262144) return this.close();
      const need = off + (masked ? 4 : 0) + len; if (b.length < need) return;
      const payload = Buffer.from(b.subarray(off + (masked ? 4 : 0), need));
      if (masked) { const m = b.subarray(off, off + 4); for (let i = 0; i < payload.length; i++) payload[i] ^= m[i & 3]; }
      this.buf = b.subarray(need);
      if (op === 8) return this.close();
      if (op === 9) { try { this.socket.write(wsFrame(10, payload)); } catch (e) { /* */ } continue; }
      if (op === 10) { this.lastPong = Date.now(); continue; }
      if (op === 0 || op === 1 || op === 2) {
        if (op !== 0) this.frag = [];
        this.frag.push(payload);
        if (fin) { const full = Buffer.concat(this.frag); this.frag = []; this.onMessage(full.toString('utf8')); }
      }
    }
  }
  onMessage(txt) {
    const now = Date.now();
    if (now - this.msgWin > 5000) { this.msgWin = now; this.msgCount = 0; }
    if (++this.msgCount > 700) return; // حماية من الإغراق
    let m; try { m = JSON.parse(txt); } catch (e) { return; }
    if (!m || typeof m.t !== 'string') return;
    try { handle(this, m); } catch (e) { console.error('handler error', e); }
  }
  onClose() {
    if (!this.alive) return; this.alive = false;
    const p = this.player, r = this.room;
    if (p && r && p.conn === this) { p.conn = null; p.connected = false; p.lastSeen = Date.now(); onDisconnect(r, p); }
  }
}

server.on('upgrade', (req, socket) => {
  if (req.url.split('?')[0] !== '/ws' || !req.headers['sec-websocket-key']) { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + WS_GUID).digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  new Conn(socket);
});

/* ───────── الغرف واللاعبون ───────── */
const rooms = new Map();
const rnd = n => Math.floor(Math.random() * n);
const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1);[a[i], a[j]] = [a[j], a[i]]; } return a; };
const uid = () => crypto.randomBytes(4).toString('hex');
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);

function defaultSettings() {
  return { strokes: 2, turnTime: 20, discussTime: 60, endMode: 'rounds', endRounds: 5, endPoints: 15, endMinutes: 20, impostors: 1, customMode: 'off', customWords: [], cats: Words.CATEGORIES.filter(c => c.id !== 'hard').map(c => c.id) };
}

function newRoom() {
  let code; do { code = String(1000 + rnd(9000)); } while (rooms.has(code));
  const room = {
    code, players: [], hostId: null, settings: defaultSettings(), phase: 'lobby', round: null, roundNo: 0,
    used: new Set(), impostorDone: [], startedAt: 0, endNow: false, timer: null, until: 0, chat: [], created: Date.now(),
  };
  rooms.set(code, room); return room;
}

function addPlayer(room, conn, name, avatar) {
  const takenC = new Set(room.players.map(p => p.color)), takenA = new Set(room.players.map(p => p.avatar));
  let color = 0; while (takenC.has(color) && color < COLORS) color++;
  avatar = Number.isInteger(avatar) && avatar >= 0 && avatar < AVATARS ? avatar : rnd(AVATARS);
  if (takenA.has(avatar)) { for (let i = 0; i < AVATARS; i++) { if (!takenA.has(i)) { avatar = i; break; } } }
  const p = {
    id: uid(), token: crypto.randomBytes(12).toString('hex'), name: clean(name, 14) || ('لاعب ' + (room.players.length + 1)),
    avatar, color: color % COLORS, score: 0, conn, connected: true, lastSeen: Date.now(), inRound: false, voice: false,
    lastChat: 0, lastReact: 0,
  };
  room.players.push(p);
  if (!room.hostId) room.hostId = p.id;
  conn.player = p; conn.room = room;
  return p;
}

const byId = (room, id) => room.players.find(p => p.id === id);
const connected = room => room.players.filter(p => p.connected);

function setTimer(room, ms, fn) {
  clearTimeout(room.timer); room.until = ms ? Date.now() + ms : 0;
  room.timer = ms ? setTimeout(() => { try { fn(); } catch (e) { console.error(e); } }, ms) : null;
}

/* ───────── لقطة الحالة لكل لاعب ───────── */
function snapshot(room, viewer) {
  const R = room.round; const showReveal = R && ['reveal', 'guess', 'result'].includes(room.phase);
  const s = {
    t: 'state', now: Date.now(), code: room.code, phase: room.phase, hostId: room.hostId, you: viewer.id,
    settings: room.settings, until: room.until, roundNo: room.roundNo, startedAt: room.startedAt, endNow: room.endNow,
    players: room.players.map(p => ({ id: p.id, name: p.name, avatar: p.avatar, color: p.color, score: p.score, connected: p.connected, voice: p.voice, inRound: p.inRound })),
  };
  if (room.phase === 'lobby' || room.phase === 'final') s.cats = Words.listPublic();
  if (R) {
    s.round = {
      n: R.n, category: R.category, order: R.order, turn: R.turn, turnsTotal: R.turnsTotal, strokesPer: room.settings.strokes,
      seen: [...R.seen], ready: [...R.ready], skip: [...R.skip], voted: Object.keys(R.votes),
      reveal: showReveal ? R.reveal : null, result: room.phase === 'result' || room.phase === 'final' ? R.result : null,
    };
    if (R.order.includes(viewer.id)) {
      s.secret = R.impostorIds.includes(viewer.id) ? { role: 'impostor', mates: R.impostorIds.filter(i => i !== viewer.id) } : { role: 'painter', word: R.word };
    }
  }
  if (room.phase === 'final') s.final = room.players.slice().sort((a, b) => b.score - a.score).map(p => p.id);
  return s;
}
function sendState(room, p) { if (p.conn) p.conn.send(snapshot(room, p)); }
function broadcast(room) { for (const p of room.players) sendState(room, p); }
function emit(room, obj, exceptId) { for (const p of room.players) if (p.conn && p.id !== exceptId) p.conn.send(obj); }
function syncStrokes(room, p) {
  const R = room.round; if (!p.conn) return;
  p.conn.send({ t: 'sync', n: R ? R.n : 0, strokes: R ? R.strokes : [], live: R && R.live ? R.live : null, chat: room.chat.slice(-30) });
}

/* ───────── سير الجولة ───────── */
function startRound(room) {
  const ps = connected(room);
  if (ps.length < MIN_PLAYERS) return 'تحتاج ' + MIN_PLAYERS + ' لاعبين متصلين على الأقل';
  room.players.forEach(p => { p.inRound = p.connected; });
  const parts = room.players.filter(p => p.inRound);
  let pool = parts.filter(p => !room.impostorDone.includes(p.id));
  if (!pool.length) { room.impostorDone = []; pool = parts; }
  const nImp = room.settings.impostors === 2 && parts.length >= 6 ? 2 : 1;
  const impIds = [];
  for (let k = 0; k < nImp; k++) {
    let cand = pool.filter(p => !impIds.includes(p.id)); if (!cand.length) cand = parts.filter(p => !impIds.includes(p.id));
    const pick = cand[rnd(cand.length)]; impIds.push(pick.id); room.impostorDone.push(pick.id);
  }
  const imp = byId(room, impIds[0]);
  const cw = room.settings.customWords || [], cm = room.settings.customMode;
  let w;
  if (cw.length && (cm === 'only' || (cm === 'mix' && Math.random() < 0.5))) {
    const fresh = cw.filter(x => !room.used.has('c:' + x)); const list = fresh.length ? fresh : cw; const word = list[rnd(list.length)]; room.used.add('c:' + word);
    w = { category: { id: 'custom', name: 'كلمات المضيف', icon: '✍️' }, word, aliases: [word] };
  } else w = Words.drawWord(room.settings.cats, room.used);
  room.roundNo++;
  room.round = {
    n: room.roundNo, category: { id: w.category.id, name: w.category.name, icon: w.category.icon }, word: w.word, aliases: w.aliases,
    impostorId: imp.id, impostorIds: impIds, skip: new Set(), order: shuffle(parts.map(p => p.id)), turn: -1, turnsTotal: parts.length * room.settings.strokes,
    strokes: [], live: null, seen: new Set(), ready: new Set(), votes: {}, reveal: null, result: null,
  };
  room.phase = 'roles';
  setTimer(room, 40000, () => startDraw(room));
  broadcast(room); room.players.forEach(p => syncStrokes(room, p));
  return null;
}

function startDraw(room) { room.phase = 'draw'; room.round.skip = new Set(); nextTurn(room); }

function currentDrawer(room) {
  const R = room.round; if (!R || R.turn < 0 || R.turn >= R.turnsTotal) return null;
  return R.order[R.turn % R.order.length];
}

function nextTurn(room) {
  const R = room.round; R.live = null; R.turn++;
  if (R.turn >= R.turnsTotal) return startDiscuss(room);
  const p = byId(room, currentDrawer(room));
  const ms = p && p.connected ? (room.settings.turnTime + 1.5) * 1000 : 1200;
  setTimer(room, ms, () => { commitLive(room); nextTurn(room); });
  broadcast(room);
}

function commitLive(room) {
  const R = room.round; if (!R || !R.live) return null;
  const st = R.live; R.live = null;
  if (st.pts.length >= 2) { R.strokes.push(st); return st; }
  return null;
}

function startDiscuss(room) {
  const R = room.round; R.ready = new Set(); R.skip = new Set(); room.phase = 'discuss';
  setTimer(room, room.settings.discussTime * 1000, () => startVote(room));
  broadcast(room);
}

function startVote(room) {
  const R = room.round; R.votes = {}; room.phase = 'vote';
  setTimer(room, 30000, () => tally(room));
  broadcast(room);
}

function tally(room) {
  const R = room.round; const counts = {};
  for (const t of Object.values(R.votes)) counts[t] = (counts[t] || 0) + 1;
  let max = 0, accused = null, tie = false;
  for (const [id, c] of Object.entries(counts)) { if (c > max) { max = c; accused = id; tie = false; } else if (c === max) tie = true; }
  if (tie) accused = null;
  const caught = !!accused && R.impostorIds.includes(accused);
  R.reveal = { votes: R.votes, counts, accusedId: accused, caught, tie };
  room.phase = 'reveal';
  const ms = 2500 + R.order.length * 650 + 3200;
  setTimer(room, ms, () => { if (caught) startGuess(room); else finishRound(room, false, null); });
  broadcast(room);
}

function startGuess(room) {
  room.phase = 'guess';
  setTimer(room, 25000, () => finishRound(room, false, ''));
  broadcast(room);
}

function endReached(room) {
  const st = room.settings;
  if (st.endMode === 'rounds') return room.roundNo >= st.endRounds;
  if (st.endMode === 'points') return room.players.some(p => p.score >= st.endPoints);
  if (st.endMode === 'time') return room.startedAt && Date.now() - room.startedAt >= st.endMinutes * 60000;
  return false;
}
function goFinal(room) { room.endNow = false; room.phase = 'final'; setTimer(room, 0); broadcast(room); }
function finishRound(room, guessRight, guess) {
  const R = room.round; const rv = R.reveal; const deltas = {}; const ids = R.impostorIds; const imp = R.impostorId;
  R.order.forEach(id => { deltas[id] = 0; });
  const voterOk = id => ids.includes(rv.votes[id]);
  let outcome, reason;
  if (!rv.caught) {
    outcome = 'impostor'; reason = rv.tie ? 'tie' : (rv.accusedId ? 'wrong' : 'none'); ids.forEach(i => { deltas[i] = 3; });
    R.order.forEach(id => { if (!ids.includes(id) && voterOk(id)) deltas[id] += 1; });
  } else if (guessRight) {
    outcome = 'impostor'; reason = 'guessed'; ids.forEach(i => { deltas[i] = 2; });
    R.order.forEach(id => { if (!ids.includes(id) && voterOk(id)) deltas[id] += 1; });
  } else {
    outcome = 'painters'; reason = 'caught';
    R.order.forEach(id => { if (!ids.includes(id)) deltas[id] += voterOk(id) ? 2 : 1; });
  }
  for (const [id, d] of Object.entries(deltas)) { const p = byId(room, id); if (p) p.score += d; }
  R.result = { outcome, reason, impostorId: imp, impostorIds: ids, word: R.word, guess: guess || '', guessRight: !!guessRight, deltas };
  room.phase = 'result'; setTimer(room, 0);
  room.endNow = !!endReached(room);
  if (room.endNow) setTimer(room, 30000, () => goFinal(room));
  broadcast(room);
}

function backToLobby(room, note) {
  clearTimeout(room.timer); room.timer = null; room.until = 0;
  room.phase = 'lobby'; room.round = null; room.players.forEach(p => { p.inRound = false; });
  broadcast(room); if (note) emit(room, { t: 'toast', msg: note });
}

/* فحص التقدّم المبكر عندما يكمل الجميع */
function checkProgress(room) {
  const R = room.round; if (!R) return;
  const live = R.order.filter(id => { const p = byId(room, id); return p && p.connected; });
  if (room.phase === 'roles' && live.every(id => R.seen.has(id))) startDraw(room);
  else if ((room.phase === 'draw' || room.phase === 'discuss') && live.length && R.skip.size > live.length / 2 && [...R.skip].filter(i => live.includes(i)).length > live.length / 2) { if (room.phase === 'draw') commitLive(room); startVote(room); }
  else if (room.phase === 'discuss' && live.length && live.every(id => R.ready.has(id))) startVote(room);
  else if (room.phase === 'vote' && live.length && live.every(id => R.votes[id])) tally(room);
  else if (room.phase === 'guess') { const p = byId(room, R.reveal && R.reveal.accusedId); if (!p || !p.connected) finishRound(room, false, ''); }
}

function onDisconnect(room, p) {
  if (room.hostId === p.id) {
    const nh = connected(room)[0]; if (nh) room.hostId = nh.id;
  }
  p.voice = false;
  if (room.phase !== 'lobby') emit(room, { t: 'toast', msg: '📴 ' + p.name + ' انقطع اتصاله' }, p.id);
  const R = room.round;
  if (R && ['roles', 'draw', 'discuss', 'vote', 'reveal', 'guess'].includes(room.phase)) {
    const live = R.order.filter(id => { const q = byId(room, id); return q && q.connected; });
    if (live.length < MIN_PLAYERS) return backToLobby(room, 'انسحب لاعبون، أُلغيت الجولة');
    if (room.phase === 'draw' && currentDrawer(room) === p.id) { setTimer(room, 1200, () => { commitLive(room); nextTurn(room); }); }
    checkProgress(room);
  }
  if (!connected(room).length) { room.emptySince = Date.now(); }
  broadcast(room);
}

/* ───────── معالجة الرسائل ───────── */
function err(conn, msg, code) { conn.send({ t: 'error', msg, code }); }

function handle(conn, m) {
  const t = m.t;
  if (t === 'ping') return conn.send({ t: 'pong', now: Date.now() });

  if (t === 'create') {
    if (conn.room) return;
    if (rooms.size > 800) return err(conn, 'الخادم ممتلئ، حاول لاحقًا');
    const room = newRoom(); const p = addPlayer(room, conn, m.name, m.avatar);
    conn.send({ t: 'joined', code: room.code, id: p.id, token: p.token });
    broadcast(room); syncStrokes(room, p); return;
  }
  if (t === 'join') {
    if (conn.room) return;
    const room = rooms.get(String(m.code || '').trim());
    if (!room) return err(conn, 'لا توجد غرفة بهذا الكود', 'noroom');
    if (room.players.length >= MAX_PLAYERS) return err(conn, 'الغرفة ممتلئة (الحد الأقصى ' + MAX_PLAYERS + ')');
    const p = addPlayer(room, conn, m.name, m.avatar);
    conn.send({ t: 'joined', code: room.code, id: p.id, token: p.token });
    broadcast(room); syncStrokes(room, p); emit(room, { t: 'sfx', k: 'join' }, p.id); return;
  }
  if (t === 'resume') {
    const room = rooms.get(String(m.code || ''));
    const p = room && room.players.find(x => x.token === m.token);
    if (!p) return err(conn, 'انتهت الجلسة', 'noroom');
    if (p.conn && p.conn !== conn) { p.conn.player = null; p.conn.close(); }
    p.conn = conn; p.connected = true; conn.player = p; conn.room = room; room.emptySince = 0;
    conn.send({ t: 'joined', code: room.code, id: p.id, token: p.token, resumed: true });
    broadcast(room); syncStrokes(room, p); return;
  }

  const room = conn.room, me = conn.player; if (!room || !me) return;
  const R = room.round; const isHost = room.hostId === me.id;

  switch (t) {
    case 'settings': {
      if (!isHost || room.phase !== 'lobby') return;
      const s = room.settings;
      if ([1, 2, 3].includes(m.strokes)) s.strokes = m.strokes;
      if ([15, 20, 30, 45].includes(m.turnTime)) s.turnTime = m.turnTime;
      if ([30, 60, 90, 120].includes(m.discussTime)) s.discussTime = m.discussTime;
      if (['rounds', 'points', 'time', 'open'].includes(m.endMode)) s.endMode = m.endMode;
      if ([3, 5, 10, 15].includes(m.endRounds)) s.endRounds = m.endRounds;
      if ([10, 15, 20, 30].includes(m.endPoints)) s.endPoints = m.endPoints;
      if ([10, 20, 30, 45].includes(m.endMinutes)) s.endMinutes = m.endMinutes;
      if ([1, 2].includes(m.impostors)) s.impostors = m.impostors;
      if (['off', 'mix', 'only'].includes(m.customMode)) s.customMode = m.customMode;
      if (Array.isArray(m.customWords)) s.customWords = [...new Set(m.customWords.map(w => clean(w, 24)).filter(Boolean))].slice(0, 60);
      if (s.customMode !== 'off' && !s.customWords.length) s.customMode = 'off';
      if (Array.isArray(m.cats)) {
        const ids = m.cats.filter(id => Words.CATEGORIES.some(c => c.id === id));
        if (ids.length) s.cats = ids;
      }
      return broadcast(room);
    }
    case 'profile': {
      if (room.phase !== 'lobby') return;
      if (m.name) me.name = clean(m.name, 14) || me.name;
      if (Number.isInteger(m.avatar) && m.avatar >= 0 && m.avatar < 8) me.avatar = m.avatar;
      return broadcast(room);
    }
    case 'kick': {
      if (!isHost || room.phase === 'draw') return;
      const v = byId(room, m.id); if (!v || v.id === me.id) return;
      if (v.conn) { v.conn.send({ t: 'kicked' }); v.conn.player = null; v.conn.room = null; }
      room.players = room.players.filter(p => p !== v);
      if (R) { R.order = R.order.filter(id => id !== v.id); }
      if (room.phase !== 'lobby' && R && R.order.length < MIN_PLAYERS) return backToLobby(room, 'أُلغيت الجولة');
      return broadcast(room);
    }
    case 'start': {
      if (!isHost || room.phase !== 'lobby') return;
      room.players.forEach(p => { p.score = p.score; });
      const e = startRound(room); if (e) err(conn, e); else if (!room.startedAt) room.startedAt = Date.now(); return;
    }
    case 'next': {
      if (!isHost || room.phase !== 'result') return;
      // أزل المنسحبين طويلًا
      room.players = room.players.filter(p => p.connected || Date.now() - p.lastSeen < 120000);
      if (room.endNow) return goFinal(room);
      const e = startRound(room); if (e) { backToLobby(room, e); } return;
    }
    case 'endgame': {
      if (!isHost || room.phase !== 'result') return;
      return goFinal(room);
    }
    case 'again': {
      if (!isHost || room.phase !== 'final') return;
      room.players.forEach(p => { p.score = 0; }); room.impostorDone = []; room.roundNo = 0; room.used.clear(); room.startedAt = 0; room.endNow = false;
      return backToLobby(room);
    }
    case 'leave': {
      room.players = room.players.filter(p => p !== me);
      conn.player = null; conn.room = null;
      if (room.hostId === me.id) { const nh = connected(room)[0] || room.players[0]; room.hostId = nh ? nh.id : null; }
      if (R && room.phase !== 'lobby' && room.phase !== 'result' && room.phase !== 'final') {
        R.order = R.order.filter(id => id !== me.id);
        if (R.order.length < MIN_PLAYERS) return backToLobby(room, 'انسحب لاعبون، أُلغيت الجولة');
      }
      if (!room.players.length) { clearTimeout(room.timer); rooms.delete(room.code); return; }
      return broadcast(room);
    }
    case 'seen': {
      if (room.phase !== 'roles' || !R || !R.order.includes(me.id)) return;
      R.seen.add(me.id); broadcast(room); return checkProgress(room);
    }
    /* الرسم */
    case 'ds': {
      if (room.phase !== 'draw' || currentDrawer(room) !== me.id || R.live) return;
      const x = clamp(m.x), y = clamp(m.y);
      R.live = { p: me.id, pts: [x, y] };
      return emit(room, { t: 'ds', p: me.id, x, y }, me.id);
    }
    case 'dp': {
      if (room.phase !== 'draw' || currentDrawer(room) !== me.id || !R.live || !Array.isArray(m.a)) return;
      const a = m.a.slice(0, 200).map(clamp);
      if (R.live.pts.length + a.length > 6000) return;
      for (const v of a) R.live.pts.push(v);
      return emit(room, { t: 'dp', p: me.id, a }, me.id);
    }
    case 'de': {
      if (room.phase !== 'draw' || currentDrawer(room) !== me.id || !R.live) return;
      if (Array.isArray(m.a)) { const a = m.a.slice(0, 200).map(clamp); for (const v of a) R.live.pts.push(v); }
      if (R.live.pts.length === 2) R.live.pts.push(R.live.pts[0], R.live.pts[1]); // نقطة
      const st = commitLive(room);
      emit(room, { t: 'de', p: me.id, stroke: st });
      return nextTurn(room);
    }
    case 'skip': {
      if (!['draw', 'discuss'].includes(room.phase) || !R.order.includes(me.id)) return;
      if (R.skip.has(me.id)) R.skip.delete(me.id); else R.skip.add(me.id);
      broadcast(room); return checkProgress(room);
    }
    case 'ready': {
      if (room.phase !== 'discuss' || !R.order.includes(me.id)) return;
      if (R.ready.has(me.id)) R.ready.delete(me.id); else R.ready.add(me.id);
      broadcast(room); return checkProgress(room);
    }
    case 'vote': {
      if (room.phase !== 'vote' || !R.order.includes(me.id) || R.votes[me.id]) return;
      if (!R.order.includes(m.target) || m.target === me.id) return;
      R.votes[me.id] = m.target; broadcast(room); return checkProgress(room);
    }
    case 'guess': {
      if (room.phase !== 'guess' || !R.reveal || me.id !== R.reveal.accusedId) return;
      const g = clean(m.text, 40); const ok = Words.matches(g, R.aliases);
      return finishRound(room, ok, g);
    }
    case 'chat': {
      if (room.phase === 'draw') return err(conn, '🤐 الصمت أثناء الرسم!');
      const now = Date.now(); if (now - me.lastChat < 600) return; me.lastChat = now;
      const text = clean(m.text, 90); if (!text) return;
      const msg = { id: uid(), p: me.id, text, ts: now };
      room.chat.push(msg); if (room.chat.length > 60) room.chat.shift();
      return emit(room, { t: 'chat', msg });
    }
    case 'react': {
      const now = Date.now(); if (now - me.lastReact < 350) return; me.lastReact = now;
      if (!EMOJIS.includes(m.e)) return;
      return emit(room, { t: 'react', p: me.id, e: m.e });
    }
    case 'voice': {
      me.voice = !!m.on; return broadcast(room);
    }
    case 'rtc': {
      const to = byId(room, m.to); if (!to || !to.conn) return;
      return to.conn.send({ t: 'rtc', from: me.id, data: m.data });
    }
  }
}
function clamp(v) { v = Math.round(Number(v)); if (!(v >= 0)) return 0; return v > 1000 ? 1000 : v; }

/* ───────── صيانة دورية ───────── */
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    room.players = room.players.filter(p => {
      if (p.connected) return true;
      const grace = room.phase === 'lobby' ? 15000 : 180000;
      return now - p.lastSeen < grace;
    });
    if (room.hostId && !byId(room, room.hostId)) { const nh = connected(room)[0] || room.players[0]; room.hostId = nh ? nh.id : null; if (nh) broadcast(room); }
    if (!room.players.length || (!connected(room).length && now - (room.emptySince || now) > 120000)) {
      clearTimeout(room.timer); rooms.delete(code);
    } else if (room.phase === 'lobby') { /* قد يكون لاعب حُذف */ }
  }
}, 5000);

const allConns = () => { const s = []; for (const r of rooms.values()) for (const p of r.players) if (p.conn) s.push(p.conn); return s; };
setInterval(() => {
  const now = Date.now();
  for (const c of allConns()) {
    if (now - c.lastPong > 70000) { c.socket.destroy(); continue; }
    try { c.socket.write(wsFrame(9, Buffer.alloc(0))); } catch (e) { /* */ }
  }
}, 20000);

server.listen(PORT, () => console.log('الرسّام الدخيل يعمل على المنفذ ' + PORT));
