// Split-screen Live Canvas: sandboxed preview plus a live code editor.
import { renderMarkdown } from './markdown.js';
import { selectSegment, slidePill } from './appearance.js';

const $ = (selector) => document.querySelector(selector);
const KINDS = { python: 'run', py: 'run', c: 'run', cpp: 'run', 'c++': 'run', java: 'run', html: 'html', svg: 'html', css: 'css', javascript: 'js', js: 'js', markdown: 'md', md: 'md' };

// Languages with nothing to preview: their code is shown as it is.
const PLAIN = /^(ts|tsx|jsx|cs|go|rs|rb|php|swift|kt|sh|ps1|sql|json|ya?ml|toml|vue|svelte|lua|r|dart|h|hpp)$/;
const ALSO = { htm: 'html', cc: 'run' };

let kind = 'html';
let asking = null; // the Apply or Decline question on show
let notify = () => {};
let mend = null; // sends a failed program back to the model

// Run opens a terminal window, as running a program normally does. The Canvas
// is where its raw output can be seen instead.
export async function runInWindow(code, lang) {
  const result = await window.omni?.code?.external(lang, code);
  if (result?.ok) return notify('Running in its own window.');
  // Not installed: the Canvas offers the download.
  if (result?.missing) return openCanvas(code, lang, true);
  // It did not compile: the Canvas shows why.
  if (result?.failed) {
    openCanvas(code, lang);
    show(result.output);
    return offerFix(result);
  }
  notify(result?.output || 'Running code needs the desktop app.');
}

function answerAsk(yes) {
  const answer = asking;
  const name = $('#canvasName').hidden ? '' : $('#canvasName').value.trim();
  closeAsk();
  answer?.(yes, name);
}

// Takes the question away without answering it.
export function closeAsk() {
  asking = null;
  $('#canvasAsk').hidden = true;
  $('#canvasName').hidden = true;
  $('#canvasRename').hidden = true;
  $('#canvasCode').readOnly = false;
}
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

/* Python, C, C++ and Java run on the computer, only when Run is pressed. */

let language = '';
let busy = false;
let job = 0; // moves on when the Canvas does, so late results are dropped
let getting = null; // the view whose download is running

// Leaving a program stops it and closes its Allow window.
function leave() {
  job += 1;
  if (busy) window.omni?.code?.stop();
  busy = false;
}

const button = (icon, label) => `<i class="ph ph-${icon}"></i> ${label}`;

function runView() {
  const view = document.createElement('div');
  view.className = 'run';
  view.innerHTML = `<div class="run-bar"><button class="btn primary" data-run>${button('play', 'Run')}</button>
    <button class="btn" data-get hidden></button><button class="btn" data-fix hidden>${button('wrench', 'Ask the AI to fix it')}</button><span class="run-note">Runs on this computer.</span></div>
    <pre class="run-out"></pre>
    <form class="run-input" hidden><i class="ph ph-caret-right"></i><input type="text" placeholder="Type input for the program, then press Enter" spellcheck="false" autocomplete="off">
    <button class="icon-btn" title="Send"><i class="ph ph-paper-plane-right"></i></button><button type="button" class="icon-btn" data-end title="End input"><i class="ph ph-sign-out"></i></button></form>`;
  view.querySelector('.run-input').addEventListener('submit', (event) => {
    event.preventDefault();
    const field = event.target.querySelector('input');
    if (!busy) return;
    window.omni.code.input(`${field.value}\n`);
    append(`${field.value}\n`); // a pipe does not echo what was typed
    field.value = '';
  });
  view.querySelector('[data-end]').addEventListener('click', () => window.omni.code.endInput());
  view.querySelector('[data-run]').addEventListener('click', () => (busy ? window.omni.code.stop() : runCode()));
  view.querySelector('[data-get]').addEventListener('click', download);
  view.querySelector('[data-fix]').addEventListener('click', () => mend?.({ ...failure, language, code: $('#canvasCode').value }));
  return view;
}

function setBusy(value, text) {
  busy = value;
  const run = $('#canvasStage [data-run]');
  if (run) run.innerHTML = value ? button('stop-circle', 'Stop') : button('play', 'Run');
  const input = $('#canvasStage .run-input');
  if (input) input.hidden = !value;
  if (text !== undefined) show(text);
}

let failure = null;
function offerFix(result) {
  failure = result && !result.ok && !result.missing && result.output ? result : null;
  const fix = $('#canvasStage [data-fix]');
  if (fix) fix.hidden = !failure || !mend;
}

let live = false; // output has started to arrive
function append(text) {
  const out = $('#canvasStage .run-out');
  if (!out || !busy) return;
  if (!live) out.textContent = '';
  live = true;
  out.textContent += text;
  out.scrollTop = out.scrollHeight;
}

