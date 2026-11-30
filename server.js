// WIRED — private chat server
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const { Server } = require('socket.io');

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

const sessionMiddleware = session({
  secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: 'auto', maxAge: 1000 * 60 * 60 * 12 },
});

app.use(express.urlencoded({ extended: false }));
app.use(express.json({ limit: '6mb' })); // room for a compressed picture, or an animated gif
app.use(sessionMiddleware);
app.use('/media', express.static(path.join(__dirname, 'assets'), { maxAge: '7d' }));
app.use('/static', express.static(PUBLIC));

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

// ── profile pictures (resized in the browser to 96×96, kept as small files) ──
const AVATAR_DIR = path.join(DATA_DIR, 'avatars');
fs.mkdirSync(AVATAR_DIR, { recursive: true });
const AV_TYPES = { 'image/png': [0x89, 0x50, 0x4e, 0x47], 'image/webp': [0x52, 0x49, 0x46, 0x46], 'image/jpeg': [0xff, 0xd8, 0xff] };
const avatarFile = name => path.join(AVATAR_DIR, `${name}.img`);

app.post('/api/me/avatar', requireUser, (req, res) => {
  const name = req.session.user;
  const m = String(req.body.image || '').match(/^data:(image\/(?:png|webp|jpeg));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return res.status(400).json({ error: 'not a picture' });
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 200_000) return res.status(400).json({ error: 'picture too heavy' });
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
const UP_MAX_BYTES = 1_200_000;     // one picture
const UP_MAX_GIF = 4_000_000;       // an animated gif can't be recompressed without losing its motion
const UP_TOTAL_BYTES = 150_000_000; // all of them together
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
    return res.status(413).json({ error: ext === 'gif' ? 'gif too heavy (4 MB max)' : 'picture too heavy (1.2 MB max)' });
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
  res.set('Cache-Control', 'private, max-age=604800');
  res.sendFile(path.join(UP_DIR, f));
});
// a picture may only be posted by whoever uploaded it
const myUpload = (id, name) => (typeof id === 'string' && uploads.get(id)?.by === name ? id : null);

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
const MAX_IN_CALL = 6;
const calls = new Map(); // callId → { id, members: Map(socketId → { socket, name }), invited: Map(name → { by, timer }) }
const inCall = new Map(); // username → callId (member or ringing)

const roomState = c => ({
  callId: c.id,
  members: [...c.members.values()].map(m => ({ sid: m.socket.id, name: m.name })),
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

// ── jams: shared listening rooms (youtube, soundcloud, bandcamp, spotify) ──
const JAM_QUEUE_MAX = 200;
const JAM_LIST_MAX = 100; // tracks taken from one album / playlist link
const jams = new Map();   // jamId → { id, name, host, mode: 'host'|'all', sockets: Map(socketId → name), queue, current, startedAt, paused, pausedAt }
const jamOf = new Map();  // socketId → jamId

const UA = 'Mozilla/5.0 (X11; Linux x86_64) WIRED-jam';
const unent = t => t.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&#x27;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
async function getJSON(url) {
  const r = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`the link answered ${r.status}`);
  return r.json();
}
async function getText(url, headers = {}, max = 800_000) {
  const r = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'en', ...headers }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`the link answered ${r.status}`);
  return (await r.text()).slice(0, max);
}
// find every object under `key` anywhere in a parsed json tree
function findAll(o, key, out = []) {
  if (!o || typeof o !== 'object') return out;
  if (Object.prototype.hasOwnProperty.call(o, key)) out.push(o[key]);
  for (const k in o) if (k !== key) findAll(o[k], key, out);
  return out;
}
const BC_EMBED = id => `https://bandcamp.com/EmbeddedPlayer/track=${id}/size=small/bgcol=0b1020/linkcol=49d2ff/transparent=true/`;
// a bandcamp page's own data: every track with its title and the stream its page plays from
function bcData(html, pageUrl) {
  const raw = (html.match(/data-tralbum="([^"]*)"/) || [])[1];
  if (!raw) return null;
  const al = JSON.parse(unent(raw));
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
    const d = bcData(await getText(t.page), t.page);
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
    const d = bcData(await getText(u.href), u.href);
    if (!d) throw new Error('bandcamp did not give that album away');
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
  if (host.endsWith('.bandcamp.com') && /^\/(track|album)\//.test(u.pathname)) {
    const html = await getText(u.href);
    const d = bcData(html, u.href);
    const playable = d?.tracks.find(x => x.stream);
    if (playable) return { ...bcTrack(d, playable, host), uid: t.uid };
    const og = unent((html.match(/<meta property="og:title" content="([^"]*)"/) || [])[1] || '');
    const propsRaw = (html.match(/<meta name="bc-page-properties" content="([^"]*)"/) || [])[1];
    const props = propsRaw ? JSON.parse(unent(propsRaw)) : null;
    if (!props?.item_id) throw new Error('bandcamp did not give that page away');
    const kind = props.item_type === 'a' ? 'album' : 'track';
    const [title, artist] = og.includes(', by ') ? og.split(', by ') : [og, host.split('.')[0]];
    return {
      ...t, provider: 'bandcamp', title, artist,
      embed: `https://bandcamp.com/EmbeddedPlayer/${kind}=${props.item_id}/size=small/bgcol=0b1020/linkcol=49d2ff/transparent=true/`,
    };
  }
  throw new Error('only youtube, soundcloud, bandcamp and spotify links');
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
    const { text: raw = '', me, anon, img: imgId } = typeof payload === 'string' ? { text: payload } : payload || {};
    if (typeof raw !== 'string') return;
    const text = raw.trim().slice(0, MAX_MSG);
    const img = myUpload(imgId, name);
    if (!text && !img) return;
    if (anon) {
      // /ano: "Anonymous" for everyone; the log keeps who it was, for the sysops
      logMod(name, 'ano', '', text.slice(0, 80));
      return push({ id: crypto.randomUUID(), type: 'chat', from: 'Anonymous', role: 'anon', anon: true, realFrom: name, text, img, at: Date.now() });
    }
    countMsg();
    push({ id: crypto.randomUUID(), type: 'chat', from: name, role: users[name].role, text, img, me: !!me, at: Date.now() });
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

  socket.on('dm:send', ({ to, text = '', me, img: imgId } = {}) => {
    if (!users[name] || typeof to !== 'string' || typeof text !== 'string') return;
    if (to === name || !users[to] || isBanned(to) || isBanned(name)) return;
    text = text.trim().slice(0, MAX_MSG);
    const img = myUpload(imgId, name);
    if (!text && !img) return;
    countMsg();
    const m = { id: crypto.randomUUID(), from: name, to, role: users[name].role, text, img, me: !!me, at: Date.now() };
    const key = dmKey(name, to);
    const list = dms.get(key) || [];
    list.push(m);
    if (list.length > DM_HISTORY) list.shift();
    dms.set(key, list);
    io.to(`user:${to}`).to(`user:${name}`).emit('dm', m);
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
    if (c && c.members.size + c.invited.size >= MAX_IN_CALL) return socket.emit('call:notice', { name: to, reason: 'the room is full' });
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
  console.log(`· wired is listening on ${HOST}:${PORT}`);
  if (users.admin && bcrypt.compareSync('admin', users.admin.hash))
    console.log('· WARNING: admin still has the default password "admin" — change it from /admin');
});
