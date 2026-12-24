// Starts a packaged OmniChat, checks that its window loaded, and saves a screenshot.
//   node test/launch.js <executable> <screenshot.png> [extra args]
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const [executable, shot, ...extra] = process.argv.slice(2);
const PORT = 9333;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const version = require('../package.json').version;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'omnichat-launch-'));

let output = '';
const child = spawn(path.resolve(executable), [`--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, ...extra], { detached: process.platform !== 'win32' });
child.stdout.on('data', (d) => { output += d; });
child.stderr.on('data', (d) => { output += d; });
child.on('error', (error) => { output += error.message; });

function stop() {
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/t', '/f']);
    else process.kill(-child.pid, 'SIGKILL');
  } catch { /* already gone */ }
}

async function main() {
  let page;
  for (let i = 0; i < 90 && !page; i += 1) {
    await wait(1000);
    const targets = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).catch(() => []);
    page = targets.find((t) => t.type === 'page' && t.url.startsWith('http://127.0.0.1:47615'));
  }
  if (!page) throw new Error('the app window never appeared');

  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const waiting = new Map();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    waiting.get(message.id)?.(message.result);
  };
  const send = (method, params = {}) => new Promise((resolve) => {
    waiting.set(++id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });

  await wait(5000);
  const { result } = await send('Runtime.evaluate', {
    awaitPromise: true,
    returnByValue: true,
    expression: `(async () => ({ model: document.querySelector('#modelName').textContent, version: await window.omni.version(), platform: window.omni.platform, visible: document.visibilityState }))()`
  });
  const { data } = await send('Page.captureScreenshot');
  fs.writeFileSync(shot, Buffer.from(data, 'base64'));
  console.log('loaded', JSON.stringify(result.value));
  if (!result.value.model || result.value.version !== version) throw new Error('the interface did not start correctly');
  console.log('PASS launch');
}

const deadline = setTimeout(() => { console.log('FAIL launch: timed out\n' + output); stop(); process.exit(1); }, 150000);
main()
  .then(() => 0, (error) => { console.log(`FAIL launch: ${error.message}\n${output.slice(-3000)}`); return 1; })
  .then((code) => { clearTimeout(deadline); stop(); setTimeout(() => process.exit(code), 1000); });
