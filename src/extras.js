// Toolbox (prompts, backup, ranking, app options), the "/" prompt menu,
// and the update check.
import * as store from './store.js';
import { escapeHtml } from './markdown.js';
import { selectSegment } from './appearance.js';

const $ = (selector) => document.querySelector(selector);
const RELEASES = 'https://api.github.com/repos/robloxguyscripts-jpg/OmniChat/releases/latest';

let app; // hooks supplied by app.js

const validId = (id) => typeof id === 'string' && /^[\w-]{1,64}$/.test(id);

/* ---------- toolbox ---------- */

let tab = 'prompts';

export function openToolbox(next = 'prompts') {
  app.closeOverlays();
  tab = next;
  $('#toolOverlay').classList.add('open');
  renderTool();
}

function renderTool() {
  selectSegment($('#toolTabs'), $(`#toolTabs [data-tool="${tab}"]`));
  const body = $('#toolBody');
  const { prefs } = app;
  if (tab === 'prompts') {
    body.innerHTML = `<p class="tool-note">Type <kbd>/</kbd> at the start of a message to insert one.</p>
      ${prefs.prompts.map((p) => `<div class="tool-row spot"><i class="ph-fill ph-lightning lead"></i>
        <div class="tool-text"><strong>/${escapeHtml(p.title)}</strong><span>${escapeHtml(p.text)}</span></div>
        <button class="icon-btn" data-remove="${p.id}" title="Delete"><i class="ph ph-trash"></i></button></div>`).join('')}
      <form class="tool-form" id="promptForm">
        <input name="title" placeholder="Short name" maxlength="30" required spellcheck="false">
        <textarea name="text" rows="3" placeholder="The prompt text" required></textarea>
        <button class="btn primary"><i class="ph-bold ph-plus"></i> Save prompt</button>
      </form>`;
  } else if (tab === 'tools') {
    renderAgent();
  } else if (tab === 'backup') {
    body.innerHTML = `<div class="tool-card spot"><strong><i class="ph-fill ph-download-simple"></i>Export</strong><span>All chats, prompts, rankings and preferences in one file.</span>
        <label class="check"><input type="checkbox" id="backupKeys">Include my API keys (saved as readable text)</label>
        <button class="btn primary" id="backupExport"><i class="ph ph-download-simple"></i> Export backup</button></div>
      <div class="tool-card spot"><strong><i class="ph-fill ph-upload-simple"></i>Restore</strong><span>Adds the chats from a backup to the ones here. Nothing is deleted.</span>
        <input type="file" id="backupFile" accept=".json" hidden>
        <button class="btn" id="backupImport"><i class="ph ph-upload-simple"></i> Choose backup file</button></div>`;
  } else if (tab === 'ranking') {
    const table = {};
    for (const { winner, loser } of Object.values(prefs.votes)) {
      (table[winner] ||= [0, 0])[0] += 1;
      (table[loser] ||= [0, 0])[1] += 1;
    }
    const rows = Object.entries(table).sort(([, a], [, b]) => b[0] / (b[0] + b[1]) - a[0] / (a[0] + a[1]) || b[0] - a[0]);
    body.innerHTML = rows.length
      ? rows.map(([model, [wins, losses]], i) => `<div class="tool-row spot rank">
          <b>${i + 1}</b><div class="tool-text"><strong>${escapeHtml(model)}</strong><span>${wins} won, ${losses} lost</span>
          <div class="meter"><i style="width:${Math.round((wins / (wins + losses)) * 100)}%"></i></div></div>
          <em>${Math.round((wins / (wins + losses)) * 100)}%</em></div>`).join('')
      : '<div class="list-empty">No votes yet. Turn on Arena, ask something, then press "Prefer this" under the better answer.</div>';
  } else {
    body.innerHTML = `<div class="tool-card spot"><strong><i class="ph-fill ph-app-window"></i>Window</strong>
        <label class="check"><input type="checkbox" data-pref="hotkey" ${prefs.hotkey ? 'checked' : ''}>Open OmniChat from anywhere with ${{ darwin: 'Cmd', linux: 'Super' }[window.omni?.platform] || 'Alt'}+Space</label>
        <label class="check" ${window.omni?.platform === 'linux' ? 'hidden' : ''}><input type="checkbox" data-pref="keepInTray" ${prefs.keepInTray ? 'checked' : ''}>Keep running in the tray when I close the window</label>
        <span id="hotkeyNote"></span></div>
      <div class="tool-card spot"><strong><i class="ph-fill ph-microphone"></i>Voice input</strong>
        <label class="pick">Microphone<select data-mic><option value="">System default</option></select></label></div>
      <div class="tool-card spot"><strong><i class="ph-fill ph-sparkle"></i>Updates</strong><span id="versionLine">Version ${escapeHtml(app.version || 'unknown')}</span>
        <label class="check"><input type="checkbox" data-pref="autoUpdateCheck" ${prefs.autoUpdateCheck ? 'checked' : ''}>Check GitHub for a new version at startup</label>
        <button class="btn" id="updateCheck"><i class="ph ph-arrows-clockwise"></i> Check now</button></div>`;
    listMicrophones();
  }
}

