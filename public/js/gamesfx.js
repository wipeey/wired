// WIRED — minigame sound effects: chiptune blips made with the Web Audio API (square / triangle / noise).
// Follows the master volume and the "effects" level from the settings. WGameSfx.play('move')
window.WGameSfx = (() => {
  let ctx = null;
  const level = () => 0.16 * WVol.get() * WVol.mix('sfx');

  // one note: frequency f (sliding to `to` if given), duration d, starting `at` seconds from now
  function tone(c, v, at, f, d, type = 'square', vol = 1, to = 0) {
    const t = c.currentTime + 0.01 + at;
    const o = c.createOscillator(), g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f, t);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t + d);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(v * vol, t + 0.005);
    g.gain.setValueAtTime(v * vol, t + Math.max(0.006, d - 0.03));
    g.gain.linearRampToValueAtTime(0.0001, t + d);
    o.connect(g).connect(c.destination);
    o.start(t);
    o.stop(t + d + 0.02);
  }
  function noise(c, v, at, d, vol = 0.8, lowpass = 4000) {
    const t = c.currentTime + 0.01 + at;
    const n = Math.max(1, Math.floor(c.sampleRate * d));
    const buf = c.createBuffer(1, n, c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < n; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / n); // a hiss that dies away
    const s = c.createBufferSource(), g = c.createGain(), f = c.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = lowpass;
    g.gain.value = v * vol;
    s.buffer = buf;
    s.connect(f).connect(g).connect(c.destination);
    s.start(t);
  }
  const arp = (c, v, notes, step = 0.09, type = 'square', vol = 0.9) => notes.forEach((f, i) => tone(c, v, i * step, f, step * 1.4, type, vol));

  const SOUNDS = {
    click: (c, v) => tone(c, v, 0, 880, 0.04),
    select: (c, v) => arp(c, v, [660, 990], 0.05),
    start: (c, v) => arp(c, v, [262, 330, 392, 523, 659, 784], 0.07),
    move: (c, v) => { tone(c, v, 0, 196, 0.07, 'triangle', 1.2); tone(c, v, 0.04, 294, 0.05); },
    capture: (c, v) => { noise(c, v, 0, 0.09, 1, 2500); tone(c, v, 0, 130, 0.12, 'square', 0.8, 70); },
    check: (c, v) => arp(c, v, [988, 1319, 988, 1319], 0.07),
    mate: (c, v) => { noise(c, v, 0, 0.12); arp(c, v, [392, 330, 262, 196], 0.12, 'triangle', 1.1); },
    resign: (c, v) => arp(c, v, [330, 262, 196], 0.1, 'triangle'),
    draw: (c, v) => arp(c, v, [392, 392, 330], 0.11, 'triangle'),
    offer: (c, v) => arp(c, v, [523, 659], 0.08),
    turn: (c, v) => { tone(c, v, 0, 1319, 0.05); tone(c, v, 0.07, 1760, 0.07); },
    right: (c, v) => arp(c, v, [784, 1047], 0.07),
    wrong: (c, v) => { tone(c, v, 0, 160, 0.16, 'sawtooth', 0.9, 90); },
    clue: (c, v) => { tone(c, v, 0, 740, 0.05); tone(c, v, 0.05, 988, 0.06); },
    reveal: (c, v) => arp(c, v, [523, 659, 784, 1047], 0.1),
    win: (c, v) => arp(c, v, [523, 659, 784, 1047, 784, 1047, 1319], 0.1),
    lose: (c, v) => arp(c, v, [392, 349, 311, 262, 196], 0.13, 'triangle', 1.1),
    deal: (c, v) => { noise(c, v, 0, 0.04, 0.9, 6000); noise(c, v, 0.07, 0.04, 0.9, 6000); },
    chip: (c, v) => { tone(c, v, 0, 1568, 0.04); tone(c, v, 0.05, 2093, 0.06); noise(c, v, 0.02, 0.03, 0.4, 8000); },
    fold: (c, v) => noise(c, v, 0, 0.18, 0.7, 1200),
  };

  return {
    play(name) {
      const v = level();
      const s = SOUNDS[name];
      if (!v || !s) return;
      try {
        ctx ||= new (window.AudioContext || window.webkitAudioContext)();
        ctx.resume?.();
        s(ctx, v);
      } catch {}
    },
    names: Object.keys(SOUNDS),
  };
})();
