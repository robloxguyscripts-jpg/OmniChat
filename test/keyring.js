'use strict';

// The keyring prompt: nothing on a computer that can encrypt keys, help on a
// Linux computer that cannot. KEYRING=none or KEYRING=present says which the
// real computer should be; without it the real result is only reported.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(process.env.ROOT || path.join(__dirname, '..'));
if (process.env.VAULT_STORE) app.commandLine.appendSwitch('password-store', process.env.VAULT_STORE);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-keyring-'));
app.setPath('userData', profile);
BrowserWindow.prototype.show = function () {};
BrowserWindow.prototype.maximize = function () {};

let failed = false;
const check = (name, value) => {
  if (value !== true) failed = true;
  console.log(value === true ? 'PASS' : 'FAIL', name, value === true ? '' : JSON.stringify(value));
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

app.once('browser-window-created', (_event, win) => {
  win.webContents.once('did-finish-load', async () => {
    try {
      const js = (code) => win.webContents.executeJavaScript(`(async()=>{const $=(s)=>document.querySelector(s);${code}})()`);
      const shown = () => js("return $('#keyringOverlay').classList.contains('open')");
      const reload = async () => {
        const loaded = new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
        win.webContents.reload();
        await loaded;
        await wait(2500);
      };
      await wait(2500);

      const real = await shown();
      if (process.env.KEYRING === 'none') check('a computer without a keyring gets the prompt', real === true);
      else if (process.env.KEYRING === 'present' || process.platform !== 'linux') check('a computer with a keyring gets no prompt', real === false);
      else console.log('NOTE prompt shown here:', real);

      const { desktop, plan } = require(path.join(root, 'keyring.js'));
      check('the desktop is recognised', desktop({ XDG_CURRENT_DESKTOP: 'KDE' }) === 'kde' && desktop({ XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }) === 'gnome'
        && desktop({ XDG_CURRENT_DESKTOP: 'XFCE' }) === 'gnome' && desktop({ XDG_CURRENT_DESKTOP: 'i3' }) === 'other' && desktop({}) === 'other');
      const has = (...bins) => (bin) => (bins.includes(bin) ? `/usr/bin/${bin}` : '');
      const kde = plan({ XDG_CURRENT_DESKTOP: 'KDE' }, has('dnf', 'pkexec'));
      check('KDE is offered KWallet', kde.command === 'sudo dnf install -y kwalletmanager5' && kde.run[0] === '/usr/bin/pkexec');
      const other = plan({ XDG_CURRENT_DESKTOP: 'i3' }, has('apt-get'));
      check('without pkexec there are only directions', other.command === 'sudo apt-get install -y gnome-keyring' && other.run === null);
      check('an unknown system gets no command', plan({}, has()).command === '');

      // The prompt itself, with a stand-in answer so that any system can show it.
      const keyring = require(path.join(root, 'keyring.js'));
      const vault = require(path.join(root, 'vault.js'));
      keyring.plan = () => ({ desktop: 'kde', wallet: 'KWallet', command: 'sudo apt-get install -y kwalletmanager', run: null });
      vault.status = () => keyring.plan();
      await js("localStorage.removeItem('omnichat.prefs')");
      await reload();
      check('the prompt shows the command for the desktop', await js("return $('#keyringOverlay').classList.contains('open') && $('#keyringCommand').textContent === 'sudo apt-get install -y kwalletmanager' && $('#keyringText').textContent.includes('KWallet')") === true);
      check('no install button where the app cannot install', await js("return $('#keyringInstall').hidden") === true);
      await js("$('#keyringNever').click()");
      await reload();
      check("\"Don't ask again\" is remembered", await shown() === false);
    } catch (error) {
      check(error.message, false);
    }
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 }); } catch { /* still in use; the system clears it */ }
    app.exit(failed ? 1 : 0);
  });
});
require(path.join(root, 'main.js'));
