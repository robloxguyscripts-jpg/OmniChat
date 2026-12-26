const FREE_MODELS = [
  ['claude-sonnet-5-6', 'Smart'],
  ['claude-haiku-5-5', 'Fast'],
  ['google/gemini-3.8-flash', 'Fast'],
  ['google/gemini-4-argon', 'Smart'],
  ['openai/gpt-5.5', 'Smart'],
  ['google/gemma-4-31b-it', 'Fast']
];

const PROVIDERS = {
  gemini: { label: 'Gemini' },
  openrouter: { label: 'OpenRouter', base: 'https://openrouter.ai/api/v1' },
  groq: { label: 'Groq', base: 'https://api.groq.com/openai/v1' },
  custom: { label: 'Custom' }
};

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
export const OLLAMA_URL = 'http://localhost:11434';

// Models found on this computer's Ollama, if it is running.
let local = [];
export async function loadOllama(address = OLLAMA_URL) {
  try {
    const response = await fetch(`${address.replace(/\/+$/, '').replace(/\/v1$/, '')}/api/tags`, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    local = ((await response.json()).models || []).map((m) => m.name).filter((name) => !/embed|minilm/i.test(name)).sort();
    return { running: true, models: local };
  } catch {
    local = [];
    return { running: false, models: local };
  }
}

// Loading a model into memory can take a while, so it starts when the model is
// picked instead of with the first message.
export async function warmOllama(address, model, onLoading) {
  const base = (address || OLLAMA_URL).trim().replace(/\/+$/, '').replace(/\/v1$/, '');
  try {
    const { models = [] } = await (await fetch(`${base}/api/ps`, { signal: AbortSignal.timeout(3000) })).json();
    if (models.some((m) => m.name === model)) return false;
    onLoading?.();
    await fetch(`${base}/api/generate`, { method: 'POST', body: JSON.stringify({ model, keep_alive: OLLAMA_KEEP, options: { num_ctx: OLLAMA_CONTEXT } }) });
    return true;
  } catch {
    return false; // Ollama is not running; sending a message says so.
  }
}

let added = [];
export const setAddedModels = (list) => { added = list; };
const HEAVY_DEFAULTS = new Set(['claude-sonnet-5-6', 'google/gemini-4-argon', 'openai/gpt-5.5']);

export function listModels(settings) {
  const models = FREE_MODELS.map(([model, badge]) => ({
    id: `puter|${model}`, provider: 'puter', model, badge, heavy: HEAVY_DEFAULTS.has(model), group: 'Free (No Key Required)', source: 'Puter'
  }));

  for (const item of added) {
    models.push({ id: `puter|${item.id}`, provider: 'puter', model: item.id, badge: item.heavy ? 'Smart' : 'Fast', heavy: item.heavy, images: item.images, group: 'Added (Puter)', source: 'Puter' });
  }

  for (const model of local) {
    models.push({ id: `ollama|${model}`, provider: 'ollama', model, badge: 'Local', group: 'On this computer (Ollama)', source: 'Ollama' });
  }

  for (const [provider, info] of Object.entries(PROVIDERS)) {
    const ready = provider === 'custom' ? settings.customBase.trim() : settings[`${provider}Key`].trim();
    if (!ready) continue;
    const names = new Set(settings[`${provider}Models`].split(',').map((name) => name.trim()).filter(Boolean));
    for (const model of names) {
      models.push({ id: `${provider}|${model}`, provider, model, badge: 'BYOK', group: 'My API Keys', source: info.label });
    }
  }
  return models;
}

export function describeError(error) {
  if (!error) return 'Unknown error';
  if (typeof error === 'string') return error;
  return error.error?.message || error.message || error.msg
    || (typeof error.error === 'string' ? error.error : JSON.stringify(error));
}

// How long a reply may stay silent: before the first byte, between chunks, and
// for the one-piece retry. Without a limit a dead stream spins forever.
const TIMEOUTS = { first: 60000, local: 180000, idle: 60000, whole: 120000 };
const timeouts = () => ({ ...TIMEOUTS, ...window.OMNI_TIMEOUTS });

function watchdog(signal, ms) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  let timer = 0;
  let stalled = false;
  if (signal.aborted) stop();
  signal.addEventListener('abort', stop, { once: true });
  const alive = (next = ms && timeouts().idle) => {
    clearTimeout(timer);
    if (next) timer = setTimeout(() => { stalled = true; stop(); }, next);
  };
  alive(ms);
  return {
    signal: controller.signal,
    alive,
    stalled: () => stalled,
    done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    }
  };
}

