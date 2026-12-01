// WIRED — voice channels: a window listing the persistent voice rooms, with a form to open your own (optionally locked).
// WChannels.init(socket, calls, { flash, me }) · WChannels.open()
window.WChannels = (() => {
  const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls || '', textContent: text ?? '' });
  const chans = new Map(); // id → { id, name, owner, locked, members }
  let socket, calls, host = {}, me = '', isAdmin = false, win = null, listEl = null, errEl = null;

  const mine = ch => ch.members.includes(me);
  function join(ch) {
    if (calls.busy) return host.flash?.('hang up your current call first');
    const go = pw => calls.joinChannel(ch.id, ch.name, pw);
    if (!ch.locked || ch.owner === me) return go();
    const form = el('form', 'vc-pw');
    const input = Object.assign(el('input'), { type: 'password', placeholder: 'password', maxLength: 32, autocomplete: 'off' });
    form.append(el('p', '', `“${ch.name}” is locked`), input);
    const ok = w => { go(input.value); w.close(); };
    const w = WWin.open({ id: 'vcpw', title: 'password', body: form, width: 300, buttons: [{ label: 'Enter', primary: true, fn: ok }, { label: 'Cancel', fn: x => x.close() }] });
    form.addEventListener('submit', e => { e.preventDefault(); ok(w); });
    input.focus();
  }

  function paint() {
    if (!listEl) return;
    const items = [...chans.values()].sort((a, b) => b.members.length - a.members.length || a.name.localeCompare(b.name));
    listEl.replaceChildren();
    if (!items.length) listEl.append(el('p', 'vc-empty', 'no channel yet. open the first one below.'));
    for (const ch of items) {
      const row = el('div', 'vc-row' + (mine(ch) ? ' here' : ''));
      const head = el('div', 'vc-head');
      head.append(el('b', 'vc-name', `${ch.locked ? '🔒 ' : '# '}${ch.name}`), el('span', 'vc-meta', `by ${ch.owner} · ${ch.members.length} in`));
      const people = el('div', 'vc-people');
      for (const n of ch.members) { const p = el('span', 'vc-person'); p.append(window.WAvatar ? WAvatar.el(n, 'sm') : '', el('span', '', n)); people.append(p); }
      const btns = el('div', 'vc-btns');
      if (mine(ch)) { const b = el('button', 'w95btn', 'Leave'); b.type = 'button'; b.addEventListener('click', () => calls.hangup()); btns.append(b); }
      else { const b = el('button', 'w95btn primary', 'Join'); b.type = 'button'; b.addEventListener('click', () => join(ch)); btns.append(b); }
      if (ch.owner === me || isAdmin) {
        const x = el('button', 'w95btn danger', 'Close'); x.type = 'button';
        x.addEventListener('click', () => { if (confirm(`close “${ch.name}” for everyone?`)) socket.emit('vc:close', ch.id); });
        btns.append(x);
      }
      row.append(head, people, btns);
      listEl.append(row);
    }
  }

  function open() {
    if (win) return;
    const body = el('div', 'vc');
    listEl = el('div', 'vc-list');
    const form = el('form', 'vc-new');
    const name = Object.assign(el('input'), { placeholder: 'channel name', maxLength: 32, required: true });
    const pw = Object.assign(el('input'), { type: 'password', placeholder: 'password (optional)', maxLength: 32, autocomplete: 'off' });
    const go = Object.assign(el('button', 'w95btn primary', 'Open channel'), { type: 'submit' });
    errEl = el('p', 'vc-err');
    form.append(name, pw, go);
    form.addEventListener('submit', e => {
      e.preventDefault();
      errEl.textContent = '';
      socket.emit('vc:create', { name: name.value, password: pw.value });
      name.value = pw.value = '';
    });
    body.append(el('p', 'vc-lead', 'voice channels stay open until their owner closes them. drop in and out whenever you like.'), listEl, el('p', 'vc-h', 'open a channel'), form, errEl);
    win = WWin.open({ id: 'channels', title: 'voice channels', body, width: 460, onClose: () => { win = listEl = errEl = null; } });
    win.el.classList.add('vcwin');
    paint();
  }

  function init(sock, callsApi, opts = {}) {
    socket = sock; calls = callsApi; host = opts; me = opts.me || ''; isAdmin = !!opts.admin;
    socket.on('vc:list', l => { chans.clear(); for (const c of l) chans.set(c.id, c); paint(); });
    socket.on('vc:info', c => { if (c.closed) chans.delete(c.id); else chans.set(c.id, c); paint(); });
    socket.on('vc:error', (msg, id) => { if (errEl) errEl.textContent = msg; if (!id || !calls.busy) host.flash?.(msg); });
    socket.on('vc:created', id => { const c = chans.get(id); if (c && !calls.busy && confirm(`“${c.name}” is open. join it now?`)) join(c); });
  }
  return { init, open };
})();
