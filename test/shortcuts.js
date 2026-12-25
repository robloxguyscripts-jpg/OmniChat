'use strict';

// Shortcuts are made, then repointed at a newer copy, in a throwaway folder.
const { app, shell } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const shortcuts = require('../shortcuts');

let failed = false;
function check(name, ok) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  if (!ok) failed = true;
}

app.whenReady().then(() => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'omni-shortcut-')));
  try {
    const folder = (name) => {
      const made = path.join(root, name);
      fs.mkdirSync(made, { recursive: true });
      return made;
    };
    const base = {
      packaged: true, version: '2.0.0', platform: process.platform, desktop: folder('Desktop'), home: folder('home'),
      appData: folder('appData'), userData: folder('userData'), icon: path.join(__dirname, '../assets/icon.png'), shell
    };
    if (process.platform === 'win32') folder('appData/Microsoft/Windows/Start Menu/Programs');

    // What a packaged copy at each place looks like to the app.
    const copy = (version) => {
      if (process.platform === 'win32') {
        const exe = path.join(folder(version), 'OmniChat.exe');
        fs.writeFileSync(exe, 'x');
        return { target: exe, execPath: exe, env: { PORTABLE_EXECUTABLE_FILE: exe } };
      }
      if (process.platform === 'darwin') {
        const bundle = folder(`${version}/OmniChat.app`);
        return { target: bundle, execPath: path.join(bundle, 'Contents/MacOS/OmniChat'), env: {} };
      }
      const image = path.join(folder(version), 'Omni Chat $1.AppImage');
      return { target: image, execPath: '/tmp/.mount_x/omnichat', env: { APPIMAGE: image, APPDIR: '/tmp/.mount_x' } };
    };
    const points = (file, target) => {
      if (process.platform === 'win32') return shell.readShortcutLink(file).target.toLowerCase() === target.toLowerCase();
      if (process.platform === 'darwin') return fs.readlinkSync(file) === target;
      return fs.readFileSync(file, 'utf8').includes(`Exec=${shortcuts.quote(target)} %U`);
    };
    const expected = process.platform === 'darwin' ? 1 : 2;

    for (const version of ['old', 'new']) {
      const { target, ...where } = copy(version);
      const made = shortcuts.sync({ ...base, ...where });
      check(`${version} copy: ${expected} shortcut(s) point at it`, made.length === expected && made.every((file) => points(file, target)));
    }
    if (process.platform === 'win32') {
      const newest = path.join(root, 'new', 'OmniChat.exe');
      const older = copy('older');
      const left = shortcuts.sync({ ...base, execPath: older.execPath, env: older.env, version: '1.9.0' });
      const kept = shell.readShortcutLink(path.join(base.desktop, 'OmniChat.lnk')).target;
      check('an older copy leaves the newer shortcut alone', left.length === 0 && kept.toLowerCase() === newest.toLowerCase());
      fs.rmSync(newest);
      check('it takes over once the newer copy is gone', shortcuts.sync({ ...base, execPath: older.execPath, env: older.env, version: '1.9.0' }).length === 2);
    }
    check('source runs get no shortcut', shortcuts.sync({ ...base, ...copy('src'), packaged: false }).length === 0);
    check('Exec path is quoted', shortcuts.quote('/a b/$x%') === '"/a b/\\\\$x%%"');
  } catch (error) {
    check(error.stack, false);
  }
  fs.rmSync(root, { recursive: true, force: true });
  app.exit(failed ? 1 : 0);
});
