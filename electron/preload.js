// the page knows it lives in the desktop app (the downloads page and its links hide themselves)
const { contextBridge, ipcRenderer, webFrame } = require('electron');
contextBridge.exposeInMainWorld('wiredDesktop', {
  platform: process.platform,
  setTitleBar: o => ipcRenderer.send('desktop:titlebar', o),
  canConvert: ipcRenderer.sendSync('cinema:can-convert'),
  localConvert: o => ipcRenderer.invoke('cinema:convert-url', o),
  localDuration: src => ipcRenderer.invoke('cinema:duration', src),
  version: ipcRenderer.sendSync('desktop:version'),
  setServer: url => ipcRenderer.invoke('desktop:set-server', url),
  currentServer: () => ipcRenderer.invoke('desktop:server'),
  setZoom: f => webFrame.setZoomFactor(Math.max(0.5, Math.min(2, +f || 1))),
  getZoom: () => webFrame.getZoomFactor(),
  checkUpdates: () => ipcRenderer.send('desktop:check-updates'),
  changeServer: () => ipcRenderer.send('desktop:change-server'),
});
