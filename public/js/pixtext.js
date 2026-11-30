// WIRED — pixel text for the logon: every letter is drawn from the hand-made 5×7 font (ledfont.js)
// and materialises in a few frames: static → a red/cyan split → a bright flash → still.
window.WPix = (() => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function glyph(ch) {
    const r = LEDFONT.render(ch);
    return { cols: r.cols - 1, rows: r.rows, bm: r.bitmap, stride: r.cols };
  }

  function paint(g, gl, scale, color, dx = 0, alpha = 1) {
    g.globalAlpha = alpha;
    g.fillStyle = color;
    for (let y = 0; y < gl.rows; y++)
      for (let x = 0; x < gl.cols; x++)
        if (gl.bm[y * gl.stride + x]) g.fillRect((x + 1) * scale + dx, y * scale, scale, scale);
    g.globalAlpha = 1;
  }

  // one character as a small canvas; returns the canvas (the animation runs on its own)
  function char(ch, { scale = 3, color = '#eef3f6', animate = true } = {}) {
    const gl = glyph(ch);
    const cv = document.createElement('canvas');
    cv.width = (gl.cols + 2) * scale;
    cv.height = gl.rows * scale;
    cv.className = 'pixc';
    const g = cv.getContext('2d');
    const clear = () => g.clearRect(0, 0, cv.width, cv.height);
    const still = () => { clear(); paint(g, gl, scale, color); };
    if (!animate || ch === ' ') { still(); return cv; }
    (async () => {
      // 1. static where the letter will be
      for (let f = 0; f < 2; f++) {
        clear();
        g.fillStyle = color;
        for (let y = 0; y < gl.rows; y++)
          for (let x = 0; x < gl.cols; x++)
            if (Math.random() < 0.28 + f * 0.12) { g.globalAlpha = 0.35 + Math.random() * 0.5; g.fillRect((x + 1) * scale, y * scale, scale, scale); }
        g.globalAlpha = 1;
        await sleep(40);
      }
      // 2. the letter, torn into red and cyan
      clear();
      paint(g, gl, scale, '#ff3b4e', -scale, 0.8);
      paint(g, gl, scale, '#3be3ff', scale, 0.8);
      paint(g, gl, scale, color, 0, 0.6);
      await sleep(55);
      // 3. a flash, then still
      clear();
      paint(g, gl, scale, '#ffffff');
      cv.classList.add('flash');
      await sleep(70);
      still();
      cv.classList.remove('flash');
    })();
    return cv;
  }

  // write a string letter by letter into an element
  async function type(el, text, { delay = 75, ...opts } = {}) {
    for (const ch of text) {
      el.append(char(ch, opts));
      await sleep(ch === ' ' ? delay * 0.6 : delay + Math.random() * delay * 0.6);
    }
  }

  // a solid block, the size of a letter (for the cursor)
  function block({ scale = 3, color = '#eef3f6' } = {}) {
    const cv = document.createElement('canvas');
    cv.width = 7 * scale;
    cv.height = 8 * scale;
    cv.className = 'pixc pixcur';
    const g = cv.getContext('2d');
    g.fillStyle = color;
    g.fillRect(scale, 0, 5 * scale, 7 * scale);
    return cv;
  }

  return { char, type, block };
})();
