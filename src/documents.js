// Text out of PDF and Word files, and the text files of a picked folder.
import { MAX_TEXT_CHARS, TEXT_EXTENSIONS, extensionOf } from './files.js';

export const DOCUMENT_EXTENSIONS = ['pdf', 'docx'];
const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;

const loadScript = (src) => new Promise((resolve, reject) => {
  const script = document.createElement('script');
  script.src = src;
  script.onload = resolve;
  script.onerror = () => reject(new Error('reader did not load'));
  document.head.appendChild(script);
});

async function readPdf(data) {
  const pdfjs = await import('/vendor/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.mjs';
  const task = pdfjs.getDocument({ data: new Uint8Array(data), isEvalSupported: false });
  try {
    const doc = await task.promise;
    let text = '';
    for (let number = 1; number <= doc.numPages && text.length <= MAX_TEXT_CHARS; number += 1) {
      const { items } = await (await doc.getPage(number)).getTextContent();
      text += `${items.map((item) => `${item.str || ''}${item.hasEOL ? '\n' : ''}`).join('')}\n\n`;
    }
    return text;
  } finally {
    await task.destroy();
  }
}

async function readDocx(data) {
  if (!window.mammoth) await loadScript('/vendor/mammoth.js');
  return (await window.mammoth.extractRawText({ arrayBuffer: data })).value;
}

export async function readDocument(file) {
  if (file.size > MAX_DOCUMENT_BYTES) throw new Error('too large');
  const data = await file.arrayBuffer();
  const text = (await (extensionOf(file.name) === 'pdf' ? readPdf(data) : readDocx(data))).trim();
  if (!text) throw new Error('no text');
  if (text.length > MAX_TEXT_CHARS) throw new Error('too large');
  return text;
}

const FOLDER_EXTENSIONS = new Set([...TEXT_EXTENSIONS, 'ts', 'tsx', 'jsx', 'mjs', 'cjs', 'java', 'c', 'h', 'cpp', 'cs', 'go', 'rs', 'rb', 'php', 'sh', 'ps1', 'sql', 'yml', 'yaml', 'toml', 'ini', 'xml', 'vue', 'svelte']);
const SKIP_DIRS = /(^|\/)(node_modules|\.git|dist|build|out|target|vendor|\.venv|venv|__pycache__|\.next)\//i;
// Files that tend to hold passwords or keys are never read.
const SECRET = /(^|\/)(\.env[^/]*|\.npmrc|id_rsa[^/]*|[^/]*(secret|credential|password|apikey|api_key|token)[^/]*)$|\.(pem|key|pfx|p12)$/i;
const FOLDER_CHARS = 150000;

export async function readFolder(fileList) {
  const all = [...fileList];
  const wanted = all
    .filter((f) => {
      const path = f.webkitRelativePath || f.name;
      return !SKIP_DIRS.test(path) && !SECRET.test(path) && !/package-lock\.json$/i.test(path)
        && FOLDER_EXTENSIONS.has(extensionOf(f.name)) && f.size <= 100000;
    })
    // Shallow files first, so READMEs and entry points make the cut.
    .sort((a, b) => a.webkitRelativePath.split('/').length - b.webkitRelativePath.split('/').length || a.size - b.size);
  const files = [];
  let total = 0;
  for (const file of wanted) {
    if (files.length >= 200) break;
    const text = await file.text();
    if (text.includes('\u0000') || total + text.length > FOLDER_CHARS) continue;
    total += text.length;
    files.push({ name: file.webkitRelativePath.split('/').slice(1).join('/') || file.name, text });
  }
  return { name: all[0]?.webkitRelativePath.split('/')[0] || 'folder', files, skipped: all.length - files.length };
}
