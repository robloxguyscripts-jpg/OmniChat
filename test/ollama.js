// A real Ollama server, asked from the app's own page, so that the address, the
// browser rules and the reply format are all checked. Needs a pulled model;
// without a server it is skipped unless OMNI_OLLAMA=1.
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const root = process.env.ROOT ? path.resolve(process.env.ROOT) : path.join(__dirname, '..');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'omnichat-ollama-')));
BrowserWindow.prototype.show = function () {};

async function inPage() {
  const { loadOllama, listModels, streamChat } = await import('/src/providers.js');
  const { DEFAULT_SETTINGS } = await import('/src/store.js');
  const found = await loadOllama(DEFAULT_SETTINGS.ollamaUrl);
  if (!found.running) return null;
  const results = [['the model is listed', found.models.length > 0 || 'no models']];
  // Download through the library window, as a user would.
  const $ = (selector) => document.querySelector(selector);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const name = 'smollm:135m';
  $('#modelPill').click();
  await wait(500);
  $('#modelMenu [data-ollama]').click();
  await wait(500);
  $('#ollamaInput').value = name;
  $('#ollamaInput').dispatchEvent(new Event('input'));
  await wait(3000);
  const button = () => $(`#ollamaList [data-model="${name}"]`);
  button()?.click();
  for (let i = 0; i < 150 && !button()?.classList.contains('done'); i += 1) await wait(1000);
  results.push(['a model downloads from the library window', button()?.classList.contains('done') || $('#toast').textContent || 'no button']);
  $('#ollamaClose').click();
  const entry = listModels(DEFAULT_SETTINGS).find((m) => m.provider === 'ollama');
  if (!entry) return results;
  const tools = [{ name: 'web_search', description: 'Search the web', parameters: { type: 'object', properties: { query: { type: 'string' } } } },
    // Shaped as MCP servers describe theirs, which a real Ollama has to accept.
    { name: 'files__edit', description: 'Edit a file', parameters: { type: 'object', properties: { path: { type: 'string', title: 'Path' }, mode: { type: 'string', enum: ['a', 'b'], default: 'a' }, edits: { type: 'array', items: { type: 'object', properties: { from: { type: 'string' } }, required: ['from'], additionalProperties: false } }, limit: { anyOf: [{ type: 'integer' }, { type: 'null' }] }, tags: { type: ['string', 'null'] } } } }];
  for (const [name, list] of [['answers', undefined], ['answers when tools are offered', tools]]) {
    let text = '';
    try {
      await streamChat({ entry, settings: DEFAULT_SETTINGS, tools: list, messages: [{ role: 'user', content: 'Say hello in one short sentence.' }], signal: new AbortController().signal, onText: (t) => { text += t; } });
      results.push([name, text.trim().length > 0 || 'empty reply']);
    } catch (error) {
      results.push([name, error.message]);
    }
  }
  return results;
}

app.on('browser-window-created', (_e, win) => {
  win.webContents.once('did-finish-load', async () => {
    let code = 0;
    try {
      const results = await win.webContents.executeJavaScript(`(${inPage})()`);
      if (!results) {
        console.log('SKIP Ollama is not running');
        code = process.env.OMNI_OLLAMA === '1' ? 1 : 0;
      }
      for (const [name, value] of results || []) {
        if (value !== true) code = 1;
        console.log(value === true ? 'PASS' : 'FAIL', `ollama: ${name}`, value === true ? '' : JSON.stringify(value));
      }
    } catch (error) {
      console.log('HARNESS FAIL', error.message);
      code = 1;
    }
    app.exit(code);
  });
});
setTimeout(() => { console.log('HARNESS FAIL timed out'); app.exit(1); }, 420000);
require(path.join(root, 'main.js'));
