'use strict';

// Runs Python, C, C++ and Java from the Canvas. The tools already on the computer
// are used. A missing one can be downloaded from its own publisher into the app's
// data folder, and is kept only if its SHA-256 matches.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const agent = require('./agent');

// Marked as code, so that only the Canvas Stop ends it.
const exec = (command, args, options) => agent.exec(command, args, { ...options, group: 'code' });

const WIN = process.platform === 'win32';
const MAC = process.platform === 'darwin';
const ARM = process.arch === 'arm64';
const EXE = WIN ? '.exe' : '';

const LANGUAGES = { python: 'python', py: 'python', c: 'c', cpp: 'cpp', 'c++': 'cpp', cc: 'cpp', cxx: 'cpp', java: 'java' };
const NEEDS = { python: 'python', c: 'zig', cpp: 'zig', java: 'jdk' };
const TOOLS = {
  python: { label: 'Python', size: 'about 30 MB' },
  zig: { label: 'the C and C++ compiler (Zig)', size: 'about 90 MB' },
  jdk: { label: 'Java (Temurin 21)', size: 'about 200 MB' }
};

// Where each download is listed, with the SHA-256 its publisher gives.
async function source(tool, fetcher) {
  const json = async (url) => {
    const response = await fetcher(url, { signal: AbortSignal.timeout(30000), headers: { 'User-Agent': 'OmniChat', Accept: 'application/json' } });
    if (!response.ok) throw new Error(`Could not list the download (HTTP ${response.status}). Try again later.`);
    return response.json();
  };
  if (tool === 'zig') {
    const index = await json('https://ziglang.org/download/index.json');
    const version = Object.keys(index).filter((v) => /^\d+\.\d+\.\d+$/.test(v))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
    const build = index[version]?.[`${ARM ? 'aarch64' : 'x86_64'}-${WIN ? 'windows' : MAC ? 'macos' : 'linux'}`];
    if (!build) throw new Error('There is no compiler download for this computer.');
    return { url: build.tarball, sha: build.shasum };
  }
  if (tool === 'ollama') {
    const arch = ARM ? 'arm64' : 'amd64';
    const name = MAC ? 'ollama-darwin.tgz' : WIN ? `ollama-windows-${arch}.zip` : `ollama-linux-${arch}.tar.zst`;
    const release = await json('https://api.github.com/repos/ollama/ollama/releases/latest');
    const asset = release.assets.find((a) => a.name === name);
    if (!asset?.digest?.startsWith('sha256:')) throw new Error('There is no verified download for this computer.');
    return { url: asset.browser_download_url, sha: asset.digest.slice(7) };
  }
  const triple = `${ARM ? 'aarch64' : 'x86_64'}-${WIN ? 'pc-windows-msvc' : MAC ? 'apple-darwin' : 'unknown-linux-gnu'}`;
  const [repo, name] = tool === 'python'
    ? ['astral-sh/python-build-standalone', new RegExp(`^cpython-3\\.13\\.\\d+\\+\\d+-${triple}-install_only_stripped\\.tar\\.gz$`)]
    : ['adoptium/temurin21-binaries', new RegExp(`^OpenJDK21U-jdk_${ARM ? 'aarch64' : 'x64'}_${WIN ? 'windows' : MAC ? 'mac' : 'linux'}_hotspot_[\\d._]+\\.(zip|tar\\.gz)$`)];
  const release = await json(`https://api.github.com/repos/${repo}/releases/latest`);
  const asset = release.assets.find((a) => name.test(a.name));
  if (!asset?.digest?.startsWith('sha256:')) throw new Error('There is no verified download for this computer.');
  return { url: asset.browser_download_url, sha: asset.digest.slice(7) };
}

// Java holds print() back when its output is not a console, so prompts would
// not show. This sets it to pass everything on at once, then calls main.
const JAVA_LAUNCHER = `public class OmniRun {
  public static void main(String[] args) throws Throwable {
    System.setOut(new java.io.PrintStream(new java.io.FileOutputStream(java.io.FileDescriptor.out), true, "UTF-8"));
    java.lang.reflect.Method main = Class.forName(args[0]).getDeclaredMethod("main", String[].class);
    main.setAccessible(true);
    try {
      main.invoke(null, (Object) new String[0]);
    } catch (java.lang.reflect.InvocationTargetException error) {
      error.getCause().printStackTrace();
      System.exit(1);
    }
  }
}
`;

