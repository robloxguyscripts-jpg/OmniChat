'use strict';

// Local models without installing anything: Ollama's own portable build is
// downloaded into the app's data folder and run hidden while the app is open.
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const HOST = '127.0.0.1:11434';
const WIN = process.platform === 'win32';

// Ollama's Linux download is packed with zstd, which not every system has.
// OMNI_NO_ZSTD stands in for such a system in the tests.
const lacksZstd = () => process.env.OMNI_NO_ZSTD === '1'
  || (process.platform === 'linux' && spawnSync('zstd', ['--version'], { stdio: 'ignore' }).status !== 0);

function createLocalModels({ dir, download, system = true, missingZstd = lacksZstd }) {
  let child = null;
  let setting = null; // the AbortController of a setup in progress

  const running = () => fetch(`http://${HOST}/api/tags`, { signal: AbortSignal.timeout(1500) }).then((r) => r.ok, () => false);
  const own = () => [path.join(dir, 'ollama', WIN ? 'ollama.exe' : 'bin/ollama'), path.join(dir, 'ollama', 'ollama')]
    .find((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile()) || null;

  // Starts one that is already here. An installed Ollama is used before a download.
  function serve(command) {
    return new Promise((resolve) => {
      const started = spawn(command, ['serve'], { windowsHide: true, detached: !WIN, stdio: 'ignore', env: { ...process.env, OLLAMA_HOST: HOST } });
      started.once('error', () => resolve(false));
      started.once('exit', () => { if (child === started) child = null; resolve(false); });
      started.once('spawn', async () => {
        child = started;
        for (let i = 0; i < 60 && child === started; i += 1) {
          if (await running()) return resolve(true);
          await new Promise((r) => setTimeout(r, 500));
        }
        resolve(false);
      });
    });
  }

  let starting = null; // { ownOnly, done } of a start in progress
  async function start({ ownOnly = false } = {}) {
    if (starting) {
      const pending = starting;
      const started = await pending.done;
      // One that only looked for the app's own copy does not answer for both.
      if (started || ownOnly || !pending.ownOnly) return started;
    }
    const attempt = async () => {
      if (await running()) return true;
      if (system && !ownOnly && await serve('ollama')) return true;
      const file = own();
      return file ? serve(file) : false;
    };
    starting ||= { ownOnly, done: attempt().finally(() => { starting = null; }) };
    return starting.done;
  }

  const status = async () => ({ running: await running(), downloaded: !!own(), busy: !!setting });

  async function setup(progress) {
    if (setting) throw new Error('The setup is already running.');
    // Said before the download, not after 1.7 GB of it.
    if (!own() && !await running() && missingZstd()) throw Object.assign(new Error('zstd is not installed.'), { missing: 'zstd' });
    setting = new AbortController();
    try {
      if (!own()) await download(progress, setting.signal);
      if (!await start()) throw new Error('Ollama was downloaded but did not start.');
    } finally {
      setting = null;
    }
  }

  const cancel = () => setting?.abort();

  // Only the copy the app started is ended, with the model processes under it.
  function stop() {
    setting?.abort();
    if (!child) return;
    if (WIN) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore', detached: true }).unref();
    else {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
    }
    child = null;
  }

  return { status, start, setup, cancel, stop };
}

module.exports = { createLocalModels };
