// Which release file each kind of install updates itself with: npm test
const { app } = require('electron');
const os = require('node:os');
const path = require('node:path');
const { installTarget, findUpdate } = require('../updater');

let failed = 0;
const check = (name, value) => (value === true || (failed += 1), console.log(value === true ? 'PASS' : 'FAIL', name, value === true ? '' : JSON.stringify(value)));
const choose = (over) => installTarget({ packaged: true, platform: 'linux', arch: 'x64', execPath: '/usr/bin/x', env: {}, ...over })?.kind || null;

app.whenReady().then(async () => {
  try {
    check('a run from source is not replaced', choose({ packaged: false }) === null);
    check('only the portable exe is replaced on Windows', choose({ platform: 'win32', env: { PORTABLE_EXECUTABLE_FILE: 'C:\\a\\OmniChat.exe' } }) === 'exe' && choose({ platform: 'win32' }) === null);
    check('the deb and the AppImage are told apart', choose({ execPath: '/opt/OmniChat/omnichat' }) === 'deb'
      && choose({ execPath: path.join(os.tmpdir(), 'mount/omnichat'), env: { APPIMAGE: path.join(os.tmpdir(), 'O.AppImage'), APPDIR: path.join(os.tmpdir(), 'mount') } }) === 'appimage');
    check('another app\'s APPIMAGE is left alone', choose({ env: { APPIMAGE: '/tmp/Other.AppImage', APPDIR: '/tmp/other' } }) === null);

    const release = (assets) => async () => ({ ok: true, json: async () => ({ tag_name: 'v2.1.0', assets }) });
    const good = { name: 'OmniChat.exe', size: 5, digest: `sha256:${'a'.repeat(64)}`, browser_download_url: 'https://github.com/robloxguyscripts-jpg/OmniChat/releases/download/v2.1.0/OmniChat.exe' };
    check('the same or an older version is not offered', await findUpdate('2.1.0', release([good])) === null && await findUpdate('2.2.0', release([good])) === null);
    check('a newer one is, with its checksum', (await findUpdate('2.0.9', release([good]), 'OmniChat.exe'))?.sha256 === 'a'.repeat(64));
    for (const [what, bad] of [['a download from elsewhere', { browser_download_url: 'https://example.com/OmniChat.exe' }], ['one without a checksum', { digest: null }]]) {
      check(`${what} is refused`, await findUpdate('2.0.9', release([{ ...good, ...bad }]), 'OmniChat.exe').then(() => false, () => true));
    }
  } catch (error) {
    check(error.stack, false);
  }
  app.exit(failed ? 1 : 0);
});