// The class to run, and the file name the compiler expects for it.
function javaClass(code) {
  const bare = code.replace(/\/\*[\s\S]*?\*\/|\/\/.*|"(\\.|[^"\\\n])*"/g, ' ');
  const open = /\bpublic\s+(?:(?:final|abstract)\s+)*(?:class|record|enum|interface)\s+(\w+)/.exec(bare);
  const first = /\b(?:class|record|enum)\s+(\w+)/.exec(bare);
  const file = open?.[1] || first?.[1] || 'Main';
  const space = /\bpackage\s+([\w.]+)\s*;/.exec(bare)?.[1];
  return { file, name: space ? `${space}.${file}` : file };
}

function createRunner({ dir, fetcher, system = true, bundled = '' }) {
  const works = (command, args) => exec(command, args, { timeout: 20000 }).then((r) => (r.code === 0 ? r : null), () => null);

  // What is already installed. macOS has placeholder programs that only open an
  // install prompt, so it is asked first whether the real tools are there.
  async function installed(lang) {
    if (!system) return null;
    if (lang === 'python') {
      for (const [command, ...args] of WIN ? [['py', '-3'], ['python'], ['python3']] : [['python3'], ['python']]) {
        if (/Python 3/.test((await works(command, [...args, '--version']))?.output || '')) return { command, args };
      }
      return null;
    }
    if (lang === 'java') {
      if (MAC && !(await works('/usr/libexec/java_home', []))) return null;
      const found = await works('javac', ['-version']);
      return Number(/javac (\d+)/.exec(found?.output || '')?.[1]) >= 11 ? { command: 'java', args: [] } : null;
    }
    if (!MAC || await works('xcode-select', ['-p'])) {
      for (const command of lang === 'cpp' ? ['g++', 'clang++'] : ['gcc', 'clang']) {
        if (await works(command, ['--version'])) return { command, args: [] };
      }
    }
    return (await works('zig', ['version'])) ? { command: 'zig', args: [lang === 'cpp' ? 'c++' : 'cc'] } : null;
  }

  function downloaded(lang) {
    const root = path.join(dir, NEEDS[lang]);
    const command = {
      python: path.join(root, WIN ? 'python.exe' : 'bin/python3'),
      zig: path.join(root, `zig${EXE}`),
      jdk: path.join(root, MAC ? 'Contents/Home/bin/java' : `bin/java${EXE}`)
    }[NEEDS[lang]];
    if (!fs.existsSync(command)) return null;
    return { command, args: NEEDS[lang] === 'zig' ? [lang === 'cpp' ? 'c++' : 'cc'] : [] };
  }

  // Python comes with the app as one archive, unpacked the first time it is used.
  let unpacking = null;
  async function included(lang) {
    const archive = bundled && path.join(bundled, 'python.tar.gz');
    if (lang !== 'python' || !archive || !fs.existsSync(archive)) return null;
    unpacking ||= (async () => {
      fs.mkdirSync(dir, { recursive: true });
      const staging = fs.mkdtempSync(path.join(dir, '.python-'));
      try {
        await unpack('python', archive, staging);
      } finally {
        fs.rmSync(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
      }
    })().catch((error) => console.warn(error.message)).finally(() => { unpacking = null; });
    await unpacking;
    return downloaded(lang);
  }

  const find = async (lang) => (await installed(lang)) || downloaded(lang) || included(lang);

  async function status(language) {
    const lang = LANGUAGES[String(language).toLowerCase()];
    if (!lang) return { supported: false };
    return (await find(lang)) ? { supported: true } : { supported: true, missing: true, ...TOOLS[NEEDS[lang]] };
  }

  const downloading = new Map();
  async function fetchTool(tool, progress, signal) {
    const { url, sha } = await source(tool, fetcher);
    fs.mkdirSync(dir, { recursive: true });
    const staging = fs.mkdtempSync(path.join(dir, `.${tool}-`));
    try {
      const archive = path.join(staging, url.split('/').pop());
      const response = await fetcher(url, { headers: { 'User-Agent': 'OmniChat' }, signal });
      if (!response.ok) throw new Error(`The download failed (HTTP ${response.status}).`);
      const total = Number(response.headers.get('content-length')) || 0;
      const hash = crypto.createHash('sha256');
      const file = fs.openSync(archive, 'w');
      let done = 0;
      let shown = -1;
      try {
        const reader = response.body.getReader();
        for (let part = await reader.read(); !part.done; part = await reader.read()) {
          signal?.throwIfAborted();
          hash.update(part.value);
          fs.writeSync(file, part.value);
          done += part.value.length;
          const percent = total ? Math.floor((done / total) * 100) : Math.floor(done / 1048576);
          if (percent !== shown) progress((shown = percent), total ? '%' : ' MB');
        }
      } finally {
        fs.closeSync(file);
      }
      if (hash.digest('hex') !== sha.toLowerCase()) throw new Error('The download did not match its SHA-256, so it was thrown away.');
      progress(100, '%, unpacking');
      await unpack(tool, archive, staging);
    } finally {
      fs.rmSync(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    }
  }

  async function unpack(tool, archive, staging) {
      // Windows' own tar, which also opens zip files; another tar may come first on PATH.
      const tar = WIN ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
      const out = path.join(staging, 'out');
      fs.mkdirSync(out);
      const unpacked = await exec(tar, ['-xf', archive, '-C', out], { timeout: 600000 });
      if (unpacked.code !== 0) throw new Error(`Unpacking failed: ${unpacked.output.slice(-200)}`);
      // Most archives hold one folder; Ollama's hold its files directly.
      const [top, ...rest] = fs.readdirSync(out);
      const single = !rest.length && fs.statSync(path.join(out, top)).isDirectory();
      fs.rmSync(path.join(dir, tool), { recursive: true, force: true });
      fs.renameSync(single ? path.join(out, top) : out, path.join(dir, tool));
  }

  function download(language, progress = () => {}) {
    const lang = LANGUAGES[String(language).toLowerCase()];
    if (!lang) return Promise.reject(new Error('That language cannot be run.'));
    const tool = NEEDS[lang];
    if (!downloading.has(tool)) downloading.set(tool, fetchTool(tool, progress).finally(() => downloading.delete(tool)));
    return downloading.get(tool);
  }

  let current = null; // the program that typed input goes to
  const input = (text) => { current?.stdin.write(text); };
  const endInput = () => { current?.stdin.end(); };

  // Writes the program into a folder, compiling it if the language needs it,
  // and says how to start it.
  async function prepare(lang, code, found, work, options) {
    const name = { python: 'main.py', c: 'main.c', cpp: 'main.cpp', java: 'Main.java' }[lang];
    fs.writeFileSync(path.join(work, name), code);
    if (lang === 'c' || lang === 'cpp') {
      const program = path.join(work, `program${EXE}`);
      // Output is not held back, so a prompt shows before the program waits.
      const helper = lang === 'cpp' ? 'omni_live.cpp' : 'omni_live.c';
      fs.writeFileSync(path.join(work, helper), '#include <stdio.h>\n__attribute__((constructor)) static void omni_live(void) { setvbuf(stdout, NULL, _IONBF, 0); }\n');
      const flags = [lang === 'cpp' ? '-std=c++17' : '-std=c11', name, helper, '-o', program, ...(lang === 'c' && !WIN ? ['-lm'] : [])];
      // The first Zig build also builds its libraries, which takes a while.
      const built = await exec(found.command, [...found.args, ...flags], { ...options, timeout: 300000 });
      return built.code === 0 ? { command: program, args: [] } : { error: built.output || 'It did not compile.' };
    }
    if (lang === 'java') {
      const main = javaClass(code);
      fs.renameSync(path.join(work, name), path.join(work, `${main.file}.java`));
      fs.writeFileSync(path.join(work, 'OmniRun.java'), JAVA_LAUNCHER);
      const compiler = found.command === 'java' ? 'javac' : path.join(path.dirname(found.command), `javac${EXE}`);
      const built = await exec(compiler, ['-encoding', 'utf-8', '-d', '.', `${main.file}.java`, 'OmniRun.java'], { ...options, timeout: 120000 });
      return built.code === 0 ? { command: found.command, args: ['-cp', '.', 'OmniRun', main.name] } : { error: built.output || 'It did not compile.' };
    }
    return { command: found.command, args: [...found.args, '-u', name] };
  }

  const settings = (work) => ({ cwd: work, env: { ...process.env, PYTHONIOENCODING: 'utf-8', ZIG_GLOBAL_CACHE_DIR: path.join(dir, 'zig-cache') }, stdio: ['ignore', 'pipe', 'pipe'] });

  // A script that runs the program in its own terminal window, outside the app.
  // Given a file, that file is run where it is, so it finds what sits beside it.
  async function external(language, code, file) {
    const lang = LANGUAGES[String(language).toLowerCase()];
    const found = lang && await find(lang);
    if (!found) return { ok: false, output: 'The tool for this language is not installed.' };
    // The program stays after this returns, so the folder is left to the system.
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'omnichat-open-'));
    const built = file && lang === 'python' ? { command: found.command, args: [...found.args, file] } : await prepare(lang, code, found, work, settings(work));
    const where = file ? path.dirname(file) : work;
    if (built.error) return { ok: false, output: built.error };
    // By its full path: a terminal can find a different "py" or "java" first,
    // which then fails with "Unknown option: -3".
    const named = (command) => (WIN && !path.isAbsolute(command)
      ? String(process.env.PATH || '').split(path.delimiter).map((folder) => path.join(folder, `${command}.exe`)).find((file) => fs.existsSync(file)) || command
      : command);
    const words = [named(built.command), ...built.args];
    const script = path.join(work, WIN ? 'run.cmd' : MAC ? 'run.command' : 'run.sh');
    if (WIN) {
      const quote = (word) => `"${word.replace(/%/g, '%%')}"`;
      fs.writeFileSync(script, ['@echo off', 'chcp 65001 >nul', 'set PYTHONIOENCODING=utf-8', `cd /d ${quote(where)}`, words.map(quote).join(' '), 'echo.', 'pause', ''].join('\r\n'));
    } else {
      const quote = (word) => `'${word.replace(/'/g, "'\\''")}'`;
      fs.writeFileSync(script, ['#!/bin/sh', `cd ${quote(where)}`, words.map(quote).join(' '), "printf '\\nPress Enter to close'", 'read _', ''].join('\n'), { mode: 0o755 });
    }
    return { ok: true, script };
  }

  async function run(language, code, { onData } = {}) {
    const lang = LANGUAGES[String(language).toLowerCase()];
    const found = lang && await find(lang);
    if (!found) return { ok: false, output: 'The tool for this language is not installed.' };
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'omnichat-run-'));
    const options = settings(work);
    // The program itself shows output as it comes and takes what is typed. It
    // may be waiting for the user, so it gets longer; Stop ends it sooner.
    const live = { ...options, stdio: ['pipe', 'pipe', 'pipe'], timeout: 600000, onData, onSpawn: (child) => { current = child; } };
    try {
      const built = await prepare(lang, code, found, work, options);
      if (built.error) return { ok: false, output: built.error };
      const result = await exec(built.command, built.args, live);
      const ended = result.code === 0 ? '' : `\n[exit code ${result.code}]`;
      return { ok: result.code === 0, output: `${result.output}${ended}`.trim() || '(no output)' };
    } catch (error) {
      return { ok: false, output: error.message };
    } finally {
      current = null;
      try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* still in use */ }
    }
  }

  const downloadOllama = (progress, signal) => fetchTool('ollama', progress, signal);

  return { status, download, downloadOllama, run, external, input, endInput };
}

module.exports = { createRunner, javaClass, LANGUAGES, source };
