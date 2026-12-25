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
const TIMEOUTS = { first: 90000, local: 180000, idle: 60000, whole: 180000 };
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

async function streamPuter({ model, messages, signal, alive, whole, onText, temperature }) {
  if (!window.puter?.ai) {
    throw new Error('Puter.js did not load. Check your internet connection and restart, or choose a model from "My API Keys".');
  }
  const response = await abortable(window.puter.ai.chat(messages.map(toOpenAI), { model, stream: !whole, ...(temperature === undefined ? {} : { temperature }) }), signal);

  if (!response?.[Symbol.asyncIterator]) {
    if (response?.success === false) throw new Error(describeError(response));
    const content = response?.message?.content;
    onText(Array.isArray(content) ? content.map((part) => part.text || '').join('') : String(content ?? response ?? ''));
    return;
  }

  const iterator = response[Symbol.asyncIterator]();
  try {
    for (;;) {
      const { value, done } = await abortable(iterator.next(), signal);
      if (done) return;
      alive();
      if (value?.type === 'error' || value?.success === false) throw new Error(describeError(value));
      if (value?.text) onText(value.text);
    }
  } finally {
    iterator.return?.()?.catch?.(() => {});
  }
}

async function check(response) {
  if (response.ok) return;
  const body = await response.text().catch(() => '');
  let detail = body.slice(0, 400);
  try {
    const parsed = JSON.parse(body);
    detail = describeError(Array.isArray(parsed) ? parsed[0] : parsed);
  } catch { /* not JSON: keep the raw text */ }
  throw new Error(`HTTP ${response.status}: ${detail || response.statusText}`);
}

async function readJSON(response, onData) {
  await check(response);
  const parsed = await response.json();
  if (parsed.error) throw new Error(describeError(parsed));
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
    if (parsed.error) throw new Error(describeError(parsed));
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

async function streamOpenAI({ base, key, model, messages, signal, alive, whole, onText, temperature }) {
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;
  const response = await fetch(`${base.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({ model, messages: messages.map(toOpenAI), stream: !whole, temperature })
  });
  let reason = '';
  let got = false;
  await (whole ? readJSON : readSSE)(response, (chunk) => {
    const choice = chunk.choices?.[0];
    reason = choice?.finish_reason || reason;
    const text = choice?.delta?.content || choice?.message?.content;
    if (text) { got = true; onText(text); }
  }, alive);
  if (!got) emptyReply('The model', reason);
}

async function streamGemini({ key, model, messages, signal, alive, whole, onText, temperature }) {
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
    body: JSON.stringify({ contents, ...(temperature === undefined ? {} : { generationConfig: { temperature } }), ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}) })
  });
  let reason = '';
  let got = false;
  await (whole ? readJSON : readSSE)(response, (chunk) => {
    reason = chunk.promptFeedback?.blockReason || chunk.candidates?.[0]?.finishReason || reason;
    for (const part of chunk.candidates?.[0]?.content?.parts || []) {
      if (part.text && !part.thought) { got = true; onText(part.text); }
    }
  }, alive);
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
    default:
      return streamOpenAI({ ...request, base: PROVIDERS[entry.provider].base, key: settings[`${entry.provider}Key`].trim() });
  }
}

async function attempt(entry, settings, request) {
  try {
    await dispatch(entry, settings, request);
  } catch (error) {
    // Some models only accept their default temperature; retry once without it.
    if (request.temperature === undefined || request.signal.aborted || !/temperature/i.test(describeError(error))) throw error;
    await dispatch(entry, settings, { ...request, temperature: undefined });
  }
}

export async function streamChat({ entry, settings, messages, signal, onText, temperature }) {
  let received = false;
  // Puter may be waiting on its sign-in window, which must not be timed out.
  const timed = entry.provider !== 'puter' || window.puter?.auth?.isSignedIn?.() === true;

  // A stream that never says anything is asked again for the reply in one piece,
  // which gets through proxies and antivirus tools that hold streams back.
  for (const whole of [false, true]) {
    const limits = timeouts();
    const dog = watchdog(signal, timed ? (whole ? limits.whole : entry.provider === 'custom' ? limits.local : limits.first) : 0);
    try {
      await attempt(entry, settings, {
        model: entry.model, messages, temperature, whole, signal: dog.signal, alive: dog.alive,
        onText: (text) => { received = true; onText(text); }
      });
      return;
    } catch (error) {
      if (!dog.stalled() || signal.aborted) throw error;
      if (received) throw new Error('The reply stopped partway: the model went silent. Try Regenerate.');
      if (whole) throw new Error(`No reply from ${entry.source}. Check your connection, key and model ID, or any VPN or antivirus that filters web traffic.`);
    } finally {
      dog.done();
    }
  }
}
