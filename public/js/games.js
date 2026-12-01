// WIRED — minigames, client side: the invite block in the chat, the table window (players, rounds, host controls),
// and a registry the four games plug into (game-chess.js, game-hangman.js, game-impostor.js, game-poker.js).
// The server (games/manager.js) is the referee: this only draws what it is told and sends what you do.
window.WGames = (() => {
  const renderers = {};
  const register = (type, r) => { renderers[type] = r; };
  const GAMES = [
    ['chess', 'Chess', 'two players, one board. Colours swap every round.'],
    ['hangman', 'Hangman', 'in French. One gallows, everybody guesses in turn.'],
    ['impostor', 'Impostor', 'in French. One of you has a different word. Find them. 3+ players.'],
    ['poker', 'Poker', "texas hold'em, 2–6 players, chips carry over."],
    ['cinema', 'Cinema', 'a film from a torrent, watched together on a big screen. One cinema at a time.'],
  ];
  const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls || '', textContent: text ?? '' });
  const btn = (label, fn, cls = '') => { const b = Object.assign(el('button', `mg-btn ${cls}`, label), { type: 'button' }); b.addEventListener('click', fn); return b; };

  // ── pixel sprites: a grid of characters, one palette colour each, drawn as crisp svg rects ──
  function sprite(grid, palette, px = 4) {
    const NS = 'http://www.w3.org/2000/svg';
    const w = Math.max(...grid.map(r => r.length)), h = grid.length;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.setAttribute('width', w * px);
    svg.setAttribute('height', h * px);
    svg.setAttribute('shape-rendering', 'crispEdges');
    svg.setAttribute('aria-hidden', 'true');
    grid.forEach((row, y) => {
      for (let x = 0; x < row.length;) {
        const c = row[x];
        let n = 1;
        while (row[x + n] === c) n++;
        if (palette[c]) {
          const r = document.createElementNS(NS, 'rect');
          r.setAttribute('x', x); r.setAttribute('y', y); r.setAttribute('width', n); r.setAttribute('height', 1); r.setAttribute('fill', palette[c]);
          svg.append(r);
        }
        x += n;
      }
    });
    return svg;
  }
  // a small icon for each game (invite block, create window)
  const ICON_PAL = { k: '#0a0a1c', a: '#ffd23f', b: '#4cc9f0', c: '#ff4d6d', w: '#e8e8ff', g: '#3ddc84' };
  const ICONS = {
    chess: ['..kk....', '.kaak...', 'kaaaak..', 'kaakaak.', '..kaaak.', '.kaaaak.', 'kaaaaaak', 'kkkkkkkk'],
    hangman: ['.kkkkkk.', '.kw..kc.', '.kw..kk.', '.kw.kck.', '.kw..kc.', '.kw.....', 'kkkk....', 'kkkkkk..'],
    impostor: ['..kkkk..', '.kbbbbk.', 'kbbwwbbk', 'kbbwwbbk', 'kbbbbbbk', 'kbbbbbbk', '.kbkkbk.', '.kk..kk.'],
    cinema: ['kkkkkkkkkk', 'kaakaakaak', 'kkkkkkkkkk', 'kbbbbbbbbk', 'kbwwbbbbbk', 'kbwbbbccbk', 'kbbbbbccbk', 'kkkkkkkkkk'],
    poker: ['...kk...', '..kccck.', '.kcccck.', 'kcccccck', 'kcccccck', '.kk.kk..', '...kk...', '..kkkk..'].map(r => r.replace(/c/g, 'w')),
  };
  const icon = (type, px = 4) => sprite(ICONS[type] || ICONS.chess, ICON_PAL, px);

  let socket = null, me = null, host = {};
  let defs = {};            // game type → option definitions (from the server)
  let skew = 0;             // server clock − my clock, so countdowns agree
  const infos = new Map();  // table id → what the chat's blocks show of it
  const cards = new Map();  // table id → Set(block elements)
  let win = null, box = null;
  let current = null;       // the last full view of my table
  let opening = null;       // a table I just asked for: its window opens when its view arrives
  let restore = false;      // right after (re)connecting: sit back down at my table
  const ui = {};            // per-table, per-renderer ui state (selected square, typed clue…)

  // ── the invite block in the chat ──
  function paintCard(card) {
    const id = card.dataset.id, info = infos.get(id);
    const mine = current?.id === id;
    const txt = card.querySelector('.gcard-sub'), join = card.querySelector('.join'), watch = card.querySelector('.watch');
    if (!info) {
      card.classList.add('closed');
      txt.textContent = 'this table has closed';
      join.disabled = watch.disabled = true;
      return;
    }
    card.classList.remove('closed');
    const state = info.open ? 'come in, the film is on' : info.phase === 'playing' ? `round ${info.round} in progress` : info.round ? `between rounds · ${info.round} played` : 'waiting for players';
    txt.textContent = info.open ? `${info.players + (info.spectators || 0)} watching · ${state}` : `${info.players}/${info.max} playing${info.spectators ? ` · ${info.spectators} watching` : ''} · ${state}`;
    const full = info.players >= info.max;
    join.textContent = mine ? 'Open' : 'Join';
    join.disabled = !mine && ((info.phase === 'playing' && !info.open) || full);
    join.title = join.disabled ? (info.phase === 'playing' ? 'a round is in progress: you can only watch until it ends' : 'the table is full') : '';
    watch.disabled = false;
    watch.hidden = mine;
  }
  function card(meta, from) {
    const c = el('div', 'gcard');
    c.dataset.id = meta.id;
    const head = el('div', 'gcard-head');
    head.append(icon(meta.type, 5));
    const t = el('div', 'gcard-t');
    t.append(el('b', '', meta.label.toUpperCase() + (meta.locked ? ' 🔒' : '')), el('span', 'gcard-title', `${meta.title} · by ${from}`), el('span', 'gcard-sub', ''));
    head.append(t);
    const bar = el('div', 'gcard-btns');
    const join = btn('Join', () => enter(meta, false), 'join');
    const watch = btn('Watch', () => enter(meta, true), 'watch');
    bar.append(join, watch);
    c.append(head, bar);
    if (!cards.has(meta.id)) cards.set(meta.id, new Set());
    cards.get(meta.id).add(c);
    paintCard(c);
    return c;
  }
  const paintCards = id => { for (const c of [...(cards.get(id) || [])]) c.isConnected ? paintCard(c) : cards.get(id).delete(c); };

  function enter(meta, spectate) {
    if (current?.id === meta.id) return openWin();
    opening = meta.id;
    if (!meta.locked) return socket.emit('game:join', { id: meta.id, spectate });
    askPassword(meta, pw => socket.emit('game:join', { id: meta.id, password: pw, spectate }));
  }
  function askPassword(meta, done) {
    const form = el('form', 'pw');
    const input = Object.assign(el('input'), { type: 'password', placeholder: 'password', maxLength: 32, autocomplete: 'off' });
    form.append(el('p', 'whisper', `“${meta.title}” is locked`), input);
    const go = w => { done(input.value); w.close(); };
    const w = WWin.open({ id: 'gamepw', title: 'password', body: form, width: 300, buttons: [{ label: 'Enter', primary: true, fn: go }, { label: 'Cancel', fn: x => { opening = null; x.close(); } }] });
    form.addEventListener('submit', e => { e.preventDefault(); go(w); });
    input.focus();
  }

  // ── making a table ──
  function create(type, title, password, opts) {
    opening = 'new';
    socket.emit('game:create', { type, title, password, opts });
  }

  // ── options: one small form for every game, built from the server's definitions ──
  function optsForm(type, values = {}, readonly = false) {
    const wrap = el('div', 'opts');
    const list = defs[type] || [];
    const cur = {};
    for (const d of list) {
      cur[d.key] = values[d.key] ?? d.def;
      const row = el('label', 'opt');
      row.append(el('span', 'opt-l', d.label));
      let input;
      if (d.type === 'bool') {
        input = Object.assign(el('input'), { type: 'checkbox', checked: !!cur[d.key] });
        input.addEventListener('change', () => { cur[d.key] = input.checked; });
      } else if (d.type === 'pick') {
        input = el('select');
        for (const [v, l] of d.choices) input.append(Object.assign(el('option', '', l), { value: v, selected: String(v) === String(cur[d.key]) }));
        input.addEventListener('change', () => { cur[d.key] = input.value; });
      } else {
        input = Object.assign(el('input'), { type: 'number', min: d.min, max: d.max, step: d.step || 1, value: cur[d.key] });
        input.addEventListener('input', () => { if (input.value !== '') cur[d.key] = +input.value; });
      }
      input.disabled = readonly;
      row.append(input);
      if (d.unit && d.type === 'num') row.append(el('span', 'opt-u', d.unit));
      if (d.hint) row.title = d.hint;
      wrap.append(row);
    }
    return { el: wrap, get: () => ({ ...cur }), empty: !list.length };
  }

  // countdowns: elements carry their end time (server clock); one ticker repaints them all
  const mmss = ms => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  function timer(endsAt, cls = '') {
    const t = el('span', `mg-timer ${cls}`);
    t.dataset.end = endsAt;
    t.textContent = mmss(endsAt - (Date.now() + skew));
    return t;
  }
  setInterval(() => {
    for (const t of document.querySelectorAll('.mg-timer[data-end]')) {
      const left = +t.dataset.end - (Date.now() + skew);
      t.textContent = mmss(left);
      t.classList.toggle('low', left < 10_000);
    }
  }, 250);
  function openCreate(pre) {
    let type = pre || 'chess';
    const body = el('div', 'newgame');
    const grid = el('div', 'ng-grid');
    const optBox = Object.assign(el('details', 'ng-opts'), { open: true });
    let dlg = null;
    // the window grows when the options change: keep it on screen
    const fit = () => requestAnimationFrame(() => {
      if (!dlg) return;
      const r = dlg.el.getBoundingClientRect();
      if (r.bottom > innerHeight - 8) { dlg.el.style.top = `${Math.max(8, innerHeight - r.height - 8)}px`; }
    });
    optBox.addEventListener('toggle', fit);
    let form = null;
    const paintOpts = () => {
      form = optsForm(type);
      optBox.replaceChildren(el('summary', '', 'Options'), form.el);
      optBox.hidden = form.empty;
      fit();
    };
    const paint = () => { grid.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.t === type))); paintOpts(); };
    for (const [t, name, blurb] of GAMES) {
      const b = Object.assign(el('button', 'ng-game'), { type: 'button' });
      b.dataset.t = t;
      b.append(icon(t, 3), el('b', '', name), el('small', '', blurb));
      b.addEventListener('click', () => { type = t; paint(); });
      grid.append(b);
    }
    const title = Object.assign(el('input'), { placeholder: `${me.username}'s table`, maxLength: 30 });
    const pw = Object.assign(el('input'), { type: 'password', placeholder: 'password (optional)', maxLength: 32, autocomplete: 'off' });
    const row = el('div', 'ng-fields');
    row.append(title, pw);
    body.append(grid, row, optBox, el('p', 'whisper', 'the table stays open until you close it. a round cannot be joined once it has started — people can watch.'));
    paint();
    const go = w => { create(type, title.value, pw.value, form.get()); w.close(); };
    dlg = WWin.open({ id: 'newgame', title: 'new minigame', body, width: 480, buttons: [{ label: 'Open the table', primary: true, fn: go }, { label: 'Cancel', fn: w => w.close() }] });
  }
  // /minigame [game] [password]
  function command(arg) {
    const [first, ...rest] = arg.trim().split(/\s+/);
    const g = GAMES.find(x => x[0] === (first || '').toLowerCase());
    if (!arg && current) return openWin();
    if (g) return create(g[0], '', rest.join(' '));
    openCreate();
  }

  // ── the table window ──
  const fmt = n => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  function openWin() {
    if (win || !current) return;
    box = el('div', 'mg');
    const r = renderers[current.type];
    win = WWin.open({ id: 'minigame', title: `${current.label.toLowerCase()} — ${current.title}`, body: box, width: r?.width || 640, onClose: () => { renderers[current?.type]?.unmount?.(box); win = null; box = null; } });
    win.el.classList.add('mgwin');
    if (r?.bare) win.el.classList.add('bare');
    draw(current);
  }
  const closeWin = () => { win?.close(); win = null; box = null; };

  function draw(v) {
    if (!box) return;
    const r = renderers[v.type];
    // what had the keyboard (a text box in the middle of a sentence) keeps it through the redraw
    const a = document.activeElement;
    const keep = a && box.contains(a) && a.dataset.keep ? { id: a.dataset.keep, s: a.selectionStart, e: a.selectionEnd } : null;

    const head = el('div', 'mg-head');
    head.append(icon(v.type, 3), el('b', '', `${v.label.toUpperCase()}${v.locked ? ' 🔒' : ''}`), el('span', 'mg-round', v.round ? `round ${v.round}${v.phase === 'playing' ? ' · playing' : ''}` : 'lobby'));
    const stage = el('div', 'mg-stage');
    const state = (ui[v.id] ||= {});
    const ctx = {
      me: me.username, full: v, state,
      send: act => socket.emit('game:action', { id: v.id, a: act }),
      timer, skew: () => skew, leave: () => socket.emit('game:leave', v.id),
      end: () => { if (confirm('close this table for everyone? the film is deleted from the server.')) socket.emit('game:end', v.id); },
      redraw: () => draw(current), avatar: n => WAvatar.el(n, 'sm'), el, btn, sprite, flash: host.flash, sfx: n => WGameSfx.play(n),
    };
    const showOpts = state.showOpts && v.phase !== 'playing' && v.isHost;
    // a persistent game (the cinema) keeps its DOM between updates: mounted once, then only update()d
    if (r?.persistent) {
      if (box.dataset.live !== v.id) {
        box.replaceChildren();
        box.dataset.live = v.id;
        const st = el('div', 'mg-stage bare');
        box.append(st);
        r.mount(st, ctx);
      }
      if (v.g) r.update(box.firstChild, v.g, ctx);
      return;
    }
    if (v.g && r && !showOpts) r.render(stage, v.g, ctx);
    else stage.append(lobby(v, r));

    const side = el('aside', 'mg-side');
    const turnName = v.g && r?.turnOf ? r.turnOf(v.g) : null;
    const list = el('div', 'mg-players');
    list.append(el('p', 'mg-h', 'players'));
    for (const p of v.players) {
      const row = el('div', 'mg-p' + (p.gone ? ' gone' : '') + (!p.online ? ' off' : '') + (p.name === me.username ? ' me' : '') + (p.name === turnName ? ' turn' : ''));
      row.append(el('span', 'mg-turn', p.name === turnName ? '▶' : ''), WAvatar.el(p.name, 'sm'), el('span', 'mg-pn', (p.name === v.host ? '♛ ' : '') + p.name), el('span', 'mg-ps', `${fmt(p.score)}${p.unit ? '' : ' pt'}`));
      if (p.unit) row.title = `${p.score} ${p.unit}`;
      if (v.isHost && p.name !== me.username) {
        const k = Object.assign(el('button', 'mg-kick', '×'), { type: 'button', title: `remove ${p.name} from the table` });
        k.addEventListener('click', () => socket.emit('game:kick', { id: v.id, who: p.name }));
        row.append(k);
      }
      list.append(row);
    }
    side.append(list);
    if (v.spectatorList.length) side.append(el('p', 'mg-watch', `watching: ${v.spectatorList.join(', ')}`));
    if (r?.side && v.g) r.side(side, v.g, ctx);

    const foot = el('div', 'mg-foot');
    const msg = el('span', 'mg-msg', v.g?.result?.text || (v.phase === 'playing' ? '' : v.round ? 'round over' : ''));
    foot.append(msg);
    const acts = el('span', 'mg-acts');
    if (v.isHost && v.phase !== 'playing') {
      const s = btn(v.round ? 'Next round' : 'Start', () => { state.showOpts = false; socket.emit('game:start', v.id); }, 'go');
      s.disabled = !v.canStart;
      s.title = v.canStart ? '' : `needs at least ${v.min} player${v.min > 1 ? 's' : ''}`;
      acts.append(s);
      if (v.g && v.optDefs?.length) acts.append(btn(showOpts ? 'Back to table' : 'Options', () => { state.showOpts = !state.showOpts; draw(current); }));
    }
    if (v.role === 'spectator' && v.phase !== 'playing' && v.players.filter(p => !p.gone).length < v.max) acts.append(btn('Take a seat', () => socket.emit('game:join', { id: v.id, spectate: false })));
    acts.append(btn('Leave', () => { socket.emit('game:leave', v.id); }));
    if (v.isHost) acts.append(btn('End table', () => { if (confirm('close this table for everyone?')) socket.emit('game:end', v.id); }, 'bad'));
    foot.append(acts);

    const main = el('div', 'mg-main');
    main.append(stage, side);
    box.replaceChildren(head, main, foot);
    if (keep) {
      const t = box.querySelector(`[data-keep="${keep.id}"]`);
      if (t) { t.focus(); try { t.setSelectionRange(keep.s, keep.e); } catch {} }
    }
  }
  function lobby(v, r) {
    const d = el('div', 'mg-lobby');
    d.append(icon(v.type, 8), el('h3', '', v.label), el('p', '', GAMES.find(g => g[0] === v.type)?.[2] || ''));
    const n = v.players.filter(p => !p.gone).length;
    d.append(el('p', 'mg-wait', n < v.min ? `waiting for players (${n}/${v.min} needed)…` : v.isHost ? 'ready — press Start.' : `waiting for ${v.host} to start…`));
    if (r?.rules) d.append(el('p', 'whisper', r.rules));
    if (v.optDefs?.length) {
      const f = optsForm(v.type, v.opts, !v.isHost);
      const box = el('div', 'mg-opts');
      box.append(el('p', 'mg-h', v.isHost ? 'table options' : 'table options (the host sets them)'), f.el);
      if (v.isHost) {
        const row = el('div', 'mg-optbtns');
        row.append(btn('Save options', () => socket.emit('game:config', { id: v.id, opts: f.get() })));
        if (v.type === 'poker') row.append(btn('Save & reset chips', () => socket.emit('game:config', { id: v.id, opts: f.get(), reset: true })));
        box.append(row);
      }
      d.append(box);
    }
    return d;
  }

  // ── what arrives from the server ──
  function onView(v) {
    if (v.now) skew = v.now - Date.now();
    const prev = current?.id === v.id ? current : null;
    current = v;
    infos.set(v.id, { id: v.id, open: v.open, phase: v.phase, round: v.round, players: v.players.filter(p => !p.gone).length, max: v.max, spectators: v.spectatorList.length });
    paintCards(v.id);
    if (!win && (opening === v.id || opening === 'new' || restore)) { opening = null; restore = false; openWin(); }
    else if (win) {
      win.el.querySelector('.w95-title span').textContent = `${v.label.toLowerCase()} — ${v.title}`;
      draw(v);
    }
    // sounds: a new round, whatever the referee says just happened, and my turn coming round
    const r = renderers[v.type];
    if (prev && v.round !== prev.round) WGameSfx.play('start');
    else if (prev?.g && v.g && v.g.seq !== prev.g.seq) WGameSfx.play(r?.sound?.(v.g, v, me.username) || v.g.event);
    const was = prev?.g && r?.myTurn?.(prev.g, prev, me.username), now = v.g && v.phase === 'playing' && r?.myTurn?.(v.g, v, me.username);
    if (now && !was) {
      WGameSfx.play('turn');
      if (!win) host.flash?.(`your turn: ${v.label.toLowerCase()} — ${v.title}`);
    }
  }

  function init(sock, meObj, helpers = {}) {
    socket = sock; me = meObj; host = helpers; window.__meName = meObj.username;
    socket.on('connect', () => { restore = true; setTimeout(() => (restore = false), 3000); });
    socket.on('game:list', l => {
      infos.clear();
      for (const i of l) infos.set(i.id, i);
      for (const id of cards.keys()) paintCards(id);
    });
    socket.on('game:info', i => {
      if (i.closed) infos.delete(i.id); else infos.set(i.id, i);
      paintCards(i.id);
    });
    socket.on('game:defs', d => { defs = d; });
    socket.on('game:view', onView);
    const gone = id => { if (current?.id === id) { current = null; delete ui[id]; closeWin(); } paintCards(id); };
    socket.on('game:left', ({ id } = {}) => gone(id));
    socket.on('game:closed', ({ id, reason } = {}) => { host.flash?.(reason || 'the table was closed'); gone(id); });
    socket.on('game:error', m => { opening = null; host.flash?.(m); });
    socket.on('game:notice', m => host.flash?.(m));
  }
  window.__mgCurrent = () => current;
  const act = a => current && socket.emit('game:action', { id: current.id, a });
  return { init, register, act, card, command, openCreate, sprite, icon, el, btn };
})();
