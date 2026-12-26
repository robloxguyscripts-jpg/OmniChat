'use strict';

// Tools the model may use: web, files, commands, and MCP servers the user adds.
// Permissions are decided here in the main process, never by the page.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const jsonFile = require('./json-file');
const { isPrivate } = require('./webguard');

const MODES = ['off', 'read', 'review', 'auto', 'full'];
const DEFAULT_MODE = 'review';
const LIMIT = 8000;
// Long text is given in parts, so nothing past the first part is out of reach.
function part(text, offset) {
  const from = Math.min(Math.max(0, Math.floor(Number(offset) || 0)), text.length);
  const to = Math.min(text.length, from + LIMIT - 200);
  if (from === 0 && to === text.length) return text;
  const more = to < text.length ? ` Call again with "offset": ${to} for the rest.` : ' This is the end.';
  return `${text.slice(from, to)}\n[characters ${from} to ${to} of ${text.length}.${more}]`;
}
// Long output keeps its start and its end: results and errors are at the end.
const HEAD = 2600;
const clip = (text) => (text.length <= LIMIT ? text
  : `${text.slice(0, HEAD)}\n[... ${text.length - LIMIT} characters in the middle left out. To see them, save the output to a file and read it with "offset" ...]\n${text.slice(-(LIMIT - HEAD))}`);

