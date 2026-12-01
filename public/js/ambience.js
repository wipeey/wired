// WIRED — background music (ambience.mp3) on the login, chat and admin pages.
// It picks up where the previous page left it, fades in, and follows the master volume.
// The chat holds it back while the startup sound plays: WAmbience.start() releases it.
window.WAmbience = (() => {
  // ambience-loud.mp3 is ambience.mp3 raised by +23.8 dB (≈15.5×; the original is very quiet).
  // 0.082 here = the old 1.275 on the original file, without hitting the media element's ceiling of 1.
  const root = document.documentElement;
  const SRC = root.dataset.ambienceSrc || '/media/ambience-loud.mp3';
  const LEVEL = +(root.dataset.ambienceLevel || 0.082);
  const POS = `wired.amb.t:${SRC}`; // each track remembers its own place
  const song = new Audio(SRC);
  song.loop = true;
  song.preload = 'auto';
  song.volume = 0;
  let fade = 0, started = false;

  const target = () => Math.min(1, LEVEL * WVol.get() * WVol.mix('ambient'));
  function fadeTo(v, ms = 3000) {
    cancelAnimationFrame(fade);
    const from = song.volume, t0 = performance.now();
    const step = () => {
      const k = Math.min(1, (performance.now() - t0) / ms);
      song.volume = from + (v - from) * k;
      if (k < 1) fade = requestAnimationFrame(step);
    };
    step();
  }

  // remember where we are, so the next page continues the same moment
  const save = () => started && localStorage.setItem(POS, String(song.currentTime));
  setInterval(save, 2000);
  addEventListener('pagehide', save);

  function start() {
    if (started) return;
    started = true;
    const t = +localStorage.getItem(POS) || 0;
    const go = () => song.play().then(() => fadeTo(target())).catch(() => {
      // autoplay refused: the first touch of the page starts it
      const once = () => { song.play().then(() => fadeTo(target())).catch(() => {}); removeEventListener('pointerdown', once); removeEventListener('keydown', once); };
      addEventListener('pointerdown', once);
      addEventListener('keydown', once);
    });
    if (!t) return go();
    // seek once the length is known, then play
    const seekAndGo = () => {
      if (isFinite(song.duration) && song.duration > 0) song.currentTime = t % song.duration;
      go();
    };
    if (song.readyState >= 1) seekAndGo();
    else {
      song.addEventListener('loadedmetadata', seekAndGo, { once: true });
      song.load();
    }
  }

  // pages start it themselves unless they say otherwise (<html data-ambience="later">)
  if (document.documentElement.dataset.ambience !== 'later') start();
  // something else is playing (a jam): step aside, then come back
  let ducked = false;
  function duck(on) {
    ducked = on;
    if (started) fadeTo(on ? 0 : target(), on ? 800 : 2500);
  }
  WVol.on(() => started && !ducked && fadeTo(target(), 200));
  return { start, duck };
})();
