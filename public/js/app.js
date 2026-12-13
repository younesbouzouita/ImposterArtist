/* الرسّام الدخيل — العميل */
(() => {
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const COLORS = ['#e5383b', '#f77f00', '#e8b400', '#2f9e44', '#12a4b4', '#2b8be0', '#7c5cff', '#e0397c'];
const EMOJIS = ['😂', '😮', '🤔', '😈', '👍', '🔥', '😱', '🤐'];
const NEVER_REACT = ['home', 'roles'];
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ar = n => String(n);
const ic = n => `<svg class="ic"><use href="#i-${n}"/></svg>`;
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem('rassam.' + k)); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem('rassam.' + k, JSON.stringify(v)); } catch (e) { /* */ } },
  del(k) { try { localStorage.removeItem('rassam.' + k); } catch (e) { /* */ } },
};
const setHtml = (el, h) => { if (el && el._h !== h) { el._h = h; el.innerHTML = h; } };

/* ═════════ الحالة ═════════ */
let ws = null, wsOpen = false, retry = 0, rcTimer = null, queue = [];
let S = null, myId = null, offset = 0, timerTotal = 1, session = store.get('session');
let resuming = false, curScreen = '';
let strokes = [], lives = {}, chatLog = [], unread = 0, dirty = true, replay = null;
let drawing = false, myPts = null, pend = [], flushT = null, sentThisTurn = false;
let selVote = null, revealed = false, tickOn = false, revealRun = 0, revealBuilt = -1, guessBuilt = -1;
let profile = { name: store.get('name') || '', avatar: store.get('avatar') };
if (!Number.isInteger(profile.avatar)) profile.avatar = Math.floor(Math.random() * 8);

const P = id => S && S.players.find(p => p.id === id);
const isHost = () => S && S.hostId === myId;
const isPart = () => !!(S && S.secret);
const drawerId = () => { const R = S && S.round; return R && R.turn >= 0 && R.turn < R.turnsTotal ? R.order[R.turn % R.order.length] : null; };

/* ═════════ الشبكة ═════════ */
function send(o) { if (ws && wsOpen) ws.send(JSON.stringify(o)); else queue.push(o); }
let wakeT = null;
function connect() {
  clearTimeout(rcTimer);
  try { ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws'); } catch (e) { rcTimer = setTimeout(connect, 2000); return; }
  clearTimeout(wakeT); wakeT = setTimeout(() => { if (!wsOpen) toast('⏳ الخادم يستيقظ… قد يستغرق حتى دقيقة'); }, 5000);
  ws.onopen = () => {
    clearTimeout(wakeT); wsOpen = true; retry = 0; $('#connBanner').hidden = true;
    if (session) { resuming = true; ws.send(JSON.stringify({ t: 'resume', code: session.code, token: session.token })); }
    const q = queue; queue = []; q.forEach(m => ws.send(JSON.stringify(m)));
  };
  ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch (x) { return; } onMsg(m); };
  ws.onclose = () => { wsOpen = false; if (S) $('#connBanner').hidden = false; rcTimer = setTimeout(connect, Math.min(4000, 400 * 2 ** retry++)); };
  ws.onerror = () => { /* onclose يتولّى */ };
}
setInterval(() => { if (wsOpen) ws.send('{"t":"ping"}'); }, 25000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && !wsOpen) connect(); });

function onMsg(m) {
  switch (m.t) {
    case 'joined': session = { code: m.code, token: m.token }; store.set('session', session); myId = m.id; resuming = false; history.replaceState(null, '', location.pathname); break;
    case 'state': onState(m); break;
    case 'sync': strokes = m.strokes || []; lives = {}; if (m.live) lives[m.live.p] = { pts: m.live.pts.slice() }; chatLog = []; (m.chat || []).forEach(c => addChat(c, true)); dirty = true; break;
    case 'ds': lives[m.p] = { pts: [m.x, m.y] }; dirty = true; Snd.loop('pen' + m.p, 'pen', .22); break;
    case 'dp': { const l = lives[m.p]; if (l) { for (const v of m.a) l.pts.push(v); dirty = true; } break; }
    case 'de': {
      delete lives[m.p]; Snd.stopLoop('pen' + m.p, .1);
      if (m.stroke) { strokes.push(m.stroke); if (m.p !== myId) Snd.play('stroke', { vol: .6 }); }
      dirty = true; break;
    }
    case 'chat': addChat(m.msg); break;
    case 'react': floatReact(m.p, m.e); break;
    case 'sfx': if (m.k === 'join') Snd.play('chime', { vol: .5 }); break;
    case 'toast': toast(m.msg); break;
    case 'error':
      if (m.code === 'noroom' && resuming) { session = null; store.del('session'); resuming = false; S = null; show('home'); }
      else toast(m.msg);
      break;
    case 'kicked': session = null; store.del('session'); S = null; toast('تم إخراجك من الغرفة'); leaveCleanup(); show('home'); break;
    case 'rtc': voiceSignal(m.from, m.data); break;
  }
}

/* ═════════ تدفّق الحالة والانتقالات ═════════ */
function onState(s) {
  const old = S; S = s; myId = s.you; offset = s.now - Date.now();
  const rn = s.round ? s.round.n : 0, orn = old && old.round ? old.round.n : 0;
  if (!old || old.until !== s.until) timerTotal = Math.max(1, (s.until - s.now) / 1000);
  if (old && old.phase === 'lobby' && s.phase === 'lobby') {
    const ids = new Set(old.players.map(p => p.id));
    s.players.forEach(p => { if (!ids.has(p.id)) toast('انضم ' + p.name); });
    const nids = new Set(s.players.map(p => p.id));
    old.players.forEach(p => { if (!nids.has(p.id)) toast('غادر ' + p.name); });
  }
  if (old && old.phase === 'draw' && s.phase === 'draw' && old.round.turn !== s.round.turn) {
    sentThisTurn = false; if (drawing) cancelDraw();
    if (drawerId() === myId) { Snd.play('bell'); Snd.vib([120, 60, 120]); }
  }
  if (!old || old.phase !== s.phase || orn !== rn) enterPhase(s.phase, old);
  render();
  voiceSync();
}

function enterPhase(ph, old) {
  Snd.stopLoop('pen'); stopTick(); selVote = null; sentThisTurn = false; if (drawing) cancelDraw(); replay = null;
  if (ph === 'roles') { revealed = false; strokes = []; lives = {}; dirty = true; $('#roleCard').classList.remove('up'); Snd.play('chime'); chatLog = chatLog.slice(-30); splash('الجولة ' + S.roundNo, 'اكتشف دورك السري', 'purple'); }
  if (ph === 'draw') { splash('ابدأ الرسم!', 'خط واحد لكل لاعب في كل دور · الصمت!'); Snd.play('click2'); if (drawerId() === myId) { Snd.play('bell', { delay: .1 }); Snd.vib([120, 60, 120]); } }
  if (ph === 'discuss') { Snd.play('bell', { vol: .6 }); splash('وقت النقاش', 'من الدخيل بينكم؟'); }
  if (ph === 'vote') { Snd.play('click2'); splash('صوّتوا!', 'من هو الدخيل؟', 'red'); }
  if (ph === 'reveal') runReveal();
  if (ph === 'guess') { Snd.play('impact', { vol: .6 }); Snd.vib(200); const me = S.round.reveal && S.round.reveal.accusedId === myId; splash(me ? 'فرصتك الأخيرة' : 'الدخيل ينكشف', me ? 'خمّن الكلمة السرية' : 'هل سيُصيب الكلمة؟', 'red'); }
  if (ph === 'result') onResultEnter();
  if (ph === 'final') { splash('انتهت اللعبة', 'تتويج الأبطال'); Snd.play('win'); confetti(160); setTimeout(() => confetti(100), 900); }
  if (ph === 'lobby') { strokes = []; lives = {}; dirty = true; }
  if (applyMicState) applyMicState();
}

/* ═════════ عرض الشاشات ═════════ */
function show(name) {
  if (curScreen !== name) {
    $$('.screen').forEach(s => s.classList.toggle('on', s.id === 's-' + name));
    curScreen = name; $('#stage').scrollTop = 0;
  }
  $('#topbar').hidden = name === 'home';
  $('#reactBar').hidden = NEVER_REACT.includes(name);
}

