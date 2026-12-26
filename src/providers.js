import { parseLoose } from './tools.js';

const FREE_MODELS = [
  ['claude-sonnet-5-6', 'Smart'],
  ['claude-haiku-5-5', 'Fast'],
  ['google/gemini-3.8-flash', 'Fast'],
  ['google/gemini-4-argon', 'Smart'],
  ['openai/gpt-5.5', 'Smart'],
  ['google/gemma-4-31b-it', 'Fast']
];

// native: gets each tool's full description beside the prompt.
// tight: its free keys take few tokens a minute and few requests a day.
// patient: may think in silence for a long time before it writes.
const PROVIDERS = {
  gemini: { label: 'Gemini', native: true },
  anthropic: { label: 'Claude', base: 'https://api.anthropic.com/v1', native: true, patient: true },
  openai: { label: 'OpenAI', base: 'https://api.openai.com/v1', native: true, patient: true },
  openrouter: { label: 'OpenRouter', base: 'https://openrouter.ai/api/v1', native: true },
  groq: { label: 'Groq', base: 'https://api.groq.com/openai/v1', native: true, tight: true },
  custom: { label: 'Custom', slowStart: true }
};
// Needing no key: Puter's free models and the ones on this computer.
const KEYLESS = { puter: {}, ollama: { local: true, slowStart: true } };
export const traits = (provider) => PROVIDERS[provider] || KEYLESS[provider] || {};

export const KEY_PROVIDERS = Object.keys(PROVIDERS);
// The setting that has to be filled in before a provider can be used.
export const keyFor = (provider) => (provider === 'custom' ? 'customBase' : `${provider}Key`);

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
export const OLLAMA_URL = 'http://localhost:11434';
// Ollama's address as set by the user, without the parts people often add.
export const ollamaBase = (address) => (address || OLLAMA_URL).trim().replace(/\/+$/, '').replace(/\/v1$/, '');

