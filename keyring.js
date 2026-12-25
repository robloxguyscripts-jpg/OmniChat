'use strict';

// Linux only: without a system keyring, API keys cannot be encrypted. This
// works out which one suits the desktop and how to install it.
const fs = require('node:fs');
const path = require('node:path');

// The desktops Chromium picks a keyring for by itself. Any other gets none,
// even with one installed, unless it is told which to use.
function desktop(env) {
  const name = `${env.XDG_CURRENT_DESKTOP || ''}:${env.DESKTOP_SESSION || ''}`;
  if (/kde|plasma/i.test(name)) return 'kde';
  return /gnome|unity|xfce|cinnamon|deepin|pantheon|ukui/i.test(name) ? 'gnome' : 'other';
}

const MANAGERS = [
  { bin: 'apt-get', install: ['install', '-y'], gnome: ['gnome-keyring'], kde: ['kwalletmanager'] },
  { bin: 'dnf', install: ['install', '-y'], gnome: ['gnome-keyring'], kde: ['kwalletmanager5'] },
  { bin: 'pacman', install: ['-S', '--needed', '--noconfirm'], gnome: ['gnome-keyring'], kde: ['kwallet', 'kwalletmanager'] },
  { bin: 'zypper', install: ['install', '-y'], gnome: ['gnome-keyring'], kde: ['kwalletmanager'] }
];

const onPath = (env) => (bin) => String(env.PATH || '').split(':')
  .map((dir) => path.posix.join(dir, bin)).find((file) => fs.existsSync(file)) || '';

// What to tell the user, and what to run if they ask the app to do it.
function plan(env, find = onPath(env)) {
  const kind = desktop(env);
  const wallet = kind === 'kde' ? 'kde' : 'gnome';
  const manager = MANAGERS.find((m) => find(m.bin));
  const args = manager ? [...manager.install, ...manager[wallet]] : [];
  return {
    desktop: kind,
    wallet: kind === 'kde' ? 'KWallet' : 'GNOME Keyring',
    command: manager ? `sudo ${manager.bin} ${args.join(' ')}` : '',
    // The system asks for the password itself; OmniChat never sees it.
    run: manager && find('pkexec') ? [find('pkexec'), find(manager.bin), ...args] : null
  };
}

module.exports = { desktop, plan };