// Formatting or wiping a whole drive is refused in every mode. Deleting files is
// allowed wherever changes are, and the approval window marks it as high risk.
const WIPES = /(^|[\s;&|({"'\\/])(mkfs(\.\w+)?|fdisk|diskpart|wipefs|format-volume|clear-disk|initialize-disk)(\.exe)?($|[\s;&|)}"'])|(^|[;&|]\s*)format(\.com)?\s+[a-z]:|\bdd\b[^;&|]*\bof=(\/dev\/|\\\\)/i;
const wipesDrive = (command) => WIPES.test(command);

// A rough guide to what a command can do, shown with the request. It reads the
// text only, so anything it does not recognise counts as medium.
const RISKS = [
  ['high', 'Deletes files or data', /(^|[\s;&|({`'"\\/])(rm|rmdir|rd|del|erase|ri|unlink|shred|truncate)(\.exe)?($|[\s;&|)}'"])|\b(remove-item\w*|clear-content|clear-recyclebin|drop\s+(table|database)|delete|remove|destroy|wipe)\b|-delete\b|rmtree|rmSync|fs\.rm\b|os\.remove/i],
  ['high', 'Runs code that is hidden or downloaded', /\s-e(nc|ncodedcommand)?\s+[A-Za-z0-9+/=]{16,}|\binvoke-expression\b|\biex\b|frombase64string|\|\s*(ba|z)?sh\b/i],
  ['high', 'Changes the system or ends programs', /\b(sudo|runas|shutdown|reboot|stop-computer|restart-computer|reg(\.exe)?\s+(add|delete)|set-executionpolicy|taskkill|stop-process|kill|pkill|chown)\b/i],
  ['high', 'Throws away work in git', /\bgit\s+(clean|reset\s+--hard|checkout\s+--|push\b.*(--force|\s-f\b))/i],
  ['medium', 'Installs or downloads something', /\b(install|curl|wget|invoke-webrequest|iwr|invoke-restmethod|irm|git\s+(clone|pull|push))\b/i],
  ['medium', 'Changes files', />|\b(mv|move|move-item|cp|copy|copy-item|set-content|add-content|out-file|new-item|mkdir|chmod|git\s+(commit|merge|rebase))\b/i]
];
// Finds what a delete command points at, only by reading folder listings and
// sizes. Anything it cannot follow is reported as unknown, never guessed.
const DELETERS = /^(rm|rmdir|rd|del|erase|ri|remove-item|unlink|shred)(\.exe)?$/i;
const REBUILDABLE = /(^|[\\/])(node_modules|dist|build|out|coverage|\.cache|cache|tmp|temp|__pycache__)([\\/]|$)|\.(log|tmp|pyc|bak)$/i;

function deleteTargets(command) {
  const targets = [];
  let moved = false;
  for (const segment of command.split(/&&|\|\||[;|\n&]/)) {
    const words = [...segment.trim().matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
    if (!words.length) continue;
    if (/^(cd|chdir|pushd|set-location|sl)$/i.test(words[0])) moved = true;
    if (!DELETERS.test(words[0])) continue;
    if (moved) return null;
    const names = words.slice(1).filter((w) => !/^-|^\/[a-z](:\w*)?$/i.test(w)).flatMap((w) => w.split(',')).filter(Boolean);
    if (!names.length || names.some((n) => /[$`()%{}<>]/.test(n))) return null;
    targets.push(...names);
  }
  return targets.length ? targets : null;
}

// Counts files without following links; large trees stop at the cap.
function measure(target, tally) {
  if (tally.files >= 2000) return;
  const stat = fs.lstatSync(target);
  if (!stat.isDirectory()) {
    tally.files += 1;
    tally.bytes += stat.size;
    return;
  }
  for (const name of fs.readdirSync(target)) {
    if (name === '.git') tally.git = true;
    try { measure(path.join(target, name), tally); } catch { /* unreadable */ }
  }
}

const size = (bytes) => (bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(1)} MB`);

function expand(name, workspace) {
  const full = path.resolve(workspace, name.replace(/^~(?=$|[\\/])/, os.homedir()));
  const last = path.basename(full);
  if (!/[*?]/.test(last)) return /[*?]/.test(full) ? null : [full];
  const folder = path.dirname(full);
  if (/[*?]/.test(folder)) return null;
  const pattern = new RegExp(`^${last.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
  try {
    return fs.readdirSync(folder).filter((n) => pattern.test(n)).map((n) => path.join(folder, n));
  } catch {
    return [];
  }
}

function deleteRisk(command, workspace) {
  const unknown = { level: 'high', reason: 'Deletes, and which files cannot be worked out. Read the command.', files: [] };
  const names = deleteTargets(command);
  if (!names) return unknown;
  const inside = (full) => {
    const from = path.relative(workspace, full);
    return from !== '' && from !== '..' && !from.startsWith(`..${path.sep}`) && !path.isAbsolute(from);
  };
  const files = [];
  let total = 0;
  let important = 0;
  let danger = '';
  for (const name of names) {
    const found = expand(name, workspace);
    if (!found) return unknown;
    if (!found.length) files.push({ path: name, note: 'matches nothing', missing: true });
    for (const full of found) {
      const tally = { files: 0, bytes: 0, git: path.basename(full) === '.git' };
      let folder = false;
      try {
        folder = fs.lstatSync(full).isDirectory();
        measure(full, tally);
      } catch {
        files.push({ path: full, note: 'does not exist', missing: true });
        continue;
      }
      const shown = inside(full) ? path.relative(workspace, full) : full;
      const count = folder ? `${tally.files >= 2000 ? '2000+' : tally.files} file${tally.files === 1 ? '' : 's'}, ` : '';
      files.push({ path: shown, note: `${count}${size(tally.bytes)}`, folder });
      total += tally.files;
      if (!REBUILDABLE.test(inside(full) ? shown : full)) important += tally.files || 1;
      if (path.resolve(full) === path.resolve(workspace)) danger ||= 'the whole workspace';
      else if (path.dirname(full) === full || path.resolve(full) === os.homedir()) danger ||= 'a drive or your home folder';
      else if (!inside(full)) danger ||= 'files outside the workspace';
      if (tally.git) danger ||= 'git history';
    }
  }
  if (files.length > 40) files.splice(40, files.length, { path: `and ${files.length - 40} more`, note: '' });
  const counted = `${total >= 2000 ? '2000+' : total} file${total === 1 ? '' : 's'}`;
  if (danger) return { level: 'critical', reason: `Deletes ${danger} (${counted})`, files };
  if (important > 100) return { level: 'critical', reason: `Deletes ${counted}`, files };
  if (important) return { level: 'high', reason: `Deletes ${counted}`, files };
  return { level: 'medium', reason: total ? `Deletes ${counted} that can usually be rebuilt` : 'Nothing there to delete', files };
}

// Undo: what a change is about to touch is copied first. Nothing is ever thrown
// away by an undo either: what it replaces is set aside next to the copy.
const UNDO_LIMIT = { files: 2000, bytes: 100e6, kept: 50 };
const exists = (file) => !!fs.lstatSync(file, { throwIfNoEntry: false });

function canCopy(paths) {
  const tally = { files: 0, bytes: 0 };
  try {
    for (const file of paths.filter(exists)) measure(file, tally);
  } catch {
    return false;
  }
  return tally.files < UNDO_LIMIT.files && tally.bytes <= UNDO_LIMIT.bytes;
}

const copy = (from, to) => fs.cpSync(from, to, { recursive: true, force: true, verbatimSymlinks: true });

function snapshot(root, paths) {
  if (!paths.length || !canCopy(paths)) return null;
  try {
    const all = path.join(root, 'undo');
    const id = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const folder = path.join(all, id);
    fs.mkdirSync(folder, { recursive: true });
    const entries = paths.map((file, i) => {
      if (!exists(file)) return { path: file, copy: null };
      copy(file, path.join(folder, String(i)));
      return { path: file, copy: String(i) };
    });
    fs.writeFileSync(path.join(folder, 'undo.json'), JSON.stringify(entries));
    // Only the app's own old copies are cleared out.
    for (const old of fs.readdirSync(all).sort().slice(0, -UNDO_LIMIT.kept)) fs.rmSync(path.join(all, old), { recursive: true, force: true });
    return id;
  } catch (error) {
    console.warn('No undo for this change', error.message);
    return null;
  }
}

function restore(root, id) {
  if (!/^\d+-[0-9a-f]{8}$/.test(id)) throw new Error('There is nothing to undo.');
  const folder = path.join(root, 'undo', id);
  const list = path.join(folder, 'undo.json');
  if (!exists(list)) throw new Error('This was already undone, or its copy is too old.');
  const entries = JSON.parse(fs.readFileSync(list, 'utf8'));
  entries.forEach((entry, i) => {
    const now = exists(entry.path);
    if (now) copy(entry.path, path.join(folder, `replaced-${i}`));
    if (entry.copy !== null) {
      fs.mkdirSync(path.dirname(entry.path), { recursive: true });
      copy(path.join(folder, entry.copy), entry.path);
    } else if (now) {
      fs.rmSync(entry.path, { force: true }); // a file the change made; its copy is kept
    }
  });
  fs.renameSync(list, path.join(folder, 'done.json'));
  return entries.map((entry) => entry.path);
}

// The files a delete command is about to remove, when that can be worked out.
function doomed(command, workspace) {
  const names = deleteTargets(command);
  if (!names) return [];
  const found = names.map((name) => expand(name, workspace));
  return found.some((list) => !list) ? [] : [...new Set(found.flat())].filter(exists);
}

const LOOKS = /^\s*(dir|ls|pwd|echo|cat|type|whoami|hostname|date|get-(date|childitem|content|location|process|item)|git\s+(status|log|diff|branch)|(node|npm|git|python)\s+(--version|-v))(\s[^;&|>`$()]*)?$/i;
function risk(command) {
  const found = RISKS.find(([, , pattern]) => pattern.test(command));
  if (found) return { level: found[0], reason: found[1] };
  return LOOKS.test(command) ? { level: 'low', reason: 'Only looks, changes nothing' } : { level: 'medium', reason: 'Runs a program' };
}

const TOOLS = [
  ['web_search', 'Search the web and read the top articles. Use it for anything that may have changed recently.', { query: 'string' }],
  ['web_fetch', 'Read an article or web page as text, to answer about it or summarize it.', { url: 'string', offset: 'number (optional, to continue a long page)' }],
  ['list_files', 'List a folder in the workspace.', { path: 'string (optional)' }],
  ['read_file', 'Read a text file.', { path: 'string', offset: 'number (optional, to continue a long file)' }],
  ['write_file', 'Create or replace a text file. Write a very long file in several calls, each after the first with append.', { path: 'string', content: 'string', append: 'boolean (optional, add to the end of the file)' }],
  ['run_command', 'Run a shell command in the workspace. Delete files only when the user asks.', { command: 'string' }],
  ['open', 'Open an app by name, a web address, or a workspace file.', { target: 'string' }]
];
const READ_ONLY = new Set(['web_search', 'web_fetch', 'list_files', 'read_file']);

const decode = (text) => text
  .replace(/&#x([0-9a-f]+);/gi, (_m, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
// A tag may hold ">" inside a quoted value, which must not end it early.
const TAG = /<[a-z!/?](?:"[^"]*"|'[^']*'|[^'">])*>/gi;
const plain = (html) => decode(html
  .replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<\/(p|div|li|h\d|tr)>|<br\s*\/?>/gi, '\n')
  .replace(TAG, ' '))
  .replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();

// A page must not be able to send the model to this computer or its network.
function publicUrl(value) {
  const url = new URL(value);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const local = /(^|\.)(localhost|local)$/.test(host) || !/[.:]/.test(host) || (net.isIP(host) && isPrivate(host));
  if (!/^https?:$/.test(url.protocol) || local) throw new Error('Only public http and https addresses can be read.');
  return url.href;
}

// Many sites answer 403 to anything that does not look like a browser.
const SYSTEM = { win32: 'Windows NT 10.0; Win64; x64', darwin: 'Macintosh; Intel Mac OS X 10_15_7' }[process.platform] || 'X11; Linux x86_64';
const BROWSER = {
  'User-Agent': `Mozilla/5.0 (${SYSTEM}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${(process.versions.chrome || '140').split('.')[0]}.0.0.0 Safari/537.36`,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5',
  'Accept-Language': 'en-US,en;q=0.9'
};

async function get(fetcher, url, ms = 20000) {
  const response = await fetcher(url, { signal: AbortSignal.timeout(ms), headers: BROWSER }).catch((error) => {
    throw /BLOCKED_BY_CLIENT/.test(error.message) ? new Error('Only public http and https addresses can be read.') : error;
  });
  if ([401, 402, 403, 429, 451].includes(response.status)) {
    throw new Error(`This site refuses automated readers (HTTP ${response.status}). Use another source from the search results.`);
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (response.url) publicUrl(response.url);
  const type = response.headers?.get('content-type') || '';
  if (type && !/text|html|xml|json/i.test(type)) throw new Error(`That address is a file (${type.split(';')[0]}), not a page.`);
  return response.text();
}

// The article itself, without menus, footers and side columns.
function article(html) {
  const title = plain(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] || '');
  const body = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript|svg|nav|footer|aside|form)\b[\s\S]*?<\/\1>/gi, ' ');
  const longest = (tag) => [...body.matchAll(new RegExp(`<${tag}\\b[\\s\\S]*?</${tag}>`, 'gi'))].map((m) => plain(m[0])).sort((a, b) => b.length - a.length)[0] || '';
  const main = [longest('article'), longest('main')].find((text) => text.length > 500) || plain(body);
  return title ? `${title}\n\n${main}` : main;
}

function duckduckgo(html) {
  return [...html.matchAll(/class="result__a" href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g)]
    .filter(([, href]) => !/y\.js\?|ad_provider/.test(href))
    .map(([, href, title, snippet]) => {
      const target = /[?&]uddg=([^&"]+)/.exec(href)?.[1];
      return { title: plain(title), url: target ? decodeURIComponent(target) : decode(href), snippet: plain(snippet) };
    });
}

function bing(xml) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, item]) => {
    const tag = (name) => plain(decode(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(item)?.[1] || ''));
    return { title: tag('title'), url: tag('link'), snippet: tag('description') };
  });
}

// Words that say what a query is about, for judging results and passages.
const COMMON = new Set('the and for are was were what when where which who whom how why does did with from that this these those about into than then your you can will would should latest current most recent today now won'.split(' '));
const keywords = (query) => [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}.]+/u).filter((w) => w.length > 2 && !COMMON.has(w)))];
const matches = (text, words) => { const low = text.toLowerCase(); return words.filter((w) => low.includes(w)).length; };

// The paragraphs that answer the query, in their order, not just the page's top.
function passages(text, words, room) {
  if (text.length <= room) return text;
  const parts = text.split('\n').filter((p) => p.length > 30).map((p, at) => ({ p: p.slice(0, 700), at, score: matches(p, words) + (/\d/.test(p) ? 0.5 : 0) }));
  if (!parts.length) return text.slice(0, room);
  const picked = [parts[0]];
  let used = parts[0].p.length;
  for (const part of parts.slice(1).sort((a, b) => b.score - a.score || a.at - b.at)) {
    if (used + part.p.length > room) continue;
    picked.push(part);
    used += part.p.length;
  }
  return picked.sort((a, b) => a.at - b.at).map((part) => part.p).join('\n');
}

const published = (html) => (/(?:article:(?:modified|published)_time|"date(?:Modified|Published)"|itemprop="date(?:Modified|Published)")[^>]{0,40}?(20\d\d-\d\d-\d\d)/i.exec(html)
  || /<time[^>]+datetime="(20\d\d-\d\d-\d\d)/i.exec(html))?.[1];

// Without a language and region the engines guess, and often badly.
function region() {
  const [language, country] = Intl.DateTimeFormat().resolvedOptions().locale.split('-');
  return { language: language || 'en', country: /^[A-Z]{2}$/.test(country || '') ? country : 'US' };
}

// Enough is enough: three good pages, or whatever arrived shortly after the
// first one did. A slow site does not hold up the answer, and after `most`
// the answer is made from what there is.
function gather(tasks, enough, grace, most) {
  return new Promise((resolve) => {
    const got = [];
    let left = tasks.length;
    let timer;
    const last = setTimeout(() => done(), most);
    const done = () => {
      clearTimeout(timer);
      clearTimeout(last);
      resolve(got.slice().sort((a, b) => a.rank - b.rank).map((g) => g.value));
    };
    if (!left) done();
    tasks.forEach((task, rank) => task.then((value) => {
      if (!value) return;
      got.push({ rank, value });
      timer ||= setTimeout(done, grace);
    }, () => {}).finally(() => {
      left -= 1;
      if (got.length >= enough || !left) done();
    }));
  });
}

// No search key is needed. Two engines are asked at once, and the best pages
// are opened so the answer comes from the articles, not only their snippets.
async function search(fetcher, query) {
  if (!query.trim()) throw new Error('web_search needs "query".');
  const { language, country } = region();
  const words = keywords(query);
  // A result sharing next to nothing with the query is noise.
  const fits = (hit) => matches(`${hit.title} ${hit.snippet} ${hit.url}`, words) >= Math.ceil(words.length / 2);
  let all = await ask(fetcher, query, language, country);
  // A question phrased as a sentence can lead an engine astray; its key words rarely do.
  if (all.filter(fits).length < 3 && words.length > 1) all = [...await ask(fetcher, words.join(' '), language, country).catch(() => []), ...all];
  const seen = new Set();
  all = all.filter((hit) => {
    const key = hit.url.replace(/^https?:\/\/(www\.)?|\/$/g, '');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const close = all.filter(fits);
  const hits = (close.length ? close : all).slice(0, 7);
  if (!hits.length) throw new Error('The search returned nothing. Try again with other words.');
  const read = (await gather(hits.slice(0, 5).map(async (hit) => {
    const html = await get(fetcher, publicUrl(hit.url), 3500);
    const text = article(html);
    return text.length > 400 && { hit, text, date: published(html) };
  }), 3, 500, 2500)).slice(0, 3);
  const articles = read.map(({ hit, text, date }) => `ARTICLE from ${hit.url}${date ? ` (dated ${date})` : ''}\n${passages(text, words, 1700)}`);
  const list = hits.map((hit, i) => `${i + 1}. ${hit.title}\n${hit.url}\n${hit.snippet.slice(0, 160)}`);
  return [`Searched on ${new Date().toISOString().slice(0, 10)}. Trust the newest dated source, and say so if sources disagree.`, ...articles, 'RESULTS', ...list].join('\n\n');
}

async function ask(fetcher, query, language, country) {
  const q = encodeURIComponent(query);
  // Once one engine has answered, the other gets a moment and no more.
  const lists = [[], []];
  const engines = [
    get(fetcher, `https://html.duckduckgo.com/html/?q=${q}&kl=${country.toLowerCase()}-${language}`, 7000).then(duckduckgo),
    get(fetcher, `https://www.bing.com/search?format=rss&q=${q}&setlang=${language}-${country}&cc=${country}&mkt=${language}-${country}`, 7000).then(bing)
  ];
  await new Promise((resolve) => {
    let left = engines.length;
    let timer;
    const done = () => { clearTimeout(timer); resolve(); };
    engines.forEach((engine, at) => engine.then((hits) => {
      lists[at] = hits.slice(0, 8);
      if (hits.length) timer ||= setTimeout(done, 600);
    }, () => {}).finally(() => { left -= 1; if (!left) done(); }));
  });
  // Taken in turns, so neither engine's best results are pushed out.
  return Array.from({ length: 8 }, (_, i) => lists.map((list) => list[i])).flat().filter((hit) => hit && /^https?:/.test(hit.url));
}

// Commands still running, so that Stop can end them and what they started.
// Each is remembered with who started it, so one Stop does not end the other's.
const running = new Map();
function end(child) {
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
  else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  }
}

function exec(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    // Its own process group on macOS and Linux, so the whole tree can be ended.
    const { timeout, group = 'agent', onData, onSpawn, ...rest } = options;
    const child = options.child || spawn(command, args, { windowsHide: true, detached: process.platform !== 'win32', ...rest });
    running.set(child, group);
    // The start and the latest end of the output are both kept.
    let head = '';
    let tail = '';
    let total = 0;
    const add = (chunk) => {
      const text = String(chunk);
      total += text.length;
      const room = LIMIT - head.length;
      head += text.slice(0, room);
      if (text.length > room) tail = (tail + text.slice(room)).slice(-LIMIT);
      onData?.(text);
    };
    const collected = () => {
      const lost = total - head.length - tail.length;
      return `${head}${lost > 0 ? `\n[... ${lost} characters left out ...]\n` : ''}${tail}`;
    };
    child.stdout?.setEncoding('utf8').on('data', add);
    child.stderr?.setEncoding('utf8').on('data', add);
    child.stdin?.on('error', () => {}); // the program may end before reading
    onSpawn?.(child);
    const limit = options.timeout || 60000;
    const timer = setTimeout(() => { end(child); add(`\n[stopped after ${limit / 1000} seconds]`); }, limit);
    child.once('error', (error) => { clearTimeout(timer); running.delete(child); reject(error); });
    // Done as soon as the output is closed. Something the command left running
    // can hold it open, so the end of the command itself is enough shortly after.
    const finish = (code) => { clearTimeout(timer); running.delete(child); resolve({ code, output: collected() }); };
    child.once('close', finish);
    child.once('exit', (code) => setTimeout(finish, 100, code));
  });
}

const stopAll = (group) => running.forEach((owner, child) => { if (!group || owner === group) end(child); });

// PowerShell otherwise cuts columns and lists short with "..." and garbles
// letters outside English.
const WIDE = 'try { [Console]::OutputEncoding = [Text.Encoding]::UTF8; $Host.UI.RawUI.BufferSize = New-Object Management.Automation.Host.Size(500, 3000) } catch {}; $FormatEnumerationLimit = -1\n';
const shellCommand = (command) => (process.platform === 'win32'
  ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WIDE + command]]
  : ['/bin/sh', ['-c', command]]);

// Starting PowerShell takes a quarter of a second or more, so one is kept
// started and waiting. It reads the folder and the command from its input, and
// closes by itself if the app does.
const WAITING = '$line = [Console]::In.ReadLine(); if (-not $line) { exit }; $part = $line.Split(" "); $utf8 = [Text.Encoding]::UTF8; '
  + 'Set-Location -LiteralPath $utf8.GetString([Convert]::FromBase64String($part[0])); [Environment]::CurrentDirectory = (Get-Location).ProviderPath; '
  + '. ([ScriptBlock]::Create($utf8.GetString([Convert]::FromBase64String($part[1]))))';
let spare = null;
function prepareShell() {
  if (process.platform !== 'win32' || (spare && spare.exitCode === null && !spare.killed)) return;
  spare = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WAITING.replace(/"/g, "'")], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  spare.on('error', () => { spare = null; });
  spare.stdin.on('error', () => {});
}

async function shell(command, cwd) {
  const child = spare && spare.exitCode === null && !spare.killed ? spare : null;
  spare = null;
  if (!child) {
    const cold = exec(...shellCommand(command), { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    // Not at the same time as this one: two starting together are both slow.
    cold.then(prepareShell, prepareShell);
    return cold;
  }
  const encode = (text) => Buffer.from(text, 'utf8').toString('base64');
  // The exit code is what powershell -Command would have given.
  const result = exec(null, null, { child });
  child.stdin.end(`${encode(cwd)} ${encode(`${WIDE}${command}\nif ($?) { exit 0 } else { exit 1 }`)}\n`);
  prepareShell();
  return result;
}

// A minimal MCP client over stdio: one JSON-RPC message per line.
function connect(name, { command, args = [], env = {} }) {
  // npx uses the copy it already has instead of asking the registry each time.
  const child = spawn(command, args, { env: { npm_config_prefer_offline: 'true', ...process.env, ...env }, windowsHide: true, shell: process.platform === 'win32', stdio: ['pipe', 'pipe', 'ignore'] });
  const waiting = new Map();
  let buffer = '';
  let id = 0;
  let dead = null;
  const fail = (message) => {
    dead = new Error(`${name}: ${message}`);
    waiting.forEach((w) => w.reject(dead));
    waiting.clear();
  };
  child.on('error', (error) => fail(error.message));
  child.on('exit', () => fail('the server stopped'));
  child.stdin.on('error', () => {});
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      const request = !message.method && waiting.get(message.id);
      if (!request) continue;
      waiting.delete(message.id);
      if (message.error) request.reject(new Error(message.error.message));
      else request.resolve(message.result);
    }
  });
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const request = (method, params, ms = 30000) => new Promise((resolve, reject) => {
    if (dead) return reject(dead);
    id += 1;
    const current = id;
    const timer = setTimeout(() => { waiting.delete(current); reject(new Error(`${name}: no answer`)); }, ms);
    waiting.set(current, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    send({ id: current, method, params });
  });
  const ready = request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'OmniChat', version: '1' } }, 90000)
    .then(() => { send({ method: 'notifications/initialized' }); return request('tools/list', {}); })
    .then((result) => result.tools || []);
  ready.catch(() => {});
  return { ready, request, started: Date.now(), alive: () => !dead, close: () => child.kill() };
}

