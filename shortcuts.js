'use strict';

// Shortcuts to this copy of the app, rewritten on every start so they follow
// an update or a newer copy that was downloaded by hand.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const NAME = 'OmniChat';

// Run from source, and copies that will not be there later, get no shortcut.
function appPath({ packaged, platform, execPath, env }) {
  if (!packaged) return null;
  if (platform === 'win32') return env.PORTABLE_EXECUTABLE_FILE || null;
  if (platform === 'darwin') {
    const bundle = path.posix.resolve(execPath, '../../..');
    const temporary = bundle.includes('/AppTranslocation/') || bundle.startsWith('/Volumes/');
    return bundle.endsWith('.app') && !temporary ? bundle : null;
  }
  if (env.APPIMAGE && env.APPDIR && execPath.startsWith(env.APPDIR)) return env.APPIMAGE;
  return execPath.startsWith('/opt/OmniChat/') ? execPath : null;
}

function windows(target, { desktop, appData, shell }) {
  const made = [];
  for (const folder of [desktop, path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs')]) {
    const link = path.join(folder, `${NAME}.lnk`);
    const details = { target, cwd: path.dirname(target), description: NAME, icon: target, iconIndex: 0 };
    if (shell.writeShortcutLink(link, fs.existsSync(link) ? 'replace' : 'create', details)) made.push(link);
  }
  return made;
}

function mac(target, { desktop }) {
  const link = path.join(desktop, NAME);
  const current = fs.lstatSync(link, { throwIfNoEntry: false });
  // A real file or folder of that name belongs to the user.
  if (current && !current.isSymbolicLink()) return [];
  if (current && fs.readlinkSync(link) === target) return [link];
  if (current) fs.unlinkSync(link);
  fs.symlinkSync(target, link);
  return [link];
}

// Quoting for the Exec key of a .desktop file.
const quote = (value) => `"${value.replace(/["`$\\]/g, '\\$&')}"`.replace(/\\/g, '\\\\').replace(/%/g, '%%');

function linux(target, { desktop, home, userData, icon, env }) {
  const picture = path.join(userData, 'icon.png');
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(picture, fs.readFileSync(icon));
  const entry = `[Desktop Entry]
Type=Application
Name=${NAME}
Exec=${quote(target)} %U
Icon=${picture}
Terminal=false
Categories=Utility;
StartupWMClass=omnichat
`;
  const made = [];
  // The deb package already adds itself to the application menu.
  if (!target.startsWith('/opt/OmniChat/')) {
    const menu = path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'applications');
    fs.mkdirSync(menu, { recursive: true });
    made.push(path.join(menu, 'omnichat.desktop'));
  }
  if (desktop !== home && fs.existsSync(desktop)) made.push(path.join(desktop, 'omnichat.desktop'));
  for (const file of made) {
    fs.writeFileSync(file, entry);
    fs.chmodSync(file, 0o755);
    // GNOME only launches desktop icons marked as trusted.
    execFile('gio', ['set', file, 'metadata::trusted', 'true'], () => {});
  }
  return made;
}

// Returns the shortcuts that now point at this copy.
function sync(options) {
  const target = appPath(options);
  if (!target) return [];
  const make = { win32: windows, darwin: mac, linux }[options.platform];
  return make ? make(target, options) : [];
}

module.exports = { appPath, quote, sync };
