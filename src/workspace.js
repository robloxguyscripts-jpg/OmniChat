// The workspace panel: the files on the left, the open ones as tabs, and buttons
// to open them in an editor that is installed.
import { escapeHtml } from './dom.js';
import { openCanvas, runInWindow } from './canvas.js';
import { canvasKind } from './files.js';

const $ = (selector) => document.querySelector(selector);
const open = new Map(); // name -> { text, saved, changed }
let current = null;
let toast = () => {};
let app = { prefs: {}, persistPrefs: () => {} };
const RUNS = /\.(py|c|cc|cpp|java|html?|svg|js|css|md)$/i;

const dirty = (file) => file.text !== file.saved;

function renderTabs() {
  $('#wsTabs').innerHTML = [...open].map(([name, file]) => `<span class="ws-tab${name === current ? ' active' : ''}" data-tab="${escapeHtml(name)}" title="${escapeHtml(name)}">
      <button type="button" data-show>${escapeHtml(name.split('/').pop())}${dirty(file) ? ' <i class="ph-fill ph-circle"></i>' : ''}</button>
      <button type="button" data-close title="Close file"><i class="ph ph-x"></i></button></span>`).join('');
  const file = open.get(current);
  $('#wsSave').disabled = !file || !dirty(file);
  $('#wsRun').disabled = !file || !RUNS.test(current);
  $('#wsAsk').disabled = !file;
  const editor = $('#wsText');
  editor.disabled = !file;
  if (editor.value !== (file?.text ?? '')) editor.value = file?.text ?? '';
  $('#wsList').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.file === current));
}

async function refresh() {
  const result = await window.omni?.files?.list();
  if (!result || result.error) return toast(result?.error || 'The workspace could not be read.');
  $('#wsRoot').textContent = result.root;
  $('#wsList').innerHTML = (result.files.map((name) => {
    const depth = name.split('/').length - 1;
    return `<button type="button" data-file="${escapeHtml(name)}" title="${escapeHtml(name)}" style="--depth:${depth}"><i class="ph ph-file-text"></i><span>${escapeHtml(name)}</span></button>`;
  }).join('') || '<div class="list-empty">No files yet. Ask the AI to make some.</div>') + (result.more ? '<div class="list-empty">Only the first 800 files are shown.</div>' : '');
  filter();
  renderTabs();
}

// The box above the list finds files by name, or names a new one.
function filter() {
  const wanted = $('#wsName').value.trim().toLowerCase();
  $('#wsList').querySelectorAll('[data-file]').forEach((b) => { b.hidden = !b.dataset.file.toLowerCase().includes(wanted); });
}

async function create() {
  const name = $('#wsName').value.trim().replace(/\\/g, '/');
  if (!name) return toast('Type a file name first.');
  const result = await window.omni.files.write(name, '');
  if (result.error) return toast(/changed on disk/.test(result.error) ? 'That file already exists.' : result.error);
  $('#wsName').value = '';
  await refresh();
  await show(name);
  $('#wsText').focus();
}

// Edits saved by the linked editor, or written by the model, appear here.
async function sync() {
  if (!$('#wsOverlay').classList.contains('open')) return;
  for (const [name, file] of open) {
    if (dirty(file)) continue;
    const result = await window.omni.files.read(name);
    if (result.error || result.changed === file.changed) continue;
    const text = result.text.replace(/\r\n/g, '\n');
    Object.assign(file, { text, saved: text, changed: result.changed });
  }
  await refresh();
}

async function show(name) {
  if (!open.has(name)) {
    const result = await window.omni.files.read(name);
    if (result.error) return toast(result.error);
    const text = result.text.replace(/\r\n/g, '\n');
    open.set(name, { text, saved: text, changed: result.changed });
  }
  current = name;
  renderTabs();
}

async function save() {
  const name = current;
  const file = open.get(name);
  if (!file || !dirty(file)) return;
  const text = file.text;
  const result = await window.omni.files.write(name, text, file.changed);
  if (result.error) return toast(result.error);
  Object.assign(file, { saved: text, changed: result.changed });
  renderTabs();
  toast(`Saved ${name}`);
}

