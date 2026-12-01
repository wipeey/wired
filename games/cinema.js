// cinema: a watch party. The host gives a .torrent (or a magnet link); the server downloads the film (15 GB at most) and
// streams it to everyone at the table while it is still downloading. Play / pause / seek are shared, subtitles can be added
// by anybody and each person turns them on for themselves. One cinema table at a time, one film playing at a time.
//
// The server keeps one film: the last one that finished downloading, as a plain file, so it can be picked again later (after
// the table was closed, say) without downloading it again. The moment another film starts downloading, the kept one is
// deleted. A download that is not finished when the host picks something else, or when the table closes, is thrown away.
//
// Unlike the other engines this one has a real-world side (the torrent client, a folder on disk, an http stream), kept in
// this module: the manager gives it init({ emit }) and the server wires the routes to the `http` object below.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const WebTorrent = require('webtorrent');

const MAX_BYTES = 15 * 1000 ** 3;         // the film, 15 GB at most
const MIN_FREE = 1 * 1000 ** 3;           // and a gigabyte of room left on the disk
const MAX_SUBS = 24, MAX_SUB_BYTES = 2_000_000;
const META_TIMEOUT = 90_000;
const UPLOAD_LIMIT = 2_000_000;           // bytes/s given back to the swarm: a polite leech, not a seedbox
const VIDEO = /\.(mp4|m4v|webm|mkv|mov|avi|ogv|wmv)$/i;
const SUB = /\.(srt|vtt|ass|ssa)$/i;
const MIME = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', ogv: 'video/ogg', avi: 'video/x-msvideo', wmv: 'video/x-ms-wmv' };
const DIR = process.env.WIRED_CINEMA || path.join(process.env.WIRED_DATA || path.join(__dirname, '..', 'data'), 'cinema');
const WARN = {
  mkv: 'mkv: it plays if the video is H.264 and the sound AAC / MP3 / Opus. Anything else gives no picture or no sound.',
  avi: 'avi: browsers can almost never play this format.',
  wmv: 'wmv: browsers can almost never play this format.',
};

// ffmpeg, when the server has it, converts what a browser cannot play (HEVC, AC3 / DTS sound, 10-bit…) on the fly
const HAS_FFMPEG = ['ffmpeg', 'ffprobe'].every(b => { try { return spawnSync(b, ['-version'], { stdio: 'ignore' }).status === 0; } catch { return false; } });
// the picture of a converted film: 1080p at most with a few cores, 720p on a small server; ?q=low (the player asks for it
// when the conversion cannot keep up with real time) is 480p
const MAX_H = os.cpus().length >= 8 ? 1080 : 720;
// The server converts films live for browsers only when asked to (WIRED_CINEMA_SERVER_CONVERT=1): it is CPU the server may not
// have, and a conversion slower than the film means endless buffering. The desktop app converts on the viewer's own computer.
const SERVER_CONVERT = HAS_FFMPEG && process.env.WIRED_CINEMA_SERVER_CONVERT === '1';
const MAX_COMPAT = 3;            // simultaneous conversions: it is the server's CPU doing the work
const TEXT_SUBS = new Set(['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text']); // picture-based subtitles (pgs, dvd) cannot be turned into text
const LANGS = { eng: 'English', fre: 'French', fra: 'French', spa: 'Spanish', ger: 'German', deu: 'German', ita: 'Italian', por: 'Portuguese', jpn: 'Japanese', rus: 'Russian', ara: 'Arabic', chi: 'Chinese', zho: 'Chinese', kor: 'Korean', dut: 'Dutch', nld: 'Dutch', pol: 'Polish', tur: 'Turkish', swe: 'Swedish', und: 'Subtitles' };
const BROWSER_VIDEO = new Set(['h264', 'vp8', 'vp9', 'av1']);
const BAD_AUDIO = new Set(['ac3', 'eac3', 'dts', 'truehd', 'mlp']);
let base = '';                   // this server's own address, for ffmpeg to read the film from (set by server.js)
let compatRunning = 0;
const procs = new Set();