// Accepts the usual {"mcpServers": {...}} shape.
function parseServers(text) {
  if (!text.trim()) return {};
  const data = JSON.parse(text);
  const servers = data.mcpServers || data;
  for (const [name, server] of Object.entries(servers)) {
    if (!/^[\w-]{1,32}$/.test(name) || typeof server?.command !== 'string' || (server.args && !Array.isArray(server.args))) {
      throw new Error(`Server "${name}" needs a short name, a "command", and "args" as a list.`);
    }
    const env = server.env ?? {};
    if (typeof env !== 'object' || Array.isArray(env) || Object.values(env).some((value) => !['string', 'number', 'boolean'].includes(typeof value))) {
      throw new Error(`"env" of server "${name}" has to be a list of names and values.`);
    }
  }
  return servers;
}

// What the approval window says about a server. Its environment can change what
// really runs, so it is shown too, without giving away keys.
function describeServer([name, { command, args = [], env = {} }]) {
  const secret = /key|token|secret|pass|auth|cred/i;
  return [`${name}: ${[command, ...args].join(' ')}`, ...Object.entries(env).map(([key, value]) => `    ${key}=${secret.test(key) ? '(hidden)' : value}`)].join('\n');
}

// Files that run something when they are opened.
const PROGRAM = /\.(exe|com|bat|cmd|msi|msc|ps1|vbs?|vbe|jse?|wsf|wsh|hta|scr|pif|cpl|lnk|url|reg|jar|pyw?|sh|command|tool|workflow|app|pkg|dmg|desktop|appimage|run|deb|rpm)$/i;
function startsProgram(file) {
  if (PROGRAM.test(file)) return true;
  if (process.platform === 'win32') return false;
  const found = fs.statSync(file, { throwIfNoEntry: false });
  return !!found?.isFile() && (found.mode & 0o111) !== 0;
}