function updateRoundChip() {
  if (!S) return; const ph = S.phase, st = S.settings, el = $('#tbRound');
  if (ph === 'lobby') return void (el.textContent = 'الردهة');
  if (ph === 'final') return void (el.textContent = 'النهاية');
  let t = 'الجولة ' + ar(S.roundNo);
  if (st.endMode === 'rounds') t += '/' + ar(st.endRounds);
  else if (st.endMode === 'points') t += ' · الهدف ' + ar(st.endPoints);
  else if (st.endMode === 'time' && S.startedAt) { const rem = Math.max(0, st.endMinutes * 60 - (Date.now() + offset - S.startedAt) / 1000); t += ' · ⏱ ' + ar(Math.floor(rem / 60)) + ':' + String(Math.floor(rem % 60)).padStart(2, '0'); }
  if (S.endNow) t = '🏁 الجولة الأخيرة';
  el.textContent = t;
}
setInterval(() => { if (S && S.settings.endMode === 'time') updateRoundChip(); }, 1000);
function updateSkip() {
  const R = S.round, live = R.order.filter(id => { const p = P(id); return p && p.connected; }), need = Math.floor(live.length / 2) + 1, mine = R.skip.includes(myId);
  $$('.skipBtn').forEach(b => { b.hidden = !isPart(); b.classList.toggle('on', mine); b.textContent = `⏭ ${mine ? 'سحب الطلب' : 'الذهاب للتصويت'} (${ar(R.skip.filter(id => live.includes(id)).length)}/${ar(need)})`; });
}
function render() {
  if (!S) return show('home');
  const ph = S.phase; show(ph);
  $('#tbCodeTxt').textContent = ar(S.code);
  updateRoundChip();
  ({ lobby: rLobby, roles: rRoles, draw: rDraw, discuss: rDiscuss, vote: rVote, reveal: rReveal, guess: rGuess, result: rResult, final: rFinal })[ph]();
  paintAvatarsState();
  updateMicBtn();
  renderVoiceDock();
}

/* ── مكوّنات مشتركة ── */
function avHtml(p, o = {}) {
  const cls = ['av', p.connected === false ? 'off' : '', o.cls || ''].filter(Boolean).join(' ');
  return `<div class="${cls}" data-pid="${p.id}" style="--c:${COLORS[p.color]};${o.size ? '--s:' + o.size + 'px' : ''}"><div class="im"><img src="img/av${p.avatar}.png" alt="" draggable="false"></div>${o.badge ? `<span class="bdg ${o.badgeCls || ''}">${o.badge}</span>` : ''}${o.host ? '<span class="bdg host">👑</span>' : ''}</div>`;
}
const seatPos = {};
function ringHtml(players, o = {}) {
  const n = players.length; let list = players.slice();
  const mi = list.findIndex(p => p.id === myId); if (mi > 0) list = list.slice(mi).concat(list.slice(0, mi));
  const sz = n > 6 ? 46 : 54; const R = 40.5;
  let seats = '';
  list.forEach((p, k) => {
    const a = Math.PI / 2 + k * 2 * Math.PI / n; const x = 50 + R * Math.cos(a), y = 50 + R * Math.sin(a);
    seatPos[p.id] = { x, y, s: sz };
    const tag = o.interactive && p.id !== myId ? 'button' : 'div';
    const badge = o.badges && o.badges[p.id] ? o.badges[p.id] : '';
    const cls = (o.sel === p.id ? 'sel' : '') + (o.turn === p.id ? ' turn' : '');
    seats += `<${tag} class="seat" data-id="${p.id}" style="left:${x}%;top:${y}%"${tag === 'button' ? ' aria-label="' + esc(p.name) + '"' : ''}>
      ${avHtml(p, { size: sz, cls, host: o.host && S.hostId === p.id, badge, badgeCls: o.badgeCls })}
      <span class="nm" style="${p.id === myId ? 'border-color:var(--gold)' : ''}">${esc(p.name)}${p.id === myId ? ' (أنت)' : ''}</span>
      ${o.scores && p.score ? `<span class="sc">★ ${ar(p.score)}</span>` : ''}
      ${o.kick && p.id !== myId ? `<span class="kick" data-kick="${p.id}" role="button" aria-label="طرد">✕</span>` : ''}
    </${tag}>`;
  });
  return `<div class="ring"><div class="lamp"></div><img class="tableImg" src="img/table.webp" alt="" draggable="false">
    <div class="ringCenter">${o.center || ''}</div>${seats}<svg class="arrows" viewBox="0 0 100 100"></svg></div>`;
}

/* ── الردهة ── */
function rLobby() {
  $('#lbCode').textContent = ar(S.code);
  const conn = S.players.filter(p => p.connected).length;
  setHtml($('#slot-lobby'), ringHtml(S.players, {
    host: true, scores: true, kick: isHost(),
    center: `<span class="big">${ar(S.players.length)}/${ar(8)}</span><span class="sm">لاعبين</span><span class="sm" style="color:var(--gold3)">${conn < 2 ? 'يلزم لاعبان على الأقل' : 'جاهزون ✓'}</span>`,
  }));
  // الإعدادات
  const st = S.settings, h = isHost(), dis = h ? '' : ' disabled';
  const seg = (k, vals, fmt = v => ar(v)) => `<div class="seg" data-k="${k}">${vals.map(v => `<button data-v="${v}" class="${st[k] === v ? 'on' : ''}"${dis}>${fmt(v)}</button>`).join('')}</div>`;
  setHtml($('#lbSettings'), `<h4>${ic('gear')} إعدادات اللعبة${h ? '' : ' <small style="color:var(--mut);font-weight:600">(يغيّرها المضيف)</small>'}</h4>
    <div class="setRow"><span>عدد الخطوط لكل لاعب</span>${seg('strokes', [1, 2, 3])}</div>
    <div class="setRow"><span>وقت كل خط (ثانية)</span>${seg('turnTime', [15, 20, 30, 45])}</div>
    <div class="setRow"><span>وقت النقاش (ثانية)</span>${seg('discussTime', [30, 60, 90, 120])}</div>
    <div class="setRow"><span>تنتهي اللعبة بـ</span>${seg('endMode', ['rounds', 'points', 'time', 'open'], v => ({ rounds: 'جولات', points: 'نقاط', time: 'دقائق', open: 'مفتوحة' })[v])}</div>
    ${st.endMode === 'rounds' ? `<div class="setRow"><span>عدد الجولات</span>${seg('endRounds', [3, 5, 10, 15])}</div>` : st.endMode === 'points' ? `<div class="setRow"><span>أول من يبلغ (نقطة)</span>${seg('endPoints', [10, 15, 20, 30])}</div>` : st.endMode === 'time' ? `<div class="setRow"><span>مدة اللعبة (دقيقة)</span>${seg('endMinutes', [10, 20, 30, 45])}</div>` : ''}
    <div class="setRow"><span>عدد الدخلاء ${S.players.length < 6 ? '<small style="color:var(--mut)">(2 يحتاج 6 لاعبين)</small>' : ''}</span>${seg('impostors', [1, 2])}</div>
    <div class="setRow"><span>كلماتي (${ar((st.customWords || []).length)})</span>${seg('customMode', ['off', 'mix', 'only'], v => ({ off: 'إيقاف', mix: 'مزج', only: 'فقط' })[v])}${h ? '<button class="btn sm ghost" id="btnCW">✎ تحرير</button>' : ''}</div>
    <div class="setRow"><span>الفئات</span><div class="cats">${(S.cats || []).map(c => `<button data-c="${c.id}" class="${st.cats.includes(c.id) ? 'on' : ''}"${dis}>${c.icon} ${esc(c.name)}</button>`).join('')}</div></div>`);
  const b = $('#btnStart');
  if (h) { b.disabled = conn < 2; b.textContent = conn < 2 ? 'بانتظار لاعب آخر على الأقل' : 'ابدأ اللعبة'; }
  else { b.disabled = true; b.textContent = 'بانتظار المضيف…'; }
}

