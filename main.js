'use strict';

const { app, BrowserWindow, ipcMain, shell, Menu, dialog, session, Tray, globalShortcut, nativeImage, net, systemPreferences, screen, clipboard, Notification } = require('electron');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const updater = require('./updater');
const shortcuts = require('./shortcuts');
const { createAgent, stopAll, snapshot } = require('./agent');
const { createRunner } = require('./runner');
const { guard } = require('./webguard');
const { createHash } = require('node:crypto');
const { createKeys } = require('./keys');
const selection = require('./selection');
const { library } = require('./library');
const { createLocalModels } = require('./local-models');
const windowSize = require('./window-size');
const keyring = require('./keyring');
const vault = require('./vault');
const spotify = require('./spotify').createSpotify();

// A desktop Chromium does not know is given no keyring, even with one installed.
if (process.platform === 'linux' && !app.commandLine.hasSwitch('password-store') && keyring.desktop(process.env) === 'other') {
  app.commandLine.appendSwitch('password-store', 'gnome-libsecret');
}
let sizing = { size: 'auto', scale: 1 };
let resize = () => {};
const workspace = require('./workspace');
const path = require('node:path');

// The UI is served from loopback rather than file:// so Puter.js sign-in gets a
// real web origin. The port is fixed because localStorage is keyed by origin.
const PORT = 47615;
const ORIGIN = `http://127.0.0.1:${PORT}`;
// Without this, a run from source shows Electron's own icon.
const ICON = path.join(__dirname, 'assets/icon.png');

const ROUTES = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/preview.html': 'src/preview.html',
  '/src/styles.css': 'src/styles.css',
  '/src/app.js': 'src/app.js',
  '/src/providers.js': 'src/providers.js',
  '/src/dom.js': 'src/dom.js',
  '/src/backup.js': 'src/backup.js',
  '/src/updates.js': 'src/updates.js',
  '/src/slash-menu.js': 'src/slash-menu.js',
  '/src/reply.js': 'src/reply.js',
  '/src/local-model.js': 'src/local-model.js',
  '/src/message-view.js': 'src/message-view.js',
  '/src/attachments.js': 'src/attachments.js',
  '/src/key-settings.js': 'src/key-settings.js',
  '/src/catalog-window.js': 'src/catalog-window.js',
  '/src/palette.js': 'src/palette.js',
  '/src/drawer.js': 'src/drawer.js',
  '/src/whats-new.js': 'src/whats-new.js',
  '/src/workspace.js': 'src/workspace.js',
  '/src/spotify.js': 'src/spotify.js',
  '/src/beat.js': 'src/beat.js',
  '/src/puter-bridge.js': 'src/puter-bridge.js',
  '/src/markdown.js': 'src/markdown.js',
  '/src/store.js': 'src/store.js',
  '/src/appearance.js': 'src/appearance.js',
  '/src/canvas.js': 'src/canvas.js',
  '/src/voice.js': 'src/voice.js',
  '/src/files.js': 'src/files.js',
  '/src/catalog.js': 'src/catalog.js',
  '/src/extras.js': 'src/extras.js',
  '/src/documents.js': 'src/documents.js',
  '/src/tools.js': 'src/tools.js',
  '/src/projects.js': 'src/projects.js',
  '/src/schedule.js': 'src/schedule.js',
  '/src/ollama-library.js': 'src/ollama-library.js',
  '/vendor/pdf.mjs': 'node_modules/pdfjs-dist/legacy/build/pdf.min.mjs',
  '/vendor/pdf.worker.mjs': 'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs',
  '/vendor/mammoth.js': 'node_modules/mammoth/mammoth.browser.min.js',
  '/vendor/marked.js': 'node_modules/marked/lib/marked.umd.js',
  '/vendor/purify.js': 'node_modules/dompurify/dist/purify.min.js',
  '/vendor/highlight.js': 'node_modules/@highlightjs/cdn-assets/highlight.min.js'
};

