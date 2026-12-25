'use strict';

// The list of models on ollama.com. It has no listing API, so its library page
// is read. The app's page cannot fetch another site, so this runs in main.
const URL = 'https://ollama.com/library';

const decode = (text) => text.replace(/&#39;/g, "'").replace(/&#34;|&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

// Sizes are written in lower case (8b, 135m); download counts are not (32.2M).
const SIZE = /^(\d+x)?e?\d+(\.\d+)?[bm]$/;

function parseLibrary(html) {
  return html.split(/<li\b/).map((item) => {
    const name = /href="\/library\/([\w.-]+)"/.exec(item)?.[1];
    if (!name) return null;
    const labels = [...item.matchAll(/<span\s[^>]*>\s*([\w.-]+)\s*<\/span>/g)].map((m) => m[1]);
    return {
      name,
      about: decode(/<p class="max-w-lg[^"]*">([\s\S]*?)<\/p>/.exec(item)?.[1] || '').slice(0, 200),
      sizes: [...new Set(labels.filter((label) => SIZE.test(label)))],
      can: ['tools', 'vision', 'thinking', 'embedding', 'cloud'].filter((label) => labels.includes(label))
    };
  }).filter(Boolean);
}

let cached = null;
async function library(fetcher) {
  if (cached) return cached;
  const response = await fetcher(URL, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`ollama.com answered HTTP ${response.status}`);
  const models = parseLibrary(await response.text());
  if (!models.length) throw new Error('The list on ollama.com could not be read.');
  cached = models;
  return models;
}

module.exports = { library, parseLibrary };