/* ── بطاقة الدور ── */
function rRoles() {
  const R = S.round, sec = S.secret;
  const front = $('#rcFront');
  if (sec && sec.role === 'impostor') {
    front.className = 'rcFront imp';
    const mt = (sec.mates || []).map(P).filter(Boolean).map(p => esc(p.name)).join(' و ');
    setHtml(front, `<div class="rcMask">🎭</div><div class="rcLabel">${mt ? 'أنت أحد الدخيلين!' : 'أنت الدخيل!'}</div><div class="rcWord">؟</div><div class="rcCat">${R.category.icon} ${esc(R.category.name)}</div><div class="rcHint">${mt ? 'شريكك: <b>' + mt + '</b> · ' : ''}لا تعرف الكلمة. تابع خطوط الآخرين وارسم كأنك تعرفها!</div>`);
  } else if (sec) {
    front.className = 'rcFront';
    setHtml(front, `<div class="rcLabel">الكلمة السرية</div><div class="rcWord">${esc(sec.word)}</div><div class="rcCat">${R.category.icon} ${esc(R.category.name)}</div><div class="rcHint">ارسم خطًا يُثبت للرسّامين أنك تعرفها… دون أن تفضحها للدخيل.</div>`);
  } else {
    front.className = 'rcFront';
    setHtml(front, `<div class="rcMask">👀</div><div class="rcWord" style="font-size:28px">جولة جارية</div><div class="rcHint">ستشارك من الجولة القادمة</div>`);
  }
  const seen = R.seen, part = R.order.map(id => P(id)).filter(Boolean);
  setHtml($('#seenRow'), part.map(p => avHtml(p, { badge: seen.includes(p.id) ? '✓' : '…' })).join(''));
  const b = $('#btnSeen'); const done = seen.includes(myId);
  b.hidden = !sec; b.disabled = !revealed || done;
  b.textContent = done ? '✓ بانتظار الباقين…' : revealed ? 'فهمت، أنا جاهز' : 'اكشف بطاقتك أولًا';
}

/* ── الرسم ── */
function secretHtml() {
  const R = S.round, sec = S.secret;
  if (!sec) return ['secret', '👀 مشاهد'];
  if (sec.role === 'impostor') return ['secret imp', `🎭 ${(sec.mates || []).length ? 'أنت أحد الدخيلين' : 'أنت الدخيل'} · الفئة: ${R.category.icon} ${esc(R.category.name)}`];
  return ['secret', `🔒 الكلمة: <b>${esc(sec.word)}</b> · ${R.category.icon}`];
}
function rDraw() {
  const R = S.round, cur = drawerId(), cp = P(cur), mine = cur === myId;
  const tb = $('#turnBanner'); tb.classList.toggle('me', mine);
  setHtml(tb, cp ? `${avHtml(cp, { cls: 'turn' })}<div class="tx"><b>${mine ? '🖌️ دورك! ارسم خطًا واحدًا' : 'دور ' + esc(cp.name)}</b><span>الخط ${ar(Math.min(R.turn + 1, R.turnsTotal))} من ${ar(R.turnsTotal)} · ${R.category.icon} ${esc(R.category.name)}</span></div>` : '');
  const [c, h] = secretHtml(); const sp = $('#secretPill'); sp.className = c; setHtml(sp, h);
  setHtml($('#orderStrip'), R.order.map(id => {
    const p = P(id); if (!p) return '';
    let done = 0; for (let t = 0; t < R.turn; t++) if (R.order[t % R.order.length] === id) done++;
    const dots = Array.from({ length: R.strokesPer }, (_, i) => `<i class="${i < done ? 'f' : ''}"></i>`).join('');
    return `<div class="it ${id === cur ? 'cur' : ''}">${avHtml(p, { cls: id === cur ? 'turn' : '' })}<div class="dots" style="--c:${COLORS[p.color]}">${dots}</div></div>`;
  }).join(''));
  updateSkip(); mountBoard('slot-draw'); setBoardMine(mine && !sentThisTurn);
  const hint = $('#boardHint'); hint.hidden = !(mine && !strokes.length && !drawing); hint.textContent = 'ابدأ أنت!\nاسحب إصبعك لترسم خطًا واحدًا';
}

/* ── النقاش ── */
function legendHtml() {
  return S.round.order.map(id => P(id)).filter(Boolean).map(p => `<span style="--c:${COLORS[p.color]}"><i></i>${esc(p.name)}</span>`).join('');
}
function rDiscuss() {
  const R = S.round; const [c, h] = secretHtml(); const sp = $('#secretPill2'); sp.className = c; setHtml(sp, h);
  mountBoard('slot-discuss'); setBoardMine(false); $('#boardHint').hidden = true;
  setHtml($('#legendD'), legendHtml());
  renderMiniChat();
  const live = R.order.filter(id => { const p = P(id); return p && p.connected; });
  const rd = R.ready.filter(id => live.includes(id)).length, b = $('#btnReady'), mineReady = R.ready.includes(myId);
  b.hidden = !isPart(); b.textContent = mineReady ? `✓ جاهز (${ar(rd)}/${ar(live.length)})` : `أنا جاهز (${ar(rd)}/${ar(live.length)})`;
  b.classList.toggle('ghost', mineReady); updateSkip();
}

/* ── التصويت ── */
function rVote() {
  const R = S.round, voted = R.voted, part = R.order.map(id => P(id)).filter(Boolean), part2 = isPart();
  mountBoard('slot-vote'); setBoardMine(false); $('#boardHint').hidden = true;
  const iVoted = voted.includes(myId), live = part.filter(p => p.connected).length;
  const badges = {}; voted.forEach(id => { badges[id] = '✓'; });
  setHtml($('#slot-vote-ring'), ringHtml(part, {
    interactive: part2 && !iVoted, sel: selVote, badges,
    center: `<span class="big">${ar(voted.length)}/${ar(live)}</span><span class="sm">صوّتوا</span>`,
  }));
  const b = $('#btnVote');
  if (!part2) { b.disabled = true; b.textContent = '👀 أنت مشاهد'; }
  else if (iVoted) { b.disabled = true; b.textContent = '✓ تم تصويتك — بانتظار الباقين…'; }
  else if (!selVote) { b.disabled = true; b.textContent = 'اضغط على من تظنّه الدخيل'; }
  else { b.disabled = false; b.textContent = '🗳️ ثبّت صوتي ضد ' + (P(selVote) ? P(selVote).name : ''); }
}

/* ── الكشف ── */
function rReveal() { /* يُبنى مرة واحدة في runReveal */ }
function runReveal() {
  const run = ++revealRun, R = S.round, rv = R.reveal; revealBuilt = R.n;
  const part = R.order.map(id => P(id)).filter(Boolean);
  const slot = $('#slot-reveal'); slot._h = null; slot.innerHTML = ringHtml(part, { center: '<span class="big">؟</span><span class="sm">من هو الدخيل</span>' });
  const svg = $('.arrows', slot), ringEl = $('.ring', slot);
  const T = $('#revTitle'), M = $('#revMsg'); T.textContent = 'فرز الأصوات…'; M.className = 'revMsg'; M.textContent = '';
  Snd.play('vote_reveal'); Snd.vib(60);
  const voters = R.order.filter(id => rv.votes[id]); const counts = {};
  const ok = () => run === revealRun && S && S.phase === 'reveal';
  voters.forEach((vid, i) => setTimeout(() => {
    if (!ok()) return;
    const a = seatPos[vid], b = seatPos[rv.votes[vid]]; if (!a || !b) return;
    const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1, ux = dx / L, uy = dy / L;
    const x1 = a.x + ux * 8, y1 = a.y + uy * 8, x2 = b.x - ux * 9.5, y2 = b.y - uy * 9.5;
    const ln = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    ln.setAttribute('x1', x1); ln.setAttribute('y1', y1); ln.setAttribute('x2', x2); ln.setAttribute('y2', y2);
    const len = Math.hypot(x2 - x1, y2 - y1); ln.style.strokeDasharray = len; svg.appendChild(ln);
    ln.animate([{ strokeDashoffset: len }, { strokeDashoffset: 0 }], { duration: 320, fill: 'forwards', easing: 'ease-out' });
    const hd = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    const px = -uy, py = ux; hd.setAttribute('class', 'head');
    hd.setAttribute('points', `${x2},${y2} ${x2 - ux * 3 + px * 1.8},${y2 - uy * 3 + py * 1.8} ${x2 - ux * 3 - px * 1.8},${y2 - uy * 3 - py * 1.8}`);
    hd.style.opacity = 0; svg.appendChild(hd); hd.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, delay: 280, fill: 'forwards' });
    const tid = rv.votes[vid]; counts[tid] = (counts[tid] || 0) + 1;
    const seat = $(`.seat[data-id="${tid}"]`, slot); $('.cnt', seat) && $('.cnt', seat).remove();
    const c = document.createElement('span'); c.className = 'cnt'; c.textContent = ar(counts[tid]); seat.appendChild(c);
    Snd.play('click2', { rate: 0.9 + i * 0.07, vol: .8 });
  }, 700 + i * 650));
  const tEnd = 700 + voters.length * 650 + 500;
  setTimeout(() => {
    if (!ok()) return;
    const acc = rv.accusedId, ap = P(acc);
    if (!acc) {
      T.textContent = rv.tie ? 'تعادل في الأصوات!' : 'لم يصوّت أحد!'; M.className = 'revMsg safe'; M.textContent = 'لم يُتَّهم أحد…'; Snd.play('impact', { vol: .5 }); return;
    }
    const pos = seatPos[acc], x = document.createElement('div'); x.className = 'xmark'; x.textContent = '';
    x.style.left = pos.x + '%'; x.style.top = pos.y + '%'; x.style.setProperty('--s', pos.s + 'px'); ringEl.appendChild(x); requestAnimationFrame(() => x.classList.add('in'));
    T.textContent = 'اتُّهم: ' + (ap ? ap.name : ''); ringEl.classList.add('focus'); const hs = $(`.seat[data-id="${acc}"]`, slot); if (hs) hs.classList.add('hot');
    if (rv.caught) { M.className = 'revMsg caught'; M.textContent = 'أمسكتموه! كان هو الدخيل'; Snd.play('caught'); Snd.vib([200, 80, 200]); flashScreen(true); shakeScreen(); confetti(40); }
    else { M.className = 'revMsg safe'; M.textContent = 'ليس هو الدخيل… الدخيل لا يزال بينكم!'; Snd.play('impact', { vol: .7 }); Snd.vib(300); }
  }, tEnd);
}

