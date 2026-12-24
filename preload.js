'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('omni', {
  minimize: () => ipcRenderer.invoke('window:minimize'),
  maximize: () => ipcRenderer.invoke('window:maximize'),
  togglePin: () => ipcRenderer.invoke('window:toggle-pin'),
  close: () => ipcRenderer.invoke('window:close'),
  version: () => ipcRenderer.invoke('app:version'),
  configure: (options) => ipcRenderer.invoke('app:configure', options),
  onMaximizeChange: (callback) => {
    ipcRenderer.on('window:maximized', (_event, maximized) => callback(Boolean(maximized)));
  }
});
