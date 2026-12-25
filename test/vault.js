'use strict';

// Keys saved in plain text by an older version are encrypted on the first start,
// and still open on later starts. Each step is its own app run on one profile.
// OLD_ROOT runs a real older copy for the first step.
const { app, BrowserWindow } = require('electron');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(process.env.ROOT || path.join(__dirname, '..'));
const step = process.env.VAULT_STEP;
const KEY = 'test-key-0123456789';
if (process.env.VAULT_STORE) app.commandLine.appendSwitch('password-store', process.env.VAULT_STORE);

if (!step) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-vault-'));
  let failed = false;
  for (const name of ['old', 'first', 'later']) {
    const args = [...(process.platform === 'linux' ? ['--no-sandbox'] : []), __filename];
    const run = spawnSync(process.execPath, args, { env: { ...process.env, VAULT_STEP: name, VAULT_DIR: profile }, encoding: 'utf8', timeout: 90000 });
    process.stdout.write((run.stdout || '').split('\n').filter((line) => /^(PASS|FAIL|NOTE)/.test(line)).map((line) => `${line}\n`).join(''));
    if (run.status !== 0) {
      failed = true;
      console.log('FAIL step', name, run.status, (run.stderr || '').slice(-600));
    }
  }
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  app.exit(failed ? 1 : 0);
} else {
  app.setPath('userData', process.env.VAULT_DIR);
  BrowserWindow.prototype.show = function () {};
  let failed = false;
  const check = (name, value) => {
    if (value !== true) failed = true;
    console.log(value === true ? 'PASS' : 'FAIL', name, value === true ? '' : JSON.stringify(value));
  };
  app.once('browser-window-created', (_event, win) => {
    win.webContents.once('did-finish-load', async () => {
      try {
        const js = (code) => win.webContents.executeJavaScript(code);
        await new Promise((resolve) => setTimeout(resolve, 2500));
        const stored = () => js(`JSON.parse(localStorage.getItem('omnichat.settings') || '{}')`);
        const shown = () => js(`document.querySelector('#settingsBtn').click(); [document.querySelector('#settingsForm').elements.geminiKey.value, document.querySelector('#settingsForm').elements.customKey.value]`);
        if (step === 'old') {
          // One key plain (2.0 and earlier), one encrypted in the page (2.0.3).
          const { safeStorage } = require('electron');
          const older = safeStorage.isEncryptionAvailable() ? `enc:v1:${safeStorage.encryptString(`${KEY}-c`).toString('base64')}` : `${KEY}-c`;
          await js(`localStorage.setItem('omnichat.settings', JSON.stringify({ geminiKey: '${KEY}', customKey: '${older}', customBase: 'http://localhost:1/v1' }))`);
          check('old version stores the key as plain text', (await stored()).geminiKey === KEY);
        } else {
          const saved = await stored();
          check(`${step} start: the page keeps no key`, saved.geminiKey === 'omni-key:geminiKey' && saved.customKey === 'omni-key:customKey' && !JSON.stringify(saved).includes(KEY) || saved);
          check(`${step} start: the page is not given the key`, String(await shown()) === 'omni-key:geminiKey,omni-key:customKey' || await shown());
          const file = path.join(app.getPath('userData'), 'keys.json');
          const { createKeys } = require(path.join(root, 'keys.js'));
          const held = createKeys({ file });
          check(`${step} start: the keys are still there`, held.all().geminiKey === KEY && held.all().customKey === `${KEY}-c` || Object.keys(held.all()));
          const disk = fs.readFileSync(file, 'utf8');
          if (disk.includes(KEY) && process.platform === 'linux') console.log('NOTE no keyring here: the keys file holds them as they were');
          else check(`${step} start: keys are encrypted on disk`, !disk.includes(KEY));
          const sent = (url) => held.headers(url, { Authorization: 'Bearer omni-key:customKey' }).Authorization;
          check(`${step} start: a key goes only to its own address`, sent('http://localhost:1/v1/models') === `Bearer ${KEY}-c` && sent('https://example.com/v1') === undefined);
        }
        if (step === 'later') {
          // A key this computer cannot open survives saving the settings.
          await js("localStorage.setItem('omnichat.settings', JSON.stringify({ geminiKey: 'enc:v1:bm90IGEga2V5' }))");
          const reloaded = new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
          win.webContents.reload();
          await reloaded;
          await new Promise((resolve) => setTimeout(resolve, 2500));
          await js("document.querySelector('#settingsBtn').click(); document.querySelector('#settingsForm').requestSubmit()");
          check('a key that cannot be opened is not overwritten', (await stored()).geminiKey === 'enc:v1:bm90IGEga2V5' || await stored());
        }
      } catch (error) {
        check(error.message, false);
      }
      // A normal quit, so the profile is written as it is for a user.
      process.exitCode = failed ? 1 : 0;
      app.on('will-quit', (event) => { event.preventDefault(); setTimeout(() => app.exit(failed ? 1 : 0), 1500); });
      app.quit();
    });
  });
  require(path.join(process.env.VAULT_STEP === 'old' && process.env.OLD_ROOT ? path.resolve(process.env.OLD_ROOT) : root, 'main.js'));
}
