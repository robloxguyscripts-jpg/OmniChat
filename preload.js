'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('omni', {
  minimize: () => ipcRenderer.invoke('window:minimize'),
  maximize: () => ipcRenderer.invoke('window:maximize'),
  togglePin: () => ipcRenderer.invoke('window:toggle-pin'),
  close: () => ipcRenderer.invoke('window:close'),
  onMaximizeChange: (callback) => {
    ipcRenderer.on('window:maximized', (_event, maximized) => callback(Boolean(maximized)));
  }
});