// Some models (Gemma) write their reasoning into the reply itself. It is not
// shown, and never sent back: Claude refuses a chat that contains it.
const OPENINGS = ['<thought>', '<think>'];
export function stripThoughts(text) {
  const start = text.trimStart();
  if (OPENINGS.some((tag) => tag.startsWith(start))) return '';
  return text.replace(/^\s*<(thought|think)>[\s\S]*?(<\/\1>\s*|$)/, '');
}

const abortError = () => new DOMException('Stopped', 'AbortError');

// Puter.js takes no AbortSignal, so each await is raced against the signal.
function abortable(promise, signal) {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

// Messages arrive as {role, content, images[]}; this is the OpenAI wire shape.
function toOpenAI({ role, content, images }) {
  if (!images?.length) return { role, content };
  return {
    role,
    content: [
      ...(content ? [{ type: 'text', text: content }] : []),
      ...images.map((url) => ({ type: 'image_url', image_url: { url } }))
    ]
  };
}

// The shape OpenAI, OpenRouter, Groq, Ollama and Puter take tools in.
const asFunctions = (tools) => tools.map(({ name, description, parameters }) => ({ type: 'function', function: { name, description, parameters } }));

const parseArgs = (value) => {
  if (value && typeof value === 'object') return value;
  try {
    return JSON.parse(value || '{}');
  } catch {
    return {};
  }
};

// Some providers reject a call the model made and quote it in the error.
export function failedCall(error) {
  const found = error?.failed_generation ?? error?.error?.failed_generation;
  if (typeof found !== 'string') return null;
  const tagged = /<function=([\w.-]+)>?\s*(\{[\s\S]*\})/.exec(found);
  let call = tagged && { name: tagged[1], arguments: tagged[2] };
  if (!call) {
    try {
      const data = JSON.parse(found);
      call = Array.isArray(data) ? data[0] : data;
    } catch {
      return null;
    }
  }
  if (typeof call?.name !== 'string') return null;
  return { name: call.name.replace(/^functions\./, ''), args: parseArgs(call.arguments ?? call.parameters) };
}

// Why a provider stopped when the reply did not fit.
const LENGTH = /^(length|max_tokens|model_length)$/i;

async function streamPuter({ model, messages, signal, alive, whole, onText, onCall, onCut, tools, temperature }) {
  if (!window.puter?.ai) {
    throw new Error('Puter.js did not load. Check your internet connection and restart, or choose a model from "My API Keys".');
  }
  const response = await abortable(window.puter.ai.chat(messages.map(toOpenAI), { model, stream: !whole, ...(temperature === undefined ? {} : { temperature }), ...(tools?.length ? { tools: asFunctions(tools) } : {}) }), signal);

  if (!response?.[Symbol.asyncIterator]) {
    if (response?.success === false) throw new Error(describeError(response));
    const content = response?.message?.content;
    const call = response?.message?.tool_calls?.[0]?.function
      || (Array.isArray(content) && content.find((part) => part.type === 'tool_use'));
    if (call) onCall(call.name, call.arguments ?? call.input);
    onText(Array.isArray(content) ? content.map((part) => part.text || '').join('') : String(content ?? (call ? '' : response) ?? ''));
    return;
  }

  const iterator = response[Symbol.asyncIterator]();
  let refusal = '';
  let got = false;
  try {
    for (;;) {
      const { value, done } = await abortable(iterator.next(), signal);
      if (done) {
        if (!got && refusal) throw new Error(refusal);
        return;
      }
      alive();
      if (LENGTH.test(value?.stopReason || value?.finish_reason || '')) onCut();
      if (value?.stopReason === 'refusal') refusal = `The model declined this conversation: ${value.stopDetails?.explanation || value.stopDetails?.category || 'no reason given'} Starting a new chat usually helps.`;
      if (value?.type === 'error' || value?.success === false) throw new Error(describeError(value));
      if (value?.type === 'tool_use') { got = true; onCall(value.name, value.input); }
      if (value?.text) { got = true; onText(value.text); }
    }
  } finally {
    iterator.return?.()?.catch?.(() => {});
  }
}

async function check(response) {
  if (response.ok) return;
  const body = await response.text().catch(() => '');
  let detail = body.slice(0, 400);
  let failed;
  try {
    const parsed = JSON.parse(body);
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    detail = describeError(first);
    failed = first?.error?.failed_generation;
  } catch { /* not JSON: keep the raw text */ }
  throw Object.assign(new Error(`HTTP ${response.status}: ${detail || response.statusText}`), { status: response.status, failed_generation: failed, wait: retryAfter(response, body) });
}

// How long a rate limited provider says to wait, in milliseconds, or 0.
export function retryAfter(response, body) {
  if (response.status !== 429) return 0;
  const header = Number(response.headers.get('retry-after'));
  if (header > 0) return header * 1000;
  const said = /"retryDelay":\s*"([\d.]+)s"/.exec(body) || /(?:retry|try again) (?:in|after) (?:(\d+)m(?!s))?\s*([\d.]+)\s*(ms|s)/i.exec(body);
  if (!said) return 0;
  if (said.length === 2) return Number(said[1]) * 1000;
  return (Number(said[1] || 0) * 60000) + Number(said[2]) * (said[3] === 'ms' ? 1 : 1000);
}

const bodyError = (parsed) => Object.assign(new Error(describeError(parsed)), { failed_generation: parsed.error?.failed_generation });

async function readJSON(response, onData) {
  await check(response);
  const parsed = await response.json();
  if (parsed.error) throw bodyError(parsed);
  onData(parsed);
}

async function readSSE(response, onData, alive) {
  await check(response);
  // Some servers and proxies answer a stream request with one plain JSON body.
  if (response.headers.get('content-type')?.includes('application/json')) return readJSON(response, onData);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const handle = (line) => {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    let parsed;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    if (parsed.error) throw bodyError(parsed);
    onData(parsed);
  };

  for (;;) {
    const { value, done } = await reader.read();
    alive();
    buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = done ? '' : lines.pop();
    lines.forEach(handle);
    if (done) return;
  }
}

// A reply with no text should say why instead of looking blank.
function emptyReply(source, reason) {
  if (reason && !/^stop$/i.test(reason)) throw new Error(`${source} returned no text (${reason}).`);
}

// Ollama's own API, not its OpenAI one: only this can set the context size. The
// default is so small that tool results and long chats are silently cut off.
// The same size when warming and chatting, or Ollama loads the model twice.
export const OLLAMA_CONTEXT = 16384;
// How long a model stays loaded after its last use. Ollama's own is 5 minutes.
const OLLAMA_KEEP = '30m';
async function streamOllama({ base, model, messages, signal, alive, whole, onText, onCall, onCut, tools, temperature }) {
  const response = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      model,
      stream: !whole,
      keep_alive: OLLAMA_KEEP,
      messages: messages.map(({ role, content, images }) => ({ role, content, ...(images?.length ? { images: images.map((url) => url.replace(/^data:[^,]*,/, '')) } : {}) })),
      options: { num_ctx: OLLAMA_CONTEXT, ...(temperature === undefined ? {} : { temperature }) },
      ...(tools?.length ? { tools: asFunctions(tools) } : {})
    })
  });
  await check(response);
  let reason = '';
  let got = false;
  const handle = (line) => {
    if (!line.trim()) return;
    const data = JSON.parse(line);
    if (data.error) throw new Error(describeError(data));
    if (data.message?.content) { got = true; onText(data.message.content); }
    const call = data.message?.tool_calls?.[0]?.function;
    if (call) { got = true; onCall(call.name, call.arguments); }
    reason = data.done_reason || reason;
  };
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    alive();
    buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = done ? '' : lines.pop();
    lines.forEach(handle);
    if (done) break;
  }
  if (LENGTH.test(reason)) onCut();
  if (!got) emptyReply('The model', reason);
}

