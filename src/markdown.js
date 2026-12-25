import { canvasKind } from './canvas.js';

const { marked, DOMPurify, hljs } = window;

export const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (ch) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
));

export const copyButton = (label = 'Copy') => `
  <button class="act copy-btn" type="button" data-action="copy" title="Copy">
    <span class="morph"><i class="ph ph-copy"></i><svg viewBox="0 0 16 16"><path d="M3 8.5l3.2 3.2L13 4.8"/></svg></span>
    <span class="copy-label">${label}</span>
  </button>`;

// Only clear signs of a program count, so ordinary text stays text.
function guess(code) {
  if (/^\s*#include\s*<(iostream|vector|string)>|\bstd::/m.test(code)) return 'cpp';
  if (/^\s*#include\s*<\w+\.h>/m.test(code)) return 'c';
  if (/^\s*(public\s+)?class\s+\w+[^\n]*\{/m.test(code)) return 'java';
  if (/^\s*(def \w+\(|from \w+ import |import (os|sys|math|random|time|turtle|tkinter|datetime)\b|print\(|for \w+ in [^\n]*:\s*$)/m.test(code)) return 'python';
  return '';
}

marked.use({
  gfm: true,
  breaks: true,
  renderer: {

    // Raw HTML in a reply is shown as text so it cannot restyle or script the app.
    html({ text }) {
      return escapeHtml(text);
    },
    code({ text, lang }) {
      // Small models often leave the language off, which would leave no Run button.
      const language = (lang || '').trim().split(/\s+/)[0].toLowerCase().replace(/^python3$/, 'python') || guess(text);
      const known = language && hljs.getLanguage(language);
      const body = known ? hljs.highlight(text, { language, ignoreIllegals: true }).value : escapeHtml(text);
      const previewable = language === 'html' || language === 'svg' || /^\s*(<!doctype html|<html)/i.test(text);
      const preview = previewable
        ? '<button class="act preview-btn" type="button" data-action="preview"><i class="ph ph-play"></i><span>Preview</span></button>'
        : '';
      const canvas = canvasKind(language) || previewable
        ? '<button class="act" type="button" data-action="canvas"><i class="ph ph-frame-corners"></i><span>Open in Canvas</span></button>'
        : '';
      const runnable = canvasKind(language) === 'run'
        ? '<button class="act" type="button" data-action="run"><i class="ph ph-play"></i><span>Run</span></button>'
        : '';
      return `<div class="code-block" data-lang="${escapeHtml(language || (previewable ? 'html' : ''))}">
        <div class="code-head">
          <span class="lang">${escapeHtml(language || 'text')}</span>
          <span class="spacer"></span>${canvas}${runnable}${preview}${copyButton()}
        </div>
        <pre><code class="hljs">${body}</code></pre>
      </div>`;
    }
  }
});

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});

export function renderMarkdown(source) {
  return DOMPurify.sanitize(marked.parse(source), {
    ADD_ATTR: ['target'],
    FORBID_TAGS: ['style', 'form']
  });
}
