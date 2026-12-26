// The API key window: a tab for each provider, and what follows from saving.
import { $, escapeHtml, toast } from './dom.js';
import { DEFAULT_SETTINGS, saveSettings } from './store.js';
import { describeError, forgetLimits, keyFor, KEY_PROVIDERS, listModels, listProviderModels, loadOllama } from './providers.js';
import { selectSegment } from './appearance.js';

let app; // { prefs, settings, useSettings, setModel, modelsChanged, closeOverlays }

function showKeyTab(tab) {
  selectSegment($('#keyTabs'), $(`#keyTabs [data-tab="${tab}"]`));
  document.querySelectorAll('#settingsForm fieldset').forEach((el) => { el.hidden = el.dataset.tab !== tab; });
}

const chosenModels = (form, provider) => form.elements[`${provider}Models`].value.split(',').map((name) => name.trim()).filter(Boolean);

function renderChips(box, models) {
  const chosen = new Set(chosenModels($('#settingsForm'), box.dataset.chips));
  box.innerHTML = models.map((id) => `<button type="button" class="${chosen.has(id) ? 'active' : ''}" aria-pressed="${chosen.has(id)}" data-chip="${escapeHtml(id)}"><i class="${chosen.has(id) ? 'ph-fill ph-check-circle' : 'ph ph-circle'}"></i>${escapeHtml(id)}</button>`).join('');
  box.hidden = !models.length;
}

async function checkKey(row) {
  const { provider } = row.dataset;
  const form = $('#settingsForm');
  const status = row.querySelector('span');
  const box = $(`[data-chips="${provider}"]`);
  const button = row.querySelector('button');
  const values = {};
  for (const name of Object.keys(DEFAULT_SETTINGS)) values[name] = form.elements[name].value.trim();
  if (provider === 'ollama') {
    status.textContent = 'Looking…';
    const { running, models } = await loadOllama(values.ollamaUrl);
    status.textContent = !running ? 'Ollama is not answering there. Is it running?'
      : models.length ? `Found ${models.join(', ')}. Pick one in the model menu.` : 'Ollama is running but has no models yet.';
    return app.modelsChanged();
  }
  if (!values[keyFor(provider)]) {
    status.textContent = provider === 'custom' ? 'Enter the base URL first.' : 'Enter a key first.';
    return;
  }
  button.disabled = true;
  status.textContent = 'Checking…';
  try {
    const models = await listProviderModels(provider, values);
    status.textContent = `Connected. Click to pick from ${models.length} models.`;
    const chosen = new Set(chosenModels(form, provider));
    box.models = [...models.filter((id) => chosen.has(id)), ...models.filter((id) => !chosen.has(id))];
    renderChips(box, box.models);
  } catch (error) {
    status.textContent = describeError(error);
    box.hidden = true;
  } finally {
    button.disabled = false;
  }
}

function toggleChip(chip) {
  const box = chip.closest('[data-chips]');
  const form = $('#settingsForm');
  const names = new Set(chosenModels(form, box.dataset.chips));
  if (!names.delete(chip.dataset.chip)) names.add(chip.dataset.chip);
  form.elements[`${box.dataset.chips}Models`].value = [...names].join(', ');
  const scroll = box.scrollTop;
  renderChips(box, box.models);
  box.scrollTop = scroll;
}

export function openSettings() {
  app.closeOverlays();
  const form = $('#settingsForm');
  for (const [name, value] of Object.entries(app.settings())) {
    if (form.elements[name]) form.elements[name].value = value;
  }
  document.querySelectorAll('[data-chips]').forEach((box) => { box.hidden = true; });
  document.querySelectorAll('.key-check span').forEach((el) => { el.textContent = ''; });
  $('#signOutBtn').hidden = !window.puter?.auth?.isSignedIn?.();
  $('#settingsOverlay').classList.add('open');
  showKeyTab('gemini');
  form.elements.geminiKey.focus();
}

function submit(event) {
  event.preventDefault();
  const form = $('#settingsForm');
  const next = {};
  for (const name of Object.keys(DEFAULT_SETTINGS)) next[name] = form.elements[name].value.trim();
  if (next.customBase && !/^https?:\/\//i.test(next.customBase)) {
    return toast('The base URL must start with http:// or https://');
  }
  if (next.customBase && !next.customModels) return toast('Add at least one model ID for the custom endpoint.');
  const old = app.settings();
  const added = KEY_PROVIDERS.find((p) => next[keyFor(p)] && next[keyFor(p)] !== old[keyFor(p)]);
  const before = new Set(listModels(old).map((m) => m.id));
  const saved = saveSettings(next);
  const { settings } = saved;
  app.useSettings(settings);
  forgetLimits();
  if (saved.failed === 'space') return toast('Settings could not be saved: local storage is full.');
  if (saved.failed === 'keys') return toast('The key could not be stored safely, so it was not saved. Try again after restarting OmniChat.');
  app.closeOverlays();
  const models = listModels(settings);
  const listed = (id) => models.some((m) => m.id === id);
  // A selected key model that was renamed or removed moves to another of the
  // same provider, instead of dropping back to a Puter one.
  const sibling = (id) => models.find((m) => m.badge === 'BYOK' && m.provider === String(id).split('|')[0]);
  const fresh = models.find((m) => m.badge === 'BYOK' && !before.has(m.id));
  const keyed = added && !String(app.prefs.model).startsWith(`${added}|`) && models.find((m) => m.provider === added);
  const chosen = fresh || keyed || (!listed(app.prefs.model) && sibling(app.prefs.model));
  if (!listed(app.prefs.modelB) && sibling(app.prefs.modelB)) app.setModel(sibling(app.prefs.modelB).id, 'B');
  if (chosen) app.setModel(chosen.id);
  else app.modelsChanged();
  toast(chosen ? `Saved. Now using ${chosen.model}` : 'Settings saved');
}

export function initKeySettings(hooks) {
  app = hooks;
  $('#settingsForm').addEventListener('submit', submit);
  // A saved key shows as dots; typing replaces it rather than adding to it.
  $('#settingsForm').addEventListener('focusin', (event) => { if (/Key$/.test(event.target.name)) event.target.select(); });
  $('#settingsForm').addEventListener('click', (event) => {
    const chip = event.target.closest('[data-chip]');
    if (chip) toggleChip(chip);
    const check = event.target.closest('.key-check button');
    if (check) checkKey(check.parentElement);
  });
  $('#settingsClose').addEventListener('click', app.closeOverlays);
  $('#settingsCancel').addEventListener('click', app.closeOverlays);
  $('#signOutBtn').addEventListener('click', () => {
    window.puter.auth.signOut();
    $('#signOutBtn').hidden = true;
    toast('Signed out of Puter');
  });
  $('#keyTabs').addEventListener('click', (event) => {
    const tab = event.target.closest('[data-tab]');
    if (tab) showKeyTab(tab.dataset.tab);
  });
}