function close(name) {
  const file = open.get(name);
  if (file && dirty(file) && !file.warned) {
    file.warned = true;
    return toast('Not saved. Press close again to discard the changes.');
  }
  open.delete(name);
  if (current === name) current = [...open.keys()].pop() || null;
  renderTabs();
}

// Every open tab goes to the editor, the one on show last so it ends in front.
const tabs = () => [...open.keys()].filter((name) => name !== current).concat(current ? [current] : []);

export async function openWorkspace() {
  $('#wsOverlay').classList.add('open');
  const editors = await window.omni?.files?.editors() || [];
  $('#wsEditors').innerHTML = editors.map((name) => `<button type="button" class="btn" data-editor="${escapeHtml(name)}"><i class="ph ph-arrow-square-out"></i> ${escapeHtml(name)}</button>`).join('')
    || '<span class="tool-note">No editor found (VS Code, Cursor, Windsurf, VSCodium, Zed or IntelliJ IDEA).</span>';
  $('#wsLink').innerHTML = `<option value="">No linked editor</option>${editors.map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('')}`;
  $('#wsLink').value = editors.includes(app.prefs.linkedEditor) ? app.prefs.linkedEditor : '';
  // Files the AI has changed since are read again, unless edited here.
  for (const [name, file] of open) if (!dirty(file)) open.delete(name);
  await refresh();
  if (current && !open.has(current)) await show(current);
}

export function initWorkspace(tell, hooks) {
  toast = tell;
  app = hooks;
  const hide = () => $('#wsOverlay').classList.remove('open');
  window.omni?.files?.onChange(sync);
  $('#wsName').addEventListener('input', filter);
  $('#wsName').addEventListener('keydown', (event) => { if (event.key === 'Enter') create(); });
  $('#wsNew').addEventListener('click', create);
  $('#wsLink').addEventListener('change', (event) => {
    app.prefs.linkedEditor = event.target.value;
    app.persistPrefs();
    if (!event.target.value) return toast('Editor unlinked.');
    toast(`Linked to ${event.target.value}. Files the model writes open there.`);
    window.omni.files.openIn(event.target.value, tabs());
  });
  $('#wsRun').addEventListener('click', async () => {
    const name = current;
    await save();
    hide();
    const lang = name.split('.').pop().toLowerCase();
    if (canvasKind(lang) === 'run') runInWindow(open.get(name).text, lang);
    else openCanvas(open.get(name).text, lang, true);
  });
  $('#wsAsk').addEventListener('click', () => {
    const file = open.get(current);
    const box = $('#input');
    box.value = `About ${current}:\n\`\`\`${current.split('.').pop()}\n${file.text}\n\`\`\`\n`;
    box.dispatchEvent(new Event('input'));
    hide();
    box.focus();
  });
  $('#filesBtn').addEventListener('click', openWorkspace);
  $('#wsClose').addEventListener('click', hide);
  $('#wsOverlay').addEventListener('pointerdown', (event) => {
    if (event.target === event.currentTarget) hide();
  });
  $('#wsRefresh').addEventListener('click', openWorkspace);
  $('#wsSave').addEventListener('click', save);
  $('#wsList').addEventListener('click', (event) => {
    const button = event.target.closest('[data-file]');
    if (button) show(button.dataset.file);
  });
  $('#wsTabs').addEventListener('click', (event) => {
    const name = event.target.closest('[data-tab]')?.dataset.tab;
    if (!name) return;
    if (event.target.closest('[data-close]')) close(name);
    else show(name);
  });
  $('#wsText').addEventListener('input', (event) => {
    const file = open.get(current);
    if (!file) return;
    const was = dirty(file);
    Object.assign(file, { text: event.target.value, warned: false });
    if (was !== dirty(file)) renderTabs();
  });
  $('#wsOverlay').addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      save();
    }
  });
  $('#wsEditors').addEventListener('click', async (event) => {
    const name = event.target.closest('[data-editor]')?.dataset.editor;
    if (!name) return;
    const result = await window.omni.files.openIn(name, tabs());
    toast(result?.error || `Opening in ${name}`);
  });
}