const show = (text) => {
  const out = $('#canvasStage .run-out');
  if (out) out.textContent = text;
};

async function runCode() {
  if (busy) return;
  if (!window.omni?.code) return show('Running code needs the desktop app.');
  const view = $('#canvasStage .run');
  const mine = ++job;
  live = false;
  offerFix(null);
  setBusy(true, /^c/.test(language) ? 'Compiling and running. The first build can take a few minutes.' : 'Running...');
  const result = await window.omni.code.run(language, $('#canvasCode').value).catch((error) => ({ ok: false, output: error.message }));
  if (mine !== job) return;
  const get = view.querySelector('[data-get]');
  get.hidden = !result.missing;
  if (result.missing) get.innerHTML = button('download-simple', `Download ${result.label}`);
  setBusy(false, result.missing ? `${result.label} is not installed. The download is ${result.size}, is checked against its SHA-256 and is kept for next time.` : result.output);
  // A refusal or a Stop is not something to mend.
  if (!/^The user did not|^Stopped/i.test(result.output || '')) offerFix(result);
}

async function download() {
  const view = $('#canvasStage .run');
  const get = view.querySelector('[data-get]');
  getting = view;
  get.disabled = true;
  show('Downloading...');
  const result = await window.omni.code.download(language);
  get.disabled = false;
  // Never run whatever else was opened while it downloaded.
  if (getting === view) getting = null;
  if (view !== $('#canvasStage .run')) return;
  if (!result.ok) return show(result.output);
  get.hidden = true;
  runCode();
}

function refresh() {
  $('#canvas').classList.toggle('runs', kind === 'run');
  if (kind === 'run') {
    if (!$('#canvasStage .run')) $('#canvasStage').replaceChildren(runView());
    return;
  }
  if (kind === 'text') {
    $('#canvasStage').innerHTML = '<div class="run"><pre class="run-out">There is no preview for this language. Its code is under Code.</pre></div>';
    return;
  }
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
  if (!open) answerAsk(false);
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

export function openCanvas(code, lang, run = false, ask = null) {
  answerAsk(false); // an unanswered question about other code counts as no
  language = lang === 'cc' ? 'cpp' : lang;
  kind = canvasKind(lang) || ALSO[lang] || (PLAIN.test(lang) ? 'text' : 'html');
  leave();
  $('#canvasStage').replaceChildren();
  $('#canvasLang').textContent = lang || 'html';
  $('#canvasCode').value = code;
  showPane(kind === 'text' ? 'code' : 'preview');
  setCanvasOpen(true);
  refresh();
  if (ask) {
    asking = ask.answer;
    $('#canvasAskText').textContent = ask.label;
    // A file the app names can be renamed before it is saved.
    $('#canvasRename').hidden = !ask.name;
    $('#canvasName').value = ask.name || '';
    $('#canvasAsk').hidden = false;
    // What Apply writes is what was proposed, so it cannot be edited meanwhile.
    $('#canvasCode').readOnly = true;
  }
  if (run && kind === 'run') runCode();
}

export function initCanvas(prefs, savePrefs, copyText, toast, fix) {
  notify = toast;
  mend = fix;
  $('#canvasRename').addEventListener('click', () => {
    const field = $('#canvasName');
    $('#canvasRename').hidden = true;
    $('#canvasAskText').textContent = 'Save as';
    field.hidden = false;
    field.focus();
    field.setSelectionRange(0, field.value.lastIndexOf('.') > 0 ? field.value.lastIndexOf('.') : field.value.length);
  });
  $('#canvasName').addEventListener('keydown', (event) => { if (event.key === 'Enter') answerAsk(true); });
  const panel = $('#canvas');
  const setWidth = (width) => {
    prefs.canvasWidth = Math.round(Math.max(340, width));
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
    if (handle.hasPointerCapture(event.pointerId)) setWidth(Math.min(window.innerWidth - event.clientX, window.innerWidth - 80));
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
  $('#canvasReload').addEventListener('click', () => (kind === 'run' ? runCode() : refresh()));
  window.omni?.code?.onProgress((text) => { if (getting && getting === $('#canvasStage .run')) show(`Downloading... ${text}`); });
  window.omni?.code?.onOutput(append);
  $('#canvasCopy').addEventListener('click', (event) => copyText(event.currentTarget, $('#canvasCode').value));
  $('#canvasClose').addEventListener('click', () => setCanvasOpen(false));
  $('#canvasApply').addEventListener('click', () => answerAsk(true));
  $('#canvasDecline').addEventListener('click', () => answerAsk(false));
}
