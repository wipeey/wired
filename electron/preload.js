// the page knows it lives in the desktop app (the downloads page and its links hide themselves)
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('wiredDesktop', {
  version: ipcRenderer.sendSync('desktop:version'),
  setServer: url => ipcRenderer.invoke('desktop:set-server', url),
  currentServer: () => ipcRenderer.invoke('desktop:server'),
  changeServer: () => ipcRenderer.send('desktop:change-server'),
});
