// Split-screen Live Canvas: sandboxed preview plus a live code editor.
import { renderMarkdown } from './markdown.js';
import { selectSegment, slidePill } from './appearance.js';

const $ = (selector) => document.querySelector(selector);
const KINDS = { html: 'html', svg: 'html', css: 'css', javascript: 'js', js: 'js', markdown: 'md', md: 'md' };

let kind = 'html';
let timer = 0;

export const canvasKind = (language) => KINDS[language] || null;

function toDocument(code) {
  if (kind === 'css') {
    return `<!doctype html><style>body{font-family:system-ui;padding:24px}</style><style>${code.replace(/<\/style/gi, '<\\/style')}</style>
      <h1>Heading</h1><p>A paragraph with a <a href="#">link</a>.</p><button class="btn button">Button</button>
      <div class="card box container"><h2>Card</h2><p>Card body</p></div><ul><li>One</li><li>Two</li></ul><input placeholder="Input">`;
  }
  if (kind === 'js') {
    return `<!doctype html><body style="font:13px Consolas,monospace;padding:16px"><pre id="console"></pre><script>
      const out = document.getElementById('console');
      const print = (...a) => out.append(a.map(v => typeof v === 'object' ? JSON.stringify(v) : String(v)).join(' ') + '\\n');
      console.log = console.info = console.warn = console.error = print;
      onerror = (m) => print('Error: ' + m);
      <\/script><script>${code.replace(/<\/script/gi, '<\\/script')}<\/script>`;
  }
  if (kind === 'md') {
    return `<!doctype html><meta charset="utf-8"><style>body{font:15px/1.65 system-ui;max-width:720px;margin:auto;padding:24px;color:#1b1f24}
      pre{background:#f3f4f6;padding:12px;border-radius:8px;overflow:auto}table{border-collapse:collapse}td,th{border:1px solid #ddd;padding:4px 10px}
      .code-head{display:none}</style>${renderMarkdown(code)}`;
  }
  return code;
}

function refresh() {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.title = 'Canvas preview';
  const html = toDocument($('#canvasCode').value);
  frame.addEventListener('load', () => frame.contentWindow.postMessage(html, '*'), { once: true });
  frame.src = '/preview.html';
  $('#canvasStage').replaceChildren(frame);
}

export const isCanvasOpen = () => $('#canvas').classList.contains('open');

export function setCanvasOpen(open) {
  $('#canvas').classList.toggle('open', open);
  $('#canvas').inert = !open;
  if (!open) return;
  if (!$('#canvasStage').firstChild) refresh();
  requestAnimationFrame(() => document.querySelectorAll('#canvas .segmented').forEach(slidePill));
}

function showPane(pane) {
  selectSegment($('#canvasTabs'), $(`#canvasTabs [data-pane="${pane}"]`));
  $('#canvas').dataset.pane = pane;
}

export function openCanvas(code, language) {
  kind = canvasKind(language) || 'html';
  $('#canvasLang').textContent = language || 'html';
  $('#canvasCode').value = code;
  showPane('preview');
  setCanvasOpen(true);
  refresh();
}

export function initCanvas(prefs, savePrefs, copyText) {
  const panel = $('#canvas');
  const setWidth = (width) => {
    prefs.canvasWidth = Math.round(Math.max(340, Math.min(width, window.innerWidth - 420)));
    document.documentElement.style.setProperty('--canvas-w', `${prefs.canvasWidth}px`);
  };
  setWidth(prefs.canvasWidth);
  panel.inert = true;

  const handle = $('#canvasResize');
  handle.addEventListener('pointerdown', (event) => {
    handle.setPointerCapture(event.pointerId);
    panel.classList.add('resizing');
  });
  handle.addEventListener('pointermove', (event) => {
    if (handle.hasPointerCapture(event.pointerId)) setWidth(window.innerWidth - event.clientX);
  });
  handle.addEventListener('lostpointercapture', () => {
    panel.classList.remove('resizing');
    savePrefs();
  });

  $('#canvasTabs').addEventListener('click', (event) => {
    const button = event.target.closest('[data-pane]');
    if (button) showPane(button.dataset.pane);
  });
  $('#viewportTabs').addEventListener('click', (event) => {
    const button = event.target.closest('[data-viewport]');
    if (!button) return;
    selectSegment($('#viewportTabs'), button);
    $('#canvasStage').classList.toggle('mobile', button.dataset.viewport === 'mobile');
    showPane('preview');
  });
  $('#canvasCode').addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(refresh, 350);
  });
  $('#canvasCode').addEventListener('keydown', (event) => {
    if (event.key === 'Tab' && !event.shiftKey) {
      event.preventDefault();
      document.execCommand('insertText', false, '  ');
    }
  });
  $('#canvasReload').addEventListener('click', refresh);
  $('#canvasCopy').addEventListener('click', (event) => copyText(event.currentTarget, $('#canvasCode').value));
  $('#canvasClose').addEventListener('click', () => setCanvasOpen(false));
}
