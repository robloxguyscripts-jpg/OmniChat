// The Spotify link, without touching anyone's music: npm test
const { app } = require('electron');
const { EventEmitter } = require('node:events');
const { createSpotify, parseMac, MAC_SCRIPTS } = require('../spotify');

let failed = 0;
const check = (name, value) => (value === true || (failed += 1), console.log(value === true ? 'PASS' : 'FAIL', name, value === true ? '' : JSON.stringify(value)));

app.whenReady().then(async () => {
  try {
    // Kept here because it needs no window: keys go only to their own provider.
    const { createKeys } = require('../keys');
    const os = require('node:os'), path = require('node:path'), fs = require('node:fs');
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'omni-keys-')), 'keys.json');
    const keys = createKeys({ file, seal: (k) => `s${k}`, open: (k) => k.slice(1) });
    const stand = keys.set('anthropicKey', 'secret');
    check('the Claude key goes to Anthropic and nowhere else', stand === 'omni-key:anthropicKey' && keys.headers('https://api.anthropic.com/v1/messages', { 'x-api-key': stand })['x-api-key'] === 'secret'
      && !('x-api-key' in keys.headers('https://api.openai.com/v1/responses', { 'x-api-key': stand })));
    const opened = keys.readable('https://api.openai.com/v1/responses', { 'Content-Type': ['a'], 'access-control-allow-origin': ['x'] }, 'http://app');
    check('only key providers\' answers are made readable', opened['Access-Control-Allow-Origin'][0] === 'http://app' && !opened['access-control-allow-origin'] && opened['Content-Type'][0] === 'a'
      && !keys.readable('https://example.com/', { a: ['b'] }, 'http://app')['Access-Control-Allow-Origin']);
    fs.rmSync(path.dirname(file), { recursive: true, force: true });

    const linux = await createSpotify({ platform: 'linux', exec: () => { throw new Error('asked'); } }).state();
    check('Linux is not supported and nothing is asked', linux.supported === false && linux.running === false);

    const read = parseMac('playing\tSong\tBand\t200000\t12,5\n');
    check('the macOS answer is read', read.playing && read.title === 'Song' && read.artist === 'Band' && read.duration === 200 && read.position === 12.5 || read);

    const ran = [];
    let open = '';
    const mac = createSpotify({ platform: 'darwin', exec: async (file, args) => { ran.push(args.at(-1)); return file.endsWith('pgrep') ? open : 'paused\tSong\tBand\t1000\t0'; } });
    check('a closed Spotify is left closed on macOS', !(await mac.control('next')).running && ran.length === 1 || ran);
    open = '123\n';
    const skipped = await mac.control('next');
    check('macOS controls are sent', skipped.title === 'Song' && ran.some((r) => /to next track$/.test(r)) || ran);
    ran.length = 0;
    await mac.control('quit" & do shell script "x');
    check('only known actions are sent', !ran.some((r) => /shell script/.test(r)) || ran);

    ran.length = 0;
    const jumped = await mac.control('seek', 42.7);
    check('macOS jumps within the song and no further', ran.some((r) => r.includes('set player position to 1\n')) && jumped.sought === false || ran);
    ran.length = 0;
    for (const bad of ['5" & do shell script "x', NaN, Infinity, null, undefined, {}]) await mac.control('seek', bad);
    check('a position that is not a number is never sent', !ran.some((r) => /player position to/.test(r)) || ran);

    // Covers on macOS come from Spotify's image host alone.
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(20)]);
    let address = 'https://i.scdn.co/image/abc', body = png;
    const fetched = [];
    const art = createSpotify({ platform: 'darwin', exec: async (file) => (file.endsWith('pgrep') ? '1' : address), get: async (url) => { fetched.push(url); return new Response(body); } });
    check('a cover is passed on as a picture', (await art.cover()).startsWith('data:image/png;base64,iVBORw'));
    body = Buffer.from('<svg onload=alert(1)>');
    check('anything but a picture is dropped', await art.cover() === '');
    fetched.length = 0;
    for (address of ['http://i.scdn.co/a', 'https://i.scdn.co.evil.example/a', 'https://evilscdn.co/a', 'file:///etc/passwd', '']) await art.cover();
    check('no other address is fetched', fetched.length === 0 || fetched);
    check('Linux has no covers', await createSpotify({ platform: 'linux' }).cover() === '');

    // Windows, with a stand-in for the helper.
    let helpers = 0, running = true, killed = 0;
    const start = () => {
      helpers += 1;
      const child = new EventEmitter();
      child.stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
      child.stdin = Object.assign(new EventEmitter(), { write: (line) => setImmediate(() => child.stdout.emit('data', `${JSON.stringify({ running, title: line.trim() })}\r\n`)) });
      child.kill = () => { killed += 1; };
      return child;
    };
    let listed = 'INFO: No tasks';
    const windows = createSpotify({ platform: 'win32', exec: async () => listed, start });
    check('no helper runs while Spotify is closed', !(await windows.state()).running && helpers === 0);
    listed = 'Spotify.exe  123';
    const answers = await Promise.all([windows.state(), windows.control('toggle')]);
    check('one helper answers in order', helpers === 1 && answers[0].title === 'get' && answers[1].title === 'toggle' || [helpers, answers]);
    check('Windows is sent one plain number', (await windows.control('seek', 61.234)).title === 'seek 61.2' && (await windows.control('seek', -5)).title === 'seek 0.0' && (await windows.control('seek', '1; calc')).title === 'get');
    running = false;
    await windows.state();
    check('the helper ends with Spotify', killed === 1);

    // The real thing on this computer, only looking.
    const here = createSpotify();
    const state = await here.state();
    here.stop();
    check('this computer can be asked', typeof state.running === 'boolean' && state.supported === (process.platform !== 'linux') || state);
    // On the build machine the real Spotify for macOS is installed first.
    if (process.env.SPOTIFY_APP && process.platform === 'darwin') {
      const { execFileSync, spawnSync } = require('node:child_process');
      const wrong = MAC_SCRIPTS.map((text) => spawnSync('/usr/bin/osacompile', ['-o', '/tmp/spotify-check.scpt', '-e', text], { encoding: 'utf8', timeout: 60000 })).filter((r) => r.status !== 0).map((r) => r.stderr);
      check('Spotify for macOS understands every command', wrong.length === 0 || wrong);
      execFileSync('/usr/bin/open', ['-g', '-a', 'Spotify']);
      const real = createSpotify();
      let open = { running: false };
      for (let i = 0; i < 20 && !open.running; i += 1) {
        await new Promise((r) => setTimeout(r, 1500));
        open = await real.state();
      }
      check('the open Spotify app is noticed on macOS', open.running === true || open);
      spawnSync('/usr/bin/pkill', ['-x', 'Spotify']);
      await new Promise((r) => setTimeout(r, 3000));
      check('and so is closing it', (await real.state()).running === false);
    }
    // The real Windows helper, whether or not Spotify is here.
    if (process.platform === 'win32') {
      const real = createSpotify({ exec: async () => 'Spotify.exe' });
      const began = Date.now();
      const answer = await real.state();
      real.stop();
      check('the Windows helper starts and answers', typeof answer.running === 'boolean' && Date.now() - began < 9500 || [answer, Date.now() - began]);
    }
  } catch (error) {
    check(error.stack, false);
  }
  app.exit(failed ? 1 : 0);
});
