'use strict';

const { app, BrowserWindow, ipcMain, shell, Menu, dialog, session, Tray, globalShortcut, nativeImage } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

// The UI is served from loopback rather than file:// so Puter.js sign-in gets a
// real web origin. The port is fixed because localStorage is keyed by origin.
const PORT = 47615;
const ORIGIN = `http://127.0.0.1:${PORT}`;

const ROUTES = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/preview.html': 'src/preview.html',
  '/src/styles.css': 'src/styles.css',
  '/src/app.js': 'src/app.js',
  '/src/providers.js': 'src/providers.js',
  '/src/markdown.js': 'src/markdown.js',
  '/src/store.js': 'src/store.js',
  '/src/appearance.js': 'src/appearance.js',
  '/src/canvas.js': 'src/canvas.js',
  '/src/voice.js': 'src/voice.js',
  '/src/files.js': 'src/files.js',
  '/src/catalog.js': 'src/catalog.js',
  '/src/extras.js': 'src/extras.js',
  '/src/documents.js': 'src/documents.js',
  '/vendor/pdf.mjs': 'node_modules/pdfjs-dist/legacy/build/pdf.min.mjs',
  '/vendor/pdf.worker.mjs': 'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs',
  '/vendor/mammoth.js': 'node_modules/mammoth/mammoth.browser.min.js',
  '/vendor/marked.js': 'node_modules/marked/lib/marked.umd.js',
  '/vendor/purify.js': 'node_modules/dompurify/dist/purify.min.js',
  '/vendor/highlight.js': 'node_modules/@highlightjs/cdn-assets/highlight.min.js'
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8'
};

let mainWindow = null;
let server = null;
let tray = null;
let quitting = false;
let keepInTray = false;
const HOTKEY = 'Control+Shift+Space';

function showWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// The hotkey shows the window, or puts it away when it is already in front.
function toggleWindow() {
  if (mainWindow?.isVisible() && mainWindow.isFocused()) mainWindow.minimize();
  else showWindow();
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'assets/icon.png')).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip('OmniChat');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open OmniChat', click: showWindow },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() }
  ]));
  tray.on('click', showWindow);
}

function startServer() {
  return new Promise((resolve, reject) => {
    server = http.createServer((req, res) => {
      const pathname = (req.url || '/').split('?')[0];
      const file = Object.hasOwn(ROUTES, pathname) ? ROUTES[pathname] : null;

      if (req.headers.host !== `127.0.0.1:${PORT}` || !file) {
        res.writeHead(404).end();
        return;
      }

      fs.readFile(path.join(__dirname, file), (error, data) => {
        if (error) {
          res.writeHead(500).end();
          return;
        }
        const headers = {
          'Content-Type': MIME[path.extname(file)],
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff'
        };
        // Previewed HTML stays in an opaque origin even if opened directly.
        if (pathname === '/preview.html') headers['Content-Security-Policy'] = 'sandbox allow-scripts';
        res.writeHead(200, headers).end(data);
      });
    });
    server.once('error', reject);
    server.listen(PORT, '127.0.0.1', resolve);
  });
}

function parseUrl(value) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function isPuterUrl(value) {
  if (value === 'about:blank') return true;
  const url = parseUrl(value);
  return !!url && url.protocol === 'https:' && (url.hostname === 'puter.com' || url.hostname.endsWith('.puter.com'));
}

function openExternally(value) {
  const url = parseUrl(value);
  if (url && ['https:', 'http:', 'mailto:'].includes(url.protocol)) shell.openExternal(url.href);
}

const POPUP_OPTIONS = {
  width: 520,
  height: 720,
  frame: true,
  autoHideMenuBar: true,
  backgroundColor: '#ffffff',
  webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
};