const OPTIONS = [
  { key: 'control', label: 'Who can pause and seek', type: 'pick', def: 'all', choices: [['all', 'everybody at the table'], ['host', 'only the host']] },
];

// ── state ──
let client = null;
let emit = () => {};
let cur = null; // the film on screen: { id, key, dir, name, size, ext, state: 'metadata'|'downloading'|'ready'|'error', local, filePath, torrent, file, subFiles, subs, probe, … }
let game = null;
const lib = new Map(); // id → a finished film kept on disk: { id, name, size, ext, dir, filePath, addedAt, probe, subs }

const rmDir = d => { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} };
const playable = c => !!c && (c.state === 'downloading' || c.state === 'ready');

// ── the library, rebuilt from disk at start ──
// Whatever film file is in the cinema folder can be picked again: one with a valid fiche (meta.json) as it was, any other
// (a download an older version never finished recording, a fiche that does not match the file) as "unverified": it is offered,
// and if the file turns out to be cut short the player says so. Folders with no film in them are removed.
const MIN_FILM = 10_000_000;
function findFilm(dir, depth = 0) { // the biggest video file under dir
  let best = null;
  let names = [];
  try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch {}
  for (const d of names) {
    const f = path.join(dir, d.name);
    if (d.isDirectory() && depth < 4) { const sub = findFilm(f, depth + 1); if (sub && (!best || sub.size > best.size)) best = sub; }
    else if (d.isFile() && VIDEO.test(d.name) && !/^prepared\.tmp/.test(d.name)) {
      try { const st = fs.statSync(f); if (!best || st.size > best.size) best = { file: f, size: st.size, mtime: st.mtimeMs }; } catch {}
    }
  }
  return best;
}
function loadLibrary() {
  fs.mkdirSync(DIR, { recursive: true });
  for (const d of fs.readdirSync(DIR)) {
    const dir = path.join(DIR, d);
    try { if (!fs.statSync(dir).isDirectory()) { rmDir(dir); continue; } } catch { continue; }
    try { fs.rmSync(path.join(dir, 'prepared.tmp.mp4'), { force: true }); } catch {}
    let m = null;
    try { m = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')); } catch {}
    try {
      if (m) {
        const filePath = path.join(dir, m.rel);
        if (!path.relative(dir, filePath).startsWith('..') && fs.existsSync(filePath)) {
          const size = fs.statSync(filePath).size;
          lib.set(m.id, { id: m.id, name: m.name, size, ext: m.ext, dir, filePath, addedAt: m.addedAt, probe: m.probe || null, subs: m.subs || [], unverified: size !== m.size });
          continue;
        }
      }
      const found = findFilm(dir);
      if (!found || found.size < MIN_FILM) throw new Error('no film here');
      const base = path.basename(found.file);
      const entry = {
        id: d, name: base.replace(/\.[^.]+$/, '').replace(/[._]+/g, ' ').trim() || 'film', size: found.size, ext: path.extname(base).slice(1).toLowerCase(),
        dir, filePath: found.file, addedAt: found.mtime, probe: null, subs: [], unverified: true,
      };
      lib.set(entry.id, entry);
      saveMeta(entry);
    } catch { rmDir(dir); }
  }
}
loadLibrary();
function saveMeta(f) {
  try {
    fs.writeFileSync(path.join(f.dir, 'meta.json'), JSON.stringify({ id: f.id, name: f.name, size: f.size, ext: f.ext, rel: path.relative(f.dir, f.filePath), addedAt: f.addedAt, probe: f.probe, subs: f.subs }));
  } catch {}
}
const oldest = () => [...lib.values()].filter(f => f.id !== cur?.id).sort((a, b) => a.addedAt - b.addedAt)[0];
function removeFilm(f) { lib.delete(f.id); rmDir(f.dir); }
// free `need` bytes: the disk keeps a gigabyte of room and the library stays under its cap, the oldest films going first
function makeRoom(need) {
  const free = () => { try { const st = fs.statfsSync(DIR); return st.bavail * st.bsize; } catch { return Infinity; } };
  while (free() < need + MIN_FREE) { const o = oldest(); if (!o) return false; removeFilm(o); }
  return true;
}

function getClient() {
  if (!client) {
    client = new WebTorrent({ uploadLimit: UPLOAD_LIMIT, dht: true, lsd: true, utp: false });
    client.on('error', e => console.warn('[cinema] torrent client:', e.message));
  }
  return client;
}

// leave the film on screen: a download not finished is thrown away, a finished film stays in the library
function drop() {
  if (!cur) return;
  clearTimeout(cur.timer);
  const old = cur;
  cur = null;
  for (const p of procs) { try { p.kill('SIGKILL'); } catch {} }
  if (old.local) { try { old.torrent?.destroy(); } catch {} try { fs.rmSync(path.join(old.dir, 'prepared.tmp.mp4'), { force: true }); } catch {} return; }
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
function resetPlayback() { game.g.playing = false; game.g.pos = 0; game.g.at = Date.now(); }

// ── start a download: a .torrent file's bytes, or a magnet link ──
function load(input, by) {
  if (!game) throw new Error('open a cinema table first');
  drop();
  const id = crypto.randomUUID();
  const dir = path.join(DIR, id);
  fs.mkdirSync(dir, { recursive: true });
  cur = { id, key: crypto.randomBytes(16).toString('hex'), probe: null, dir, torrent: null, file: null, subFiles: new Map(), subs: [], open: 0, local: false, filePath: '', name: '', size: 0, state: 'metadata', error: '', by, stats: { progress: 0, speed: 0, peers: 0, eta: 0 } };
  resetPlayback();
  const mine = cur;
  const t = getClient().add(input, { path: dir });
  mine.torrent = t;
  if (process.env.WIRED_CINEMA_TEST_PEER) t.addPeer(process.env.WIRED_CINEMA_TEST_PEER); // (tests only: a seeder on this machine)
  mine.timer = setTimeout(() => { if (cur === mine && mine.state === 'metadata') fail('could not get the torrent info: no peer answered (dead torrent?)'); }, META_TIMEOUT);
  t.on('error', e => { if (cur === mine) fail(`torrent error: ${e.message}`); });
  t.on('ready', () => { if (cur === mine) chooseFile(mine); });
  t.on('done', () => { if (cur === mine && mine.file) finalize(mine); });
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
  // a new film is coming: the one kept from before is deleted now
  for (const old of [...lib.values()]) if (old.id !== c.id) removeFilm(old);
  if (!makeRoom(file.length)) return fail('not enough free disk space on the server for this film');
  // only the film (and its subtitle files) are wanted: the rest of the torrent is never downloaded
  t.files.forEach(f => f.deselect());
  t.deselect(0, t.pieces.length - 1, 0);
  file.select();
  for (const f of t.files) if (SUB.test(f.name) && f.length <= MAX_SUB_BYTES && (HAS_FFMPEG || !/\.(ass|ssa)$/i.test(f.name))) { f.select(); c.subFiles.set(f, false); }
  c.file = file;
  c.filePath = path.join(c.dir, file.path);
  c.name = path.basename(file.name).replace(/\.[^.]+$/, '').replace(/[._]+/g, ' ').trim() || 'film';
  c.size = file.length;
  c.ext = path.extname(file.name).slice(1).toLowerCase();
  c.state = 'downloading';
  bump();
  probe(c, 0);
  if (file.progress >= 1) finalize(c);
}

// the download is complete: the film becomes a plain file in the library and the torrent stops
function finalize(c) {
  if (cur !== c || c.local) return;
  c.local = true;
  c.state = 'ready';
  c.stats = { progress: 1, speed: 0, peers: 0, eta: 0 };
  // subtitle files that came with the torrent, read from disk now that everything is there
  for (const [sf, done] of c.subFiles) if (!done && sf.progress >= 1) { c.subFiles.set(sf, true); importSubFile(c, path.join(c.dir, sf.path), sf.name); }
  const entry = { id: c.id, name: c.name, size: c.size, ext: c.ext, dir: c.dir, filePath: c.filePath, addedAt: Date.now(), probe: c.probe, subs: c.subs };
  lib.set(c.id, entry);
  saveMeta(entry);
  for (const old of [...lib.values()]) if (old.id !== c.id) removeFilm(old); // only the last film stays
  // new requests read from the disk now; the torrent is let go once the streams already reading from it (the player's, ffmpeg's) are done
  maybeRelease(c);
  if (!c.probe) probe(c, 0); else maybeExtract(c);
  bump();
}

// a finished torrent is destroyed only when no stream is still reading through it (cutting one would stall the player)
function maybeRelease(c) {
  if (!c.local || !c.torrent || c.open > 0) return;
  try { c.torrent.destroy(); } catch {}
  c.torrent = null;
}

// ── a film from the library ──
function pickFromLibrary(id) {
  const f = lib.get(id);
  if (!f) return 'that film is no longer on the server';
  if (cur?.id === id) return;
  drop();
  cur = { id, key: crypto.randomBytes(16).toString('hex'), probe: f.probe, dir: f.dir, torrent: null, file: null, subFiles: new Map(), subs: f.subs, open: 0, local: true, filePath: f.filePath, name: f.name, size: f.size, ext: f.ext, state: 'ready', error: '', by: '', stats: { progress: 1, speed: 0, peers: 0, eta: 0 }, embeddedDone: true };
  resetPlayback();
  game.g.subRev++;
  if (!f.probe) { cur.embeddedDone = false; probe(cur, 0); }
  else if (!Number.isInteger(f.probe.aindex) || !Number.isInteger(f.probe.vindex)) { cur.probe = null; probe(cur, 0); } // kept by an older version: read the streams again
  else maybePrepare(cur);
  bump();
}

// what is inside the film (codecs, length): read by ffprobe (from disk, or through our own stream while it downloads)
function probe(c, attempt) {
  if (!HAS_FFMPEG || !base || cur !== c || attempt > 4) return;
  const src = c.local ? c.filePath : `${base}/cinema/stream?f=${c.id}&k=${c.key}`;
  const p = spawn('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', src], { stdio: ['ignore', 'pipe', 'ignore'] });
  procs.add(p);
  let out = '';
  const timer = setTimeout(() => p.kill('SIGKILL'), 90_000);
  p.stdout.on('data', d => { if (out.length < 400_000) out += d; });
  p.on('close', () => {
    clearTimeout(timer);
    procs.delete(p);
    if (cur !== c) return;
    try {
      const j = JSON.parse(out);
      // the real picture (a cover image attached to an mkv is a "video" stream too) and the audio to use: the default one, else the first
      const v = j.streams.find(x => x.codec_type === 'video' && !x.disposition?.attached_pic) || j.streams.find(x => x.codec_type === 'video');
      const audios = j.streams.filter(x => x.codec_type === 'audio');
      const a = audios.find(x => x.disposition?.default) || audios[0];
      const tracks = j.streams.filter(x => x.codec_type === 'subtitle');
      c.probe = {
        vcodec: v?.codec_name || '', pix: v?.pix_fmt || '', acodec: a?.codec_name || '', duration: +j.format?.duration || 0,
        vindex: v?.index ?? 0, aindex: a?.index ?? -1,
        // the subtitle tracks inside the film: text ones can be pulled out once the file is complete
        subs: tracks.map((x, i) => ({ i, codec: x.codec_name, lang: x.tags?.language || '', title: x.tags?.title || '', forced: !!x.disposition?.forced })).filter(x => TEXT_SUBS.has(x.codec)),
        bitmapSubs: tracks.filter(x => !TEXT_SUBS.has(x.codec)).length,
      };
      const entry = lib.get(c.id);
      if (entry) { entry.probe = c.probe; saveMeta(entry); }
      maybeExtract(c);
      bump();
    } catch { setTimeout(() => probe(c, attempt + 1), 15_000); }
  });
}
// which streams to take: the ones the probe found, else the first video and the first audio (if any)
const vmap = pr => ['-map', Number.isInteger(pr?.vindex) ? `0:${pr.vindex}` : '0:v:0'];
const amap = pr => ['-map', Number.isInteger(pr?.aindex) && pr.aindex >= 0 ? `0:${pr.aindex}` : '0:a:0?'];
const needsConversion = pr => !!pr && (!BROWSER_VIDEO.has(pr.vcodec) || (pr.vcodec === 'h264' && pr.pix && pr.pix !== 'yuv420p') || BAD_AUDIO.has(pr.acodec));
async function maybeExtract(c) {
  if (c.local && c.probe && !c.embeddedDone) {
    c.embeddedDone = true;
    if (c.probe.subs.length) await extractEmbedded(c);
  }
  maybePrepare(c);
}

// ── a film no browser can play as it is (HEVC, E-AC-3 / DTS sound…) is converted ONCE, when it is complete, into a plain
// H.264 / AAC mp4 that replaces the original. After that every viewer plays it straight from the disk: no live conversion
// to keep up with, instant seeking, and it works wherever a browser plays mp4 (Linux included). Until then, the live
// conversion (see compat below) is the stop-gap.
async function maybePrepare(c) {
  if (process.env.WIRED_CINEMA_PREPARE !== '1') return; // opt-in: it costs the server's CPU for as long as the film is long
  if (!HAS_FFMPEG || cur !== c || !c.local || !c.probe || c.preparing || c.prepared || !needsConversion(c.probe)) return;
  if (!c.probe.duration) return; // unknown length: no progress to show, leave the live conversion
  try { const st = fs.statfsSync(DIR); if (st.bavail * st.bsize < c.size + MIN_FREE) return; } catch {}
  c.preparing = true;
  c.prepare = { pct: 0, speed: 0, eta: 0 };
  bump();
  const pr = c.probe;
  const out = path.join(c.dir, 'prepared.tmp.mp4');
  const copyVideo = pr.vcodec === 'h264' && pr.pix === 'yuv420p';
  const video = copyVideo ? ['-c:v', 'copy'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-vf', `scale=-2:'min(${MAX_H},ih)'`];
  const args = ['-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', '-y', '-i', c.filePath,
    ...vmap(pr), ...amap(pr), '-sn', '-dn', ...video,
    '-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-movflags', '+faststart', out];
  const ff = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  procs.add(ff);
  try { os.setPriority(ff.pid, 10); } catch {} // a conversion that takes a while must not starve the server
  let errText = '', last = 0;
  ff.stderr.on('data', d => { errText = (errText + d).slice(-400); });
  ff.stdout.on('data', d => {
    const t = /out_time_us=(\d+)/.exec(String(d)), sp = /speed=\s*([\d.]+)x/.exec(String(d));
    if (t) {
      const done = +t[1] / 1e6;
      c.prepare.pct = Math.min(99, Math.round((done / pr.duration) * 100));
      if (sp) { c.prepare.speed = +sp[1]; c.prepare.eta = c.prepare.speed ? Math.round((pr.duration - done) / c.prepare.speed) : 0; }
      if (Date.now() - last > 2000) { last = Date.now(); bump(); }
    }
  });
  const code = await new Promise(r => { ff.on('close', r); ff.on('error', () => r(-1)); });
  procs.delete(ff);
  c.preparing = false;
  if (cur !== c) { try { fs.rmSync(out, { force: true }); } catch {} return; } // the host moved on
  if (code !== 0) {
    console.warn('[cinema] preparing the film failed:', errText.trim().split('\n').pop());
    try { fs.rmSync(out, { force: true }); } catch {}
    c.prepare = null;
    c.convertError = `could not prepare the film: ${errText.trim().split('\n').pop() || 'ffmpeg failed'}`.slice(0, 200);
    return bump();
  }
  // the converted file takes the film's place
  try { c.torrent?.destroy(); } catch {} // (nothing reads the original any more)
  c.torrent = null;
  const final = path.join(c.dir, 'film.mp4');
  const old = c.filePath;
  fs.renameSync(out, final);
  if (old !== final) { try { fs.rmSync(old, { force: true }); } catch {} }
  c.filePath = final;
  c.size = fs.statSync(final).size;
  c.ext = 'mp4';
  c.probe = { ...pr, vcodec: 'h264', pix: 'yuv420p', acodec: 'aac', vindex: 0, aindex: pr.aindex < 0 ? -1 : 1 };
  c.prepared = true;
  c.prepare = null;
  c.convertError = '';
  const entry = lib.get(c.id);
  if (entry) { Object.assign(entry, { filePath: final, size: c.size, ext: 'mp4', probe: c.probe }); saveMeta(entry); }
  bump();
}

// run ffmpeg once: bytes in (optional), bytes out
function ffrun(args, input) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args], { stdio: ['pipe', 'pipe', 'ignore'] });
    procs.add(p);
    const out = [];
    const timer = setTimeout(() => p.kill('SIGKILL'), 120_000);
    p.stdout.on('data', d => out.push(d));
    p.on('error', reject);
    p.on('close', code => { clearTimeout(timer); procs.delete(p); code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg ${code}`)); });
    p.stdin.on('error', () => {});
    p.stdin.end(input);
  });
}
// the subtitle tracks inside the film, as separate subtitles, once the whole file is on disk
async function extractEmbedded(c) {
  for (const sb of (c.probe?.subs || []).slice(0, 12)) {
    if (cur !== c) return;
    try {
      const vtt = await ffrun(['-i', c.filePath, '-map', `0:s:${sb.i}`, '-f', 'webvtt', 'pipe:1']);
      const lang = LANGS[sb.lang] || sb.lang || 'Subtitles';
      addSub('film', '', vtt, `${lang}${sb.title && sb.title.toLowerCase() !== lang.toLowerCase() ? ` – ${sb.title}` : ''}${sb.forced ? ' (forced)' : ''}`);
    } catch (e) { console.warn('[cinema] subtitle track', sb.i, 'not extracted:', e.message); }
  }
}
async function importSubFile(c, file, name) {
  try {
    let buf = fs.readFileSync(file);
    if (/\.(ass|ssa)$/i.test(name)) buf = await ffrun(['-i', 'pipe:0', '-f', 'webvtt', 'pipe:1'], buf);
    if (cur === c) addSub('torrent', name, buf);
  } catch {}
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
  if (cur.subs.length >= MAX_SUBS) throw new Error('too many subtitle files for this film');
  const vtt = toVtt(buf);
  const name = String(label || filename || 'subtitles').replace(/\.[^.]+$/, '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 40) || 'subtitles';
  const sub = { id: crypto.randomUUID(), label: name, by, vtt };
  cur.subs.push(sub);
  game.g.subRev++;
  const entry = lib.get(cur.id);
  if (entry) saveMeta(entry); // the subtitles of a kept film are kept with it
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
    // the library: only the host
    if (typeof a.library === 'string' || typeof a.deleteFilm === 'string') {
      if (who !== g.host) return 'only the host picks the film';
      if (typeof a.library === 'string') return pickFromLibrary(a.library);
      const f = lib.get(a.deleteFilm);
      if (!f) return;
      if (cur?.id === f.id) return 'that film is on: pick another one first';
      removeFilm(f);
      return;
    }
    if (!playable(cur)) return 'no film is ready';
    if (g.opts.control === 'host' && who !== g.host) return 'only the host controls the film';
    const now = Date.now();
    const at = s.playing ? s.pos + (now - s.at) / 1000 : s.pos;
    if (typeof a.play === 'boolean') { s.pos = at; s.playing = a.play; }
    else if (Number.isFinite(+a.seek)) s.pos = Math.max(0, +a.seek);
    else if (Number.isFinite(+a.skip)) s.pos = Math.max(0, at + Math.max(-600, Math.min(600, +a.skip)));
    else if (typeof a.removeSub === 'string') {
      const sub = cur.subs.find(x => x.id === a.removeSub);
      if (!sub || (sub.by !== who && g.host !== who)) return 'you cannot remove that';
      cur.subs.splice(cur.subs.indexOf(sub), 1);
      s.subRev++;
      const entry = lib.get(cur.id);
      if (entry) saveMeta(entry);
      return;
    } else return 'unknown action';
    s.at = now;
    s.seq++;
    s.event = '';
  },
  leave() {},

  // once a second: the download's figures; true = tell the table
  tick() {
    if (!cur || !cur.torrent || cur.state !== 'downloading') return false;
    const t = cur.torrent, f = cur.file;
    // (the torrent's 'done' event is not always sent: a file that is all there is complete)
    if (f.progress >= 1 && !cur.local) { finalize(cur); return true; }
    const before = JSON.stringify(cur.stats);
    cur.stats = { progress: +f.progress.toFixed(4), speed: Math.round(t.downloadSpeed), peers: t.numPeers, eta: f.progress < 1 ? Math.round((t.timeRemaining || 0) / 1000) : 0 };
    // subtitle files that came with the torrent become subtitles as soon as they are complete (they are small)
    for (const [sf, done] of cur.subFiles) {
      if (done || sf.progress < 1) continue;
      cur.subFiles.set(sf, true);
      const mine = cur, chunks = [];
      sf.createReadStream().on('data', c => chunks.push(c)).on('end', async () => {
        try {
          let buf = Buffer.concat(chunks);
          if (/\.(ass|ssa)$/i.test(sf.name)) buf = await ffrun(['-i', 'pipe:0', '-f', 'webvtt', 'pipe:1'], buf);
          if (cur === mine) addSub('torrent', sf.name, buf);
        } catch {}
      });
    }
    return before !== JSON.stringify(cur.stats);
  },

  view(g) {
    const s = g.g;
    if (!s) return null;
    const film = cur ? {
      id: cur.id, state: cur.state, error: cur.error, name: cur.name, size: cur.size, ext: cur.ext || '', warn: WARN[cur.ext] || '',
      ...cur.stats, by: cur.by,
      compat: SERVER_CONVERT,                               // the server can convert for browsers
      duration: cur.probe?.duration || 0,
      codecs: cur.probe ? `${cur.probe.vcodec || '?'} / ${cur.probe.acodec || 'no sound'}` : '',
      vcodec: cur.probe?.vcodec || '', pix: cur.probe?.pix || '', acodec: cur.probe?.acodec || '', vindex: Number.isInteger(cur.probe?.vindex) ? cur.probe.vindex : -1, aindex: Number.isInteger(cur.probe?.aindex) ? cur.probe.aindex : -1,
      convertError: cur.convertError || '', convertSpeed: cur.convertSpeed || 0,
      prepare: cur.prepare || null, prepared: !!cur.prepared,
      convert: needsConversion(cur.probe),                  // this film will not play as it is: start in converted mode
      subsInside: cur.probe?.subs?.length || 0, subsPending: cur.probe && !cur.embeddedDone ? cur.probe.subs.length : 0, bitmapSubs: cur.probe?.bitmapSubs || 0,
    } : null;
    return {
      film, playing: s.playing, pos: s.pos, at: s.at, seq: s.seq, event: s.event, control: g.opts.control,
      subs: (cur?.subs || []).map(x => ({ id: x.id, label: x.label, by: x.by })),
      library: [...lib.values()].sort((a, b) => b.addedAt - a.addedAt).map(f => ({ id: f.id, name: f.name, size: f.size, at: f.addedAt, current: cur?.id === f.id, unverified: !!f.unverified })),
    };
  },

  // ── what the http routes need (see server.js) ──
  http: {
    load, addSub,
    setBase: b => { base = b; },
    keyOk: k => !!cur && typeof k === 'string' && k.length === 32 && k === cur.key,
    sub: id => cur?.subs.find(x => x.id === id)?.vtt || null,
    // the film converted to H.264 / AAC, as fragmented mp4, starting at ?t= seconds (a seek = a new request)
    compat(req, res) {
      const c = cur;
      if (!playable(c) || req.query.f !== c.id || !SERVER_CONVERT || !base) return res.status(404).end();
      if (compatRunning >= MAX_COMPAT) { c.convertError = `the server is already converting for ${MAX_COMPAT} viewers: try again in a moment`; bump(); return res.status(503).type('text').send(c.convertError); }
      const t = Math.max(0, Math.min(1e5, +req.query.t || 0));
      const pr = c.probe;
      const copyVideo = pr?.vcodec === 'h264' && pr.pix === 'yuv420p' && t < 1; // the picture is fine: only the sound needs converting
      const low = req.query.q === 'low';
      const maxH = low ? 480 : MAX_H;
      const video = copyVideo ? ['-c:v', 'copy'] : ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', low ? '30' : '24', '-pix_fmt', 'yuv420p', '-g', '48', '-vf', `scale=-2:'min(${maxH},ih)'`];
      const input = c.local ? c.filePath : `${base}/cinema/stream?f=${c.id}&k=${c.key}`;
      const args = ['-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:2', ...(t ? ['-ss', String(t)] : []), '-i', input,
        ...vmap(pr), ...amap(pr), '-sn', '-dn', ...video, '-c:a', 'aac', '-b:a', '160k', '-ac', '2',
        '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', 'pipe:1'];
      const ff = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
      procs.add(ff);
      compatRunning++;
      let done = false, sent = false, gone = false, errText = '';
      const finish = () => {
        if (done) return;
        done = true; compatRunning--; procs.delete(ff);
        try { ff.kill('SIGKILL'); } catch {}
        if (!sent && !gone) { // nothing was ever produced: say why, to the player and to the table
          const why = errText.trim().split('\n').filter(Boolean).pop() || 'ffmpeg stopped without a picture';
          if (cur === c) { c.convertError = why.slice(0, 200); bump(); }
          if (!res.headersSent) res.status(500).type('text').send(why);
        }
        res.end();
      };
      // the status line goes out with the first bytes: a conversion that fails at once is an error, not an empty film
      ff.stdout.once('data', chunk => {
        sent = true;
        if (c.convertError && cur === c) { c.convertError = ''; bump(); }
        res.status(200).set({ 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' });
        res.write(chunk);
        ff.stdout.pipe(res);
      });
      // -progress lines (key=value) tell how fast it converts: speed=1.2x means 1.2 seconds of film per second
      let lastBump = 0;
      ff.stderr.on('data', d => {
        for (const line of String(d).split('\n')) {
          const m = /^speed=\s*([\d.]+)x/.exec(line);
          if (m) {
            c.convertSpeed = +m[1];
            if (Date.now() - lastBump > 2000) { lastBump = Date.now(); bump(); }
          } else if (line.trim() && !/^(frame|fps|stream_|bitrate|total_size|out_time|dup_frames|drop_frames|speed|progress)=?/.test(line)) {
            errText = (errText + line + '\n').slice(-600);
            console.warn('[cinema] ffmpeg:', line.trim().slice(0, 200));
          }
        }
      });
      ff.on('close', finish);
      ff.on('error', e => { errText = e.message; finish(); });
      res.on('close', () => { gone = true; finish(); });
    },
    // a Range-aware stream of the film: from disk once it is complete, from the torrent (pieces fetched in the order the
    // player asks for them) while it downloads
    stream(req, res) {
      const c = cur;
      if (!playable(c) || req.query.f !== c.id) return res.status(404).end();
      const size = c.size;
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
      // from the disk once the film is complete; through the torrent while it downloads (and then counted, see maybeRelease)
      const viaTorrent = !c.local && c.file;
      const stream = viaTorrent ? c.file.createReadStream({ start, end }) : fs.createReadStream(c.filePath, { start, end });
      if (viaTorrent) c.open++;
      stream.on('error', () => res.destroy());
      res.on('close', () => { stream.destroy(); if (viaTorrent) { c.open--; maybeRelease(c); } });
      stream.pipe(res);
    },
  },
};
module.exports = E;
module.exports._toVtt = toVtt;
