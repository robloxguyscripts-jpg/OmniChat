// Every kind of model against a good, silent, dead and blocked server: npm test
// Runs providers.js in the real app window with fetch and Puter faked.
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const root = process.env.ROOT ? path.resolve(process.env.ROOT) : path.join(__dirname, '..');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'omnichat-providers-')));
BrowserWindow.prototype.show = function () {};

async function inPage() {
  const { streamChat, listProviderModels, stripThoughts } = await import('/src/providers.js');
  window.OMNI_TIMEOUTS = { first: 400, local: 400, idle: 400, whole: 600, retry: 50 };
  const settings = { geminiKey: 'k', openrouterKey: 'k', groqKey: 'k', customKey: '', customBase: 'http://localhost:1/v1' };
  let mode = 'ok';
  let calls = 0;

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
    calls += 1;
    if (mode === 'busy' || (mode === 'once' && calls === 1)) return Promise.resolve(new Response('{"error":{"message":"high demand"}}', { status: 503 }));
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
    for (const [name, expected] of [['ok', /^streamed$/], ['silent', /^whole$/], ['dead', /^ERROR No reply from/], ['cut', /^half ERROR The reply stopped/], ['blocked', /returned no text \(SAFETY\)/], ['once', /^streamed$/], ['busy', /^ERROR HTTP 503: high demand .* busy/]]) {
      if (['blocked', 'once', 'busy'].includes(name) && provider === 'puter') continue;
      mode = name;
      calls = 0;
      let text = '';
      try {
        await streamChat({ entry: { provider, model: 'm', source: provider }, settings, messages: [{ role: 'user', content: 'hi' }], signal: new AbortController().signal, onText: (t) => { text += t; } });
      } catch (error) {
        text += `${text ? ' ' : ''}ERROR ${error.message}`;
      }
      results.push([`${provider} ${name}`, expected.test(text) || text]);
    }
  }

  window.fetch = (url) => Promise.resolve(new Response(JSON.stringify(url.includes('generativelanguage')
    ? { models: [{ name: 'models/chat-a', supportedGenerationMethods: ['generateContent'] }, { name: 'models/voice-tts', supportedGenerationMethods: ['generateContent'] }, { name: 'models/embed', supportedGenerationMethods: ['embedContent'] }] }
    : { data: [{ id: 'chat-a' }, { id: 'whisper-1' }] })));
  for (const provider of ['gemini', 'openrouter', 'groq', 'custom']) {
    const list = await listProviderModels(provider, settings);
    results.push([`${provider} model list`, list.join() === 'chat-a' || list.join()]);
  }
  window.fetch = () => Promise.resolve(new Response('{"error":{"message":"API key not valid"}}', { status: 400 }));
  const refused = await listProviderModels('gemini', settings).then(() => 'no error', (e) => e.message);
  results.push(['bad key is reported', refused.includes('API key not valid') || refused]);
  window.fetch = (url, options) => never(options.signal);

  const say = async (parts) => {
    window.puter.ai.chat = async () => (async function* () { yield* parts; })();
    let text = '';
    try {
      await streamChat({ entry: { provider: 'puter', model: 'm' }, settings, messages: [], signal: new AbortController().signal, onText: (t) => { text += t; } });
    } catch (error) {
      text = `ERROR ${error.message}`;
    }
    return text;
  };
  const hidden = await say(['<tho', 'ught>plan', ' more</thou', 'ght>\n', 'Hello', ' there'].map((text) => ({ text })));
  results.push(['thoughts are hidden', hidden === 'Hello there' || hidden]);
  const inside = await say([{ text: 'Use <think> tags' }]);
  results.push(['later tags are kept', inside === 'Use <think> tags' || inside]);
  results.push(['old thoughts are stripped', stripThoughts('<thought>a</thought>b') === 'b']);
  const declined = await say([{ type: 'usage', stopReason: 'refusal', stopDetails: { explanation: 'Blocked.' } }]);
  results.push(['refusal is explained', /declined this conversation: Blocked/.test(declined) || declined]);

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
