// Windows only, for CI: with OmniChat already running, launching the portable exe
// again must hand over at once instead of unpacking.
//   node test/instant.js <portable exe>
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const exe = path.resolve(process.argv[2]);
const note = path.join(process.env.APPDATA, 'omnichat', `running-${require('../package.json').version}.txt`);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const stop = () => {
  try { execFileSync('taskkill', ['/im', 'OmniChat.exe', '/t', '/f'], { stdio: 'ignore' }); } catch { /* gone */ }
};

async function main() {
  stop();
  fs.rmSync(note, { force: true });
  spawn(exe, [], { detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 180 && !fs.existsSync(note); i += 1) await wait(1000);
  if (!fs.existsSync(note)) throw new Error('the first copy never started');
  await wait(8000);
  const began = Date.now();
  const second = spawn(exe, [], { stdio: 'ignore' });
  await new Promise((resolve, reject) => {
    second.once('exit', resolve);
    setTimeout(() => reject(new Error('the second launch did not hand over')), 60000);
  });
  const took = Date.now() - began;
  console.log(`second launch handed over in ${took} ms`);
  if (took > 6000) throw new Error('it unpacked again');
  if (!execFileSync('tasklist', ['/fi', 'imagename eq OmniChat.exe']).toString().includes('OmniChat.exe')) throw new Error('the running copy is gone');
  console.log('PASS instant open');
}

main().then(() => { stop(); process.exit(0); }, (error) => { console.log(`FAIL instant open: ${error.message}`); stop(); process.exit(1); });
