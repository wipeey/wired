// WIRED — private chat server
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const { Server } = require('socket.io');

// a local .env (git-ignored) may hold secrets such as GIPHY_API_KEY; real environment variables win
try { process.loadEnvFile(path.join(__dirname, '.env')); } catch {}
const PORT = process.env.PORT || 3000;
// HOST=127.0.0.1 when a reverse proxy (Caddy) serves https in front: then port 3000 isn't reachable directly
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = process.env.WIRED_DATA || path.join(__dirname, 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const PUBLIC = path.join(__dirname, 'public');
const USERNAME_RE = /^[a-zA-Z0-9_.-]{2,20}$/;
const MAX_MSG = 500;
const HISTORY = 100;

// ── accounts (JSON file) ────────────────────────────────────────────
function loadUsers() {
  if (!fs.existsSync(USERS_FILE)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const seed = {
      admin: { hash: bcrypt.hashSync('admin', 10), role: 'admin', created: Date.now() },
    };
    fs.writeFileSync(USERS_FILE, JSON.stringify(seed, null, 2));
    console.log('· seeded default account admin:admin — change it from /admin');
  }
  return JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
}
let users = loadUsers();
const saveUsers = () => fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2));
let saveTimer = null;
const saveUsersSoon = () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveUsers, 2000); };
const clean = (v, max) => [...String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim()].slice(0, max).join('');

// ── moderation log (JSON file, newest last) ─────────────────────────
const MODLOG_FILE = path.join(DATA_DIR, 'modlog.json');
let modlog = [];
try { modlog = JSON.parse(fs.readFileSync(MODLOG_FILE, 'utf8')); } catch {}
function logMod(by, action, target = '', detail = '') {
  modlog.push({ at: Date.now(), by, action, target, detail });
  if (modlog.length > 500) modlog.splice(0, modlog.length - 500);
  fs.writeFileSync(MODLOG_FILE, JSON.stringify(modlog, null, 2));
}

// ── app ─────────────────────────────────────────────────────────────
const app = express();
// behind Caddy: trust its X-Forwarded-* headers (real client IP for the lockout, https for secure cookies)
app.set('trust proxy', 'loopback');
const server = http.createServer(app);
const io = new Server(server);

// sessions survive a restart (an update would otherwise log everyone out): a small json file, written
// a second after a change, owner-only (a session id is as good as a password), expired ones dropped
class FileStore extends session.Store {
  constructor(file) {
    super();
    this.file = file;
    this.timer = 0;
    try { this.all = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { this.all = {}; }
  }
  expired(v) { return v?.cookie?.expires && new Date(v.cookie.expires) < Date.now(); }
  later() { clearTimeout(this.timer); this.timer = setTimeout(() => this.flush(), 1000); }
  flush() {
    clearTimeout(this.timer);
    for (const [k, v] of Object.entries(this.all)) if (this.expired(v)) delete this.all[k];
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.all), { mode: 0o600 });
    fs.renameSync(`${this.file}.tmp`, this.file);
  }
  get(sid, cb) {
    const v = this.all[sid];
    if (this.expired(v)) { delete this.all[sid]; this.later(); return cb(null, null); }
    cb(null, v ? JSON.parse(JSON.stringify(v)) : null);
  }
  set(sid, sess, cb) { this.all[sid] = JSON.parse(JSON.stringify(sess)); this.later(); cb?.(null); }
  destroy(sid, cb) { delete this.all[sid]; this.later(); cb?.(null); }
  touch(sid, sess, cb) { if (this.all[sid]) { this.all[sid].cookie = sess.cookie; this.later(); } cb?.(null); }
}
fs.mkdirSync(DATA_DIR, { recursive: true });
const sessionStore = new FileStore(path.join(DATA_DIR, 'sessions.json'));

const sessionMiddleware = session({
  store: sessionStore,
  secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: 'auto', maxAge: 1000 * 60 * 60 * 12 },
});

app.use(express.urlencoded({ extended: false }));
app.use(express.json({ limit: '16mb' })); // room for a 10 MB picture or gif, as base64
app.use(sessionMiddleware);
app.use('/media', express.static(path.join(__dirname, 'assets'), { maxAge: '7d' }));
app.use('/static', express.static(PUBLIC));
// maintenance: Caddy serves these itself while wired is down (deploy/sync-maintenance.sh copies them out);
// wired serves the same files too, so the chat can load them ahead and a direct run (no Caddy) works alike
app.get('/_alive', (req, res) => res.set('Cache-Control', 'no-store').type('text').send('ok'));
const MAINT = { 'index.html': path.join(PUBLIC, 'maintenance.html'), 'maintenance.jpg': path.join(__dirname, 'assets', 'maintenance.jpg'), 'corridors.mp3': path.join(__dirname, 'assets', 'corridors.mp3') };
app.get('/_maintenance/:f', (req, res) => (Object.hasOwn(MAINT, req.params.f) ? res.sendFile(MAINT[req.params.f]) : res.status(404).end()));

const page = name => (req, res) => res.sendFile(path.join(PUBLIC, name));

const isBanned = name => !!users[name]?.banned;

function requireUser(req, res, next) {
  const name = req.session.user;
  // banned while logged in: every page leads to the verdict
  if (name && isBanned(name)) {
    if (req.path.startsWith('/api/')) return res.status(403).json({ error: 'banned' });
    return req.session.destroy(() => res.redirect('/banned'));
  }
  // the account may have been deleted since login
  if (name && users[name]) return next();
  req.session.destroy(() => res.redirect('/login'));
}
function requireAdmin(req, res, next) {
  const u = users[req.session.user];
  if (u && u.role === 'admin') return next();
  if (req.path.startsWith('/api/')) return res.status(403).json({ error: 'forbidden' });
  res.redirect('/denied');
}


// ── desktop app: installers live in ./downloads (or on the GitHub release the build workflow publishes) ──
const DL_DIR = process.env.WIRED_DOWNLOADS || path.join(__dirname, 'downloads');
const DL_RELEASE = (process.env.DESKTOP_RELEASE_URL || 'https://github.com/wipeey/wired/releases/latest/download').replace(/\/$/, '');
const DL_FILES = [ // the names electron-builder produces (see electron/package.json)
  { name: 'Wired-win-x64.exe', os: 'win', label: 'Windows installer (64-bit)', ext: '.exe', main: true },
  { name: 'Wired-mac-arm64.dmg', os: 'mac', label: 'macOS — Apple silicon', ext: '.dmg', main: true },
  { name: 'Wired-mac-x64.dmg', os: 'mac', label: 'macOS — Intel', ext: '.dmg' },
  { name: 'Wired-linux-x86_64.AppImage', os: 'linux', label: 'Linux AppImage', ext: '.AppImage', main: true },
  { name: 'Wired-linux-amd64.deb', os: 'linux', label: 'Linux .deb (Debian, Ubuntu)', ext: '.deb' },
];
const inDesktopApp = req => /WiredDesktop\//.test(req.get('user-agent') || ''); // the app has nothing to download
app.get('/downloads', (req, res) => (inDesktopApp(req) ? res.redirect('/') : page('downloads.html')(req, res)));
// does the release really have this file? (checked against GitHub, remembered for ten minutes)
const relCache = new Map();
async function onRelease(name) {
  const hit = relCache.get(name);
  if (hit && Date.now() - hit.at < 600_000) return hit.ok;
  let ok = false;
  try { ok = (await fetch(`${DL_RELEASE}/${name}`, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(5000) })).ok; } catch {}
  relCache.set(name, { ok, at: Date.now() });
  return ok;
}
app.get('/api/downloads', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ files: await Promise.all(DL_FILES.map(async f => {
    // the GitHub release is the source of truth (the repo is public); a local copy in ./downloads is only a fallback
    if (await onRelease(f.name)) return { ...f, size: 0, available: true, url: `${DL_RELEASE}/${f.name}` };
    let size = 0;
    try { size = fs.statSync(path.join(DL_DIR, f.name)).size; } catch {}
    return size ? { ...f, size, available: true, url: `/downloads/files/${f.name}` } : { ...f, size: 0, available: false, url: null };
  })) });
});
// installers, and what the desktop app's updater reads next to them (latest*.yml, blockmaps, the mac zips)
const DL_FILE_RE = /^(latest(-mac|-linux)?\.yml|Wired-[\w.-]+\.(exe|dmg|zip|AppImage|deb)(\.blockmap)?)$/;
app.get('/downloads/files/:name', (req, res) => {
  if (!DL_FILE_RE.test(req.params.name)) return res.status(404).end();
  res.set('Cache-Control', req.params.name.endsWith('.yml') ? 'no-cache' : 'public, max-age=300');
  res.download(path.join(DL_DIR, req.params.name), req.params.name, err => { if (err && !res.headersSent) res.status(404).end(); });
});
app.get('/', (req, res) => res.redirect(req.session.user ? '/chat' : '/login'));
app.get('/login', (req, res) => (req.session.user ? res.redirect('/chat') : page('login.html')(req, res)));
app.get('/denied', page('denied.html'));
app.get('/banned', page('banned.html'));
app.get('/chat', requireUser, page('chat.html'));
app.get('/admin', requireUser, requireAdmin, page('admin.html'));

// brute-force guard: 5 wrong passwords from one address → locked out for 15 minutes
const MAX_FAILS = 5, LOCK_MS = 15 * 60 * 1000;
const fails = new Map(); // ip → { count, until }
setInterval(() => { const now = Date.now(); for (const [ip, f] of fails) if (f.until < now) fails.delete(ip); }, 60_000).unref();

app.post('/login', async (req, res) => {
  const ip = req.ip;
  const f = fails.get(ip);
  if (f && f.count >= MAX_FAILS && f.until > Date.now()) return res.redirect('/denied');

  const { username = '', password = '' } = req.body;
  const u = users[username];
  const ok = u && (await bcrypt.compare(password, u.hash));
  if (!ok) {
    const n = (f && f.until > Date.now() ? f.count : 0) + 1;
    fails.set(ip, { count: n, until: Date.now() + LOCK_MS });
    if (n === MAX_FAILS) console.log(`· ${ip} locked out after ${MAX_FAILS} wrong passwords`);
    // slow down guessing a little
    await new Promise(r => setTimeout(r, 600));
    return res.redirect('/denied');
  }
  fails.delete(ip);
  // the right password, but the wired has cast them out
  if (u.banned) return res.redirect('/banned');
  req.session.regenerate(err => {
    if (err) return res.redirect('/login');
    req.session.user = username;
    res.redirect('/chat?startup'); // chat.html plays the sound and strips the marker
  });
});

app.post('/logout', (req, res) => req.session.destroy(() => res.redirect('/login')));

