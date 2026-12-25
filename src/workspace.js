// The workspace panel: the files on the left, the open ones as tabs, and buttons
// to open them in an editor that is installed.
import { escapeHtml } from './markdown.js';

const $ = (selector) => document.querySelector(selector);
const open = new Map(); // name -> { text, saved, changed }
let current = null;
let toast = () => {};

const dirty = (file) => file.text !== file.saved;

function renderTabs() {
  $('#wsTabs').innerHTML = [...open].map(([name, file]) => `<span class="ws-tab${name === current ? ' active' : ''}" data-tab="${escapeHtml(name)}" title="${escapeHtml(name)}">
      <button type="button" data-show>${escapeHtml(name.split('/').pop())}${dirty(file) ? ' <i class="ph-fill ph-circle"></i>' : ''}</button>
      <button type="button" data-close title="Close file"><i class="ph ph-x"></i></button></span>`).join('');
  const file = open.get(current);
  $('#wsSave').disabled = !file || !dirty(file);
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
  renderTabs();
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

export async function openWorkspace() {
  $('#wsOverlay').classList.add('open');
  const editors = await window.omni?.files?.editors() || [];
  $('#wsEditors').innerHTML = editors.map((name) => `<button type="button" class="btn" data-editor="${escapeHtml(name)}"><i class="ph ph-arrow-square-out"></i> ${escapeHtml(name)}</button>`).join('')
    || '<span class="tool-note">No editor found (VS Code, Cursor, Windsurf, VSCodium, Zed or IntelliJ IDEA).</span>';
  // Files the AI has changed since are read again, unless edited here.
  for (const [name, file] of open) if (!dirty(file)) open.delete(name);
  await refresh();
  if (current && !open.has(current)) await show(current);
}

export function initWorkspace(tell) {
  toast = tell;
  const hide = () => $('#wsOverlay').classList.remove('open');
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
    const result = await window.omni.files.openIn(name, current);
    toast(result?.error || `Opening in ${name}`);
  });
}