/* ── التخمين ── */
function rGuess() {
  const R = S.round, imp = P(R.order.find(id => R.reveal && id === R.reveal.accusedId) || R.reveal.accusedId), iAmImp = R.reveal.accusedId === myId;
  mountBoard('slot-guess'); setBoardMine(false); $('#boardHint').hidden = true;
  $('#guessTitle').textContent = iAmImp ? 'أمسكوك! لكن لديك فرصة…' : 'الدخيل ينكشف… 😬';
  if (guessBuilt === R.n) return; guessBuilt = R.n;
  const box = $('#guessBox'); box._h = null;
  if (iAmImp) {
    box.innerHTML = `<div class="big">خمّن الكلمة السرية!</div><div class="rcCat" style="background:rgba(255,255,255,.1);padding:5px 14px;border-radius:99px;font-weight:800;font-size:14px">${R.category.icon} الفئة: ${esc(R.category.name)}</div>
      <p class="note" style="margin:0">محاولة واحدة فقط. إن أصبت فزت رغم انكشافك!</p>
      <form id="guessForm"><input id="guessIn" maxlength="40" placeholder="اكتب الكلمة…" autocomplete="off" autofocus><button class="btn" type="submit">خمّن</button></form>`;
    $('#guessForm').onsubmit = e => { e.preventDefault(); const v = $('#guessIn').value.trim(); if (!v) return; send({ t: 'guess', text: v }); $('#guessIn').disabled = true; Snd.play('vote_lock'); };
    setTimeout(() => { const i = $('#guessIn'); if (i) i.focus(); }, 400);
  } else {
    box.innerHTML = `<div class="big">${imp ? esc(imp.name) : 'الدخيل'} يحاول تخمين الكلمة<span class="dotsAnim"><span>.</span><span>.</span><span>.</span></span></div>
      <div class="rcCat" style="background:rgba(255,255,255,.1);padding:5px 14px;border-radius:99px;font-weight:800;font-size:14px">${R.category.icon} ${esc(R.category.name)}</div>
      <p class="note" style="margin:0">اضغطوا الأصابع… إن أصاب الكلمة فاز الدخيل!</p>`;
  }
}

/* ── النتيجة ── */
function reasonText(res) {
  if (res.reason === 'caught') return 'انكشف الدخيل ولم يعرف الكلمة';
  if (res.reason === 'guessed') return `انكشف الدخيل لكنه خمّن الكلمة!`;
  if (res.reason === 'wrong') return 'اتّهمتم الشخص الخطأ!';
  if (res.reason === 'tie') return 'تعادلت الأصوات فنجا الدخيل';
  return 'لم يتّهم أحدٌ أحدًا';
}
function myWin() { const res = S.round.result; if (!isPart()) return null; const imp = (res.impostorIds || [res.impostorId]).includes(myId), pw = res.outcome === 'painters'; return imp ? !pw : pw; }
function rResult() {
  const R = S.round, res = R.result, w = myWin(), pw = res.outcome === 'painters', ips = (res.impostorIds || [res.impostorId]).map(P).filter(Boolean), ip = ips.length ? { name: ips.map(x => x.name).join(' و ') } : null;
  const bn = $('#resBanner'); bn.className = 'resBanner ' + (w === true ? 'win' : w === false ? 'lose' : '');
  setHtml(bn, `<span class="t1">${w === true ? 'النصر!' : w === false ? 'الهزيمة' : (pw ? 'فاز الرسّامون' : 'فاز الدخيل')}</span><small>${pw ? 'فاز الرسّامون' : 'فاز الدخيل'} · ${reasonText(res)}</small>`);
  mountBoard('slot-result'); setBoardMine(false); $('#boardHint').hidden = true;
  setHtml($('#plaque'), `<div class="s">الكلمة كانت</div><div class="w">${esc(res.word)}</div><div class="s">${R.category.icon} ${esc(R.category.name)} · الدخيل: ${ip ? esc(ip.name) : '—'}${res.guess ? `<br>تخمين الدخيل: «${esc(res.guess)}» ${res.guessRight ? '✅' : '❌'}` : ''}</div>`);
  const rows = S.players.filter(p => res.deltas[p.id] !== undefined || p.score > 0).sort((a, b) => b.score - a.score);
  setHtml($('#scoreList'), rows.map((p, i) => {
    const d = res.deltas[p.id] || 0;
    return `<div class="sr ${(res.impostorIds || [res.impostorId]).includes(p.id) ? 'imp' : ''} ${p.id === myId ? 'me' : ''}" style="animation-delay:${i * 70}ms">${avHtml(p, { size: 38 })}<div class="n">${esc(p.name)}${(res.impostorIds || [res.impostorId]).includes(p.id) ? '<span class="tagImp">الدخيل</span>' : ''}</div><div class="d ${d ? '' : 'z'}">${d ? '+' + ar(d) : '—'}</div><div class="t" data-from="${p.score - d}" data-to="${p.score}">${ar(p.score)}</div></div>`;
  }).join(''));
  const act = $('#resActions');
  const last = S.endNow;
  setHtml(act, isHost() ? (last ? `<button class="btn big" id="btnNext">🏆 عرض النتائج النهائية</button>` : `<button class="btn big" id="btnNext">جولة جديدة</button><button class="btn ghost" id="btnEnd">إنهاء اللعبة</button>`) : `<div class="note" style="width:100%;padding:12px">${last ? '🏁 كانت الجولة الأخيرة… النتائج تظهر قريبًا' : '⏳ بانتظار المضيف…'}</div>`);
}
function onResultEnter() {
  const w = myWin(), res = S.round.result;
  setTimeout(countUps, 650);
  if (w === true) { Snd.play('win'); confetti(130); Snd.vib([100, 50, 100, 50, 200]); }
  else if (w === false) { Snd.play((res.impostorIds || [res.impostorId]).includes(myId) ? 'lose_a' : 'lose_b'); Snd.vib(300); }
  else Snd.play('chime');
}

function countUps() {
  $$('#scoreList .t[data-to]').forEach(el => {
    const a = +el.dataset.from, b = +el.dataset.to; if (a === b) return; const t0 = performance.now();
    (function step(n) { const k = Math.min(1, (n - t0) / 900); el.textContent = Math.round(a + (b - a) * (1 - Math.pow(1 - k, 3))); if (k < 1) requestAnimationFrame(step); })(t0);
  });
}
/* ── النهاية ── */
function recordStats(rank) {
  const key = S.code + ':' + S.roundNo; if (store.get('statKey') === key) return; store.set('statKey', key);
  const g = +(store.get('games') || 0) + 1, w = +(store.get('wins') || 0) + (rank[0] && rank[0].id === myId ? 1 : 0); store.set('games', g); store.set('wins', w);
}
function rFinal() {
  const rank = S.final.map(id => P(id)).filter(Boolean); if (isPart() || true) recordStats(rank);
  const [a, b, c] = rank;
  const pod = (p, k) => p ? `<div class="pod p${k}" style="animation-delay:${k === 1 ? 600 : k === 2 ? 300 : 0}ms">${k === 1 ? '<div class="crown">👑</div>' : ''}${avHtml(p)}<div class="pn">${esc(p.name)}</div><div class="bar">${ar(k)}<small>${ar(p.score)} نقطة</small></div></div>` : '';
  setHtml($('#podium'), pod(b, 2) + pod(a, 1) + pod(c, 3));
  setHtml($('#finalList'), `<div class="note" style="padding:6px 10px">🏅 سجلّك: ${ar(store.get('wins') || 0)} فوز من ${ar(store.get('games') || 0)} لعبة</div>` + rank.slice(3).map((p, i) => `<div class="sr">${avHtml(p, { size: 38 })}<div class="n">${esc(p.name)}</div><div class="t">${ar(p.score)}</div><div class="d z">${ar(i + 4)}</div></div>`).join(''));
  setHtml($('#finActions'), (isHost() ? `<button class="btn big" id="btnAgain">لعبة جديدة بنفس الغرفة</button>` : `<div class="note" style="flex:1;padding:12px">⏳ بانتظار المضيف…</div>`) + `<button class="btn ghost" id="btnLeave2">خروج</button>`);
}

