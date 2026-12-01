// WIRED — cinema: a watch party. One film, streamed from the server while it downloads; play / pause / seek are shared by
// everyone at the table, subtitles can be added by anybody and are switched on per person. The server (games/cinema.js)
// holds the truth: { playing, pos, at } — this only follows it, and sends what you ask for.
// Unlike the other games this one is persistent: its <video> must survive the table's updates (one per second while the
// film downloads), so it is mounted once and update()d, never redrawn.
(() => {
  const G = WGames;
  const t2 = s => {
    if (!Number.isFinite(s)) return '--:--';
    s = Math.max(0, Math.floor(s));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(x).padStart(2, '0')}`;
  };
  const size = n => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
  const speed = n => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB/s` : `${Math.round(n / 1e3)} KB/s`);
  const eta = s => (!s ? '' : s > 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : s > 60 ? `${Math.round(s / 60)} min` : `${s} s`);
  const SEEK_BACK = 10, SEEK_FWD = 10;

  G.register('cinema', {
    width: 'min(1280px, 96vw, calc((100vh - 110px) * 16 / 9))',
    bare: true, persistent: true,
    rules: 'the host gives a torrent; the film plays for everyone at the same time.',
    sound: () => '',

    mount(stage, ctx) {
      const { el, btn } = ctx;
      const c = (stage.__cin = { g: null, ctx, S: { sub: null, delay: 0, vol: +(localStorage.getItem('wired.cin.vol') ?? 100), loaded: null, seq: -1, blocked: false, drag: false, subKey: '' }, timers: [] });
      const S = c.S;

      const root = c.root = el('div', 'cin');
      root.tabIndex = 0;
      const v = c.video = Object.assign(el('video', 'cin-video'), { playsInline: true, preload: 'auto' });
      v.disableRemotePlayback = true;

      // ── top: title, who is here, leave / end ──
      const top = el('div', 'cin-top');
      c.title = el('span', 'cin-title', '');
      c.viewers = el('span', 'cin-viewers');
      c.changeBtn = btn('Change film', () => { c.loadPanel.hidden = false; }, 'cin-b');
      c.ctlBtn = btn('', () => ctx.config({ control: c.g?.control === 'all' ? 'host' : 'all' }), 'cin-b');
      c.ctlBtn.title = 'who can pause and seek';
      const leave = btn('Leave', () => ctx.leave(), 'cin-b');
      c.endBtn = btn('End', () => ctx.end(), 'cin-b bad');
      top.append(c.title, c.viewers, c.ctlBtn, c.changeBtn, leave, c.endBtn);

      // ── centre: messages, the blocked-autoplay prompt, the loader for the host ──
      c.msg = el('div', 'cin-msg');
      c.join = btn('▶ Click to join the film', () => { S.blocked = false; c.join.hidden = true; play(); }, 'cin-join');
      c.join.hidden = true;
      c.loadPanel = buildLoader(c, ctx);

      // ── bottom: seek bar and controls ──
      const bottom = el('div', 'cin-bottom');
      c.seek = Object.assign(el('input', 'cin-seek'), { type: 'range', min: 0, max: 0, step: 0.1, value: 0 });
      c.seek.addEventListener('input', () => { S.drag = true; c.time.textContent = `${t2(+c.seek.value)} / ${t2(v.duration)}`; });
      c.seek.addEventListener('change', () => { S.drag = false; control({ seek: +c.seek.value }); });
      const row = el('div', 'cin-row');
      c.playBtn = btn('▶', () => control({ play: !c.g?.playing }), 'cin-b cin-play');
      const back = btn('« 10', () => control({ skip: -SEEK_BACK }), 'cin-b');
      const fwd = btn('10 »', () => control({ skip: SEEK_FWD }), 'cin-b');
      c.time = el('span', 'cin-time', '0:00 / --:--');
      c.vol = Object.assign(el('input', 'cin-vol'), { type: 'range', min: 0, max: 100, step: 1, value: S.vol });
      c.vol.title = 'film volume';
      c.vol.addEventListener('input', () => { S.vol = +c.vol.value; localStorage.setItem('wired.cin.vol', String(S.vol)); setVol(); });
      c.ccBtn = btn('CC', () => { c.menu.hidden = !c.menu.hidden; }, 'cin-b');
      c.ccBtn.title = 'subtitles';
      c.fsBtn = btn('⛶', () => (document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen?.()), 'cin-b');
      c.fsBtn.title = 'full screen';
      row.append(c.playBtn, back, fwd, c.time, el('span', 'cin-sp'), c.vol, c.ccBtn, c.fsBtn);
      bottom.append(c.seek, row);

      // ── subtitles menu ──
      c.menu = el('div', 'cin-menu');
      c.menu.hidden = true;

      // ── the download bar: always there while the film is still coming ──
      c.dl = el('div', 'cin-dl');
      c.dlFill = el('i', 'cin-dl-fill');
      c.dlText = el('span', 'cin-dl-text');
      c.dl.append(c.dlFill, c.dlText);

      root.append(v, top, c.msg, c.join, c.loadPanel, bottom, c.menu, c.dl);
      stage.append(root);

      // ── the film: what the player says ──
      v.addEventListener('loadedmetadata', () => { c.seek.max = Number.isFinite(v.duration) ? v.duration : 0; applyState(true); });
      v.addEventListener('durationchange', () => { c.seek.max = Number.isFinite(v.duration) ? v.duration : 0; });
      v.addEventListener('waiting', () => { c.buffering = true; paintMsg(); });
      v.addEventListener('playing', () => { c.buffering = false; paintMsg(); });
      v.addEventListener('canplay', () => { c.buffering = false; paintMsg(); });
      v.addEventListener('error', () => { c.vErr = v.error?.code === 4 ? 'this browser cannot play that format (or its sound / video codec)' : 'the film stopped loading'; paintMsg(); });
      v.addEventListener('click', () => control({ play: !c.g?.playing }));
      v.addEventListener('dblclick', () => c.fsBtn.click());
      setVol();

      // controls hide when the mouse is still
      let idle = 0;
      const wake = () => { root.classList.remove('idle'); clearTimeout(idle); idle = setTimeout(() => { if (c.g?.playing && c.menu.hidden && c.loadPanel.hidden) root.classList.add('idle'); }, 3000); };
      root.addEventListener('mousemove', wake);
      root.addEventListener('pointerdown', wake);
      c.timers.push(() => clearTimeout(idle));

      // keys: space, arrows, f, m, c
      root.addEventListener('keydown', e => {
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && e.target.type !== 'range') return;
        const k = e.key;
        if (k === ' ' || k === 'k') control({ play: !c.g?.playing });
        else if (k === 'ArrowLeft') control({ skip: -SEEK_BACK });
        else if (k === 'ArrowRight') control({ skip: SEEK_FWD });
        else if (k === 'f') c.fsBtn.click();
        else if (k === 'm') { c.vol.value = S.vol = S.vol ? 0 : 100; setVol(); }
        else if (k === 'c') { S.sub = S.sub ? null : c.g?.subs[0]?.id || null; applySubs(); paintMenu(); }
        else return;
        e.preventDefault();
      });
      root.focus();

      // the clock: time label, seek position, drift correction
      c.timers.push(clear(setInterval(() => tick(), 400)));
      c.timers.push(clear(setInterval(() => drift(), 1500)));
      c.timers.push(() => window.WAmbience?.duck(false));
      window.WAmbience?.duck(true); // the background music steps aside for the film

      // ── helpers closed over c ──
      function clear(id) { return () => clearInterval(id); }
      function setVol() { v.volume = Math.min(1, (S.vol / 100) * Math.max(0.05, WVol.get() * 1.4)); v.muted = S.vol === 0; }
      c.timers.push(WVol.on(setVol));
      function control(a) {
        const g = c.g;
        if (!g || g.film?.state !== 'downloading') return;
        if (!(g.control === 'all' || ctx.full.isHost)) return ctx.flash?.('only the host controls the film');
        ctx.send(a);
      }
      const expected = () => { const g = c.g; return g.playing ? g.pos + (Date.now() + ctx.skew() - g.at) / 1000 : g.pos; };
      function play() {
        const p = v.play();
        p?.catch(e => { if (e.name === 'NotAllowedError') { S.blocked = true; c.join.hidden = false; } });
      }
      // follow the server: a command (seq changed) re-aligns at once, the rest is gentle drift correction
      function applyState(force) {
        const g = c.g;
        if (!g?.film || g.film.state !== 'downloading') return;
        if (S.loaded !== g.film.id) { S.loaded = g.film.id; S.sub = null; v.src = `/cinema/stream?f=${g.film.id}`; v.load(); c.vErr = ''; }
        if (v.readyState < 1) return; // metadata first: applyState runs again when it arrives
        if (force || g.seq !== S.seq) {
          S.seq = g.seq;
          const exp = expected();
          if (!g.playing || Math.abs(v.currentTime - exp) > 0.7) { try { v.currentTime = exp; } catch {} }
          if (g.playing) { if (!S.blocked) play(); } else v.pause();
        }
      }
      c.applyState = applyState;
      function drift() {
        const g = c.g;
        if (!g?.film || g.film.state !== 'downloading' || v.readyState < 1 || S.blocked) return;
        if (g.playing) {
          if (v.paused && !v.ended) play();
          if (!v.seeking && Math.abs(v.currentTime - expected()) > 1.5) { try { v.currentTime = expected(); } catch {} }
        } else if (!v.paused) v.pause();
      }
      function tick() {
        const g = c.g;
        if (!g) return;
        if (!S.drag) { c.seek.value = v.currentTime || 0; c.time.textContent = `${t2(v.currentTime)} / ${t2(v.duration)}`; }
        c.playBtn.textContent = g.playing ? '❚❚' : '▶';
        const p = g.film?.progress ?? 0;
        c.seek.style.setProperty('--dl', `${Math.round(p * 100)}%`);
      }
      c.tick = tick;
      function paintMsg() {
        const g = c.g, f = g?.film;
        let m = '';
        if (!f) m = ctx.full.isHost ? '' : 'waiting for the host to choose a film…';
        else if (f.state === 'metadata') m = 'fetching the torrent…';
        else if (f.state === 'error') m = f.error;
        else if (c.vErr) m = c.vErr;
        else if (f.progress < 0.002 && !f.speed) m = 'starting the download… (a few peers are needed)';
        else if (c.buffering) m = 'buffering…';
        c.msg.textContent = m;
        c.msg.hidden = !m;
      }
      c.paintMsg = paintMsg;

      // ── subtitles: <track>s for the files the table has, one shown at a time (yours), with an offset ──
      function applySubs() {
        const tracks = [...v.querySelectorAll('track')];
        for (const t of tracks) {
          const on = t.dataset.id === S.sub;
          t.track.mode = on ? 'showing' : 'disabled';
          if (on) shift(t);
        }
        c.ccBtn.classList.toggle('on', !!S.sub);
      }
      function shift(t) {
        const cues = t.track.cues;
        if (!cues) return;
        const d = S.delay - (t.__d || 0);
        if (!d) return;
        for (const q of cues) { q.startTime += d; q.endTime += d; }
        t.__d = S.delay;
      }
      c.syncTracks = g => {
        const key = g.subs.map(s => s.id).join();
        if (key === S.subKey) return;
        S.subKey = key;
        v.querySelectorAll('track').forEach(t => t.remove());
        for (const s of g.subs) {
          const t = Object.assign(document.createElement('track'), { kind: 'subtitles', label: s.label, src: `/cinema/sub/${s.id}.vtt` });
          t.dataset.id = s.id;
          t.addEventListener('load', () => shift(t));
          v.append(t);
        }
        if (S.sub && !g.subs.some(s => s.id === S.sub)) S.sub = null;
        // the language you picked last time, if this film has it
        const last = localStorage.getItem('wired.cin.sublabel');
        if (!S.sub && last) S.sub = g.subs.find(s => s.label === last)?.id || null;
        applySubs();
        paintMenu();
      };
      function paintMenu() {
        const g = c.g;
        const items = [];
        const off = btn('Off', () => { S.sub = null; applySubs(); paintMenu(); }, 'cin-mi' + (S.sub ? '' : ' on'));
        items.push(off);
        for (const s of g.subs) {
          const row = el('div', 'cin-mrow');
          const b = btn(`${s.label}${s.by && s.by !== 'torrent' ? ` · ${s.by}` : ''}`, () => { S.sub = s.id; localStorage.setItem('wired.cin.sublabel', s.label); applySubs(); paintMenu(); }, 'cin-mi' + (S.sub === s.id ? ' on' : ''));
          row.append(b);
          if (s.by === ctx.me || ctx.full.isHost) row.append(btn('×', () => ctx.send({ removeSub: s.id }), 'cin-mx'));
          items.push(row);
        }
        const file = Object.assign(el('input'), { type: 'file', accept: '.srt,.vtt', hidden: true });
        file.addEventListener('change', async () => {
          const f = file.files[0];
          if (!f) return;
          const r = await fetch(`/api/cinema/sub?name=${encodeURIComponent(f.name)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: f });
          const j = await r.json().catch(() => ({}));
          if (!r.ok) ctx.flash?.(j.error || 'could not add that subtitle file');
          else if (j.id) { S.sub = j.id; setTimeout(() => { S.sub = j.id; applySubs(); paintMenu(); }, 400); }
          file.value = '';
        });
        const add = btn('+ add a subtitle file (.srt / .vtt)', () => file.click(), 'cin-mi add');
        const delay = el('div', 'cin-mdelay');
        delay.append(el('span', '', `sync ${S.delay > 0 ? '+' : ''}${S.delay.toFixed(1)} s`), btn('−', () => { S.delay = Math.round((S.delay - 0.5) * 10) / 10; reDelay(); }, 'cin-mx'), btn('+', () => { S.delay = Math.round((S.delay + 0.5) * 10) / 10; reDelay(); }, 'cin-mx'));
        c.menu.replaceChildren(el('p', 'cin-mh', 'subtitles (for you only)'), ...items, add, file, delay);
      }
      function reDelay() { v.querySelectorAll('track').forEach(shift); paintMenu(); }
      c.paintMenu = paintMenu;
    },

    update(stage, g, ctx) {
      const c = stage?.__cin;
      if (!c) return;
      c.g = g;
      c.ctx = ctx;
      const f = g.film;
      const host = ctx.full.isHost;
      c.title.textContent = f?.name ? f.name : 'cinema';
      c.changeBtn.hidden = !host || !f;
      c.ctlBtn.hidden = !host;
      c.ctlBtn.textContent = g.control === 'all' ? 'controls: everyone' : 'controls: host only';
      c.endBtn.hidden = !host;
      // who is here
      const names = ctx.full.players.filter(p => !p.gone).map(p => p.name).concat(ctx.full.spectatorList);
      c.viewers.textContent = `${names.length} watching`;
      c.viewers.title = names.join(', ');
      // the loader: for the host, whenever there is no film (or the last one failed)
      if (!f || f.state === 'error') c.loadPanel.hidden = !host;
      else if (f.state === 'downloading' || f.state === 'metadata') { if (c.lastFilm !== f.id) c.loadPanel.hidden = true; }
      c.lastFilm = f?.id;
      c.loadPanel.querySelector('.cin-warn').hidden = !f || f.state === 'error';
      // the download bar
      const showDl = f && f.state === 'downloading';
      c.dl.hidden = !showDl;
      if (showDl) {
        const pc = Math.round(f.progress * 1000) / 10;
        c.dlFill.style.width = `${f.progress * 100}%`;
        c.dl.classList.toggle('done', f.progress >= 1);
        c.dlText.textContent = f.progress >= 1 ? `downloaded · ${size(f.size)}` : `downloading ${pc}% of ${size(f.size)} · ${speed(f.speed)} · ${f.peers} peer${f.peers === 1 ? '' : 's'}${f.eta ? ` · ${eta(f.eta)} left` : ''}`;
      } else if (f?.state === 'metadata') { c.dl.hidden = false; c.dlFill.style.width = '4%'; c.dlText.textContent = 'fetching the torrent…'; }
      c.root.classList.toggle('nofilm', !showDl);
      if (f?.warn && !c.warned?.has(f.id)) { (c.warned ||= new Set()).add(f.id); ctx.flash?.(f.warn); }
      c.syncTracks(g);
      c.paintMenu();
      c.paintMsg();
      c.applyState(false);
      c.tick();
    },

    unmount(box) {
      const stage = box?.querySelector('.cin')?.parentElement;
      const c = stage?.__cin;
      if (!c) return;
      c.timers.forEach(fn => { try { fn(); } catch {} });
      c.video.pause();
      c.video.removeAttribute('src');
      c.video.load(); // stop pulling the stream
      if (document.fullscreenElement) document.exitFullscreen?.();
    },
  });

  // the host's film picker: a .torrent file or a magnet link
  function buildLoader(c, ctx) {
    const { el, btn } = ctx;
    const p = el('div', 'cin-load');
    p.hidden = true;
    const box = el('div', 'cin-loadbox');
    const file = Object.assign(el('input'), { type: 'file', accept: '.torrent,application/x-bittorrent' });
    const magnet = Object.assign(el('input'), { type: 'text', placeholder: 'or paste a magnet link', spellcheck: false, autocomplete: 'off' });
    const status = el('p', 'cin-ls', '');
    const warn = el('p', 'cin-warn', 'the film that is loaded now will be deleted from the server.');
    const send = async (url, init) => {
      status.textContent = 'sending…';
      try {
        const r = await fetch(url, init);
        const j = await r.json().catch(() => ({}));
        if (!r.ok) { status.textContent = j.error || 'refused'; return; }
        status.textContent = '';
        file.value = magnet.value = '';
        p.hidden = true;
      } catch { status.textContent = 'network error'; }
    };
    const go = btn('Load the film', () => {
      if (file.files[0]) send('/api/cinema/torrent', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file.files[0] });
      else if (magnet.value.trim()) send('/api/cinema/magnet', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ magnet: magnet.value.trim() }) });
      else status.textContent = 'choose a .torrent file or paste a magnet link';
    }, 'go');
    const cancel = btn('Cancel', () => { p.hidden = true; }, '');
    box.append(el('h3', '', 'choose the film'), el('p', 'whisper', 'a .torrent file (15 GB at most). it downloads on the server and plays for everyone while it comes.'), file, magnet, warn, status, el('div', 'cin-lb'));
    box.querySelector('.cin-lb').append(go, cancel);
    p.append(box);
    return p;
  }
})();
