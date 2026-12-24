'use strict';

// Self-update for the portable exe: download the latest release, check its
// SHA-256 against the one GitHub lists, then swap the files once we have quit.
const fs = require('node:fs');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const LATEST = 'https://api.github.com/repos/robloxguyscripts-jpg/OmniChat/releases/latest';
const DOWNLOADS = 'https://github.com/robloxguyscripts-jpg/OmniChat/releases/download/';

function isNewer(remote, local) {
  const parts = (v) => String(v).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const [a, b] = [parts(remote), parts(local)];
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return false;
}

async function findUpdate(current, fetcher) {
  const response = await fetcher(LATEST, { cache: 'no-store' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const release = await response.json();
  if (!isNewer(release.tag_name, current)) return null;
  const asset = release.assets?.find((a) => a.name === 'OmniChat.exe');
  if (!asset?.browser_download_url?.startsWith(DOWNLOADS) || !/^sha256:[0-9a-f]{64}$/.test(asset.digest || '')) {
    throw new Error('The release has no verifiable download.');
  }
  return { version: release.tag_name, url: asset.browser_download_url, size: asset.size, sha256: asset.digest.slice(7) };
}

async function download(update, target, fetcher, onProgress) {
  const response = await fetcher(update.url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const hash = crypto.createHash('sha256');
  const file = await fs.promises.open(target, 'w');
  let done = 0;
  try {
    for await (const chunk of response.body) {
      hash.update(chunk);
      await file.write(chunk);
      done += chunk.length;
      onProgress(Math.min(100, Math.floor((done / update.size) * 100)));
    }
  } finally {
    await file.close();
  }
  if (hash.digest('hex') !== update.sha256) {
    await fs.promises.rm(target, { force: true });
    throw new Error('The download did not match its checksum.');
  }
}

// Paths travel in environment variables, so no file name is ever parsed as code.
// The old exe stays locked until the app has exited, hence the retries.
const SWAP = `
for ($i = 0; $i -lt 120; $i++) {
  try { Move-Item -LiteralPath $env:OMNI_NEW -Destination $env:OMNI_EXE -Force -ErrorAction Stop; break }
  catch { Start-Sleep -Milliseconds 500 }
}
Start-Process -FilePath $env:OMNI_EXE`;

function swapAndRestart(downloaded, exe) {
  return new Promise((resolve, reject) => {
    // A detached PowerShell with no console never runs, so cmd's "start" launches it.
    const script = Buffer.from(SWAP, 'utf16le').toString('base64');
    const child = spawn('cmd.exe', ['/d', '/c', 'start', '""', '/min', 'powershell.exe', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', script], {
      detached: true, stdio: 'ignore', windowsHide: true, cwd: require('node:path').dirname(exe), env: { ...process.env, OMNI_NEW: downloaded, OMNI_EXE: exe }
    });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

module.exports = { isNewer, findUpdate, download, swapAndRestart };