/* ═════════ مشاهد افتتاحية وتأثيرات الشاشة ═════════ */
let spT = null;
function splash(big, sub, kind = '') {
  const el = $('#splash'); el.className = kind; $('#spBig').textContent = big; $('#spSub').textContent = sub || '';
  void el.offsetWidth; el.classList.add('go'); clearTimeout(spT); spT = setTimeout(() => el.classList.remove('go'), 1650);
}
function flashScreen(red) { const f = $('#flash'); f.className = red ? 'red' : ''; void f.offsetWidth; f.classList.add('go'); }
function shakeScreen() { const a = $('#app'); a.classList.remove('shake'); void a.offsetWidth; a.classList.add('shake'); setTimeout(() => a.classList.remove('shake'), 600); }

/* ═════════ المؤقّت ═════════ */
const ARC = 106.8;
function stopTick() { if (tickOn) { Snd.stopLoop('tick', .1); tickOn = false; } }
setInterval(() => {
  const t = $('#timer');
  if (!S || !S.until || ['lobby', 'result', 'final'].includes(S.phase)) { t.hidden = true; stopTick(); return; }
  const rem = Math.max(0, (S.until - (Date.now() + offset)) / 1000);
  t.hidden = false; $('#tmrTxt').textContent = ar(Math.ceil(rem));
  $('#tmrArc').style.strokeDashoffset = ARC * (1 - Math.min(1, rem / timerTotal));
  const warn = rem <= 5 && rem > 0; t.classList.toggle('warn', warn);
  const wantTick = warn && (S.phase !== 'draw' || drawerId() === myId) && S.phase !== 'reveal' && isPart();
  if (wantTick && !tickOn) { tickOn = true; Snd.loop('tick', 'tick', .8, .05); } else if (!wantTick && tickOn) stopTick();
}, 100);

/* ═════════ اللوحة ═════════ */
const board = $('#board'), cv = $('#cv'), cx = cv.getContext('2d');
let bw = 0, bh = 0;
function sizeCanvas() {
  const r = cv.getBoundingClientRect(); if (!r.width) return;
  const dpr = Math.min(2.5, window.devicePixelRatio || 1), w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  bw = cv.width; bh = cv.height; dirty = true;
}
new ResizeObserver(sizeCanvas).observe(cv);
function mountBoard(id) { const slot = $('#' + id); if (board.parentNode !== slot) { slot.appendChild(board); dirty = true; requestAnimationFrame(sizeCanvas); } }
function setBoardMine(b) { cv.classList.toggle('mine', b); $('.paper', board).classList.toggle('myturn', b); }
const colorOf = pid => { const p = P(pid); return COLORS[p ? p.color : 0]; };
function paintStroke(pts, color, limit) {
  let n = pts.length / 2; if (limit != null) n = Math.min(n, limit); if (n < 1) return;
  const X = i => pts[i * 2] / 1000 * bw, Y = i => pts[i * 2 + 1] / 1000 * bh;
  cx.strokeStyle = color; cx.fillStyle = color; cx.lineWidth = Math.max(2.2, bw * 0.0125);
  cx.beginPath(); cx.moveTo(X(0), Y(0));
  if (n === 1) cx.lineTo(X(0) + .01, Y(0));
  else if (n === 2) cx.lineTo(X(1), Y(1));
  else { for (let i = 1; i < n - 1; i++) cx.quadraticCurveTo(X(i), Y(i), (X(i) + X(i + 1)) / 2, (Y(i) + Y(i + 1)) / 2); cx.lineTo(X(n - 1), Y(n - 1)); }
  cx.stroke();
}
function paint(now) {
  cx.clearRect(0, 0, bw, bh); cx.lineCap = 'round'; cx.lineJoin = 'round';
  if (replay) {
    const total = strokes.reduce((s, st) => s + st.pts.length / 2, 0); const prog = Math.min(1, (now - replay.t0) / replay.dur);
    let left = Math.floor(prog * total) + 1;
    for (const st of strokes) { if (left <= 0) break; paintStroke(st.pts, colorOf(st.p), left); left -= st.pts.length / 2; }
    if (prog >= 1) { replay = null; Snd.stopLoop('replay', .3); dirty = true; }
    return;
  }
  for (const st of strokes) paintStroke(st.pts, colorOf(st.p));
  let tag = null;
  for (const pid in lives) { paintStroke(lives[pid].pts, colorOf(pid)); if (pid !== myId) tag = pid; }
  const pt = $('#penTag');
  if (tag) { const l = lives[tag].pts; pt.hidden = false; pt.style.left = l[l.length - 2] / 10 + '%'; pt.style.top = l[l.length - 1] / 10 + '%'; pt.style.background = colorOf(tag); pt.textContent = (P(tag) || {}).name || ''; }
  else pt.hidden = true;
}
(function loop(now) { requestAnimationFrame(loop); if (dirty || replay) { dirty = false; if (bw) paint(now); } })(0);

/* إدخال الرسم */
const nx = (e, r) => Math.max(0, Math.min(1000, Math.round((e.clientX - r.left) / r.width * 1000)));
const ny = (e, r) => Math.max(0, Math.min(1000, Math.round((e.clientY - r.top) / r.height * 1000)));
const canDraw = () => S && S.phase === 'draw' && drawerId() === myId && !drawing && !sentThisTurn;
cv.addEventListener('pointerdown', e => {
  if (!canDraw()) return; e.preventDefault(); cv.setPointerCapture(e.pointerId);
  const r = cv.getBoundingClientRect(), x = nx(e, r), y = ny(e, r);
  drawing = true; myPts = [x, y]; lives[myId] = { pts: myPts }; pend = []; send({ t: 'ds', x, y });
  Snd.loop('pen', 'pen', .6, .08); $('#boardHint').hidden = true; dirty = true;
});
cv.addEventListener('pointermove', e => {
  if (!drawing) return; e.preventDefault();
  const r = cv.getBoundingClientRect(); const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
  for (const ev of (evs.length ? evs : [e])) {
    const x = nx(ev, r), y = ny(ev, r), lx = myPts[myPts.length - 2], ly = myPts[myPts.length - 1];
    if (Math.abs(x - lx) + Math.abs(y - ly) < 3) continue;
    myPts.push(x, y); pend.push(x, y);
  }
  dirty = true; if (!flushT) flushT = setTimeout(flush, 45);
});
function flush() { flushT = null; while (pend.length) send({ t: 'dp', a: pend.splice(0, 160) }); }
function endDraw() {
  if (!drawing) return; drawing = false; sentThisTurn = true; clearTimeout(flushT); flushT = null;
  const rest = pend.splice(0); while (rest.length > 160) send({ t: 'dp', a: rest.splice(0, 160) });
  send({ t: 'de', a: rest }); Snd.stopLoop('pen', .1); Snd.play('stroke'); Snd.vib(25); setBoardMine(false);
}
function cancelDraw() { drawing = false; clearTimeout(flushT); flushT = null; pend = []; Snd.stopLoop('pen', .1); delete lives[myId]; dirty = true; }
cv.addEventListener('pointerup', endDraw);
cv.addEventListener('pointercancel', endDraw);
cv.addEventListener('contextmenu', e => e.preventDefault());

function doReplay() {
  if (!strokes.length || replay) return;
  const total = strokes.reduce((s, st) => s + st.pts.length / 2, 0);
  replay = { t0: performance.now(), dur: Math.min(7000, Math.max(2500, total * 12)) }; Snd.loop('replay', 'pen', .4, .1); dirty = true;
}