// Puter's script gets its own origin, which can load these two files only.
const PUTER_ROUTES = {
  '/puter.html': 'src/puter.html',
  '/src/puter-frame.js': 'src/puter-frame.js'
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8'
};

let mainWindow = null;
let server = null;
const popups = new Set();
let cancelSignIn = null;

// Puter's own "sign in with the system browser" flow: the site asks the user to
// share the account, then redirects to a one-off local address with the token.
function signInWithBrowser() {
  cancelSignIn?.();
  const state = crypto.randomBytes(32).toString('base64url');
  return new Promise((resolve) => {
    const finish = (token) => {
      clearTimeout(timer);
      callbackServer.close();
      cancelSignIn = null;
      resolve(token);
    };
    const callbackServer = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const token = url.searchParams.get('token');
      if (url.pathname !== '/' || url.searchParams.get('state') !== state || !token) {
        res.writeHead(400).end('Invalid sign-in callback.');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' })
        .end('<body style="background:#090A0D;color:#E6E8EC;font:16px sans-serif;text-align:center;padding-top:20vh">Signed in. You can close this tab and return to OmniChat.</body>');
      popups.forEach((popup) => popup.close());
      showWindow();
      finish(token);
    });
    const timer = setTimeout(() => finish(null), 5 * 60 * 1000);
    cancelSignIn = () => finish(null);
    callbackServer.once('error', () => finish(null));
    callbackServer.listen(0, '127.0.0.1', () => {
      const callback = new URL(`http://127.0.0.1:${callbackServer.address().port}/`);
      callback.searchParams.set('state', state);
      const signIn = new URL('https://puter.com/');
      signIn.searchParams.set('action', 'authme');
      signIn.searchParams.set('redirectURL', callback.href);
      shell.openExternal(signIn.href).catch(() => finish(null));
    });
  });
}
let tray = null;
let quitting = false;
let onClose = 'ask'; // 'ask', 'tray' or 'quit'
let closeAsked = false;
const isMac = process.platform === 'darwin';
const isLinux = process.platform === 'linux';
// Win+Space cannot be taken from Windows, so it uses Alt+Space there. macOS and
// Linux desktops may keep Cmd/Super+Space for themselves without saying so, so
// the older combination stays registered beside it.
const HOTKEY = isMac ? 'Command+Space' : isLinux ? 'Super+Space' : 'Alt+Space';
const BACKUP_HOTKEY = 'CommandOrControl+Shift+Space';
const ASK_HOTKEY = 'Alt+Shift+Space';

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

// Opens with whatever is highlighted in the app that was in front.
let capturing = false;
async function askSelection() {
  if (capturing || !mainWindow) return;
  capturing = true;
  try {
    let text = '';
    let note = '';
    // macOS only lets an app press Copy once it is allowed under Accessibility.
    if (isMac && !systemPreferences.isTrustedAccessibilityClient(true)) note = 'Allow OmniChat under System Settings, Privacy and Security, Accessibility, then try again.';
    else if (!mainWindow.isFocused()) text = await selection.capture({ clipboard, platform: process.platform });
    showWindow();
    mainWindow.webContents.send('ask:selection', { text, note });
  } catch (error) {
    console.warn('Could not read the selection', error.message);
    showWindow();
  } finally {
    capturing = false;
  }
}

