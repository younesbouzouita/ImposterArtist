/* مدير الصوت — WebAudio: مؤثرات، أجواء متكرّرة، وتكتكة المؤقّت */
window.Snd = (() => {
  const FILES = {
    ambient: 'ambient.mp3', click: 'click.mp3', click2: 'click2.mp3', chime: 'chime.mp3', flip: 'flip.mp3', impact: 'impact.mp3',
    pen: 'pen.mp3', stroke: 'stroke.mp3', bell: 'bell.mp3', tick: 'tick.mp3', lose_a: 'lose_a.mp3', lose_b: 'lose_b.mp3',
    vote_lock: 'vote_lock.mp3', vote_reveal: 'vote_reveal.mp3', caught: 'caught.mp3', win: 'win.mp3',
  };
  const VOL = { ambient: .32, click: .55, click2: .5, chime: .5, flip: .9, impact: 1, pen: .5, stroke: .7, bell: .75, tick: .55, lose_a: .9, lose_b: .9, vote_lock: .85, vote_reveal: .95, caught: .9, win: .9 };
  let ctx = null, master = null, bufs = {}, loading = null, muted = false, loops = {}, ambNode = null, wantAmbient = false;
  try { muted = localStorage.getItem('rassam.muted') === '1'; } catch (e) { /* */ }

  function init() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    ctx = new AC(); master = ctx.createGain(); master.gain.value = muted ? 0 : 1; master.connect(ctx.destination);
    loading = Promise.all(Object.entries(FILES).map(([k, f]) =>
      fetch('snd/' + f).then(r => r.arrayBuffer()).then(b => new Promise((ok, no) => ctx.decodeAudioData(b, ok, no))).then(buf => { bufs[k] = buf; }).catch(() => { /* ملف ناقص: نتجاهله */ })
    )).then(() => { if (wantAmbient) startAmbient(); });
    if (ctx.state === 'suspended') ctx.resume();
  }

  function play(name, o = {}) {
    if (!ctx || !bufs[name]) return null;
    const s = ctx.createBufferSource(); s.buffer = bufs[name];
    if (o.rate) s.playbackRate.value = o.rate;
    const g = ctx.createGain(); g.gain.value = (o.vol != null ? o.vol : 1) * (VOL[name] || 1);
    s.connect(g); g.connect(master); s.start(ctx.currentTime + (o.delay || 0));
    s.onended = () => { try { g.disconnect(); } catch (e) { /* */ } };
    return { stop: (fade = .15) => { try { g.gain.setTargetAtTime(0, ctx.currentTime, fade / 3); s.stop(ctx.currentTime + fade + .05); } catch (e) { /* */ } } };
  }

  function loop(key, name, vol = 1, fade = .25) {
    if (!ctx || !bufs[name]) return;
    if (loops[key]) return;
    const s = ctx.createBufferSource(); s.buffer = bufs[name]; s.loop = true;
    const g = ctx.createGain(); g.gain.value = 0; g.gain.setTargetAtTime(vol * (VOL[name] || 1), ctx.currentTime, fade / 3);
    s.connect(g); g.connect(master); s.start(0, Math.random() * Math.max(0.1, bufs[name].duration - 0.2));
    loops[key] = { s, g };
  }
  function stopLoop(key, fade = .2) {
    const l = loops[key]; if (!l) return; delete loops[key];
    try { l.g.gain.setTargetAtTime(0, ctx.currentTime, fade / 3); l.s.stop(ctx.currentTime + fade + .1); } catch (e) { /* */ }
  }

  function startAmbient() { wantAmbient = true; if (ctx && bufs.ambient && !loops.amb) loop('amb', 'ambient', 1, 2.5); }
  function duck(on) { const l = loops.amb; if (l) l.g.gain.setTargetAtTime((on ? .35 : 1) * VOL.ambient, ctx.currentTime, .3); }

  function setMuted(m) {
    muted = !!m; try { localStorage.setItem('rassam.muted', muted ? '1' : '0'); } catch (e) { /* */ }
    if (master) master.gain.setTargetAtTime(muted ? 0 : 1, ctx.currentTime, .05);
  }
  function vib(p) { try { if (!muted && navigator.vibrate) navigator.vibrate(p); } catch (e) { /* */ } }

  return { init, play, loop, stopLoop, startAmbient, duck, setMuted, vib, get muted() { return muted; }, get ready() { return !!ctx; } };
})();
