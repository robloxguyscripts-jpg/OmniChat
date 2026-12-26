// The command palette: type to find an action or a model, Enter to run it.
import { $, escapeHtml } from './dom.js';
import { badgeClass, HEAVY } from './message-view.js';

let app; // { commands, closeOverlays }
let paletteItems = [];
let paletteIndex = 0;
let retryId = null; // the message a model is being chosen for

function renderPalette() {
  const terms = $('#paletteInput').value.trim().toLowerCase().split(/\s+/);
  paletteItems = app.commands(retryId).filter((c) => {
    const haystack = `${c.label} ${c.detail || ''} ${c.group} ${c.badge || ''}`.toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
  paletteIndex = Math.max(0, Math.min(paletteIndex, paletteItems.length - 1));
  let group = '';
  $('#paletteList').innerHTML = paletteItems.map((c, i) => {
    const heading = c.group === group ? '' : `<div class="menu-group">${escapeHtml(group = c.group)}</div>`;
    const selected = i === paletteIndex;
    return `${heading}<button class="menu-item${selected ? ' selected' : ''}" data-index="${i}">
      <i class="${c.active ? 'ph-fill ph-check-circle' : `${selected ? 'ph-fill' : 'ph'} ${c.icon}`}"></i>
      <span class="menu-name">${escapeHtml(c.label)}${c.detail ? `<small>${escapeHtml(c.detail)}</small>` : ''}${c.heavy ? HEAVY : ''}</span>
      ${c.badge ? `<span class="${badgeClass(c.badge)}">${c.badge}</span>` : ''}
    </button>`;
  }).join('') || '<div class="list-empty">Nothing matches</div>';
  $('#paletteList .selected')?.scrollIntoView({ block: 'nearest' });
}

export function openPalette(retry) {
  app.closeOverlays();
  retryId = retry || null;
  $('#paletteInput').value = '';
  paletteIndex = 0;
  renderPalette();
  $('#paletteOverlay').classList.add('open');
  $('#paletteInput').focus();
}

function runPaletteItem(index) {
  const item = paletteItems[index];
  if (!item) return;
  app.closeOverlays();
  $('#input').focus();
  item.run();
}

export function initPalette(hooks) {
  app = hooks;
  $('#paletteInput').addEventListener('input', () => {
    paletteIndex = 0;
    renderPalette();
  });
  $('#paletteInput').addEventListener('keydown', (event) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step && paletteItems.length) {
      event.preventDefault();
      paletteIndex = (paletteIndex + step + paletteItems.length) % paletteItems.length;
      renderPalette();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      runPaletteItem(paletteIndex);
    }
  });
  $('#paletteList').addEventListener('click', (event) => {
    const item = event.target.closest('[data-index]');
    if (item) runPaletteItem(Number(item.dataset.index));
  });
}