const runningNote = () => {
  const folder = path.join(app.getPath('appData'), 'omnichat');
  fs.mkdirSync(folder, { recursive: true });
  return path.join(folder, `running-${app.getVersion()}.txt`);
};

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
      const routes = { [`127.0.0.1:${PORT}`]: ROUTES, [`localhost:${PORT}`]: PUTER_ROUTES }[req.headers.host];
      const file = routes && Object.hasOwn(routes, pathname) ? routes[pathname] : null;

      if (!file) {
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
  height: 660, // leaves room for the sign-in help bar below it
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
  // Sized to the screen the pointer is on, which may not be the main one.
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const [minWidth, minHeight] = windowSize.minimum(area);
  mainWindow = new BrowserWindow({
    ...windowSize.opening(area),
    minWidth,
    minHeight,
    // macOS keeps its own traffic lights; elsewhere the page draws the buttons.
    ...(isMac ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 14, y: 15 } } : { frame: false }),
    backgroundColor: '#090A0D',
    title: 'OmniChat',
    icon: ICON,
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
    popups.add(child);
    child.on('closed', () => {
      popups.delete(child);
      setTimeout(saveLogin, 1000);
    });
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

  // A smaller screen or resolution must not leave parts of the window off it.
  const refit = () => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMaximized() || mainWindow.isMinimized() || mainWindow.isFullScreen()) return;
    const now = screen.getDisplayMatching(mainWindow.getBounds()).workArea;
    mainWindow.setMinimumSize(...windowSize.minimum(now));
    const next = windowSize.inside(mainWindow.getBounds(), now);
    if (next) mainWindow.setBounds(next);
  };
  mainWindow.on('moved', refit);
  screen.on('display-metrics-changed', refit);
  screen.on('display-removed', refit);
  mainWindow.on('closed', () => {
    screen.removeListener('display-metrics-changed', refit);
    screen.removeListener('display-removed', refit);
  });

  const sendState = () => contents.send('window:maximized', mainWindow.isMaximized());
  mainWindow.on('maximize', sendState);
  mainWindow.on('unmaximize', sendState);
  contents.on('did-finish-load', sendState);
  // Text and controls are sized to the screen the window is on.
  const rescale = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const bounds = mainWindow.getBounds();
    const factor = windowSize.zoom(screen.getDisplayMatching(bounds).workArea, bounds.width, sizing.size, sizing.scale, bounds.height);
    if (Math.abs(contents.getZoomFactor() - factor) > 0.01) contents.setZoomFactor(factor);
  };
  resize = rescale;
  contents.on('did-finish-load', rescale);
  contents.once('did-finish-load', () => setTimeout(() => getAgent().warm(), 1500));
  for (const change of ['resize', 'moved', 'maximize', 'unmaximize']) mainWindow.on(change, rescale);
  screen.on('display-metrics-changed', rescale);
  mainWindow.on('closed', () => screen.removeListener('display-metrics-changed', rescale));
  mainWindow.on('close', (event) => {
    saveLogin();
    if (quitting || !tray || onClose === 'quit') return;
    event.preventDefault();
    if (onClose === 'tray') return mainWindow.hide();
    // Closing again while the question is up quits, in case the page is stuck.
    if (closeAsked) return setImmediate(() => app.quit());
    closeAsked = true;
    showWindow();
    mainWindow.webContents.send('app:closing');
  });
  // Fills the screen but leaves the taskbar; restoring gives the sized window.
  mainWindow.once('ready-to-show', () => {
    mainWindow.maximize();
    mainWindow.show();
  });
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
    // Hearing the computer for the Spotify player; allowListening decides what is given.
    if (permission === 'display-capture') return callback(details.isMainFrame && Date.now() < listenUntil);
    if (permission === 'media') {
      const audioOnly = !details.mediaTypes?.includes('video');
      // macOS has its own microphone prompt, which has to be asked for.
      if (audioOnly && isMac) return systemPreferences.askForMediaAccess('microphone').then(callback, () => callback(false));
      return callback(audioOnly);
    }
    callback(['clipboard-read', 'clipboard-sanitized-write', 'fullscreen'].includes(permission));
  });
  allowListening();
}

// The player's lines follow the computer's sound. Only the app's own page gets
// it, only just after asking, and never a picture of the screen: the picture
// that has to come along is of the page itself.
let listenUntil = 0;
function allowListening() {
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    const mine = mainWindow && request.frame === mainWindow.webContents.mainFrame && Date.now() < listenUntil;
    listenUntil = 0;
    callback(mine ? { video: request.frame, audio: 'loopback' } : {});
  });
}

