// WIRED — desktop app. A window onto your Wired server, with microphone, camera and screen sharing allowed.
// The server address comes from (in order): the WIRED_URL environment variable, the one saved by the connect screen,
// or config.json shipped inside the app. Menu → "Change server" brings the connect screen back.
const { app, BrowserWindow, Menu, session, shell, ipcMain, desktopCapturer, dialog } = require('electron');
const { autoUpdater } = require('electron-updater');
const fs = require('fs');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const path = require('path');

if (!app.requestSingleInstanceLock()) app.quit();
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required'); // the ambience and sounds play without a click first
if (process.platform === 'linux') app.commandLine.appendSwitch('enable-features', 'WebRTCPipeWireCapturer'); // screen sharing on Wayland

const SAVED = () => path.join(app.getPath('userData'), 'server.json');
const readJSON = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };
const normalize = raw => {
  let s = String(raw || '').trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try { const u = new URL(s); return /^https?:$/.test(u.protocol) ? u.origin : null; } catch { return null; }
};
const serverUrl = () => normalize(process.env.WIRED_URL) || normalize(readJSON(SAVED()).url) || normalize(readJSON(path.join(__dirname, 'config.json')).url);

let win = null;
const connectScreen = error => win.loadFile(path.join(__dirname, 'connect.html'), error ? { query: { error } } : undefined);
function load() {
  const url = serverUrl();
  if (!url) return connectScreen();
  win.loadURL(`${url}/`).catch(() => {});
}

function create() {
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 720, minHeight: 520, backgroundColor: '#05060d', titleBarStyle: 'hidden', trafficLightPosition: { x: 16, y: 13 },
    titleBarOverlay: process.platform === 'darwin' ? false : { color: '#050506', symbolColor: '#c8b993', height: 40 },
    title: 'Wired', icon: path.join(__dirname, 'build', 'icon.png'), autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' },
  });
  win.on('page-title-updated', e => e.preventDefault()); // the title stays "Wired" (the page's own shows unread counts in the tab)
  win.webContents.setWindowOpenHandler(({ url }) => {
    const here = serverUrl();
    if (here && new URL(url).origin === here) return { action: 'allow' };
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { // only our server (and the connect screen) inside the window
    const here = serverUrl();
    if (url.startsWith('file:') || (here && new URL(url).origin === here)) return;
    e.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });
  win.webContents.on('did-fail-load', (_e, code, desc, _url, isMain) => {
    if (!isMain || code === -3) return; // -3: a navigation replaced by another one
    connectScreen(`could not reach the server (${desc}). check the address.`);
  });
  load();
}


// ── updates: read from the latest GitHub release of the (public) repo, where the build workflow puts latest*.yml next to the installers.
// WIRED_UPDATE_URL overrides it (for example to serve the files from your own server). ──
// Windows and Linux (AppImage) update themselves; macOS builds are not signed, so there the app only says a new
// version exists and opens the downloads page.
let updateAsked = false;
function checkUpdates(manual = false) {
  const base = serverUrl();
  if (!base || !app.isPackaged) return manual && dialog.showMessageBox(win, { message: 'updates only work in the installed app.' });
  autoUpdater.setFeedURL({ provider: 'generic', url: process.env.WIRED_UPDATE_URL || 'https://github.com/wipeey/wired/releases/latest/download' });
  autoUpdater.autoDownload = process.platform !== 'darwin';
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.removeAllListeners();
  autoUpdater.on('update-available', info => {
    if (process.platform !== 'darwin') return;
    if (updateAsked && !manual) return;
    updateAsked = true;
    dialog.showMessageBox(win, { type: 'info', message: `Wired ${info.version} is available`, detail: 'Download the new version from the downloads page.', buttons: ['Open downloads', 'Later'], defaultId: 0 })
      .then(r => { if (r.response === 0) shell.openExternal(`${base}/downloads`); });
  });
  autoUpdater.on('update-not-available', () => { if (manual) dialog.showMessageBox(win, { message: `Wired ${app.getVersion()} is up to date.` }); });
  autoUpdater.on('update-downloaded', info => {
    dialog.showMessageBox(win, { type: 'info', message: `Wired ${info.version} is ready`, detail: 'Restart now to finish the update, or it installs when you quit.', buttons: ['Restart now', 'Later'], defaultId: 0 })
      .then(r => { if (r.response === 0) autoUpdater.quitAndInstall(); });
  });
  autoUpdater.on('error', e => { console.warn('[updater]', e?.message || e); if (manual) dialog.showMessageBox(win, { type: 'warning', message: 'could not check for updates', detail: String(e?.message || e).slice(0, 300) }); });
  autoUpdater.checkForUpdates().catch(() => {});
}


