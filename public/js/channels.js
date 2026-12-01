// WIRED — voice channels, TeamSpeak-style: a "voice" tab in the side panel with the channel tree (people listed under
// each channel), double-click (or ›) to drop in, + to open your own, optionally locked with a password.
// WChannels.init(socket, calls, { flash, me, admin, repaint, showTab }) · renderList() · count() · open()
window.WChannels = (() => {
  const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls || '', textContent: text ?? '' });
  const chans = new Map(); // id → { id, name, owner, locked, members }
  let socket, calls, host = {}, me = '', isAdmin = false;
  let creating = false, errText = '';

  const mine = ch => ch.members.includes(me);
  const repaint = () => host.repaint?.();

  function join(ch) {
    if (mine(ch)) return;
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

  const count = () => chans.size;
  function renderList() {
    const out = [];
    const items = [...chans.values()].sort((a, b) => a.name.localeCompare(b.name));
    for (const ch of items) {
      const here = mine(ch);
      const li = el('li', 'vc-chan' + (here ? ' here' : ''));
      li.title = here ? 'you are in this channel' : 'double-click to join';
      li.append(el('span', 'vc-ico', ch.locked ? '▣' : '▤'), el('span', 'vc-name', ch.name));
      const acts = el('span', 'vc-acts');
      if (here) acts.append(act('✕', 'leave the channel', () => calls.hangup()));
      else acts.append(act('›', 'join', () => join(ch)));
      if (ch.owner === me || isAdmin) acts.append(act('×', 'close this channel', () => { if (confirm(`close “${ch.name}” for everyone?`)) socket.emit('vc:close', ch.id); }));
      li.append(acts);
      li.addEventListener('dblclick', () => join(ch));
      out.push(li);
      for (const n of ch.members) {
        const u = el('li', 'vc-user' + (n === me ? ' me' : ''));
        if (window.WAvatar) u.append(WAvatar.el(n, 'sm'));
        u.append(el('span', '', n));
        if (ch.status?.[n] && window.WMuteIcons) u.append(WMuteIcons(ch.status[n]));
        out.push(u);
      }
    }
    if (!items.length) out.push(el('li', 'vc-empty', 'no voice channel yet.'));

    const row = el('li', 'vc-add');
    if (!creating) {
      row.append(act('+ new channel', 'open a voice channel', () => { creating = true; errText = ''; repaint(); }, 'vc-addbtn'));
    } else {
      const form = el('form', 'vc-new');
      const name = Object.assign(el('input'), { placeholder: 'channel name', maxLength: 32, required: true });
      const pw = Object.assign(el('input'), { type: 'password', placeholder: 'password (optional)', maxLength: 32, autocomplete: 'off' });
      const go = Object.assign(el('button', 'vc-go', 'open'), { type: 'submit' });
      const cancel = Object.assign(el('button', 'vc-cancel', 'cancel'), { type: 'button' });
      cancel.addEventListener('click', () => { creating = false; repaint(); });
      form.append(name, pw, el('span', 'vc-formbtns'), el('p', 'vc-err', errText));
      form.querySelector('.vc-formbtns').append(go, cancel);
      form.addEventListener('submit', e => { e.preventDefault(); errText = ''; socket.emit('vc:create', { name: name.value, password: pw.value }); });
      row.append(form);
      setTimeout(() => name.focus(), 0);
    }
    out.push(row);
    return out;
  }
  function act(label, title, fn, cls = 'vc-act') {
    const b = Object.assign(el('button', cls, label), { type: 'button', title });
    b.addEventListener('click', e => { e.stopPropagation(); fn(); });
    return b;
  }

  function init(sock, callsApi, opts = {}) {
    socket = sock; calls = callsApi; host = opts; me = opts.me || ''; isAdmin = !!opts.admin;
    socket.on('vc:list', l => { chans.clear(); for (const c of l) chans.set(c.id, c); repaint(); });
    socket.on('vc:info', c => { if (c.closed) chans.delete(c.id); else chans.set(c.id, c); repaint(); });
    socket.on('vc:error', (msg, id) => { errText = msg; if (!id || !calls.busy) host.flash?.(msg); repaint(); });
    socket.on('vc:created', id => { creating = false; repaint(); const c = chans.get(id); if (c && !calls.busy) join(c); });
  }
  return { init, renderList, count, open: () => host.showTab?.('voice') };
})();
