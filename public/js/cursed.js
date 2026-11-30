// WIRED — the cursed hour. Between 3:00 and 3:33 (the visitor's own clock), the colours turn,
// the screen sometimes flips to its negative, and a low drone hums underneath.
// Add ?cursed to any page address to summon it outside the hour.
(() => {
  const forced = new URLSearchParams(location.search).has('cursed');
  const inHour = () => { const d = new Date(); return d.getHours() === 3 && d.getMinutes() < 33; };
  const root = document.documentElement;

  // ── the drone: detuned low saws through a slowly breathing low-pass, generated live ──
  let ctx = null, master = null, parts = [];
  function startDrone() {
    if (ctx) return;
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    master = ctx.createGain();
    master.gain.value = 0;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 160;
    filter.Q.value = 6;
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.frequency.value = 0.07;      // one breath every ~14 s
    lfoGain.gain.value = 90;
    lfo.connect(lfoGain).connect(filter.frequency);
    const oscs = [41.2, 41.6, 82.1, 123.9].map((f, i) => {
      const o = ctx.createOscillator();
      o.type = i < 2 ? 'sawtooth' : 'triangle';
      o.frequency.value = f;
      const g = ctx.createGain();
      g.gain.value = i < 2 ? 0.5 : 0.18;
      o.connect(g).connect(filter);
      return o;
    });
    filter.connect(master).connect(ctx.destination);
    [lfo, ...oscs].forEach(o => o.start());
    parts = [lfo, ...oscs];
    const level = 0.07 * (window.WVol ? WVol.get() : 0.7);
    window.WVol?.on(v => ctx && master && master.gain.setTargetAtTime(0.07 * v, ctx.currentTime, 0.2));
    master.gain.setTargetAtTime(level, ctx.currentTime, 4); // creeps in
    // browsers keep audio asleep until the visitor touches the page
    const wake = () => ctx?.state === 'suspended' && ctx.resume().catch(() => {});
    addEventListener('pointerdown', wake);
    addEventListener('keydown', wake);
  }
  function stopDrone() {
    if (!ctx) return;
    const c = ctx;
    master.gain.setTargetAtTime(0, c.currentTime, 1.5);
    setTimeout(() => { parts.forEach(o => o.stop()); c.close(); }, 6000);
    ctx = null;
  }

  // ── now and then, the whole screen flips to its negative for a blink ──
  let flipTimer = null;
  function flips() {
    flipTimer = setTimeout(() => {
      root.classList.add('cursed-flip');
      setTimeout(() => root.classList.remove('cursed-flip'), 70 + Math.random() * 90);
      flips();
    }, 12_000 + Math.random() * 25_000);
  }

  let on = false;
  function check() {
    const want = forced || inHour();
    if (want === on) return;
    on = want;
    root.classList.toggle('cursed', on);
    if (on) { startDrone(); flips(); }
    else { stopDrone(); clearTimeout(flipTimer); }
  }
  check();
  setInterval(check, 15_000);
})();
