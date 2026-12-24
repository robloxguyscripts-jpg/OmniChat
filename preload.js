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
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateProgress: (callback) => { ipcRenderer.on('update:progress', (_event, percent) => callback(Number(percent))); },
  onMaximizeChange: (callback) => {
    ipcRenderer.on('window:maximized', (_event, maximized) => callback(Boolean(maximized)));
  }
});
