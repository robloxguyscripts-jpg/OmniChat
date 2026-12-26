// Typing "/" at the start of a message offers the saved prompts.
import { $, escapeHtml } from './dom.js';

let prefs;
let matches = [];
let index = 0;

function renderSlash() {
  const input = $('#input');
  const found = input.value.match(/^\/([^\n]{0,30})$/);
  matches = found ? prefs.prompts.filter((p) => p.title.toLowerCase().includes(found[1].toLowerCase())) : [];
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

export function initSlashMenu(saved) {
  prefs = saved;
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
}
