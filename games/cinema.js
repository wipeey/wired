// cinema: a watch party. The host gives a .torrent (or a magnet link); the server downloads the film (15 GB at most) and
// streams it to everyone at the table while it is still downloading. Play / pause / seek are shared, subtitles can be added
// by anybody and each person turns them on for themselves. One cinema table at a time, one film at a time: a new film
// deletes the old one (and so does closing the table).
//
// Unlike the other engines this one has a real-world side (the torrent client, a folder on disk, an http stream), kept in
// this module: the manager gives it init({ emit }) and the server wires the routes to the `http` object below.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const WebTorrent = require('webtorrent');

const MAX_BYTES = 15 * 1000 ** 3;         // the film, 15 GB at most
const MIN_FREE = 1 * 1000 ** 3;           // and a gigabyte of room left on the disk
const MAX_SUBS = 24, MAX_SUB_BYTES = 2_000_000;
const META_TIMEOUT = 90_000;
const UPLOAD_LIMIT = 2_000_000;           // bytes/s given back to the swarm: a polite leech, not a seedbox
const VIDEO = /\.(mp4|m4v|webm|mkv|mov|avi|ogv|wmv)$/i;
const SUB = /\.(srt|vtt)$/i;
const MIME = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', ogv: 'video/ogg', avi: 'video/x-msvideo', wmv: 'video/x-ms-wmv' };
const DIR = process.env.WIRED_CINEMA || path.join(process.env.WIRED_DATA || path.join(__dirname, '..', 'data'), 'cinema');
const WARN = {
  mkv: 'mkv: it plays if the video is H.264 and the sound AAC / MP3 / Opus. Anything else gives no picture or no sound.',
  avi: 'avi: browsers can almost never play this format.',
  wmv: 'wmv: browsers can almost never play this format.',
};

const OPTIONS = [
  { key: 'control', label: 'Who can pause and seek', type: 'pick', def: 'all', choices: [['all', 'everybody at the table'], ['host', 'only the host']] },
];

// ── the one film ──
let client = null;
let emit = () => {};
let cur = null; // { id, dir, torrent, file, subFiles: Map(file → imported), name, size, state, error, timer }
let subs = [];  // [{ id, label, by, vtt }]
let game = null;

const rmDir = d => { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} };
rmDir(DIR); // whatever a previous run left behind belongs to no table

function getClient() {
  if (!client) {
    client = new WebTorrent({ uploadLimit: UPLOAD_LIMIT, dht: true, lsd: true, utp: false });
    client.on('error', e => console.warn('[cinema] torrent client:', e.message));
  }
  return client;
}

function drop() { // forget the film, delete its files
  if (!cur) return;
  clearTimeout(cur.timer);
  const old = cur;
  cur = null;
  subs = [];
  try { old.torrent?.destroy({ destroyStore: true }); } catch {}
  rmDir(old.dir);
}
function fail(msg) {
  if (!cur) return;
  cur.state = 'error';
  cur.error = msg;
  clearTimeout(cur.timer);
  try { cur.torrent?.destroy({ destroyStore: true }); } catch {}
  cur.torrent = null;
  rmDir(cur.dir);
  bump();
}
function bump() { if (game) { game.g.seq++; game.g.event = ''; emit(game); } }

// ── start a download: a .torrent file's bytes, or a magnet link ──
function load(input, by) {
  if (!game) throw new Error('open a cinema table first');
  drop();
  const id = crypto.randomUUID();
  const dir = path.join(DIR, id);
  fs.mkdirSync(dir, { recursive: true });
  cur = { id, dir, torrent: null, file: null, subFiles: new Map(), name: '', size: 0, state: 'metadata', error: '', by, stats: { progress: 0, speed: 0, peers: 0, eta: 0 } };
  game.g.playing = false; game.g.pos = 0; game.g.at = Date.now();
  const mine = cur;
  const t = getClient().add(input, { path: dir, destroyStoreOnDestroy: true });
  mine.torrent = t;
  if (process.env.WIRED_CINEMA_TEST_PEER) t.addPeer(process.env.WIRED_CINEMA_TEST_PEER); // (tests only: a seeder on this machine)
  mine.timer = setTimeout(() => { if (cur === mine && mine.state === 'metadata') fail('could not get the torrent info: no peer answered (dead torrent?)'); }, META_TIMEOUT);
  t.on('error', e => { if (cur === mine) fail(`torrent error: ${e.message}`); });
  t.on('ready', () => { if (cur === mine) chooseFile(mine); });
  bump();
}

function chooseFile(c) {
  clearTimeout(c.timer);
  const t = c.torrent;
  if (t.files.some(f => f.path.split(/[\\/]/).includes('..'))) return fail('this torrent has unsafe file names');
  const videos = t.files.filter(f => VIDEO.test(f.name)).sort((a, b) => b.length - a.length);
  const file = videos[0];
  if (!file) return fail('no video file in this torrent');
  if (file.length > MAX_BYTES) return fail(`the film is ${(file.length / 1e9).toFixed(1)} GB: the limit is 15 GB`);
  try {
    const st = fs.statfsSync(DIR);
    if (st.bavail * st.bsize < file.length + MIN_FREE) return fail('not enough free disk space on the server for this film');
  } catch {}
  // only the film (and its subtitle files) are wanted: the rest of the torrent is never downloaded
  t.files.forEach(f => f.deselect());
  t.deselect(0, t.pieces.length - 1, 0);
  file.select();
  for (const f of t.files) if (SUB.test(f.name) && f.length <= MAX_SUB_BYTES) { f.select(); c.subFiles.set(f, false); }
  c.file = file;
  c.name = path.basename(file.name).replace(/\.[^.]+$/, '').replace(/[._]+/g, ' ').trim() || 'film';
  c.size = file.length;
  c.ext = path.extname(file.name).slice(1).toLowerCase();
  c.state = 'downloading';
  bump();
}