/* ═════════ الدردشة والتفاعلات والتنبيهات ═════════ */
function msgHtml(m) {
  const p = P(m.p); return `<div class="msg"><b style="color:${p ? COLORS[p.color] : '#fff'}">${p ? esc(p.name) : '؟'}</b>${esc(m.text)}</div>`;
}
function addChat(m, silent) {
  chatLog.push(m); if (chatLog.length > 80) chatLog.shift();
  const open = !$('#chat').hidden; const list = $('#chatList');
  if (open) { list.insertAdjacentHTML('beforeend', msgHtml(m)); list.scrollTop = list.scrollHeight; }
  else if (!silent && m.p !== myId) { unread++; const b = $('#chatBadge'); b.hidden = false; b.textContent = ar(unread); Snd.play('chime', { vol: .35 }); }
  if (S && S.phase === 'discuss') renderMiniChat();
}
function renderMiniChat() {
  const el = $('#miniChat'); const h = chatLog.slice(-8).map(msgHtml).join('');
  if (el._h !== h) { el._h = h; el.innerHTML = h; el.scrollTop = el.scrollHeight; }
}
function openChat(b) {
  $('#chat').hidden = !b;
  if (b) { unread = 0; $('#chatBadge').hidden = true; $('#chatList').innerHTML = chatLog.map(msgHtml).join(''); $('#chatList').scrollTop = 1e6; setTimeout(() => $('#chatIn').focus(), 250); }
}
function floatReact(pid, e) {
  const p = P(pid), f = document.createElement('div'); f.className = 'fl';
  const x = 10 + Math.random() * 80; f.style.left = x + '%'; f.style.setProperty('--dx', (Math.random() * 60 - 30) + 'px');
  f.innerHTML = `<em>${e}</em><span style="background:${p ? COLORS[p.color] : '#000'}">${p ? esc(p.name) : ''}</span>`;
  $('#floaters').appendChild(f); setTimeout(() => f.remove(), 2700);
  if (pid !== myId) Snd.play('click2', { vol: .3, rate: 1.3 });
}
function toast(msg, ms = 2600) {
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; $('#toasts').appendChild(t);
  while ($('#toasts').children.length > 3) $('#toasts').firstChild.remove();
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 320); }, ms);
}

/* ═════════ المؤثرات: غبار ذهبي وقصاصات ═════════ */
const fx = $('#fx'), fc = fx.getContext('2d'); let fw = 0, fh = 0, conf = [];
const dust = Array.from({ length: 28 }, () => ({ x: Math.random(), y: Math.random(), r: .6 + Math.random() * 1.8, s: .01 + Math.random() * .03, p: Math.random() * 6.28 }));
function fxSize() { const d = 1; fw = fx.width = innerWidth * d; fh = fx.height = innerHeight * d; }
addEventListener('resize', fxSize); fxSize();
function confetti(n = 100) {
  const cols = [...COLORS, '#f0c24b', '#ffe39a', '#fff'];
  for (let i = 0; i < n; i++) conf.push({ x: fw * (.2 + Math.random() * .6), y: fh * .25, vx: (Math.random() - .5) * 18 * (fw / 800), vy: -Math.random() * 16 * (fh / 900) - 4, w: 6 + Math.random() * 8, h: 4 + Math.random() * 7, a: Math.random() * 6, va: (Math.random() - .5) * .4, c: cols[i % cols.length], life: 1 });
}
let fxLast = 0;
(function fxLoop(t) {
  requestAnimationFrame(fxLoop);
  if (document.hidden || (!conf.length && t - fxLast < 66)) return; fxLast = t; fc.clearRect(0, 0, fw, fh);
  for (const d of dust) { d.y -= d.s * .01; if (d.y < -.02) { d.y = 1.02; d.x = Math.random(); } const a = .25 + .25 * Math.sin(t / 900 + d.p); fc.fillStyle = `rgba(255,222,140,${a})`; fc.beginPath(); fc.arc(d.x * fw + Math.sin(t / 2500 + d.p) * 16, d.y * fh, d.r * (fw / 700 + .6), 0, 6.28); fc.fill(); }
  for (let i = conf.length - 1; i >= 0; i--) {
    const c = conf[i]; c.vy += .55 * (fh / 900); c.x += c.vx; c.y += c.vy; c.vx *= .985; c.a += c.va; c.life -= .006;
    if (c.y > fh + 30 || c.life <= 0) { conf.splice(i, 1); continue; }
    fc.save(); fc.translate(c.x, c.y); fc.rotate(c.a); fc.globalAlpha = Math.min(1, c.life * 2); fc.fillStyle = c.c; fc.fillRect(-c.w / 2, -c.h / 2, c.w, c.h); fc.restore();
  }
})(0);

/* ═════════ الصوت المباشر (WebRTC) ═════════ */
const Voice = { stream: null, joined: false, muted: false, pcs: new Map(), audios: new Map(), an: new Map(), speaking: new Set(), actx: null, cool: new Map() };
const ICE = { iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }] };
function applyMicState() {
  if (!Voice.stream) return;
  const on = Voice.joined && !Voice.muted && !(S && S.phase === 'draw');
  Voice.stream.getAudioTracks().forEach(t => { t.enabled = on; });
}
async function voiceJoin() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.RTCPeerConnection) { toast('متصفحك لا يدعم الصوت المباشر'); return; }
  try { Voice.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false }); }
  catch (e) { toast('لم يُسمح بالوصول إلى الميكروفون'); return; }
  Voice.joined = true; Voice.muted = false; watch(myId, Voice.stream); applyMicState(); renderVoiceDock();
  send({ t: 'voice', on: true }); updateMicBtn(); toast('انضممت إلى الدردشة الصوتية');
}
function voiceLeave() {
  if (!Voice.joined && !Voice.stream) return;
  Voice.joined = false; send({ t: 'voice', on: false });
  Voice.pcs.forEach((pc, id) => closePeer(id)); if (Voice.stream) Voice.stream.getTracks().forEach(t => t.stop()); Voice.stream = null; Voice.speaking.clear();
  updateMicBtn();
}
function voiceToggle() {
  Snd.init();
  if (!Voice.joined) return voiceJoin();
  Voice.muted = !Voice.muted; applyMicState(); updateMicBtn(); toast(Voice.muted ? 'كتمت الميكروفون' : 'الميكروفون يعمل');
}
function updateMicBtn() {
  const b = $('#btnMic'), i = $('#micIco');
  b.classList.toggle('on', Voice.joined && !Voice.muted); b.classList.toggle('off', Voice.joined && Voice.muted);
  const silent = Voice.joined && !Voice.muted && S && S.phase === 'draw';
  b.classList.toggle('warn', silent); if (silent) b.classList.remove('on');
  i.innerHTML = ic(!Voice.joined || (!Voice.muted && !silent) ? 'mic' : 'micoff');
}
function peerNew(id) {
  const pc = new RTCPeerConnection(ICE); pc._q = []; Voice.pcs.set(id, pc);
  Voice.stream.getTracks().forEach(t => pc.addTrack(t, Voice.stream));
  pc.onicecandidate = e => { if (e.candidate) send({ t: 'rtc', to: id, data: { c: e.candidate } }); };
  pc.ontrack = e => {
    let a = Voice.audios.get(id); if (!a) { a = new Audio(); a.autoplay = true; a.playsInline = true; Voice.audios.set(id, a); }
    a.srcObject = e.streams[0]; a.play().catch(() => { /* ينتظر لمسة */ }); watch(id, e.streams[0]);
  };
  pc.onconnectionstatechange = () => { if (['failed', 'closed', 'disconnected'].includes(pc.connectionState) && pc.connectionState !== 'disconnected') { Voice.cool.set(id, Date.now()); closePeer(id); } };
  return pc;
}
function closePeer(id) {
  const pc = Voice.pcs.get(id); if (pc) { try { pc.close(); } catch (e) { /* */ } Voice.pcs.delete(id); }
  const a = Voice.audios.get(id); if (a) { a.srcObject = null; Voice.audios.delete(id); }
  Voice.an.delete(id); Voice.speaking.delete(id);
}
function voiceSync() {
  if (!S) return;
  const vids = new Set(S.players.filter(p => p.voice && p.id !== myId).map(p => p.id));
  for (const id of [...Voice.pcs.keys()]) if (!vids.has(id) || !Voice.joined) closePeer(id);
  if (!Voice.joined) return;
  for (const id of vids) {
    if (Voice.pcs.has(id) || myId < id) continue;           // الأكبر معرّفًا يبدأ العرض (لا تضارب)
    if (Date.now() - (Voice.cool.get(id) || 0) < 4000) continue;
    startOffer(id);
  }
}
async function startOffer(id) {
  try { const pc = peerNew(id); const o = await pc.createOffer(); await pc.setLocalDescription(o); send({ t: 'rtc', to: id, data: { d: pc.localDescription } }); }
  catch (e) { closePeer(id); }
}
async function voiceSignal(from, data) {
  if (!Voice.joined || !data) return;
  try {
    let pc = Voice.pcs.get(from);
    if (data.d) {
      if (data.d.type === 'offer') {
        if (pc) closePeer(from); pc = peerNew(from);
        await pc.setRemoteDescription(data.d); for (const c of pc._q.splice(0)) await pc.addIceCandidate(c).catch(() => { });
        const ans = await pc.createAnswer(); await pc.setLocalDescription(ans); send({ t: 'rtc', to: from, data: { d: pc.localDescription } });
      } else if (pc) {
        await pc.setRemoteDescription(data.d); for (const c of pc._q.splice(0)) await pc.addIceCandidate(c).catch(() => { });
      }
    } else if (data.c && pc) {
      if (pc.remoteDescription) await pc.addIceCandidate(data.c).catch(() => { }); else pc._q.push(data.c);
    }
  } catch (e) { /* تجاهل */ }
}
function watch(id, stream) {
  try {
    if (!Voice.actx) Voice.actx = new (window.AudioContext || window.webkitAudioContext)();
    if (Voice.actx.state === 'suspended') Voice.actx.resume();
    const src = Voice.actx.createMediaStreamSource(stream), an = Voice.actx.createAnalyser(); an.fftSize = 512; src.connect(an);
    Voice.an.set(id, { an, buf: new Uint8Array(an.fftSize) });
  } catch (e) { /* */ }
}
setInterval(() => {
  if (!Voice.an.size) { if (Voice.speaking.size) { Voice.speaking.clear(); paintAvatarsState(); } return; }
  const next = new Set();
  Voice.an.forEach((o, id) => {
    o.an.getByteTimeDomainData(o.buf); let s = 0; for (const v of o.buf) { const d = (v - 128) / 128; s += d * d; }
    const rms = Math.sqrt(s / o.buf.length);
    if (rms > 0.035 && !(id === myId && (Voice.muted || (S && S.phase === 'draw')))) next.add(id);
  });
  const a = [...next].sort().join(), b = [...Voice.speaking].sort().join();
  if (a !== b) { Voice.speaking = next; paintAvatarsState(); }
}, 140);
function renderVoiceDock() {
  const d = $('#voiceDock'); if (!d) return;
  if (!S) { d.hidden = true; return; }
  const vp = S.players.filter(p => p.voice || (p.id === myId && Voice.joined));
  d.hidden = false;
  const av = vp.map(p => avHtml(p, { size: 28 })).join('');
  setHtml(d, `<span class="vd-t">🎙 صوت ${vp.length ? ar(vp.length) : ''}</span>${av}${Voice.joined ? '' : '<button class="vd-j" id="vdJoin">انضم</button>'}`);
  paintAvatarsState();
}
function paintAvatarsState() {
  $$('.av[data-pid]').forEach(el => el.classList.toggle('speaking', Voice.speaking.has(el.dataset.pid)));
}

