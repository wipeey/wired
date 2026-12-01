// WIRED — the settings window. Tabs: general (sound levels, size of the chat, colour themes) and profile (your picture, your status).
// Everything is remembered per browser. WSettings.open() shows the window.
window.WSettings = (() => {
  const root = document.documentElement;
  const get = (k, d) => localStorage.getItem(`wired.${k}`) ?? d;
  const THEMES = [
    ['wired', 'wired', '#d6708b'],
    ['navi', 'navi', '#49d2ff'],
    ['phosphor', 'phosphor', '#5dff8a'],
    ['amber', 'amber', '#ffb000'],
    ['violet', 'violet', '#b69cff'],
    ['mono', 'mono', '#e8e8e8'],
  ];
  const FS = { min: 10, max: 20, def: 13 };
  const CW = { min: 55, max: 100, def: 100 };
  const ZM = { min: 60, max: 160, def: 100 };

  function theme(id) {
    if (!THEMES.some(t => t[0] === id)) id = 'wired';
    root.dataset.theme = id;
    localStorage.setItem('wired.theme', id);
  }
  function chatSize(px) {
    px = Math.max(FS.min, Math.min(FS.max, Math.round(+px) || FS.def));
    root.style.setProperty('--chat-fs', `${px}px`);
    localStorage.setItem('wired.chatfs', String(px));
    return px;
  }
  function chatWidth(pc) {
    pc = Math.max(CW.min, Math.min(CW.max, Math.round(+pc) || CW.def));
    root.style.setProperty('--chat-w', String(pc));
    localStorage.setItem('wired.chatw', String(pc));
    return pc;
  }
  // the zoom of the whole app (desktop app: the window's own zoom, so layout and text scale together)
  function zoom(pc) {
    pc = Math.max(ZM.min, Math.min(ZM.max, Math.round(+pc) || ZM.def));
    localStorage.setItem('wired.zoom', String(pc));
    window.wiredDesktop?.setZoom(pc / 100);
    return pc;
  }
  if (window.wiredDesktop) zoom(get('zoom', ZM.def));
  theme(get('theme', 'wired'));
  chatSize(get('chatfs', FS.def));
  chatWidth(get('chatw', CW.def));

  const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls || '', textContent: text ?? '' });

  // ── tab 1: sound, chat, themes ──
  function general(body, win) {
    const paints = [];
    // a labelled slider: read() gives the current number, write(n) applies it (and returns what it kept)
    function slider(label, { min, max, read, write, show, after }) {
      const row = el('label', 'set-row');
      const input = Object.assign(el('input'), { type: 'range', min, max, step: 1, value: read() });
      const val = el('span', 'set-val');
      const paint = () => { input.value = read(); val.textContent = show(+input.value); };
      input.addEventListener('input', () => { write(+input.value); paint(); });
      if (after) input.addEventListener('change', after);
      row.append(el('span', 'set-l', label), input, val);
      paints.push(paint);
      paint();
      body.append(row);
    }
    body.append(el('p', 'set-h', 'sound'));
    slider('ambience', { min: 0, max: 100, read: () => Math.round(WVol.mix('ambient') * 100), write: v => WVol.setMix('ambient', v), show: v => (v ? `${v}%` : 'off') });
    slider('effects', { min: 0, max: 100, read: () => Math.round(WVol.mix('sfx') * 100), write: v => WVol.setMix('sfx', v), show: v => (v ? `${v}%` : 'off'),
      after: () => window.WSfx?.play('received') }); // a sample, so you can hear the level you picked
    body.append(el('p', 'whisper set-n', 'the speaker in the top bar is the master: these two sit under it. (the minigame sounds follow “effects”.)'));

    body.append(el('p', 'set-h', 'chat'));
    slider('text size', { min: FS.min, max: FS.max, read: () => +root.style.getPropertyValue('--chat-fs').replace('px', '') || FS.def, write: chatSize, show: v => `${v}px` });
    slider('width', { min: CW.min, max: CW.max, read: () => +root.style.getPropertyValue('--chat-w') || CW.def, write: chatWidth, show: v => `${v}%` });

    if (window.wiredDesktop) {
      body.append(el('p', 'set-h', 'app'));
      slider('zoom', { min: ZM.min, max: ZM.max, read: () => +get('zoom', ZM.def), write: v => localStorage.setItem('wired.zoom', String(v)), show: v => `${v}%`,
        after: () => zoom(get('zoom', ZM.def)) }); // applied on release: zooming under the slider would move it
      const upd = Object.assign(el('button', 'w95btn', 'Check for updates'), { type: 'button' });
      upd.addEventListener('click', () => window.wiredDesktop.checkUpdates());
      body.append(upd, el('p', 'whisper set-n', `Wired desktop ${window.wiredDesktop.version}: updates are checked on start and every few hours.`));
    }
    body.append(el('p', 'set-h', 'theme'));
    const themes = el('div', 'set-themes');
    const paintThemes = () => themes.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.t === root.dataset.theme)));
    for (const [id, name, c] of THEMES) {
      const b = Object.assign(el('button', 'set-theme'), { type: 'button', title: name });
      b.dataset.t = id;
      b.append(Object.assign(el('span', 'set-sw'), { style: `background:${c}` }), el('span', '', name));
      b.addEventListener('click', () => { theme(id); paintThemes(); });
      themes.append(b);
    }
    paintThemes();
    body.append(themes);
    win.reset = () => {
      WVol.setMix('ambient', 100); WVol.setMix('sfx', 100);
      chatSize(FS.def); chatWidth(CW.def); theme('wired'); if (window.wiredDesktop) zoom(ZM.def);
      paints.forEach(p => p()); paintThemes();
    };
  }

  // ── tab 2: profile (your picture and your status) ──
  function profile(body, win, redraw) {
    const P = window.WProfile;
    if (!P) return body.append(el('p', 'whisper', 'the chat is still loading…'));
    body.append(el('p', 'set-h', 'picture'));
    const row = el('div', 'set-pic');
    row.append(WAvatar.el(P.name, 'big'));
    const col = el('div', 'set-pic-btns');
    const change = Object.assign(el('button', 'w95btn', 'Change picture…'), { type: 'button' });
    change.addEventListener('click', () => P.pick(() => setTimeout(redraw, 350)));
    col.append(change);
    if (P.hasPicture()) {
      const rm = Object.assign(el('button', 'w95btn', 'Remove'), { type: 'button' });
      rm.addEventListener('click', async () => { await P.remove(); setTimeout(redraw, 350); });
      col.append(rm);
    }
    col.append(el('p', 'whisper', 'any image: it is cropped square and kept at 256×256.'));
    row.append(col);
    body.append(row);

    body.append(el('p', 'set-h', 'status'));
    const form = el('form', 'set-status');
    const input = Object.assign(el('input'), { value: P.status(), maxLength: 40, placeholder: 'a few words under your name', spellcheck: false });
    const save = Object.assign(el('button', 'w95btn', 'Save'), { type: 'submit' });
    form.append(input, save);
    form.addEventListener('submit', e => { e.preventDefault(); P.setStatus(input.value.trim()); });
    body.append(form, el('p', 'whisper set-n', 'shown to everyone, under your name in the list. 40 characters; empty to clear.'));
  }

  // ── tab 3: devices (microphone, speakers, camera) ──
  function devices(body, win, redraw) {
    const D = window.WDevices;
    if (!navigator.mediaDevices) return body.append(el('p', 'whisper', 'devices need https.'));
    const holder = el('div', 'set-dev');
    body.append(holder);
    let preview = null;
    const stopPreview = () => { preview?.getTracks().forEach(t => t.stop()); preview = null; };
    win.onClose = stopPreview;
    (async () => {
      let l = await D.list();
      const named = [...l.mic, ...l.cam, ...l.out].some(d => d.label);
      if (!named && (l.mic.length || l.cam.length)) {
        const ask = Object.assign(el('button', 'w95btn', 'Allow access to list my devices'), { type: 'button' });
        ask.addEventListener('click', async () => { ask.disabled = true; await D.unlock(); redraw(); });
        holder.append(el('p', 'whisper', 'the browser hides device names until you allow the microphone / camera once.'), ask);
        if (!l.mic.length && !l.cam.length) return;
      }
      const select = (kind, label, items, empty) => {
        holder.append(el('p', 'set-h', label));
        const sel = el('select', 'set-select');
        sel.append(Object.assign(el('option', '', `system default`), { value: '' }));
        items.filter(d => d.deviceId !== 'default' && d.deviceId !== 'communications').forEach((d, i) => sel.append(Object.assign(el('option', '', d.label || `${label} ${i + 1}`), { value: d.deviceId })));
        sel.value = [...sel.options].some(o => o.value === D.pref(kind)) ? D.pref(kind) : '';
        sel.addEventListener('change', () => { D.set(kind, sel.value); if (kind === 'cam' && preview) showPreview(); });
        holder.append(sel);
        if (!items.length) holder.append(el('p', 'whisper set-n', empty));
        return sel;
      };
      select('mic', 'microphone', l.mic, 'no microphone found.');
      holder.append(el('p', 'whisper set-n', 'changing it during a call switches the call over at once.'));

      // voice detection: a live meter of your microphone, and the level above which it is sent
      holder.append(el('p', 'set-h', 'voice detection'));
      const V = D.vad;
      const onRow = el('label', 'set-check');
      const onBox = Object.assign(el('input'), { type: 'checkbox', checked: V.on() });
      onBox.addEventListener('change', () => V.setOn(onBox.checked));
      onRow.append(onBox, el('span', '', 'only send my voice when I speak'));
      const meter = el('div', 'set-meter');
      const fill = el('i', 'set-meter-fill'), mark = el('b', 'set-meter-mark');
      meter.append(fill, mark);
      const sens = Object.assign(el('input'), { type: 'range', min: 0, max: 100, step: 1, value: V.threshold() });
      const paintMark = () => { mark.style.left = `${sens.value}%`; };
      sens.addEventListener('input', () => { V.setThreshold(sens.value); paintMark(); });
      paintMark();
      holder.append(onRow, meter, sens, el('p', 'whisper set-n', 'speak: the bar should pass the line. a quiet room: put the line just above the noise. off = the mic is always open.'));
      // the meter listens to the chosen microphone while this tab is open
      (async () => {
        try {
          const base = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
          const raw = await navigator.mediaDevices.getUserMedia({ audio: { ...base, ...D.exact(D.pref('mic')) } })
            .catch(() => navigator.mediaDevices.getUserMedia({ audio: base })); // the chosen microphone is gone: the default one
          const ac = new AudioContext();
          const an = Object.assign(ac.createAnalyser(), { fftSize: 1024 });
          ac.createMediaStreamSource(raw).connect(an);
          const buf = new Float32Array(an.fftSize);
          let alive = true;
          const tick = () => {
            if (!alive) return;
            const lv = V.level(an, buf);
            fill.style.width = `${lv}%`;
            fill.classList.toggle('hot', lv >= +sens.value);
            requestAnimationFrame(tick);
          };
          tick();
          const prev = win.onClose;
          win.onClose = () => { alive = false; raw.getTracks().forEach(t => t.stop()); ac.close(); prev?.(); };
        } catch { meter.append(el('span', 'set-meter-off', 'microphone unavailable')); }
      })();
      const out = select('out', 'speakers / headphones', l.out, 'no output device listed.');
      if (!('setSinkId' in AudioContext.prototype)) { out.disabled = true; holder.append(el('p', 'whisper set-n', 'this browser cannot choose where sound goes: it uses the system default.')); }
      const test = Object.assign(el('button', 'w95btn', 'Test sound'), { type: 'button' });
      test.addEventListener('click', async () => {
        const ac = new AudioContext();
        await D.route(ac);
        const o = ac.createOscillator(), g = ac.createGain();
        o.frequency.value = 660; g.gain.value = 0.15 * (window.WVol?.get?.() ?? 1);
        o.connect(g).connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.35);
        o.onended = () => ac.close();
      });
      holder.append(test);
      select('cam', 'camera', l.cam, 'no camera found.');
      const video = Object.assign(el('video', 'set-preview'), { autoplay: true, muted: true, playsInline: true });
      video.hidden = true;
      const showPreview = async () => {
        stopPreview();
        try { preview = await navigator.mediaDevices.getUserMedia({ video: { ...D.exact(D.pref('cam')) } }); video.srcObject = preview; video.hidden = false; }
        catch { video.hidden = true; }
      };
      const pv = Object.assign(el('button', 'w95btn', 'Preview camera'), { type: 'button' });
      pv.addEventListener('click', () => { if (preview) { stopPreview(); video.hidden = true; } else showPreview(); });
      holder.append(pv, video);
    })();
  }

  function open(tab = 'general') {
    const body = el('div', 'set');
    const tabs = el('div', 'set-tabs');
    const pane = el('div', 'set-pane');
    const win = {};
    const show = t => {
      tab = t;
      tabs.querySelectorAll('button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.t === t)));
      pane.replaceChildren();
      win.onClose?.(); win.onClose = null;
      if (t === 'profile') profile(pane, win, () => show('profile'));
      else if (t === 'devices') devices(pane, win, () => show('devices'));
      else general(pane, win);
    };
    for (const [t, label] of [['general', 'general'], ['devices', 'devices'], ['profile', 'profile']]) {
      const b = Object.assign(el('button', 'set-tab', label), { type: 'button', role: 'tab' });
      b.dataset.t = t;
      b.addEventListener('click', () => show(t));
      tabs.append(b);
    }
    body.append(tabs, pane);
    show(tab);
    WWin.open({ id: 'settings', title: 'settings', body, width: 400, onClose: () => win.onClose?.(), buttons: [
      { label: 'Reset', fn: () => tab === 'general' && win.reset?.() },
      { label: 'OK', fn: w => w.close(), primary: true },
    ] });
  }
  return { open, theme, chatSize, chatWidth };
})();
