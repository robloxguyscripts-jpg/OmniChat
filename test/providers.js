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
  // Tools: native calls come out in the written form, and the errors providers
  // raise when a model and the request disagree about tools are recovered from.
  const tools = [{ name: 'web_search', description: 'Search', parameters: { type: 'object', properties: { query: { type: 'string' } } } }];
  const written = '<tool_call>{"name":"web_search","arguments":{"query":"x"}}</tool_call>';
  const reply = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
  const ask = async (provider, list = tools) => {
    let text = '';
    try {
      await streamChat({ entry: { provider, model: 'm', source: provider }, settings, tools: list, messages: [{ role: 'user', content: 'hi' }], signal: new AbortController().signal, onText: (t) => { text += t; } });
    } catch (error) {
      text = `ERROR ${error.message}`;
    }
    return text;
  };
  const native = { choices: [{ message: { content: null, tool_calls: [{ function: { name: 'web_search', arguments: '{"query":"x"}' } }] }, finish_reason: 'tool_calls' }] };
  let sent;
  for (const provider of ['openrouter', 'groq', 'custom']) {
    window.fetch = (_url, options) => { sent = JSON.parse(options.body); return reply(native); };
    const got = await ask(provider);
    results.push([`${provider} native tool call`, (got === written && sent.tools[0].function.name === 'web_search') || got]);
  }
  window.fetch = () => reply({ candidates: [{ content: { parts: [{ functionCall: { name: 'web_search', args: { query: 'x' } } }] }, finishReason: 'STOP' }] });
  results.push(['gemini native tool call', (await ask('gemini')) === written]);

  {
    // Claude and OpenAI, each in its own format.
  {
    const { likelyTools, parseLoose } = await import('/src/tools.js');
    const kept = window.fetch;
    const own = { ...settings, anthropicKey: 'a', openaiKey: 'o' };
    let sent;
    const answer = (events, status = 200) => { window.fetch = (url, options) => { sent = { url, headers: options.headers, body: JSON.parse(options.body) }; return Promise.resolve(status === 200
      ? new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
      : new Response(JSON.stringify(events), { status })); }; };
    const say = (provider, extra = {}) => {
      let text = '';
      return streamChat({ entry: { id: `${provider}|m`, provider, model: 'm', source: provider }, settings: own, signal: new AbortController().signal, tools, onText: (part) => { text += part; },
        messages: [{ role: 'system', content: 'rules' }, { role: 'user', content: 'look', images: ['data:image/png;base64,AAAA'] }], ...extra }).then(() => text, (error) => `ERROR ${error.message}`);
    };
    answer([{ type: 'message_start', message: {} }, { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }, { type: 'ping' },
      { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }, { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hi' } },
      { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 't', name: 'web_search', input: {} } }, { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"que' } },
      { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: 'ry":"x"}' } }, { type: 'message_delta', delta: { stop_reason: 'tool_use' } }, { type: 'message_stop' }]);
    const claude = await say('anthropic');
    results.push(['Claude: text and a tool call', claude === `Hi\n${written}` || claude]);
    results.push(['Claude: sent in its own form', sent.url === 'https://api.anthropic.com/v1/messages' && sent.headers['x-api-key'] === 'a' && sent.body.system === 'rules' && sent.body.max_tokens > 0
      && sent.body.tools[0].input_schema.type === 'object' && sent.body.messages.length === 1 && sent.body.messages[0].content[0].source.data === 'AAAA' || sent]);
    answer([{ type: 'message_delta', delta: { stop_reason: 'refusal' } }]);
    results.push(['Claude: declining is explained', /^ERROR Claude declined/.test(await say('anthropic'))]);
    let limits = [];
    window.fetch = (_url, options) => { const { max_tokens: most } = JSON.parse(options.body); limits.push(most); return Promise.resolve(most > 8192 ? new Response(JSON.stringify({ type: 'error', error: { message: `max_tokens: ${most} > 8192, which is the maximum allowed number of output tokens for m` } }), { status: 400 })
      : new Response(`data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'short' } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } })); };
    results.push(['Claude: an older model that writes less is asked again', await say('anthropic') === 'short' && limits.at(-1) === 8192 || limits]);
    answer([{ type: 'response.created', response: {} }, { type: 'response.output_text.delta', delta: 'Hi' }, { type: 'response.output_item.done', item: { type: 'function_call', name: 'web_search', arguments: '{"query":"x"}', call_id: 'c' } }, { type: 'response.completed', response: { status: 'completed' } }]);
    const openai = await say('openai');
    results.push(['OpenAI: text and a tool call', openai === `Hi\n${written}` || openai]);
    results.push(['OpenAI: sent in its own form', sent.url === 'https://api.openai.com/v1/responses' && sent.headers.Authorization === 'Bearer o' && sent.body.instructions === 'rules' && sent.body.store === false
      && sent.body.tools[0].name === 'web_search' && sent.body.input[0].content[1].type === 'input_image' || sent]);
    answer([{ type: 'response.failed', response: { error: { message: 'broke' } } }]);
    results.push(['OpenAI: a failure is shown', await say('openai') === 'ERROR broke']);

    // Calls that are not proper JSON.
    results.push(['a call with raw line breaks and quotes is mended', parseLoose('{"name":"write_file","arguments":{"path":"a.py","content":"print("hi")\n\tx = \'\\d\'",}}')?.arguments.content === 'print("hi")\n\tx = \'\\d\'' && parseLoose('{"path":"a","content":"cut off') === null && parseLoose('nonsense') === null]);
    const garbled = { error: { message: 'Failed to parse tool call arguments as JSON', code: 'tool_use_failed', failed_generation: '{"name":"web_search","arguments":{"query":"x' } };
    const bodies = [];
    window.fetch = (_url, options) => { bodies.push(JSON.parse(options.body)); return Promise.resolve(bodies.length === 1 ? new Response(JSON.stringify(garbled), { status: 400 }) : new Response(JSON.stringify({ choices: [{ message: { content: written }, finish_reason: 'stop' }] }), { headers: { 'content-type': 'application/json' } })); };
    results.push(['a call the provider could not parse is asked for again, once', await say('groq') === written && bodies.length === 2 && !bodies[1].tools && /was not valid JSON/.test(bodies[1].messages[0].content) || bodies]);
    window.fetch = () => Promise.resolve(new Response(JSON.stringify({ ...garbled, error: { ...garbled.error, failed_generation: '{"name":"web_search","arguments":{"query":"x",}}' } }), { status: 400 }));
    results.push(['and one that can be mended is used', await say('groq') === written]);
    let asked = 0;
    window.fetch = () => { asked += 1; return Promise.resolve(new Response(JSON.stringify({ error: { message: 'Rate limit reached for model `m` on requests per day (RPD): Limit 100, Used 100, Requested 1. Please try again in 14m24s.' } }), { status: 429 })); };
    const daily = await say('groq');
    results.push(['a daily limit is explained and not asked again', asked === 1 && /daily limit for m is used up.*about 15 minutes/.test(daily) || [asked, daily]]);
    // Groq's limit on how much is written, in its own words.
    const written1000 = [];
    window.fetch = (_url, options) => {
      const body = JSON.parse(options.body);
      written1000.push(body);
      if (!(body.max_completion_tokens <= 1000)) return Promise.resolve(new Response(JSON.stringify({ error: { message: 'Request too large for model `qwen/qwen3.8-27b` in organization `org_x` service tier `on_demand` on output tokens per minute (OTPM): Limit 1000, Requested 1783. The request' } }), { status: 429 }));
      if (body.reasoning_effort) return Promise.resolve(new Response(JSON.stringify({ error: { message: '`reasoning_effort` is not supported with this model' } }), { status: 400 }));
      return Promise.resolve(new Response(JSON.stringify({ choices: [{ message: { content: 'part one' }, finish_reason: 'length' }] }), { headers: { 'content-type': 'application/json' } }));
    };
    const qwen = { entry: { id: 'groq|qwen', provider: 'groq', model: 'qwen/qwen3.8-27b', source: 'Groq' }, messages: [{ role: 'system', content: 'rules' }, { role: 'user', content: 'the whole question' }] };
    let cutShort;
    let part = '';
    await streamChat({ ...qwen, settings: own, signal: new AbortController().signal, tools: [], onText: (text) => { part += text; } }).then((r) => { cutShort = r.cut; }, (error) => { part = error.message; });
    results.push(['a limit on writing shortens the reply, not the question', part === 'part one' && cutShort === true && written1000.length === 3 && written1000[1].reasoning_effort === 'none' && written1000[2].max_completion_tokens === 900
      && written1000[2].messages.at(-1).content === 'the whole question' && /at a time/.test(written1000[2].messages[0].content) || [part, cutShort, written1000]]);
    await say('groq', qwen);
    results.push(['and is remembered for the next one', written1000.length === 4 && written1000[3].max_completion_tokens === 900 || written1000.length]);

    // What is left this minute is read, and the next request waits for enough.
    const { paceWait } = await import('/src/providers.js');
    window.fetch = () => Promise.resolve(new Response(JSON.stringify({ choices: [{ message: { content: 'fine' }, finish_reason: 'stop' }] }), { headers: { 'content-type': 'application/json', 'x-ratelimit-limit-tokens': '6000', 'x-ratelimit-remaining-tokens': '1000' } }));
    await say('groq');
    const soon = paceWait('groq|m', 3.8 * 4000);
    results.push(['the next request waits for the minute to free up', soon > 28000 && soon <= 30000 && paceWait('groq|m', 3.8 * 500) === 0 && paceWait('groq|m', 3.8 * 9000) === 0 && paceWait('groq|m', 3.8 * 4000, Date.now() + 40000) === 0 || soon]);
    window.fetch = kept;
    const many = [...tools, ...Array.from({ length: 40 }, (_, i) => ({ name: `srv__tool${i}`, description: i === 33 ? 'Reads the weather forecast' : 'x'.repeat(200), parameters: { type: 'object', properties: {} } }))];
    const few = likelyTools(many, 'what is the weather', 3000).map((t) => t.name);
    results.push(['a tight key gets the tools that fit the message', few.includes('web_search') && few.includes('srv__tool33') && few.length < 20 || few]);
  }

  // A key that takes little at once: Groq's own words, then a smaller request.
    const { fit, share } = await import('/src/providers.js');
    const refusal = 'Request too large for model `qwen/qwen3.8-27b` on input tokens per minute (ITPM): Limit 7000, Requested 7615, please reduce your message size and try again.';
    const kept = window.fetch;
    const sizes = [];
    window.fetch = (_url, options) => {
      const { messages } = JSON.parse(options.body);
      const size = messages.reduce((sum, m) => sum + m.content.length, 0);
      sizes.push(size);
      return Promise.resolve(size > 28000 ? new Response(JSON.stringify({ error: { message: refusal } }), { status: 413 })
        : new Response(JSON.stringify({ choices: [{ message: { content: `ok ${messages.at(-1).content}` }, finish_reason: 'stop' }] }), { headers: { 'content-type': 'application/json' } }));
    };
    let told = 0;
    const big = () => {
      let text = '';
      return streamChat({
        entry: { id: 'groq|small', provider: 'groq', model: 'small', source: 'Groq' }, settings, signal: new AbortController().signal, tools: [], onFit: () => { told += 1; }, onText: (part) => { text += part; },
        messages: [{ role: 'system', content: 'rules' }, { role: 'user', content: 'old '.repeat(4000) }, { role: 'assistant', content: 'reply '.repeat(2000) }, { role: 'user', content: 'and then '.repeat(300) }, { role: 'assistant', content: 'sure' }, { role: 'user', content: 'the question' }]
      }).then(() => text, (error) => `ERROR ${error.message}`);
    };
    const first = await big();
    const second = await big();
    window.fetch = kept;
    results.push(['a request too large for the key is sent again smaller', first === 'ok the question' && told === 1 || [first, told, sizes]]);
    results.push(['and the next one fits at once', second === 'ok the question' && sizes.length === 3 || [second, sizes]]);
    const long = fit([{ role: 'system', content: 'rules' }, { role: 'user', content: `START${'x'.repeat(20000)}END` }], [], 9000).messages[1].content;
    results.push(['a single long message keeps its start and end', long.startsWith('START') && long.endsWith('END') && long.length < 9000 || long.length]);
    results.push(['the refused size is read', Math.abs(share(refusal) - (7000 / 7615) * 0.85) < 0.001 && share('too big') === 0.6]);
  }
  const { retryAfter } = await import('/src/providers.js');
  const limit = (headers, body) => retryAfter(new Response('', { status: 429, headers }), body);
  results.push(['a rate limit says how long to wait', limit({ 'retry-after': '7' }, '') === 7000 && limit({}, 'Please retry in 12.5s.') === 12500
    && limit({}, 'Please try again in 1m2.5s') === 62500 && limit({}, '{"retryDelay": "30s"}') === 30000 && limit({}, 'quota exceeded') === 0]);
  window.fetch = () => reply({ error: { message: 'Tool choice is none, but model called a tool', code: 'tool_use_failed', failed_generation: '{"name": "functions.web_search", "arguments": {"query": "x"}}' } }, 400);
  const recovered = await ask('groq');
  results.push(['a rejected call is recovered', recovered === written || recovered]);
  window.fetch = (_url, options) => (JSON.parse(options.body).messages[0].content.includes('No tools or functions') ? reply({ choices: [{ message: { content: 'plain' }, finish_reason: 'stop' }] })
    : reply({ error: { message: 'Tool choice is none, but model called a tool' } }, 400));
  const plain = await ask('groq', []);
  results.push(['with no tools it is told to answer in text', plain === 'plain' || plain]);
  window.fetch = (_url, options) => (JSON.parse(options.body).tools ? reply({ error: { message: 'registry.ollama.ai/library/gemma does not support tools' } }, 400)
    : reply({ choices: [{ message: { content: 'plain' }, finish_reason: 'stop' }] }));
  const lines = (...all) => Promise.resolve(new Response(all.map((l) => JSON.stringify(l)).join('\n') + '\n'));
  window.fetch = (_url, options) => (JSON.parse(options.body).tools ? reply({ error: 'registry.ollama.ai/library/gemma does not support tools' }, 400)
    : lines({ message: { content: 'pl' } }, { message: { content: 'ain' }, done: true, done_reason: 'stop' }));
  const without = await ask('ollama');
  results.push(['a model without tools still answers', without === 'plain' || without]);
  let url;
  window.fetch = (address, options) => { url = address; sent = JSON.parse(options.body); return lines({ message: { content: '', tool_calls: [{ function: { name: 'web_search', arguments: { query: 'x' } } }] }, done: true }); };
  const own = await ask('ollama');
  results.push(['ollama native tool call', (own === written && sent.tools[0].function.name === 'web_search') || own]);
  results.push(['ollama is given a context big enough for tool results', (url.endsWith('/api/chat') && sent.options.num_ctx >= 16384) || [url, sent.options]]);

  // Picking a local model loads it, with the settings a chat will use.
  const { warmOllama } = await import('/src/providers.js');
  const asked = [];
  let resident = [];
  window.fetch = (address, options) => { asked.push([address, options?.body && JSON.parse(options.body)]); return reply(address.endsWith('/api/ps') ? { models: resident } : {}); };
  let told = 0;
  const warmed = await warmOllama('http://localhost:11434/v1/', 'm', () => { told += 1; });
  const load = asked.at(-1);
  results.push(['picking an Ollama model loads it', (warmed && told === 1 && load[0] === 'http://localhost:11434/api/generate' && load[1].keep_alive === '30m' && load[1].options.num_ctx >= 16384 && !('prompt' in load[1])) || [warmed, asked]]);
  resident = [{ name: 'm' }];
  results.push(['a loaded model is left alone', (await warmOllama('', 'm', () => { told += 1; })) === false && told === 1 || told]);

  const { parseCall } = await import('/src/tools.js');
  const offered = ['web_search', 'calc__add', 'a__list', 'b__list'];
  const short = parseCall('<tool_call>{"name":"add","arguments":{"a":1}}</tool_call>', offered);
  results.push(['an MCP tool called by its short name is found', (short.name === 'calc__add' && parseCall('{"name":"add","arguments":{}}', offered)?.name === 'calc__add') || short]);
  results.push(['a short name two servers share is not guessed', parseCall('<tool_call>{"name":"list","arguments":{}}</tool_call>', offered).name === 'list']);

  const { handedBack } = await import('/src/tools.js');
  const back = ['You can use web_search to find that.', 'I cannot browse the internet.', 'Try the calc__add tool.', 'Let me use list_files.'];
  results.push(['a tool handed to the user is noticed', back.every((t) => handedBack(t, offered.concat('list_files'))) || back.map((t) => handedBack(t, offered))]);
  results.push(['ordinary answers are not', !['Open the file and save it.', 'web_search returned three results.', 'I can help with that.'].some((t) => handedBack(t, offered))]);

  const { toolPrompt } = await import('/src/tools.js');
  results.push(['models are told to use the command line first', toolPrompt([{ name: 'run_command', args: {}, description: '' }]).includes('Be quick') && !toolPrompt([{ name: 'web_search', args: {}, description: '' }]).includes('Be quick')]);

  // Every provider says when a reply ran out of room.
  const ran = async (provider, body) => {
    window.fetch = () => (provider === 'ollama' ? lines(body) : reply(body));
    const result = await streamChat({ entry: { provider, model: 'm', source: provider }, settings, messages: [{ role: 'user', content: 'hi' }], signal: new AbortController().signal, onText: () => {} });
    results.push([`${provider} reports a cut reply`, result.cut === true || result]);
  };
  for (const provider of ['openrouter', 'groq', 'custom']) await ran(provider, { choices: [{ message: { content: 'half' }, finish_reason: 'length' }] });
  await ran('gemini', { candidates: [{ content: { parts: [{ text: 'half' }] }, finishReason: 'MAX_TOKENS' }] });
  await ran('ollama', { message: { content: 'half' }, done: true, done_reason: 'length' });
  window.puter.ai.chat = async () => (async function* () { yield { text: 'half' }; yield { type: 'usage', stopReason: 'max_tokens' }; })();
  const puterCut = await streamChat({ entry: { provider: 'puter', model: 'm' }, settings, messages: [], signal: new AbortController().signal, onText: () => {} });
  results.push(['puter reports a cut reply', puterCut.cut === true || puterCut]);
  window.puter.ai.chat = async (_messages, options) => (async function* () { yield { type: 'tool_use', name: 'web_search', input: { query: 'x' } }; sent = options; })();
  const fromPuter = await ask('puter');
  results.push(['puter native tool call', (fromPuter === written && sent.tools.length === 1) || fromPuter]);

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
