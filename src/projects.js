// Project folders: chats grouped together, each group with its own
// instructions and files that go with every message in it.
import * as store from './store.js';
import { escapeHtml } from './markdown.js';
import { readDocument, DOCUMENT_EXTENSIONS } from './documents.js';
import { TEXT_EXTENSIONS, MAX_TEXT_CHARS, extensionOf, withFiles } from './files.js';

const $ = (selector) => document.querySelector(selector);
const MAX_FILES = 20;

let projects = store.loadProjects();
let app; // hooks supplied by app.js
let draft = null; // the project being edited

export const allProjects = () => projects;
export const currentProject = () => projects.find((p) => p.id === app?.prefs.project) || null;

export function projectPrompt(chat) {
  const project = projects.find((p) => p.id === chat.project);
  if (!project) return '';
  return [
    project.instructions && `Instructions for the project "${project.name}":\n${project.instructions}`,
    project.files.length && `Files of the project "${project.name}". Use them when they help.\n\n${withFiles('', project.files)}`
  ].filter(Boolean).join('\n\n');
}

// Projects from a backup are added; ones already here are kept as they are.
export function mergeProjects(incoming) {
  const text = (v) => typeof v === 'string';
  const clean = (Array.isArray(incoming) ? incoming : [])
    .filter((p) => /^[\w-]{1,64}$/.test(p?.id) && text(p.name) && !projects.some((mine) => mine.id === p.id))
    .map((p) => ({ id: p.id, name: p.name.slice(0, 60), instructions: text(p.instructions) ? p.instructions : '', files: (Array.isArray(p.files) ? p.files : []).filter((f) => text(f?.name) && text(f.text)) }));
  projects = [...projects, ...clean];
  return store.saveProjects(projects);
}

function renderButton() {
  const project = currentProject();
  $('#projectBtn').classList.toggle('active', !!project);
  $('#projectBtn').innerHTML = `<i class="${project ? 'ph-fill ph-folder-simple' : 'ph ph-folders'}"></i><span>${escapeHtml(project?.name || 'All chats')}</span><i class="ph ph-caret-down"></i>`;
}

function renderMenu() {
  const chat = app.activeChat();
  const row = (id, name, icon) => {
    const active = (app.prefs.project || '') === id;
    const move = chat && (chat.project || '') !== id
      ? `<button type="button" class="icon-btn" data-move="${id}" title="Move this chat ${id ? 'here' : 'out of its project'}"><i class="ph ph-arrow-bend-down-right"></i></button>` : '';
    const edit = id ? `<button type="button" class="icon-btn" data-edit="${id}" title="Edit project"><i class="ph ph-pencil-simple"></i></button>` : '';
    return `<div class="project-row"><button type="button" class="menu-item${active ? ' active' : ''}" data-open="${id}"><i class="${active ? 'ph-fill' : 'ph'} ${icon}"></i><span class="menu-name">${escapeHtml(name)}</span></button>${move}${edit}</div>`;
  };
  $('#projectMenu').innerHTML = row('', 'All chats', 'ph-folders')
    + projects.map((p) => row(p.id, p.name, 'ph-folder-simple')).join('')
    + '<button type="button" class="menu-item add-more" data-new><i class="ph-bold ph-plus"></i><span class="menu-name">New project</span></button>';
}

export function toggleProjectMenu(open) {
  const menu = $('#projectMenu');
  const next = open ?? !menu.classList.contains('open');
  if (next) renderMenu();
  menu.classList.toggle('open', next);
  $('#projectBtn').setAttribute('aria-expanded', String(next));
}

function select(id) {
  // Opening a project is coding work.
  if (id && id !== app.prefs.project) app.openedProject();
  app.prefs.project = id;
  app.persistPrefs();
  renderButton();
  app.renderSidebar();
}

function renderFiles() {
  $('#projectFiles').innerHTML = draft.files.map((f, i) => `<span class="pill"><i class="ph ph-file-text"></i><span class="file-name">${escapeHtml(f.name)}</span><button type="button" data-drop="${i}" title="Remove"><i class="ph ph-x"></i></button></span>`).join('')
    || '<span class="tool-note">No files yet.</span>';
}