// Models found on this computer's Ollama, if it is running.
let local = [];
export async function loadOllama(address = OLLAMA_URL) {
  try {
    const response = await fetch(`${ollamaBase(address)}/api/tags`, { signal: AbortSignal.timeout(3000) });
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
  const base = ollamaBase(address);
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
    if (!settings[keyFor(provider)].trim()) continue;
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

function watchdog(signal, ms, idle = timeouts().idle) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  let timer = 0;
  let stalled = false;
  if (signal.aborted) stop();
  signal.addEventListener('abort', stop, { once: true });
  const alive = (next = ms && idle) => {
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

// Null when they are not JSON even after mending, so nothing runs without them.
const parseArgs = (value) => (value && typeof value === 'object' ? value : parseLoose(value || '{}'));

// Some providers reject a call the model made and quote it in the error.
export function failedCall(error) {
  const found = error?.failed_generation ?? error?.error?.failed_generation;
  if (typeof found !== 'string') return null;
  const tagged = /<function=([\w.-]+)>?\s*(\{[\s\S]*\})/.exec(found);
  let call = tagged && { name: tagged[1], arguments: tagged[2] };
  if (!call) {
    const data = parseLoose(found.replace(/^\s*<tool_call>|<\/tool_call>\s*$/g, ''));
    call = Array.isArray(data) ? data[0] : data;
  }
  if (typeof call?.name !== 'string') return null;
  const args = parseArgs(call.arguments ?? call.parameters);
  return args && { name: call.name.replace(/^functions\./, ''), args };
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

// Calls onLine for each line of a streamed answer, as it arrives.
export async function readLines(response, onLine, alive) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    alive?.();
    buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = done ? '' : lines.pop();
    lines.forEach(onLine);
    if (done) return;
  }
}

async function readSSE(response, onData, alive) {
  await check(response);
  // Some servers and proxies answer a stream request with one plain JSON body.
  if (response.headers.get('content-type')?.includes('application/json')) return readJSON(response, onData);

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

  await readLines(response, handle, alive);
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
  await readLines(response, handle, alive);
  if (LENGTH.test(reason)) onCut();
  if (!got) emptyReply('The model', reason);
}

// Groq says with every answer how many tokens are left this minute. Knowing
// that, the next request waits just long enough instead of being refused.
const paces = new Map();
function notePace(id, response) {
  const limit = Number(response.headers.get('x-ratelimit-limit-tokens'));
  const left = response.headers.get('x-ratelimit-remaining-tokens');
  if (limit > 0 && left !== null) paces.set(id, { limit, left: Number(left), at: Date.now() });
}
export function paceWait(id, chars, now = Date.now()) {
  const pace = paces.get(id);
  if (!pace) return 0;
  const need = chars / 3.8;
  const left = Math.min(pace.limit, pace.left + ((now - pace.at) / 60000) * pace.limit);
  return need > pace.limit || need <= left ? 0 : Math.ceil(((need - left) / pace.limit) * 60000);
}

// Some keys may only write so much a minute. A reply is then asked for in parts
// that fit, without thinking first, since that is counted as writing too.
const replies = new Map();
const LONGEST_REPLY = /output tokens per minute|\bOTPM\b/i;
function shorter(reply, model) {
  if (!reply) return {};
  const effort = /qwen/i.test(model) ? 'none' : /gpt-oss/i.test(model) ? 'low' : '';
  return { max_completion_tokens: reply.most, ...(effort && !reply.plain ? { reasoning_effort: effort } : {}) };
}

async function streamOpenAI({ base, key, pace, reply, model, messages, signal, alive, whole, onText, onCall, onCut, tools, temperature }) {
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;
  const response = await fetch(`${base.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({ model, messages: messages.map(toOpenAI), stream: !whole, temperature, ...shorter(reply, model), ...(tools?.length ? { tools: asFunctions(tools) } : {}) })
  });
  notePace(pace, response);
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

const claudeHeaders = (key) => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' });

async function streamClaude({ base, key, model, messages, signal, alive, whole, onText, onCall, onCut, tools, temperature, most }) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const turns = messages.filter((m) => m.role !== 'system' && (m.content || m.images?.length));
  // A chat has to open with the user.
  while (turns[0]?.role === 'assistant') turns.shift();
  const response = await fetch(`${base}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...claudeHeaders(key) },
    signal,
    body: JSON.stringify({
      model,
      max_tokens: most || (whole ? 16000 : 64000),
      stream: !whole,
      // What was already sent costs a tenth and does not count to the limits.
      cache_control: { type: 'ephemeral' },
      ...(system ? { system } : {}),
      ...(temperature === undefined ? {} : { temperature }),
      ...(tools?.length ? { tools: tools.map(({ name, description, parameters }) => ({ name, description, input_schema: parameters })) } : {}),
      messages: turns.map(({ role, content, images }) => ({
        role,
        content: !images?.length ? content : [
          ...images.map((url) => {
            const [, type, data] = url.match(/^data:([^;]+);base64,(.*)$/s) || [];
            return { type: 'image', source: { type: 'base64', media_type: type, data } };
          }),
          ...(content ? [{ type: 'text', text: content }] : [])
        ]
      }))
    })
  });
  let reason = '';
  let got = false;
  const calls = [];
  await (whole ? readJSON : readSSE)(response, (event) => {
    reason = event.delta?.stop_reason || event.stop_reason || reason;
    const block = event.content_block;
    if (block?.type === 'tool_use') calls[event.index] = { name: block.name, args: '' };
    if (event.delta?.type === 'text_delta' && event.delta.text) { got = true; onText(event.delta.text); }
    if (event.delta?.type === 'input_json_delta' && calls[event.index]) calls[event.index].args += event.delta.partial_json;
    for (const part of event.type === 'message' ? event.content : []) {
      if (part.type === 'text' && part.text) { got = true; onText(part.text); }
      if (part.type === 'tool_use') calls.push({ name: part.name, args: part.input });
    }
  }, alive);
  if (reason === 'refusal') throw new Error('Claude declined to answer this one. Reword it, or retry with another model.');
  if (LENGTH.test(reason)) onCut();
  const made = calls.filter(Boolean);
  made.forEach((call) => onCall(call.name, call.args));
  if (!made.length && !got) emptyReply('Claude', reason === 'end_turn' ? '' : reason);
}

