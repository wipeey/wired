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
      chatSize(FS.def); chatWidth(CW.def); theme('wired');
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

  function open(tab = 'general') {
    const body = el('div', 'set');
    const tabs = el('div', 'set-tabs');
    const pane = el('div', 'set-pane');
    const win = {};
    const show = t => {
      tab = t;
      tabs.querySelectorAll('button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.t === t)));
      pane.replaceChildren();
      if (t === 'profile') profile(pane, win, () => show('profile'));
      else general(pane, win);
    };
    for (const [t, label] of [['general', 'general'], ['profile', 'profile']]) {
      const b = Object.assign(el('button', 'set-tab', label), { type: 'button', role: 'tab' });
      b.dataset.t = t;
      b.addEventListener('click', () => show(t));
      tabs.append(b);
    }
    body.append(tabs, pane);
    show(tab);
    WWin.open({ id: 'settings', title: 'settings', body, width: 400, buttons: [
      { label: 'Reset', fn: () => tab === 'general' && win.reset?.() },
      { label: 'OK', fn: w => w.close(), primary: true },
    ] });
  }
  return { open, theme, chatSize, chatWidth };
})();