// ── subtitles: .srt / .vtt in any encoding a French subtitle is likely to have ──
function toVtt(buf) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('windows-1252').decode(buf); }
  text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!text.includes('-->')) throw new Error('that is not a subtitle file (.srt or .vtt)');
  if (/^WEBVTT/.test(text)) return text;
  text = text.replace(/(\d+:\d\d:\d\d),(\d{3})/g, '$1.$2').replace(/\{\\[^}]*\}/g, '');
  return `WEBVTT\n\n${text}`;
}
function addSub(by, filename, buf, label) {
  if (!game || !cur) throw new Error('no film loaded');
  if (buf.length > MAX_SUB_BYTES) throw new Error('that subtitle file is too big');
  if (subs.length >= MAX_SUBS) throw new Error('too many subtitle files for this film');
  const vtt = toVtt(buf);
  const name = String(label || filename || 'subtitles').replace(/\.[^.]+$/, '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 40) || 'subtitles';
  const sub = { id: crypto.randomUUID(), label: name, by, vtt };
  subs.push(sub);
  game.g.subRev++;
  bump();
  return sub.id;
}

// ── the engine ──
const E = {
  type: 'cinema', label: 'Cinema', min: 1, max: 40, options: OPTIONS, single: true, autoStart: true, openJoin: true,
  init(api) { emit = api.emit; },

  startRound(g) {
    drop();
    game = g;
    g.g = { playing: false, pos: 0, at: Date.now(), seq: 0, event: '', subRev: 0 };
  },
  destroy(g) { if (game === g) { drop(); game = null; } },

  action(g, who, a) {
    const s = g.g;
    if (!cur || cur.state !== 'downloading') return 'no film is ready';
    if (g.opts.control === 'host' && who !== g.host) return 'only the host controls the film';
    const now = Date.now();
    const at = s.playing ? s.pos + (now - s.at) / 1000 : s.pos;
    if (typeof a.play === 'boolean') { s.pos = at; s.playing = a.play; }
    else if (Number.isFinite(+a.seek)) s.pos = Math.max(0, +a.seek);
    else if (Number.isFinite(+a.skip)) s.pos = Math.max(0, at + Math.max(-600, Math.min(600, +a.skip)));
    else if (typeof a.removeSub === 'string') {
      const sub = subs.find(x => x.id === a.removeSub);
      if (!sub || (sub.by !== who && g.host !== who)) return 'you cannot remove that';
      subs = subs.filter(x => x !== sub);
      s.subRev++;
      return;
    } else return 'unknown action';
    s.at = now;
    s.seq++;
    s.event = '';
  },
  leave() {},

  // once a second: the download's figures; true = tell the table
  tick(g) {
    if (!cur || !cur.torrent || cur.state !== 'downloading') return false;
    const t = cur.torrent, f = cur.file;
    const before = JSON.stringify(cur.stats);
    cur.stats = { progress: +f.progress.toFixed(4), speed: Math.round(t.downloadSpeed), peers: t.numPeers, eta: f.progress < 1 ? Math.round((t.timeRemaining || 0) / 1000) : 0 };
    // subtitle files that came with the torrent become subtitles as soon as they are complete
    for (const [sf, done] of cur.subFiles) {
      if (done || sf.progress < 1) continue;
      cur.subFiles.set(sf, true);
      const chunks = [];
      sf.createReadStream().on('data', c => chunks.push(c)).on('end', () => { try { if (cur) addSub('torrent', sf.name, Buffer.concat(chunks)); } catch {} });
    }
    return before !== JSON.stringify(cur.stats);
  },

  view(g) {
    const s = g.g;
    if (!s) return null;
    const film = cur ? {
      id: cur.id, state: cur.state, error: cur.error, name: cur.name, size: cur.size, ext: cur.ext || '', warn: WARN[cur.ext] || '',
      ...cur.stats, by: cur.by,
    } : null;
    return { film, playing: s.playing, pos: s.pos, at: s.at, seq: s.seq, event: s.event, subs: subs.map(x => ({ id: x.id, label: x.label, by: x.by })), control: g.opts.control };
  },

  // ── what the http routes need (see server.js) ──
  http: {
    load, addSub,
    current: () => (cur && cur.state === 'downloading' ? { id: cur.id, ext: cur.ext, size: cur.size, file: cur.file } : null),
    sub: id => subs.find(x => x.id === id)?.vtt || null,
    // a Range-aware stream of the film, pieces fetched in the order the player asks for them
    stream(req, res) {
      const c = cur;
      if (!c || c.state !== 'downloading' || req.query.f !== c.id) return res.status(404).end();
      const size = c.file.length;
      const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
      let start = 0, end = size - 1;
      if (m) {
        if (m[1] === '' && m[2] !== '') { start = Math.max(0, size - +m[2]); }
        else { start = +m[1]; if (m[2] !== '') end = Math.min(size - 1, +m[2]); }
        if (!(start >= 0 && start <= end)) { res.status(416).set('Content-Range', `bytes */${size}`).end(); return; }
      }
      res.status(m ? 206 : 200).set({
        'Content-Type': MIME[c.ext] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1,
        'Cache-Control': 'no-store', ...(m ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
      });
      const stream = c.file.createReadStream({ start, end });
      stream.on('error', () => res.destroy());
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    },
  },
};
module.exports = E;
module.exports._toVtt = toVtt;