/* ═════════ تشغيل وربط الأحداث ═════════ */
function leaveCleanup() { voiceLeave(); selVote = null; strokes = []; lives = {}; chatLog = []; openChat(false); S = null; myId = null; render(); }
function shareLink() { return location.origin + '/?r=' + (S ? S.code : ''); }
async function copyText(t) { try { await navigator.clipboard.writeText(t); return true; } catch (e) { const i = document.createElement('input'); i.value = t; document.body.appendChild(i); i.select(); try { document.execCommand('copy'); } catch (x) { /* */ } i.remove(); return true; } }

function centerAv(smooth) {
  const p = $('#avPick'), s = p && $('.sel', p); if (!s) return;
  const left = s.offsetLeft - (p.clientWidth - s.offsetWidth) / 2;
  p.scrollTo({ left: left - (p.offsetLeft ? 0 : 0), behavior: smooth ? 'smooth' : 'auto' });
}
function openProfile() {
  if (!S) return; const me = S.players.find(p => p.id === myId); if (!me) return;
  $('#pfName').value = me.name; pfAv = me.avatar;
  $('#pfPick').innerHTML = Array.from({ length: 8 }, (_, i) => `<button data-a="${i}" class="${i === pfAv ? 'sel' : ''}"><div class="av" style="--c:${COLORS[i]}"><div class="im"><img src="img/av${i}.png" alt=""></div></div></button>`).join('');
  $('#profModal').hidden = false;
  requestAnimationFrame(() => { const p = $('#pfPick'), s = $('.sel', p); if (s) p.scrollTo({ left: s.offsetLeft - (p.clientWidth - s.offsetWidth) / 2 }); });
}
let pfAv = 0;
function buildAvPick() {
  $('#avPick').innerHTML = Array.from({ length: 8 }, (_, i) => `<button data-a="${i}" class="${i === profile.avatar ? 'sel' : ''}" aria-label="شخصية ${i + 1}"><div class="av" style="--c:${COLORS[i]}"><div class="im"><img src="img/av${i}.png" alt=""></div></div></button>`).join('');
  requestAnimationFrame(() => centerAv(false));
}
function getProfile() {
  const name = $('#inName').value.trim().slice(0, 14); profile.name = name; store.set('name', name); store.set('avatar', profile.avatar);
  return { name, avatar: profile.avatar };
}

