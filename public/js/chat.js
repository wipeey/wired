// WIRED — chat client
(async () => {
  const BGS = { 1: '/media/chatbg.jpg', 2: '/media/chatbg2.png', 3: '/media/chatbg3.png', 0: '' };
  // where her face begins, as a fraction of the 1920×1080 image width,
  // and which side of it the panels live on
  const FACE = { 1: { x: 0.315, side: 'right' }, 2: { x: 0.752, side: 'left' }, 3: { x: 0.626, side: 'left' } };
  const IMG_W = 1920, IMG_H = 1080, EDGE = 20, GAP = 28;
  const $ = id => document.getElementById(id);
  const motd = initMotd();

  // where the message-of-the-day sign lives on each picture (fractions of the image), away from her
  const MOTD_ZONE = {
    1: { x0: 0.02, x1: 0.29, y: 0.30 }, // above her, on the left
    2: { x0: 0.765, x1: 0.985, y: 0.17 }, // above her head, on the right
    3: { x0: 0.645, x1: 0.985, y: 0.18 }, // above her head, on the right
  };
  const SIGN_H = 68, TOPBAR = 60;
  const VOID_PANELS = 0.64; // in the void, the panels keep the left ~2/3 and the machinery gets the rest

  // the empty parts of each picture, filled with machinery (fractions of the image)
  const DECOR = {
    1: [ // she sits low on the left: everything above her
      { kind: 'globe', x0: 0.02, x1: 0.115, y0: 0.07, y1: 0.245 },
      { kind: 'console', x0: 0.125, x1: 0.29, y0: 0.07, y1: 0.245 },
      { kind: 'marquee', x0: 0.02, x1: 0.29, y0: 0.365, y1: 0.405 },
      { kind: 'radar', x0: 0.02, x1: 0.1, y0: 0.42, y1: 0.56 },
      { kind: 'net', x0: 0.105, x1: 0.2, y0: 0.42, y1: 0.56 },
      { kind: 'hex', x0: 0.205, x1: 0.29, y0: 0.42, y1: 0.56 },
    ],
    2: [ // a strip above her head, on the right
      { kind: 'marquee', x0: 0.765, x1: 0.99, y0: 0.083, y1: 0.124 },
      { kind: 'console', x0: 0.765, x1: 0.99, y0: 0.228, y1: 0.372 }, // the whole strip, down to her hair
    ],
    3: [ // above her head, on the right
      { kind: 'marquee', x0: 0.645, x1: 0.99, y0: 0.083, y1: 0.124 },
      { kind: 'console', x0: 0.645, x1: 0.86, y0: 0.232, y1: 0.385 },
      { kind: 'globe', x0: 0.868, x1: 0.99, y0: 0.232, y1: 0.385 },
    ],
  };
  // the void: a column of machinery on the right, stacked under the sign
  function voidColumn(vw, vh) {
    const left = vw * VOID_PANELS + GAP, width = vw - EDGE - left;
    let y = (motdRect()?.bottom ?? topbarBottom() + 12) + 16;
    const zones = [];
    const add = (kind, h, l = left, w = width) => { if (y + h > vh - 16) return; zones.push({ kind, left: l, top: y, width: w, height: h }); };
    add('marquee', 34); y += 34 + 14;
    const half = (width - 12) / 2;
    add('globe', 150, left, half); add('radar', 150, left + half + 12, half); y += 150 + 14;
    add('console', 150); y += 150 + 14;
    add('net', 120, left, half); add('hex', 120, left + half + 12, half); y += 120 + 14;
    add('scope', 56); y += 56 + 14;
    return zones;
  }

  // the sign as it really is on screen (its height depends on the fonts: never assume it), or null when hidden
  function motdRect() {
    const sign = $('motd');
    if (sign.dataset.empty === 'true' || sign.dataset.place !== 'ok') return null;
    // position from what place() set (the sign may still be hidden by the boot sequence), height measured
    const left = parseFloat(sign.style.left), top = parseFloat(sign.style.top), width = parseFloat(sign.style.width);
    return { left, right: left + width, top, bottom: top + (sign.offsetHeight || SIGN_H) };
  }

  // machinery never sits under the sign: a zone it overlaps starts below it, or goes if too little is left
  function clearOfMotd(zones) {
    const m = motdRect();
    if (!m) return zones;
    return zones.flatMap(z => {
      const hits = z.left < m.right && z.left + z.width > m.left && z.top < m.bottom + 12 && z.top + z.height > m.top;
      if (!hits) return [z];
      const top = m.bottom + 12, height = z.top + z.height - top;
      return height >= 48 ? [{ ...z, top, height }] : [];
    });
  }

  // the real bottom of the top bar (it wraps onto two lines in a narrow window: never assume its height)
  const topbarBottom = () => document.querySelector('.topbar')?.getBoundingClientRect().bottom || TOPBAR;

  // keep a zone inside the visible window, below the top bar (and above the taskbar): the picture is scaled
  // to *cover* the window, so on a 16:10 or 4:3 screen its sides — and the zones near them — are cropped off.
  // A text strip slides down whole, anything else gets trimmed; a zone left too small goes.
  function inView(z, vw, vh, top0) {
    const bar = document.querySelector('.taskbar, #taskbar')?.getBoundingClientRect();
    const floor = (bar?.height ? bar.top : vh) - 8;
    let left = Math.max(z.left, 8), right = Math.min(z.left + z.width, vw - 8);
    let top = z.top, bottom = z.top + z.height;
    if (top < top0) { if (z.kind === 'marquee') bottom += top0 - top; top = top0; }
    bottom = Math.min(bottom, floor);
    const minH = z.kind === 'marquee' ? 20 : 40;
    if (right - left < 60 || bottom - top < minH) return null;
    return { ...z, left, top, width: right - left, height: bottom - top };
  }

  function placeMotd(scale, offX, offY) {
    if (innerWidth <= 760) return motd.place(null);
    const top0 = topbarBottom() + 12;
    const zone = MOTD_ZONE[document.body.dataset.bg];
    if (!zone) {
      // void: the sign heads the machinery column
      const left = innerWidth * VOID_PANELS + GAP;
      return motd.place({ left, top: top0, width: innerWidth - EDGE - left });
    }
    // its zone, cut to what the window shows of the picture
    const left = Math.max(EDGE, offX + zone.x0 * IMG_W * scale);
    const right = Math.min(innerWidth - EDGE, offX + zone.x1 * IMG_W * scale);
    const width = Math.min(560, right - left);
    if (width < 200) return motd.place(null); // too little room left: no sign rather than a squashed one
    const top = Math.max(top0, offY + zone.y * IMG_H * scale - SIGN_H / 2);
    motd.place({ left, top, width });
  }

  function placeDecor(scale, offX, offY) {
    const vw = innerWidth, vh = innerHeight;
    if (vw <= 760) return WDecor.layout([]);
    const spec = DECOR[document.body.dataset.bg];
    const top0 = topbarBottom() + 6;
    const zones = spec
      ? spec.map(z => ({ kind: z.kind,
          left: offX + z.x0 * IMG_W * scale, top: offY + z.y0 * IMG_H * scale,
          width: (z.x1 - z.x0) * IMG_W * scale, height: (z.y1 - z.y0) * IMG_H * scale }))
      : voidColumn(vw, vh);
    WDecor.layout(clearOfMotd(zones.map(z => inView(z, vw, vh, top0)).filter(Boolean)));
  }

  // stretch the panels up to her face, following the background's `cover` scaling
  function fitStage() {
    const face = FACE[document.body.dataset.bg];
    const stage = document.querySelector('.stage');
    const vw = window.innerWidth, vh = window.innerHeight;
    const scale = Math.max(vw / IMG_W, vh / IMG_H);
    const offX = (vw - IMG_W * scale) / 2, offY = (vh - IMG_H * scale) / 2;
    placeMotd(scale, offX, offY);
    clearTimeout(decorTimer);
    decorTimer = setTimeout(() => placeDecor(scale, offX, offY), 120);
    if (!face) {
      stage.style.setProperty('--pad-l', `${EDGE}px`);
      stage.style.setProperty('--pad-r', vw <= 760 ? `${EDGE}px` : `${Math.round(vw * (1 - VOID_PANELS))}px`);
      return;
    }
    const faceX = offX + face.x * IMG_W * scale;
    if (face.side === 'left') {
      stage.style.setProperty('--pad-l', `${EDGE}px`);
      stage.style.setProperty('--pad-r', `${Math.max(EDGE, vw - faceX + GAP)}px`);
    } else {
      stage.style.setProperty('--pad-l', `${Math.max(EDGE, faceX + GAP)}px`);
      stage.style.setProperty('--pad-r', `${EDGE}px`);
    }
  }
  let decorTimer = 0;
  window.addEventListener('resize', fitStage);

  // ── background picker (remembered per browser) ──
  const backdrop = $('backdrop');
  function setBg(n) {
    if (!(n in BGS)) n = '2';
    document.body.dataset.bg = n;
    fitStage();
    backdrop.style.backgroundImage = BGS[n] ? `url(${BGS[n]})` : 'none';
    document.querySelectorAll('.bgs button[data-bg]').forEach(b =>
      b.setAttribute('aria-pressed', String(b.dataset.bg === String(n))));
    localStorage.setItem('wired.bg', n);
  }
  document.querySelectorAll('.bgs button[data-bg]').forEach(b => b.addEventListener('click', () => setBg(b.dataset.bg)));
  setBg(localStorage.getItem('wired.bg') ?? '2');

  // ── who am i ──
  const res = await fetch('/api/me');
  if (!res.ok || !res.headers.get('content-type')?.includes('json')) return (location.href = '/login');
  const me = await res.json();

  $('me').textContent = me.username;
  if (me.role === 'admin') {
    $('me').classList.add('pink');
    $('adminLink').hidden = false;
    // the dashboard opens on top of the chat, in place: closing it brings the chat back exactly as it was
    let overlay = null;
    const closeAdmin = () => { overlay?.remove(); overlay = null; $('adminLink').classList.remove('on'); $('adminLink').textContent = 'admin'; };
    $('adminLink').addEventListener('click', e => {
      e.preventDefault();
      if (overlay) return closeAdmin();
      overlay = document.createElement('div');
      overlay.id = 'adminOverlay';
      overlay.style.top = `${document.querySelector('.topbar')?.offsetHeight || 0}px`;
      const frame = Object.assign(document.createElement('iframe'), { src: '/admin', title: 'administration' });
      overlay.append(frame);
      document.body.append(overlay);
      $('adminLink').classList.add('on');
      $('adminLink').textContent = 'chat'; // the way back, in the same place
    });
    addEventListener('message', e => { if (e.origin === location.origin && e.data === 'wired:close-admin') closeAdmin(); });
    addEventListener('keydown', e => { if (e.key === 'Escape' && overlay && !document.querySelector('.wwin')) closeAdmin(); });
  }

  // ── rendering ──
  const log = $('log');
  stickToBottom(log);

  // ── sticking to the bottom: at the bottom, a conversation stays there whatever grows after
  // (a smiley or a picture loading, a link card arriving, the "new" line, the reply bar shrinking the box);
  // scrolled up to reread, it's left alone until you come back down (or send something) ──
  function stickToBottom(ul) {
    ul.stuck = true;
    const follow = () => {
      if (!ul.stuck) return;
      ul.scrollTop = ul.scrollHeight;
      requestAnimationFrame(() => { if (ul.stuck) ul.scrollTop = ul.scrollHeight; }); // once the new line has its real height
    };
    // only someone well above the bottom (≈ 6 lines) is left alone to read
    ul.addEventListener('scroll', () => { ul.stuck = ul.scrollHeight - ul.scrollTop - ul.clientHeight < 150; }, { passive: true });
    ul.addEventListener('load', follow, true);                                    // images inside it, as they finish
    new MutationObserver(follow).observe(ul, { childList: true, subtree: true }); // lines, cards, reactions, markers
    new ResizeObserver(follow).observe(ul);                                       // the box itself changing size
  }
  const hhmmss = t => new Date(t).toTimeString().slice(0, 8);
  const span = (cls, text) => Object.assign(document.createElement('span'), { className: cls, textContent: text });

  // ── people: every account (roster) and who is here right now (online) ──
  let roster = [];
  let online = [];
  const findName = tok => roster.find(u => u.name.toLowerCase() === tok.toLowerCase())?.name;

  // profile pictures: a version number in the roster, the picture itself at /avatars/<name>
  const avatarOf = name => {
    const r = roster.find(u => u.name === name);
    return r?.av ? `/avatars/${encodeURIComponent(name)}?v=${r.av}` : null;
  };
  function avatarImg(name, cls) {
    const src = avatarOf(name);
    if (!src) return null;
    return Object.assign(new Image(), { className: cls, src, alt: '', decoding: 'async' });
  }

  // for the jam and call windows: a picture (or a little monitor where there is none) at its own size
  window.WAvatar = {
    el(name, cls = '') {
      const img = avatarImg(name, `pfp ${cls}`.trim());
      if (img) return img;
      const none = span(`pfp pfp-none ${cls}`.trim(), '');
      none.append(WIcon.make('monitor'));
      return none;
    },
  };

  // split a message into plain text and @mentions of real accounts ("@lain." → lain)
  const AT = /@([A-Za-z0-9_.-]+)/g;
  function segments(text) {
    const out = [];
    let last = 0;
    for (const m of text.matchAll(AT)) {
      let tok = m[1], name = findName(tok);
      while (!name && /[.-]$/.test(tok)) name = findName((tok = tok.slice(0, -1)));
      if (!name) continue;
      if (m.index > last) out.push({ text: text.slice(last, m.index) });
      out.push({ text: '@' + tok, at: name });
      last = m.index + 1 + tok.length;
    }
    if (last < text.length) out.push({ text: text.slice(last) });
    return out;
  }
  // links (http and https only: anything else stays plain text), then @mentions in what's between them
  const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/gi;
  const trimUrl = x => { x = x.replace(/[.,;:!?'"]+$/, ''); return x.endsWith(')') && !x.includes('(') ? x.slice(0, -1) : x; };
  function safeHref(x) {
    try { const u = new URL(x); return /^https?:$/.test(u.protocol) ? u.href : null; } catch { return null; }
  }
  function pieces(text) {
    const out = [];
    let last = 0;
    for (const m of text.matchAll(URL_RE)) {
      const url = trimUrl(m[0]);
      const href = safeHref(url);
      if (!href) continue;
      if (m.index > last) out.push(...segments(text.slice(last, m.index)));
      out.push({ text: url, href });
      last = m.index + url.length;
    }
    if (last < text.length) out.push(...segments(text.slice(last)));
    return out;
  }
  const mentionsMe = text => pieces(text).some(s => s.at === me.username);

  // ── smileys: :ange: and friends (smileys.js), as their little pictures ──
  const smileyImg = name => Object.assign(new Image(), { className: 'smiley', src: `/static/smileys/${SMILEYS[name]}`, alt: `:${name}:`, title: `:${name}:`, decoding: 'async' });
  function smileyfy(text) {
    const out = [];
    let last = 0;
    // any case: a phone capitalises ":langue:" into ":Langue:" at the start of a message
    for (const m of text.matchAll(/:([a-z0-9]+):/gi)) {
      const name = m[1].toLowerCase();
      if (!Object.hasOwn(SMILEYS, name)) continue;
      if (m.index > last) out.push(text.slice(last, m.index));
      out.push(smileyImg(name));
      last = m.index + m[0].length;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
  }

  function render(m, log) {
    const li = document.createElement('li');
    if (m.id) li.dataset.id = m.id;
    li.dataset.at = m.at;
    const time = document.createElement('time');
    time.textContent = `[${hhmmss(m.at)}] `;
    li.append(time);
    if (m.from === me.username || m.mine) li.classList.add('mine');
    else if (log === $('log') && mentionsMe(m.text || '')) li.classList.add('mentioned');
    // what it answers: one grey line above it, a click away from the original
    if (m.reply) {
      const q = span('quote', '');
      q.append('↳ ', span('quote-who', m.reply.from), ' ', ...smileyfy(m.reply.text));
      q.title = 'go to the message it answers';
      q.setAttribute('role', 'button');
      q.tabIndex = 0;
      const go = () => jumpTo(m.reply.id, log);
      q.addEventListener('click', go);
      q.addEventListener('keydown', e => e.key === 'Enter' && go());
      li.prepend(q); // above the whole line, time included
    }
    const who = m.anon ? span('who anon', 'Anonymous') : span('who' + (m.role === 'admin' ? ' admin' : ''),
      m.role === 'admin' ? `◈${m.from}` : m.from);
    if (m.anon) {
      // sysops (and the author) know who it was
      who.title = m.realFrom ? `sent by ${m.realFrom}` : m.mine ? 'you, anonymously' : 'someone, anonymously';
    } else {
      who.tabIndex = 0;
      who.setAttribute('role', 'button');
      who.title = `properties of ${m.from}`;
      who.addEventListener('click', () => openProfile(m.from));
      who.addEventListener('keydown', e => e.key === 'Enter' && openProfile(m.from));
    }
    const body = span('text', '');
    let gap = false; // a link was left out: the space after it goes too, so no double space remains
    for (const seg of pieces(m.text)) {
      if (gap && !seg.href && !seg.at) seg.text = body.textContent.endsWith(' ') || !body.textContent ? seg.text.replace(/^ +/, '') : seg.text;
      gap = false;
      if (seg.href && seg.text === m.imgLink) { gap = true; continue; } // that link is the picture below: not shown twice
      if (seg.href) {
        // a new tab, and the page it opens gets no handle on this one nor where it came from
        const a = Object.assign(document.createElement('a'), { className: 'link', href: seg.href, target: '_blank', rel: 'noopener noreferrer nofollow', title: seg.href });
        a.dataset.url = seg.text;
        a.textContent = seg.text.length > 80 ? `${seg.text.slice(0, 60)}…${seg.text.slice(-12)}` : seg.text;
        body.append(a);
        continue;
      }
      if (!seg.at) { body.append(...smileyfy(seg.text)); continue; }
      const at = span('at' + (seg.at === me.username ? ' me' : ''), seg.text);
      at.tabIndex = 0;
      at.setAttribute('role', 'button');
      at.title = `properties of ${seg.at}`;
      at.addEventListener('click', () => openProfile(seg.at));
      at.addEventListener('keydown', e => e.key === 'Enter' && openProfile(seg.at));
      body.append(at);
    }
    // the author's vice: a vodka bottle for sysops, a cigarette for users (still, no smoke drift here)
    const icon = span('vice', '');
    icon.append(WIcon.make(m.anon ? 'mask' : m.role === 'admin' ? 'bottle' : 'cig1'));
    icon.title = m.anon ? 'anonymous' : m.role === 'admin' ? 'sysop' : 'user';
    const pic = !m.anon && avatarImg(m.from, 'av-msg');
    const lead = pic ? [icon, pic] : [icon];
    const real = m.realFrom ? [span('anon-real', ` (${m.realFrom})`)] : [];
    if (m.me) {
      li.classList.add('action');
      li.append(...lead, '* ', who, ' ', body);
    } else {
      li.append(...lead, '<', who, ...real, '> ', body);
    }
    if (m.game) { li.classList.add('game'); li.append(WGames.card(m.game, m.from)); }
    if (m.img) li.append(picture(m.img, log));
    if (m.preview) li.append(previewCard(m.preview));
    paintReactions(li, m.reactions);
    // on hover: answer it, or react to it with a smiley
    if (m.id) {
      const acts = span('mact', '');
      const rb = Object.assign(document.createElement('button'), { type: 'button', textContent: '↩', title: 'reply' });
      rb.addEventListener('click', () => startReply(m, log));
      const sb = Object.assign(document.createElement('button'), { type: 'button', title: 'react with a smiley' });
      sb.append(smileyImg('hap'));
      sb.addEventListener('click', () => picker.open({ react: m.id, who: m.anon ? 'Anonymous' : m.from }));
      acts.append(rb, sb);
      li.append(acts);
    }
    // sysops can take a public message back
    if (me.role === 'admin' && m.id && log === $('log')) {
      const del = document.createElement('button');
      del.className = 'del';
      del.textContent = '×';
      del.title = del.ariaLabel = 'delete this message';
      del.addEventListener('click', () => {
        if (confirm(`delete this message from ${m.from}?`)) socket.emit('message:delete', m.id);
      });
      li.append(del);
    }
    log.append(li);
    while (log.children.length > 300) log.firstChild.remove();
    if (m.from === me.username || m.mine) log.stuck = true; // you just spoke: back to the bottom
    if (log.stuck) {
      log.scrollTop = log.scrollHeight;
      requestAnimationFrame(() => { if (log.stuck) log.scrollTop = log.scrollHeight; });
    }
  }

  // a picture: a thumbnail under the text, full size on click (an upload, or a link the server fetched)
  function picture(id, log) {
    const wrap = span('pic-wrap', '');
    const src = `/uploads/${encodeURIComponent(id)}`;
    const im = Object.assign(new Image(), { className: 'pic', src, alt: 'a picture', loading: 'lazy', decoding: 'async' });
    im.addEventListener('click', () => openPic(src));
    im.addEventListener('load', () => { if (log.stuck) log.scrollTop = log.scrollHeight; });
    im.addEventListener('error', () => im.replaceWith(span('pic-gone', '[the picture has faded from the wired]')));
    wrap.append(im);
    return wrap;
  }
  // put something under a message's text: above its reactions, whatever comes later
  function addBlock(li, node) {
    const r = li.querySelector(':scope > .reacts');
    r ? r.before(node) : li.querySelector(':scope > .mact, :scope > .del')?.before(node) ?? li.append(node);
  }
  // a link's card: its site, title, a line of description and its picture (all fetched by the server)
  function previewCard(p) {
    const a = Object.assign(document.createElement('a'), { className: 'preview', target: '_blank', rel: 'noopener noreferrer nofollow' });
    const href = safeHref(p.url);
    if (href) { a.href = href; a.title = href; }
    if (p.img) a.append(Object.assign(new Image(), { className: 'pv-img', src: `/uploads/${encodeURIComponent(p.img)}`, alt: '', loading: 'lazy', decoding: 'async' }));
    const txt = span('pv-txt', '');
    txt.append(span('pv-site', p.site || ''), span('pv-title', p.title || ''));
    if (p.desc) txt.append(span('pv-desc', p.desc));
    a.append(txt);
    return a;
  }
  // reactions: a row of smileys with how many, under the message; yours are lit, a click adds or takes back
  function paintReactions(li, reactions) {
    li.querySelector(':scope > .reacts')?.remove();
    const list = Object.entries(reactions || {}).filter(([s, who]) => Object.hasOwn(SMILEYS, s) && who.length);
    if (!list.length) return;
    const row = span('reacts', '');
    for (const [s, who] of list) {
      const b = Object.assign(document.createElement('button'), { type: 'button', className: 'react' + (who.includes(me.username) ? ' mine' : '') });
      // only the count shows; the names are in a popover on hover (you as "you")
      const names = who.map(n => (n === me.username ? 'you' : n));
      b.ariaLabel = `:${s}: — ${names.join(', ')}`;
      b.append(smileyImg(s), span('react-n', String(who.length)), span('react-who', names.join(', ')));
      b.addEventListener('click', () => socket.emit('react', { id: li.dataset.id, s }));
      row.append(b);
    }
    li.querySelector(':scope > .mact, :scope > .del')?.before(row) ?? li.append(row);
  }
  // bring a message into view and make it glow for a moment
  function jumpTo(id, log) {
    const target = (log || document).querySelector(`li[data-id="${CSS.escape(id)}"]`);
    if (!target) return flashStatus('that message is no longer here');
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    target.classList.remove('flash');
    void target.offsetWidth;
    target.classList.add('flash');
  }

  // ── conversations: the public channel, plus one view per direct message ──
  const PUBLIC = 'wired';
  // "new" markers: a view gets one when something arrives while you aren't looking at it
  const marked = new Set(); // views whose marker is already placed for this absence
  let replyTo = null;       // the message being answered: { id, key }
  const away = () => document.hidden || !document.hasFocus();
  const looking = key => key === active && !away();
  const back = () => { if (!away()) { marked.delete(active); stopBlink(); } };
  document.addEventListener('visibilitychange', back);
  addEventListener('focus', back);

  // ── for you: a mention or a dm while you're elsewhere blinks the tab, and (with /notify) a system notice ──
  let blink = 0;
  function stopBlink() { if (blink) { clearInterval(blink); blink = 0; paintTabs(); } }
  function callFor(title, body) {
    if (!away()) return;
    stopBlink();
    let on = false;
    blink = setInterval(() => { on = !on; document.title = on ? `✶ ${title}` : 'WIRED'; }, 900);
    if (localStorage.getItem('wired.notify') === 'on' && 'Notification' in window && Notification.permission === 'granted') {
      const n = new Notification(title, { body: [...body].slice(0, 140).join(''), icon: '/static/smileys/hap.gif', tag: 'wired' });
      n.onclick = () => { focus(); n.close(); };
    }
  }
  const views = new Map([[PUBLIC, { ul: log, unread: 0, open: true }]]);
  let active = PUBLIC;
  const peerOf = key => key.slice(3); // 'dm:lain' → 'lain'

  function view(key) {
    let v = views.get(key);
    if (!v) {
      const ul = document.createElement('ul');
      ul.className = 'log';
      ul.hidden = true;
      ul.setAttribute('aria-live', 'polite');
      $('send').before(ul);
      stickToBottom(ul);
      v = { ul, unread: 0, open: false };
      views.set(key, v);
    }
    return v;
  }
  function switchTo(key) {
    if (active !== key) clearReply();
    active = key;
    marked.delete(key);
    const v = view(key); // create it first, so the loop below can show it
    for (const [k, other] of views) other.ul.hidden = k !== key;
    v.unread = 0;
    v.open = true;
    v.ul.stuck = true;
    v.ul.scrollTop = v.ul.scrollHeight;
    paintTabs();
    updatePlaceholder();
    paintTyping();
    markRead();
    $('msg').focus();
  }
  const openDm = name => switchTo(`dm:${name}`);
  function closeDm(key) {
    views.get(key).open = false;
    if (active === key) switchTo(PUBLIC);
    else paintTabs();
  }
  function updatePlaceholder() {
    if (active === PUBLIC) return ($('msg').placeholder = 'say something to no one in particular');
    const peer = peerOf(active);
    $('msg').placeholder = online.some(u => u.name === peer)
      ? `whisper to ${peer}`
      : `whisper to ${peer} — absent, they will read it when they return`;
  }
  function paintTabs() {
    const box = $('ctabs');
    const icon = box.querySelector('.ico');
    const here = new Set(online.map(u => u.name));
    const tabs = [...views].filter(([, v]) => v.open).map(([key, v]) => {
      const t = span('ctab', '');
      t.setAttribute('role', 'tab');
      t.setAttribute('aria-selected', String(key === active));
      const go = document.createElement('button');
      go.className = 'go';
      go.textContent = key === PUBLIC ? 'wired://chat' : `dm://${peerOf(key)}`;
      go.addEventListener('click', () => switchTo(key));
      t.append(go);
      if (v.unread) t.append(span('badge', `(${v.unread})`));
      if (key !== PUBLIC) {
        if (!here.has(peerOf(key))) t.classList.add('absent');
        const x = document.createElement('button');
        x.className = 'x';
        x.textContent = '×';
        x.title = x.ariaLabel = `close dm://${peerOf(key)}`;
        x.addEventListener('click', () => closeDm(key));
        t.append(x);
      }
      return t;
    });
    box.replaceChildren(icon, ...tabs);
    const unread = [...views.values()].reduce((n, v) => n + v.unread, 0);
    document.title = unread ? `(${unread}) WIRED` : 'WIRED';
  }
  // put a message in its conversation; count it unread if you're looking elsewhere
  function deliver(key, m, quiet = false) {
    const v = view(key);
    if (key !== PUBLIC) v.open = true;
    render(m, v.ul);
    // the first message that arrives while you're not looking gets a "new" line above it
    if (!quiet && m.from !== me.username && !looking(key) && !marked.has(key)) {
      v.ul.querySelector(':scope > .unread-mark')?.remove();
      const mark = Object.assign(document.createElement('li'), { className: 'unread-mark', textContent: 'new' });
      v.ul.lastElementChild.before(mark);
      marked.add(key);
    }
    if (!quiet && key !== active && m.from !== me.username) v.unread++;
    if (key !== PUBLIC) paintSeen(peerOf(key));
    paintTabs();
  }

  // ── "seen" in DMs ──
  const readBy = new Map(); // peer → time up to which they've read my DMs
  function paintSeen(peer) {
    const v = views.get(`dm:${peer}`);
    if (!v) return;
    v.ul.querySelector('.seen')?.remove();
    const at = readBy.get(peer);
    if (!at) return;
    const mine = [...v.ul.querySelectorAll('li.mine')].filter(li => +li.dataset.at <= at).pop();
    if (mine) mine.append(span('seen', ' · seen'));
  }
  // tell the other side I've read their messages (only when I can actually see them)
  function markRead() {
    if (active === PUBLIC || document.hidden) return;
    const theirs = [...view(active).ul.querySelectorAll('li:not(.mine)')].pop();
    if (theirs) socket.emit('dm:read', { peer: peerOf(active), at: +theirs.dataset.at });
  }
  document.addEventListener('visibilitychange', markRead);

  function iconButton(icon, label, fn) {
    const b = document.createElement('button');
    b.className = 'ib';
    b.title = b.ariaLabel = label;
    b.append(WIcon.make(icon));
    b.addEventListener('click', fn);
    return b;
  }

  // sysops get a bottle, users a cigarette (with smoke that drifts)
  function vice(kind, label) {
    const box = span('vice ' + kind, '');
    box.title = label;
    if (kind === 'cig') {
      const a = WIcon.make('cig1'), b = WIcon.make('cig2');
      a.classList.add('f1');
      b.classList.add('f2');
      box.append(a, b);
    } else {
      box.append(WIcon.make('bottle'));
    }
    return box;
  }

  // ── present | all ──
  let tab = ['all', 'jams', 'voice'].includes(localStorage.getItem('wired.tab')) ? localStorage.getItem('wired.tab') : 'present';
  document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => {
    tab = t.dataset.tab;
    localStorage.setItem('wired.tab', tab);
    paintUsers();
  }));

  const pad = n => String(n).padStart(2, '0');
  window.__setTab = t => { tab = t; localStorage.setItem('wired.tab', tab); paintUsers(); };
  function paintUsers() {
    document.querySelectorAll('.tab').forEach(t => t.setAttribute('aria-selected', String(t.dataset.tab === tab)));
    if (tab === 'voice') {
      $('users').replaceChildren(...WChannels.renderList());
      $('count').textContent = '';
      return;
    }
    if (tab === 'jams') {
      $('users').replaceChildren(...(window.__jam?.renderList() || []));
      $('count').textContent = `${pad(window.__jam?.count() || 0)} jams`;
      return;
    }
    const here = new Set(online.map(u => u.name));
    const absent = roster
      .filter(u => !here.has(u.name))
      .sort((a, b) => (a.role === b.role ? a.name.localeCompare(b.name) : a.role === 'admin' ? -1 : 1));
    const list = tab === 'all' ? [...online, ...absent] : online;

    $('users').replaceChildren(...list.flatMap(u => {
      const isHere = here.has(u.name);
      const li = document.createElement('li');
      const av = avatarImg(u.name, 'av');
      if (av) li.append(av);
      else if (u.role !== 'admin') li.append(WIcon.make('monitor'));
      const nm = span('name', u.name);
      nm.title = `${u.name} — properties`;
      nm.addEventListener('click', () => openProfile(u.name));
      li.append(nm);
      const live = online.find(o => o.name === u.name);
      if (u.role === 'admin') {
        li.classList.add('admin');
        li.append(span('tag', 'SYSOP'), vice('bottle', 'sysop'));
      } else {
        li.append(vice('cig', 'user'));
      }
      if (!isHere) {
        li.classList.add('offline');
        li.title = `${u.name} is absent`;
      }
      if (live?.idle) {
        li.classList.add('idle');
        const moon = span('moon', '');
        moon.title = 'idle';
        moon.append(WIcon.make('moon'));
        nm.after(moon);
      }
      if (u.banned) {
        li.classList.add('banned');
        li.title = `${u.name} was cast out`;
      } else if (u.name === me.username) {
        li.classList.add('self');
      } else {
        // absent people can still be written to; calls and pings need them here
        const acts = span('acts', '');
        if (isHere) {
          acts.append(
            iconButton('phone', `call ${u.name}`, () => calls.placeCall(u.name)),
            iconButton('bell', `ping ${u.name}`, () => socket.emit('ping:send', u.name)),
          );
          // in a jam they're not in yet: bring them along
          const mj = window.__jam?.current();
          if (mj && !mj.members.includes(u.name)) acts.append(iconButton('note', `invite ${u.name} to “${mj.name}”`, () => window.__jam.invite(u.name)));
        }
        acts.append(iconButton('envelope', `write to ${u.name}`, () => openDm(u.name)));
        li.append(acts);
      }
      const lines = [li];
      // their status, on its own line just under them
      if (live?.status) lines.push(Object.assign(document.createElement('li'), { className: 'status', textContent: live.status, title: live.status }));
      // the jam they're in: ♪ and its name — click to join them
      const jm = isHere && window.__jam?.jamOfUser(u.name);
      if (jm) {
        const jl = document.createElement('li');
        jl.className = 'jamline';
        jl.title = `in the jam “${jm.name}” — click to join`;
        jl.tabIndex = 0;
        jl.setAttribute('role', 'button');
        jl.append(WIcon.make('note'), span('jamline-n', jm.name));
        jl.addEventListener('click', () => window.__jam.join(jm.id));
        jl.addEventListener('keydown', e => e.key === 'Enter' && window.__jam.join(jm.id));
        lines.push(jl);
      }
      return lines;
    }));
    $('count').textContent = tab === 'all' ? `${pad(online.length)} of ${pad(roster.length)} online` : `${pad(online.length)} present`;
  }

  let present = null; // names seen in the last list, to hear arrivals and departures
  function onOnline(list) {
    const names = new Set(list.map(u => u.name));
    if (present) {
      if (list.some(u => !present.has(u.name) && u.name !== me.username)) WSfx.play('join');
      else if ([...present].some(n => !names.has(n) && n !== me.username)) WSfx.play('leave');
    }
    present = names;
    online = list;
    paintUsers();
    paintTabs();
    updatePlaceholder();
  }

  // ── @ autocomplete ──
  const input = $('msg');
  const menu = $('mention');
  let items = [], sel = 0, range = null;

  function closeMenu() {
    menu.hidden = true;
    items = [];
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }
  function drawMenu() {
    menu.replaceChildren(...items.map((u, i) => {
      const li = document.createElement('li');
      li.id = `mention-${i}`;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(i === sel));
      if (u.smiley) {
        li.append(smileyImg(u.smiley), span('', `:${u.smiley}:`));
      } else {
        if (u.role === 'admin') li.classList.add('admin');
        if (!u.online) li.classList.add('offline');
        li.append(u.role === 'admin' ? span('ad', '◈') : WIcon.make('monitor'), span('', u.name), span('st', u.online ? 'here' : 'absent'));
      }
      li.addEventListener('mousedown', e => { e.preventDefault(); accept(i); });
      li.addEventListener('mousemove', () => { if (sel !== i) { sel = i; drawMenu(); } });
      return li;
    }));
    menu.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-activedescendant', `mention-${sel}`);
  }
  function updateMenu() {
    const pos = input.selectionStart;
    const before = input.value.slice(0, pos);
    // ":" and at least two letters → the smileys whose name starts so (":ri" → :rire: :rire2:)
    const sm = before.match(/(^|\s):([a-z0-9]{2,})$/i);
    if (sm) {
      const q = sm[2].toLowerCase();
      const all = Object.keys(SMILEYS);
      items = [...all.filter(n => n.startsWith(q)), ...all.filter(n => !n.startsWith(q) && n.includes(q))].slice(0, 8).map(n => ({ smiley: n }));
      if (!items.length) return closeMenu();
      range = [pos - sm[2].length - 1, pos];
      sel = Math.min(sel, items.length - 1);
      return drawMenu();
    }
    const m = before.match(/(^|\s)@([A-Za-z0-9_.-]*)$/);
    if (!m) return closeMenu();
    const q = m[2].toLowerCase();
    const here = new Set(online.map(u => u.name));
    items = roster
      .filter(u => u.name !== me.username && !u.banned && u.name.toLowerCase().startsWith(q))
      .map(u => ({ ...u, online: here.has(u.name) }))
      .sort((a, b) => b.online - a.online || a.name.localeCompare(b.name))
      .slice(0, 6);
    if (!items.length) return closeMenu();
    range = [pos - m[2].length - 1, pos];
    sel = Math.min(sel, items.length - 1);
    drawMenu();
  }
  function accept(i) {
    const u = items[i];
    if (!u) return;
    const v = input.value;
    const text = u.smiley ? `:${u.smiley}:` : `@${u.name}`;
    input.value = `${v.slice(0, range[0])}${text} ${v.slice(range[1])}`;
    const caret = range[0] + text.length + 1;
    input.setSelectionRange(caret, caret);
    closeMenu();
    input.focus();
  }
  input.addEventListener('input', () => { sel = 0; updateMenu(); });
  input.addEventListener('click', updateMenu);
  input.addEventListener('blur', () => setTimeout(closeMenu, 100));
  input.addEventListener('keydown', e => {
    if (menu.hidden) {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') setTimeout(updateMenu);
      return;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = (sel + 1) % items.length; drawMenu(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = (sel - 1 + items.length) % items.length; drawMenu(); }
    else if (e.key === 'Tab' || e.key === 'Enter') { e.preventDefault(); accept(sel); }
    else if (e.key === 'Escape') { e.preventDefault(); closeMenu(); }
  });

  // ── nudges ──
  let statusTimer;
  function flashStatus(text) {
    clearTimeout(statusTimer);
    status.textContent = text;
    status.classList.add('pink');
    statusTimer = setTimeout(() => {
      status.textContent = socket.connected ? 'online' : 'signal lost…';
      status.classList.remove('pink');
    }, 4000);
  }
  function nudge() {
    const stage = document.querySelector('.stage');
    stage.classList.remove('nudge');
    void stage.offsetWidth; // restart the animation
    stage.classList.add('nudge');
  }

  // ── socket ──
  const socket = io();
  const status = $('status');
  socket.on('connect', () => (status.textContent = 'online'));
  socket.on('disconnect', () => (status.textContent = 'signal lost…'));

  // ── maintenance: the server restarting (an update) fades the maintenance screen in, with corridors;
  // it fades out once the connection is back. A blip shorter than 2.5 s shows nothing.
  const maint = (() => {
    const box = $('maint');
    let music = null, shown = false, timer = 0, fader = 0;
    const level = () => WVol.get() * WVol.mix('ambient') * 0.5;
    function fade(to, ms, done) {
      cancelAnimationFrame(fader);
      const from = music.volume, t0 = performance.now();
      (function step(t) {
        const k = Math.min(1, (t - t0) / ms);
        music.volume = Math.max(0, Math.min(1, from + (to - from) * k));
        if (k < 1) fader = requestAnimationFrame(step); else done?.();
      })(t0);
    }
    function show() {
      clearTimeout(timer);
      if (shown) return;
      shown = true;
      box.hidden = false;
      box.classList.remove('off');
      requestAnimationFrame(() => requestAnimationFrame(() => box.classList.add('on'))); // let it paint at 0 first
      window.WAmbience?.duck?.(true);
      music ||= Object.assign(new Audio('/_maintenance/corridors.mp3'), { loop: true });
      music.volume = 0;
      music.currentTime = 0;
      music.play().then(() => fade(level(), 2500)).catch(() => {});
    }
    function hide() {
      clearTimeout(timer);
      if (!shown) return;
      shown = false;
      box.classList.add('off');
      box.classList.remove('on');
      if (music) fade(0, 1200, () => music.pause());
      setTimeout(() => { if (!shown) box.hidden = true; }, 1300);
      window.WAmbience?.duck?.(!!window.__jam?.current()?.current);
    }
    WVol.on(() => shown && music && fade(level(), 200));
    return { show, hide, soon: () => { clearTimeout(timer); timer = setTimeout(show, 2500); } };
  })();
  socket.on('server:restarting', () => maint.show());
  socket.on('disconnect', reason => { if (reason !== 'io client disconnect') maint.soon(); });
  socket.on('connect', () => maint.hide());
  socket.on('connect_error', err => {
    if (err.message === 'unauthorized') location.href = '/login';
    if (err.message === 'banned') location.href = '/banned';
    status.textContent = 'signal lost…';
  });
  socket.on('history', h => { log.replaceChildren(); h.forEach(m => render(m, log)); });
  socket.on('dm:history', list => {
    for (const [k, v] of views) if (k !== PUBLIC) v.ul.replaceChildren();
    for (const m of list) deliver(`dm:${m.from === me.username ? m.to : m.from}`, m, true);
  });
  socket.on('dm', m => {
    const key = `dm:${m.from === me.username ? m.to : m.from}`;
    clearTyper(key, m.from);
    deliver(key, m);
    WSfx.play(m.from === me.username ? 'sent' : 'received');
    if (m.from !== me.username) callFor(`${m.from} wrote to you`, m.text || '[picture]');
    if (key === active) markRead();
  });
  socket.on('dm:reads', list => { for (const { by, at } of list) { readBy.set(by, at); paintSeen(by); } });
  socket.on('dm:read', ({ by, at }) => { readBy.set(by, at); paintSeen(by); });
  // a link in a message turned out to be a picture: it appears under that message, wherever it is
  socket.on('msg:extra', ({ id, img, link, preview } = {}) => {
    if (typeof id !== 'string') return;
    for (const li of document.querySelectorAll(`.log li[data-id="${CSS.escape(id)}"]`)) {
      const log = li.parentElement; // sticking to the bottom (if you're there) is stickToBottom's job
      if (preview && typeof preview === 'object' && !li.querySelector('.preview')) addBlock(li, previewCard(preview));
      if (typeof img !== 'string' || li.querySelector('.pic-wrap')) continue;
      // the link that turned out to be this picture goes (the picture opens in full on click)
      li.querySelectorAll('a.link').forEach(a => {
        if (a.dataset.url !== link) return;
        const next = a.nextSibling, prev = a.previousSibling;
        if (next?.nodeType === 3 && (!prev || (prev.nodeType === 3 && prev.data.endsWith(' ')))) next.data = next.data.replace(/^ +/, '');
        a.remove();
      });
      const pic = picture(img, log);
      const pv = li.querySelector(':scope > .preview');
      pv ? pv.before(pic) : addBlock(li, pic);
    }
  });
  socket.on('reactions', ({ id, reactions } = {}) => {
    if (typeof id !== 'string') return;
    document.querySelectorAll(`.log li[data-id="${CSS.escape(id)}"]`).forEach(li => paintReactions(li, reactions));
  });
  socket.on('chat:nuked', ({ by } = {}) => {
    log.replaceChildren(Object.assign(document.createElement('li'), { className: 'system', textContent: `— the wired was wiped clean by ${by} —` }));
    if (replyTo?.key === PUBLIC) clearReply();
  });
  socket.on('message:deleted', id => log.querySelector(`li[data-id="${CSS.escape(id)}"]`)?.remove());
  socket.on('typing', ({ from, where }) => {
    const key = where === 'wired' ? PUBLIC : `dm:${from}`;
    if (!typers.has(key)) typers.set(key, new Map());
    typers.get(key).set(from, Date.now() + 3500);
    paintTyping();
  });
  socket.on('roster', list => {
    roster = list;
    paintUsers();
    window.__jam?.refreshWho();
    calls?.refresh();
  });
  socket.on('message', m => {
    clearTyper(PUBLIC, m.from);
    deliver(PUBLIC, m);
    if (m.from === me.username) WSfx.play('sent');
    else if (mentionsMe(m.text)) { WSfx.play('ping'); nudge(); callFor(`${m.anon ? 'someone' : m.from} mentioned you`, m.text); }
    else WSfx.play('received');
  });
  socket.on('online', onOnline);
  socket.on('banned', () => (location.href = '/banned'));
  socket.on('motd', m => { motd.set(m.text); fitStage(); }); // the sign appearing or going moves the machinery
  socket.on('poll', renderPoll);
  socket.on('poll:error', m => flashStatus(m));
  socket.on('ping:received', ({ from }) => {
    WSfx.play('ping');
    nudge();
    flashStatus(`${from} pinged you`);
  });

  const calls = initCalls(socket, () => online);
  window.__jam = initJam(socket, me, { onList: () => paintUsers() });
  WGames.init(socket, me, { flash: flashStatus });
  WChannels.init(socket, calls, { flash: flashStatus, me: me.username, admin: me.role === 'admin', repaint: () => tab === 'voice' && paintUsers(), showTab: t => window.__setTab(t) });

  // ── pictures: up to 10 MB (a bigger one is shrunk here, as webp), sent, then posted with the line's text as a caption ──
  const MAX_PIC = 10_000_000;
  async function shrink(file) {
    const asIs = () => new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = ko; r.readAsDataURL(file); });
    if (file.type === 'image/gif') {
      // a gif keeps its animation: sent as it is (flattening it would freeze it)
      if (file.size > MAX_PIC) throw new Error('gif too heavy');
      return asIs();
    }
    // a picture that already fits is sent untouched (no quality lost)
    if (/^image\/(png|jpeg|webp)$/.test(file.type) && file.size <= MAX_PIC) return asIs();
    const bmp = await createImageBitmap(file);
    for (const max of [3200, 2400, 1600, 1200, 900]) {
      const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
      const cv = Object.assign(document.createElement('canvas'), { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) });
      cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
      for (const q of [0.82, 0.7, 0.58]) {
        let d = cv.toDataURL('image/webp', q);
        if (!d.startsWith('data:image/webp')) d = cv.toDataURL('image/jpeg', q);
        if (d.length * 0.75 < MAX_PIC) return d;
      }
    }
    throw new Error('picture too heavy');
  }
  async function sendPicture(file) {
    if (!file || !file.type.startsWith('image/')) return flashStatus('only pictures can be sent');
    flashStatus('sending the picture…');
    try {
      const image = await shrink(file);
      const r = await fetch('/api/upload', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) return flashStatus(d.error || 'the picture was refused');
      const input = $('msg');
      const caption = input.value.startsWith('/') ? '' : input.value.trim();
      if (caption) input.value = '';
      const reply = takeReply();
      if (active === PUBLIC) socket.emit('message', { text: caption, img: d.id, reply });
      else socket.emit('dm:send', { to: peerOf(active), text: caption, img: d.id, reply });
      flashStatus('picture sent');
    } catch (e) {
      flashStatus(e.message === 'gif too heavy' ? 'that gif is too heavy (10 MB max)' : e.message === 'picture too heavy' ? 'that picture is too heavy' : 'that file could not be read');
    }
  }
  function openPic(src) {
    const body = Object.assign(new Image(), { className: 'pic-full', src, alt: 'a picture' });
    WWin.open({ id: 'pic', title: 'picture', body, width: 'auto',
      buttons: [{ label: 'Open', fn: () => window.open(src, '_blank', 'noopener') }, { label: 'OK', fn: w => w.close(), primary: true }] });
  }
  // the button, ctrl+v, and dropping a file on the message box
  $('picBtn').addEventListener('click', () => {
    const f = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/*' });
    f.addEventListener('change', () => sendPicture(f.files[0]));
    f.click();
  });
  $('msg').addEventListener('paste', e => {
    const file = [...(e.clipboardData?.files || [])].find(x => x.type.startsWith('image/'));
    if (!file) return;
    e.preventDefault();
    sendPicture(file);
  });
  // ── the smiley box: ☺ in the message bar. A click puts one in (and closes); shift+click keeps it open for more.
  // Opened from a message's ☺, it reacts to that message instead.
  const picker = (() => {
    const box = $('smileys');
    let mode = null; // { react: id, who } or null (= insert into the message box)
    const head = span('sm-head', '');
    const grid = document.createElement('div');
    grid.className = 'sm-grid';
    for (const name of Object.keys(SMILEYS)) {
      const b = Object.assign(document.createElement('button'), { type: 'button', title: `:${name}:` });
      b.append(smileyImg(name));
      b.addEventListener('click', e => {
        if (mode?.react) socket.emit('react', { id: mode.react, s: name });
        else insert(`:${name}:`);
        if (!e.shiftKey) close();
      });
      grid.append(b);
    }
    box.append(head, grid);
    function insert(code) {
      const input = $('msg');
      const a = input.selectionStart ?? input.value.length, b = input.selectionEnd ?? a;
      const before = input.value.slice(0, a), after = input.value.slice(b);
      const add = (before && !/\s$/.test(before) ? ' ' : '') + code + (after.startsWith(' ') ? '' : ' ');
      if ([...(before + add + after)].length > +input.maxLength) return flashStatus('the message is full');
      input.value = before + add + after;
      const at = before.length + add.length;
      input.focus();
      input.setSelectionRange(at, at);
    }
    // every smiley visible at once, no scrollbar, and never past the chat panel: on each open (and resize),
    // the most columns that fit its width (12 at most), and cells only as small as its height demands
    function fit() {
      const panel = box.closest('.panel').getBoundingClientRect();
      const bar = $('send').getBoundingClientRect();
      const n = grid.children.length, GAP = 2, PAD = 18, HEAD = head.offsetHeight + 6;
      const roomW = panel.width - 16, roomH = bar.top - panel.top - 44; // keep the panel's header in sight
      let pick = null;
      for (let cell = 34; cell >= 20 && !pick; cell -= 2) {
        const cols = Math.min(12, n, Math.floor((roomW - PAD + GAP) / (cell + GAP)));
        if (cols < 4) continue;
        const rows = Math.ceil(n / cols);
        if (rows * (cell + GAP) - GAP + HEAD + PAD <= roomH) pick = { cell, cols };
      }
      pick ||= { cell: 20, cols: Math.max(4, Math.min(12, Math.floor((roomW - PAD + GAP) / 22))) };
      box.style.setProperty('--cell', `${pick.cell}px`);
      grid.style.gridTemplateColumns = `repeat(${pick.cols}, var(--cell))`;
    }
    addEventListener('resize', () => !box.hidden && fit());
    function open(m = null) {
      mode = m;
      head.textContent = m?.react ? `react to ${m.who} · shift+click for several` : 'smileys · shift+click for several';
      box.hidden = false;
      fit();
      $('smileBtn').setAttribute('aria-expanded', 'true');
    }
    function close() {
      box.hidden = true;
      mode = null;
      $('smileBtn').setAttribute('aria-expanded', 'false');
    }
    $('smileBtn').addEventListener('click', () => (box.hidden || mode ? open() : close()));
    addEventListener('keydown', e => { if (e.key === 'Escape' && !box.hidden) close(); });
    addEventListener('pointerdown', e => { if (!box.hidden && !box.contains(e.target) && !e.target.closest('#smileBtn, .mact')) close(); });
    return { open, close };
  })();

  // ── the gif box: "GIF" in the message bar. Searches giphy (through the server), a click sends the gif's link ──
  const gifs = (() => {
    const box = $('gifs');
    const q = Object.assign(document.createElement('input'), { className: 'gif-q', type: 'search', placeholder: 'search giphy…', maxLength: 60, spellcheck: false });
    const grid = document.createElement('div');
    grid.className = 'gif-grid';
    const foot = span('gif-foot', 'via giphy · a click sends the link');
    box.append(q, grid, foot);
    let timer = 0, seq = 0;
    const note = t => grid.replaceChildren(span('gif-msg', t));
    async function search() {
      const mine = ++seq;
      note('searching…');
      try {
        const r = await fetch(`/api/gifs?q=${encodeURIComponent(q.value.trim())}`);
        const d = await r.json().catch(() => ({}));
        if (mine !== seq) return;
        if (d.wait) return setTimeout(search, 600); // my own one-search-at-a-time throttle: just try again
        if (!r.ok) { note(d.error || 'giphy did not answer'); return grid.firstChild.classList.toggle('limited', !!d.limited); }
        if (!d.gifs.length) return note('nothing found');
        grid.replaceChildren(...d.gifs.map(g => {
          const b = Object.assign(document.createElement('button'), { type: 'button', title: g.alt || 'send this gif' });
          b.append(Object.assign(new Image(), { src: `/api/gif-thumb?id=${encodeURIComponent(g.id)}`, alt: g.alt || 'gif', loading: 'lazy', decoding: 'async' }));
          b.addEventListener('click', () => { say(`https://i.giphy.com/${g.id}.gif`); close(); });
          return b;
        }));
      } catch {
        if (mine === seq) note('giphy did not answer');
      }
    }
    q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(search, 350); });
    q.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); search(); } });
    function open() {
      picker.close();
      box.hidden = false;
      $('gifBtn').setAttribute('aria-expanded', 'true');
      if (!grid.children.length) search(); // the first time: what is popular
      q.focus();
    }
    function close() {
      box.hidden = true;
      $('gifBtn').setAttribute('aria-expanded', 'false');
      $('msg').focus();
    }
    $('gifBtn').addEventListener('click', () => (box.hidden ? open() : close()));
    $('smileBtn').addEventListener('click', () => { if (!box.hidden) close(); });
    addEventListener('keydown', e => { if (e.key === 'Escape' && !box.hidden) close(); });
    addEventListener('pointerdown', e => { if (!box.hidden && !box.contains(e.target) && !e.target.closest('#gifBtn')) close(); });
    return { open, close };
  })();

  // a click anywhere in the chat panel puts you back on the prompt — but never one meant for something
  // (a link, a name, a button, a picture) and never one that just ended a text selection
  document.querySelector('.stage > .panel').addEventListener('click', e => {
    if (e.target.closest('a, button, input, textarea, select, label, img, [role="button"], [role="tab"], [tabindex], #mention')) return;
    if (getSelection()?.toString()) return;
    $('msg').focus({ preventScroll: true });
  });
  const sendBox = $('send');
  sendBox.addEventListener('dragover', e => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); sendBox.classList.add('drop'); } });
  sendBox.addEventListener('dragleave', () => sendBox.classList.remove('drop'));
  sendBox.addEventListener('drop', e => {
    sendBox.classList.remove('drop');
    const file = [...e.dataTransfer.files].find(x => x.type.startsWith('image/'));
    if (!file) return;
    e.preventDefault();
    sendPicture(file);
  });

  function say(text, me = false) {
    const reply = takeReply();
    if (active === PUBLIC) socket.emit('message', { text, me, reply });
    else socket.emit('dm:send', { to: peerOf(active), text, me, reply });
  }

  // ── replies: ↩ on a message puts it above the message box until you send (or esc) ──
  function startReply(m, ul) {
    const key = [...views].find(([, v]) => v.ul === ul)?.[0] ?? PUBLIC;
    if (key !== active) switchTo(key);
    replyTo = { id: m.id, key };
    document.querySelectorAll('.log li.replying').forEach(l => l.classList.remove('replying'));
    views.get(key)?.ul.querySelector(`li[data-id="${CSS.escape(m.id)}"]`)?.classList.add('replying');
    const bar = $('replyBar');
    bar.replaceChildren(span('rb-lead', '↳ replying to '), span('quote-who', m.anon ? 'Anonymous' : m.from), ' ',
      span('rb-text', [...(m.text || (m.img ? '[picture]' : ''))].slice(0, 80).join('')));
    const x = Object.assign(document.createElement('button'), { type: 'button', className: 'rb-x', textContent: '×', title: 'cancel the reply' });
    x.addEventListener('click', clearReply);
    bar.append(x);
    bar.hidden = false;
    $('msg').focus();
  }
  function clearReply() {
    replyTo = null;
    $('replyBar').hidden = true;
    document.querySelectorAll('.log li.replying').forEach(l => l.classList.remove('replying'));
  }
  function takeReply() {
    const id = replyTo && replyTo.key === active ? replyTo.id : undefined;
    clearReply();
    return id;
  }
  $('msg').addEventListener('keydown', e => { if (e.key === 'Escape' && replyTo) clearReply(); });

  // irc-style commands
  const COMMANDS = {
    me: { args: '<action>', help: 'describe what you do — * lain drifts away', run: a => (a ? say(a, true) : flashStatus('/me what?')) },
    w: { args: '<name> <message>', help: 'whisper: send a direct message without leaving this tab', run: whisper },
    msg: { hidden: true, run: whisper },
    status: { args: '[text]', help: 'set a short status under your name (40 chars) — empty to clear', run: a => { socket.emit('status:set', a); flashStatus(a ? 'status set' : 'status cleared'); } },
    call: { args: '<name> [name…]', help: 'call one or several people at once (a group call)', run: a => {
      const names = a.split(/[\s,]+/).map(n => findName(n.replace(/^@/, ''))).filter(n => n && n !== me.username);
      if (!names.length) return flashStatus('usage: /call <name> [name…]');
      names.forEach(n => calls.placeCall(n));
    } },
    invite: { args: '<name> [name…]', help: 'invite people into the jam you\'re in', run: a => {
      if (!window.__jam?.current()) return flashStatus('join or start a jam first');
      const names = a.split(/[\s,]+/).map(n => findName(n.replace(/^@/, ''))).filter(n => n && n !== me.username);
      if (!names.length) return flashStatus('usage: /invite <name> [name…]');
      names.forEach(n => window.__jam.invite(n));
      flashStatus(`invited ${names.join(', ')}`);
    } },
    find: { args: '<text>', help: 'search this conversation (what is loaded on your screen)', run: a => (a ? find(a) : flashStatus('/find what?')) },
    notify: { help: 'system notifications when you are mentioned or written to while away (on / off)', run: () => toggleNotify() },
    nuke: { help: 'wipe the whole public conversation, for everyone (dms stay)', sysop: true, run: () => {
      if (me.role !== 'admin') return flashStatus('only sysops can nuke the wired');
      if (confirm('wipe the whole public conversation, for everyone? this cannot be undone.')) socket.emit('chat:nuke');
    } },
    clear: { help: 'clear this conversation on your screen only', run: () => view(active).ul.replaceChildren() },
    password: { help: 'change your password', run: () => openPassword() },
    ano: { args: '<message>', help: 'say something as Anonymous (the sysops still know who)', run: a => {
      if (!a) return flashStatus('/ano what?');
      if (active !== PUBLIC) return flashStatus('/ano only speaks in the public chat');
      socket.emit('message', { text: a, anon: true, reply: takeReply() });
    } },
    poll: { args: '[question | answer | answer…]', help: 'open a poll under the people list — alone, it opens a form', sysop: true, run: a => {
      if (me.role !== 'admin') return flashStatus('only sysops can open a poll');
      if (!a) return openPollForm();
      const parts = a.split('|').map(x => x.trim()).filter(Boolean);
      if (parts.length < 3) return flashStatus('usage: /poll question | answer | answer');
      socket.emit('poll:create', { q: parts[0], options: parts.slice(1) });
    } },
    channels: { help: 'voice channels: open a room (optionally locked with a password) and drop in and out', run: () => WChannels.open() },
    minigame: { args: '[chess|hangman|impostor|poker] [password]', help: 'open a minigame table: an invite block lands in the chat (alone: a window to choose; or reopen your table)', run: a => WGames.command(a) },
    voice: { help: 'the voice changer: sound like an alien, a demon, a robot… in your calls', run: () => WVoice.open() },
    help: { help: 'this list', run: () => openHelp() },
  };
  // /find: every loaded line of this conversation that contains the text, in a window; a click jumps to it
  function find(q) {
    const ul = view(active).ul;
    const needle = q.toLowerCase();
    ul.querySelectorAll('li.found').forEach(li => li.classList.remove('found'));
    const textOf = li => [li.querySelector('.who')?.textContent || '', li.querySelector(':scope > .text')?.textContent || '',
      ...[...li.querySelectorAll(':scope > .text img.smiley')].map(i => i.alt), li.querySelector('.pv-title')?.textContent || ''].join(' ');
    const hits = [...ul.querySelectorAll(':scope > li[data-id]')].filter(li => textOf(li).toLowerCase().includes(needle));
    hits.forEach(li => li.classList.add('found'));
    const body = document.createElement('div');
    body.className = 'find';
    body.append(span('whisper', hits.length ? `${hits.length} line${hits.length > 1 ? 's' : ''} with “${q}”` : `nothing with “${q}” in what is loaded`));
    const list = document.createElement('ol');
    list.className = 'find-list';
    for (const li of hits.reverse()) {
      const row = document.createElement('li');
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      row.append(span('find-t', li.querySelector('time')?.textContent.trim() || ''), ' ',
        span('find-who', li.querySelector('.who')?.textContent || ''), ' ', span('find-x', li.querySelector(':scope > .text')?.textContent.slice(0, 120) || '[picture]'));
      const go = () => jumpTo(li.dataset.id, ul);
      row.addEventListener('click', go);
      row.addEventListener('keydown', e => e.key === 'Enter' && go());
      list.append(row);
    }
    body.append(list);
    WWin.open({ id: 'find', title: `find — ${q}`, body, width: 460,
      buttons: [{ label: 'OK', primary: true, fn: w => { ul.querySelectorAll('li.found').forEach(li => li.classList.remove('found')); w.close(); } }] });
  }
  async function toggleNotify() {
    if (localStorage.getItem('wired.notify') === 'on') {
      localStorage.setItem('wired.notify', 'off');
      return flashStatus('notifications off');
    }
    if (!('Notification' in window)) return flashStatus('this browser has no notifications');
    const p = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
    if (p !== 'granted') return flashStatus('notifications are blocked in this browser\'s settings');
    localStorage.setItem('wired.notify', 'on');
    flashStatus('notifications on: mentions and dms, while you are away');
  }

  function whisper(a) {
    const m = a.match(/^@?(\S+)\s+([\s\S]+)$/);
    const to = m && findName(m[1]);
    if (!to) return flashStatus('usage: /w <name> <message>');
    if (to === me.username) return flashStatus('you cannot whisper to yourself');
    socket.emit('dm:send', { to, text: m[2] });
  }

  $('send').addEventListener('submit', e => {
    e.preventDefault();
    const input = $('msg');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    if (text.startsWith('//')) return say(text.slice(1)); // "//" sends a literal slash
    if (text.startsWith('/')) {
      const [, cmd, rest = ''] = text.match(/^\/(\S+)\s*([\s\S]*)$/);
      const c = COMMANDS[cmd.toLowerCase()];
      return c ? c.run(rest.trim()) : flashStatus(`unknown command /${cmd} — try /help`);
    }
    say(text);
  });

  // ── typing ──
  const typers = new Map(); // view key → Map(name → expiry)
  function clearTyper(key, name) { typers.get(key)?.delete(name); paintTyping(); }
  function paintTyping() {
    const now = Date.now();
    const names = [...(typers.get(active) || [])].filter(([, t]) => t > now).map(([n]) => n);
    $('typing').textContent = !names.length ? ''
      : names.length === 1 ? `${names[0]} is typing…`
      : names.length === 2 ? `${names[0]} and ${names[1]} are typing…`
      : 'several presences are typing…';
  }
  setInterval(paintTyping, 700);
  let lastTyped = 0;
  $('msg').addEventListener('input', () => {
    const v = $('msg').value;
    if (!v || v.startsWith('/') || Date.now() - lastTyped < 1500) return;
    lastTyped = Date.now();
    socket.emit('typing', active === PUBLIC ? 'wired' : { to: peerOf(active) });
  });

  // ── idle after 10 minutes without a sign of life ──
  const IDLE_MS = 10 * 60 * 1000;
  let lastLife = Date.now(), idle = false;
  const life = () => {
    lastLife = Date.now();
    if (idle) { idle = false; socket.emit('idle', false); }
  };
  ['pointermove', 'pointerdown', 'keydown', 'wheel', 'focus'].forEach(ev => addEventListener(ev, life, { passive: true }));
  setInterval(() => {
    if (!idle && Date.now() - lastLife > IDLE_MS) { idle = true; socket.emit('idle', true); }
  }, 20_000);
  socket.on('connect', () => idle && socket.emit('idle', true));

  // ── the poll, set into the bottom of the people list; bars grow as votes come in ──
  let pollId = null, lastCounts = [];
  function renderPoll(p) {
    const box = $('poll');
    if (!p) { box.hidden = true; box.replaceChildren(); pollId = null; return; }
    box.hidden = false;
    if (pollId !== p.id) {
      pollId = p.id;
      lastCounts = [];
      const head = el('div', 'poll-head');
      head.append(el('span', 'poll-q', p.q));
      if (me.role === 'admin') {
        const ctl = el('span', 'poll-ctl');
        const close = Object.assign(el('button', 'poll-close', 'close'), { title: 'stop the votes, keep the results' });
        close.addEventListener('click', () => socket.emit('poll:close'));
        const x = Object.assign(el('button', 'poll-x', '×'), { title: 'take the poll down' });
        x.addEventListener('click', () => socket.emit('poll:clear'));
        ctl.append(close, x);
        head.append(ctl);
      }
      const opts = el('div', 'poll-opts');
      p.options.forEach((o, i) => {
        const b = el('button', 'poll-opt');
        b.type = 'button';
        b.append(el('span', 'poll-bar'), el('span', 'poll-t', o.text), el('span', 'poll-n', ''));
        b.addEventListener('click', () => socket.emit('poll:vote', i));
        opts.append(b);
      });
      box.replaceChildren(head, opts, el('div', 'poll-foot whisper'));
    }
    const total = p.options.reduce((n, o) => n + o.n, 0);
    const btns = box.querySelectorAll('.poll-opt');
    // next frame, so a fresh poll grows from zero too
    requestAnimationFrame(() => p.options.forEach((o, i) => {
      const b = btns[i];
      const pct = total ? Math.round((o.n / total) * 100) : 0;
      b.querySelector('.poll-bar').style.width = `${pct}%`;
      b.querySelector('.poll-n').textContent = `${o.n} · ${pct}%`;
      b.classList.toggle('mine', p.mine === i);
      b.disabled = !p.open;
      if (lastCounts[i] !== undefined && o.n > lastCounts[i]) { b.classList.remove('bump'); void b.offsetWidth; b.classList.add('bump'); }
      lastCounts[i] = o.n;
    }));
    box.querySelector('.poll-foot').textContent = `${total} vote${total === 1 ? '' : 's'} · by ${p.by}${p.open ? '' : ' · closed'}`;
    box.querySelector('.poll-close')?.toggleAttribute('hidden', !p.open);
  }

  // ── windows: properties, help, password ──
  const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls || '', textContent: text ?? '' });
  const when = t => (t ? new Date(t).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : 'never');

  async function openProfile(name) {
    const r = await fetch(`/api/profile/${encodeURIComponent(name)}`);
    if (!r.ok) return flashStatus('this presence left no trace');
    const p = await r.json();
    const isMe = p.name === me.username;
    const body = el('div', 'props');
    const head = el('div', 'props-head');
    const pic = el('div', 'props-pic');
    pic.append(avatarImg(p.name, 'av-big') || WIcon.make(p.role === 'admin' ? 'bottle' : 'monitor', 3));
    const id = el('div');
    id.append(el('p', 'props-name' + (p.role === 'admin' ? ' pink' : ''), p.role === 'admin' ? `◈ ${p.name}` : p.name),
      el('p', 'whisper', p.role === 'admin' ? 'sysop' : 'user'));
    head.append(pic, id);
    const dl = el('dl', 'props-list');
    const row = (k, v, cls) => dl.append(el('dt', '', k), el('dd', cls, v));
    row('state', p.state, `st-${p.state}`);
    row('status', p.status || '—');
    row('in the wired since', when(p.created));
    row('last seen', p.state === 'online' || p.state === 'idle' ? 'now' : when(p.lastSeen));
    row('messages', String(p.msgs));
    body.append(head, el('hr', 'w95-rule'), dl);

    const here = p.state === 'online' || p.state === 'idle';
    const buttons = [];
    if (!isMe && p.state !== 'banned') {
      buttons.push({ label: 'Write', fn: w => { w.close(); openDm(p.name); } });
      if (here) {
        buttons.push({ label: 'Call', fn: w => { w.close(); calls.placeCall(p.name); } });
        buttons.push({ label: 'Ping', fn: () => { socket.emit('ping:send', p.name); flashStatus(`you pinged ${p.name}`); } });
      }
    }
    if (isMe) {
      buttons.push({ label: 'Picture…', fn: w => pickAvatar(() => { w.close(); setTimeout(() => openProfile(me.username), 300); }) });
      if (avatarOf(me.username)) buttons.push({ label: 'No picture', fn: async w => {
        await fetch('/api/me/avatar', { method: 'DELETE' });
        w.close();
        flashStatus('picture removed');
      } });
      buttons.push({ label: 'Password…', fn: w => { w.close(); openPassword(); } });
    }
    // sysops can ban from here; a sysop can only be banned by the "admin" account
    if (me.role === 'admin' && !isMe && (p.role !== 'admin' || me.username === 'admin')) {
      const banned = p.state === 'banned';
      buttons.push({
        label: banned ? 'Unban' : 'Ban',
        danger: !banned,
        fn: async w => {
          if (!banned && !confirm(`cast ${p.name} out of the wired?`)) return;
          const r = await fetch(`/api/users/${encodeURIComponent(p.name)}`, {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ banned: !banned }),
          });
          const d = await r.json().catch(() => ({}));
          w.close();
          flashStatus(r.ok ? (banned ? `${p.name} may return` : `${p.name} has been cast out`) : d.error || 'the wired refused');
        },
      });
    }
    buttons.push({ label: 'OK', fn: w => w.close(), primary: true });
    WWin.open({ id: 'props', title: `properties — ${p.name}`, body, buttons, width: 360 });
  }

  // choose a picture → cropped square, shrunk to 256×256 here, then sent
  function pickAvatar(done) {
    const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/*' });
    input.addEventListener('change', async () => {
      const file = input.files[0];
      if (!file) return;
      try {
        const bmp = await createImageBitmap(file);
        const S = Math.min(256, Math.min(bmp.width, bmp.height)), side = Math.min(bmp.width, bmp.height);
        const cv = Object.assign(document.createElement('canvas'), { width: S, height: S });
        const g = cv.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, S, S);
        let image = cv.toDataURL('image/webp', 0.9);
        if (!image.startsWith('data:image/webp')) image = cv.toDataURL('image/png');
        const r = await fetch('/api/me/avatar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) return flashStatus(d.error || 'the picture was refused');
        flashStatus('picture changed');
        done?.();
      } catch {
        flashStatus('that file is not a picture');
      }
    });
    input.click();
  }

  // /poll alone: a form, for those who'd rather not type pipes
  function openPollForm() {
    const body = el('form', 'pollf');
    const q = Object.assign(el('input'), { placeholder: 'the question', maxLength: 120, required: true });
    const answers = el('div', 'pollf-answers');
    const addAnswer = () => {
      if (answers.childElementCount >= 6) return;
      const n = answers.childElementCount + 1;
      answers.append(Object.assign(el('input'), { placeholder: `answer ${n}`, maxLength: 60 }));
      more.hidden = answers.childElementCount >= 6;
    };
    const more = Object.assign(el('button', 'pollf-more', '+ answer'), { type: 'button' });
    more.addEventListener('click', () => { addAnswer(); answers.lastChild.focus(); });
    const err = el('p', 'pw-err');
    body.append(el('label', 'pollf-l', 'question'), q, el('label', 'pollf-l', 'answers (2 to 6)'), answers, more, err);
    addAnswer();
    addAnswer();
    const go = w => {
      const opts = [...answers.querySelectorAll('input')].map(i => i.value.trim()).filter(Boolean);
      if (!q.value.trim()) return (err.textContent = 'a question first');
      if (opts.length < 2) return (err.textContent = 'at least two answers');
      socket.emit('poll:create', { q: q.value.trim(), options: opts });
      w.close();
    };
    const w = WWin.open({ id: 'pollform', title: 'new poll', body, width: 360,
      buttons: [{ label: 'Open the poll', fn: go, primary: true }, { label: 'Cancel', fn: w => w.close() }] });
    body.addEventListener('submit', e => { e.preventDefault(); go(w); });
    q.focus();
  }

  function openHelp() {
    const PER = 6;
    const cmds = Object.entries(COMMANDS).filter(([, c]) => !(c.hidden || (c.sysop && me.role !== 'admin')));
    const tips = ['/minigame: chess, hangman, impostor, poker', '@ + Tab completes a name', ': and a few letters suggests a smiley', 'GIF searches giphy and sends the link', 'click a name to see its properties', '// sends a message that starts with /'];
    const pages = [];
    for (let i = 0; i < cmds.length; i += PER) pages.push(cmds.slice(i, i + PER));
    pages.push(null); // the last page: tips
    let n = 0;
    const body = el('div', 'help');
    const page = el('div', 'help-page');
    const where = el('span', 'whisper');
    const nav = el('div', 'help-nav');
    body.append(page, nav);
    function show() {
      page.replaceChildren();
      if (pages[n]) {
        page.append(el('p', 'whisper', 'commands, typed in the message box:'));
        const dl = el('dl', 'help-list');
        for (const [name, c] of pages[n]) dl.append(el('dt', '', `/${name}${c.args ? ' ' + c.args : ''}`), el('dd', '', c.help));
        page.append(dl);
      } else {
        page.append(el('p', 'whisper', 'good to know:'));
        const ul = el('ul', 'help-tips');
        for (const t of tips) ul.append(el('li', '', t));
        page.append(ul);
      }
      where.textContent = `page ${n + 1} / ${pages.length}`;
      prev.disabled = n === 0;
      next.disabled = n === pages.length - 1;
    }
    const w = WWin.open({ id: 'help', title: 'wired help', body, width: 460, buttons: [
      { label: '◀ Prev', fn: () => { n = Math.max(0, n - 1); show(); } },
      { label: 'Next ▶', fn: () => { n = Math.min(pages.length - 1, n + 1); show(); } },
      { label: 'OK', fn: w => w.close(), primary: true },
    ] });
    const [prev, next] = w.el.querySelectorAll('.w95-actions .w95btn');
    nav.append(where);
    show();
    // ← → turn the pages
    w.el.addEventListener('keydown', e => { if (e.key === 'ArrowLeft') prev.click(); else if (e.key === 'ArrowRight') next.click(); });
  }

  function openPassword() {
    const body = el('form', 'pw');
    const field = (label, nameAttr) => {
      const l = el('label', '', label);
      const i = Object.assign(document.createElement('input'), { type: 'password', name: nameAttr, required: true });
      i.autocomplete = nameAttr === 'current' ? 'current-password' : 'new-password';
      l.append(i);
      body.append(l);
      return i;
    };
    const cur = field('current', 'current'), nx = field('new', 'next'), again = field('again', 'again');
    const err = el('p', 'pw-err');
    body.append(err);
    const submit = async w => {
      if (nx.value !== again.value) return (err.textContent = 'the two new passwords differ');
      const r = await fetch('/api/me/password', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ current: cur.value, next: nx.value }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) return (err.textContent = d.error || 'the wired refused');
      w.close();
      flashStatus('password changed');
    };
    const w = WWin.open({ id: 'password', title: 'change password', body, width: 320,
      buttons: [{ label: 'OK', fn: submit, primary: true }, { label: 'Cancel', fn: w => w.close() }] });
    body.addEventListener('submit', e => { e.preventDefault(); submit(w); });
  }
  $('pwBtn').addEventListener('click', openPassword);
  $('setBtn').addEventListener('click', () => WSettings.open());
  // what the settings window's Profile tab needs
  window.WProfile = {
    name: me.username,
    pick: done => pickAvatar(done),
    remove: async () => { await fetch('/api/me/avatar', { method: 'DELETE' }); flashStatus('picture removed'); },
    hasPicture: () => !!avatarOf(me.username),
    status: () => online.find(o => o.name === me.username)?.status || '',
    setStatus: text => { socket.emit('status:set', text); flashStatus(text ? 'status set' : 'status cleared'); },
  };
  paintTabs();
  $('msg').focus();
})();