async function streamOpenAI({ base, key, model, messages, signal, alive, whole, onText, onCall, onCut, tools, temperature }) {
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;
  const response = await fetch(`${base.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({ model, messages: messages.map(toOpenAI), stream: !whole, temperature, ...(tools?.length ? { tools: asFunctions(tools) } : {}) })
  });
  let reason = '';
  let got = false;
  const calls = []; // each is streamed in pieces
  await (whole ? readJSON : readSSE)(response, (chunk) => {
    const choice = chunk.choices?.[0];
    reason = choice?.finish_reason || reason;
    const text = choice?.delta?.content || choice?.message?.content;
    if (text) { got = true; onText(text); }
    for (const [at, piece] of (choice?.delta?.tool_calls || choice?.message?.tool_calls || []).entries()) {
      const call = (calls[piece.index ?? at] ||= { name: '', args: '' });
      call.name ||= piece.function?.name || '';
      const args = piece.function?.arguments;
      call.args += typeof args === 'string' ? args : args ? JSON.stringify(args) : '';
    }
  }, alive);
  if (LENGTH.test(reason)) onCut();
  const named = calls.filter((call) => call?.name);
  named.forEach((call) => onCall(call.name, call.args));
  if (!named.length && !got) emptyReply('The model', reason);
}

async function streamGemini({ key, model, messages, signal, alive, whole, onText, onCall, onCut, tools, temperature }) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const contents = messages.filter((m) => m.role !== 'system').map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [
      ...(m.content ? [{ text: m.content }] : []),
      ...(m.images || []).map((url) => {
        const [, mimeType, data] = url.match(/^data:([^;]+);base64,(.*)$/s) || [];
        return { inlineData: { mimeType, data } };
      })
    ]
  }));

  const id = model.replace(/^models\//, '');
  const response = await fetch(`${GEMINI_BASE}/models/${encodeURIComponent(id)}:${whole ? 'generateContent' : 'streamGenerateContent?alt=sse'}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    signal,
    body: JSON.stringify({
      contents,
      ...(temperature === undefined ? {} : { generationConfig: { temperature } }),
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      ...(tools?.length ? { tools: [{ functionDeclarations: tools.map(({ name, description, parameters }) => ({ name, description, parametersJsonSchema: parameters })) }] } : {})
    })
  });
  let reason = '';
  let got = false;
  await (whole ? readJSON : readSSE)(response, (chunk) => {
    reason = chunk.promptFeedback?.blockReason || chunk.candidates?.[0]?.finishReason || reason;
    for (const part of chunk.candidates?.[0]?.content?.parts || []) {
      if (part.text && !part.thought) { got = true; onText(part.text); }
      if (part.functionCall) { got = true; onCall(part.functionCall.name, part.functionCall.args); }
    }
  }, alive);
  if (LENGTH.test(reason)) onCut();
  if (!got) emptyReply('Gemini', reason);
}

