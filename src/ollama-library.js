// Every model on ollama.com, searchable, with a Download button for each size.
import { escapeHtml } from './markdown.js';
import { loadOllama, OLLAMA_URL } from './providers.js';

const $ = (selector) => document.querySelector(selector);
const downloads = new Map(); // model name -> { controller, percent }

let app; // hooks supplied by app.js
let models = [];
let local = { running: false, models: [] };
let problem = '';

const address = () => (app.settings().ollamaUrl || OLLAMA_URL).trim().replace(/\/+$/, '').replace(/\/v1$/, '');
const installed = (name) => local.models.includes(name.includes(':') ? name : `${name}:latest`);
const billions = (size) => size.split('x').reduce((total, part) => total * (parseFloat(part.replace(/^e/, '')) || 1), 1) / (size.endsWith('m') ? 1000 : 1);

function sizeButton(model, label) {
  const busy = downloads.get(model);
  const done = installed(model);
  const icon = busy ? 'ph-fill ph-stop-circle' : done ? 'ph-fill ph-check-circle' : 'ph ph-download-simple';
  const big = !done && !busy && billions(label) >= 30;
  return `<button type="button" class="size${done ? ' done' : ''}${busy ? ' busy' : ''}" data-model="${escapeHtml(model)}" title="${busy ? 'Stop the download' : done ? 'Use this model' : big ? 'Very large: needs a powerful computer' : 'Download'}"><i class="${icon}"></i>${escapeHtml(label)}${busy ? ` <em>${busy.percent}%</em>` : ''}${big ? '<i class="ph ph-warning"></i>' : ''}</button>`;
}

function row({ name, about, sizes, can }) {
  const buttons = sizes.length ? sizes.map((size) => sizeButton(`${name}:${size}`, size)).join('')
    : can.includes('cloud') ? '<span class="tool-note">Runs on Ollama\'s servers only</span>' : sizeButton(name, 'latest');
  return `<div class="library-row spot"><div><strong>${escapeHtml(name)}</strong>${can.filter((c) => c !== 'cloud').map((c) => `<span class="badge badge-fast">${c}</span>`).join('')}</div>
    <p>${escapeHtml(about)}</p><div class="sizes">${buttons}</div></div>`;
}

function render() {
  if (!$('#ollamaOverlay').classList.contains('open')) return;
  const typed = $('#ollamaInput').value.trim().toLowerCase();
  const terms = typed.split(/\s+/);
  // Models that only turn text into numbers cannot chat.
  const matches = models.filter((m) => !m.can.includes('embedding') && terms.every((t) => `${m.name} ${m.about} ${m.can.join(' ')}`.toLowerCase().includes(t)));
  // A community model, or an exact tag, can be downloaded by typing its name.
  const exact = /^[\w.-]+(\/[\w.-]+)*(:[\w.-]+)?$/.test(typed) && /[/:]/.test(typed)
    ? `<div class="library-row spot"><div><strong>${escapeHtml(typed)}</strong></div><div class="sizes">${sizeButton(typed, 'download')}</div></div>` : '';
  const notice = !local.running
    ? '<div class="list-empty">Ollama is not running. Install it from <a href="https://ollama.com/download" target="_blank" rel="noopener">ollama.com/download</a>, start it, then reopen this.</div>'
    : problem ? `<div class="list-empty">${escapeHtml(problem)}</div>` : '';
  const list = $('#ollamaList');
  const scroll = list.scrollTop;
  list.innerHTML = notice + exact + (matches.map(row).join('') || (models.length ? '<div class="list-empty">No model matches. Type a full name, such as name:tag, to download it.</div>' : '<div class="list-empty">Loading the list from ollama.com…</div>'));
  list.scrollTop = scroll;
}

async function refresh() {
  local = await loadOllama(address());
  app.changed();
  render();
}

export async function openLibrary() {
  app.closeOverlays();
  $('#ollamaOverlay').classList.add('open');
  $('#ollamaInput').value = '';
  $('#ollamaInput').focus();
  problem = '';
  render();
  const [found] = await Promise.all([window.omni?.ollamaLibrary() || { error: 'The list needs the desktop app.' }, refresh()]);
  models = found.models || models;
  problem = found.error || '';
  render();
}

async function download(name) {
  const state = { controller: new AbortController(), percent: 0 };
  downloads.set(name, state);
  render();
  try {
    const response = await fetch(`${address()}/api/pull`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: name, stream: true }), signal: state.controller.signal });
    if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || `HTTP ${response.status}`);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let success = false;
    for (;;) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = done ? '' : lines.pop();
      for (const line of lines.filter(Boolean)) {
        const step = JSON.parse(line);
        if (step.error) throw new Error(step.error);
        if (step.status === 'success') success = true;
        // The model itself is by far the largest part; small files are not shown.
        if (step.total > 1e6) {
          const percent = Math.floor(((step.completed || 0) / step.total) * 100);
          if (percent !== state.percent) {
            state.percent = percent;
            render();
          }
        }
      }
      if (done) break;
    }
    if (!success) throw new Error('The download stopped early. Press it again to carry on.');
    app.toast(`${name} is ready`);
  } catch (error) {
    if (!state.controller.signal.aborted) app.toast(`${name}: ${error.message}`);
  } finally {
    downloads.delete(name);
    await refresh();
  }
}

export function initLibrary(hooks) {
  app = hooks;
  $('#ollamaInput').addEventListener('input', () => { $('#ollamaList').scrollTop = 0; render(); });
  $('#ollamaClose').addEventListener('click', app.closeOverlays);
  $('#ollamaOverlay').addEventListener('pointerdown', (event) => {
    if (event.target === event.currentTarget) app.closeOverlays();
  });
  $('#ollamaBrowse').addEventListener('click', openLibrary);
  $('#ollamaList').addEventListener('click', (event) => {
    const button = event.target.closest('[data-model]');
    if (!button) return;
    const name = button.dataset.model;
    if (downloads.has(name)) return downloads.get(name).controller.abort();
    if (!local.running) return app.toast('Start Ollama first.');
    if (!installed(name)) return download(name);
    app.use(`ollama|${name.includes(':') ? name : `${name}:latest`}`);
  });
}
