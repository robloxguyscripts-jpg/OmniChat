'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('omni', {
  platform: process.platform,
  minimize: () => ipcRenderer.invoke('window:minimize'),
  maximize: () => ipcRenderer.invoke('window:maximize'),
  togglePin: () => ipcRenderer.invoke('window:toggle-pin'),
  close: () => ipcRenderer.invoke('window:close'),
  version: () => ipcRenderer.invoke('app:version'),
  configure: (options) => ipcRenderer.invoke('app:configure', options),
  signInWithBrowser: () => ipcRenderer.invoke('auth:browser'),
  onAuthPopup: (callback) => { ipcRenderer.on('auth:popup', () => callback()); },
  vault: {
    seal: (text) => ipcRenderer.sendSync('vault:seal', text),
    open: (value) => ipcRenderer.sendSync('vault:open', value)
  },
  code: {
    run: (lang, code) => ipcRenderer.invoke('code:run', { lang, code }),
    download: (lang) => ipcRenderer.invoke('code:download', lang),
    stop: () => ipcRenderer.invoke('code:stop'),
    onProgress: (listener) => ipcRenderer.on('code:progress', (_event, text) => listener(text))
  },
  agent: {
    info: () => ipcRenderer.invoke('agent:info'),
    list: () => ipcRenderer.invoke('agent:list'),
    call: (name, args) => ipcRenderer.invoke('agent:call', name, args),
    cancel: () => ipcRenderer.invoke('agent:cancel'),
    set: (change) => ipcRenderer.invoke('agent:set', change),
    pickWorkspace: () => ipcRenderer.invoke('agent:workspace')
  },
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateProgress: (callback) => { ipcRenderer.on('update:progress', (_event, percent) => callback(Number(percent))); },
  onMaximizeChange: (callback) => {
    ipcRenderer.on('window:maximized', (_event, maximized) => callback(Boolean(maximized)));
  }
});