function dispatch(entry, settings, request) {
  switch (entry.provider) {
    case 'puter':
      return streamPuter(request);
    case 'gemini':
      return streamGemini({ ...request, key: settings.geminiKey.trim() });
    case 'custom':
      return streamOpenAI({ ...request, base: settings.customBase.trim(), key: settings.customKey.trim() });
    case 'ollama':
      return streamOllama({ ...request, base: (settings.ollamaUrl || OLLAMA_URL).trim().replace(/\/+$/, '').replace(/\/v1$/, '') });
    default:
      return streamOpenAI({ ...request, base: PROVIDERS[entry.provider].base, key: settings[`${entry.provider}Key`].trim() });
  }
}

const NO_TOOLS = 'No tools or functions are available here. Do not call any: answer in plain text.';
// What providers say when a model and the request disagree about tools.
const TOOL_TROUBLE = /tool choice|tool_use_failed|not in request\.tools|failed to call a function|unexpected_tool_call|malformed_function_call|(tools?|function[ _]?calling|functions?)\b[^.]{0,40}(not supported|unsupported|not enabled|not available)|(not support|unsupported)[^.]{0,40}(tools?|functions?)\b/i;

function spellOut({ messages, tools }) {
  const [first, ...rest] = messages;
  if (first?.role !== 'system' || first.content.includes(tools[0].description)) return messages;
  return [{ ...first, content: `${first.content}\nWhat they do:\n${tools.map((t) => `- ${t.name}: ${t.description}`).join('\n')}` }, ...rest];
}

// Some keys may only send so much at once. This makes a request fit, giving up
// what matters least first: long tool descriptions, then the oldest messages,
// then the middle of the longest texts. The latest request always stays.
const TOO_BIG = /request too large|reduce (your|the) (message|length|prompt|input)|maximum context length|context.length.exceeded|(prompt|input) is too long|exceeds? the (maximum|context|model)/i;
const CUT = '\n[... shortened to fit this provider\'s limit ...]\n';
const weigh = (messages, tools) => messages.reduce((sum, m) => sum + (m.content?.length || 0) + 20, 0) + (tools?.length ? JSON.stringify(tools).length : 0);