// OpenAI's own API. Its newest models take tools only here, not in the older
// chat one that the other providers copy.
async function streamResponses({ base, key, model, messages, signal, alive, whole, onText, onCall, onCut, tools, temperature }) {
  const instructions = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const response = await fetch(`${base}/responses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    signal,
    body: JSON.stringify({
      model,
      stream: !whole,
      store: false, // the chat is kept here, not there
      ...(instructions ? { instructions } : {}),
      ...(temperature === undefined ? {} : { temperature }),
      ...(tools?.length ? { tools: tools.map(({ name, description, parameters }) => ({ type: 'function', name, description, parameters, strict: false })) } : {}),
      input: messages.filter((m) => m.role !== 'system').map(({ role, content, images }) => ({
        role,
        content: !images?.length ? content : [...(content ? [{ type: 'input_text', text: content }] : []), ...images.map((url) => ({ type: 'input_image', image_url: url }))]
      }))
    })
  });
  let reason = '';
  let got = false;
  const ended = (result) => {
    if (result?.error) throw new Error(describeError(result.error));
    reason = result?.incomplete_details?.reason || reason;
  };
  const item = (part) => {
    if (part.type === 'function_call') { got = true; onCall(part.name, part.arguments); }
  };
  await (whole ? readJSON : readSSE)(response, (event) => {
    if (event.type === 'error') throw new Error(describeError(event));
    if (event.type === 'response.output_text.delta' && event.delta) { got = true; onText(event.delta); }
    if (event.type === 'response.refusal.delta' && event.delta) { got = true; onText(event.delta); }
    if (event.type === 'response.output_item.done') item(event.item);
    if (/^response\.(completed|incomplete|failed)$/.test(event.type)) ended(event.response);
    if (event.object === 'response' && event.output) {
      ended(event);
      for (const part of event.output) {
        item(part);
        for (const piece of part.type === 'message' ? part.content : []) if (piece.text || piece.refusal) { got = true; onText(piece.text || piece.refusal); }
      }
    }
  }, alive);
  if (reason === 'max_output_tokens') onCut();
  if (!got) emptyReply('OpenAI', reason);
}

function dispatch(entry, settings, request) {
  switch (entry.provider) {
    case 'puter':
      return streamPuter(request);
    case 'gemini':
      return streamGemini({ ...request, key: settings.geminiKey.trim() });
    case 'anthropic':
      return streamClaude({ ...request, base: PROVIDERS.anthropic.base, key: settings.anthropicKey.trim() });
    case 'openai':
      return streamResponses({ ...request, base: PROVIDERS.openai.base, key: settings.openaiKey.trim() });
    case 'custom':
      return streamOpenAI({ ...request, base: settings.customBase.trim(), key: settings.customKey.trim() });
    case 'ollama':
      return streamOllama({ ...request, base: ollamaBase(settings.ollamaUrl) });
    default:
      return streamOpenAI({ ...request, base: PROVIDERS[entry.provider].base, key: settings[`${entry.provider}Key`].trim() });
  }
}

const NO_TOOLS = 'No tools or functions are available here. Do not call any: answer in plain text.';
// What providers say when a model and the request disagree about tools.
const BAD_CALL = /parse (the )?tool call|tool call arguments/i;
const TOOL_TROUBLE = /parse (the )?tool call|tool call arguments|tool choice|tool_use_failed|not in request\.tools|failed to call a function|unexpected_tool_call|malformed_function_call|(tools?|function[ _]?calling|functions?)\b[^.]{0,40}(not supported|unsupported|not enabled|not available)|(not support|unsupported)[^.]{0,40}(tools?|functions?)\b/i;

function spellOut({ messages, tools }, garbled) {
  const [first, ...rest] = messages;
  if (first?.role !== 'system') return messages;
  const does = first.content.includes(tools[0].description) ? '' : `\nWhat they do:\n${tools.map((t) => `- ${t.name}: ${t.description}`).join('\n')}`;
  // The provider threw the last call away because it was not proper JSON.
  const care = garbled ? '\nYour last tool call was not valid JSON and was lost. Write it as text in the <tool_call> form, with every quote inside a value as \\" and every line break as \\n. Split a long file into several write_file calls with "append": true.' : '';
  return [{ ...first, content: first.content + does + care }, ...rest];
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

// A new key or plan may allow more, so what was learned about the old is dropped.
export function forgetLimits() {
  [paces, replies, rooms].forEach((learned) => learned.clear());
}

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
    if (request.reply && !request.reply.plain && /reasoning/i.test(message)) {
      request.reply.plain = true; // this model cannot be told how much to think
      return attempt(entry, settings, request);
    }
    // Older Claude models write less at once, and say how much.
    const most = Number(/max_tokens: \d+ > (\d+)/.exec(message)?.[1]);
    if (most && !request.most) return attempt(entry, settings, { ...request, most });
    const call = failedCall(error);
    if ((request.tools?.length || request.spelled) && call) return request.onCall(call.name, call.args);
    if (!TOOL_TROUBLE.test(message)) throw error;
    // A model that takes no tool list still follows the written form, and then
    // needs to read there what each tool does.
    if (request.tools?.length) return attempt(entry, settings, { ...request, tools: [], spelled: true, messages: spellOut(request, BAD_CALL.test(message)) });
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
  if (provider === 'anthropic') {
    const response = await fetch(`${base}/models?limit=1000`, { headers: claudeHeaders(key), signal });
    await check(response);
    return (await response.json()).data.map((m) => m.id); // newest first
  }
  const headers = key ? { Authorization: `Bearer ${key}` } : {};
  // OpenRouter lists its models to anyone, so the key is checked on its own.
  if (provider === 'openrouter') await check(await fetch(`${base}/key`, { headers, signal }));
  const response = await fetch(`${base}/models`, { headers, signal });
  await check(response);
  const ids = (await response.json()).data.map((m) => m.id).filter((id) => !/whisper|tts|embed|guard/i.test(id));
  if (provider !== 'openai') return ids.sort();
  return ids.filter((id) => /^(gpt|o\d|chatgpt)/.test(id) && !/audio|image|realtime|transcribe|instruct|search|\d{4}-\d\d-\d\d$/.test(id)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
}

const BUSY = new Set([429, 500, 502, 503, 529]);
const pause = (ms, signal) => abortable(new Promise((resolve) => setTimeout(resolve, ms)), signal);

// Asks a local model which kind of help a message needs. Its reply is held to
// the listed choices, so even a small model cannot wander. Null when it fails.
export async function chooseRoute(address, model, message, choices, signal) {
  const names = Object.keys(choices);
  try {
    const response = await fetch(`${ollamaBase(address)}/api/chat`, {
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

// Native calls are handed on in the written form the app already reads. Arguments
// that are not JSON, or were cut short, go as they are so they are asked again.
const writtenCalls = (calls, cut) => calls.map(({ name, arguments: args, said }) => (args ? `<tool_call>${JSON.stringify({ name, arguments: args })}</tool_call>`
  : `<tool_call>{"name":${JSON.stringify(name)},"arguments":${said}${cut ? '' : '</tool_call>'}`)).join('\n');

// The reply is what is too big, not the request, so that is what shrinks.
function shorterReply(error, request) {
  if (!LONGEST_REPLY.test(error.message) || !/too large/i.test(error.message)) return false;
  const most = Math.floor(Number(/limit:? ([\d,]+)/i.exec(error.message)?.[1].replace(/,/g, '')) * 0.9);
  if (!(most >= 100) || replies.get(request.entry.id)?.most <= most) return false;
  replies.set(request.entry.id, { most });
  request.askForBrevity();
  request.onFit?.('reply');
  return true;
}

// Too big for this key or model: sent again, smaller.
function shorterRequest(error, request) {
  if (error.status !== 413 && !TOO_BIG.test(error.message)) return false;
  const { entry } = request;
  const size = weigh(request.messages, request.tools);
  const room = Math.floor(size * share(error.message));
  const less = fit(request.messages, request.tools, room);
  if (request.fitted >= 3 || weigh(less.messages, less.tools) >= size) {
    throw new Error(`This is more than ${entry.source} accepts at once for ${entry.model}, even shortened. Send a shorter message or fewer files, or pick another model. (${error.message.slice(0, 200)})`);
  }
  request.fitted += 1;
  rooms.set(entry.id, room);
  Object.assign(request, less);
  if (request.fitted === 1) request.onFit?.();
  return true;
}

// A wait this long is a daily limit, and asking again only uses up more of it.
function usedUp(error, entry) {
  const minutes = Math.ceil(error.wait / 60000);
  const kind = /per day|\b[RT]PD\b/i.test(error.message) ? 'daily limit' : 'limit';
  return new Error(`${entry.source}'s ${kind} for ${entry.model} is used up. It frees up in about ${minutes >= 90 ? `${Math.round(minutes / 60)} hours` : `${minutes} minutes`}. Other models have limits of their own, so you can switch and carry on.`);
}

/** After a failed try: returns when the request should be sent again, and
 * throws what to show when it should not. */
async function recover(error, request, stalled) {
  const { entry, signal, received, onWait } = request;
  if (signal.aborted) throw error;
  if (!received && (shorterReply(error, request) || shorterRequest(error, request))) return;
  // A limit with a stated wait is sat out, not shown as a failure.
  if (!stalled && !received && error.wait > 0 && error.wait <= 65000 && request.limited < 4) {
    request.limited += 1;
    onWait?.(Math.ceil(error.wait / 1000));
    return pause(Math.min(timeouts().retry ?? Infinity, error.wait + 500), signal);
  }
  if (error.wait > 65000) throw usedUp(error, entry);
  // An overloaded provider often answers a moment later.
  if (!stalled && !received && BUSY.has(error.status)) {
    if (request.retried) throw new Error(`${error.message} ${entry.source} is busy or out of quota: try again shortly or pick a lighter model.`);
    request.retried = true;
    return pause(timeouts().retry ?? 2000, signal);
  }
  if (!stalled) throw error;
  if (received) throw new Error('The reply stopped partway: the model went silent. Try Regenerate.');
  if (request.whole) throw new Error(`No reply from ${entry.source}. Check your connection, key and model ID, or any VPN or antivirus that filters web traffic.`);
  // A stream that never says anything is asked again for the reply in one piece,
  // which gets through proxies and antivirus tools that hold streams back.
  request.whole = true;
}

// How long one try may take to start, and to go on.
function patienceFor(entry, whole) {
  const limits = timeouts();
  // These think in silence for longer before they write.
  const { patient, slowStart } = traits(entry.provider);
  // Puter may be waiting on its sign-in window, which must not be timed out.
  const timed = entry.provider !== 'puter' || window.puter?.auth?.isSignedIn?.() === true;
  const first = whole ? limits.whole : patient || slowStart ? limits.local : limits.first;
  return { first: timed ? first : 0, idle: patient ? limits.local : limits.idle };
}

/**
 * Streams one reply, shortening the request and trying again where a limit asks for it.
 * @param {{ entry: import('./store.js').ModelEntry, settings: object, messages: object[], signal: AbortSignal,
 *   onText: (text: string) => void, temperature?: number, tools?: object[],
 *   onWait?: (seconds: number) => void, onFit?: (what?: 'reply') => void }} options
 */
export async function streamChat({ entry, settings, messages, signal, onText, temperature, tools, onWait, onFit }) {
  // What the tries so far have changed.
  const request = { entry, signal, messages, tools, onWait, onFit, received: false, whole: false, retried: false, fitted: 0, limited: 0 };
  if (rooms.has(entry.id)) Object.assign(request, fit(messages, tools, rooms.get(entry.id)));
  request.askForBrevity = () => {
    const reply = replies.get(entry.id);
    const [first, ...rest] = request.messages;
    const note = reply && `This key can only write about ${Math.round(reply.most * 0.7)} words at a time. Be brief and leave out anything not asked for. Write long code or files in parts.`;
    if (note && first?.role === 'system' && !first.content.includes(note)) request.messages = [{ ...first, content: `${note}\n\n${first.content}` }, ...rest];
  };
  request.askForBrevity();
  const early = paceWait(entry.id, weigh(request.messages, request.tools));
  if (early > 500) {
    if (early > 3000) onWait?.(Math.ceil(early / 1000));
    await pause(Math.min(timeouts().retry ?? Infinity, early), signal);
  }

  let written = '';
  let shown = 0;
  const emit = (text) => {
    request.received = true;
    written += text;
    const visible = stripThoughts(written);
    if (visible.length > shown) onText(visible.slice(shown));
    shown = visible.length;
  };
  for (;;) {
    const { first, idle } = patienceFor(entry, request.whole);
    const dog = watchdog(signal, first, idle);
    const native = [];
    let cut = false;
    try {
      await attempt(entry, settings, {
        model: entry.model, pace: entry.id, reply: replies.get(entry.id), messages: request.messages, temperature, tools: request.tools, whole: request.whole, signal: dog.signal, alive: dog.alive,
        onText: emit,
        onCall: (name, args) => { native.push({ name: String(name || '').replace(/^functions\./, ''), arguments: parseArgs(args), said: args }); },
        onCut: () => { cut = true; }
      });
      if (native.length && !written.includes('<tool_call')) emit(`${written ? '\n' : ''}${writtenCalls(native, cut)}`);
      return { cut };
    } catch (error) {
      await recover(error, request, dog.stalled());
    } finally {
      dog.done();
    }
  }
}
