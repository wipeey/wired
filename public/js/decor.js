// WIRED — ambient machinery in the empty parts of the picture.
// Cybernetic widgets (consoles, wire globe, node net, scope, radar, hex dumps, scrolling pixel text)
// with a few Frutiger Aero pieces (glass windows, a glossy orb).
// WDecor.layout([{ kind, left, top, width, height }]) replaces whatever was there.
window.WDecor = (() => {
  const layer = document.getElementById('decor');
  const PINK = '#d6708b', BONE = '#c8b993', AQUA = '#7fe3ff', ASH = '#6f6468';
  const rnd = (a, b) => a + Math.random() * (b - a);
  const pick = a => a[Math.floor(Math.random() * a.length)];
  const hex = n => Math.floor(Math.random() * 16 ** n).toString(16).padStart(n, '0');
  const el = (tag, cls) => Object.assign(document.createElement(tag), { className: cls || '' });

  let widgets = [];
  let raf = 0, last = 0;

  // one clock for every widget, ~20 fps, asleep when the tab is hidden
  function loop(t) {
    raf = requestAnimationFrame(loop);
    if (t - last < 50) return;
    const dt = Math.min(0.1, (t - last) / 1000);
    last = t;
    for (const w of widgets) w.tick?.(t / 1000, dt);
  }

  function canvasIn(box) {
    const cv = el('canvas', 'dz-cv');
    box.append(cv);
    const fit = () => { cv.width = Math.max(1, box.clientWidth); cv.height = Math.max(1, box.clientHeight); };
    fit();
    return { cv, g: cv.getContext('2d'), fit };
  }

  // ── frutiger aero glass window ─────────────────────────────────
  function aero(box, title) {
    box.classList.add('aero');
    const bar = el('div', 'aero-bar');
    bar.append(el('span', 'aero-orb'), Object.assign(el('span', 'aero-title'), { textContent: title }));
    const body = el('div', 'aero-body');
    box.append(bar, body);
    return body;
  }

  // ── widgets ─────────────────────────────────────────────────────
  const NAMES = ['lain', 'alice', 'chisa', 'taro', 'mika', 'navi', 'eiri', 'unknown'];
  const LOG = [
    () => `handshake  node 0x${hex(4)} ... ok`,
    () => `protocol 7 layer ${Math.floor(rnd(1, 14))} sync`,
    () => `tracing ${pick(NAMES)}@10.${Math.floor(rnd(0, 255))}.${Math.floor(rnd(0, 255))}.${Math.floor(rnd(1, 255))}`,
    () => `psyche rev.0${Math.floor(rnd(1, 9))} loaded`,
    () => `!! phantom packet from 0x${hex(4)}`,
    () => `knights: no response`,
    () => `schumann resonance ${rnd(7.6, 8.1).toFixed(2)} Hz`,
    () => `memory leak in collective unconscious`,
    () => `who are you?`,
    () => `i am here.`,
    () => `made me sad.`,
    () => `mirror ${hex(2)}:${hex(2)} out of phase`,
    () => `route ${hex(3)} → ${hex(3)} → ${hex(3)} ... lost`,
    () => `dreaming ... ${Math.floor(rnd(1, 99))}%`,
    () => `the wired is not an upper layer`,
  ];
  function console_(box) {
    const body = aero(box, pick(['psyche.log', 'navi://trace', 'tty0 — layer 07', 'wired.sys']));
    const pre = el('div', 'con');
    body.append(pre);
    let line = null, text = '', i = 0, wait = 0;
    const maxLines = () => Math.max(3, Math.floor(pre.clientHeight / 12));
    function next() {
      const s = pick(LOG)();
      line = el('div', s.startsWith('!!') ? 'con-warn' : /^(who|i am|made me)/.test(s) ? 'con-voice' : '');
      const ts = el('span', 'con-t');
      ts.textContent = new Date().toTimeString().slice(0, 8) + ' ';
      line.append(ts, document.createTextNode(''));
      pre.append(line);
      while (pre.childElementCount > maxLines()) pre.firstChild.remove();
      text = s; i = 0;
    }
    next();
    return {
      tick(t, dt) {
        if ((wait -= dt) > 0) return;
        if (i < text.length) {
          line.lastChild.data += text[i++];
          wait = rnd(0.01, 0.05);
        } else {
          wait = rnd(0.3, 1.6);
          next();
        }
      },
    };
  }

  function globe(box) {
    box.classList.add('orb'); // the glossy aero bubble around the wireframe
    const { cv, g } = canvasIn(box);
    let a = 0;
    const nodes = Array.from({ length: 14 }, () => ({ lat: rnd(-1.3, 1.3), lon: rnd(0, Math.PI * 2), p: rnd(0, 6) }));
    return {
      tick(t, dt) {
        a += dt * 0.35;
        const W = cv.width, H = cv.height, R = Math.min(W, H) * 0.38, cx = W / 2, cy = H / 2, tilt = 0.4;
        g.clearRect(0, 0, W, H);
        const P = (lat, lon) => {
          const x = Math.cos(lat) * Math.sin(lon + a), y = Math.sin(lat), z = Math.cos(lat) * Math.cos(lon + a);
          const y2 = y * Math.cos(tilt) - z * Math.sin(tilt), z2 = y * Math.sin(tilt) + z * Math.cos(tilt);
          return [cx + x * R, cy - y2 * R, z2];
        };
        g.lineWidth = 1;
        for (let k = -2; k <= 2; k++) {        // latitudes
          g.beginPath();
          for (let s = 0; s <= 48; s++) { const [x, y, z] = P((k * Math.PI) / 6, (s / 48) * Math.PI * 2); g.strokeStyle = 'rgba(214,112,139,0.5)'; s ? g.lineTo(x, y) : g.moveTo(x, y); }
          g.stroke();
        }
        for (let m = 0; m < 10; m++) {          // meridians, faint at the back
          g.beginPath();
          for (let s = 0; s <= 32; s++) { const [x, y] = P(-Math.PI / 2 + (s / 32) * Math.PI, (m / 10) * Math.PI * 2); s ? g.lineTo(x, y) : g.moveTo(x, y); }
          g.strokeStyle = 'rgba(127,227,255,0.28)';
          g.stroke();
        }
        for (const n of nodes) {
          const [x, y, z] = P(n.lat, n.lon);
          if (z < 0) continue;
          const on = Math.sin(t * 3 + n.p) > 0.6;
          g.fillStyle = on ? '#ffffff' : PINK;
          g.fillRect(Math.round(x) - 1, Math.round(y) - 1, on ? 3 : 2, on ? 3 : 2);
        }
      },
    };
  }

  function net(box) {
    const { cv, g } = canvasIn(box);
    const W = () => cv.width, H = () => cv.height;
    const pts = Array.from({ length: 16 }, () => ({ x: rnd(0, W()), y: rnd(0, H()), vx: rnd(-12, 12), vy: rnd(-12, 12) }));
    let pulses = [];
    return {
      tick(t, dt) {
        g.clearRect(0, 0, W(), H());
        for (const p of pts) {
          p.x += p.vx * dt; p.y += p.vy * dt;
          if (p.x < 0 || p.x > W()) p.vx *= -1;
          if (p.y < 0 || p.y > H()) p.vy *= -1;
        }
        const edges = [];
        for (let i = 0; i < pts.length; i++)
          for (let j = i + 1; j < pts.length; j++) {
            const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
            if (d < 80) { edges.push([i, j]); g.strokeStyle = `rgba(200,185,147,${0.5 * (1 - d / 80)})`; g.beginPath(); g.moveTo(pts[i].x, pts[i].y); g.lineTo(pts[j].x, pts[j].y); g.stroke(); }
          }
        if (edges.length && Math.random() < 0.08) pulses.push({ e: pick(edges), k: 0 });
        pulses = pulses.filter(p => (p.k += dt * 1.2) < 1);
        for (const p of pulses) {
          const [a, b] = p.e.map(i => pts[i]);
          g.fillStyle = AQUA;
          g.fillRect(a.x + (b.x - a.x) * p.k - 1.5, a.y + (b.y - a.y) * p.k - 1.5, 3, 3);
        }
        for (const p of pts) { g.fillStyle = PINK; g.fillRect(p.x - 1.5, p.y - 1.5, 3, 3); }
      },
    };
  }

  function scope(box) {
    box.classList.add('well');
    const { cv, g } = canvasIn(box);
    let ph = 0, spike = 0;
    return {
      tick(t, dt) {
        const W = cv.width, H = cv.height;
        g.fillStyle = 'rgba(5,3,4,0.55)';
        g.fillRect(0, 0, W, H);
        g.fillStyle = '#1c1216';
        for (let x = 0; x < W; x += 16) g.fillRect(x, 0, 1, H);
        for (let y = 0; y < H; y += 12) g.fillRect(0, y, W, 1);
        ph += dt * 4;
        if (Math.random() < 0.01) spike = 1;
        spike *= 0.9;
        g.fillStyle = AQUA;
        for (let x = 0; x < W; x += 2) {
          const v = Math.sin(x * 0.05 + ph) * 0.45 + Math.sin(x * 0.13 - ph * 1.7) * 0.2 + rnd(-0.06, 0.06) + (Math.abs(x - W / 2) < 6 ? spike * rnd(-1, 1) : 0);
          g.fillRect(x, Math.round(H / 2 + v * H * 0.4), 2, 2);
        }
      },
    };
  }

  function radar(box) {
    const { cv, g } = canvasIn(box);
    let a = 0;
    const blips = [];
    return {
      tick(t, dt) {
        const W = cv.width, H = cv.height, R = Math.min(W, H) * 0.45, cx = W / 2, cy = H / 2;
        g.clearRect(0, 0, W, H);
        g.strokeStyle = 'rgba(127,227,255,0.25)';
        for (const k of [1, 0.66, 0.33]) { g.beginPath(); g.arc(cx, cy, R * k, 0, Math.PI * 2); g.stroke(); }
        g.beginPath(); g.moveTo(cx - R, cy); g.lineTo(cx + R, cy); g.moveTo(cx, cy - R); g.lineTo(cx, cy + R); g.stroke();
        a = (a + dt * 1.6) % (Math.PI * 2);
        for (let k = 0; k < 18; k++) {             // the fading wake of the sweep
          g.strokeStyle = `rgba(214,112,139,${0.5 * (1 - k / 18)})`;
          g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(a - k * 0.04) * R, cy + Math.sin(a - k * 0.04) * R); g.stroke();
        }
        if (Math.random() < 0.04) blips.push({ r: rnd(0.15, 0.95) * R, th: a, life: 1 });
        for (const b of blips) {
          b.life -= dt * 0.5;
          g.fillStyle = `rgba(255,255,255,${Math.max(0, b.life)})`;
          g.fillRect(cx + Math.cos(b.th) * b.r - 1, cy + Math.sin(b.th) * b.r - 1, 3, 3);
        }
        while (blips.length && blips[0].life <= 0) blips.shift();
      },
    };
  }

  function hexdump(box) {
    const pre = el('div', 'hexd');
    box.append(pre);
    const word = () => pick(['4c 41 49 4e', '57 49 52 45 44', '6c 61 69 6e', '00 00 00 00', `${hex(2)} ${hex(2)} ${hex(2)} ${hex(2)}`]);
    let addr = Math.floor(rnd(0, 0xffff)), wait = 0;
    return {
      tick(t, dt) {
        if ((wait -= dt) > 0) return;
        wait = rnd(0.08, 0.35);
        const line = el('div');
        line.textContent = `${(addr += 16).toString(16).padStart(6, '0')}  ${word()}  ${hex(2)} ${hex(2)}`;
        if (Math.random() < 0.05) line.className = 'hot';
        pre.append(line);
        while (pre.childElementCount > Math.max(3, Math.floor(box.clientHeight / 12))) pre.firstChild.remove();
      },
    };
  }

  // scrolling pixel text, in the same hand-drawn font as the logon
  const PHRASES = ['made me sad.', 'present day. present time.', 'no matter where you are, everyone is always connected.',
    'close the world. open the next.', 'who are you?', 'let us all love lain.', 'the wired is not an upper layer of the real world.',
    'and you don\'t seem to understand.', 'i am falling. i am fading.'];
  function marquee(box) {
    const { cv, g } = canvasIn(box);
    const S = Math.max(2, Math.min(4, Math.floor(cv.height / 10)));
    let strip = null, x = 0, color = BONE;
    function load() {
      const r = LEDFONT.render(pick(PHRASES));
      strip = r;
      x = cv.width;
      color = Math.random() < 0.35 ? PINK : BONE;
    }
    load();
    return {
      tick(t, dt) {
        x -= dt * 60;
        if (x < -strip.cols * S) load();
        g.clearRect(0, 0, cv.width, cv.height);
        const y0 = Math.round((cv.height - strip.rows * S) / 2);
        const jx = Math.random() < 0.02 ? rnd(-6, 6) : 0;   // a small tear now and then
        g.fillStyle = color;
        g.globalAlpha = 0.75;
        for (let yy = 0; yy < strip.rows; yy++)
          for (let xx = 0; xx < strip.cols; xx++)
            if (strip.bitmap[yy * strip.cols + xx]) g.fillRect(Math.round(x + xx * S + jx), y0 + yy * S, S, S);
        g.globalAlpha = 1;
      },
    };
  }

  const KINDS = { console: console_, globe, net, scope, radar, hex: hexdump, marquee };

  function layout(zones) {
    widgets = [];
    layer.replaceChildren();
    for (let z of zones) {
      if (!KINDS[z.kind] || z.width < 60 || z.height < 24) continue;
      if (z.kind === 'globe' || z.kind === 'radar') {   // round things live in squares
        const s = Math.min(z.width, z.height);
        z = { ...z, left: z.left + (z.width - s) / 2, top: z.top + (z.height - s) / 2, width: s, height: s };
      }
      const box = el('div', `dz dz-${z.kind}`);
      Object.assign(box.style, { left: `${Math.round(z.left)}px`, top: `${Math.round(z.top)}px`, width: `${Math.round(z.width)}px`, height: `${Math.round(z.height)}px` });
      layer.append(box);
      widgets.push(KINDS[z.kind](box));
    }
    if (!raf) raf = requestAnimationFrame(loop);
  }

  return { layout };
})();
