// "Add more models": Puter's full list, searched and added to the menu.
import { $, escapeHtml } from './dom.js';
import { loadCatalog } from './catalog.js';
import { listModels, setAddedModels } from './providers.js';
import { HEAVY } from './message-view.js';

const CATALOG_LIMIT = 60;

let app; // { prefs, persistPrefs, settings, setModel, modelsChanged, closeOverlays }
let catalog = [];
let catalogSlot = 'A';

export async function openCatalog(slot) {
  app.closeOverlays();
  catalogSlot = slot;
  $('#catalogInput').value = '';
  $('#catalogOverlay').classList.add('open');
  $('#catalogInput').focus();
  $('#catalogList').innerHTML = '<div class="list-empty">Loading Puter models…</div>';
  try {
    catalog = await loadCatalog();
    renderCatalog();
  } catch (error) {
    console.warn('Model list failed', error);
    $('#catalogList').innerHTML = '<div class="list-empty">Could not load the model list. Check your connection and reopen.</div>';
  }
}

function renderCatalog() {
  const terms = $('#catalogInput').value.trim().toLowerCase().split(/\s+/);
  const defaults = new Set(listModels(app.settings()).filter((m) => m.group.startsWith('Free')).map((m) => m.model));
  const mine = new Set(app.prefs.added.map((m) => m.id));
  const matches = catalog.filter((m) => !defaults.has(m.id) && terms.every((t) => `${m.id} ${m.name} ${m.source}`.toLowerCase().includes(t)));
  matches.sort((a, b) => Number(mine.has(b.id)) - Number(mine.has(a.id)));
  const rows = matches.slice(0, CATALOG_LIMIT).map((m) => `<div class="catalog-row">
      <button class="menu-item" data-pick="${escapeHtml(m.id)}" title="${escapeHtml(m.id)}">
        <i class="${mine.has(m.id) ? 'ph-fill ph-check-circle' : 'ph ph-plus-circle'}"></i>
        <span class="menu-name">${escapeHtml(m.name)}<small>${escapeHtml(m.source)} · ${m.price}</small></span>${m.heavy ? HEAVY : ''}
      </button>${mine.has(m.id) ? `<button class="icon-btn" data-drop="${escapeHtml(m.id)}" title="Remove from my list"><i class="ph ph-trash"></i></button>` : ''}
    </div>`);
  if (matches.length > CATALOG_LIMIT) rows.push(`<div class="list-empty">${matches.length - CATALOG_LIMIT} more. Type to narrow the list.</div>`);
  $('#catalogList').innerHTML = rows.join('') || '<div class="list-empty">No model matches</div>';
}

function saveAdded(list) {
  app.prefs.added = list;
  setAddedModels(list);
  app.persistPrefs();
}

export function initCatalogWindow(hooks) {
  app = hooks;
  $('#catalogInput').addEventListener('input', renderCatalog);
  $('#catalogClose').addEventListener('click', app.closeOverlays);
  $('#catalogList').addEventListener('click', (event) => {
    const drop = event.target.closest('[data-drop]');
    if (drop) {
      saveAdded(app.prefs.added.filter((m) => m.id !== drop.dataset.drop));
      app.modelsChanged();
      return renderCatalog();
    }
    const pick = event.target.closest('[data-pick]');
    if (!pick) return;
    const model = catalog.find((m) => m.id === pick.dataset.pick);
    if (!app.prefs.added.some((m) => m.id === model.id)) saveAdded([...app.prefs.added, { id: model.id, heavy: model.heavy, images: model.images }]);
    app.setModel(`puter|${model.id}`, catalogSlot);
    app.closeOverlays();
    $('#input').focus();
  });
}