// ── the cinema, on this computer: films the browser engine inside Electron cannot play (HEVC, E-AC-3 / DTS sound…, which
// Chromium on Linux has no decoder for) are converted here, by an ffmpeg that travels with the app (Linux) or the system's,
// from the film's own stream on the Wired server. The server does no work, the picture is as good as the original.
// The converted stream is served to the page on 127.0.0.1, behind a key only this app's pages know.
// ffmpeg never touches the network itself: the static ffmpeg we bundle crashes (SEGV) on https / DNS on some Linux systems, so
// this app fetches the film (Node does it fine, with the session's cookie) and hands ffmpeg a plain http://127.0.0.1 address.
function ffmpegBin() {
  if (process.env.WIRED_FFMPEG) return process.env.WIRED_FFMPEG;
  try { const p = (require('ffmpeg-static') || '').replace('app.asar', 'app.asar.unpacked'); if (p && fs.existsSync(p)) return p; } catch {}
  return 'ffmpeg';
}
let ffmpegOk = null;
const canConvert = () => (ffmpegOk ??= (() => { try { return spawnSync(ffmpegBin(), ['-version'], { stdio: 'ignore' }).status === 0; } catch { return false; } })());
const conv = { port: 0, key: crypto.randomBytes(16).toString('hex'), server: null };
const cookieFor = async origin => (await session.defaultSession.cookies.get({ url: origin })).map(c => `${c.name}=${c.value}`).join('; ');

