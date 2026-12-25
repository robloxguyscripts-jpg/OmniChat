// Local models on a computer without Ollama, clicked through like a user: Set
// up, download a small model, get a reply, and the server ends with the app.
// The setup is a large real download, so it runs only with OMNI_OWN_OLLAMA=1.
const { app, BrowserWindow, net } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const root = process.env.ROOT ? path.resolve(process.env.ROOT) : path.join(__dirname, '..');
if (process.env.OMNI_OWN_OLLAMA !== '1') {
  console.log('SKIP local model setup (set OMNI_OWN_OLLAMA=1 to run it)');
  app.exit(0);
}
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'omnichat-local-'));
app.setPath('userData', path.join(temp, 'ud'));
process.env.OLLAMA_MODELS = path.join(temp, 'models');
BrowserWindow.prototype.show = function () {};
// GitHub's machines share an address, so their listing request carries a token.
const plain = net.fetch.bind(net);
net.fetch = (url, options) => plain(url, process.env.GH_TOKEN && url.startsWith('https://api.github.com/')
  ? { ...options, headers: { ...options.headers, Authorization: `Bearer ${process.env.GH_TOKEN}` } }
  : options);

const alive = () => fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(1500) }).then((r) => r.ok, () => false);

async function inPage() {
  const $ = (selector) => document.querySelector(selector);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (test, seconds) => {
    for (let i = 0; i < seconds && !test(); i += 1) await wait(1000);
    return !!test();
  };
  const results = [];
  const check = (name, value) => results.push([name, value === true || $('#toast').textContent || $('#ollamaList').innerText.slice(0, 300)]);
  $('#modelPill').click();
  await wait(500);
  $('#modelMenu [data-ollama]').click();
  check('Set up is offered', await until(() => $('#ollamaList [data-setup]'), 30));
  $('#ollamaList [data-setup]')?.click();
  check('Ollama is downloaded, checked and started', await until(() => !$('#ollamaList .setup'), 1200));
  const name = 'smollm:135m';
  $('#ollamaInput').value = name;
  $('#ollamaInput').dispatchEvent(new Event('input'));
  const button = () => $(`#ollamaList [data-model="${name}"]`);
  button()?.click();
  check('a model downloads', await until(() => button()?.classList.contains('done'), 300));
  button()?.click();
  await wait(500);
  check('and is selected', $('#modelName').textContent.includes('smollm'));
  $('#input').value = 'Say hello in one short sentence.';
  $('#input').dispatchEvent(new Event('input'));
  $('#sendBtn').click();
  await wait(2000);
  await until(() => !$('#sendBtn').classList.contains('stop'), 240);
  const reply = [...document.querySelectorAll('.message.assistant')].at(-1);
  results.push(['it replies in the chat', (!!reply?.querySelector('.markdown')?.textContent.trim() && !reply.querySelector('.error-card')) || reply?.innerText || 'no reply']);
  return results;
}

let failed = 0;
app.on('browser-window-created', (_e, win) => {
  win.webContents.once('did-finish-load', async () => {
    try {
      if (await alive()) throw new Error('something already answers on the Ollama port');
      for (const [name, value] of await win.webContents.executeJavaScript(`(${inPage})()`)) {
        if (value !== true) failed += 1;
        console.log(value === true ? 'PASS' : 'FAIL', `local: ${name}`, value === true ? '' : JSON.stringify(value));
      }
    } catch (error) {
      failed += 1;
      console.log('HARNESS FAIL', error.message);
    }
    app.quit(); // the normal way out, so that the server is ended too
  });
});
app.on('will-quit', (event) => {
  event.preventDefault();
  // main.js stops the server on this same event; give it a moment to end.
  setTimeout(async () => {
    const still = await alive();
    console.log(still ? 'FAIL' : 'PASS', 'local: the server ends with the app');
    app.exit(failed || still ? 1 : 0);
  }, 4000);
});
setTimeout(() => { console.log('HARNESS FAIL timed out'); app.exit(1); }, 1800000);
require(path.join(root, 'main.js'));
