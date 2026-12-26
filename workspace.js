'use strict';

// The workspace folder as the file panel sees it, and the editors that can open
// it. Nothing outside the folder can be read or written from here.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const SKIP = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv', 'dist', 'build', '.next']);
const MAX_FILES = 800;
const MAX_SIZE = 1e6;

function list(root) {
  const files = [];
  let more = false;
  const walk = (folder, prefix, depth) => {
    let entries = [];
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (files.length >= MAX_FILES) {
        more = true;
        return;
      }
      if (entry.isDirectory()) {
        if (depth < 8 && !SKIP.has(entry.name)) walk(path.join(folder, entry.name), `${prefix}${entry.name}/`, depth + 1);
      } else if (entry.isFile()) files.push(`${prefix}${entry.name}`);
    }
  };
  walk(root, '', 0);
  return { root, files, more };
}

// The full path of a file in the workspace, refusing anything that leads out of
// it, whether by "..", an absolute path or a link.
function inside(root, name) {
  // The native form, as the tools use, so a shortened Windows folder name
  // (RUNNER~1) does not make a file look outside.
  const base = fs.realpathSync.native(root);
  const full = path.resolve(base, String(name));
  let there = full;
  while (!fs.existsSync(there)) there = path.dirname(there);
  const within = (file) => file.startsWith(base.endsWith(path.sep) ? base : base + path.sep);
  if (!within(full) || (fs.realpathSync.native(there) !== base && !within(fs.realpathSync.native(there)))) throw new Error('That file is outside the workspace.');
  return full;
}

function read(root, name) {
  const full = inside(root, name);
  const stat = fs.statSync(full);
  if (stat.size > MAX_SIZE) throw new Error('The file is larger than 1 MB. Open it in your editor.');
  const data = fs.readFileSync(full);
  if (data.includes(0)) throw new Error('This is not a text file.');
  return { text: data.toString('utf8'), changed: stat.mtimeMs };
}

// "changed" is what read() gave, so work done since (by the AI, say) is not lost.
function write(root, name, text, changed, keep) {
  const full = inside(root, name);
  const now = fs.statSync(full, { throwIfNoEntry: false });
  if (now && now.mtimeMs !== changed) throw new Error('The file changed on disk. Close its tab and open it again.');
  // The text box turns Windows line endings into plain ones; they are put back.
  const windows = now && fs.readFileSync(full, 'utf8').includes('\r\n');
  if (keep && !keep(full) && now) throw new Error('No copy of the old file could be kept, so it was not saved. The disk may be full.');
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, windows ? String(text).replace(/\r?\n/g, '\r\n') : String(text));
  return { changed: fs.statSync(full).mtimeMs };
}

// name, Windows exe, macOS app, Linux command
const EDITORS = [
  ['VS Code', 'Microsoft VS Code/Code.exe', 'Visual Studio Code', 'code'],
  ['Cursor', 'cursor/Cursor.exe', 'Cursor', 'cursor'],
  ['Windsurf', 'Windsurf/Windsurf.exe', 'Windsurf', 'windsurf'],
  ['VSCodium', 'VSCodium/VSCodium.exe', 'VSCodium', 'codium'],
  ['Zed', 'Zed/Zed.exe', 'Zed', 'zed'],
  ['IntelliJ IDEA', '', 'IntelliJ IDEA', 'idea'],
  ['IntelliJ IDEA CE', '', 'IntelliJ IDEA CE', 'idea-community']
];

// JetBrains puts the version in the folder name, so the folders are looked through.
function jetbrains(env, exists, read) {
  const roots = [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs'), env.ProgramFiles && path.join(env.ProgramFiles, 'JetBrains')].filter(Boolean);
  const found = [];
  for (const root of roots) {
    let names = [];
    try {
      names = read(root);
    } catch { /* not there */ }
    for (const name of names.filter((n) => n.startsWith('IntelliJ IDEA')).sort().reverse()) {
      const exe = path.join(root, name, 'bin', 'idea64.exe');
      if (exists(exe)) found.push(exe);
    }
  }
  return found[0];
}

// The editors installed here. Programs are started directly, never through a
// shell, so no file name is read as a command.
function editors({ platform = process.platform, env = process.env, exists = fs.existsSync, read = fs.readdirSync } = {}) {
  return EDITORS.map(([name, exe, app, command]) => {
    if (platform === 'win32') {
      if (!exe) {
        // One entry covers both editions on Windows.
        const idea = name === 'IntelliJ IDEA' && jetbrains(env, exists, read);
        return idea && { name, command: idea, args: [] };
      }
      const roots = [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs'), env.ProgramFiles].filter(Boolean);
      const found = roots.map((root) => path.join(root, exe)).find(exists);
      return found && { name, command: found, args: [] };
    }
    if (platform === 'darwin') {
      const found = ['/Applications', path.posix.join(env.HOME || '', 'Applications')].some((root) => exists(path.posix.join(root, `${app}.app`)));
      return found && { name, command: '/usr/bin/open', args: ['-a', app] };
    }
    const found = String(env.PATH || '').split(':').filter(Boolean).map((root) => path.posix.join(root, command)).find(exists);
    return found && { name, command: found, args: [] };
  }).filter(Boolean);
}

// Opens the folder in an editor, and the files in it when any are given.
function open(root, name, files = []) {
  const editor = editors().find((e) => e.name === name);
  if (!editor) throw new Error('That editor was not found.');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE; // an editor built on Electron would not open a window
  const wanted = files.filter(Boolean).slice(0, 30).map((file) => inside(root, file));
  const child = spawn(editor.command, [...editor.args, root, ...wanted], { detached: true, stdio: 'ignore', env });
  child.on('error', () => {});
  child.unref();
}

module.exports = { list, inside, read, write, editors, open };
