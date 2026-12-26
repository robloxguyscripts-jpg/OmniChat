// Updates an installed, packaged OmniChat through its own Update button, then
// checks that the new build replaced it and started again.
//   node test/update.js <exe|mac|appimage|deb> <installed path> <release file>
// Only the GitHub requests are faked, from inside the running app.
const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const [kind, installed, release] = process.argv.slice(2);
const APP = path.resolve(installed);
const FILE = path.resolve(release);
const PAGE = 9333;
const NODE = 9334;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'omnichat-update-test-'));
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const executable = kind === 'mac' ? path.join(APP, 'Contents/MacOS/OmniChat') : APP;

// Something only the old install has or lacks, so the swap can be seen.
const marker = { mac: path.join(APP, 'Contents/Resources/old-build'), deb: '/opt/OmniChat/LICENSE.electron.txt' }[kind];
if (kind === 'mac') fs.writeFileSync(marker, 'old');
if (kind === 'deb') execFileSync('sudo', ['rm', marker]);
if (kind === 'appimage') fs.appendFileSync(APP, 'old build');
const before = fs.statSync(APP).mtimeMs;

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const waiting = new Map();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    waiting.get(message.id)?.(message.result);
  };
  const evaluate = async (expression) => {
    const reply = new Promise((resolve) => waiting.set(++id, resolve));
    socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    const result = await reply;
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || 'evaluation failed');
    return result.result.value;
  };
  evaluate.close = () => socket.close();
  return evaluate;
}

async function target(port, match) {
  for (let i = 0; i < 90; i += 1) {
    const list = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(2000) }).then((r) => r.json()).catch(() => []);
    const found = list.find(match);
    if (found) return found;
    await wait(1000);
  }
  throw new Error(`nothing answered on port ${port}`);
}

const appPage = (t) => t.type === 'page' && t.url.startsWith('http://127.0.0.1:47615');
// The old window is gone when its port is silent, or answers with another one:
// a new build can be up again before the silence is noticed.
const gone = (window) => fetch(`http://127.0.0.1:${PAGE}/json`, { signal: AbortSignal.timeout(2000) })
  .then((r) => r.json()).then((list) => !list.some((t) => t.id === window), () => true);

async function main() {
  spawn(executable, [`--remote-debugging-port=${PAGE}`, `--inspect=${NODE}`, `--user-data-dir=${profile}`], { detached: true, stdio: 'ignore' }).unref();
  const window = await target(PAGE, appPage);
  const page = await connect(window.webSocketDebuggerUrl);
  const node = await connect((await target(NODE, () => true)).webSocketDebuggerUrl);
  await wait(5000);

  const name = path.basename(FILE);
  const fake = {
    tag_name: 'v99.0.0',
    assets: [{ name, size: fs.statSync(FILE).size, digest: `sha256:${sha(FILE)}`, browser_download_url: `https://github.com/robloxguyscripts-jpg/OmniChat/releases/download/v99.0.0/${name}` }]
  };
  await node(`(() => {
    const require = process.mainModule.require.bind(process.mainModule);
    const fs = require('node:fs');
    const { Readable } = require('node:stream');
    require('electron').net.fetch = async (url) => String(url).includes('api.github.com')
      ? new Response(${JSON.stringify(JSON.stringify(fake))})
      : new Response(Readable.toWeb(fs.createReadStream(${JSON.stringify(FILE)})));
    return true;
  })()`);

  // An attached debugger would keep the old process from exiting.
  node.close();

  // Keys as an older version would have left them. The second goes to a server
  // of our own, to show afterwards that the real key is still sent.
  let got = '';
  const server = require('node:http').createServer((req, res) => {
    if (req.method !== 'OPTIONS') got = req.headers.authorization || '';
    res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Content-Type': 'application/json' }).end('{"data":[]}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  server.unref();
  const base = `http://127.0.0.1:${server.address().port}/v1`;
  await page(`localStorage.setItem('omnichat.settings', JSON.stringify({ geminiKey: 'test-key-update', customKey: 'test-key-update-c', customBase: '${base}' }))`);
  const first = await page('performance.timeOrigin');
  await page(`document.querySelector('#updateBtn').click()`);
  console.log('clicked Update');

  for (let i = 0; i < 240 && !(await gone(window.id)); i += 1) await wait(500);
  if (!(await gone(window.id))) throw new Error(`the old app never quit: ${await page('document.body.innerText.slice(-400)')}`);
  console.log('PASS old app quit');

  if (kind === 'exe') {
    // The portable exe restarts without our flags, so look for its process.
    for (let i = 0; i < 90; i += 1) {
      await wait(1000);
      const running = execFileSync('tasklist', ['/fi', 'imagename eq OmniChat.exe']).toString().includes('OmniChat.exe');
      if (running && !fs.existsSync(`${APP}.update`) && fs.statSync(APP).mtimeMs !== before) {
        if (sha(APP) !== sha(FILE)) throw new Error('the exe does not match the release');
        console.log('PASS replaced and restarted');
        return;
      }
    }
    throw new Error('the new exe did not start');
  }

  console.log('waiting for the new window');
  const again = await connect((await target(PAGE, appPage)).webSocketDebuggerUrl);
  console.log('connected to the new window');
  await wait(3000);
  if (await again('performance.timeOrigin') === first) throw new Error('this is still the old window');
  console.log('PASS restarted', await again('window.omni.version()'));
  if (kind === 'mac' && fs.existsSync(marker)) throw new Error('the old bundle is still installed');
  if (kind === 'deb' && !fs.existsSync(marker)) throw new Error('the package was not reinstalled');
  if (kind === 'appimage' && sha(APP) !== sha(FILE)) throw new Error('the AppImage does not match the release');
  const leftovers = fs.readdirSync(path.dirname(APP)).filter((f) => /\.(update|previous)$|^\.omnichat-update-/.test(f));
  if (leftovers.length) throw new Error(`left behind: ${leftovers}`);
  console.log('PASS replaced');
  const saved = await again(`JSON.parse(localStorage.getItem('omnichat.settings')).geminiKey`);
  if (saved !== 'omni-key:geminiKey') throw new Error(`the page still holds the key, or lost it: ${saved.slice(0, 20)}`);
  console.log('PASS key moved out of the page');
  await again(`fetch('${base}/models', { headers: { Authorization: 'Bearer omni-key:customKey' } }).then((r) => r.status)`);
  if (got !== 'Bearer test-key-update-c') throw new Error('the key was lost in the update');
  console.log('PASS key kept through the update');
}

// What is running and listening, for when the new build does not show up.
function report() {
  if (process.platform !== 'linux') return;
  try {
    console.log(execFileSync('sh', ['-c', 'ps -eo pid,ppid,stat,args | grep -i [o]mnichat | cut -c1-220; ss -ltnp | grep -E "9333|9334|47615"; true']).toString());
  } catch (error) {
    console.log(error.message);
  }
}

function stop() {
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/im', 'OmniChat.exe', '/t', '/f'], { stdio: 'ignore' });
    else execFileSync('pkill', ['-9', '-f', profile], { stdio: 'ignore' });
  } catch { /* already gone */ }
}

const deadline = setTimeout(() => { console.log('FAIL update: timed out'); report(); stop(); process.exit(1); }, 420000);
main()
  .then(() => 0, (error) => { console.log(`FAIL update: ${error.message}`); report(); return 1; })
  .then((code) => { clearTimeout(deadline); stop(); process.exit(code); });
