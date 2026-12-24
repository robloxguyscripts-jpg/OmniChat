// Puter's full model list, searched from the "Add more models" picker.
const URL = 'https://api.puter.com/puterai/chat/models/details';
// Output price (US cents per million tokens) from which a model counts as heavy.
const HEAVY_CENTS = 800;
// Resold copies ("openrouter:…") list after the makers' own models.
const RESELLER = /^[a-z-]+:/;
let cache = null;

function toEntry(model) {
  const perMillion = (key) => (model.costs?.[key] || 0) * (1e6 / (model.costs?.tokens || 1e6));
  const output = perMillion(model.output_cost_key);
  return {
    id: model.id,
    name: model.name || model.id,
    source: model.provider || '',
    aliases: model.aliases || [],
    heavy: output >= HEAVY_CENTS,
    // US dollars per million tokens.
    rates: [perMillion(model.input_cost_key) / 100, output / 100],
    price: `$${(perMillion(model.input_cost_key) / 100).toFixed(2)} in / $${(output / 100).toFixed(2)} out per 1M`,
    images: model.modalities?.input ? model.modalities.input.includes('image') : undefined
  };
}

export async function loadCatalog() {
  if (cache) return cache;
  const response = await fetch(URL);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { models } = await response.json();
  const unique = new Map();
  for (const model of models) {
    if (model.modalities?.output && !model.modalities.output.includes('text')) continue;
    if (!unique.has(model.id)) unique.set(model.id, toEntry(model));
  }
  cache = [...unique.values()].sort((a, b) => RESELLER.test(a.id) - RESELLER.test(b.id) || a.name.localeCompare(b.name));
  return cache;
}
