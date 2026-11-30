// WIRED — message of the day, on a dot-matrix LED sign that scrolls sideways.
// The text is set once in a hand-drawn 5×7 LED font (ledfont.js); the sign then steps one column at a time.
window.initMotd = function initMotd() {
  const sign = document.getElementById('motd');
  const cv = document.getElementById('motdCanvas');
  const g = cv.getContext('2d');

  const ROWS = LEDFONT.ROWS; // dot rows
  const PITCH = 4;          // px per dot (3px dot + 1px gap)
  const DOT = 3;
  const STEP_MS = 30;       // one column every STEP_MS: the stepped crawl of a cheap LED sign
  const LIT = '#ff9cbb', HALO = 'rgba(214, 112, 139, 0.28)', DARK = '#1f1218';

  let text = '';
  let bitmap = null;        // Uint8Array(ROWS * cols), 1 = lit
  let cols = 0;
  let offset = 0;
  let last = 0;
  let raf = 0;

  // set "text ◆ " in the LED font, as a looping strip of dot columns
  function rasterise() {
    ({ cols, bitmap } = LEDFONT.render(`${text}    ◆    `));
  }

  function draw(now) {
    raf = requestAnimationFrame(draw);
    if (now - last < STEP_MS) return;
    last = now;
    offset = (offset + 1) % cols;

    const vcols = Math.floor(cv.width / PITCH);
    // rare power dip: the whole sign browns out for a frame
    const dip = Math.random() < 0.004;
    // a dead column that wanders, like a failing driver chip
    const dead = Math.random() < 0.02 ? Math.floor(Math.random() * vcols) : -1;

    g.fillStyle = '#080406';
    g.fillRect(0, 0, cv.width, cv.height);
    for (let cx = 0; cx < vcols; cx++) {
      const bx = (cx + offset) % cols;
      for (let y = 0; y < ROWS; y++) {
        const x0 = cx * PITCH + 1, y0 = y * PITCH + 1;
        const on = !dip && cx !== dead && bitmap[y * cols + bx];
        if (on) {
          g.fillStyle = HALO;
          g.fillRect(x0 - 1, y0 - 1, DOT + 2, DOT + 2);
          g.fillStyle = LIT;
        } else {
          g.fillStyle = DARK;
        }
        g.fillRect(x0, y0, DOT, DOT);
      }
    }
  }

  function set(t) {
    text = (t || '').trim();
    cancelAnimationFrame(raf);
    sign.dataset.empty = text ? 'false' : 'true';
    cv.setAttribute('aria-label', text ? `message of the day: ${text}` : '');
    if (!text) return;
    rasterise();
    offset = 0;
    raf = requestAnimationFrame(draw);
  }

  // place the sign in a free part of the picture: { left, top, width } in px, or null to hide
  function place(box) {
    if (!box) { sign.dataset.place = 'none'; return; }
    sign.dataset.place = 'ok';
    const width = Math.max(PITCH * 20, Math.floor((box.width - 16) / PITCH) * PITCH);
    cv.width = width;
    cv.height = ROWS * PITCH + 1;
    sign.style.left = `${Math.round(box.left)}px`;
    sign.style.top = `${Math.round(box.top)}px`;
    sign.style.width = `${width + 16}px`;
  }

  return { set, place };
};
