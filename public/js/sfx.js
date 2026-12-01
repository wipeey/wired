// WIRED — interface sounds (assets/WIREDSONS), at the master volume (volume.js)
(() => {
  const BASE = '/media/WIREDSONS/';
  const FILES = {
    join: 'connexionutilisateur.mp3',
    leave: 'deconnexionutilisateur.mp3',
    sent: 'messagenevoye.mp3',
    received: 'messagerecu.mp3',
    ping: 'ping.mp3',
    ringIn: 'appelentrant.mp3',
    ringOut: 'appelsortant.mp3',
    callLeave: '/media/exitcall.mp3',
  };
  const LOOPS = new Set(['ringIn', 'ringOut']);

  const sounds = {};
  for (const [k, f] of Object.entries(FILES)) {
    const a = new Audio(f.startsWith('/') ? f : BASE + f);
    a.preload = 'auto';
    a.loop = LOOPS.has(k);
    sounds[k] = a;
  }
  const GAIN = 0.6;
  const level = () => GAIN * WVol.get() * WVol.mix('sfx');
  // a ringing loop follows the slider live
  WVol.on(() => LOOPS.forEach(n => (sounds[n].volume = level())));

  // the hang-up: three short falling beeps of a phone put down, made here (no file)
  let ctx = null;
  function hangup() {
    const v = level();
    if (!v) return;
    ctx ||= new (window.AudioContext || window.webkitAudioContext)();
    ctx.resume?.();
    const t0 = ctx.currentTime + 0.02;
    [[520, 0], [440, 0.16], [350, 0.32]].forEach(([f, at]) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'square';
      o.frequency.value = f;
      g.gain.setValueAtTime(0, t0 + at);
      g.gain.linearRampToValueAtTime(0.16 * v, t0 + at + 0.01);
      g.gain.setValueAtTime(0.16 * v, t0 + at + 0.09);
      g.gain.linearRampToValueAtTime(0, t0 + at + 0.12);
      o.connect(g).connect(ctx.destination);
      o.start(t0 + at);
      o.stop(t0 + at + 0.14);
    });
  }

  // headset and mic switches: short soft blips, made here (no file). Falling = off, rising = on.
  const BLIPS = {
    deafen: [[660, 0], [440, 0.09]],
    undeafen: [[440, 0], [660, 0.09]],
    mute: [[520, 0]],
    unmute: [[700, 0]],
    peerjoin: [[523, 0], [659, 0.08], [880, 0.16]], // someone comes into your call or channel
  };
  function blip(name) {
    const v = level();
    if (!v) return;
    ctx ||= new (window.AudioContext || window.webkitAudioContext)();
    ctx.resume?.();
    const t0 = ctx.currentTime + 0.02;
    for (const [f, at] of BLIPS[name]) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'triangle';
      o.frequency.value = f;
      g.gain.setValueAtTime(0, t0 + at);
      g.gain.linearRampToValueAtTime(0.22 * v, t0 + at + 0.01);
      g.gain.linearRampToValueAtTime(0, t0 + at + 0.085);
      o.connect(g).connect(ctx.destination);
      o.start(t0 + at);
      o.stop(t0 + at + 0.1);
    }
  }

  window.WSfx = {
    play(name) {
      if (name === 'hangup') return hangup();
      if (BLIPS[name]) return blip(name);
      const a = sounds[name];
      if (!a || !level()) return;
      a.volume = level();
      a.currentTime = 0;
      a.play().catch(() => {});
    },
    stop(name) {
      const a = sounds[name];
      if (!a) return;
      a.pause();
      a.currentTime = 0;
    },
  };
})();