// how two browsers find each other for a call: ICE_SERVERS (json), and/or our own coturn,
// which hands out TURN credentials valid 12 h (the "TURN REST" scheme: user = expiry:name, pass = HMAC)
app.get('/api/config', requireUser, (req, res) => {
  let iceServers = [];
  try { iceServers = JSON.parse(process.env.ICE_SERVERS || '[]'); } catch {}
  const urls = (process.env.TURN_URLS || '').split(',').map(x => x.trim()).filter(Boolean);
  const stun = urls.filter(u => u.startsWith('stun:'));
  const turn = urls.filter(u => u.startsWith('turn:') || u.startsWith('turns:'));
  if (stun.length) iceServers.push({ urls: stun });
  if (turn.length && process.env.TURN_SECRET) {
    const username = `${Math.floor(Date.now() / 1000) + 12 * 3600}:${req.session.user}`;
    const credential = crypto.createHmac('sha1', process.env.TURN_SECRET).update(username).digest('base64');
    iceServers.push({ urls: turn, username, credential });
  }
  res.json({ iceServers });
});

app.get('/api/me', requireUser, (req, res) => {
  res.json({ username: req.session.user, role: users[req.session.user].role });
});

app.post('/api/me/password', requireUser, async (req, res) => {
  const u = users[req.session.user];
  const { current = '', next = '' } = req.body;
  if (!(await bcrypt.compare(String(current), u.hash))) return res.status(400).json({ error: 'the current password is wrong' });
  if (String(next).length < 4) return res.status(400).json({ error: 'new password: 4 chars minimum' });
  u.hash = bcrypt.hashSync(String(next), 10);
  saveUsers();
  res.json({ ok: true });
});

// a person's "properties" sheet
app.get('/api/profile/:name', requireUser, (req, res) => {
  const name = req.params.name;
  const u = users[name];
  if (!u) return res.status(404).json({ error: 'no such presence' });
  const here = online.has(name);
  res.json({
    name,
    role: u.role,
    created: u.created,
    lastSeen: here ? Date.now() : u.lastSeen || null,
    msgs: u.msgs || 0,
    status: u.status || '',
    state: u.banned ? 'banned' : here ? (isIdle(name) ? 'idle' : 'online') : 'absent',
  });
});

// ── admin api ───────────────────────────────────────────────────────
const listUsers = () =>
  Object.entries(users).map(([name, u]) => ({
    name, role: u.role, created: u.created, online: online.has(name), banned: !!u.banned,
  }));

app.get('/api/users', requireUser, requireAdmin, (req, res) => res.json(listUsers()));

app.post('/api/users', requireUser, requireAdmin, (req, res) => {
  const { username = '', password = '', role = 'user' } = req.body;
  if (!USERNAME_RE.test(username)) return res.status(400).json({ error: 'name: 2-20 chars, a-z 0-9 _ . -' });
  if (users[username]) return res.status(409).json({ error: 'this name already exists in the wired' });
  if (password.length < 4) return res.status(400).json({ error: 'password: 4 chars minimum' });
  users[username] = {
    hash: bcrypt.hashSync(password, 10),
    role: role === 'admin' ? 'admin' : 'user',
    created: Date.now(),
  };
  saveUsers();
  logMod(req.session.user, 'issue', username, users[username].role);
  broadcastRoster();
  res.json(listUsers());
});

app.patch('/api/users/:name', requireUser, requireAdmin, (req, res) => {
  const u = users[req.params.name];
  if (!u) return res.status(404).json({ error: 'no such user' });
  const { password, role, banned } = req.body;
  // a sysop is only touched by the original "admin" account (or by themselves, for password and role)
  const self = req.params.name === req.session.user;
  const guarded = u.role === 'admin' && req.session.user !== 'admin';
  if (guarded && !self && (password !== undefined || role !== undefined))
    return res.status(403).json({ error: 'only the admin account can change a sysop' });
  if (password !== undefined) {
    if (password.length < 4) return res.status(400).json({ error: 'password: 4 chars minimum' });
    u.hash = bcrypt.hashSync(password, 10);
    logMod(req.session.user, 'password', req.params.name);
  }
  if (role !== undefined) {
    const admins = Object.values(users).filter(x => x.role === 'admin').length;
    if (u.role === 'admin' && role !== 'admin' && admins <= 1)
      return res.status(400).json({ error: 'the wired needs at least one admin' });
    if (u.role !== (role === 'admin' ? 'admin' : 'user')) logMod(req.session.user, role === 'admin' ? 'promote' : 'demote', req.params.name);
    u.role = role === 'admin' ? 'admin' : 'user';
    broadcastOnline();
    broadcastRoster();
  }
  if (banned !== undefined) {
    if (req.params.name === req.session.user) return res.status(400).json({ error: 'you cannot banish yourself' });
    // only the original "admin" account may cast out (or bring back) a sysop
    if (u.role === 'admin' && req.session.user !== 'admin')
      return res.status(403).json({ error: 'only the admin account can cast out a sysop' });
    if (u.banned !== !!banned) logMod(req.session.user, banned ? 'ban' : 'unban', req.params.name);
    u.banned = !!banned;
    if (u.banned) {
      // show them the verdict now, then cut every connection they have
      io.in(`user:${req.params.name}`).emit('banned');
      setTimeout(() => io.in(`user:${req.params.name}`).disconnectSockets(true), 300);
    }
    broadcastRoster();
  }
  saveUsers();
  res.json(listUsers());
});

app.delete('/api/users/:name', requireUser, requireAdmin, (req, res) => {
  const name = req.params.name;
  if (!users[name]) return res.status(404).json({ error: 'no such user' });
  if (name === req.session.user) return res.status(400).json({ error: 'you cannot erase yourself' });
  if (users[name].role === 'admin' && req.session.user !== 'admin')
    return res.status(403).json({ error: 'only the admin account can erase a sysop' });
  delete users[name];
  saveUsers();
  logMod(req.session.user, 'erase', name);
  fs.rmSync(avatarFile(name), { force: true });
  for (const k of [...dms.keys()]) if (k.split('\u0000').includes(name)) dms.delete(k);
  // cut their live connections
  io.in(`user:${name}`).disconnectSockets(true);
  broadcastRoster();
  res.json(listUsers());
});

// ── message of the day (set by admins, scrolls on everyone's screen) ──
const MOTD_FILE = path.join(DATA_DIR, 'motd.json');
const MOTD_MAX = 64;
let motd = { text: '' };
try { motd = JSON.parse(fs.readFileSync(MOTD_FILE, 'utf8')); } catch {}

