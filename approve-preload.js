'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('approval', {
  details: () => ipcRenderer.invoke('approval:details'),
  answer: (allowed) => ipcRenderer.send('approval:answer', allowed === true)
});