function handleWindowControl(channel, action) {
  ipcMain.handle(channel, (event, ...args) => {
    // Only the app's own top frame may drive the window (not popups or previews).
    if (!mainWindow || event.senderFrame !== mainWindow.webContents.mainFrame) return null;
    return action(mainWindow, ...args);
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
handleWindowControl('app:close-answer', (win, choice) => {
  closeAsked = false;
  if (choice === 'tray') win.hide();
  else if (choice === 'quit') setImmediate(() => app.quit());
});

// A code file a tool wants to write is shown in the app, with Apply or Decline.
let proposal = null;
function propose(details) {
  return new Promise((resolve) => {
    proposal?.answer(false);
    const id = crypto.randomUUID();
    const answer = (yes) => {
      if (proposal?.id !== id) return;
      proposal = null;
      mainWindow?.webContents.send('file:done');
      resolve(yes);
    };
    proposal = { id, answer };
    mainWindow.webContents.send('file:propose', { id, ...details.code });
  });
}
handleWindowControl('file:answer', (_win, id, yes) => {
  if (proposal?.id === id) proposal.answer(yes === true);
});
// Anything else is asked in its own window, as is everything while the app is out of sight.
const askForTool = (details) => (details.code && mainWindow?.isVisible() && !mainWindow.isMinimized() ? propose(details) : askUser(details));
handleWindowControl('app:version', () => app.getVersion());
handleWindowControl('spotify:state', () => spotify.state());
handleWindowControl('spotify:control', (_win, action, seconds) => spotify.control(String(action), seconds));
handleWindowControl('spotify:cover', () => spotify.cover());
handleWindowControl('spotify:listen', () => {
  if (process.platform === 'linux') return false;
  listenUntil = Date.now() + 5000;
  return true;
});
handleWindowControl('window:size', (_window, size, scale) => {
  sizing = { size: String(size), scale: Number(scale) };
  resize();
});
handleWindowControl('keyring:status', () => {
  const found = vault.status();
  return found && { desktop: found.desktop, wallet: found.wallet, command: found.command, canInstall: !!found.run };
});
// The command is worked out here; the page only says yes.
handleWindowControl('keyring:install', () => new Promise((resolve) => {
  const run = vault.status()?.run;
  if (!run) return resolve(false);
  require('node:child_process').execFile(run[0], run.slice(1), { timeout: 600000, maxBuffer: 1 << 24 }, (error) => resolve(!error));
}));
// Readable keys leave only for a backup the user has just approved.
handleWindowControl('keys:export', async () => (await askUser({
  title: 'Put your API keys in the backup?', text: 'They are saved in the file as readable text. Anyone who has the file can use them.',
  risk: { level: 'high', reason: 'Readable API keys' }
}) ? getKeys().all() : null));
handleWindowControl('auth:browser', () => signInWithBrowser());

let localModels = null;
const getLocalModels = () => (localModels ||= createLocalModels({
  dir: path.join(app.getPath('userData'), 'toolchains'),
  download: (progress, signal) => getRunner().downloadOllama(progress, signal),
  system: process.env.OMNI_OWN_OLLAMA !== '1'
}));
handleWindowControl('ollama:status', () => getLocalModels().status());
handleWindowControl('ollama:start', () => getLocalModels().start());
handleWindowControl('ollama:cancel', () => getLocalModels().cancel());
handleWindowControl('ollama:setup', async () => {
  try {
    await getLocalModels().setup((value, unit) => mainWindow?.webContents.send('ollama:progress', `${value}${unit}`));
    return { ok: true };
  } catch (error) {
    return { ok: false, missing: error.missing, output: error.name === 'AbortError' ? 'Setup stopped.' : error.message };
  }
});
handleWindowControl('ollama:library', async () => {
  try {
    return { models: await library((url, options) => net.fetch(url, options)) };
  } catch (error) {
    return { error: `Could not get the list from ollama.com. ${error.message}` };
  }
});
handleWindowControl('app:notify', (win, title, body) => {
  if (win.isFocused() || !Notification.isSupported()) return;
  const note = new Notification({ title: String(title).slice(0, 80), body: String(body).slice(0, 200), icon: ICON });
  note.on('click', showWindow);
  note.show();
});

// API keys stay in this process. Answered in step, as saving settings is.
let keys = null;
const getKeys = () => (keys ||= createKeys({ file: path.join(app.getPath('userData'), 'keys.json') }));
ipcMain.on('keys:set', (event, name, value, base) => {
  const own = !!mainWindow && event.senderFrame === mainWindow.webContents.mainFrame;
  try {
    event.returnValue = own ? getKeys().set(String(name), String(value), String(base || '')) : null;
  } catch (error) {
    console.warn(error.message);
    event.returnValue = null;
  }
});

// Puts the keys into the app's own requests as they leave.
function addKeys() {
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, (details, done) => {
    const own = !!mainWindow && details.webContentsId === mainWindow.webContents.id && !details.frame?.parent;
    done({ requestHeaders: own ? getKeys().headers(details.url, details.requestHeaders) : details.requestHeaders });
  });
  session.defaultSession.webRequest.onHeadersReceived({ urls: ['https://*/*'] }, (details, done) => {
    const own = !!mainWindow && details.webContentsId === mainWindow.webContents.id && !details.frame?.parent;
    done(own ? { responseHeaders: getKeys().readable(details.url, details.responseHeaders, ORIGIN) } : {});
  });
}

// Questions are asked one at a time, in a window the page cannot reach.
let asking = Promise.resolve();
let askWindow = null;
// Bumped by Stop, so questions still waiting their turn are dropped. Chat tools
// and Canvas code are stopped separately.
const stops = { agent: 0, code: 0 };
let askOwner = null;
function stop(owner) {
  stops[owner] += 1;
  if (owner === 'agent') proposal?.answer(false);
  if (askOwner === owner) askWindow?.close();
  stopAll(owner);
}
// Values come from the page, so only plain colours and numbers are accepted.
async function appTheme() {
  try {
    const [accent, rgb, t, still] = await mainWindow.webContents.executeJavaScript(
      "(() => { const r = document.documentElement; const v = (n) => r.style.getPropertyValue(n).trim(); return [v('--accent'), v('--accent-rgb'), v('--t'), r.classList.contains('reduce-motion')]; })()");
    if (!/^#[0-9a-f]{6}$/i.test(accent) || !/^[\d, ]{5,15}$/.test(rgb)) return null;
    return { accent, rgb, t: String(Number(t) || 1), still: still === true };
  } catch {
    return null;
  }
}

function raiseAsk() {
  if (!askWindow || askWindow.isDestroyed()) return;
  askWindow.show();
  askWindow.moveTop();
  askWindow.focus();
}

function askUser(details, owner = 'agent') {
  const asked = stops[owner];
  // An unanswered question holds up this one, so it is brought back into view.
  raiseAsk();
  const next = asking.then(() => appTheme()).then((theme) => new Promise((resolve) => {
    if (!mainWindow || asked !== stops[owner]) return resolve(false);
    // Over the app, not on the main screen while the app is on another.
    const over = mainWindow.getBounds();
    const place = { x: Math.round(over.x + (over.width - 640) / 2), y: Math.round(over.y + (over.height - 460) / 2) };
    // Tied to the app when it is on screen, so it cannot slip behind it. An
    // owned window of a hidden or minimised one would be hidden with it.
    const onScreen = mainWindow.isVisible() && !mainWindow.isMinimized();
    const win = new BrowserWindow({
      ...(onScreen ? { parent: mainWindow, ...place } : {}),
      alwaysOnTop: true, width: 640, height: 460, title: 'OmniChat approval', icon: ICON,
      backgroundColor: '#090A0D', autoHideMenuBar: true, frame: false, minimizable: false, maximizable: false, show: false,
      webPreferences: { preload: path.join(__dirname, 'approve-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
    });
    let allowed = false;
    askWindow = win;
    askOwner = owner;
    win.webContents.ipc.handle('approval:details', () => ({ ...details, theme }));
    win.webContents.ipc.on('approval:answer', (_event, answer) => {
      allowed = answer === true;
      win.close();
    });
    const reveal = () => { if (!win.isDestroyed() && !win.isVisible()) { win.show(); win.flashFrame(true); } };
    win.once('ready-to-show', reveal);
    setTimeout(reveal, 2000); // in case the page never reports itself ready
    win.once('closed', () => {
      askWindow = null;
      askOwner = null;
      resolve(allowed);
    });
    win.loadFile(path.join(__dirname, 'approve.html'));
  }));
  asking = next.catch(() => {});
  return next;
}

let agent = null;
function getAgent() {
  agent ||= createAgent({
    file: path.join(app.getPath('userData'), 'agent.json'),
    home: path.join(app.getPath('documents'), 'OmniChat Workspace'),
    backups: path.join(app.getPath('userData'), 'replaced-files'),
    fetcher: guard(session.fromPartition('web-tools')),
    ask: askForTool,
    openExternal: (url) => shell.openExternal(url),
    openPath: openFile
  });
  return agent;
}
handleWindowControl('agent:info', () => getAgent().info());
// The workspace panel. Every path is checked to be inside the workspace.
const inWorkspace = (action) => (_win, ...args) => {
  try {
    const root = getAgent().info().workspace;
    fs.mkdirSync(root, { recursive: true });
    return action(root, ...args);
  } catch (error) {
    return { error: error.message };
  }
};
// The open panel follows changes made outside, such as by the linked editor.
let watcher = null;
let watched = '';
let changedTimer = 0;
function watchWorkspace(root) {
  if (watched === root) return;
  watcher?.close();
  try {
    watcher = fs.watch(root, { recursive: true }, () => {
      clearTimeout(changedTimer);
      changedTimer = setTimeout(() => mainWindow?.webContents.send('files:changed'), 300);
    });
    watcher.on('error', () => {});
    watched = root;
  } catch (error) {
    console.warn(error.message);
  }
}
handleWindowControl('files:list', inWorkspace((root) => {
  const found = workspace.list(root);
  watchWorkspace(root);
  return found;
}));
handleWindowControl('files:read', inWorkspace((root, name) => workspace.read(root, name)));
handleWindowControl('files:write', inWorkspace((root, name, text, changed) => workspace.write(root, name, text, changed,
  // The replaced file is kept, as for the model's own changes.
  (full) => snapshot(path.join(app.getPath('userData'), 'replaced-files'), [full]))));
handleWindowControl('files:editors', () => workspace.editors().map((e) => e.name));
handleWindowControl('files:open', inWorkspace((root, editor, files) => {
  workspace.open(root, editor, Array.isArray(files) ? files.map(String) : []);
  return {};
}));
handleWindowControl('agent:list', () => getAgent().list());
handleWindowControl('agent:call', (_win, name, args) => getAgent().call(String(name), args));
// Running code from the Canvas. The page cannot run anything by itself: unless
// tools are on Full access, each new piece of code is shown for a yes first.
let runner = null;
const getRunner = () => (runner ||= createRunner({ dir: path.join(app.getPath('userData'), 'toolchains'), bundled: path.join(process.resourcesPath, 'bundled'), fetcher: (url, options) => net.fetch(url, options) }));
const allowedCode = new Set();
// Why the code may not run, or nothing when it may.
async function refusal(lang, code) {
  const asked = stops.code;
  const stopped = { ok: false, output: 'Stopped.' };
  const state = await getRunner().status(lang);
  if (asked !== stops.code) return stopped;
  if (!state.supported) return { ok: false, output: 'This language cannot be run here.' };
  if (state.missing) return state;
  const key = createHash('sha256').update(`${lang}\n${code}`).digest('hex');
  if ((await getAgent().info()).mode !== 'full' && !allowedCode.has(key)) {
    if (!await askUser({ title: 'Run this code', text: code, risk: { level: 'medium', reason: 'Runs on your computer, not in a sandbox' } }, 'code')) return asked === stops.code ? { ok: false, output: 'Not run.' } : stopped;
    allowedCode.add(key);
  }
  return asked !== stops.code ? stopped : null;
}

// The same question is asked before running in a terminal outside the app.
handleWindowControl('code:external', async (_win, request) => {
  const lang = String(request?.lang);
  const code = String(request?.code);
  const refused = await refusal(lang, code);
  if (refused) return refused;
  const result = await getRunner().external(lang, code);
  if (!result.ok) return { ...result, failed: true };
  const failure = await openTerminal(result.script);
  return failure ? { ok: false, output: failure } : { ok: true };
});

// A Python file is started with the Python found here, not with whatever the
// computer has set for .py files, which can be wrong.
async function openFile(file) {
  if (/\.pyw?$/i.test(file)) {
    const result = await getRunner().external('python', '', file);
    if (result.ok) return openTerminal(result.script);
  }
  return shell.openPath(file);
}

async function openTerminal(script) {
  // Windows and macOS open a .cmd or .command file in a terminal by themselves.
  if (!isLinux) return shell.openPath(script);
  for (const [name, ...args] of [['x-terminal-emulator', '-e'], ['gnome-terminal', '--'], ['konsole', '-e'], ['xfce4-terminal', '-x'], ['xterm', '-e']]) {
    const started = await new Promise((resolve) => {
      const child = require('node:child_process').spawn(name, [...args, script], { detached: true, stdio: 'ignore' });
      child.once('error', () => resolve(false));
      child.once('spawn', () => { child.unref(); resolve(true); });
    });
    if (started) return '';
  }
  return 'No terminal program was found.';
}

handleWindowControl('code:run', async (_win, request) => {
  const lang = String(request?.lang);
  const code = String(request?.code);
  const refused = await refusal(lang, code);
  if (refused) return refused;
  // Shown as it arrives; a program printing without end is cut off.
  let sent = 0;
  const onData = (text) => {
    if (sent < 200000) mainWindow?.webContents.send('code:output', text);
    sent += text.length;
  };
  return getRunner().run(lang, code, { onData });
});
handleWindowControl('code:input', (_win, text) => getRunner().input(String(text).slice(0, 10000)));
handleWindowControl('code:end', () => getRunner().endInput());
handleWindowControl('agent:undo', (_win, id) => getAgent().undo(String(id)));
handleWindowControl('code:download', async (_win, lang) => {
  try {
    await getRunner().download(String(lang), (value, unit) => mainWindow?.webContents.send('code:progress', `${value}${unit}`));
    return { ok: true };
  } catch (error) {
    return { ok: false, output: error.message };
  }
});
handleWindowControl('code:stop', () => stop('code'));

// Stop: the open question is answered no and running commands are ended.
handleWindowControl('agent:cancel', () => {
  stop('agent');
});
handleWindowControl('agent:set', async (_win, change) => {
  try {
    return await getAgent().set({ mode: change?.mode, servers: change?.servers });
  } catch (error) {
    return { ...getAgent().info(), error: error.message };
  }
});
handleWindowControl('agent:workspace', async (win) => {
  const picked = await dialog.showOpenDialog(win, { title: 'Workspace folder for tools', properties: ['openDirectory', 'createDirectory'] });
  return picked.canceled ? getAgent().info() : getAgent().set({ workspace: picked.filePaths[0] });
});

// The page asks here, so versions are compared in one place only.
handleWindowControl('update:check', async () => {
  try {
    const found = await updater.findUpdate(app.getVersion(), (url, options) => net.fetch(url, options));
    return { version: found?.version || null };
  } catch (error) {
    return { error: error.message };
  }
});

let updating = false;
async function installUpdate(win) {
  if (updating) return { status: 'busy' };
  updating = true;
  try {
    const fetcher = (url, options) => net.fetch(url, options);
    const target = updater.installTarget({
      packaged: app.isPackaged, platform: process.platform, arch: process.arch, execPath: process.execPath, env: process.env
    });
    const update = await updater.findUpdate(app.getVersion(), fetcher, target?.asset);
    if (!update) return { status: 'latest' };
    if (!target) return { status: 'manual', version: update.version };
    const onProgress = (percent) => win.webContents.send('update:progress', percent);
    await updater.install(update, target, fetcher, onProgress, process.argv.slice(1));
    saveLogin();
    setTimeout(() => app.quit(), 300);
    return { status: 'restarting' };
  } catch (error) {
    return { status: 'error', message: error.message };
  } finally {
    updating = false;
  }
}
handleWindowControl('update:install', installUpdate);

handleWindowControl('app:configure', (_win, options) => {
  // A hidden window comes back on opening OmniChat again, even with no tray shown.
  onClose = ['tray', 'quit'].includes(options?.onClose) ? options.onClose : 'ask';
  globalShortcut.unregisterAll();
  let hotkeyOk = false;
  if (options?.hotkey === true) {
    hotkeyOk = globalShortcut.register(HOTKEY, toggleWindow);
    if (!hotkeyOk || process.platform !== 'win32') {
      hotkeyOk = globalShortcut.register(BACKUP_HOTKEY, toggleWindow) || hotkeyOk;
    }
  }
  const askOk = options?.ask === true && globalShortcut.register(ASK_HOTKEY, askSelection);
  return { hotkeyOk, askOk };
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.on('activate', showWindow);
  app.on('before-quit', () => { quitting = true; });

  app.whenReady().then(async () => {
    // Without an Edit menu, macOS has no copy, paste or quit shortcuts.
    Menu.setApplicationMenu(isMac ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null);
    try {
      await startServer();
    } catch (error) {
      dialog.showErrorBox('OmniChat could not start', `Local port ${PORT} is unavailable.\n\n${error.message}`);
      app.quit();
      return;
    }
    restrictPermissions();
    addKeys();
    // macOS takes its Dock icon from the app bundle, which a source run lacks.
    if (isMac && !app.isPackaged) app.dock.setIcon(ICON);
    createWindow();
    // A copy set up from the app comes back by itself.
    getLocalModels().start({ ownOnly: true }).catch(() => {});
    // MCP servers start now, so the first message does not wait for them.
    getAgent().list().catch(() => {});
    // Every start repoints the shortcuts, so they follow updates and a newer
    // copy that was downloaded by hand.
    try {
      shortcuts.sync({
        packaged: app.isPackaged, version: app.getVersion(), platform: process.platform, execPath: process.execPath, env: process.env,
        desktop: app.getPath('desktop'), home: app.getPath('home'), appData: app.getPath('appData'),
        userData: app.getPath('userData'), icon: path.join(__dirname, 'assets/icon.png'), shell
      });
    } catch (error) {
      console.warn('No shortcut', error.message);
    }
    // The portable exe reads this to open the running copy without unpacking again.
    if (process.env.PORTABLE_EXECUTABLE_FILE) {
      try {
        fs.writeFileSync(runningNote(), Buffer.from(process.execPath, 'utf16le'));
      } catch (error) {
        console.warn(error.message);
      }
    }
    try {
      createTray();
    } catch (error) {
      console.warn('No system tray', error.message);
    }
  });

  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    spotify.stop();
    globalShortcut.unregisterAll();
    agent?.close();
    watcher?.close();
    localModels?.stop();
    tray?.destroy();
    if (process.env.PORTABLE_EXECUTABLE_FILE) fs.rmSync(runningNote(), { force: true });
    saveLogin();
    server?.close();
  });
}