app.get('/api/motd', requireUser, (req, res) => res.json(motd));
app.post('/api/motd', requireUser, requireAdmin, (req, res) => {
  const text = String(req.body.text ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if ([...text].length > MOTD_MAX) return res.status(400).json({ error: `motd: ${MOTD_MAX} characters max` });
  motd = { text, by: req.session.user, at: Date.now() };
  logMod(req.session.user, 'motd', '', text || '(cleared)');
  fs.writeFileSync(MOTD_FILE, JSON.stringify(motd, null, 2));
  io.emit('motd', { text: motd.text });
  res.json(motd);
});

// ── profile pictures (resized in the browser to 256×256, kept as small files) ──
const AVATAR_DIR = path.join(DATA_DIR, 'avatars');
fs.mkdirSync(AVATAR_DIR, { recursive: true });
const AV_TYPES = { 'image/png': [0x89, 0x50, 0x4e, 0x47], 'image/webp': [0x52, 0x49, 0x46, 0x46], 'image/jpeg': [0xff, 0xd8, 0xff] };
const avatarFile = name => path.join(AVATAR_DIR, `${name}.img`);

app.post('/api/me/avatar', requireUser, (req, res) => {
  const name = req.session.user;
  const m = String(req.body.image || '').match(/^data:(image\/(?:png|webp|jpeg));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return res.status(400).json({ error: 'not a picture' });
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 400_000) return res.status(400).json({ error: 'picture too heavy' });
  if (!AV_TYPES[m[1]].every((b, i) => buf[i] === b)) return res.status(400).json({ error: 'not a picture' });
  fs.writeFileSync(avatarFile(name), buf);
  users[name].av = { v: Date.now(), type: m[1] };
  saveUsers();
  broadcastRoster();
  res.json({ ok: true });
});
app.delete('/api/me/avatar', requireUser, (req, res) => {
  const name = req.session.user;
  fs.rmSync(avatarFile(name), { force: true });
  delete users[name].av;
  saveUsers();
  broadcastRoster();
  res.json({ ok: true });
});
app.get('/avatars/:name', requireUser, (req, res) => {
  const u = users[req.params.name];
  if (!u?.av) return res.status(404).end();
  res.set('Content-Type', u.av.type).set('Cache-Control', 'private, max-age=604800');
  res.sendFile(avatarFile(req.params.name));
});

// ── pictures in the chat: compressed in the browser, capped here so the disk never fills ──
const UP_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UP_DIR, { recursive: true });
const UP_MAX_BYTES = 10_000_000;    // one picture
const UP_MAX_GIF = 10_000_000;      // an animated gif can't be recompressed without losing its motion
const UP_TOTAL_BYTES = 600_000_000; // all of them together (oldest go first)
const UP_TOTAL_FILES = 300;
const UP_TYPES = { 'image/webp': 'webp', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif' };
const UP_MAGIC = { webp: [0x52, 0x49, 0x46, 0x46], png: [0x89, 0x50, 0x4e, 0x47], jpg: [0xff, 0xd8, 0xff], gif: [0x47, 0x49, 0x46, 0x38] };
const uploads = new Map(); // id → { by, ext } (who may post it)
const lastUpload = new Map(); // name → time
// keep the folder under its caps: oldest pictures go first
function pruneUploads() {
  const files = fs.readdirSync(UP_DIR).map(f => {
    const st = fs.statSync(path.join(UP_DIR, f));
    return { f, size: st.size, t: st.mtimeMs };
  }).sort((a, b) => a.t - b.t);
  let total = files.reduce((n, x) => n + x.size, 0);
  while (files.length && (files.length > UP_TOTAL_FILES || total > UP_TOTAL_BYTES)) {
    const old = files.shift();
    total -= old.size;
    fs.rmSync(path.join(UP_DIR, old.f), { force: true });
    uploads.delete(old.f.split('.')[0]);
  }
}
pruneUploads();

app.post('/api/upload', requireUser, (req, res) => {
  const name = req.session.user;
  if (Date.now() - (lastUpload.get(name) || 0) < 3000) return res.status(429).json({ error: 'one picture every 3 seconds' });
  const m = String(req.body.image || '').match(/^data:(image\/(?:webp|png|jpeg|gif));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return res.status(400).json({ error: 'not a picture' });
  const ext = UP_TYPES[m[1]];
  const buf = Buffer.from(m[2], 'base64');
  if (ext === 'gif' ? buf.length > UP_MAX_GIF : buf.length > UP_MAX_BYTES)
    return res.status(413).json({ error: ext === 'gif' ? 'gif too heavy (10 MB max)' : 'picture too heavy (10 MB max)' });
  if (!UP_MAGIC[ext].every((b, i) => buf[i] === b)) return res.status(400).json({ error: 'not a picture' });
  const id = crypto.randomUUID();
  fs.writeFileSync(path.join(UP_DIR, `${id}.${ext}`), buf);
  uploads.set(id, { by: name, ext });
  lastUpload.set(name, Date.now());
  pruneUploads();
  res.json({ id });
});
app.get('/uploads/:id', requireUser, (req, res) => {
  const id = req.params.id;
  if (!/^[0-9a-f-]{36}$/.test(id)) return res.status(404).end();
  const f = fs.readdirSync(UP_DIR).find(x => x.startsWith(id + '.'));
  if (!f) return res.status(404).end(); // pruned
  res.set('Cache-Control', 'private, max-age=604800').set('X-Content-Type-Options', 'nosniff')
    .set('Content-Security-Policy', "default-src 'none'; sandbox");
  res.sendFile(path.join(UP_DIR, f));
});
// ── gifs: searched on giphy for the chat's GIF box. Giphy wants an api key (free, from developers.giphy.com):
// set GIPHY_API_KEY. Only ids travel to the browser; the thumbnails come through here too, so giphy never
// sees who is browsing, and the link a gif is sent as is built from its id.
const gifCache = new Map();  // search → { at, gifs }
const lastGif = new Map();   // name → time
const gifThumbs = new Map(); // id → { type, buf }
const GIF_ID = /^[A-Za-z0-9]{5,40}$/;
let giphyPausedUntil = 0; // set when giphy says the key has used up its requests (the free key allows ~100 an hour)
app.get('/api/gifs', requireUser, async (req, res) => {
  const key = process.env.GIPHY_API_KEY;
  if (!key) return res.status(503).json({ error: 'gif search is not set up: the server needs a GIPHY_API_KEY' });
  const name = req.session.user;
  if (Date.now() - (lastGif.get(name) || 0) < 500) return res.status(429).json({ error: 'one search at a time', wait: true });
  lastGif.set(name, Date.now());
  const q = String(req.query.q || '').trim().slice(0, 60).toLowerCase();
  const hit = gifCache.get(q);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return res.json({ gifs: hit.gifs });
  const limited = () => res.status(429).json({ error: `giphy rate limit reached — try again in ${Math.max(1, Math.ceil((giphyPausedUntil - Date.now()) / 60000))} min`, limited: true });
  if (Date.now() < giphyPausedUntil) return limited();
  try {
    const p = new URLSearchParams({ api_key: key, limit: '24', rating: 'pg-13', bundle: 'messaging_non_clips' });
    if (q) p.set('q', q);
    const r = await fetch(`https://api.giphy.com/v1/gifs/${q ? 'search' : 'trending'}?${p}`, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8000) });
    if (r.status === 429) { giphyPausedUntil = Date.now() + 5 * 60 * 1000; console.warn('[gifs] giphy rate limit reached'); return limited(); }
    if (!r.ok) throw new Error(`giphy answered ${r.status}`);
    const d = await r.json();
    const gifs = (d.data || []).filter(g => GIF_ID.test(g.id || '')).map(g => ({ id: g.id, alt: String(g.title || '').slice(0, 120) }));
    gifCache.set(q, { at: Date.now(), gifs });
    if (gifCache.size > 100) gifCache.delete(gifCache.keys().next().value);
    res.json({ gifs });
  } catch (e) {
    console.warn('[gifs]', e.message);
    res.status(502).json({ error: 'giphy did not answer' });
  }
});
app.get('/api/gif-thumb', requireUser, async (req, res) => {
  const id = String(req.query.id || '');
  if (!GIF_ID.test(id)) return res.status(400).end();
  try {
    let t = gifThumbs.get(id);
    if (!t) {
      const r = await fetch(`https://i.giphy.com/media/${id}/200w.webp`, { headers: { 'user-agent': UA }, redirect: 'error', signal: AbortSignal.timeout(8000) });
      const type = String(r.headers.get('content-type') || '').split(';')[0];
      if (!r.ok || !/^image\/(webp|gif)$/.test(type) || +r.headers.get('content-length') > 3_000_000) return res.status(502).end();
      t = { type, buf: Buffer.from(await r.arrayBuffer()) };
      if (t.buf.length > 3_000_000) return res.status(502).end();
      gifThumbs.set(id, t);
      if (gifThumbs.size > 300) gifThumbs.delete(gifThumbs.keys().next().value);
    }
    res.set('Content-Type', t.type).set('Cache-Control', 'private, max-age=86400').set('X-Content-Type-Options', 'nosniff').send(t.buf);
  } catch {
    res.status(502).end();
  }
});

// a picture may only be posted by whoever uploaded it
const myUpload = (id, name) => (typeof id === 'string' && uploads.get(id)?.by === name ? id : null);

// ── pictures from links: the server fetches them and re-hosts them like an upload, so a link's host never
// sees who is reading (no IPs, no tracking pixels), and a picture can't be swapped after it was posted.
// The fetch is boxed in: public addresses only (checked on the address actually connected to, so DNS tricks
// can't reach the server's own network or the cloud metadata), ports 80/443, png/jpeg/gif/webp checked on
// their bytes (never svg: it can carry scripts), a size cap, a deadline, a few redirects, sane dimensions.
const LINK_MAX_BYTES = 10_000_000;
const LINK_MAX_SIDE = 10_000, LINK_MAX_PIXELS = 50_000_000; // a tiny file can still decode to gigabytes
const LINK_TRIES = 2;                                        // urls looked at per message
// two lists: node checks an ipv4 address against ipv6 rules too (as ::ffff:a.b.c.d), so one list would let
// the ipv4-mapped rule below block every ipv4 address
const NOT_PUBLIC_V4 = new net.BlockList(), NOT_PUBLIC_V6 = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]])
  NOT_PUBLIC_V4.addSubnet(a, p, 'ipv4');
// ipv4-mapped, 6to4, nat64 and the rest embed an ipv4 address: refused whole rather than unpacked
for (const [a, p] of [['::', 96], ['::1', 128], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['100::', 64], ['2001:db8::', 32], ['2002::', 16],
  ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]])
  NOT_PUBLIC_V6.addSubnet(a, p, 'ipv6');
