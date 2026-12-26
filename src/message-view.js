// How a message looks, as markup. Nothing here knows about chats or streams:
// what it depends on is passed in.
import { escapeHtml } from './dom.js';
import { renderMarkdown, copyButton } from './markdown.js';

export const HEAVY = '<span class="heavy">drains free credit fast</span>';
export const badgeClass = (badge) => `badge badge-${badge.toLowerCase()}`;
export const filePill = (name) => `<i class="ph ph-file-text"></i><span class="file-name">${escapeHtml(name)}</span>`;

const ICONS = {
  web_search: ['ph-magnifying-glass', 'Searched the web'],
  web_fetch: ['ph-globe', 'Read a page'],
  list_files: ['ph-folder-open', 'Listed files'],
  read_file: ['ph-file-text', 'Read a file'],
  write_file: ['ph-pencil-simple', 'Wrote a file'],
  run_command: ['ph-terminal-window', 'Ran a command'],
  open: ['ph-arrow-square-out', 'Opened']
};

function toolChips(steps = []) {
  if (!steps.length) return '';
  return `<div class="tool-steps">${steps.map((step) => {
    const [icon, label] = ICONS[step.name] || ['ph-plugs-connected', step.name.replace('__', ' · ') || 'Bad call'];
    const state = step.ok === undefined ? '<i class="ph ph-circle-notch spin"></i>' : step.ok ? '<i class="ph-bold ph-check"></i>' : '<i class="ph-fill ph-warning-circle"></i>';
    const undo = !step.undo ? '' : step.undone
      ? '<em><i class="ph ph-arrow-counter-clockwise"></i> Undone</em>'
      : `<button type="button" class="act" data-action="undo" data-undo="${escapeHtml(step.undo)}" title="Put the files back as they were"><i class="ph ph-arrow-counter-clockwise"></i><span>Undo</span></button>`;
    // A program the model saved or opened can be run here.
    const show = step.file && step.ok && !step.undone
      ? `<button type="button" class="act" data-action="show" data-file="${escapeHtml(step.file)}" title="Open it in the app"><i class="ph ph-play"></i><span>${/\.(py|c|cc|cpp|java)$/i.test(step.file) ? 'Run' : 'View'}</span></button>`
      : '';
    return `<div class="tool-step${step.ok === false ? ' failed' : ''}" title="${escapeHtml(step.output || '')}"><i class="ph ${icon}"></i><b>${escapeHtml(label)}</b><span>${escapeHtml(step.summary || '')}</span>${state}${show}${undo}</div>`;
  }).join('')}</div>`;
}

// state: shown, how much of a reply still arriving is visible (undefined once it
// is complete); editing; voted, for the preferred Arena answer; and cheaper, the
// model offered after a failure.
export function messageMarkup(message, { shown, editing, voted, cheaper }) {
  const action = (name, icon, label) => `<button class="act" type="button" data-action="${name}"><i class="ph ${icon}"></i><span>${label}</span></button>`;

  if (message.role === 'user') {
    const docs = message.files?.length ? `<div class="msg-files">${message.files.map((file) => `<span class="pill">${filePill(file.name)}</span>`).join('')}</div>` : '';
    const images = (message.images || []).map((src) => `<img src="${escapeHtml(src)}" alt="Attached image">`).join('');
    if (editing) {
      return `<div class="bubble editing">
        ${images ? `<div class="msg-images">${images}</div>` : ''}
        <textarea class="edit-input">${escapeHtml(message.content)}</textarea>
        <div class="edit-row"><button class="btn" data-action="cancel-edit">Cancel</button><button class="btn primary" data-action="save-edit">Resend</button></div>
      </div>`;
    }
    return `${images ? `<div class="msg-images">${images}</div>` : ''}${docs}
      ${message.content ? `<div class="bubble">${escapeHtml(message.content)}</div>` : ''}
      <div class="msg-actions">${copyButton()}${action('edit', 'ph-pencil-simple', 'Edit and resend')}${action('fork', 'ph-git-fork', 'Branch')}</div>`;
  }

  const streaming = shown !== undefined;
  let body;
  if (!streaming && !message.content && message.tools?.length) {
    body = '';
  } else if (streaming && !message.content) {
    body = '<div class="thinking" aria-label="Thinking"><span></span><span></span><span></span><span></span><span></span></div><small class="waiting" role="status"></small>';
  } else {
    const text = streaming ? message.content.slice(0, shown) : message.content;
    body = `<div class="reply"><div class="markdown">${renderMarkdown(text)}</div></div>`;
  }
  const notes = [
    message.error ? `<div class="error-card"><i class="ph-fill ph-warning-circle"></i><span>${escapeHtml(message.error)}</span></div>${fallbackButton(cheaper)}` : '',
    message.stopped ? '<div class="stopped">Stopped</div>' : ''
  ].join('');
  const actions = streaming ? '' : `<div class="msg-actions">${message.content ? copyButton() : ''}${action('regenerate', 'ph-arrows-clockwise', 'Regenerate')}${action('retry-with', 'ph-shuffle', 'Retry with')}${action('fork', 'ph-git-fork', 'Branch')}${voteButton(message, voted)}${message.cost === undefined ? '' : `<span class="cost" title="Estimated from text length and list price">≈$${message.cost < 0.01 ? message.cost.toFixed(4) : message.cost.toFixed(2)}</span>`}</div>`;
  const meta = message.arena ? `<div class="msg-meta">${escapeHtml(message.model || '')}</div>` : '';
  return `${meta}${toolChips(message.tools)}${body}${notes}${actions}`;
}

const fallbackButton = (cheaper) => `<button class="btn fallback" data-action="fallback"><i class="ph ph-arrows-clockwise"></i> Retry with ${escapeHtml(cheaper)} (cheaper)</button>`;

function voteButton(message, won) {
  if (!message.arena || !message.content) return '';
  return `<button class="act vote${won ? ' won' : ''}" type="button" data-action="vote"><i class="${won ? 'ph-fill' : 'ph'} ph-trophy"></i><span>${won ? 'Preferred' : 'Prefer this'}</span></button>`;
}

// An inline caret after the last character, so it never sits on top of text.
export function placeCaret(el) {
  const markdown = el.querySelector('.reply .markdown');
  if (!markdown) return;
  const walker = document.createTreeWalker(markdown, NodeFilter.SHOW_TEXT,
    (node) => (node.textContent.trim() && !node.parentElement.closest('.code-head') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP));
  let last = null;
  while (walker.nextNode()) last = walker.currentNode;
  if (!last) return;
  const caret = document.createElement('span');
  caret.className = 'caret';
  const end = last.textContent.trimEnd().length;
  const rest = last.splitText(end);
  rest.parentNode.insertBefore(caret, rest);
}