function attachContextMenu(win) {
  win.webContents.on('context-menu', (_event, params) => {
    const items = [];
    if (params.isEditable) {
      for (const word of params.dictionarySuggestions.slice(0, 4)) {
        items.push({ label: word, click: () => win.webContents.replaceMisspelling(word) });
      }
      if (items.length) items.push({ type: 'separator' });
      items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' }, { role: 'selectAll' });
    } else if (params.selectionText) {
      items.push({ role: 'copy' });
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
}

function saveLogin() {
  session.defaultSession.flushStorageData();
  session.defaultSession.cookies.flushStore().catch(() => {});
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 880,
    minHeight: 620,
    frame: false,
    backgroundColor: '#090A0D',
    title: 'OmniChat',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  const contents = mainWindow.webContents;

  contents.setWindowOpenHandler(({ url }) => {
    if (isPuterUrl(url)) return { action: 'allow', overrideBrowserWindowOptions: POPUP_OPTIONS };
    openExternally(url);
    return { action: 'deny' };
  });

  contents.on('did-create-window', (child) => {
    child.on('closed', () => setTimeout(saveLogin, 1000));
    child.setMenuBarVisibility(false);
    // Sign-in providers may open a further popup from inside the Puter window.
    child.webContents.setWindowOpenHandler(({ url }) => {
      const parsed = parseUrl(url);
      if (url === 'about:blank' || (parsed && parsed.protocol === 'https:')) {
        return { action: 'allow', overrideBrowserWindowOptions: POPUP_OPTIONS };
      }
      return { action: 'deny' };
    });
  });

  contents.on('will-navigate', (event, url) => {
    if (parseUrl(url)?.origin !== ORIGIN) {
      event.preventDefault();
      openExternally(url);
    }
  });

  attachContextMenu(mainWindow);

  const sendState = () => contents.send('window:maximized', mainWindow.isMaximized());
  mainWindow.on('maximize', sendState);
  mainWindow.on('unmaximize', sendState);
  contents.on('did-finish-load', sendState);
  mainWindow.on('close', (event) => {
    saveLogin();
    if (keepInTray && tray && !quitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => {
    mainWindow = null;
    app.quit();
  });

  mainWindow.loadURL(`${ORIGIN}/`);
}

// Only the app window may use the microphone or read the clipboard.
function restrictPermissions() {
  const own = (wc) => !!mainWindow && wc === mainWindow.webContents;
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (!own(wc)) return callback(false);
    if (permission === 'media') return callback(!details.mediaTypes?.includes('video'));
    callback(['clipboard-read', 'clipboard-sanitized-write', 'fullscreen'].includes(permission));
  });
}

function handleWindowControl(channel, action) {
  ipcMain.handle(channel, (event) => {
    // Only the app's own top frame may drive the window (not popups or previews).
    if (!mainWindow || event.senderFrame !== mainWindow.webContents.mainFrame) return null;
    return action(mainWindow);
  });
}

handleWindowControl('window:minimize', (win) => win.minimize());
handleWindowControl('window:maximize', (win) => {
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
  return win.isMaximized();
});
handleWindowControl('window:toggle-pin', (win) => {
  win.setAlwaysOnTop(!win.isAlwaysOnTop());
  return win.isAlwaysOnTop();
});
handleWindowControl('window:close', (win) => win.close());
handleWindowControl('app:version', () => app.getVersion());

ipcMain.handle('app:configure', (event, options) => {
  if (!mainWindow || event.senderFrame !== mainWindow.webContents.mainFrame) return null;
  keepInTray = options?.keepInTray === true;
  globalShortcut.unregisterAll();
  const hotkeyOk = options?.hotkey === true && globalShortcut.register(HOTKEY, toggleWindow);
  return { hotkeyOk };
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.on('before-quit', () => { quitting = true; });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    try {
      await startServer();
    } catch (error) {
      dialog.showErrorBox('OmniChat could not start', `Local port ${PORT} is unavailable.\n\n${error.message}`);
      app.quit();
      return;
    }
    restrictPermissions();
    createWindow();
    createTray();
  });

  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    tray?.destroy();
    saveLogin();
    server?.close();
  });
}