function startConverter() {
  if (conv.server) return;
  conv.server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.searchParams.get('k') !== conv.key) return res.writeHead(404).end();
      const origin = serverUrl();
      // the film itself, from the Wired server (Range supported, so ffmpeg can seek)
      if (u.pathname === '/s') {
        const target = new URL(u.searchParams.get('p') || '', origin);
        if (!origin || target.origin !== origin) return res.writeHead(403).end();
        const up = (target.protocol === 'https:' ? https : http).get(target, { headers: { cookie: await cookieFor(origin), ...(req.headers.range ? { range: req.headers.range } : {}) } }, r => {
          const h = {};
          for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges']) if (r.headers[k]) h[k] = r.headers[k];
          res.writeHead(r.statusCode || 502, h);
          r.pipe(res);
          res.on('close', () => r.destroy());
        });
        up.on('error', () => { try { res.writeHead(502).end(); } catch {} });
        res.on('close', () => up.destroy());
        return;
      }
      if (u.pathname !== '/t') return res.writeHead(404).end();
      const src = new URL(u.searchParams.get('src') || '', origin);
      if (!origin || src.origin !== origin) return res.writeHead(403).end();
      const num = (k, d) => (Number.isFinite(+u.searchParams.get(k)) && u.searchParams.get(k) !== null ? +u.searchParams.get(k) : d);
      const t = Math.max(0, num('t', 0)), vi = num('vi', -1), ai = num('ai', -1); // -1: not known, ffmpeg picks the first of each
      const copy = u.searchParams.get('copy') === '1' && t < 1; // the picture is fine (H.264): only the sound is converted
      const video = copy ? ['-c:v', 'copy'] : ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '22', '-pix_fmt', 'yuv420p', '-g', '48', '-vf', "scale=-2:'min(1080,ih)'"];
      const local = `http://127.0.0.1:${conv.port}/s?k=${conv.key}&p=${encodeURIComponent(src.pathname + src.search)}`;
      const args = ['-hide_banner', '-loglevel', 'error', ...(t ? ['-ss', String(t)] : []), '-i', local,
        '-map', vi >= 0 ? `0:${vi}` : '0:v:0', '-map', ai >= 0 ? `0:${ai}` : '0:a:0?', '-sn', '-dn', ...video, '-c:a', 'aac', '-b:a', '192k', '-ac', '2',
        '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', 'pipe:1'];
      const ff = spawn(ffmpegBin(), args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let sent = false, err = '';
      ff.stderr.on('data', d => { err = (err + d).slice(-400); });
      ff.stdout.once('data', chunk => { sent = true; res.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' }); res.write(chunk); ff.stdout.pipe(res); });
      ff.on('close', () => { if (!sent && !res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' }).end(err.trim().split('\n').pop() || 'ffmpeg failed'); else res.end(); });
      ff.on('error', e => { if (!res.headersSent) res.writeHead(502).end(e.message); });
      res.on('close', () => { try { ff.kill('SIGKILL'); } catch {} });
    } catch { try { res.writeHead(500).end(); } catch {} }
  });
  conv.server.listen(0, '127.0.0.1', () => { conv.port = conv.server.address().port; });
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(() => {
  const ses = session.defaultSession;
  ses.setUserAgent(`${ses.getUserAgent()} WiredDesktop/${app.getVersion()}`);
  const allowed = new Set(['media', 'display-capture', 'notifications', 'fullscreen', 'clipboard-sanitized-write', 'audioCapture', 'videoCapture', 'speaker-selection']);
  const trusted = u => { try { return new URL(u).origin === serverUrl(); } catch { return false; } };
  ses.setPermissionRequestHandler((wc, perm, cb, details) => cb(allowed.has(perm) && trusted(details.requestingUrl || wc.getURL())));
  ses.setPermissionCheckHandler((wc, perm, origin) => allowed.has(perm) && trusted(origin));
  // screen sharing: the main screen (with its sound where the system offers it)
  ses.setDisplayMediaRequestHandler((_req, cb) => {
    desktopCapturer.getSources({ types: ['screen', 'window'] }).then(src => cb({ video: src[0], audio: 'loopback' }), () => cb({}));
  }, { useSystemPicker: true });

  ipcMain.on('desktop:version', e => { e.returnValue = app.getVersion(); });
  ipcMain.handle('desktop:server', () => serverUrl());
  ipcMain.handle('desktop:set-server', (_e, raw) => {
    const url = normalize(raw);
    if (!url) return { error: 'that does not look like an address' };
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(SAVED(), JSON.stringify({ url }));
    load();
    return {};
  });
  ipcMain.on('desktop:change-server', () => connectScreen());
  ipcMain.on('desktop:titlebar', (_e, o) => { // the page tells the window controls the theme's colours
    const hex = c => (/^#[0-9a-f]{3,8}$/i.test(String(c)) ? c : null);
    if (process.platform === 'darwin' || !win || !hex(o?.color) || !hex(o?.symbolColor)) return;
    try { win.setTitleBarOverlay({ color: o.color, symbolColor: o.symbolColor, height: 40 }); } catch {}
  });

  // the cinema's local conversion (see above)
  ipcMain.on('cinema:can-convert', e => { e.returnValue = canConvert(); });
  ipcMain.handle('cinema:convert-url', async (_e, o = {}) => {
    if (!canConvert()) return null;
    startConverter();
    for (let i = 0; i < 50 && !conv.port; i++) await new Promise(r => setTimeout(r, 20));
    if (!conv.port) return null;
    const q = new URLSearchParams({ k: conv.key, src: String(o.src || ''), t: String(+o.t || 0), copy: o.copy ? '1' : '0', vi: String(+o.vi || 0), ai: String(Number.isFinite(+o.ai) ? +o.ai : -1) });
    return `http://127.0.0.1:${conv.port}/t?${q}`;
  });
  // the length of a film (when the server has no ffprobe): ffmpeg prints it
  ipcMain.handle('cinema:duration', async (_e, srcPath) => {
    if (!canConvert()) return 0;
    const origin = serverUrl();
    try {
      const src = new URL(String(srcPath), origin);
      if (src.origin !== origin) return 0;
      startConverter();
      for (let i = 0; i < 50 && !conv.port; i++) await new Promise(r => setTimeout(r, 20));
      const local = `http://127.0.0.1:${conv.port}/s?k=${conv.key}&p=${encodeURIComponent(src.pathname + src.search)}`;
      const r = await new Promise(done => { // (async, not spawnSync: the proxy above lives in this very process)
        const ff = spawn(ffmpegBin(), ['-hide_banner', '-i', local], { stdio: ['ignore', 'ignore', 'pipe'] });
        let err = '';
        ff.stderr.on('data', d => { err += d; });
        const to = setTimeout(() => ff.kill('SIGKILL'), 60_000);
        ff.on('close', () => { clearTimeout(to); done({ stderr: err }); });
        ff.on('error', () => { clearTimeout(to); done({ stderr: '' }); });
      });
      const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(r.stderr || '');
      return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : 0;
    } catch { return 0; }
  });
  ipcMain.on('desktop:check-updates', () => checkUpdates(true));

  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Wired', submenu: [
      { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => win?.webContents.reload() },
      { label: 'Check for updates…', click: () => checkUpdates(true) },
      { label: 'Change server…', accelerator: 'CmdOrCtrl+Shift+S', click: () => win && connectScreen() },
      { label: 'Fullscreen', accelerator: 'F11', click: () => win?.setFullScreen(!win.isFullScreen()) },
      { type: 'separator' }, { role: 'quit' },
    ] },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { role: 'toggleDevTools' }] },
  ]));
  create();
  setTimeout(() => checkUpdates(), 15_000);
  setInterval(() => checkUpdates(), 4 * 3_600_000);
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) create(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