const isPublicIp = ip => {
  const v = net.isIP(ip);
  if (v === 4) return !NOT_PUBLIC_V4.check(ip, 'ipv4');
  if (v === 6) return !NOT_PUBLIC_V6.check(ip, 'ipv6');
  return false;
};
// dns for the picture fetcher: every address a name gives must be public (one private address and it's refused)
function publicLookup(hostname, opts, cb) {
  dns.lookup(hostname, { all: true }, (err, addrs) => {
    if (err) return cb(err);
    if (!addrs.length || !addrs.every(a => isPublicIp(a.address))) return cb(new Error('not a public address'));
    if (opts?.all) return cb(null, addrs);
    cb(null, addrs[0].address, addrs[0].family);
  });
}
// width × height from the file's own header, or null if it can't be read (then it's refused)
function imageSize(b, ext) {
  try {
    if (ext === 'png') return b.toString('latin1', 12, 16) === 'IHDR' ? { w: b.readUInt32BE(16), h: b.readUInt32BE(20) } : null;
    if (ext === 'gif') return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
    if (ext === 'webp') {
      if (b.toString('latin1', 8, 12) !== 'WEBP') return null;
      const kind = b.toString('latin1', 12, 16);
      if (kind === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
      if (kind === 'VP8L') { const x = b.readUInt32LE(21); return { w: (x & 0x3fff) + 1, h: ((x >>> 14) & 0x3fff) + 1 }; }
      if (kind === 'VP8X') return { w: b.readUIntLE(24, 3) + 1, h: b.readUIntLE(27, 3) + 1 };
      return null;
    }
    if (ext === 'jpg') {
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) return null;
        const mk = b[i + 1];
        if (mk === 0xff) { i++; continue; }
        if (mk === 0x01 || (mk >= 0xd0 && mk <= 0xd9)) { i += 2; continue; }
        if (mk >= 0xc0 && mk <= 0xcf && mk !== 0xc4 && mk !== 0xc8 && mk !== 0xcc) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
        i += 2 + b.readUInt16BE(i + 2);
      }
    }
  } catch {}
  return null;
}
const LINK_PAGE_BYTES = 512_000; // a page's head is all a preview needs: the rest isn't read
// GET a public url, boxed in (see above). `types`: the content types wanted; a page (text/html) is read only
// up to LINK_PAGE_BYTES, a picture must fit in `max` whole. → { buf, type, url } (url: after redirects)
function safeGet(href, { types, max = LINK_MAX_BYTES, accept = '*/*' }, redirects = 3) {
  return new Promise((ok, ko) => {
    let u;
    try { u = new URL(href); } catch { return ko(new Error('bad url')); }
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return ko(new Error('bad url'));
    if (u.port && u.port !== '80' && u.port !== '443') return ko(new Error('port not allowed'));
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && !isPublicIp(host)) return ko(new Error('not a public address')); // a literal ip skips dns
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.get(u, {
      lookup: publicLookup, agent: false,
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; WIRED-preview)', accept, 'accept-language': 'fr,en;q=0.8' },
    }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (!redirects) return ko(new Error('too many redirects'));
        let next;
        try { next = new URL(res.headers.location, u).href; } catch { return ko(new Error('bad redirect')); }
        return safeGet(next, { types, max, accept }, redirects - 1).then(ok, ko);
      }
      const type = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      const page = type === 'text/html';
      if (res.statusCode !== 200 || !types.includes(type) || (!page && +res.headers['content-length'] > max)) { res.destroy(); return ko(new Error('unwanted')); }
      const cap = page ? LINK_PAGE_BYTES : max;
      const chunks = [];
      let n = 0, done = false;
      const finish = () => { if (!done) { done = true; ok({ buf: Buffer.concat(chunks), type, url: u.href }); } };
      res.on('data', c => {
        if (done) return;
        n += c.length;
        if (n <= cap) return chunks.push(c);
        if (!page) { done = true; res.destroy(); return ko(new Error('too heavy')); }
        chunks.push(c.subarray(0, c.length - (n - cap)));
        res.destroy();
        finish();
      });
      res.on('end', finish);
      res.on('error', e => (done ? null : ko(e)));
    });
    const deadline = setTimeout(() => req.destroy(new Error('too slow')), 10_000);
    req.on('close', () => clearTimeout(deadline));
    req.on('error', ko);
  });
}
const PIC_TYPES = Object.keys(UP_TYPES);
const PIC_ACCEPT = 'image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.1';
// a fetched picture, checked (its bytes, its dimensions) and saved like an upload → its id, or null
function keepPicture({ buf, type }, by) {
  const ext = UP_TYPES[type];
  if (!ext || !UP_MAGIC[ext].every((x, i) => buf[i] === x)) return null;
  const size = imageSize(buf, ext);
  if (!size || !size.w || !size.h || size.w > LINK_MAX_SIDE || size.h > LINK_MAX_SIDE || size.w * size.h > LINK_MAX_PIXELS) return null;
  const id = crypto.randomUUID();
  fs.writeFileSync(path.join(UP_DIR, `${id}.${ext}`), buf);
  uploads.set(id, { by, ext });
  pruneUploads();
  return id;
}
// a page's card: its title, description, site and picture, from its open graph tags (or its <title>)
const oneLine = (t, max) => [...unent(String(t || '')).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, max).join('');
async function previewOf(buf, pageUrl, by) {
  const html = buf.toString(/charset=["']?(iso-8859-1|windows-1252|latin1)/i.test(buf.toString('latin1', 0, 4096)) ? 'latin1' : 'utf8');
  const head = html.slice(0, html.search(/<\/head>/i) + 1 || undefined);
  const meta = {};
  for (const tag of head.match(/<meta\b[^>]*>/gi) || []) {
    const attr = k => (tag.match(new RegExp(`\\b${k}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')) || []).slice(2).find(x => x !== undefined);
    const key = (attr('property') || attr('name') || '').toLowerCase();
    const content = attr('content');
    if (key && content !== undefined && !(key in meta)) meta[key] = content;
  }
  const title = oneLine(meta['og:title'] || meta['twitter:title'] || (head.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1], 160);
  if (!title) return null;
  const p = {
    title,
    desc: oneLine(meta['og:description'] || meta['twitter:description'] || meta.description, 280),
    site: oneLine(meta['og:site_name'], 60) || new URL(pageUrl).hostname.replace(/^www\./, ''),
  };
  const imgUrl = meta['og:image'] || meta['og:image:url'] || meta['twitter:image'];
  if (imgUrl) {
    try {
      const pic = await safeGet(new URL(unent(imgUrl), pageUrl).href, { types: PIC_TYPES, max: 2_000_000, accept: PIC_ACCEPT });
      p.img = keepPicture(pic, by) || undefined;
    } catch {}
  }
  return p;
}
// links in a message, as the chat shows them (trailing punctuation isn't part of a link)
const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/gi;
const trimUrl = x => { x = x.replace(/[.,;:!?'"]+$/, ''); return x.endsWith(')') && !x.includes('(') ? x.slice(0, -1) : x; };
const linksIn = text => [...text.matchAll(URL_RE)].map(m => trimUrl(m[0]));
const linkBusy = new Set(); // one link fetch at a time per person
// the big sites bury their tags under megabytes of script: their oembed (a small official summary) is asked instead
const OEMBED = [
  [/(^|\.)(youtube\.com|youtu\.be)$/, u => `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(u)}`],
  [/(^|\.)soundcloud\.com$/, u => `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(u)}`],
  [/^open\.spotify\.com$/, u => `https://open.spotify.com/oembed?url=${encodeURIComponent(u)}`],
  [/(^|\.)vimeo\.com$/, u => `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(u)}`],
  [/(^|\.)(dailymotion\.com|dai\.ly)$/, u => `https://www.dailymotion.com/services/oembed?format=json&url=${encodeURIComponent(u)}`],
];
async function oembedPreview(link, by) {
  let host;
  try { host = new URL(link).hostname.toLowerCase(); } catch { return null; }
  const hit = OEMBED.find(([re]) => re.test(host));
  if (!hit) return null;
  const got = await safeGet(hit[1](link), { types: ['application/json', 'text/json', 'text/javascript'], max: 200_000, accept: 'application/json' });
  const o = JSON.parse(got.buf.toString('utf8'));
  const title = oneLine(o.title, 160);
  if (!title) return null;
  const p = { title, desc: oneLine(o.author_name, 120), site: oneLine(o.provider_name, 60) || host.replace(/^www\./, '') };
  if (typeof o.thumbnail_url === 'string') {
    try { p.img = keepPicture(await safeGet(o.thumbnail_url, { types: PIC_TYPES, max: 2_000_000, accept: PIC_ACCEPT }), by) || undefined; } catch {}
  }
  return p;
}

// what a message's links become: the first picture shows under it (and its link hides), the first page gets a card
async function linkExtras(msg, by, emit) {
  if (linkBusy.has(by)) return;
  const links = linksIn(msg.text).slice(0, LINK_TRIES);
  if (!links.length) return;
  linkBusy.add(by);
  try {
    for (const link of links) {
      if (msg.img && msg.preview) break;
      try {
        if (!msg.preview) {
          const o = await oembedPreview(link, by).catch(() => null);
          if (o) { msg.preview = { url: link, ...o }; emit({ id: msg.id, preview: msg.preview }); continue; }
        }
        const got = await safeGet(link, { types: msg.img ? ['text/html'] : [...PIC_TYPES, 'text/html'], accept: `text/html,${PIC_ACCEPT}` });
        if (got.type === 'text/html') {
          if (msg.preview) continue;
          const p = await previewOf(got.buf, got.url, by);
          if (!p) continue;
          msg.preview = { url: link, ...p }; // the message object kept in history / the dm list gets it too
          emit({ id: msg.id, preview: msg.preview });
        } else {
          const id = keepPicture(got, by);
          if (!id) continue;
          msg.img = id;
          msg.imgLink = link; // the link it came from: shown as the picture, not as a link anymore
          emit({ id: msg.id, img: id, link });
        }
      } catch {}
    }
  } finally {
    linkBusy.delete(by);
  }
}

// ── smileys: the names the chat knows (:ange: …), from the files in public/smileys ──
const SMILEYS = new Set(fs.readdirSync(path.join(PUBLIC, 'smileys')).map(f => f.replace(/\.[a-z]+$/, '')));
const MAX_REACTIONS = 24; // different smileys on one message
// a reply quotes a short piece of what it answers (kept with the reply: the original may go)
const quoteOf = r => ({ id: r.id, from: r.anon ? 'Anonymous' : r.from, text: [...(r.text || (r.img ? '[picture]' : ''))].slice(0, 90).join('') });

app.get('/api/modlog', requireUser, requireAdmin, (req, res) => res.json(modlog.slice(-100).reverse()));

// ── direct messages (kept in memory, like the public chat; delivered on return if absent) ──
const DM_HISTORY = 200;
const dms = new Map(); // "a\u0000b" (names sorted) → [message]
const dmKey = (a, b) => [a, b].sort().join('\u0000');
const dmReads = new Map(); // "reader\u0000sender" → time up to which the reader has seen the sender's DMs
const dmsOf = name => [...dms.entries()].filter(([k]) => k.split('\u0000').includes(name)).flatMap(([, list]) => list);

// ── live chat ───────────────────────────────────────────────────────
const online = new Map(); // username → number of open sockets
const socketsOf = new Map(); // username → Set(socket)
const history = [];
// idle = every open tab of theirs has been still for a while
const isIdle = n => [...(socketsOf.get(n) || [])].every(s => s.data.idle);

function onlineList() {
  return [...online.keys()]
    .filter(n => users[n])
    .map(n => ({ name: n, role: users[n].role, idle: isIdle(n), status: users[n].status || '' }))
    .sort((a, b) => (a.role === b.role ? a.name.localeCompare(b.name) : a.role === 'admin' ? -1 : 1));
}
const broadcastOnline = () => io.emit('online', onlineList());
const roster = () =>
  Object.entries(users)
    .map(([name, u]) => ({ name, role: u.role, banned: !!u.banned, av: u.av?.v || 0 }))
    .sort((a, b) => a.name.localeCompare(b.name));
const broadcastRoster = () => io.emit('roster', roster());
// what one viewer may see of a message: the true author of an anonymous one stays with the sysops
function viewOf(msg, viewer) {
  if (!msg.anon) return msg;
  const { realFrom, ...rest } = msg;
  if (users[viewer]?.role === 'admin') rest.realFrom = realFrom;
  if (viewer === realFrom) rest.mine = true;
  return rest;
}
function push(msg) {
  history.push(msg);
  if (history.length > HISTORY) history.shift();
  if (!msg.anon) return io.emit('message', msg);
  for (const s of io.sockets.sockets.values()) s.emit('message', viewOf(msg, s.data.name));
}

// ── minigames (chess, hangman, impostor, poker): see games/manager.js ──
const minigames = require('./games/manager')({ io, push, users, isBanned, clean, online });

// ── cinema: the film is streamed to the people at the (single) cinema table; see games/cinema.js ──
const cinema = require('./games/cinema').http;
let lastCinemaLoad = 0;
function cinemaGate(req, res, hostOnly) {
  const g = minigames.cinemaTable();
  const name = req.session.user;
  if (!g || !minigames.isMember(name, g)) { res.status(403).json({ error: 'you are not at the cinema table' }); return null; }
  if (hostOnly && g.host !== name) { res.status(403).json({ error: 'only the host picks the film' }); return null; }
  return g;
}
// (ffmpeg, running on this machine, reads the film through the same route with the film's secret key instead of a session)
app.get('/cinema/stream', (req, res, next) => (cinema.keyOk(req.query.k) ? cinema.stream(req, res) : next()), requireUser, (req, res) => { if (cinemaGate(req, res)) cinema.stream(req, res); });
app.get('/cinema/compat', requireUser, (req, res) => { if (cinemaGate(req, res)) cinema.compat(req, res); });
app.get('/cinema/sub/:id.vtt', requireUser, (req, res) => {
  if (!cinemaGate(req, res)) return;
  const vtt = cinema.sub(req.params.id);
  if (!vtt) return res.status(404).end();
  res.type('text/vtt; charset=utf-8').set('Cache-Control', 'no-store').send(vtt);
});
const rawBody = limit => express.raw({ type: () => true, limit });
function cinemaLoad(req, res, input) {
  if (!cinemaGate(req, res, true)) return;
  if (Date.now() - lastCinemaLoad < 5000) return res.status(429).json({ error: 'slow down' });
  lastCinemaLoad = Date.now();
  try { cinema.load(input, req.session.user); res.json({ ok: true }); }
  catch (e) { res.status(400).json({ error: e.message }); }
}
app.post('/api/cinema/torrent', requireUser, rawBody('8mb'), (req, res) => {
  const b = req.body;
  if (!Buffer.isBuffer(b) || b.length < 20 || b[0] !== 0x64) return res.status(400).json({ error: 'that is not a .torrent file' });
  cinemaLoad(req, res, b);
});
app.post('/api/cinema/magnet', requireUser, (req, res) => {
  const m = String(req.body?.magnet || '').trim();
  if (!/^magnet:\?xt=urn:btih:[a-z0-9]{32,40}/i.test(m) || m.length > 4000) return res.status(400).json({ error: 'that is not a magnet link' });
  cinemaLoad(req, res, m);
});
app.post('/api/cinema/sub', requireUser, rawBody('3mb'), (req, res) => {
  if (!cinemaGate(req, res)) return;
  try { res.json({ id: cinema.addSub(req.session.user, String(req.query.name || ''), req.body, String(req.query.label || '')) }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

// ── polls: one at a time, opened by a sysop, voted live ──
let poll = null; // { id, q, options: [{ text, votes: Set(name) }], by, open }
function pollFor(viewer) {
  if (!poll) return null;
  return {
    id: poll.id, q: poll.q, by: poll.by, open: poll.open,
    options: poll.options.map(o => ({ text: o.text, n: o.votes.size })),
    mine: poll.options.findIndex(o => o.votes.has(viewer)),
  };
}
const sendPoll = () => { for (const s of io.sockets.sockets.values()) s.emit('poll', pollFor(s.data.name)); };

io.engine.use(sessionMiddleware);
io.use((socket, next) => {
  const name = socket.request.session?.user;
  if (name && isBanned(name)) return next(new Error('banned'));
  if (name && users[name]) return next();
  next(new Error('unauthorized'));
});

// ── calls: group voice rooms (WebRTC mesh: everyone connects to everyone; the server only relays) ──
const RING_TIMEOUT = 30_000;
const calls = new Map(); // callId → { id, members: Map(socketId → { socket, name }), invited: Map(name → { by, timer }) }
const inCall = new Map(); // username → callId (member or ringing)

const roomState = c => ({
  callId: c.id,
  members: [...c.members.values()].map(m => ({ sid: m.socket.id, name: m.name, mute: m.mute || '' })), // mute: '' | 'mic' | 'deaf'
  invited: [...c.invited.keys()],
});
function tellRoom(c, ev, data, except) {
  for (const m of c.members.values()) if (m.socket !== except) m.socket.emit(ev, data);
}
function endCall(c, reason) {
  if (!calls.has(c.id)) return;
  calls.delete(c.id);
  for (const [name, inv] of c.invited) { clearTimeout(inv.timer); inCall.delete(name); io.to(`user:${name}`).emit('call:ended', { callId: c.id, reason }); }
  for (const m of c.members.values()) { inCall.delete(m.name); m.socket.emit('call:ended', { callId: c.id, reason }); }
}
// a room with nobody to talk to closes
function settle(c, reason) {
  if (c.channel) { tellRoom(c, 'call:state', roomState(c)); return channelChanged(c); } // a voice channel outlives its callers
  if (c.members.size + c.invited.size < 2 || c.members.size === 0) endCall(c, reason);
  else tellRoom(c, 'call:state', roomState(c));
}
function uninvite(c, name, reason) {
  const inv = c.invited.get(name);
  if (!inv) return;
  clearTimeout(inv.timer);
  c.invited.delete(name);
  inCall.delete(name);
  io.to(`user:${name}`).emit('call:ended', { callId: c.id, reason });
  tellRoom(c, 'call:notice', { name, reason });
  settle(c, reason);
}
function leaveCall(socket, reason = 'left') {
  for (const c of calls.values()) {
    const m = c.members.get(socket.id);
    if (!m) continue;
    c.members.delete(socket.id);
    c.sharing?.delete(socket.id);
    c.cams?.delete(socket.id);
    inCall.delete(m.name);
    tellRoom(c, 'call:peer-left', { sid: socket.id, name: m.name, reason });
    settle(c, 'call ended');
  }
}

// ── voice channels: named, persistent rooms anyone can open (optionally with a password) and drop into ──
// A channel is a call room that does not close when it empties; its owner (or an admin) closes it.
const channels = new Map(); // id → { id, name, owner, pw: {salt, hash} | null, callId, emptySince }
const CHANNEL_MAX = 40, CHANNELS_PER_USER = 3, CHANNEL_EMPTY_MS = 2 * 3_600_000;
const vcTries = new Map(); // `${name}:${id}` → [times of wrong passwords]
const lastChannel = new Map();
const channelInfo = ch => {
  const c = calls.get(ch.callId);
  const status = {};
  if (c) for (const m of c.members.values()) if (m.mute) status[m.name] = m.mute;
  return { id: ch.id, name: ch.name, owner: ch.owner, locked: !!ch.pw, members: c ? [...new Set([...c.members.values()].map(m => m.name))] : [], status };
};
function channelChanged(c) {
  const ch = channels.get(c.channel);
  if (!ch) return;
  ch.emptySince = c.members.size ? 0 : (ch.emptySince || Date.now());
  io.emit('vc:info', channelInfo(ch));
}
function closeChannel(ch, reason) {
  channels.delete(ch.id);
  const c = calls.get(ch.callId);
  if (c) { c.channel = null; endCall(c, reason); }
  io.emit('vc:info', { id: ch.id, closed: true });
}
setInterval(() => {
  for (const ch of [...channels.values()]) if (ch.emptySince && Date.now() - ch.emptySince > CHANNEL_EMPTY_MS) closeChannel(ch, 'channel closed: nobody was there');
}, 60_000).unref();

// ── jams: shared listening rooms (youtube, soundcloud, bandcamp, spotify) ──
const JAM_QUEUE_MAX = 200;
const JAM_LIST_MAX = 100; // tracks taken from one album / playlist link
const jams = new Map();   // jamId → { id, name, host, mode: 'host'|'all', sockets: Map(socketId → name), queue, current, startedAt, paused, pausedAt }
const jamOf = new Map();  // socketId → jamId

// an honest, non-browser user-agent: a fake Firefox one makes bandcamp answer a bot "Client Challenge" (the request does not look like a browser's)
const UA = 'Mozilla/5.0 (X11; Linux x86_64) WIRED-jam';
const UA_BROWSER = 'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0'; // only a second chance
const unent = t => t.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&#x27;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
async function getJSON(url) {
  const r = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`the link answered ${r.status}`);
  return r.json();
}
async function getText(url, headers = {}, max = 800_000) {
  // redirects are followed by hand with a little cookie jar: bandcamp answers a first visit with "301 to the
  // same address + a cookie", and a fetch that forgets cookies loops on it until it gives up
  const jar = new Map();
  if (headers.cookie) for (const c of String(headers.cookie).split(/;\s*/)) { const i = c.indexOf('='); if (i > 0) jar.set(c.slice(0, i), c.slice(i + 1)); }
  let u = url;
  for (let hop = 0; hop < 8; hop++) {
    const r = await fetch(u, {
      headers: { 'user-agent': UA, 'accept-language': 'en', ...headers, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') },
      redirect: 'manual', signal: AbortSignal.timeout(10000),
    });
    for (const c of r.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1)); }
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { u = new URL(r.headers.get('location'), u).href; continue; }
    if (!r.ok) throw new Error(`the link answered ${r.status}`);
    return (await r.text()).slice(0, max);
  }
  throw new Error('the link redirects too many times');
}
// find every object under `key` anywhere in a parsed json tree
function findAll(o, key, out = []) {
  if (!o || typeof o !== 'object') return out;
  if (Object.prototype.hasOwnProperty.call(o, key)) out.push(o[key]);
  for (const k in o) if (k !== key) findAll(o[k], key, out);
  return out;
}
// what a bandcamp page that is not a release page looks like, for the error (a block page, a login wall…)
function bcWhy(html) {
  const title = unent((html.match(/<title>([^<]*)<\/title>/i) || [])[1] || '').trim().slice(0, 60);
  console.warn(`! bandcamp page unreadable: ${html.length} bytes, title "${title}"`);
  if (/challenge|just a moment|attention required/i.test(title)) {
    return 'bandcamp blocks this server with a bot check. Paste the embed address instead: on the track or album page, Share / Embed → copy the https://bandcamp.com/EmbeddedPlayer/… link';
  }
  return `bandcamp did not give that page away (it answered: “${title || 'an empty page'}”)`;
}
async function bcPage(url) {
  const html = await getText(url, {}, 4_000_000);
  if (/data-tralbum=|bc-page-properties/.test(html)) return html;
  try { return await getText(url, { 'user-agent': UA_BROWSER }, 4_000_000); } catch { return html; }
}
const BC_EMBED = id => `https://bandcamp.com/EmbeddedPlayer/track=${id}/size=small/bgcol=0b1020/linkcol=49d2ff/transparent=true/`;
// a bandcamp page's own data: every track with its title and the stream its page plays from
function bcData(html, pageUrl) {
  const raw = (html.match(/data-tralbum=(?:"([^"]*)"|'([^']*)')/) || []).slice(1).find(Boolean);
  if (!raw) return null;
  let al;
  try { al = JSON.parse(unent(raw)); } catch { return null; }
  const origin = new URL(pageUrl).origin;
  const tracks = (al.trackinfo || []).filter(t => t.track_id).map(t => ({
    trackId: t.track_id,
    title: t.title,
    stream: t.file?.['mp3-128'] || null,
    page: t.title_link ? new URL(t.title_link, origin).href : pageUrl,
  }));
  return { name: al.current?.title, artist: al.artist, url: al.url ? new URL(al.url, origin).href : pageUrl, tracks };
}
const bcTrack = (d, t, host) => ({
  uid: crypto.randomUUID(), provider: 'bandcamp', url: t.page, page: t.page, trackId: t.trackId,
  title: t.title, artist: d.artist || host.split('.')[0], stream: t.stream, streamAt: Date.now(), embed: BC_EMBED(t.trackId),
});
// bandcamp streams are signed and expire: fetch a fresh one when a track is about to play
async function freshen(t) {
  if (t?.provider !== 'bandcamp' || !t.page || Date.now() - (t.streamAt || 0) < 20 * 60 * 1000) return;
  try {
    const d = bcData(await bcPage(t.page), t.page);
    const f = d?.tracks.find(x => x.trackId === t.trackId) || d?.tracks[0];
    if (f?.stream) { t.stream = f.stream; t.streamAt = Date.now(); }
  } catch {}
}

// albums and playlists → many tracks (returns null when the link is a single track)
async function resolveList(u, host) {
  const uid = () => crypto.randomUUID();
  // youtube playlist (or a video played inside one)
  const list = u.searchParams.get('list');
  if ((host === 'youtube.com' || host === 'music.youtube.com') && list && /^[\w-]+$/.test(list) && !list.startsWith('RD')) {
    // youtube pages are heavy (~1 MB) and the data sits near the end
    const html = await getText(`https://www.youtube.com/playlist?list=${list}&hl=en`, { cookie: 'SOCS=CAI; CONSENT=YES+cb' }, 4_000_000);
    const m = html.match(/var ytInitialData = (\{.*?\});<\/script>/s);
    if (!m) throw new Error('youtube did not give that playlist away (private?)');
    const data = JSON.parse(m[1]);
    const name = findAll(data, 'playlistMetadataRenderer')[0]?.title || 'playlist';
    const yt = (id, title, artist) => ({ uid: uid(), provider: 'youtube', id, url: `https://www.youtube.com/watch?v=${id}`, title: title || 'untitled', artist: artist || '' });
    // the older page format…
    const old = findAll(data, 'playlistVideoRenderer')
      .filter(v => v.videoId && v.isPlayable !== false)
      .map(v => yt(v.videoId, v.title?.runs?.[0]?.text || v.title?.simpleText, v.shortBylineText?.runs?.[0]?.text));
    // …and the newer one (lockups), where the channel is the first line of metadata
    const now = findAll(data, 'lockupViewModel')
      .filter(l => l.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO' && /^[\w-]{11}$/.test(l.contentId || ''))
      .map(l => {
        const md = l.metadata?.lockupMetadataViewModel;
        return yt(l.contentId, md?.title?.content, findAll(md?.metadata, 'content').find(c => typeof c === 'string'));
      });
    const seen = new Set();
    const tracks = [...old, ...now].filter(t => !seen.has(t.id) && seen.add(t.id));
    return { name, tracks };
  }
  // bandcamp album: every streamable track
  if (host.endsWith('.bandcamp.com') && u.pathname.startsWith('/album/')) {
    const html = await bcPage(u.href);
    const d = bcData(html, u.href);
    if (!d) throw new Error(bcWhy(html));
    return { name: d.name || 'album', tracks: d.tracks.filter(t => t.stream).map(t => bcTrack(d, t, host)) };
  }
  // soundcloud set
  if (host === 'soundcloud.com' && /^\/[^/]+\/sets\//.test(u.pathname)) {
    const html = await getText(u.href);
    const m = html.match(/window\.__sc_hydration = (\[.*?\]);<\/script>/s);
    const pl = m && JSON.parse(m[1]).find(h => h.hydratable === 'playlist')?.data;
    if (!pl) throw new Error('soundcloud did not give that playlist away');
    const tracks = (pl.tracks || []).map((t, i) => ({
      uid: uid(), provider: 'soundcloud', url: t.permalink_url || u.href, widgetUrl: `https://api.soundcloud.com/tracks/${t.id}`,
      title: t.title || `${pl.title} · ${i + 1}`, artist: t.user?.username || pl.user?.username || '',
    }));
    return { name: pl.title, tracks };
  }
  // spotify album / playlist: the track list of its embed page
  const sp = host === 'open.spotify.com' && u.pathname.match(/^\/(?:intl-[a-z-]+\/)?(album|playlist)\/([A-Za-z0-9]{22})/);
  if (sp) {
    const html = await getText(`https://open.spotify.com/embed/${sp[1]}/${sp[2]}`);
    const m = html.match(/<script id="__NEXT_DATA__" type="application\/json">(.*?)<\/script>/s);
    const data = m && JSON.parse(m[1]);
    const list = data && findAll(data, 'trackList')[0];
    if (!Array.isArray(list)) throw new Error('spotify did not give that list away');
    const name = findAll(data, 'entity')[0]?.name || sp[1];
    const tracks = list.filter(t => t.uri?.startsWith('spotify:track:')).map(t => ({
      uid: uid(), provider: 'spotify', uri: t.uri, url: `https://open.spotify.com/track/${t.uri.split(':')[2]}`,
      title: t.title, artist: t.subtitle || 'spotify',
    }));
    return { name, tracks };
  }
  return null;
}

// a pasted link → a list of playable tracks with titles and artists (only these four sites are ever fetched)
async function resolveTracks(raw) {
  let u;
  try { u = new URL(String(raw).trim()); } catch { throw new Error('that is not a link'); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('that is not a link');
  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, '');
  if (/(^|\.)spotify\.(com|link)$/.test(host) || host === 'spotify.app.link') throw new Error('spotify is blocked here: use youtube or soundcloud');
  if (/(^|\.)bandcamp\.com$/.test(host)) throw new Error('bandcamp is blocked here: use youtube or soundcloud');
  const many = await resolveList(u, host);
  if (many) {
    if (!many.tracks.length) throw new Error('that list is empty (or nothing in it can be played)');
    return { name: many.name, tracks: many.tracks.slice(0, JAM_LIST_MAX) };
  }
  return { name: null, tracks: [await resolveTrack(raw)] };
}

async function resolveTrack(raw) {
  let u;
  try { u = new URL(String(raw).trim()); } catch { throw new Error('that is not a link'); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('that is not a link');
  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, '');
  const t = { uid: crypto.randomUUID(), url: u.href };

  if (host === 'youtube.com' || host === 'music.youtube.com' || host === 'youtu.be') {
    const id = host === 'youtu.be' ? u.pathname.slice(1, 12) : u.searchParams.get('v') || (u.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{11})/) || [])[1];
    if (!/^[\w-]{11}$/.test(id || '')) throw new Error('no video in that youtube link');
    let m;
    try {
      m = await getJSON(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`);
    } catch (e) {
      if (/ 40[13]$/.test(e.message)) throw new Error('this video can\'t be played outside youtube (its owner blocked it)');
      if (/ 404$/.test(e.message)) throw new Error('this video doesn\'t exist (or is private)');
      throw e;
    }
    return { ...t, provider: 'youtube', id, title: m.title, artist: m.author_name };
  }
  if (host === 'soundcloud.com' || host === 'on.soundcloud.com') {
    const m = await getJSON(`https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(u.href)}`);
    // the widget wants the api url of the sound, found inside the embed html
    const src = (m.html.match(/src="([^"]+)"/) || [])[1];
    const widgetUrl = src ? new URL(unent(src)).searchParams.get('url') : u.href;
    const artist = m.author_name || '';
    const title = (m.title || '').replace(new RegExp(` by ${artist.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), '');
    return { ...t, provider: 'soundcloud', widgetUrl, title, artist };
  }
  if (host === 'open.spotify.com') {
    const m = u.pathname.match(/^\/(?:intl-[a-z-]+\/)?(track|album|playlist|episode)\/([A-Za-z0-9]{22})/);
    if (!m) throw new Error('no track in that spotify link');
    const page = `https://open.spotify.com/${m[1]}/${m[2]}`;
    const o = await getJSON(`https://open.spotify.com/oembed?url=${encodeURIComponent(page)}`);
    // the artist isn't in the oembed: the page's description starts with it ("Artist · Song · 1987")
    let artist = 'spotify';
    try {
      const html = await getText(page);
      const d = unent((html.match(/<meta property="og:description" content="([^"]*)"/) || [])[1] || '');
      if (d.includes(' · ')) artist = d.split(' · ')[0];
    } catch {}
    return { ...t, provider: 'spotify', uri: `spotify:${m[1]}:${m[2]}`, title: o.title, artist };
  }
  // a bandcamp embed address needs no page fetch at all (its own player plays it, so it is started by hand)
  const emb = host === 'bandcamp.com' && u.pathname.match(/^\/EmbeddedPlayer\/(?:.*\/)?(album|track)=(\d+)/);
  if (emb) {
    return { ...t, url: u.href, provider: 'bandcamp', title: `bandcamp ${emb[1]} ${emb[2]}`, artist: 'bandcamp',
      embed: `https://bandcamp.com/EmbeddedPlayer/${emb[1]}=${emb[2]}/size=small/bgcol=0b1020/linkcol=49d2ff/transparent=true/` };
  }
  if (host.endsWith('.bandcamp.com') && /^\/(track|album)\//.test(u.pathname)) {
    const html = await bcPage(u.href);
    const d = bcData(html, u.href);
    const playable = d?.tracks.find(x => x.stream);
    if (playable) return { ...bcTrack(d, playable, host), uid: t.uid };
    const og = unent((html.match(/<meta property="og:title" content="([^"]*)"/) || [])[1] || '');
    const propsRaw = (html.match(/<meta name="bc-page-properties" content="([^"]*)"/) || [])[1];
    const props = propsRaw ? JSON.parse(unent(propsRaw)) : null;
    if (!props?.item_id) throw new Error(bcWhy(html));
    const kind = props.item_type === 'a' ? 'album' : 'track';
    const [title, artist] = og.includes(', by ') ? og.split(', by ') : [og, host.split('.')[0]];
    return {
      ...t, provider: 'bandcamp', title, artist,
      embed: `https://bandcamp.com/EmbeddedPlayer/${kind}=${props.item_id}/size=small/bgcol=0b1020/linkcol=49d2ff/transparent=true/`,
    };
  }
  throw new Error('only youtube and soundcloud links');
}

const jamNames = j => [...new Set(j.sockets.values())];
const jamPublic = j => ({
  id: j.id, name: j.name, host: j.host, mode: j.mode, members: jamNames(j),
  current: j.current && { title: j.current.title, artist: j.current.artist, provider: j.current.provider },
});
const jamState = j => ({ ...jamPublic(j), queue: j.queue.slice(0, 20), current: j.current, startedAt: j.startedAt, paused: j.paused, pausedAt: j.pausedAt, now: Date.now() });
const broadcastJams = () => io.emit('jam:list', [...jams.values()].map(jamPublic));
const sendJam = j => io.to(`jam:${j.id}`).emit('jam:state', jamState(j));
const canControl = (j, name) => j.mode === 'all' || j.host === name;
const jamPos = j => (j.paused ? j.pausedAt : Math.max(0, (Date.now() - j.startedAt) / 1000));
function jamPlay(j, track) {
  j.current = track || null;
  j.startedAt = Date.now() + 1500; // a moment for every player to load
  j.paused = false;
  j.pausedAt = 0;
}
async function jamNext(j) {
  if (j.advancing) return;
  j.advancing = true;
  const t = j.queue.shift();
  j.current = null; // nothing playing while the next one is fetched
  await freshen(t);
  j.advancing = false;
  if (!jams.has(j.id)) return;
  jamPlay(j, t);
  sendJam(j);
  broadcastJams();
}
function leaveJam(socket) {
  const j = jams.get(jamOf.get(socket.id));
  jamOf.delete(socket.id);
  if (!j) return;
  j.sockets.delete(socket.id);
  socket.leave(`jam:${j.id}`);
  const left = jamNames(j);
  if (!left.length) jams.delete(j.id);
  else {
    if (!left.includes(j.host)) j.host = left[0]; // the jam passes to whoever's been there longest
    sendJam(j);
  }
  broadcastJams();
}
function joinJam(socket, j) {
  leaveJam(socket);
  j.sockets.set(socket.id, socket.data.name);
  jamOf.set(socket.id, j.id);
  socket.join(`jam:${j.id}`);
  sendJam(j);
  broadcastJams();
}

io.on('connection', socket => {
  const name = socket.request.session.user;
  socket.data.name = name;
  socket.join(`user:${name}`);
  minigames.onConnection(socket);
  socket.emit('roster', roster());
  socket.emit('motd', { text: motd.text });
  socket.emit('jam:list', [...jams.values()].map(jamPublic));
  socket.emit('history', history.map(m => viewOf(m, name)));
  socket.emit('poll', pollFor(name));
  socket.emit('dm:history', dmsOf(name));

  if (!socketsOf.has(name)) socketsOf.set(name, new Set());
  socketsOf.get(name).add(socket);
  socket.data.idle = false;
  users[name].lastSeen = Date.now();
  saveUsersSoon();
  // who has read my DMs, and up to when
  socket.emit('dm:reads', [...dmReads].filter(([k]) => k.endsWith(`\u0000${name}`)).map(([k, at]) => ({ by: k.split('\u0000')[0], at })));

  const wasListed = online.has(name);
  online.set(name, (online.get(name) || 0) + 1);
  if (wasListed) socket.emit('online', onlineList());
  else broadcastOnline();

  const countMsg = () => { users[name].msgs = (users[name].msgs || 0) + 1; saveUsersSoon(); };

  // a message is a string, or { text, me } for "/me does something"
  socket.on('message', payload => {
    if (!users[name] || isBanned(name)) return;
    const { text: raw = '', me, anon, img: imgId, reply: replyId } = typeof payload === 'string' ? { text: payload } : payload || {};
    if (typeof raw !== 'string') return;
    const text = raw.trim().slice(0, MAX_MSG);
    const img = myUpload(imgId, name);
    if (!text && !img) return;
    const replied = typeof replyId === 'string' && history.find(x => x.id === replyId);
    const reply = replied ? quoteOf(replied) : undefined;
    if (anon) {
      // /ano: "Anonymous" for everyone; the log keeps who it was, for the sysops
      logMod(name, 'ano', '', text.slice(0, 80));
      const m = { id: crypto.randomUUID(), type: 'chat', from: 'Anonymous', role: 'anon', anon: true, realFrom: name, text, img, reply, at: Date.now() };
      push(m);
      return linkExtras(m, name, p => io.emit('msg:extra', p));
    }
    countMsg();
    const m = { id: crypto.randomUUID(), type: 'chat', from: name, role: users[name].role, text, img, reply, me: !!me, at: Date.now() };
    push(m);
    linkExtras(m, name, p => io.emit('msg:extra', p));
  });

  socket.on('poll:create', ({ q, options } = {}) => {
    if (users[name]?.role !== 'admin') return;
    const opts = (Array.isArray(options) ? options : []).map(o => clean(o, 60)).filter(Boolean).slice(0, 6);
    const question = clean(q, 120);
    if (!question || opts.length < 2) return socket.emit('poll:error', 'a poll needs a question and at least 2 answers');
    poll = { id: crypto.randomUUID(), q: question, by: name, open: true, options: opts.map(text => ({ text, votes: new Set() })) };
    logMod(name, 'poll', '', question);
    sendPoll();
  });
  socket.on('poll:vote', i => {
    if (!poll?.open || !poll.options[i] || isBanned(name)) return;
    const had = poll.options[i].votes.has(name);
    poll.options.forEach(o => o.votes.delete(name));
    if (!had) poll.options[i].votes.add(name); // voting again for the same answer takes the vote back
    sendPoll();
  });
  socket.on('poll:close', () => { if (users[name]?.role === 'admin' && poll) { poll.open = false; sendPoll(); } });
  socket.on('poll:clear', () => { if (users[name]?.role === 'admin') { poll = null; sendPoll(); } });

  // admins can remove a public message
  // react to a message with a smiley: the same one again takes it back
  let reactTimes = []; // a burst is fine (shift+click several), a flood isn't: 10 every 2 s
  socket.on('react', ({ id, s } = {}) => {
    if (typeof id !== 'string' || typeof s !== 'string' || !SMILEYS.has(s) || isBanned(name)) return;
    const now = Date.now();
    reactTimes = reactTimes.filter(t => now - t < 2000);
    if (reactTimes.length >= 10) return;
    reactTimes.push(now);
    const pub = history.find(x => x.id === id);
    const m = pub || dmsOf(name).find(x => x.id === id);
    if (!m) return;
    const r = (m.reactions ||= {});
    if (!r[s] && Object.keys(r).length >= MAX_REACTIONS) return;
    const who = (r[s] ||= []);
    const i = who.indexOf(name);
    if (i >= 0) who.splice(i, 1); else who.push(name);
    if (!who.length) delete r[s];
    const p = { id, reactions: r };
    if (pub) io.emit('reactions', p);
    else io.to(`user:${m.from}`).to(`user:${m.to}`).emit('reactions', p);
  });

  // /nuke: a sysop wipes the whole public conversation (its pictures too); DMs stay
  socket.on('chat:nuke', () => {
    if (users[name]?.role !== 'admin') return;
    const n = history.length;
    const gone = new Set(history.flatMap(m => [m.img, m.preview?.img]).filter(Boolean));
    for (const f of fs.readdirSync(UP_DIR)) if (gone.has(f.split('.')[0])) fs.rmSync(path.join(UP_DIR, f), { force: true });
    gone.forEach(id => uploads.delete(id));
    history.length = 0;
    logMod(name, 'nuke', '', `${n} messages`);
    io.emit('chat:nuked', { by: name });
  });

  socket.on('message:delete', id => {
    if (users[name]?.role !== 'admin') return;
    const i = history.findIndex(m => m.id === id);
    if (i < 0) return;
    const [m] = history.splice(i, 1);
    logMod(name, 'delete', m.from, m.text.slice(0, 80));
    io.emit('message:deleted', id);
  });

  // "x is typing…": public, or to one person
  let lastTyping = 0;
  socket.on('typing', where => {
    if (Date.now() - lastTyping < 1000 || isBanned(name)) return;
    lastTyping = Date.now();
    if (where === 'wired') io.except(`user:${name}`).emit('typing', { from: name, where: 'wired' });
    else if (typeof where?.to === 'string' && users[where.to] && where.to !== name)
      io.to(`user:${where.to}`).emit('typing', { from: name, where: 'dm' });
  });

  // idle / back, per tab
  socket.on('idle', v => {
    const before = isIdle(name);
    socket.data.idle = !!v;
    if (isIdle(name) !== before) broadcastOnline();
  });

  // a short custom status ("in the wired", …)
  socket.on('status:set', text => {
    users[name].status = clean(text, 40);
    saveUsers();
    broadcastOnline();
  });

  // DMs read up to a time → tell the sender
  socket.on('dm:read', ({ peer, at } = {}) => {
    if (typeof peer !== 'string' || !users[peer] || typeof at !== 'number') return;
    const key = `${name}\u0000${peer}`;
    if ((dmReads.get(key) || 0) >= at) return;
    dmReads.set(key, at);
    io.to(`user:${peer}`).emit('dm:read', { by: name, at });
  });

  socket.on('dm:send', ({ to, text = '', me, img: imgId, reply: replyId } = {}) => {
    if (!users[name] || typeof to !== 'string' || typeof text !== 'string') return;
    if (to === name || !users[to] || isBanned(to) || isBanned(name)) return;
    text = text.trim().slice(0, MAX_MSG);
    const img = myUpload(imgId, name);
    if (!text && !img) return;
    countMsg();
    const key = dmKey(name, to);
    const list = dms.get(key) || [];
    const replied = typeof replyId === 'string' && list.find(x => x.id === replyId);
    const m = { id: crypto.randomUUID(), from: name, to, role: users[name].role, text, img, reply: replied ? quoteOf(replied) : undefined, me: !!me, at: Date.now() };
    list.push(m);
    if (list.length > DM_HISTORY) list.shift();
    dms.set(key, list);
    io.to(`user:${to}`).to(`user:${name}`).emit('dm', m);
    linkExtras(m, name, p => io.to(`user:${to}`).to(`user:${name}`).emit('msg:extra', p));
  });

  // ping: a nudge sent to one person
  let lastPing = 0;
  socket.on('ping:send', to => {
    if (typeof to !== 'string' || to === name || !online.has(to)) return;
    if (Date.now() - lastPing < 3000) return;
    lastPing = Date.now();
    io.to(`user:${to}`).emit('ping:received', { from: name });
  });

  // invite someone: into my current call, or into a new one
  socket.on('call:invite', to => {
    if (typeof to !== 'string' || to === name || !users[to] || isBanned(to)) return;
    if (!online.has(to)) return socket.emit('call:notice', { name: to, reason: 'offline' });
    let c = calls.get(inCall.get(name));
    if (c && !c.members.has(socket.id)) return; // ringing in another tab: answer that first
    if (inCall.has(to)) return socket.emit('call:notice', { name: to, reason: 'busy' });
    if (!c) {
      c = { id: crypto.randomUUID(), members: new Map([[socket.id, { socket, name }]]), invited: new Map() };
      calls.set(c.id, c);
      inCall.set(name, c.id);
      socket.emit('call:joined', { callId: c.id, peers: [] });
    }
    const timer = setTimeout(() => uninvite(c, to, 'no answer'), RING_TIMEOUT);
    c.invited.set(to, { by: name, timer });
    inCall.set(to, c.id);
    io.to(`user:${to}`).emit('call:incoming', { callId: c.id, from: name, others: [...c.members.values()].map(m => m.name).filter(n => n !== name) });
    tellRoom(c, 'call:state', roomState(c));
  });

  socket.on('call:answer', id => {
    const c = calls.get(id);
    if (!c || !c.invited.has(name)) return;
    clearTimeout(c.invited.get(name).timer);
    c.invited.delete(name);
    // stop the ringing on my other tabs
    io.to(`user:${name}`).except(socket.id).emit('call:ended', { callId: id, reason: 'answered elsewhere' });
    const peers = [...c.members.values()].map(m => ({ sid: m.socket.id, name: m.name }));
    c.members.set(socket.id, { socket, name });
    // the newcomer calls everyone already there; they just wait for the offer
    socket.emit('call:joined', { callId: id, peers, sharing: [...(c.sharing || [])], cams: [...(c.cams || [])] });
    tellRoom(c, 'call:peer-joined', { sid: socket.id, name }, socket);
    tellRoom(c, 'call:state', roomState(c));
  });

  socket.on('call:decline', id => {
    const c = calls.get(id);
    if (c && c.invited.has(name)) uninvite(c, name, 'declined');
  });

  socket.on('call:hangup', () => leaveCall(socket, 'hung up'));

  // who has muted their mic / their headset: shown next to their name in the call and in the channel list
  socket.on('call:status', ({ callId, mic, deaf } = {}) => {
    const c = calls.get(callId), m = c?.members.get(socket.id);
    if (!m) return;
    m.mute = deaf ? 'deaf' : mic ? 'mic' : '';
    tellRoom(c, 'call:state', roomState(c));
    if (c.channel) channelChanged(c);
  });

  // cameras: like screens, the server only tells the room whose camera is on
  socket.on('call:cam', ({ callId, on } = {}) => {
    const c = calls.get(callId);
    if (!c || !c.members.has(socket.id)) return;
    c.cams ||= new Set();
    if (on) c.cams.add(socket.id); else c.cams.delete(socket.id);
    tellRoom(c, 'call:cam', { sid: socket.id, name, on: !!on }, socket);
  });

  socket.on('call:screen', ({ callId, on } = {}) => {
    const c = calls.get(callId);
    if (!c || !c.members.has(socket.id)) return;
    c.sharing ||= new Set();
    if (on) c.sharing.add(socket.id); else c.sharing.delete(socket.id);
    tellRoom(c, 'call:screen', { sid: socket.id, name, on: !!on }, socket);
  });

  // offers, answers and ice candidates go from one member to another
  socket.on('call:signal', ({ callId, to, data } = {}) => {
    const c = calls.get(callId);
    if (!c || !c.members.has(socket.id) || !c.members.has(to)) return;
    c.members.get(to).socket.emit('call:signal', { callId, from: socket.id, name, data });
  });

  // ── voice channels ──
  socket.emit('vc:list', [...channels.values()].map(channelInfo));
  socket.on('vc:create', ({ name: chName, password } = {}) => {
    if (isBanned(name)) return;
    const title = clean(chName, 32);
    if (!title) return socket.emit('vc:error', 'give the channel a name');
    if (Date.now() - (lastChannel.get(name) || 0) < 3000) return socket.emit('vc:error', 'slow down');
    if (channels.size >= CHANNEL_MAX) return socket.emit('vc:error', 'too many channels: ask someone to close one');
    if ([...channels.values()].filter(c => c.owner === name).length >= CHANNELS_PER_USER) return socket.emit('vc:error', `you already own ${CHANNELS_PER_USER} channels`);
    if ([...channels.values()].some(c => c.name.toLowerCase() === title.toLowerCase())) return socket.emit('vc:error', 'a channel with that name exists');
    lastChannel.set(name, Date.now());
    const pw = typeof password === 'string' ? password.slice(0, 32) : '';
    const salt = crypto.randomBytes(8);
    const call = { id: crypto.randomUUID(), members: new Map(), invited: new Map() };
    const ch = { id: crypto.randomUUID(), name: title, owner: name, pw: pw ? { salt, hash: crypto.scryptSync(pw, salt, 32) } : null, callId: call.id, emptySince: Date.now() };
    call.channel = ch.id;
    calls.set(call.id, call);
    channels.set(ch.id, ch);
    io.emit('vc:info', channelInfo(ch));
    socket.emit('vc:created', ch.id);
  });
  // joining: the room is the call itself; the client has its microphone ready and waits for call:joined
  socket.on('vc:join', ({ id, password } = {}) => {
    const ch = channels.get(id), c = ch && calls.get(ch.callId);
    const fail = msg => socket.emit('vc:error', msg, id);
    if (!ch || !c || isBanned(name)) return fail('that channel is closed');
    if (c.members.has(socket.id)) return;
    const other = calls.get(inCall.get(name));
    if (other && other !== c) return fail('hang up your current call first');
    if (ch.pw && name !== ch.owner) {
      const key = `${name}:${ch.id}`, recent = (vcTries.get(key) || []).filter(t => Date.now() - t < 60_000);
      if (recent.length >= 5) return fail('too many wrong passwords: wait a minute');
      const ok = typeof password === 'string' && crypto.timingSafeEqual(crypto.scryptSync(password, ch.pw.salt, 32), ch.pw.hash);
      if (!ok) { vcTries.set(key, [...recent, Date.now()]); return fail('wrong password'); }
    }
    if (c.invited.has(name)) { clearTimeout(c.invited.get(name).timer); c.invited.delete(name); }
    inCall.set(name, c.id);
    const peers = [...c.members.values()].map(m => ({ sid: m.socket.id, name: m.name }));
    c.members.set(socket.id, { socket, name });
    socket.emit('call:joined', { callId: c.id, peers, sharing: [...(c.sharing || [])], cams: [...(c.cams || [])], channel: ch.name });
    tellRoom(c, 'call:peer-joined', { sid: socket.id, name }, socket);
    tellRoom(c, 'call:state', roomState(c));
    channelChanged(c);
  });
  socket.on('vc:close', id => {
    const ch = channels.get(id);
    if (!ch || (ch.owner !== name && users[name]?.role !== 'admin')) return;
    closeChannel(ch, `${ch.name} was closed`);
  });

  // ── jams ──
  const myJam = () => jams.get(jamOf.get(socket.id));
  socket.on('jam:create', ({ name: jamName, mode } = {}) => {
    if (isBanned(name)) return;
    const j = {
      id: crypto.randomUUID(), name: clean(jamName, 32) || `${name}'s jam`, host: name, mode: mode === 'all' ? 'all' : 'host',
      sockets: new Map(), queue: [], current: null, startedAt: 0, paused: false, pausedAt: 0,
    };
    jams.set(j.id, j);
    joinJam(socket, j);
    // a little notice for everyone else
    io.except(`user:${name}`).emit('jam:new', { id: j.id, name: j.name, host: name });
  });
  socket.on('jam:join', id => { const j = jams.get(id); if (j && !isBanned(name)) joinJam(socket, j); });
  socket.on('jam:leave', () => leaveJam(socket));
  // invite someone into the jam I'm in: they get a notice with a way straight in
  const lastJamInvite = new Map(); // name → time, so nobody gets spammed
  socket.on('jam:invite', to => {
    const j = myJam();
    if (!j || isBanned(name) || typeof to !== 'string' || to === name || !users[to] || isBanned(to)) return;
    if (!online.has(to)) return socket.emit('jam:notice', `${to} is not here`);
    if (jamNames(j).includes(to)) return socket.emit('jam:notice', `${to} is already in the jam`);
    if (Date.now() - (lastJamInvite.get(to) || 0) < 15_000) return socket.emit('jam:notice', `${to} was just invited`);
    lastJamInvite.set(to, Date.now());
    io.to(`user:${to}`).emit('jam:invited', { id: j.id, name: j.name, from: name });
    socket.emit('jam:notice', `invitation sent to ${to}`);
  });
  let resolving = false;
  // { url, now }: now = play it right away (an album: its tracks go first, in order)
  socket.on('jam:add', async payload => {
    const { url, now } = typeof payload === 'string' ? { url: payload } : payload || {};
    const j = myJam();
    if (!j || !canControl(j, name) || resolving) return;
    if (j.queue.length >= JAM_QUEUE_MAX) return socket.emit('jam:error', 'the queue is full');
    resolving = true;
    try {
      const { name: listName, tracks } = await resolveTracks(url);
      if (!jams.has(j.id)) return;
      const room = JAM_QUEUE_MAX - j.queue.length;
      const take = tracks.slice(0, Math.max(1, room + (j.current ? 0 : 1))).map(t => ({ ...t, by: name }));
      const count = take.length;
      if (now && j.current) {
        j.queue.unshift(...take);
        if (listName) socket.emit('jam:added', { count, name: listName, cut: tracks.length > count });
        return jamNext(j);
      }
      if (!j.current) jamPlay(j, take.shift());
      j.queue.push(...take);
      if (listName) socket.emit('jam:added', { count, name: listName, cut: tracks.length > count });
      sendJam(j);
      broadcastJams();
    } catch (e) {
      socket.emit('jam:error', e.name === 'TimeoutError' ? 'the link took too long to answer' : e.message || 'that link could not be read');
    } finally {
      resolving = false;
    }
  });
  socket.on('jam:skip', () => { const j = myJam(); if (j && canControl(j, name)) jamNext(j); });
  socket.on('jam:pause', () => {
    const j = myJam();
    if (!j || !j.current || !canControl(j, name)) return;
    if (j.paused) { j.startedAt = Date.now() - j.pausedAt * 1000; j.paused = false; }
    else { j.pausedAt = jamPos(j); j.paused = true; }
    sendJam(j);
  });
  // move to another point of the track: the clock jumps, and every player follows it
  socket.on('jam:seek', t => {
    const j = myJam();
    t = Number(t);
    if (!j || !j.current || !canControl(j, name) || !Number.isFinite(t) || t < 0 || t > 24 * 3600) return;
    if (j.paused) j.pausedAt = t;
    else j.startedAt = Date.now() - t * 1000;
    sendJam(j);
  });
  socket.on('jam:unqueue', uid => {
    const j = myJam();
    if (!j || !canControl(j, name)) return;
    j.queue = j.queue.filter(t => t.uid !== uid);
    sendJam(j);
  });
  socket.on('jam:mode', mode => {
    const j = myJam();
    if (!j || j.host !== name) return;
    j.mode = mode === 'all' ? 'all' : 'host';
    sendJam(j);
    broadcastJams();
  });
  // a player reached the end of the track: next one (once, whoever says it first)
  socket.on('jam:ended', uid => { const j = myJam(); if (j && j.current?.uid === uid) jamNext(j); });
  socket.on('jam:unplayable', ({ uid, why } = {}) => {
    const j = myJam();
    if (!j || j.current?.uid !== uid) return;
    io.to(`jam:${j.id}`).emit('jam:notice', `“${j.current.title}” ${clean(why, 80) || 'can\'t be played'} — skipped`);
    jamNext(j);
  });

  socket.on('disconnect', () => {
    leaveJam(socket);
    leaveCall(socket, 'signal lost');
    socketsOf.get(name)?.delete(socket);
    if (users[name]) { users[name].lastSeen = Date.now(); saveUsersSoon(); }
    const left = (online.get(name) || 1) - 1;
    online.set(name, left);
    if (left > 0) return broadcastOnline(); // their idle state may have changed
    // grace period: a page refresh shouldn't sound like leaving and coming back
    setTimeout(() => {
      if (online.get(name) !== 0) return;
      online.delete(name);
      broadcastOnline();
    }, 3000);
  });
});

server.listen(PORT, HOST, () => {
  cinema.setBase(`http://127.0.0.1:${PORT}`); // ffmpeg reads the cinema's film from this very server
  console.log(`· wired is listening on ${HOST}:${PORT}`);
  if (users.admin && bcrypt.compareSync('admin', users.admin.hash))
    console.log('· WARNING: admin still has the default password "admin" — change it from /admin');
});

// a restart (an update, systemctl restart): everyone's chat fades to the maintenance screen right away,
// rather than waiting to notice the connection is gone; pending account changes are written first
let stopping = false;
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => {
  if (stopping) return;
  stopping = true;
  clearTimeout(saveTimer);
  saveUsers();
  sessionStore.flush();
  io.emit('server:restarting');
  setTimeout(() => process.exit(0), 400); // long enough for the notice to leave
});