function edit(project) {
  app.closeOverlays();
  draft = project ? structuredClone(project) : { id: store.uid(), name: '', instructions: '', files: [] };
  $('#projectName').value = draft.name;
  $('#projectText').value = draft.instructions;
  $('#projectDelete').hidden = !project;
  $('#projectDelete').classList.remove('sure');
  $('#projectDelete span').textContent = 'Delete project';
  renderFiles();
  $('#projectOverlay').classList.add('open');
  $('#projectName').focus();
}

async function addFiles(files) {
  for (const file of files) {
    if (draft.files.length >= MAX_FILES) { app.toast(`Up to ${MAX_FILES} files per project.`); break; }
    try {
      const kind = extensionOf(file.name);
      let text;
      if (TEXT_EXTENSIONS.includes(kind) && file.size <= MAX_TEXT_CHARS * 4) text = await file.text();
      else if (DOCUMENT_EXTENSIONS.includes(kind)) text = await readDocument(file);
      if (text === undefined || text.length > MAX_TEXT_CHARS || text.includes('\0')) throw new Error('unreadable');
      draft.files.push({ name: file.name, text });
    } catch {
      app.toast(`${file.name} could not be added.`);
    }
  }
  renderFiles();
}

function save(event) {
  event.preventDefault();
  draft.name = $('#projectName').value.trim();
  draft.instructions = $('#projectText').value.trim();
  if (!draft.name) return app.toast('Give the project a name.');
  const next = projects.some((p) => p.id === draft.id) ? projects.map((p) => (p.id === draft.id ? draft : p)) : [...projects, draft];
  if (!store.saveProjects(next)) return app.toast('Not enough local storage for those files.');
  projects = next;
  app.closeOverlays();
  select(draft.id);
}

// Its chats stay; only the grouping and its files go.
function remove() {
  const button = $('#projectDelete');
  if (!button.classList.contains('sure')) {
    button.classList.add('sure');
    button.querySelector('span').textContent = 'Click again to delete';
    return;
  }
  const left = projects.filter((p) => p.id !== draft.id);
  if (!store.saveProjects(left)) return app.toast('The folder could not be deleted: local storage is full.');
  projects = left;
  app.chats().forEach((chat) => { if (chat.project === draft.id) delete chat.project; });
  app.persist();
  app.closeOverlays();
  select(app.prefs.project === draft.id ? '' : app.prefs.project);
}

export function initProjects(hooks) {
  app = hooks;
  if (!currentProject()) app.prefs.project = '';
  renderButton();
  $('#projectBtn').addEventListener('click', () => toggleProjectMenu());
  $('#projectMenu').addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    const { open, move, edit: target } = button.dataset;
    toggleProjectMenu(false);
    if (open !== undefined) select(open);
    else if (move !== undefined) {
      const chat = app.activeChat();
      if (move) chat.project = move;
      else delete chat.project;
      app.persist();
      select(move);
    } else if (target) edit(projects.find((p) => p.id === target));
    else edit(null);
  });
  document.addEventListener('pointerdown', (event) => {
    if (!event.target.closest('.project-switch')) toggleProjectMenu(false);
  });
  $('#projectForm').addEventListener('submit', save);
  $('#projectCancel').addEventListener('click', app.closeOverlays);
  $('#projectClose').addEventListener('click', app.closeOverlays);
  $('#projectDelete').addEventListener('click', remove);
  $('#projectAdd').addEventListener('click', () => $('#projectInput').click());
  $('#projectInput').addEventListener('change', async (event) => {
    await addFiles([...event.target.files]);
    event.target.value = '';
  });
  $('#projectFiles').addEventListener('click', (event) => {
    const drop = event.target.closest('[data-drop]');
    if (!drop) return;
    draft.files.splice(Number(drop.dataset.drop), 1);
    renderFiles();
  });
  $('#projectOverlay').addEventListener('pointerdown', (event) => {
    if (event.target === event.currentTarget) app.closeOverlays();
  });
}
