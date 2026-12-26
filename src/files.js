// Attachment rules: which models read images, and how text files join the prompt.
export const TEXT_EXTENSIONS = ['txt', 'md', 'py', 'js', 'html', 'css', 'json', 'csv'];
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
export const MAX_TEXT_CHARS = 200000;

// Name-based: providers do not report this consistently, so unknown models get no images.
const VISION = /claude|gemini|gemma-?[34]|gpt-(4o|4\.1|4-turbo|[5-9](?!\d))|o[34](-|$)|vision|-vl\b|llava|pixtral|llama-?4|openrouter\/auto/i;
export const supportsImages = (model) => !/gpt-oss/i.test(model) && VISION.test(model);

// What Puter's list says about a model wins over its name.
export const canSee = (entry) => entry.images ?? supportsImages(entry.model);

// Files with code in them, and those the app itself can show or run. The first
// is the same list as in agent.js, which a test compares.
export const CODE_FILE = /\.(py|jsx?|tsx?|html?|css|svg|md|c|cpp|cc|h|hpp|java|cs|go|rs|rb|php|swift|kt|sh|ps1|sql|json|ya?ml|toml|xml|vue|svelte|lua|r|dart)$/i;
export const RUNNABLE_FILE = /\.(py|c|cc|cpp|java|html?|svg)$/i;

// What the Canvas does with a language: run it, or how it previews it.
const CANVAS_KINDS = { python: 'run', py: 'run', c: 'run', cpp: 'run', 'c++': 'run', java: 'run', html: 'html', svg: 'html', css: 'css', javascript: 'js', js: 'js', markdown: 'md', md: 'md' };
export const canvasKind = (language) => CANVAS_KINDS[language] || null;

export const extensionOf = (name) => name.slice(name.lastIndexOf('.') + 1).toLowerCase();

export function withFiles(content, files) {
  if (!files?.length) return content;
  const blocks = files.map(({ name, text }) => {
    const longest = Math.max(2, ...(text.match(/`+/g) || []).map((run) => run.length));
    const fence = '`'.repeat(longest + 1);
    return `File: ${name}\n${fence}${extensionOf(name)}\n${text}\n${fence}`;
  });
  return [content, ...blocks].filter(Boolean).join('\n\n');
}
