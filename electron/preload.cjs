// Exposes a narrow, typed bridge (window.vellora) to the renderer.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vellora', {
  platform: process.platform,
  openFiles: (opts) => ipcRenderer.invoke('vellora:open', opts),
  saveFile: (opts) => ipcRenderer.invoke('vellora:save', opts),
  writeFile: (p, data) => ipcRenderer.invoke('vellora:write', p, data),
  readFile: (p) => ipcRenderer.invoke('vellora:read', p),
  onOpenFile: (cb) => ipcRenderer.on('vellora:open-file', (_e, f) => cb(f)),
  onMenu: (cb) => ipcRenderer.on('vellora:menu', (_e, cmd) => cb(cmd)),
  setTitle: (t) => ipcRenderer.send('vellora:title', t),
  printPdf: (data) => ipcRenderer.invoke('vellora:print', data),
  revealInFolder: (p) => ipcRenderer.send('vellora:reveal', p),
  setDirty: (d) => ipcRenderer.send('vellora:dirty', d),
});
