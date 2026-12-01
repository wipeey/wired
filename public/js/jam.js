// WIRED — jams: listen together. Anyone opens a jam, others join; the host chooses who may change the music.
// Tracks come from youtube, soundcloud, spotify (official players, kept in sync) and bandcamp (its player can't be driven).
// initJam(socket, me, { onList }) → { list(), renderList(), open() }
window.initJam = function initJam(socket, me, { onList = () => {} } = {}) {
  let list = [];        // every open jam (for the "jams" tab)
  let st = null;        // the jam I'm in (full state from the server)
  let offset = 0;       // server clock − my clock
  let player = null;    // { uid, provider, api, playing }
  let winEl = null;
  let seeking = false;  // the position bar is being dragged
  const vol = () => Math.round((+(localStorage.getItem('wired.jamvol') ?? 80)) * WVol.get());

  const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls || '', textContent: text ?? '' });
  const pos = () => (!st?.current ? 0 : st.paused ? st.pausedAt : Math.max(0, (Date.now() + offset - st.startedAt) / 1000));
  const mine = () => st && (st.mode === 'all' || st.host === me.username);
  const label = t => (t ? (t.artist && !t.title.includes(' - ') ? `${t.artist} - ${t.title}` : t.title) : '');
  const mmss = s => (isFinite(s) && s >= 0 ? `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '--:--');

  // ── the jams tab ──────────────────────────────────────────────
  socket.on('jam:list', l => { list = l; onList(); });
  // someone opened a jam: a little notice, with a way straight in
  socket.on('jam:new', ({ id, name, host }) => {
    WSfx.play('received');
    WWin.toast({
      title: 'new jam',
      text: `♪ ${host} opened “${name}”`,
      actions: [{ label: 'Join', fn: () => socket.emit('jam:join', id) }],
    });
  });
  // someone invites me into their jam
  socket.on('jam:invited', ({ id, name, from } = {}) => {
    if (typeof id !== 'string' || st?.id === id) return;
    WSfx.play('received');
    WWin.toast({
      title: 'jam invitation',
      text: `♪ ${from} invites you to “${name}”`,
      actions: [{ label: 'Join', fn: () => join(id) }],
      timeout: 20000,
    });
  });
  function renderList() {
    const items = [];
    const add = el('li', 'jam-new');
    const b = el('button', '', 'new jam');
    b.addEventListener('click', createDialog);
    add.append(b);
    items.push(add);
    if (!list.length) items.push(el('li', 'jam-empty', 'no jam is playing. start one.'));
    for (const j of list) {
      const li = el('li', 'jam-item' + (st?.id === j.id ? ' here' : ''));
      const top = el('div', 'jam-top');
      top.append(el('span', 'jam-name', j.name), el('span', 'jam-n', `${j.members.length} ♪`));
      const np = el('div', 'jam-np', j.current ? `▶ ${label(j.current)}` : 'silence');
      const meta = el('div', 'jam-meta', `host ${j.host} · ${j.mode === 'all' ? 'everyone picks' : 'host picks'}`);
      const go = el('button', 'jam-go', st?.id === j.id ? 'open' : 'join');
      go.addEventListener('click', () => (st?.id === j.id ? showWin() : socket.emit('jam:join', j.id)));
      li.append(top, np, meta, go);
      items.push(li);
    }
    return items;
  }
  function createDialog() {
    const body = el('form', 'pw');
    const l1 = el('label', '', 'name');
    const name = Object.assign(el('input'), { maxLength: 32, placeholder: `${me.username}'s jam` });
    l1.append(name);
    const l2 = el('label', '', 'music');
    const mode = el('select');
    mode.append(Object.assign(el('option', '', 'only I choose'), { value: 'host' }), Object.assign(el('option', '', 'everyone chooses'), { value: 'all' }));
    l2.append(mode);
    body.append(l1, l2);
    const go = w => { socket.emit('jam:create', { name: name.value.trim(), mode: mode.value }); w.close(); };
    const w = WWin.open({ id: 'newjam', title: 'new jam', body, width: 320,
      buttons: [{ label: 'Open', fn: go, primary: true }, { label: 'Cancel', fn: w => w.close() }] });
    body.addEventListener('submit', e => { e.preventDefault(); go(w); });
  }

  // who is listening: a profile picture each, the nickname under it
  function paintWho() {
    if (!winEl || !st) return;
    const box = winEl.querySelector('.jam-people');
    box.replaceChildren(...st.members.map(n => {
      const p = el('div', 'jam-p' + (n === me.username ? ' me' : '') + (n === st.host ? ' host' : ''));
      p.title = n === st.host ? `${n} — host` : n;
      p.append(window.WAvatar ? WAvatar.el(n) : el('span', 'pfp pfp-none'), el('span', 'nm', n));
      return p;
    }));
    winEl.querySelector('.jam-count').textContent = `${st.members.length} listening`;
  }

  // ── the window ────────────────────────────────────────────────
  function buildWin() {
    winEl = el('div', 'w95 jamwin');
    winEl.setAttribute('role', 'dialog');
    winEl.innerHTML = `
      <div class="w95-title jam-bar"><span class="jam-title">jam</span><button class="w95-x" aria-label="leave the jam">×</button></div>
      <div class="jam-body">
        <canvas class="jam-np-led" width="380" height="40" aria-hidden="true"></canvas>
        <p class="jam-np-text sr"></p>
        <div class="jam-row">
          <canvas class="jam-meter" width="230" height="46" aria-hidden="true"></canvas>
          <div class="jam-time"><span class="jam-t">--:--</span><span class="jam-by whisper"></span></div>
        </div>
        <input class="jam-seek" type="range" min="0" max="0" step="1" value="0" aria-label="position in the track">
        <div class="jam-player"></div>
        <p class="jam-note whisper"></p>
        <div class="jam-ctl">
          <button class="w95btn jam-play" type="button">Pause</button>
          <button class="w95btn jam-skip" type="button">Skip</button>
          <span class="jam-vol"><span class="whisper">vol</span><input type="range" min="0" max="100" step="1" aria-label="jam volume"></span>
        </div>
        <form class="jam-add" autocomplete="off">
          <input class="jam-url" placeholder="youtube / soundcloud / bandcamp / spotify link" spellcheck="false">
          <button class="w95btn jam-now" type="button" title="play it right away">Play</button>
          <button class="w95btn" type="submit" title="add it to the queue">Add</button>
        </form>
        <p class="jam-err" role="status"></p>
        <ol class="jam-queue"></ol>
        <div class="jam-people" aria-label="listening"></div>
        <div class="jam-foot whisper"><span class="jam-count"></span><span class="jam-mode"></span></div>
      </div>`;
    document.body.append(winEl);
    const q = s => winEl.querySelector(s);
    q('.w95-x').addEventListener('click', () => socket.emit('jam:leave'));
    q('.jam-play').addEventListener('click', () => socket.emit('jam:pause'));
    q('.jam-skip').addEventListener('click', () => socket.emit('jam:skip'));
    // moving through the track: the bar follows the music, except while you hold it; letting go moves everyone
    const seek = q('.jam-seek');
    seek.addEventListener('input', () => { seeking = true; winEl.querySelector('.jam-t').textContent = `${mmss(+seek.value)} / ${mmss(+seek.max)}`; });
    seek.addEventListener('change', () => { seeking = false; socket.emit('jam:seek', +seek.value); });
    const range = q('.jam-vol input');
    range.value = localStorage.getItem('wired.jamvol') ?? 80;
    range.addEventListener('input', () => { localStorage.setItem('wired.jamvol', range.value); player?.api?.volume?.(vol()); });
    const send = now => {
      const url = q('.jam-url').value.trim();
      if (!url) return;
      socket.emit('jam:add', { url, now });
      q('.jam-url').value = '';
      q('.jam-err').textContent = 'reading the link…';
    };
    q('.jam-add').addEventListener('submit', e => { e.preventDefault(); send(false); });
    q('.jam-now').addEventListener('click', () => send(true));
    // drag by the title bar
    q('.jam-bar').addEventListener('pointerdown', e => {
      if (e.target.closest('button')) return;
      const r = winEl.getBoundingClientRect();
      const dx = e.clientX - r.left, dy = e.clientY - r.top;
      const move = ev => {
        winEl.style.left = `${Math.max(0, Math.min(innerWidth - r.width, ev.clientX - dx))}px`;
        winEl.style.top = `${Math.max(0, Math.min(innerHeight - r.height, ev.clientY - dy))}px`;
        winEl.style.transform = 'none';
      };
      const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
      addEventListener('pointermove', move);
      addEventListener('pointerup', up);
    });
  }
  function showWin() { if (!winEl) buildWin(); winEl.hidden = false; }

  function paint() {
    if (!st) return;
    showWin();
    const q = s => winEl.querySelector(s);
    q('.jam-title').textContent = `jam — ${st.name}`;
    q('.jam-np-text').textContent = st.current ? `now playing: ${label(st.current)}` : 'nothing playing';
    const by = q('.jam-by');
    by.replaceChildren();
    if (st.current) {
      by.append(`${st.current.provider} · added by ${st.current.by}`);
      // a way back to the source (and to support the artist)
      if (st.current.url) by.append(' · ', Object.assign(el('a', 'jam-src', 'source ↗'), { href: st.current.page || st.current.url, target: '_blank', rel: 'noopener' }));
    }
    const can = mine();
    q('.jam-play').textContent = st.paused ? 'Play' : 'Pause';
    q('.jam-play').disabled = !can || !st.current;
    q('.jam-skip').disabled = !can || !st.current;
    q('.jam-seek').disabled = !can || !st.current || (st.current.provider === 'bandcamp' && !st.current.stream);
    q('.jam-url').disabled = !can;
    q('.jam-add').querySelectorAll('button').forEach(b => (b.disabled = !can));
    q('.jam-url').placeholder = can ? 'youtube / soundcloud / bandcamp / spotify link' : `only ${st.host} picks the music`;
    q('.jam-note').textContent = !st.current ? ''
      : st.current.provider === 'bandcamp' && !st.current.stream ? 'this bandcamp page has no stream: press ▶ on its player yourself.'
      : st.current.provider === 'spotify' ? 'spotify plays whole tracks only if you are logged into spotify in this browser (30 s otherwise).'
      : '';
    paintWho();
    // the host decides who picks; others just see it
    const mode = q('.jam-mode');
    mode.replaceChildren();
    if (st.host === me.username) {
      const b = el('button', 'jam-modebtn', st.mode === 'all' ? 'everyone picks' : 'only you pick');
      b.title = 'change who may choose the music';
      b.addEventListener('click', () => socket.emit('jam:mode', st.mode === 'all' ? 'host' : 'all'));
      mode.append(b);
    } else mode.textContent = st.mode === 'all' ? `everyone picks · host ${st.host}` : `${st.host} picks`;
    const ql = q('.jam-queue');
    ql.replaceChildren(...st.queue.slice(0, 6).map((t, i) => {
      const li = el('li');
      li.append(el('span', 'jam-qt', `${i + 1}. ${label(t)}`));
      li.title = `${label(t)} · ${t.provider} · added by ${t.by}`;
      if (can) {
        const x = el('button', 'jam-x', '×');
        x.title = 'remove from the queue';
        x.addEventListener('click', () => socket.emit('jam:unqueue', t.uid));
        li.append(x);
      }
      return li;
    }));
    if (st.queue.length > 6) ql.append(el('li', 'whisper', `… and ${st.queue.length - 6} more`));
    winEl.querySelector('.jam-qn')?.remove();
    if (st.queue.length) ql.before(el('p', 'jam-qn whisper', `up next · ${st.queue.length} track${st.queue.length > 1 ? 's' : ''}`));
    led.load(st.current ? `now playing: ${label(st.current)}` : 'nothing playing — paste a link below');
  }

  socket.on('jam:state', s => {
    const changedJam = st?.id !== s.id;
    st = s;
    offset = s.now - Date.now();
    // a fresh state answers "reading the link…" (errors arrive separately and stay)
    const err = winEl?.querySelector('.jam-err');
    if (err && (changedJam || err.textContent === 'reading the link…')) err.textContent = '';
    paint();
    ensurePlayer();
    window.WAmbience?.duck?.(!!(st.current && !st.paused));
    onList();
  });
  socket.on('jam:error', msg => winEl && (winEl.querySelector('.jam-err').textContent = msg));
  // a track that couldn't play was skipped: everyone in the jam gets told why
  socket.on('jam:notice', msg => {
    if (winEl) setTimeout(() => (winEl.querySelector('.jam-err').textContent = msg), 0);
  });
  // an album / playlist went in: say how much (the next state would wipe "reading the link…" anyway)
  socket.on('jam:added', ({ count, name, cut }) => {
    if (!winEl) return;
    setTimeout(() => {
      winEl.querySelector('.jam-err').textContent = `+ ${count} tracks from “${name}”${cut ? ' (the queue is full: the rest was left out)' : ''}`;
    }, 0);
  });
  // the server confirms a leave by not sending state anymore: our own leave ends it here
  socket.on('jam:list', l => {
    if (st && !l.some(j => j.id === st.id && j.members.includes(me.username))) closeJam();
  });
  function closeJam() {
    st = null;
    destroyPlayer();
    if (winEl) winEl.hidden = true;
    window.WAmbience?.duck?.(false);
    onList();
  }

  // ── players ───────────────────────────────────────────────────
  const scripts = {};
  const loadScript = src => (scripts[src] ||= new Promise((ok, ko) => {
    const s = Object.assign(document.createElement('script'), { src, async: true, onerror: ko });
    s.onload = ok;
    document.head.append(s);
  }));
  const ytReady = () => (window.YT?.Player ? Promise.resolve() : new Promise(ok => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { prev?.(); ok(); };
    loadScript('https://www.youtube.com/iframe_api');
  }));
  let spotifyApi = null;
  const spReady = () => (spotifyApi ? Promise.resolve(spotifyApi) : new Promise(ok => {
    window.onSpotifyIframeApiReady = api => { spotifyApi = api; ok(api); };
    loadScript('https://open.spotify.com/embed/iframe-api/v1');
  }));

  function destroyPlayer() {
    if (!player) return;
    try { player.api?.destroy?.(); } catch {}
    winEl?.querySelector('.jam-player')?.replaceChildren();
    winEl?.querySelector('.jam-player')?.classList.remove('show', 'show-yt', 'yt');
    player = null;
  }

  async function ensurePlayer() {
    const cur = st?.current;
    if (!cur) return destroyPlayer();
    if (player?.uid === cur.uid) return sync(true);
    destroyPlayer();
    const box = winEl.querySelector('.jam-player');
    const slot = el('div', 'jam-slot');
    box.append(slot);
    const me_ = player = { uid: cur.uid, provider: cur.provider, api: null, playing: false, t: 0, dur: NaN };
    const ended = () => socket.emit('jam:ended', cur.uid);

    if (cur.provider === 'youtube') {
      await ytReady();
      if (player !== me_) return;
      box.classList.add('yt'); // hidden, but at the 200×200 youtube needs to play at all
      const yt = new YT.Player(slot, {
        host: 'https://www.youtube-nocookie.com', // privacy-enhanced mode (fewer cookies; it doesn't remove ads)
        videoId: cur.id, width: '100%', height: '200',
        playerVars: { autoplay: 1, controls: 0, disablekb: 1, modestbranding: 1, playsinline: 1, rel: 0, start: Math.floor(pos()) },
        events: {
          onReady: e => { e.target.setVolume(vol()); sync(true); },
          onStateChange: e => {
            me_.playing = e.data === YT.PlayerState.PLAYING;
            if (me_.playing) needsYou(false); // it started: hide the player again
            if (e.data === YT.PlayerState.ENDED) ended();
          },
          // youtube refuses this one: say why and skip it, rather than sit in silence
          onError: e => {
            const why = { 2: 'is not a valid video', 5: 'can\'t play in this browser', 100: 'was removed or is private',
              101: 'can\'t be played outside youtube (its owner blocked it)', 150: 'can\'t be played outside youtube (its owner blocked it)' }[e.data]
              || `refused to play (youtube error ${e.data})`;
            socket.emit('jam:unplayable', { uid: cur.uid, why });
          },
        },
      });
      // a watchdog: if youtube hasn't started after 6 s (a pre-roll ad, an ad blocker, firefox's autoplay rules…),
      // show its player so you can press ▶ / skip the ad yourself
      setTimeout(() => { if (player === me_ && !me_.playing && st?.current?.uid === cur.uid && !st.paused) needsYou(true); }, 6000);
      me_.api = {
        time: () => yt.getCurrentTime?.() ?? 0, dur: () => yt.getDuration?.() ?? NaN,
        seek: s => yt.seekTo?.(s, true), play: () => yt.playVideo?.(), pause: () => yt.pauseVideo?.(),
        volume: v => yt.setVolume?.(v), destroy: () => yt.destroy(),
      };
    } else if (cur.provider === 'soundcloud') {
      const f = Object.assign(el('iframe'), { width: '100%', height: '96', allow: 'autoplay',
        src: `https://w.soundcloud.com/player/?url=${encodeURIComponent(cur.widgetUrl || cur.url)}&auto_play=false&visual=false&hide_related=true&show_comments=false&show_reposts=false&show_teaser=false&color=%2349d2ff` });
      slot.replaceWith(f);
      await loadScript('https://w.soundcloud.com/player/api.js');
      if (player !== me_) return;
      const w = SC.Widget(f);
      w.bind(SC.Widget.Events.READY, () => { w.setVolume(vol()); w.getDuration(d => (me_.dur = d / 1000)); sync(true); });
      w.bind(SC.Widget.Events.PLAY_PROGRESS, e => { me_.t = e.currentPosition / 1000; me_.playing = true; });
      w.bind(SC.Widget.Events.PAUSE, () => (me_.playing = false));
      w.bind(SC.Widget.Events.FINISH, ended);
      me_.api = {
        time: () => me_.t, dur: () => me_.dur, seek: s => w.seekTo(s * 1000), play: () => w.play(), pause: () => w.pause(),
        volume: v => w.setVolume(v), destroy: () => {},
      };
    } else if (cur.provider === 'spotify') {
      const api = await spReady();
      if (player !== me_) return;
      api.createController(slot, { uri: cur.uri, width: '100%', height: 80 }, c => {
        let done = false;
        c.addListener('ready', () => sync(true));
        c.addListener('playback_update', e => {
          me_.t = e.data.position / 1000;
          me_.dur = e.data.duration / 1000;
          me_.playing = !e.data.isPaused;
          if (!done && me_.dur > 1 && me_.t >= me_.dur - 0.8) { done = true; ended(); }
        });
        me_.api = { time: () => me_.t, dur: () => me_.dur, seek: s => c.seek(s), play: () => c.resume(), pause: () => c.pause(), destroy: () => c.destroy?.() };
      });
    } else if (cur.provider === 'bandcamp' && cur.stream) {
      // the stream bandcamp's own page plays, in our own player: kept in sync, volume and all
      const a = new Audio(cur.stream);
      a.preload = 'auto';
      a.volume = vol() / 100;
      a.addEventListener('playing', () => (me_.playing = true));
      a.addEventListener('pause', () => (me_.playing = false));
      a.addEventListener('ended', ended);
      a.addEventListener('loadedmetadata', () => sync(true), { once: true });
      slot.remove();
      me_.api = {
        time: () => a.currentTime, dur: () => a.duration, seek: s => { try { a.currentTime = s; } catch {} },
        play: () => a.play().catch(() => {}), pause: () => a.pause(),
        volume: v => (a.volume = Math.max(0, Math.min(1, v / 100))), destroy: () => { a.pause(); a.removeAttribute('src'); a.load(); },
      };
    } else if (cur.provider === 'bandcamp') {
      // a page without a stream (rare): only bandcamp's own player can play it
      const f = Object.assign(el('iframe'), { width: '100%', height: '42', src: cur.embed, allow: 'autoplay' });
      f.setAttribute('seamless', '');
      slot.replaceWith(f);
      box.classList.add('show');
      me_.api = null;
    }
  }

  // show (or hide again) the real youtube player, when it needs a click from you
  function needsYou(on) {
    winEl?.querySelector('.jam-player')?.classList.toggle('show-yt', !!on);
    const note = winEl?.querySelector('.jam-note');
    if (!note) return;
    if (on) note.textContent = 'youtube is waiting for you (an ad, or your browser blocked the autoplay): click the video below.';
    else if (note.textContent.startsWith('youtube is waiting')) note.textContent = '';
  }

  // keep every player on the jam's clock (and paused when the jam is)
  function sync(force) {
    const a = player?.api;
    if (!a || !st?.current) return;
    const want = pos();
    if (st.paused) { a.pause(); return; }
    if (want < 0.2 && !force) return;
    const drift = Math.abs((a.time() || 0) - want);
    if (force || drift > 2.5) a.seek(want);
    a.play();
  }
  setInterval(() => sync(false), 4000);
  WVol.on(() => player?.api?.volume?.(vol()));

  // ── the "now playing" sign, in the LED font, scrolling ──
  const led = (() => {
    let strip = null, x = 0, text = '';
    function load(t) {
      if (t === text) return;
      text = t;
      strip = LEDFONT.render(`${t}      `);
      x = 0;
    }
    function draw() {
      requestAnimationFrame(draw);
      if (!winEl || winEl.hidden || !strip) return;
      const cv = winEl.querySelector('.jam-np-led'), g = cv.getContext('2d');
      const S = 3, P = 4;
      g.fillStyle = '#050304';
      g.fillRect(0, 0, cv.width, cv.height);
      const cols = Math.floor(cv.width / P), y0 = Math.max(2, Math.floor((cv.height - strip.rows * P) / 2));
      x = (x + 0.5) % strip.cols;
      const off = Math.floor(x);
      for (let c = 0; c < cols; c++) {
        const sx = (c + off) % strip.cols;
        for (let r = 0; r < strip.rows; r++) {
          const on = strip.bitmap[r * strip.cols + sx];
          g.fillStyle = on ? '#7fe3ff' : '#0f1a22';
          g.fillRect(c * P, y0 + r * P, S, S);
        }
      }
    }
    requestAnimationFrame(draw);
    return { load };
  })();

  // ── the meter ──
  // The players live in other sites' frames, whose sound a page can't measure:
  // this meter follows the music's state (playing, paused, position) and draws a living level from it.
  (function meter() {
    const L = [0, 0], peaks = [0, 0], bands = new Array(16).fill(0);
    let seed = 1;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    function draw(t) {
      requestAnimationFrame(draw);
      if (!winEl || winEl.hidden) return;
      const playing = !!(st?.current && !st.paused && pos() > 0 && (player?.playing ?? true));
      const bpm = st?.current ? 84 + (st.current.uid.charCodeAt(0) % 7) * 9 : 120;
      const beat = Math.pow(Math.max(0, Math.sin((t / 1000) * Math.PI * (bpm / 60))), 6);
      for (let i = 0; i < 2; i++) {
        const target = playing ? 0.45 + beat * 0.45 + rnd() * 0.12 : 0;
        L[i] += (target - L[i]) * (target > L[i] ? 0.5 : 0.08);
        peaks[i] = Math.max(L[i], peaks[i] - 0.008);
      }
      for (let b = 0; b < bands.length; b++) {
        const shape = Math.exp(-((b - 3) ** 2) / 18) * 0.9 + 0.25;
        const target = playing ? Math.min(1, shape * (0.45 + beat * (b < 5 ? 0.7 : 0.25)) + rnd() * 0.25) : 0;
        bands[b] += (target - bands[b]) * 0.35;
      }
      const cv = winEl.querySelector('.jam-meter'), g = cv.getContext('2d');
      g.fillStyle = '#0a0607';
      g.fillRect(0, 0, cv.width, cv.height);
      // L / R ladders
      for (let i = 0; i < 2; i++) {
        const y = 4 + i * 9, n = Math.round(L[i] * 28), pk = Math.round(peaks[i] * 28);
        for (let k = 0; k < 28; k++) {
          g.fillStyle = k < n ? (k > 23 ? '#ff4d6d' : k > 18 ? '#efe6cf' : '#49d2ff') : '#151b24';
          if (k === pk - 1 && pk > n) g.fillStyle = '#efe6cf';
          g.fillRect(14 + k * 8, y, 6, 6);
        }
        g.fillStyle = '#6f6468';
        g.font = '8px monospace';
        g.fillText(i ? 'R' : 'L', 2, y + 6);
      }
      // small spectrum underneath
      for (let b = 0; b < bands.length; b++) {
        const h = Math.round(bands[b] * 5);
        for (let k = 0; k < 5; k++) {
          g.fillStyle = k < h ? '#d6708b' : '#151b24';
          g.fillRect(14 + b * 14, 42 - k * 4, 12, 3);
        }
      }
      // time, and the position bar (left alone while someone drags it)
      const seekEl = winEl.querySelector('.jam-seek');
      if (!seeking) {
        const now = player?.api ? (player.api.time?.() || pos()) : st?.current ? pos() : 0;
        const dur = player?.api?.dur?.();
        winEl.querySelector('.jam-t').textContent = player?.api ? `${mmss(now)} / ${mmss(dur)}` : st?.current ? mmss(now) : '--:--';
        seekEl.max = isFinite(dur) && dur > 0 ? Math.floor(dur) : 0;
        seekEl.value = Math.min(Math.floor(now), +seekEl.max);
      }
    }
    requestAnimationFrame(draw);
  })();

  addEventListener('beforeunload', () => st && socket.emit('jam:leave'));
  // who is in which jam: name → { id, name }
  const jamOfUser = who => {
    const j = list.find(x => x.members.includes(who));
    return j ? { id: j.id, name: j.name } : null;
  };
  const join = id => (st?.id === id ? showWin() : socket.emit('jam:join', id));
  // the jam I'm in, as the list shows it (name, members…), or null
  const current = () => (st ? list.find(j => j.id === st.id) || null : null);
  const invite = who => socket.emit('jam:invite', who);
  return { renderList, refreshWho: paintWho, count: () => list.length, open: showWin, jamOfUser, join, current, invite };
};
