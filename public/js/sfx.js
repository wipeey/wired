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
  const level = () => GAIN * WVol.get();
  // a ringing loop follows the slider live
  WVol.on(() => LOOPS.forEach(n => (sounds[n].volume = level())));

  window.WSfx = {
    play(name) {
      const a = sounds[name];
      if (!a || !WVol.get()) return;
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
