// WIRED — desktop app. A window onto your Wired server, with microphone, camera and screen sharing allowed.
// The server address comes from (in order): the WIRED_URL environment variable, the one saved by the connect screen,
// or config.json shipped inside the app. Menu → "Change server" brings the connect screen back.
const { app, BrowserWindow, Menu, session, shell, ipcMain, desktopCapturer, dialog } = require('electron');
const { autoUpdater } = require('electron-updater');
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
