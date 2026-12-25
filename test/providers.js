// Every kind of model against a good, silent, dead and blocked server: npm test
// Runs providers.js in the real app window with fetch and Puter faked.
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const root = process.env.ROOT ? path.resolve(process.env.ROOT) : path.join(__dirname, '..');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'omnichat-providers-')));
BrowserWindow.prototype.show = function () {};

async function inPage() {
  const { streamChat } = await import('/src/providers.js');
  window.OMNI_TIMEOUTS = { first: 400, local: 400, idle: 400, whole: 600 };
  const settings = { geminiKey: 'k', openrouterKey: 'k', groqKey: 'k', customKey: '', customBase: 'http://localhost:1/v1' };
  let mode = 'ok';

  const delta = (gemini, text, finish) => gemini
    ? { candidates: [{ content: { parts: text ? [{ text }] : [] }, finishReason: finish }] }
    : { choices: [{ delta: { content: text }, message: { content: text }, finish_reason: finish }] };
  const silent = (signal, first) => new Response(new ReadableStream({
    start(controller) {
      if (first) controller.enqueue(new TextEncoder().encode(first));
      signal.addEventListener('abort', () => controller.error(signal.reason));
    }
  }), { headers: { 'content-type': 'text/event-stream' } });
  const never = (signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));

  window.fetch = (url, options) => {
    const gemini = url.includes('generativelanguage');
    const whole = gemini ? url.endsWith(':generateContent') : JSON.parse(options.body).stream === false;
    const json = (body) => Promise.resolve(new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }));
    const sse = (body) => Promise.resolve(new Response(`data: ${JSON.stringify(body)}\r\n\r\n`, { headers: { 'content-type': 'text/event-stream' } }));
    if (mode === 'dead') return never(options.signal);
    if (mode === 'blocked') return (whole ? json : sse)(delta(gemini, '', 'SAFETY'));
    if (mode === 'cut') return Promise.resolve(silent(options.signal, `data: ${JSON.stringify(delta(gemini, 'half'))}\n\n`));
    if (whole) return json(delta(gemini, 'whole', 'STOP'));
    return mode === 'silent' ? Promise.resolve(silent(options.signal)) : sse(delta(gemini, 'streamed', 'STOP'));
  };
  window.puter = {
    auth: { isSignedIn: () => true },
    ai: {
      chat: async (_messages, options) => {
        if (mode === 'dead') return new Promise(() => {});
        if (!options.stream) return { message: { content: 'whole' } };
        return (async function* () {
          if (mode === 'silent') await new Promise(() => {});
          yield { text: mode === 'cut' ? 'half' : 'streamed' };
          if (mode === 'cut') await new Promise(() => {});
        })();
      }
    }
  };

  const results = [];
  for (const provider of ['puter', 'gemini', 'openrouter', 'groq', 'custom']) {
    for (const [name, expected] of [['ok', /^streamed$/], ['silent', /^whole$/], ['dead', /^ERROR No reply from/], ['cut', /^half ERROR The reply stopped/], ['blocked', /returned no text \(SAFETY\)/]]) {
      if (name === 'blocked' && provider === 'puter') continue;
      mode = name;
      let text = '';
      try {
        await streamChat({ entry: { provider, model: 'm', source: provider }, settings, messages: [{ role: 'user', content: 'hi' }], signal: new AbortController().signal, onText: (t) => { text += t; } });
      } catch (error) {
        text += `${text ? ' ' : ''}ERROR ${error.message}`;
      }
      results.push([`${provider} ${name}`, expected.test(text) || text]);
    }
  }

  mode = 'dead';
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 100);
  const stopped = await streamChat({ entry: { provider: 'gemini', model: 'm' }, settings, messages: [], signal: stop.signal, onText() {} }).then(() => 'no error', (e) => e.name);
  results.push(['stop button', stopped === 'AbortError' || stopped]);
  return results;
}

app.on('browser-window-created', (_event, win) => {
  win.webContents.once('did-finish-load', async () => {
    let failed = 0;
    try {
      for (const [name, value] of await win.webContents.executeJavaScript(`(${inPage})()`, true)) {
        if (value !== true) failed += 1;
        console.log(value === true ? 'PASS' : 'FAIL', name, value === true ? '' : JSON.stringify(value));
      }
    } catch (error) {
      failed += 1;
      console.log('FAIL', error.message);
    }
    app.exit(failed ? 1 : 0);
  });
});
setTimeout(() => { console.log('FAIL timed out'); app.exit(1); }, 90000);
require(path.join(root, 'main.js'));