function runIntro() {
  const imgs = ['bg.webp', 'frame.webp', 'table.webp', ...Array.from({ length: 8 }, (_, i) => 'av' + i + '.png'), ...['logo','btn_gold','btn_navy','btn_red','btn_green','btn_round','stamp_x','card_back'].map(n => 'ui/' + n + '.webp')].map(f => 'img/' + f);
  const total = imgs.length + 3; let done = 0; const fill = $('#loadfill');
  const tick = () => { done++; fill.style.width = Math.min(100, done / total * 100) + '%'; };
  const jobs = imgs.map(u => new Promise(ok => { const im = new Image(); im.onload = im.onerror = () => { tick(); ok(); }; im.src = u; }));
  const fonts = ['700 24px "El Messiri"', '600 16px "Cairo"', '800 20px "Cinzel"'].map(f => (document.fonts ? document.fonts.load(f, 'ابجد123') : Promise.resolve()).catch(() => { }).then(tick));
  const t0 = Date.now();
  Promise.race([Promise.all([...jobs, ...fonts]), new Promise(r => setTimeout(r, 9000))]).then(() => {
    setTimeout(() => { $('#loadbar').hidden = true; const b = $('#introBtn'); b.hidden = false; }, Math.max(0, 900 - (Date.now() - t0)));
  });
  $('#introBtn').onclick = () => { Snd.init(); Snd.startAmbient(); Snd.play('chime', { vol: .5 }); $('#intro').classList.add('out'); setTimeout(() => { $('#intro').hidden = true; }, 800); };
}
function init() {
  (function(){var b=document.getElementById('rotLock');if(!b)return;
   b.addEventListener('click',async function(){try{var d=document.documentElement;if(d.requestFullscreen&&!document.fullscreenElement)await d.requestFullscreen();}catch(e){}
    try{await screen.orientation.lock('landscape');}catch(e){toast('فعّل «تدوير الشاشة» من إعدادات الهاتف السريعة، أو ثبّت اللعبة كتطبيق');}});})();

  document.addEventListener('click', e => {
    if (e.target.closest('.skipBtn')) send({ t: 'skip' });
    if (e.target.closest('#btnCW')) { $('#cwText').value = (S.settings.customWords || []).join('\n'); $('#cwModal').hidden = false; }
    if (e.target.closest('#cwCancel') || e.target.id === 'cwModal') $('#cwModal').hidden = true;
    if (e.target.closest('#cwSave')) { const ws = $('#cwText').value.split(/[\n,،]+/).map(x => x.trim()).filter(Boolean); send({ t: 'settings', customWords: ws, customMode: ws.length ? (S.settings.customMode === 'off' ? 'mix' : S.settings.customMode) : 'off' }); $('#cwModal').hidden = true; }
  });
  document.addEventListener('click', e => {
    if (e.target.closest('#btnProfile')) openProfile();
    if (e.target.closest('#pfCancel') || e.target.id === 'profModal') $('#profModal').hidden = true;
    const pb = e.target.closest('#pfPick button'); if (pb) { pfAv = +pb.dataset.a; $$('#pfPick button').forEach(x => x.classList.toggle('sel', x === pb)); const p = $('#pfPick'); p.scrollTo({ left: pb.offsetLeft - (p.clientWidth - pb.offsetWidth) / 2, behavior: 'smooth' }); }
    if (e.target.closest('#pfSave')) { const n = $('#pfName').value.trim().slice(0, 14); if (n) { store.set('name', n); store.set('avatar', pfAv); $('#inName').value = n; profile.name = n; profile.avatar = pfAv; } send({ t: 'profile', name: n, avatar: pfAv }); $('#profModal').hidden = true; }
  });
  document.addEventListener('click', e => { if (e.target.closest('#vdJoin')) voiceToggle(); if (e.target.closest('#rotSkip')) $('#rotate').classList.add('skip'); });
  buildAvPick(); $('#inName').value = profile.name;
  const q = new URLSearchParams(location.search).get('r'); if (q && /^\d{4}$/.test(q)) $('#inCode').value = q;
  runIntro();
  // فتح الصوت عند أول لمسة
  const unlock = () => { Snd.init(); Snd.startAmbient(); };
  addEventListener('pointerdown', unlock, { once: true }); addEventListener('keydown', unlock, { once: true });
  // نقرات عامة
  document.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b || b.disabled) return;
    if (b.closest('#reactBar') || b.classList.contains('seat')) return;
    Snd.play('click');
  });
  $('#avPick').onclick = e => { const b = e.target.closest('button'); if (!b) return; profile.avatar = +b.dataset.a; $$('#avPick button').forEach(x => x.classList.toggle('sel', x === b)); centerAv(true); try { Snd.play('click2'); } catch (e) { /* */ } };
  $('#btnCreate').onclick = () => { const p = getProfile(); send({ t: 'create', name: p.name, avatar: p.avatar }); };
  $('#btnJoin').onclick = joinNow; $('#inCode').addEventListener('keydown', e => { if (e.key === 'Enter') joinNow(); });
  function joinNow() { const code = $('#inCode').value.trim(); if (!/^\d{4}$/.test(code)) return toast('اكتب كود الغرفة (4 أرقام)'); const p = getProfile(); send({ t: 'join', code, name: p.name, avatar: p.avatar }); }
  $('#inCode').addEventListener('input', e => { e.target.value = e.target.value.replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/\D/g, '').slice(0, 4); });
  $('#btnHow').onclick = () => { $('#modal').hidden = false; }; $('#modalClose').onclick = () => { $('#modal').hidden = true; };
  $('#modal').addEventListener('click', e => { if (e.target.id === 'modal') $('#modal').hidden = true; });
  const sndIco = () => { $('#sndIco').innerHTML = ic(Snd.muted ? 'spkoff' : 'spk'); $('#btnSnd').classList.toggle('off', Snd.muted); };
  $('#btnSnd').onclick = () => { Snd.init(); Snd.setMuted(!Snd.muted); sndIco(); };
  sndIco();
  $('#btnMic').onclick = voiceToggle;
  $('#btnChat').onclick = () => openChat($('#chat').hidden); $('#chatClose').onclick = () => openChat(false);
  $('#chatForm').onsubmit = e => { e.preventDefault(); const v = $('#chatIn').value.trim(); if (!v) return; send({ t: 'chat', text: v }); $('#chatIn').value = ''; };
  $('#tbCode').onclick = async () => { await copyText(shareLink()); toast('نُسخ رابط الغرفة'); };
  $('#btnCopy').onclick = async () => { await copyText(shareLink()); toast('نُسخ رابط الغرفة — أرسله لأصدقائك'); };
  $('#btnShare').onclick = async () => {
    const data = { title: 'الرسّام الدخيل', text: `تعال العب معي «الرسّام الدخيل»! كود الغرفة: ${S.code}`, url: shareLink() };
    if (navigator.share) { try { await navigator.share(data); } catch (e) { /* */ } } else { await copyText(shareLink()); toast('نُسخ الرابط'); }
  };
  $('#btnLeave').onclick = doLeave; document.addEventListener('click', e => { if (e.target.closest('#btnLeave2')) doLeave(); });
  function doLeave() { send({ t: 'leave' }); session = null; store.del('session'); leaveCleanup(); }
  $('#btnStart').onclick = () => send({ t: 'start' });
  $('#btnSeen').onclick = () => send({ t: 'seen' });
  $('#btnReady').onclick = () => send({ t: 'ready' });
  $('#btnReplay').onclick = doReplay;
  $('#btnVote').onclick = () => { if (selVote) { send({ t: 'vote', target: selVote }); Snd.play('vote_lock'); Snd.vib(40); } };
  document.addEventListener('click', e => {
    const t = e.target;
    if (t.closest('#btnNext')) send({ t: 'next' });
    if (t.closest('#btnEnd')) send({ t: 'endgame' });
    if (t.closest('#btnAgain')) send({ t: 'again' });
  });
  // إعدادات الردهة
  $('#lbSettings').addEventListener('click', e => {
    if (!isHost()) return;
    const sg = e.target.closest('.seg button'), ct = e.target.closest('.cats button');
    if (sg) { const v = sg.dataset.v; send({ t: 'settings', [sg.parentNode.dataset.k]: isNaN(v) ? v : +v }); }
    if (ct) { const id = ct.dataset.c, cur = S.settings.cats.slice(); const i = cur.indexOf(id); if (i >= 0) { if (cur.length > 1) cur.splice(i, 1); else return toast('اختر فئة واحدة على الأقل'); } else cur.push(id); send({ t: 'settings', cats: cur }); }
  });
  $('#slot-lobby').addEventListener('click', e => { const k = e.target.closest('[data-kick]'); if (k && isHost()) { send({ t: 'kick', id: k.dataset.kick }); } });
  // التصويت
  $('#slot-vote-ring').addEventListener('click', e => {
    const s = e.target.closest('button.seat'); if (!s || S.phase !== 'vote') return;
    selVote = s.dataset.id; Snd.play('click2'); Snd.vib(15); rVote();
  });
  // بطاقة الدور: اضغط مطولًا
  const rc = $('#roleCard');
  const up = on => {
    if (!S || S.phase !== 'roles') return; rc.classList.toggle('up', on);
    if (on) { Snd.play('flip'); if (!revealed) { revealed = true; if (S.secret && S.secret.role === 'impostor') { Snd.play('impact', { delay: .3 }); Snd.vib([60, 40, 160]); } else Snd.vib(30); render(); } }
  };
  rc.addEventListener('pointerdown', e => { e.preventDefault(); try { rc.setPointerCapture(e.pointerId); } catch (x) { /* */ } up(true); });
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(ev => rc.addEventListener(ev, () => up(false)));
  rc.addEventListener('keydown', e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (!rc.classList.contains('up')) up(true); } });
  rc.addEventListener('keyup', e => { if (e.key === ' ' || e.key === 'Enter') up(false); });
  rc.addEventListener('pointermove', e => {
    if (!rc.classList.contains('up')) return; const r = rc.getBoundingClientRect();
    const dx = (e.clientX - (r.left + r.width / 2)) / r.width, dy = (e.clientY - (r.top + r.height / 2)) / r.height;
    rc.classList.add('moving'); rc.style.setProperty('--ry', (dx * 26).toFixed(1) + 'deg'); rc.style.setProperty('--rx', (-dy * 22).toFixed(1) + 'deg');
  });
  ['pointerup', 'pointercancel'].forEach(ev => rc.addEventListener(ev, () => { rc.classList.remove('moving'); rc.style.setProperty('--ry', '0deg'); rc.style.setProperty('--rx', '0deg'); }));
  rc.addEventListener('contextmenu', e => e.preventDefault());
  // التفاعلات
  $('#reactBar').innerHTML = EMOJIS.map(e => `<button data-e="${e}" aria-label="تفاعل ${e}">${e}</button>`).join('');
  $('#reactBar').addEventListener('click', e => { const b = e.target.closest('button'); if (b) send({ t: 'react', e: b.dataset.e }); });
  show('home'); connect();
}

window.__rassam = { get S() { return S; }, get strokes() { return strokes; }, Voice, get myId() { return myId; } };
init();
})();