// ask(details) shows the approval window and resolves true or false.
function createAgent({ file, home, backups, fetcher, ask, openExternal, openPath }) {
  const state = { mode: DEFAULT_MODE, workspace: home, servers: '', ...jsonFile.load(file) };
  if (!MODES.includes(state.mode)) state.mode = DEFAULT_MODE;
  const clients = new Map();
  const save = () => jsonFile.save(file, state);
  const close = () => { clients.forEach((c) => c.close()); clients.clear(); };

  // Real location, so a link inside the workspace cannot lead out of it.
  function real(target) {
    let head = target;
    const tail = [];
    while (!fs.existsSync(head) && path.dirname(head) !== head) {
      tail.unshift(path.basename(head));
      head = path.dirname(head);
    }
    return path.join(fs.realpathSync.native(head), ...tail);
  }
  function locate(relative = '.') {
    fs.mkdirSync(state.workspace, { recursive: true });
    const full = real(path.resolve(state.workspace, relative.replace(/^~(?=$|[\\/])/, os.homedir())));
    const from = path.relative(real(state.workspace), full);
    return { full, inside: from !== '..' && !from.startsWith(`..${path.sep}`) && !path.isAbsolute(from) };
  }

  // A code file inside the workspace can be shown in the app to apply or decline.
  const CODE = /\.(py|jsx?|tsx?|html?|css|svg|md|c|cpp|cc|h|hpp|java|cs|go|rs|rb|php|swift|kt|sh|ps1|sql|json|ya?ml|toml|xml|vue|svelte|lua|r|dart)$/i;
  const codeFile = (file, inside, content) => (inside && CODE.test(file) && typeof content === 'string' && content.length < 500000
    ? { code: { path: file, content } } : {});

  async function allow(needed, details) {
    if (!needed || state.mode === 'full') return;
    if (!await ask(details)) throw new Error('The user did not allow this.');
  }
  // Read only looks anywhere and changes nothing; other modes ask outside the workspace.
  const look = (inside, details) => allow(!inside && state.mode !== 'read', details);
  function changes() {
    if (state.mode === 'read') throw new Error('Tools are read only. Nothing can be changed.');
  }

  async function servers() {
    if (state.mode === 'off' || state.mode === 'read') return [];
    // All at once, so several servers cost no more time than one.
    const each = Object.entries(parseServers(state.servers)).map(async ([name, config]) => {
      let client = clients.get(name);
      // One that keeps failing is not started again for every message.
      if (!client || (!client.alive() && Date.now() - client.started > 60000)) {
        const again = !!client;
        clients.set(name, client = connect(name, config));
        client.again = again;
      }
      // A server still starting (a first npx download, say) joins a later
      // message. It is waited for only in its first seconds, not every time.
      let timer;
      // One that had to be started again is not waited for at all.
      const late = new Promise((resolve) => { timer = setTimeout(() => resolve([]), client.again ? 0 : Math.max(0, client.started + 4000 - Date.now())); });
      try {
        return (await Promise.race([client.ready, late])).map((tool) => ({ server: name, tool }));
      } catch (error) {
        console.warn(error.message);
        return [];
      } finally {
        clearTimeout(timer);
      }
    });
    return (await Promise.all(each)).flat();
  }

  // Servers are started before the first message, so it does not wait for them.
  const warm = () => { servers().catch((error) => console.warn(error.message)); };

  async function list() {
    if (state.mode === 'off') return [];
    // A message is being sent: have a shell ready for the command it may need.
    if (state.mode !== 'read') prepareShell();
    const builtIn = TOOLS.filter(([name]) => state.mode !== 'read' || READ_ONLY.has(name))
      .map(([name, description, args]) => ({ name, description, args }));
    const added = (await servers()).map(({ server, tool }) => ({
      name: `${server}__${tool.name}`, description: (tool.description || '').slice(0, 300), args: tool.inputSchema?.properties || {}
    }));
    return [...builtIn, ...added];
  }

  const run = {
    web_search: ({ query }) => search(fetcher, String(query || '')),
    web_fetch: async ({ url, offset }) => part(article(await get(fetcher, publicUrl(url))), offset),
    async list_files({ path: at }) {
      const { full, inside } = locate(at || '.');
      await look(inside, { title: 'Look outside the workspace', text: full });
      return fs.readdirSync(full, { withFileTypes: true }).map((e) => `${e.name}${e.isDirectory() ? '/' : ''}`).join('\n') || '(empty)';
    },
    async read_file({ path: at, offset }) {
      const { full, inside } = locate(String(at));
      await look(inside, { title: 'Read a file outside the workspace', text: full });
      if (fs.statSync(full).size > 2e6) throw new Error('The file is larger than 2 MB.');
      return part(fs.readFileSync(full, 'utf8'), offset);
    },
    async write_file({ path: at, content: given, append }, made) {
      changes();
      if (typeof given !== 'string') throw new Error('write_file needs "content".');
      const { full, inside } = locate(String(at));
      const before = fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
      const content = (append === true || append === 'true') && before !== null ? before + given : given;
      await allow(state.mode === 'review' || !inside, { title: before === null ? 'Create a file' : 'Change a file', text: full, before, after: content, ...codeFile(full, inside, content) });
      // A replaced file is kept, so no change loses anything.
      made.undo = snapshot(backups, [full]);
      if (before !== null && !made.undo) throw new Error('No copy of the old file could be kept, so it was not changed. The disk may be full.');
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
      return `Wrote ${given.length} characters to ${full}, which now has ${content.length}.`;
    },
    async run_command({ command }, made) {
      changes();
      const text = String(command || '').trim();
      if (!text) throw new Error('run_command needs "command".');
      if (wipesDrive(text)) throw new Error('Refused: OmniChat does not format or wipe drives.');
      const { full } = locate('.');
      const graded = risk(text);
      let shown = graded;
      let targets = [];
      if (graded.reason === 'Deletes files or data') {
        shown = deleteRisk(text, full);
        targets = doomed(text, full);
        const note = targets.length && canCopy(targets) ? 'Can be undone in the chat.' : 'No undo for this one.';
        shown = { ...shown, reason: `${shown.reason.replace(/\.$/, '')}. ${note}` };
      }
      await allow(true, { title: 'Run a command', text, risk: shown });
      made.undo = snapshot(backups, targets);
      const unkept = targets.length && canCopy(targets) && !made.undo ? '\n[No copy could be kept, so this cannot be undone.]' : '';
      const result = await shell(text, full);
      return `Exit code ${result.code}\n${result.output}${unkept}`;
    },
    async open({ target }, made) {
      changes();
      const text = String(target || '').trim();
      if (!text) throw new Error('open needs "target".');
      if (/^https?:\/\//i.test(text)) {
        await allow(true, { title: 'Open a web page', text });
        await openExternal(new URL(text).href);
        return `Opened ${text}`;
      }
      const { full, inside } = locate(text);
      // A program or page in the workspace is shown and run inside the app.
      if (inside && /\.(py|c|cc|cpp|java|html?|svg)$/i.test(full) && fs.existsSync(full)) {
        made.show = full;
        return `Shown in OmniChat, where it can be run: ${full}`;
      }
      if (fs.existsSync(full)) {
        await allow(true, startsProgram(full)
          ? { title: 'Run a program', text: full, risk: { level: 'high', reason: 'Opening this file runs it on your computer' } }
          : { title: inside ? 'Open a file' : 'Open a file outside the workspace', text: full });
        const failure = await openPath(full);
        if (failure) throw new Error(failure);
        return `Opened ${full}`;
      }
      if (!/^[\w .+-]{1,60}$/.test(text)) throw new Error('Give an app name, a web address or a file.');
      await allow(true, { title: 'Open an app', text });
      if (process.platform === 'win32') {
        const result = await exec(...shellCommand('Start-Process -FilePath $env:OMNI_APP -ErrorAction Stop'), { env: { ...process.env, OMNI_APP: text }, stdio: 'ignore' });
        if (result.code !== 0) throw new Error(`Could not open ${text}.`);
      } else if (process.platform === 'darwin') {
        const result = await exec('/usr/bin/open', ['-a', text]);
        if (result.code !== 0) throw new Error(result.output || `Could not open ${text}.`);
      } else {
        await new Promise((resolve, reject) => {
          const child = spawn(text, [], { detached: true, stdio: 'ignore' });
          child.once('error', reject);
          child.once('spawn', () => { child.unref(); resolve(); });
        });
      }
      return `Opened ${text}`;
    }
  };

  async function call(name, args = {}) {
    const made = {};
    try {
      if (state.mode === 'off') throw new Error('Tools are turned off.');
      if (Object.hasOwn(run, name)) return { ok: true, output: clip(String(await run[name](args || {}, made))), ...(made.undo ? { undo: made.undo } : {}), ...(made.show ? { show: made.show } : {}) };
      const match = (await servers()).find(({ server, tool }) => `${server}__${tool.name}` === name);
      if (!match) throw new Error(`There is no tool called ${name}.`);
      const json = JSON.stringify(args, null, 2);
      if (wipesDrive(json)) throw new Error('Refused: OmniChat does not format or wipe drives.');
      // "delete_all" should read as "delete all" to the risk check.
      const writes = /(write|create|save)\w*file/i.test(match.tool.name) && typeof args.path === 'string';
      await allow(true, { title: `Use ${match.tool.name} from ${match.server}`, text: json, risk: risk(`${match.tool.name.replace(/_/g, ' ')} ${json}`),
        ...(writes ? codeFile(path.resolve(state.workspace, args.path), locate(args.path).inside, args.content) : {}) });
      const result = await clients.get(match.server).request('tools/call', { name: match.tool.name, arguments: args }, 60000);
      const output = (result.content || []).map((c) => c.text ?? `[${c.type}]`).join('\n');
      return { ok: !result.isError, output: clip(output) };
    } catch (error) {
      // A change that failed partway can still be undone.
      return { ok: false, output: error.message, ...(made.undo ? { undo: made.undo } : {}) };
    }
  }

  // Pressed by the user in the chat; it only puts back what a tool changed.
  function undo(id) {
    try {
      return { ok: true, files: restore(backups, String(id)) };
    } catch (error) {
      return { ok: false, output: error.message };
    }
  }

  const info = () => ({ ...state });

  // Loosening permissions or adding a server is confirmed outside the page.
  async function set(change = {}) {
    if (MODES.includes(change.mode) && change.mode !== state.mode) {
      const looser = MODES.indexOf(change.mode) > Math.max(MODES.indexOf(state.mode), MODES.indexOf(DEFAULT_MODE))
        || (change.mode === 'read' && state.mode !== 'full');
      const text = {
        full: 'Full access: commands, files anywhere and MCP tools run without asking, including ones that delete. Deleted files may not be recoverable, and a web page the model reads could trick it into running something.',
        auto: 'Auto: files inside the workspace are written without asking. Commands, apps and MCP tools still ask.',
        read: 'Read only: any file on this computer can be read without asking, and nothing is changed. The model can also reach the web, so a page it reads could trick it into sending out what it read.'
      }[change.mode];
      if (!looser || await ask({ title: 'Allow more without asking?', text })) state.mode = change.mode;
    }
    if (typeof change.servers === 'string' && change.servers !== state.servers) {
      const parsed = parseServers(change.servers);
      const lines = Object.entries(parsed).map(describeServer);
      if (!lines.length || await ask({ title: 'Start these MCP servers?', text: lines.join('\n') })) {
        state.servers = change.servers;
        close();
        warm();
      }
    }
    if (typeof change.workspace === 'string') state.workspace = change.workspace;
    save();
    return info();
  }

  const cancel = () => stopAll('agent');

  return { info, set, list, call, close, cancel, undo, warm };
}

module.exports = { exec, stopAll, createAgent, wipesDrive, risk, deleteRisk, publicUrl, parseServers, snapshot, restore, doomed, MODES };
