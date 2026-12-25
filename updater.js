'use strict';

// Self-update: download the latest release for this kind of install, check its
// SHA-256 against the one GitHub lists, swap the files and start the new build.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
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

// Which file this copy of the app can replace, or null when it has to be done by hand.
function installTarget({ packaged, platform, arch, execPath, env }) {
  if (!packaged) return null;
  if (platform === 'win32') {
    // Only the portable exe knows which file to replace.
    const file = env.PORTABLE_EXECUTABLE_FILE;
    return file ? { kind: 'exe', asset: 'OmniChat.exe', path: file } : null;
  }
  if (platform === 'darwin' && arch === 'arm64') {
    const bundle = path.resolve(execPath, '../../..');
    // A translocated or disk-image copy is read-only, so it fails the write check.
    if (!bundle.endsWith('.app') || bundle.includes('/AppTranslocation/') || !writable(path.dirname(bundle))) return null;
    return { kind: 'mac', asset: 'OmniChat-mac-arm64.zip', path: bundle };
  }
  if (platform === 'linux' && arch === 'x64') {
    if (execPath.startsWith('/opt/OmniChat/')) return { kind: 'deb', asset: 'OmniChat-linux-amd64.deb', path: execPath };
    // APPIMAGE may be inherited from some other app, so APPDIR must hold this one.
    if (env.APPIMAGE && env.APPDIR && execPath.startsWith(env.APPDIR) && writable(path.dirname(env.APPIMAGE))) {
      return { kind: 'appimage', asset: 'OmniChat-linux-x86_64.AppImage', path: env.APPIMAGE };
    }
  }
  return null;
}

function writable(folder) {
  try {
    fs.accessSync(folder, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

async function findUpdate(current, fetcher, assetName) {
  const response = await fetcher(LATEST, { cache: 'no-store' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const release = await response.json();
  if (!isNewer(release.tag_name, current)) return null;
  if (!assetName) return { version: release.tag_name };
  const asset = release.assets?.find((a) => a.name === assetName);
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

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'ignore' });
    child.once('error', reject);
    child.once('close', (code) => (code === 0 ? resolve() : reject(new Error(`${path.basename(command)} failed (${code})`))));
  });
}

function detach(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', ...options });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

// Paths travel in environment variables and arguments, so no file name is ever
// parsed as code. The old exe stays locked until the app exits, hence the retries.
const SWAP_WINDOWS = `
for ($i = 0; $i -lt 120; $i++) {
  try { Move-Item -LiteralPath $env:OMNI_NEW -Destination $env:OMNI_EXE -Force -ErrorAction Stop; break }
  catch { Start-Sleep -Milliseconds 500 }
}
Start-Process -FilePath $env:OMNI_EXE`;

// The new copy must not start while this one still holds the single-instance lock.
const WAIT = `
n=0
while kill -0 "$OMNI_PID" 2>/dev/null; do
  n=$((n+1)); [ "$n" -gt 240 ] && exit 1
  sleep 0.25
done`;

const SWAP_MAC = `${WAIT}
old="$OMNI_TARGET.previous"
rm -rf "$old"
if mv "$OMNI_TARGET" "$old"; then
  if mv "$OMNI_NEW" "$OMNI_TARGET"; then rm -rf "$old"; else mv "$old" "$OMNI_TARGET"; fi
fi
rm -rf "$OMNI_STAGE"
exec /usr/bin/open -n "$OMNI_TARGET" --args "$@"`;

// Whatever this app had open (its sockets, the AppImage's keep-alive pipe) is
// inherited by the restart script and would be held by the new copy. Only bash
// can close descriptors above 9.
const CLOSE_INHERITED = `
if [ -n "$BASH_VERSION" ]; then
  for fd in /proc/$$/fd/*; do
    fd=\${fd##*/}
    [ "$fd" -gt 2 ] && eval "exec $fd>&-"
  done 2>/dev/null
fi`;

const RESTART_LINUX = `${CLOSE_INHERITED}${WAIT}
exec "$OMNI_TARGET" "$@"`;

function restart(script, env, args) {
  const clean = { ...process.env, OMNI_PID: String(process.pid), ...env };
  // These describe the running AppImage; the next one sets its own.
  for (const name of ['APPIMAGE', 'APPDIR', 'ARGV0', 'OWD']) delete clean[name];
  return detach(fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh', ['-c', script, 'omnichat-update', ...args], { env: clean, cwd: os.homedir() });
}

async function installExe(update, target, fetcher, onProgress) {
  const downloaded = `${target.path}.update`;
  await download(update, downloaded, fetcher, onProgress);
  // A detached PowerShell with no console never runs, so cmd's "start" launches it.
  const script = Buffer.from(SWAP_WINDOWS, 'utf16le').toString('base64');
  await detach('cmd.exe', ['/d', '/c', 'start', '""', '/min', 'powershell.exe', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', script], {
    windowsHide: true, cwd: path.dirname(target.path), env: { ...process.env, OMNI_NEW: downloaded, OMNI_EXE: target.path }
  });
}

async function installMac(update, target, fetcher, onProgress, args) {
  // Staged beside the app, so the final move stays on one volume.
  const stage = await fs.promises.mkdtemp(path.join(path.dirname(target.path), '.omnichat-update-'));
  try {
    const zip = path.join(stage, target.asset);
    await download(update, zip, fetcher, onProgress);
    await run('/usr/bin/ditto', ['-x', '-k', zip, stage]);
    const fresh = path.join(stage, 'OmniChat.app');
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', fresh]);
    await restart(SWAP_MAC, { OMNI_NEW: fresh, OMNI_TARGET: target.path, OMNI_STAGE: stage }, args);
  } catch (error) {
    await fs.promises.rm(stage, { recursive: true, force: true });
    throw error;
  }
}

async function installAppImage(update, target, fetcher, onProgress, args) {
  const downloaded = `${target.path}.update`;
  await download(update, downloaded, fetcher, onProgress);
  await fs.promises.chmod(downloaded, 0o755);
  // Linux lets a running file be replaced, so any failure shows before we quit.
  await fs.promises.rename(downloaded, target.path);
  await restart(RESTART_LINUX, { OMNI_TARGET: target.path }, args);
}

async function installDeb(update, target, fetcher, onProgress, args) {
  const stage = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'omnichat-update-'));
  try {
    const deb = path.join(stage, target.asset);
    await download(update, deb, fetcher, onProgress);
    // The package lives in /opt, so the desktop asks for the password here.
    await run('pkexec', ['dpkg', '-i', deb]).catch(() => {
      throw new Error('The package was not installed. Administrator approval is needed.');
    });
  } finally {
    await fs.promises.rm(stage, { recursive: true, force: true });
  }
  await restart(RESTART_LINUX, { OMNI_TARGET: target.path }, args);
}

const INSTALLERS = { exe: installExe, mac: installMac, appimage: installAppImage, deb: installDeb };

// Resolves once the new build is in place or queued; the caller then quits.
function install(update, target, fetcher, onProgress, args = []) {
  return INSTALLERS[target.kind](update, target, fetcher, onProgress, args);
}

module.exports = { isNewer, installTarget, findUpdate, download, install };