// Device names are only given out once the app has microphone permission.
async function listMicrophones() {
  const select = $('[data-mic]');
  if (!select) return;
  const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && !['default', 'communications'].includes(d.deviceId));
  devices.forEach((d, i) => select.add(new Option(d.label || `Microphone ${i + 1}`, d.deviceId)));
  select.value = app.prefs.mic;
  if (select.value !== app.prefs.mic) select.value = '';
}

/* ---------- tools (MCP) ---------- */

const MODES = [
  ['review', 'Ask first', 'ph-shield-check', 'Searches and reads by itself. Shows every file change, command and app for you to allow.'],
  ['auto', 'Auto', 'ph-lightning', 'Also writes files in the workspace without asking. Commands and apps still ask.'],
  ['full', 'Full access', 'ph-warning', 'Never asks, even to delete. A web page the model reads could trick it into running something.'],
  ['read', 'Read only', 'ph-eye', 'Reads any file on this computer and searches the web. Nothing is changed.'],
  ['off', 'Off', 'ph-prohibit', 'Plain chat without tools.']
];

export async function showAgentMode(info) {
  const state = info || await window.omni?.agent?.info();
  if (!state) return;
  const [, label] = MODES.find(([id]) => id === state.mode);
  $('#agentLabel').textContent = `Tools: ${label}`;
  $('#agentBtn').classList.toggle('active', state.mode !== 'off');
}

async function renderAgent() {
  const body = $('#toolBody');
  const state = await window.omni?.agent?.info();
  if (tab !== 'tools' || !state) return;
  body.innerHTML = `<div class="tool-card spot"><strong><i class="ph-fill ph-shield-check"></i>Permissions</strong>
      ${MODES.map(([id, label, icon, note]) => `<button type="button" class="mode${state.mode === id ? ' selected' : ''}" data-mode="${id}"><i class="${state.mode === id ? 'ph-fill' : 'ph'} ${icon}"></i><span><b>${label}</b><small>${note}</small></span></button>`).join('')}
      <span>Deleting is allowed except in Read only. Formatting a drive is always refused.</span></div>
    <div class="tool-card spot"><strong><i class="ph-fill ph-folder-open"></i>Workspace</strong><span>${escapeHtml(state.workspace)}</span>
      <button class="btn" data-workspace><i class="ph ph-folder-open"></i> Choose folder</button></div>
    <div class="tool-card spot"><strong><i class="ph-fill ph-plugs-connected"></i>MCP servers</strong><span>Web search, files, commands and apps are built in. Add more in the usual mcpServers format.</span>
      <textarea id="mcpServers" rows="6" spellcheck="false" placeholder='{"mcpServers": {"name": {"command": "npx", "args": ["-y", "package"]}}}'>${escapeHtml(state.servers)}</textarea>
      <button class="btn primary" data-servers><i class="ph ph-floppy-disk"></i> Save servers</button></div>`;
}

async function changeAgent(change) {
  const state = change ? await window.omni.agent.set(change) : await window.omni.agent.pickWorkspace();
  if (!state) return;
  if (state.error) return app.toast(`Not saved: ${state.error}`);
  showAgentMode(state);
  if (change?.servers !== undefined) app.toast(state.servers === change.servers ? 'Servers saved' : 'Not saved');
  renderAgent();
}

/* ---------- native options ---------- */

async function applyNative() {
  const result = await window.omni?.configure({ hotkey: app.prefs.hotkey, keepInTray: app.prefs.keepInTray });
  if (app.prefs.hotkey && result && !result.hotkeyOk) app.toast('The global shortcut is taken by another program.');
}

/* ---------- updates ---------- */

export function isNewer(remote, local) {
  const parts = (v) => String(v).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const [a, b] = [parts(remote), parts(local)];
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return false;
}

