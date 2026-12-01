// minigame tables: lobby, seats, spectators, passwords, rounds, and the host who decides when it ends.
// A table lives until its host closes it (or, if the host is gone for good, a handover — see tick()).
// initGames({ io, push, users, isBanned, clean, online }) → { onConnection(socket) }
const crypto = require('crypto');
const { sanitize, defaults } = require('./options');

const ENGINES = Object.fromEntries(['chess', 'hangman', 'impostor', 'poker', 'cinema'].map(t => [t, require(`./${t}`)]));
const MAX_SPECTATORS = 30;
const AWAY_PLAYING_MS = 45_000;   // a seated player gone this long in the middle of a round is out of it
const AWAY_MS = 150_000;          // gone this long between rounds: their seat is freed
const EMPTY_MS = 3_600_000;       // an empty table is cleared away after this
const HOST_AWAY_MS = 300_000;     // a host gone this long hands the table over (or closes an empty one)

module.exports = function initGames({ io, push, users, isBanned, clean, online }) {
  const games = new Map();   // id → table
  const gameOf = new Map();  // name → id (one table at a time)
  const lastCreate = new Map();
  const tries = new Map();   // `${name}:${id}` → [times of wrong passwords]

  const engine = g => ENGINES[g.type];
  const here = name => (online.get(name) || 0) > 0;
  const seated = g => g.players.filter(p => !g.gone.has(p));
  const members = g => [...seated(g), ...g.spectators];

  const info = g => ({
    id: g.id, type: g.type, label: engine(g).label, title: g.title, host: g.host, locked: !!g.pw,
    players: seated(g).length, max: engine(g).max, spectators: g.spectators.size, phase: g.phase, round: g.round, open: !!engine(g).openJoin,
  });
  const emitInfo = g => io.emit('game:info', info(g));

  function viewFor(g, name) {
    const eng = engine(g);
    const standings = eng.standings ? eng.standings(g) : g.players.map(p => ({ name: p, score: g.scores[p] || 0 }));
    return {
      ...info(g), min: eng.min, role: seated(g).includes(name) ? 'player' : 'spectator', isHost: name === g.host,
      players: standings.map(s => ({ ...s, online: here(s.name), gone: g.gone.has(s.name) })),
      spectatorList: [...g.spectators],
      opts: g.opts, optDefs: eng.options || [], now: Date.now(),
      canStart: g.phase !== 'playing' && seated(g).length >= eng.min,
      g: g.g ? eng.view(g, name) : null,
    };
  }
  function emitAll(g) {
    for (const name of members(g)) io.to(`user:${name}`).emit('game:view', viewFor(g, name));
    emitInfo(g);
  }
  for (const e of Object.values(ENGINES)) e.init?.({ emit: g => emitAll(g) }); // engines with a life of their own (the cinema)
  const tell = (name, event, data) => io.to(`user:${name}`).emit(event, data);

  // ── passwords: salted scrypt, kept in memory only (a table does not outlive a restart) ──
  const lock = pw => { const salt = crypto.randomBytes(8); return { salt, hash: crypto.scryptSync(pw, salt, 32) }; };
  const unlocks = (g, pw) => {
    const h = crypto.scryptSync(String(pw ?? ''), g.pw.salt, 32);
    return crypto.timingSafeEqual(h, g.pw.hash);
  };

  // ── membership ──
  function purge(g) { // players who left in the middle of a round leave the list once it is over
    for (const p of g.gone) { g.players = g.players.filter(x => x !== p); delete g.scores[p]; if (g.chips) delete g.chips[p]; }
    g.gone.clear();
  }
  function removeMember(g, name, reason) {
    if (gameOf.get(name) === g.id) gameOf.delete(name);
    g.spectators.delete(name);
    g.away.delete(name);
    if (g.players.includes(name) && !g.gone.has(name)) {
      if (g.phase === 'playing' && !engine(g).openJoin) {
        g.gone.add(name);
        engine(g).leave(g, name);
        if (g.phase !== 'playing') purge(g);
      } else {
        g.players = g.players.filter(p => p !== name);
        delete g.scores[name];
        if (g.chips) delete g.chips[name];
      }
    }
    tell(name, 'game:left', { id: g.id, reason });
    emitAll(g);
  }
  function leaveCurrent(name) {
    const old = games.get(gameOf.get(name));
    if (old) removeMember(old, name);
  }
  function close(g, reason) {
    engine(g).destroy?.(g);
    for (const name of members(g)) { gameOf.delete(name); tell(name, 'game:closed', { id: g.id, reason }); }
    games.delete(g.id);
    io.emit('game:info', { id: g.id, closed: true });
  }

  function seatOrWatch(g, name, wantSeat) {
    if (gameOf.get(name) !== g.id) leaveCurrent(name);
    gameOf.set(name, g.id);
    g.away.delete(name);
    const eng = engine(g);
    const open = (g.phase !== 'playing' || eng.openJoin) && seated(g).length < eng.max;
    if (g.players.includes(name) && !g.gone.has(name)) return; // already seated
    if (wantSeat && open) {
      g.spectators.delete(name);
      g.players.push(name);
      g.scores[name] ||= 0;
      return 'player';
    }
    g.spectators.add(name);
    return wantSeat ? (g.phase === 'playing' ? 'a round is in progress: you are watching — take a seat between rounds' : 'the table is full: you are watching') : 'watching';
  }

  // a table's host re-checks, every few seconds, who is still really there
  function tick() {
    const now = Date.now();
    for (const g of [...games.values()]) {
      for (const name of members(g)) {
        if (here(name)) { g.away.delete(name); continue; }
        const since = g.away.get(name) ?? (g.away.set(name, now), now);
        const isSeat = g.players.includes(name);
        if (now - since > (isSeat && g.phase === 'playing' ? AWAY_PLAYING_MS : AWAY_MS)) removeMember(g, name, 'away');
      }
      if (!games.has(g.id)) continue;
      // a table nobody is sitting at for an hour is cleared away, even with its host around
      if (members(g).length) g.emptySince = 0;
      else {
        g.emptySince ||= now;
        if (now - g.emptySince > EMPTY_MS) { close(g, 'nobody was at the table'); continue; }
      }
      if (here(g.host)) { g.hostAway = 0; continue; }
      g.hostAway ||= now;
      if (now - g.hostAway < HOST_AWAY_MS) continue;
      const next = seated(g).find(p => here(p)) || [...g.spectators].find(p => here(p));
      if (!next) { close(g, 'the host never came back'); continue; }
      g.host = next;
      g.hostAway = 0;
      emitAll(g);
    }
  }
  setInterval(tick, 10_000).unref();

  // timers inside a round (clue time, turn clocks…): engines that have a tick(game, now) get it every second
  setInterval(() => {
    const now = Date.now();
    for (const g of games.values()) {
      const eng = engine(g);
      if (g.phase !== 'playing' || !eng.tick) continue;
      const before = g.g.seq, phase = g.phase;
      const told = eng.tick(g, now);
      if (g.phase !== 'playing' && g.gone.size) purge(g);
      if (told === true || g.g.seq !== before || g.phase !== phase) emitAll(g);
    }
  }, 1000).unref();

  function onConnection(socket) {
    const name = socket.data.name;
    socket.emit('game:defs', Object.fromEntries(Object.entries(ENGINES).map(([t, e]) => [t, e.options || []])));
    socket.emit('game:list', [...games.values()].map(info));
    const mine = games.get(gameOf.get(name));
    if (mine) socket.emit('game:view', viewFor(mine, name)); // a refreshed page sits back down

    const mineNow = id => {
      const g = games.get(id);
      return g && gameOf.get(name) === g.id ? g : null;
    };

    socket.on('game:create', ({ type, title, password, opts } = {}) => {
      if (isBanned(name) || !ENGINES[type]) return;
      if (Date.now() - (lastCreate.get(name) || 0) < 5000) return socket.emit('game:error', 'slow down: one table every few seconds');
      lastCreate.set(name, Date.now());
      const pw = typeof password === 'string' ? password.slice(0, 32) : '';
      const eng = ENGINES[type];
      if (eng.single && [...games.values()].some(x => x.type === type)) return socket.emit('game:error', `a ${eng.label.toLowerCase()} table is already open: join it instead`);
      leaveCurrent(name);
      const g = {
        id: crypto.randomUUID(), type, title: clean(title, 30) || `${name}'s table`, host: name, pw: pw ? lock(pw) : null,
        players: [name], spectators: new Set(), gone: new Set(), scores: { [name]: 0 }, phase: 'lobby', round: 0, g: null,
        away: new Map(), hostAway: 0, created: Date.now(),
        opts: sanitize(ENGINES[type].options || [], opts),
      };
      games.set(g.id, g);
      gameOf.set(name, g.id);
      if (eng.autoStart) { g.round = 1; g.phase = 'playing'; eng.startRound(g); } // a table with no rounds (the cinema)
      // the invitation: a block in the public chat
      push({ id: crypto.randomUUID(), type: 'chat', from: name, role: users[name].role, me: true, at: Date.now(),
        text: `opens a ${engine(g).label} table`, game: { id: g.id, type, label: engine(g).label, title: g.title, locked: !!g.pw } });
      emitAll(g);
    });

    socket.on('game:join', ({ id, password, spectate } = {}) => {
      const g = games.get(id);
      if (!g || isBanned(name)) return socket.emit('game:error', 'that table is closed');
      const already = gameOf.get(name) === g.id;
      if (g.pw && name !== g.host && !already) {
        const key = `${name}:${g.id}`;
        const recent = (tries.get(key) || []).filter(t => Date.now() - t < 60_000);
        if (recent.length >= 5) return socket.emit('game:error', 'too many wrong passwords: wait a minute');
        if (!unlocks(g, password)) {
          tries.set(key, [...recent, Date.now()]);
          return socket.emit('game:error', 'wrong password');
        }
      }
      if (!already && g.spectators.size >= MAX_SPECTATORS && spectate) return socket.emit('game:error', 'too many spectators');
      const note = seatOrWatch(g, name, !spectate);
      if (note && note !== 'player' && note !== 'watching') socket.emit('game:notice', note);
      emitAll(g);
    });

    // the host changes the table's options between rounds (a round in progress keeps the rules it started with)
    socket.on('game:config', ({ id, opts, reset } = {}) => {
      const g = mineNow(id);
      if (!g || g.host !== name) return;
      if (g.phase === 'playing' && !engine(g).openJoin) return socket.emit('game:error', 'options can be changed between rounds');
      g.opts = sanitize(engine(g).options || [], opts, g.opts);
      if (reset) engine(g).reset?.(g);
      emitAll(g);
    });

    socket.on('game:leave', id => { const g = mineNow(id); if (g) removeMember(g, name); });

    socket.on('game:start', id => {
      const g = mineNow(id);
      if (!g || g.host !== name) return;
      if (g.phase === 'playing') return socket.emit('game:error', 'a round is already playing');
      const eng = engine(g);
      if (seated(g).length < eng.min) return socket.emit('game:error', `${eng.label} needs at least ${eng.min} player${eng.min > 1 ? 's' : ''}`);
      purge(g);
      g.round++;
      g.phase = 'playing';
      try { const err = eng.startRound(g); if (err) throw new Error(err); }
      catch (e) { g.round--; g.phase = g.round ? 'over' : 'lobby'; return socket.emit('game:error', e.message); }
      emitAll(g);
    });

    socket.on('game:action', ({ id, a } = {}) => {
      const g = mineNow(id);
      if (!g || isBanned(name) || g.phase !== 'playing' || typeof a !== 'object' || !a) return;
      const err = engine(g).action(g, name, a);
      if (err) return socket.emit('game:error', err);
      if (g.phase !== 'playing' && g.gone.size) purge(g);
      emitAll(g);
    });

    // the host may remove someone who is holding the game up
    socket.on('game:kick', ({ id, who } = {}) => {
      const g = mineNow(id);
      if (!g || g.host !== name || typeof who !== 'string' || who === name || !members(g).includes(who)) return;
      removeMember(g, who, 'kicked');
    });

    // only the host closes a table
    socket.on('game:end', id => {
      const g = mineNow(id) || games.get(id);
      if (!g || g.host !== name) return;
      close(g, `${name} closed the table`);
    });
  }

  return {
    onConnection,
    // for the cinema's http routes
    cinemaTable: () => [...games.values()].find(g => g.type === 'cinema') || null,
    isMember: (name, g) => !!g && gameOf.get(name) === g.id && members(g).includes(name),
  };
};
