// WIRED — the sound of old hardware: a mechanical key under every keystroke, a ball mouse under every click.
// Synthesised on the fly (filtered noise bursts), at the master volume (volume.js).
(() => {
  let ctx = null, noise = null, out = null;

  function boot() {
    if (ctx) return ctx.state === 'suspended' ? ctx.resume().catch(() => {}) : null;
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    // one second of white noise, reused by every click
    noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    out = ctx.createGain();
    out.connect(ctx.destination);
  }

  // a burst of noise through a band-pass, with a fast attack and decay
  function burst({ freq, q = 1.2, gain = 0.5, decay = 0.03, delay = 0 }) {
    const t = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = freq;
    bp.Q.value = q;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(gain, t + 0.0015);
    env.gain.exponentialRampToValueAtTime(0.0001, t + decay);
    src.connect(bp).connect(env).connect(out);
    src.start(t, Math.random() * 0.9, decay + 0.02);
  }
  // a short low thump (the key hitting the bottom of its travel)
  function thump({ freq = 140, gain = 0.25, decay = 0.05, delay = 0 }) {
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(freq * 0.5, t + decay);
    const env = ctx.createGain();
    env.gain.setValueAtTime(gain, t);
    env.gain.exponentialRampToValueAtTime(0.0001, t + decay);
    o.connect(env).connect(out);
    o.start(t);
    o.stop(t + decay + 0.02);
  }

  // pages without the volume control still honour the saved volume
  const level = () => (window.WVol ? WVol.get() : Math.max(0, Math.min(100, +(localStorage.getItem('wired.vol') ?? 70))) / 100);
  const vary = (x, k = 0.15) => x * (1 + (Math.random() * 2 - 1) * k);

  function key(k) {
    if (!ctx || !level()) return;
    out.gain.value = 0.55 * level();
    const big = k === ' ' || k === 'Enter' || k === 'Backspace';
    // the clack, then (for the big keys) the stabiliser rattle
    burst({ freq: vary(big ? 1700 : 2600), q: 0.9, gain: vary(0.55), decay: vary(big ? 0.05 : 0.035) });
    burst({ freq: vary(5200), q: 2, gain: 0.18, decay: 0.012 });
    thump({ freq: vary(big ? 110 : 160), gain: big ? 0.35 : 0.2, decay: big ? 0.07 : 0.045 });
    if (big) burst({ freq: vary(3400), q: 3, gain: 0.12, decay: 0.02, delay: 0.018 });
  }
  function mouse(down) {
    if (!ctx || !level()) return;
    out.gain.value = 0.45 * level();
    // the microswitch: sharp on press, a softer echo on release
    burst({ freq: vary(down ? 4200 : 3300, 0.08), q: 4, gain: down ? 0.6 : 0.32, decay: down ? 0.012 : 0.009 });
    thump({ freq: down ? 900 : 700, gain: down ? 0.08 : 0.05, decay: 0.012 });
  }

  const SILENT = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'AltGraph', 'Fn', 'Tab', 'Escape']);
  addEventListener('keydown', e => {
    boot();
    if (e.repeat || SILENT.has(e.key) || e.ctrlKey || e.metaKey) return;
    key(e.key);
  }, true);
  addEventListener('pointerdown', e => { boot(); if (e.button === 0) mouse(true); }, true);
  addEventListener('pointerup', e => { if (e.button === 0) mouse(false); }, true);
})();
