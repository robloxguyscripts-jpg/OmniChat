'use strict';

// The approval window. Everything shown is set as text, never as markup.
const $ = (id) => document.getElementById(id);

// Added after the page is up, so a slow connection never holds the window back.
for (const href of [
  'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap',
  'https://unpkg.com/@phosphor-icons/web@2.1.2/src/regular/style.css',
  'https://unpkg.com/@phosphor-icons/web@2.1.2/src/fill/style.css'
]) {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  document.head.appendChild(link);
}

const ICONS = { low: 'ph-shield-check', medium: 'ph-warning', high: 'ph-warning-octagon', critical: 'ph-skull' };

const KINDS = [
  [/^Run a command/, 'ph-terminal-window'], [/^Run this/, 'ph-play'], [/^(Create|Change) a file/, 'ph-pencil-simple'], [/^Read a file/, 'ph-file-text'],
  [/^Look /, 'ph-folder-open'], [/^Open /, 'ph-arrow-square-out'], [/^(Use |Start these)/, 'ph-plugs-connected']
];

window.approval.details().then(({ title, text, before, after, risk, theme }) => {
  const root = document.documentElement;
  if (theme) {
    root.style.setProperty('--accent', theme.accent);
    root.style.setProperty('--accent-rgb', theme.rgb);
    root.style.setProperty('--t', theme.t);
    root.classList.toggle('reduce-motion', theme.still);
  }
  $('icon').className = `ph-fill ${KINDS.find(([pattern]) => pattern.test(title))?.[1] || 'ph-shield-check'}`;
  for (const file of risk?.files || []) {
    const row = document.createElement('li');
    row.appendChild(document.createElement('i')).className = `ph ${file.folder ? 'ph-folder' : file.missing ? 'ph-question' : 'ph-file'}`;
    row.appendChild(document.createElement('span')).textContent = file.path;
    row.appendChild(document.createElement('small')).textContent = file.note;
    $('files').appendChild(row);
    $('files').hidden = false;
  }
  if (risk) {
    const badge = $('risk');
    badge.classList.add(risk.level);
    badge.querySelector('i').className = `ph-fill ${ICONS[risk.level]}`;
    badge.querySelector('b').textContent = `${risk.level[0].toUpperCase()}${risk.level.slice(1)} risk`;
    badge.querySelector('span').textContent = risk.reason;
    badge.hidden = false;
  }
  $('title').textContent = title;
  $('text').textContent = text;
  if (typeof after !== 'string') return;
  // Unchanged lines at both ends are left as context; the middle is the change.
  const old = before === null ? [] : before.split('\n');
  const next = after.split('\n');
  let start = 0;
  while (start < old.length && start < next.length && old[start] === next[start]) start += 1;
  let end = 0;
  while (end < old.length - start && end < next.length - start && old[old.length - 1 - end] === next[next.length - 1 - end]) end += 1;
  const rows = [
    ...next.slice(Math.max(0, start - 3), start).map((line) => ['', `  ${line}`]),
    ...old.slice(start, old.length - end).map((line) => ['gone', `- ${line}`]),
    ...next.slice(start, next.length - end).map((line) => ['added', `+ ${line}`]),
    ...next.slice(next.length - end, next.length - end + 3).map((line) => ['', `  ${line}`])
  ];
  for (const [kind, line] of rows) {
    const row = document.createElement('div');
    row.className = kind;
    row.textContent = line;
    $('diff').appendChild(row);
  }
  $('diff').hidden = false;
});

$('allow').addEventListener('click', () => window.approval.answer(true));
$('deny').addEventListener('click', () => window.approval.answer(false));
$('close').addEventListener('click', () => window.approval.answer(false));
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') window.approval.answer(false); });
