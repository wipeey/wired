// WIRED — admin client
(async () => {
  const $ = id => document.getElementById(id);
  const me = await fetch('/api/me').then(r => r.json()).catch(() => null);
  if (!me) return ((window.top || window).location.href = '/login');

  function say(text, ok = false) {
    $('msg').textContent = text;
    $('msg').className = 'whisper ' + (ok ? 'ok' : 'err');
  }

  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({ error: 'the wired did not answer' }));
    if (!res.ok) throw new Error(data.error || res.statusText);
    return data;
  }

  const td = (text, cls) => Object.assign(document.createElement('td'), { textContent: text, className: cls || '' });
  function button(label, onClick) {
    const b = document.createElement('button');
    b.textContent = label;
    b.addEventListener('click', onClick);
    return b;
  }

  function render(list) {
    $('total').textContent = `${list.length} presence${list.length > 1 ? 's' : ''}`;
    $('rows').replaceChildren(...list
      .sort((a, b) => a.created - b.created)
      .map(u => {
        const tr = document.createElement('tr');
        const state = u.banned ? td('banned', 'banned') : td(u.online ? 'online' : 'absent', u.online ? 'on' : 'off');
        const actions = td('', 'actions');
        const name = encodeURIComponent(u.name);
        // other sysops are only managed by the "admin" account; yourself, you can always manage
        const mine = u.name === me.username;
        const guarded = u.role === 'admin' && me.username !== 'admin' && !mine;
        if (!guarded) actions.append(
          button('password', async () => {
            const pw = prompt(`new password for ${u.name}:`);
            if (pw === null) return;
            run(() => api('PATCH', `/api/users/${name}`, { password: pw }), `password of ${u.name} rewritten.`);
          }),
          button(u.role === 'admin' ? 'demote' : 'promote', () =>
            run(() => api('PATCH', `/api/users/${name}`, { role: u.role === 'admin' ? 'user' : 'admin' }),
              `${u.name} is now ${u.role === 'admin' ? 'user' : 'admin'}.`)),
        );
        // a sysop can only be banned by the "admin" account itself
        const canBan = u.role !== 'admin' || me.username === 'admin';
        if (u.name !== me.username && canBan) {
          actions.append(u.banned
            ? button('unban', () => run(() => api('PATCH', `/api/users/${name}`, { banned: false }), `${u.name} may return.`))
            : button('ban', () => {
              if (!confirm(`cast ${u.name} out of the wired?`)) return;
              run(() => api('PATCH', `/api/users/${name}`, { banned: true }), `${u.name} has been cast out.`);
            }));
        }
        if (u.name !== me.username && !guarded) {
          actions.append(button('erase', () => {
            if (!confirm(`erase ${u.name} from the wired?`)) return;
            run(() => api('DELETE', `/api/users/${name}`), `${u.name} was erased.`);
          }));
        }
        if (u.banned) tr.classList.add('banned');
        tr.append(
          td(u.name + (u.name === me.username ? ' (you)' : ''), u.role === 'admin' ? 'admin' : ''),
          state,
          td(new Date(u.created).toISOString().slice(0, 10), 'off'),
          actions,
        );
        return tr;
      }));
  }

  async function run(fn, okText) {
    try {
      render(await fn());
      say(okText, true);
      loadLog();
    } catch (e) {
      say(e.message);
    }
  }

  $('issue').addEventListener('submit', e => {
    e.preventDefault();
    const f = e.target;
    const body = Object.fromEntries(new FormData(f));
    run(async () => {
      const list = await api('POST', '/api/users', body);
      f.reset();
      return list;
    }, `${body.username} has been issued an account.`);
  });

  run(() => api('GET', '/api/users'), '');

  // ── message of the day ──
  const motdText = $('motdText');
  const MOTD_MAX = 64;
  const count = () => {
    const n = [...motdText.value].length;
    $('motdCount').textContent = `${n}/${MOTD_MAX}`;
    $('motdCount').classList.toggle('full', n >= MOTD_MAX);
  };
  motdText.addEventListener('input', count);
  api('GET', '/api/motd').then(m => { motdText.value = m.text || ''; count(); }).catch(() => {});
  async function setMotd(text) {
    try {
      const m = await api('POST', '/api/motd', { text });
      motdText.value = m.text;
      count();
      say(m.text ? 'the message now drifts across every screen.' : 'the message is gone.', true);
      loadLog();
    } catch (e) {
      say(e.message);
    }
  }
  $('motdForm').addEventListener('submit', e => { e.preventDefault(); setMotd(motdText.value); });
  $('motdClear').addEventListener('click', () => setMotd(''));

  // ── moderation log ──
  const VERB = { issue: 'issued an account to', password: 'reset the password of', promote: 'promoted', demote: 'demoted',
    ban: 'banned', unban: 'unbanned', erase: 'erased', delete: 'deleted a message from', motd: 'set the message of the day', nuke: 'wiped the public chat' };
  async function loadLog() {
    const list = await api('GET', '/api/modlog').catch(() => []);
    $('logCount').textContent = `${list.length} entr${list.length === 1 ? 'y' : 'ies'}`;
    if (!list.length) return $('modlog').replaceChildren(Object.assign(document.createElement('li'), { className: 'empty', textContent: 'nothing has happened yet.' }));
    $('modlog').replaceChildren(...list.map(e => {
      const li = document.createElement('li');
      const t = document.createElement('time');
      t.textContent = new Date(e.at).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' });
      const line = document.createElement('span');
      const part = (cls, text) => Object.assign(document.createElement('span'), { className: cls, textContent: text });
      line.append(part('who', e.by), ' ', part(`act ${e.action}`, VERB[e.action] || e.action), e.target ? ' ' : '', e.target ? part('who', e.target) : '');
      if (e.detail) line.append(' — ', part('detail', e.detail));
      li.append(t, line);
      return li;
    }));
  }
  loadLog();
})();
