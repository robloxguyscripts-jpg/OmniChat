'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('omni', {
  platform: process.platform,
  minimize: () => ipcRenderer.invoke('window:minimize'),
  maximize: () => ipcRenderer.invoke('window:maximize'),
  togglePin: () => ipcRenderer.invoke('window:toggle-pin'),
  close: () => ipcRenderer.invoke('window:close'),
  version: () => ipcRenderer.invoke('app:version'),
  setSize: (size, scale) => ipcRenderer.invoke('window:size', size, scale),
  spotify: {
    state: () => ipcRenderer.invoke('spotify:state'),
    control: (action, seconds) => ipcRenderer.invoke('spotify:control', action, seconds),
    cover: () => ipcRenderer.invoke('spotify:cover'),
    listen: () => ipcRenderer.invoke('spotify:listen')
  },
  keyring: {
    status: () => ipcRenderer.invoke('keyring:status'),
    install: () => ipcRenderer.invoke('keyring:install')
  },
  files: {
    list: () => ipcRenderer.invoke('files:list'),
    read: (name) => ipcRenderer.invoke('files:read', name),
    write: (name, text, changed) => ipcRenderer.invoke('files:write', name, text, changed),
    editors: () => ipcRenderer.invoke('files:editors'),
    openIn: (editor, files) => ipcRenderer.invoke('files:open', editor, files),
    onChange: (listener) => ipcRenderer.on('files:changed', () => listener())
  },
  configure: (options) => ipcRenderer.invoke('app:configure', options),
  signInWithBrowser: () => ipcRenderer.invoke('auth:browser'),
  keys: {
    set: (name, value, base) => ipcRenderer.sendSync('keys:set', name, value, base),
    export: () => ipcRenderer.invoke('keys:export')
  },
  code: {
    run: (lang, code) => ipcRenderer.invoke('code:run', { lang, code }),
    external: (lang, code) => ipcRenderer.invoke('code:external', { lang, code }),
    download: (lang) => ipcRenderer.invoke('code:download', lang),
    stop: () => ipcRenderer.invoke('code:stop'),
    input: (text) => ipcRenderer.invoke('code:input', text),
    endInput: () => ipcRenderer.invoke('code:end'),
    onOutput: (listener) => ipcRenderer.on('code:output', (_event, text) => listener(text)),
    onProgress: (listener) => ipcRenderer.on('code:progress', (_event, text) => listener(text))
  },
  agent: {
    info: () => ipcRenderer.invoke('agent:info'),
    list: () => ipcRenderer.invoke('agent:list'),
    call: (name, args) => ipcRenderer.invoke('agent:call', name, args),
    cancel: () => ipcRenderer.invoke('agent:cancel'),
    undo: (id) => ipcRenderer.invoke('agent:undo', id),
    set: (change) => ipcRenderer.invoke('agent:set', change),
    pickWorkspace: () => ipcRenderer.invoke('agent:workspace')
  },
  notify: (title, body) => ipcRenderer.invoke('app:notify', title, body),
  ollamaLibrary: () => ipcRenderer.invoke('ollama:library'),
  ollama: {
    status: () => ipcRenderer.invoke('ollama:status'),
    start: () => ipcRenderer.invoke('ollama:start'),
    setup: () => ipcRenderer.invoke('ollama:setup'),
    cancel: () => ipcRenderer.invoke('ollama:cancel'),
    onProgress: (listener) => ipcRenderer.on('ollama:progress', (_event, text) => listener(text))
  },
  onPropose: (show, done) => {
    ipcRenderer.on('file:propose', (_event, file) => show(file));
    ipcRenderer.on('file:done', () => done());
  },
  answerProposal: (id, yes) => ipcRenderer.invoke('file:answer', id, yes),
  onClosing: (callback) => { ipcRenderer.on('app:closing', () => callback()); },
  answerClose: (choice) => ipcRenderer.invoke('app:close-answer', choice),
  onAsk: (callback) => { ipcRenderer.on('ask:selection', (_event, data) => callback(data)); },
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateProgress: (callback) => { ipcRenderer.on('update:progress', (_event, percent) => callback(Number(percent))); },
  onMaximizeChange: (callback) => {
    ipcRenderer.on('window:maximized', (_event, maximized) => callback(Boolean(maximized)));
  }
});