export function fit(messages, tools, room) {
  let list = messages;
  let offered = tools;
  const over = () => weigh(list, offered) - room;
  if (over() > 0 && offered?.length) {
    offered = offered.map((t) => ({
      ...t,
      description: String(t.description).slice(0, 140),
      parameters: JSON.parse(JSON.stringify(t.parameters || {}, (key, value) => (key === 'description' && typeof value === 'string' ? value.slice(0, 60) : value)))
    }));
  }
  // Everything from the user's latest own message on is this request.
  const asked = () => list.findLastIndex((m) => m.role === 'user' && !m.content?.startsWith('Result of '));
  while (over() > 0) {
    const oldest = list.findIndex((m) => m.role !== 'system');
    if (oldest < 0 || oldest >= asked()) break;
    list = list.filter((_, at) => at !== oldest);
  }
  while (over() > 0) {
    // The app's own rules are at the end of the system message, so more of it is kept.
    const spare = list.map((m) => (m.content?.length || 0) - (m.role === 'system' ? 7000 : 600));
    const most = Math.max(...spare);
    if (most <= CUT.length) break;
    const at = spare.indexOf(most);
    const { role, content } = list[at];
    const keep = content.length - Math.min(most, over() + CUT.length);
    const end = role === 'system' ? Math.min(keep, 6000) : Math.floor(keep / 3);
    list = list.map((m, i) => (i === at ? { ...m, content: content.slice(0, keep - end) + CUT + content.slice(content.length - end) } : m));
  }
  return { messages: list, tools: offered };
}

// How much each model has been found to take, so the next request fits at once.
const rooms = new Map();

// The share of a refused request that would have been accepted, with some to spare.
export function share(message) {
  const number = (found) => Number(found?.[1].replace(/,/g, ''));
  const limit = number(/(?:\blimit:?|maximum context length is) ([\d,]+)/i.exec(message));
  const requested = number(/\b(?:requested:?|resulted in)(?: about)? ([\d,]+)/i.exec(message));
  return limit && requested > limit ? (limit / requested) * 0.85 : 0.6;
}

async function attempt(entry, settings, request) {
  try {
    await dispatch(entry, settings, request);
  } catch (error) {
    if (request.signal.aborted) throw error;
    const message = describeError(error);
    // Some models only accept their default temperature; retry once without it.
    if (request.temperature !== undefined && /temperature/i.test(message)) return attempt(entry, settings, { ...request, temperature: undefined });
    const call = failedCall(error);
    if (request.tools?.length && call) return request.onCall(call.name, call.args);
    if (!TOOL_TROUBLE.test(message)) throw error;
    // A model that takes no tool list still follows the written form, and then
    // needs to read there what each tool does.
    if (request.tools?.length) return attempt(entry, settings, { ...request, tools: [], messages: spellOut(request) });
    if (request.messages.some((m) => m.content?.includes(NO_TOOLS))) throw error;
    const [first, ...rest] = request.messages;
    const messages = first?.role === 'system'
      ? [{ ...first, content: `${first.content}\n\n${NO_TOOLS}` }, ...rest]
      : [{ role: 'system', content: NO_TOOLS }, ...request.messages];
    await dispatch(entry, settings, { ...request, messages });
  }
}