async function checkForUpdate(manual) {
  try {
    const response = await fetch(RELEASES, { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const release = await response.json();
    if (!app.version || !isNewer(release.tag_name, app.version)) {
      $('#updateBanner').classList.remove('show');
      $('#updateBtn').classList.remove('active');
      if (manual) app.toast('You have the latest version.');
      return;
    }
    const banner = $('#updateBanner');
    banner.querySelector('span').textContent = `OmniChat ${release.tag_name} is available`;
    $('#updateBtn').classList.add('active');
    banner.classList.add('show');
    if (manual) app.closeOverlays();
  } catch (error) {
    console.warn('Update check failed', error);
    if (manual) app.toast('Could not reach GitHub to check for updates.');
  }
}

/* ---------- backup ---------- */

function exportBackup() {
  const data = { app: 'OmniChat', format: 1, chats: app.chats(), prefs: app.prefs };
  if ($('#backupKeys').checked) data.settings = app.settings();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
  link.download = `omnichat-backup-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

// A backup is a file from outside, so only well-formed values are taken from it.
export function cleanChat(chat) {
  if (!chat || !validId(chat.id) || !Array.isArray(chat.messages)) return null;
  const files = (list) => (Array.isArray(list) ? list.filter((f) => typeof f?.name === 'string' && typeof f.text === 'string') : []);
  const messages = chat.messages
    .filter((m) => m && validId(m.id) && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .map((m) => ({
      ...m,
      arena: validId(m.arena) ? m.arena : undefined,
      lane: m.lane === 1 ? 1 : 0,
      cost: Number.isFinite(m.cost) ? m.cost : undefined,
      images: Array.isArray(m.images) ? m.images.filter((src) => typeof src === 'string' && src.startsWith('data:image/')) : undefined,
      files: files(m.files)
    }));
  const folder = chat.folder && typeof chat.folder.name === 'string' ? { name: chat.folder.name, files: files(chat.folder.files) } : undefined;
  return {
    id: chat.id, title: String(chat.title || 'Chat').slice(0, 120), pinned: !!chat.pinned,
    createdAt: Number(chat.createdAt) || Date.now(), updatedAt: Number(chat.updatedAt) || Date.now(), messages, folder
  };
}

export function cleanPrefs(incoming, current) {
  const next = {};
  for (const [key, fallback] of Object.entries(store.DEFAULT_PREFS)) {
    const value = incoming?.[key];
    if (key === 'activeChatId' || value === undefined || value === null) continue;
    if (typeof value === typeof fallback && Array.isArray(value) === Array.isArray(fallback)) next[key] = value;
  }
  const text = (v) => typeof v === 'string';
  next.prompts = [...current.prompts, ...(next.prompts || []).filter((p) => validId(p?.id) && text(p.title) && text(p.text) && !current.prompts.some((c) => c.id === p.id))];
  next.added = [...current.added, ...(next.added || []).filter((m) => text(m?.id) && !current.added.some((c) => c.id === m.id))];
  next.votes = { ...Object.fromEntries(Object.entries(next.votes || {}).filter(([, v]) => text(v?.winner) && text(v?.loser))), ...current.votes };
  return next;
}

async function importBackup(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    return app.toast('That file is not a readable backup.');
  }
  if (data?.app !== 'OmniChat' || !Array.isArray(data.chats)) return app.toast('That is not an OmniChat backup.');
  app.restore(
    data.chats.map(cleanChat).filter(Boolean),
    cleanPrefs(data.prefs, app.prefs),
    data.settings && Object.fromEntries(Object.keys(store.DEFAULT_SETTINGS).filter((k) => typeof data.settings[k] === 'string').map((k) => [k, data.settings[k]]))
  );
}

/* ---------- "/" prompt menu ---------- */

let matches = [];
let index = 0;

function renderSlash() {
  const input = $('#input');
  const found = input.value.match(/^\/([^\n]{0,30})$/);
  matches = found ? app.prefs.prompts.filter((p) => p.title.toLowerCase().includes(found[1].toLowerCase())) : [];
  index = Math.min(index, Math.max(0, matches.length - 1));
  const menu = $('#slashMenu');
  menu.classList.toggle('open', matches.length > 0);
  menu.innerHTML = matches.map((p, i) => `<button class="menu-item${i === index ? ' selected' : ''}" data-slash="${i}">
    <i class="ph ph-lightning"></i><span class="menu-name">/${escapeHtml(p.title)}<small>${escapeHtml(p.text.slice(0, 60))}</small></span></button>`).join('');
  menu.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
}

function insertPrompt(i) {
  const input = $('#input');
  input.value = matches[i].text;
  $('#slashMenu').classList.remove('open');
  matches = [];
  input.dispatchEvent(new Event('input'));
  input.focus();
}

// Downloads the new build and restarts into it.
async function installUpdate() {
  const button = $('#updateBtn');
  if (button.disabled || !window.omni) return;
  const label = button.querySelector('span');
  button.disabled = true;
  label.textContent = 'Checking';
  const result = await window.omni.installUpdate();
  if (result?.status === 'restarting') {
    label.textContent = 'Restarting';
    return;
  }
  button.disabled = false;
  label.textContent = 'Update';
  if (result?.status === 'latest') app.toast('You have the latest version.');
  else if (result?.status === 'manual') window.open('https://github.com/robloxguyscripts-jpg/OmniChat/releases/latest');
  else if (result?.status === 'error') app.toast(`Update failed: ${result.message}`);
}

/* ---------- sign in through the web browser ---------- */

async function browserSignIn() {
  app.toast('Finish signing in in your browser, then allow OmniChat.');
  const token = await window.omni?.signInWithBrowser();
  if (!token || !window.puter) return;
  app.stop(); // the request still waiting on the popup cannot finish
  window.puter.setAuthToken(token);
  $('#authHelp').hidden = true;
  app.toast('Signed in. Press Regenerate or send your message again.');
}

/* ---------- start ---------- */

export async function initExtras(hooks) {
  app = hooks;
  const input = $('#input');
  input.addEventListener('input', () => { index = 0; renderSlash(); });
  input.addEventListener('blur', () => setTimeout(() => $('#slashMenu').classList.remove('open'), 150));
  // Capture phase: this runs before Enter sends the message.
  input.addEventListener('keydown', (event) => {
    if (!$('#slashMenu').classList.contains('open') || !matches.length) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) index = (index + step + matches.length) % matches.length;
    else if (event.key === 'Enter' || event.key === 'Tab') insertPrompt(index);
    else if (event.key === 'Escape') $('#slashMenu').classList.remove('open');
    else return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (step) renderSlash();
  }, true);
  $('#slashMenu').addEventListener('click', (event) => {
    const item = event.target.closest('[data-slash]');
    if (item) insertPrompt(Number(item.dataset.slash));
  });

  $('#toolBtn').addEventListener('click', () => openToolbox());
  $('#agentBtn').addEventListener('click', () => openToolbox('tools'));
  $('#toolBody').addEventListener('click', (event) => {
    const mode = event.target.closest('[data-mode]');
    if (mode) changeAgent({ mode: mode.dataset.mode });
    else if (event.target.closest('[data-workspace]')) changeAgent();
    else if (event.target.closest('[data-servers]')) changeAgent({ servers: $('#mcpServers').value });
  });
  showAgentMode();
  $('#toolClose').addEventListener('click', app.closeOverlays);
  $('#toolOverlay').addEventListener('pointerdown', (event) => {
    if (event.target === event.currentTarget) app.closeOverlays();
  });
  $('#toolTabs').addEventListener('click', (event) => {
    const button = event.target.closest('[data-tool]');
    if (!button) return;
    tab = button.dataset.tool;
    renderTool();
  });
  const body = $('#toolBody');
  body.addEventListener('submit', (event) => {
    event.preventDefault();
    const title = event.target.elements.title.value.trim().replace(/^\//, '');
    const text = event.target.elements.text.value.trim();
    if (!title || !text) return;
    app.prefs.prompts.push({ id: store.uid(), title, text });
    app.persistPrefs();
    renderTool();
  });
  body.addEventListener('click', (event) => {
    const remove = event.target.closest('[data-remove]');
    if (remove) {
      app.prefs.prompts = app.prefs.prompts.filter((p) => p.id !== remove.dataset.remove);
      app.persistPrefs();
      renderTool();
    } else if (event.target.closest('#backupExport')) exportBackup();
    else if (event.target.closest('#backupImport')) $('#backupFile').click();
    else if (event.target.closest('#updateCheck')) checkForUpdate(true);
  });
  body.addEventListener('change', (event) => {
    if (event.target.id === 'backupFile' && event.target.files[0]) return importBackup(event.target.files[0]);
    if ('mic' in event.target.dataset) {
      app.prefs.mic = event.target.value;
      return app.persistPrefs();
    }
    const { pref } = event.target.dataset;
    if (!pref) return;
    app.prefs[pref] = event.target.checked;
    app.persistPrefs();
    if (pref !== 'autoUpdateCheck') applyNative();
  });

  window.omni?.onAuthPopup(() => { $('#authHelp').hidden = !!window.puter?.auth?.isSignedIn?.(); });
  document.querySelectorAll('[data-browser-signin]').forEach((button) => button.addEventListener('click', browserSignIn));
  $('#authHelpClose').addEventListener('click', () => { $('#authHelp').hidden = true; });
  $('#updateBtn').addEventListener('click', installUpdate);
  $('[data-update]').addEventListener('click', installUpdate);
  window.omni?.onUpdateProgress((percent) => { $('#updateBtn span').textContent = `${percent}%`; });
  $('#updateLater').addEventListener('click', () => $('#updateBanner').classList.remove('show'));

  app.version = await window.omni?.version();
  applyNative();
  if (app.prefs.autoUpdateCheck) checkForUpdate(false);
}
