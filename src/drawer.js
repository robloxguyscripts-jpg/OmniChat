// The Customize panel: accent, background, sizes, motion and temperature.
import { $ } from './dom.js';
import { ACCENTS, BACKGROUNDS, HEX, accentColour, applyAppearance, slidePill } from './appearance.js';

let app; // { prefs, persistPrefs }

const RANGES = { fontSize: ['#fontOut', (v) => `${v}px`], speed: ['#speedOut', (v) => `${v}x`], temperature: ['#tempOut', (v) => v.toFixed(1)] };

function renderDrawer() {
  $('#swatches').innerHTML = Object.entries(ACCENTS).map(([key, [name, hex]]) =>
    `<button type="button" data-accent="${key}" title="${name}" aria-label="${name}" class="${app.prefs.accent === key ? 'active' : ''}" style="--c:${hex}"><i class="ph-bold ph-check"></i></button>`).join('');
  $('#backgrounds').innerHTML = Object.entries(BACKGROUNDS).map(([key, [name, , , raised]]) =>
    `<button type="button" data-background="${key}" title="${name}" aria-label="${name}" class="${(app.prefs.background || 'midnight') === key ? 'active' : ''}" style="--c:${raised}"><i class="ph-bold ph-check"></i></button>`).join('');
  $('#accentPick').value = accentColour(app.prefs.accent).toLowerCase();
  if (document.activeElement !== $('#accentHex')) $('#accentHex').value = accentColour(app.prefs.accent);
  for (const [name, [output, format]] of Object.entries(RANGES)) {
    $(`#${name}`).value = app.prefs[name];
    $(output).textContent = format(app.prefs[name]);
  }
  $('#temperature').disabled = !app.prefs.useTemperature;
  $('#useTemperature').checked = app.prefs.useTemperature;
  $('#reduceMotion').checked = app.prefs.reduceMotion;
}

function updateAppearance(name, value) {
  app.prefs[name] = value;
  app.persistPrefs();
  applyAppearance(app.prefs);
  renderDrawer();
  requestAnimationFrame(() => slidePill($('#personas')));
}

export function setDrawer(open) {
  if (open) renderDrawer();
  $('#drawer').classList.toggle('open', open);
  $('#drawer').inert = !open;
}

export function initDrawer(hooks) {
  app = hooks;
  $('#drawer').inert = true;
  $('#drawerClose').addEventListener('click', () => setDrawer(false));
  $('#swatches').addEventListener('click', (event) => {
    const swatch = event.target.closest('[data-accent]');
    if (swatch) updateAppearance('accent', swatch.dataset.accent);
  });
  $('#backgrounds').addEventListener('click', (event) => {
    const swatch = event.target.closest('[data-background]');
    if (swatch) updateAppearance('background', swatch.dataset.background);
  });
  $('#accentPick').addEventListener('input', (event) => updateAppearance('accent', event.target.value.toUpperCase()));
  // A code takes effect once it is complete; the "#" may be left off.
  $('#accentHex').addEventListener('input', (event) => {
    const hex = `#${event.target.value.trim().replace(/^#/, '')}`;
    if (HEX.test(hex)) updateAppearance('accent', hex.toUpperCase());
  });
  for (const name of Object.keys(RANGES)) {
    $(`#${name}`).addEventListener('input', (event) => updateAppearance(name, Number(event.target.value)));
  }
  for (const name of ['reduceMotion', 'useTemperature']) {
    $(`#${name}`).addEventListener('change', (event) => updateAppearance(name, event.target.checked));
  }
}