// Asks the provider which chat models this key can use, which also tests the key.
export async function listProviderModels(provider, settings) {
  const signal = AbortSignal.timeout(20000);
  const key = (settings[`${provider}Key`] || '').trim();
  if (provider === 'gemini') {
    const response = await fetch(`${GEMINI_BASE}/models?pageSize=1000`, { headers: { 'x-goog-api-key': key }, signal });
    await check(response);
    return (await response.json()).models
      .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
      .map((m) => m.name.replace(/^models\//, ''))
      .filter((name) => !/tts|image|audio|live|embedding|robotics/.test(name))
      .sort((a, b) => b.startsWith('gemini') - a.startsWith('gemini') || b.localeCompare(a, undefined, { numeric: true }));
  }
  const base = (provider === 'custom' ? settings.customBase.trim() : PROVIDERS[provider].base).replace(/\/+$/, '');
  const headers = key ? { Authorization: `Bearer ${key}` } : {};
  // OpenRouter lists its models to anyone, so the key is checked on its own.
  if (provider === 'openrouter') await check(await fetch(`${base}/key`, { headers, signal }));
  const response = await fetch(`${base}/models`, { headers, signal });
  await check(response);
  return (await response.json()).data.map((m) => m.id).filter((id) => !/whisper|tts|embed|guard/i.test(id)).sort();
}

const BUSY = new Set([429, 500, 502, 503, 529]);
const pause = (ms, signal) => abortable(new Promise((resolve) => setTimeout(resolve, ms)), signal);

// Asks a local model which kind of help a message needs. Its reply is held to
// the listed choices, so even a small model cannot wander. Null when it fails.
export async function chooseRoute(model, message, choices, signal, base = OLLAMA_URL) {
  const names = Object.keys(choices);
  try {
    const response = await fetch(`${base}/api/chat`, {
      method: 'POST',
      signal: AbortSignal.any([AbortSignal.timeout(20000), ...(signal ? [signal] : [])]),
      body: JSON.stringify({
        model,
        stream: false,
        keep_alive: OLLAMA_KEEP,
        options: { num_ctx: OLLAMA_CONTEXT, temperature: 0, num_predict: 30 },
        format: { type: 'object', properties: { route: { type: 'string', enum: names } }, required: ['route'] },
        messages: [
          { role: 'system', content: `Pick what is needed to answer the user's message. Reply as JSON: {"route": "..."}.\n${names.map((name) => `${name}: ${choices[name]}`).join('\n')}` },
          { role: 'user', content: message.slice(0, 2000) }
        ]
      })
    });
    const route = JSON.parse((await response.json()).message.content).route;
    return names.includes(route) ? route : null;
  } catch {
    return null;
  }
}

export async function streamChat({ entry, settings, messages, signal, onText, temperature, tools, onWait, onFit }) {
  let received = false;
  let fitted = 0; // times the request was made smaller
  if (rooms.has(entry.id)) ({ messages, tools } = fit(messages, tools, rooms.get(entry.id)));
  let limited = 0; // times a rate limit was waited out
  // Puter may be waiting on its sign-in window, which must not be timed out.
  const timed = entry.provider !== 'puter' || window.puter?.auth?.isSignedIn?.() === true;

  // A stream that never says anything is asked again for the reply in one piece,
  // which gets through proxies and antivirus tools that hold streams back.
  let whole = false;
  let retried = false;
  let raw = '';
  let shown = 0;
  for (;;) {
    const limits = timeouts();
    const dog = watchdog(signal, timed ? (whole ? limits.whole : ['custom', 'ollama'].includes(entry.provider) ? limits.local : limits.first) : 0);
    const native = [];
    let cut = false;
    const emit = (text) => {
      received = true;
      raw += text;
      const visible = stripThoughts(raw);
      if (visible.length > shown) onText(visible.slice(shown));
      shown = visible.length;
    };
    try {
      await attempt(entry, settings, {
        model: entry.model, messages, temperature, tools, whole, signal: dog.signal, alive: dog.alive,
        onText: emit,
        onCall: (name, args) => { native.push({ name: String(name || '').replace(/^functions\./, ''), arguments: parseArgs(args) }); },
        onCut: () => { cut = true; }
      });
      // A native call is handed on in the written form the app already reads.
      if (native.length && !raw.includes('<tool_call')) emit(`${raw ? '\n' : ''}${native.map((call) => `<tool_call>${JSON.stringify(call)}</tool_call>`).join('\n')}`);
      return { cut };
    } catch (error) {
      if (signal.aborted) throw error;
      // Too big for this key or model: sent again, smaller.
      if (!received && (error.status === 413 || TOO_BIG.test(error.message))) {
        const size = weigh(messages, tools);
        const room = Math.floor(size * share(error.message));
        const less = fit(messages, tools, room);
        if (fitted >= 3 || weigh(less.messages, less.tools) >= size) {
          throw new Error(`This is more than ${entry.source} accepts at once for ${entry.model}, even shortened. Send a shorter message or fewer files, or pick another model. (${error.message.slice(0, 200)})`);
        }
        fitted += 1;
        rooms.set(entry.id, room);
        ({ messages, tools } = less);
        if (fitted === 1) onFit?.();
        continue;
      }
      // A limit with a stated wait is sat out, not shown as a failure.
      if (!dog.stalled() && !received && error.wait > 0 && error.wait <= 65000 && limited < 4) {
        limited += 1;
        onWait?.(Math.ceil(error.wait / 1000));
        await pause(Math.min(limits.retry ?? Infinity, error.wait + 500), signal);
        continue;
      }
      // An overloaded provider often answers a moment later.
      if (!dog.stalled() && !received && BUSY.has(error.status)) {
        if (retried) throw new Error(`${error.message} ${entry.source} is busy or out of quota: try again shortly or pick a lighter model.`);
        retried = true;
        await pause(limits.retry ?? 2000, signal);
        continue;
      }
      if (!dog.stalled()) throw error;
      if (received) throw new Error('The reply stopped partway: the model went silent. Try Regenerate.');
      if (whole) throw new Error(`No reply from ${entry.source}. Check your connection, key and model ID, or any VPN or antivirus that filters web traffic.`);
      whole = true;
    } finally {
      dog.done();
    }
  }
}
