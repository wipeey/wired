// WIRED — desktop app. A window onto your Wired server, with microphone, camera and screen sharing allowed.
// The server address comes from (in order): the WIRED_URL environment variable, the one saved by the connect screen,
// or config.json shipped inside the app. Menu → "Change server" brings the connect screen back.
const { app, BrowserWindow, Menu, session, shell, ipcMain, desktopCapturer } = require('electron');
const fs = require('fs');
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
    width: 1360, height: 860, minWidth: 720, minHeight: 520, backgroundColor: '#05060d', title: 'Wired', icon: path.join(__dirname, 'build', 'icon.png'), autoHideMenuBar: true,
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

  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Wired', submenu: [
      { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => win?.webContents.reload() },
      { label: 'Change server…', accelerator: 'CmdOrCtrl+Shift+S', click: () => win && connectScreen() },
      { label: 'Fullscreen', accelerator: 'F11', click: () => win?.setFullScreen(!win.isFullScreen()) },
      { type: 'separator' }, { role: 'quit' },
    ] },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { role: 'toggleDevTools' }] },
  ]));
  create();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) create(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
