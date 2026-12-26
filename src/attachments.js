// What goes along with a message: pictures, files and a shared folder.
import { $, escapeHtml, toast } from './dom.js';
import { TEXT_EXTENSIONS, IMAGE_TYPES, MAX_TEXT_CHARS, canSee, extensionOf } from './files.js';
import { DOCUMENT_EXTENSIONS, readDocument, readFolder } from './documents.js';
import { filePill } from './message-view.js';
import { uid } from './store.js';

const MAX_ATTACHMENTS = 6;

let app; // { models, activeChat, persist, changed, closeOverlays }
let attachments = [];
let pendingFolder = null; // picked before the chat exists

export const attached = () => attachments;

// Hands over what is attached and leaves the tray empty.
export function takeAttachments() {
  const taken = attachments;
  attachments = [];
  renderAttachments();
  return taken;
}

export function takePendingFolder() {
  const folder = pendingFolder;
  pendingFolder = null;
  return folder || undefined;
}

// Screenshots are downscaled so chat history fits in localStorage.
async function compressImage(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const png = canvas.toDataURL('image/png');
  const jpeg = canvas.toDataURL('image/jpeg', 0.85);
  return png.length <= jpeg.length ? png : jpeg;
}

const imagesAllowed = () => app.models().every(canSee);

export function applyImageSupport() {
  const images = imagesAllowed();
  $('#fileInput').accept = [...[...TEXT_EXTENSIONS, ...DOCUMENT_EXTENSIONS].map((e) => `.${e}`), ...(images ? IMAGE_TYPES : [])].join(',');
  $('#attachBtn').title = images ? 'Attach images or text files' : 'Attach text files (this model cannot read images)';
  $('#dropHint').textContent = `${images ? 'PNG, JPG, WebP, ' : ''}${[...DOCUMENT_EXTENSIONS, ...TEXT_EXTENSIONS].join(', ')}`;
  if (!images && attachments.some((a) => a.url)) {
    attachments = attachments.filter((a) => !a.url);
    renderAttachments();
    toast('Removed images: this model cannot read them.');
  }
}

async function addFiles(files) {
  for (const file of files) {
    if (attachments.length >= MAX_ATTACHMENTS) {
      toast(`Up to ${MAX_ATTACHMENTS} attachments per message.`);
      break;
    }
    try {
      if (IMAGE_TYPES.includes(file.type)) {
        if (!imagesAllowed()) {
          toast('This model cannot read images.');
          continue;
        }
        attachments.push({ id: uid(), name: file.name || 'image', url: await compressImage(file) });
      } else if (TEXT_EXTENSIONS.includes(extensionOf(file.name))) {
        if (file.size > MAX_TEXT_CHARS * 4) throw new Error('too large');
        const text = await file.text();
        if (text.length > MAX_TEXT_CHARS) throw new Error('too large');
        if (text.includes('\0')) throw new Error('binary');
        attachments.push({ id: uid(), name: file.name, text });
      } else if (DOCUMENT_EXTENSIONS.includes(extensionOf(file.name))) {
        attachments.push({ id: uid(), name: file.name, text: await readDocument(file) });
      } else {
        toast(`${file.name}: that file type is not supported.`);
      }
    } catch (error) {
      const why = { 'too large': 'is too large to attach', 'no text': 'has no readable text (a scan?)' }[error.message] || 'could not be read';
      console.warn('Attachment failed', error);
      toast(`${file.name || 'That file'} ${why}.`);
    }
  }
  renderAttachments();
}

function renderAttachments() {
  const tray = $('#attachments');
  const known = new Set([...tray.children].map((el) => el.dataset.id));
  const wanted = new Set(attachments.map((a) => a.id));
  [...tray.children].forEach((el) => { if (!wanted.has(el.dataset.id)) el.remove(); });
  for (const item of attachments) {
    if (known.has(item.id)) continue;
    const el = document.createElement('figure');
    el.dataset.id = item.id;
    el.className = item.url ? 'thumbnail' : 'pill';
    el.innerHTML = `${item.url ? `<img src="${item.url}" alt="${escapeHtml(item.name)}">` : filePill(item.name)}<button type="button" title="Remove"><i class="ph ph-x"></i></button>`;
    tray.appendChild(el);
  }
  app.changed();
}

export function renderFolder() {
  const folder = app.activeChat()?.folder || pendingFolder;
  const chip = $('#folderChip');
  chip.hidden = !folder;
  if (folder) chip.querySelector('span').textContent = `${folder.name}: ${folder.files.length} file${folder.files.length === 1 ? '' : 's'} shared with every message`;
}

function setFolder(folder) {
  const chat = app.activeChat();
  if (chat) {
    chat.folder = folder;
    app.persist();
  } else {
    pendingFolder = folder;
  }
  renderFolder();
}

async function addFolder(list) {
  if (!list.length) return;
  const { skipped, ...folder } = await readFolder(list);
  if (!folder.files.length) return toast('No readable text or code files in that folder.');
  setFolder(folder);
  toast(`Added ${folder.files.length} files${skipped ? `, skipped ${skipped} (large, binary, build or secret files)` : ''}.`);
}

export function initAttachments(hooks) {
  app = hooks;
  $('#attachBtn').addEventListener('click', () => $('#fileInput').click());
  $('#folderBtn').addEventListener('click', () => $('#folderInput').click());
  $('#folderChip button').addEventListener('click', () => setFolder(undefined));
  $('#folderInput').addEventListener('change', async (event) => {
    await addFolder([...event.target.files]);
    event.target.value = '';
  });
  $('#fileInput').addEventListener('change', (event) => {
    addFiles([...event.target.files]);
    event.target.value = '';
  });
  $('#attachments').addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    const { id } = button.closest('figure').dataset;
    attachments = attachments.filter((a) => a.id !== id);
    renderAttachments();
  });
  document.addEventListener('paste', (event) => {
    if (document.querySelector('.overlay.open')) return;
    const files = [...(event.clipboardData?.files || [])];
    if (!files.length) return; // plain text pastes normally
    event.preventDefault();
    addFiles(files);
  });
  let dragDepth = 0;
  const showDrop = (on) => $('#dropOverlay').classList.toggle('open', on);
  const hasFiles = (event) => event.dataTransfer?.types.includes('Files');
  document.addEventListener('dragenter', (event) => {
    if (!hasFiles(event)) return;
    dragDepth += 1;
    showDrop(true);
  });
  document.addEventListener('dragleave', (event) => {
    if (!hasFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) showDrop(false);
  });
  // Dropped files must never navigate the window away from the app.
  document.addEventListener('dragover', (event) => event.preventDefault());
  document.addEventListener('drop', (event) => {
    event.preventDefault();
    dragDepth = 0;
    showDrop(false);
    app.closeOverlays();
    addFiles([...(event.dataTransfer?.files || [])]);
  });
}
