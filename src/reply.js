// Writes one reply: asks the model, runs the tools it calls, and carries on
// until there is an answer.
import { $, toast } from './dom.js';
import { loadCatalog } from './catalog.js';
import { CODE_FILE, RUNNABLE_FILE, canSee, withFiles } from './files.js';
import { chooseRoute, describeError, streamChat, stripThoughts, traits } from './providers.js';
import { projectPrompt } from './projects.js';
import { CALL_IT, dropCode, factNote, handedBack, needsTools, routeTools, runaway, searchFirst, takeOver, tidy, wantsCode } from './local-model.js';
import { MAX_STEPS, availableTools, compact, laterCalls, likelyTools, nativeTools, parseCall, resultMessage, summarize, toolMemory, toolPrompt, unlessStopped, visibleText } from './tools.js';

const PERSONAS = {
  default: '',
  concise: 'Be concise. Lead with the answer. Use short sentences and skip preamble and recaps.',
  creative: 'You are an imaginative creative partner. Offer vivid, original ideas and fresh angles, and avoid clichés.',
  coder: 'You are a senior software engineer. Give correct, production-ready code, name trade-offs and edge cases briefly, and prefer the simplest design that works.'
};
// Code mode is for building things; chat mode is for talking.
const MODE_PROMPTS = {
  code: 'You are in code mode: the user is building software. Give working, complete code. When asked for a program or script (Python, C, C++ or Java), put the whole program in one fenced code block tagged with its language: the app opens it and runs it itself, so do not save it to a file, run it with a tool or ask the user to open it. Use the file tools when the user asks for files or works on an existing or multi-file project; then read a file before changing it. Keep the explanation short.',
  chat: 'You are in chat mode: talk like a friendly person. Match the length and tone of the message, so small talk gets a short, warm reply without headings or lists, and a follow-up question when it helps. Answer directly. Write code or change files only when asked for.'
};
// Programs run on the user's computer as it is, where extra libraries are rare.
const ONLY_BUILT_IN = 'A program has to run as it is on this computer, so use only what comes with the language: the standard library of Python, C, C++ or Java. Do not use libraries that must be installed first, such as SFML, SDL, Boost, pygame, numpy or requests, unless the user names that library or you have checked that it is installed. For windows, drawing and games use tkinter in Python, Swing in Java, the Win32 API in C and C++ on Windows, or one HTML page. Never invent functions, headers or packages. If something really needs a library, say so first and give the install command.';
const NO_CODE = 'This message is not about coding. Answer in words only: no code and no scripts.';
const CARRY_ON = 'Your reply was cut off at the length limit. Continue exactly where it stopped, without repeating anything.';
const ANSWER_NOW = 'You already have that result above. Do not call a tool again: answer my message now.';
const STOP_FAILING = '\n\nThree tool calls in a row have failed. Do not call another: tell the user what failed and what they can do.';

// How long a model may go on in ways that lead nowhere.
const MOST_FAILURES = 3; // tool calls failing one after another
const MOST_CARRIES = 2; // times a local model may continue a cut off reply
const MOST_SEARCHES = 2; // web searches by a local model for one reply
const SCHEMA_ROOM = 6000; // characters of tool descriptions for a tight key

/** @type {{ prefs: object, settings: () => object, streams: Map, isActive: (chat: Chat) => boolean, changed: () => void,
 *   showText: (reply: Message) => void, rebuild: (reply: Message) => void, persist: () => void, persistSoon: () => void,
 *   showFile: (file: string) => void, finished: (reply: Message, chat: Chat, written: object|null) => void }} */
let app;
export const initReplies = (hooks) => { app = hooks; };

const promptBefore = (chat, reply) => chat.messages[chat.messages.indexOf(reply) - 1]?.content || '';

function systemPrompt() {
  const { persona, customPrompt } = app.prefs;
  return persona === 'custom' ? customPrompt.trim() : PERSONAS[persona] || '';
}

function addToSystem(messages, text) {
  if (messages[0]?.role !== 'system') messages.unshift({ role: 'system', content: '' });
  messages[0] = { ...messages[0], content: [messages[0].content, text].filter(Boolean).join('\n\n') };
}

/** The chat up to a reply, as the model gets it. Each Arena lane sees its own
 * earlier answers, not the other model's. */
function historyFor(chat, reply, entry) {
  const vision = canSee(entry);
  let end = chat.messages.indexOf(reply);
  while (reply.arena && chat.messages[end - 1]?.arena === reply.arena) end -= 1;
  const before = chat.messages.slice(0, end);
  const lane = reply.lane || 0;
  const hasLane = new Set(before.filter((m) => m.arena && (m.lane || 0) === lane && m.content).map((m) => m.arena));
  const inLane = (m) => !m.arena || (m.lane || 0) === (hasLane.has(m.arena) ? lane : 0);
  // A reply stopped or failed before it said anything still closes its request;
  // left out, the model takes that request as waiting and goes back to it.
  const ended = (m) => m.content || m.stopped || m.error || m.tools?.length;
  // What tools returned long ago is recalled only briefly.
  const recent = new Set(before.filter((m) => m.tools?.length).slice(-2));
  const said = (m) => (m.role === 'user' ? m.content
    : (stripThoughts(m.content) || '(That request ended without an answer and is over.)') + toolMemory(m.tools, recent.has(m) ? 1500 : 300));
  const history = before
    .filter((m) => m.role === 'user' || (ended(m) && inLane(m)))
    .map((m) => ({ role: m.role, content: withFiles(said(m), m.files), images: vision ? m.images : undefined }));

  const folder = chat.folder && `The user shared the folder "${chat.folder.name}". Use these files to answer.\n\n${withFiles('', chat.folder.files)}`;
  const latest = (role) => before.findLast((m) => m.role === role)?.content;
  const coding = app.prefs.mode !== 'chat' || wantsCode(latest('user') || '', latest('assistant'));
  const system = [MODE_PROMPTS[app.prefs.mode] || MODE_PROMPTS.code, coding && ONLY_BUILT_IN, systemPrompt(), projectPrompt(chat), folder].filter(Boolean).join('\n\n');
  if (system) history.unshift({ role: 'system', content: system });
  return history;
}

// The tools a message gets. Arena only compares answers, so neither side acts.
async function toolsFor(turn, only) {
  const { reply, entry, asked, signal, kind } = turn;
  if (reply.arena) return [];
  const offered = await unlessStopped(availableTools(), signal);
  if (only) return offered.filter((tool) => only.includes(tool.name));
  if (kind.native && !needsTools(asked)) return [];
  if (!kind.local) return offered;
  const choose = (choices) => chooseRoute(app.settings().ollamaUrl, entry.model, asked, choices, signal);
  return unlessStopped(routeTools(asked, offered, choose), signal);
}

/** Everything one reply keeps track of while it is written. */
async function prepare(chat, reply, entry, signal, only) {
  const asked = promptBefore(chat, reply);
  const turn = {
    chat, reply, entry, signal, asked, only,
    kind: traits(entry.provider),
    messages: historyFor(chat, reply, entry),
    step: 0,
    continuing: false, // the next part belongs straight after the last
    reminded: false, // told once to use the tool it only named
    taken: false, // a command it only wrote down was run for it
    circled: false, // told once to stop repeating itself
    carried: 0, // times a cut off reply was asked to continue
    failures: 0, // tool calls that failed one after another
    made: new Set(), // calls already made
    queued: [], // further calls from the same part, still to run
    answers: [], // their results, sent back together
    spoken: '', // the part that made them
    searches: [], // what searches returned, to check the answer against
    written: null // the last program the model saved to a file
  };
  turn.tools = await toolsFor(turn, only);
  turn.names = turn.tools.map((tool) => tool.name);
  const earlier = chat.messages[chat.messages.indexOf(reply) - 2]?.content;
  turn.plain = turn.kind.local && !wantsCode(asked, earlier);
  if (turn.plain) addToSystem(turn.messages, NO_CODE);
  if (turn.tools.length) addToSystem(turn.messages, toolPrompt(turn.tools, turn.kind.local, turn.kind.native));
  return turn;
}

const say = (turn, ...pairs) => pairs.forEach(([role, content]) => turn.messages.push({ role, content }));

/** The next thing to act on: a call still waiting, a search made straight away,
 * or what the model writes. */
async function nextPart(turn, reveal) {
  const { reply, entry, signal, kind, tools } = turn;
  const before = !reply.content ? '' : turn.continuing ? reply.content : `${reply.content}\n\n`;
  turn.continuing = false;
  const part = { before, raw: '', cut: false, halted: false, call: turn.queued.shift() };
  if (part.call) return part;
  const direct = !turn.step && kind.local && !turn.only ? searchFirst(turn.asked, tools) : null;
  if (direct) {
    part.raw = `<tool_call>${JSON.stringify({ name: direct.name, arguments: direct.args })}</tool_call>`;
    return part;
  }

  const halt = new AbortController(); // the app's own stop, for a model repeating itself
  const native = nativeTools(tools);
  try {
    const { cut } = await streamChat({
      entry,
      settings: app.settings(),
      messages: kind.local ? turn.messages : compact(turn.messages, kind.tight),
      signal: kind.local ? AbortSignal.any([signal, halt.signal]) : signal,
      temperature: app.prefs.useTemperature ? app.prefs.temperature : undefined,
      tools: kind.tight ? likelyTools(native, turn.asked, SCHEMA_ROOM) : native,
      onFit: (what) => toast(what === 'reply' ? `${entry.source} only lets this key write a little per minute, so long replies arrive in parts.` : `Older parts of this chat were shortened to fit ${entry.source}'s limit.`),
      onWait: (seconds) => toast(`${entry.source} rate limit: going on in ${seconds} seconds.`),
      onText: (text) => {
        if (signal.aborted || halt.signal.aborted) return;
        part.raw += text;
        const once = kind.local ? runaway(part.raw) : null;
        if (once !== null) {
          part.raw = once;
          halt.abort();
        }
        const shown = tools.length ? visibleText(part.raw) : part.raw;
        const visible = kind.local ? tidy(shown) : shown;
        if (visible) reply.content = before + visible;
        app.persistSoon();
        reveal();
      }
    });
    part.cut = cut;
  } catch (error) {
    if (!halt.signal.aborted || signal.aborted) throw error;
  }
  part.halted = halt.signal.aborted; // what it said once stands
  return part;
}

/** The tool call in a part, or null when it is an answer. */
function findCall(turn, part) {
  if (part.call) return part.call;
  const { kind, names, signal } = turn;
  if (!names.length || signal.aborted) return null;
  let call = parseCall(part.raw, names);
  if (call && !call.broken && !kind.local) turn.queued.push(...laterCalls(part.raw, call, names));
  // A command quoted after it has run is not run a second time.
  if (!call && kind.local && !turn.taken && !turn.made.size && !part.cut && !part.halted && turn.step < MAX_STEPS) {
    call = takeOver(part.raw, turn.asked, names);
    turn.taken = !!call;
  }
  turn.spoken = turn.queued.length ? part.raw : call?.raw || '';
  return call;
}

/** Whether a part without a call needs another: a reminder to use its tools, or
 * the rest of a reply that was cut off. */
function askAgain(turn, part) {
  const { reply, kind, names, signal } = turn;
  if (part.halted || signal.aborted || turn.step >= MAX_STEPS) return false;
  if (!part.cut) {
    const idle = names.length && !turn.reminded && !(kind.local && turn.made.size);
    if (!idle || !handedBack(part.raw, names)) return false;
    turn.reminded = true;
    reply.content = part.before.trimEnd();
    say(turn, ['assistant', part.raw], ['user', CALL_IT]);
    return true;
  }
  if (kind.local && turn.carried >= MOST_CARRIES) return false;
  turn.carried += 1;
  turn.continuing = true;
  say(turn, ['assistant', part.raw], ['user', CARRY_ON]);
  return true;
}

/** Whether to stop here instead of making the call. */
function givesUp(turn) {
  if (turn.step >= MAX_STEPS) {
    turn.reply.error = `Stopped after ${MAX_STEPS} tool steps. Ask it to continue.`;
    return true;
  }
  if (turn.failures < MOST_FAILURES) return false;
  turn.reply.content ||= 'I stopped after three tool calls in a row failed. The steps above show why.';
  return true;
}

const callKey = (call) => `${call.name} ${JSON.stringify(call.args)}`;

// A small model can go round in circles, making the same call again.
function isRepeat(turn, call) {
  if (!turn.kind.local || call.broken) return false;
  return turn.made.has(callKey(call)) || (call.name === 'web_search' && turn.searches.length >= MOST_SEARCHES);
}

/** Tells it once to answer with what it has. False when it was told already. */
function toldToAnswer(turn, call) {
  const { reply } = turn;
  if (turn.circled) {
    const last = reply.tools?.at(-1)?.output || '';
    reply.content ||= last ? `\`\`\`\n${last.slice(0, 1500)}\n\`\`\`` : 'The model kept repeating itself, so I stopped it.';
    return false;
  }
  turn.circled = true;
  say(turn, ['assistant', call.raw], ['user', ANSWER_NOW]);
  return true;
}

// Why a call cannot be made at all, or ''. Only what was offered may run.
function refusal(turn, part, call) {
  // One with no closing tag ran out of room before it was finished.
  if (call.broken && (part.cut || !/<\/(tool_call|function_call)>/.test(part.raw))) {
    return 'Your tool call was cut off at the length limit and did not run. Send a shorter one: write a long file in several write_file calls, using "append": true after the first.';
  }
  if (call.broken) return 'The tool call was not valid JSON. Send it again.';
  return turn.names.includes(call.name) ? '' : `The tool ${call.name} is not available here. Use only the listed tools.`;
}

async function runCall(turn, part, call, shown) {
  const refused = refusal(turn, part, call);
  if (refused) return { ok: false, output: refused };
  try {
    return await unlessStopped(window.omni.agent.call(call.name, call.args), turn.signal);
  } catch (error) {
    if (turn.signal.aborted) window.omni.agent.cancel(); // ends the command itself too
    Object.assign(shown, { ok: false, output: 'Stopped' });
    throw error;
  }
}

// A file a tool wrote can be opened from its step, and the last program written
// opens in the app. The linked editor follows along.
function noteWritten(turn, call, shown) {
  const { path, content, append } = call.args || {};
  const extension = String(path || '').match(CODE_FILE)?.[1].toLowerCase();
  if (!/(write|create|save)\w*file/i.test(call.name) || !extension || typeof content !== 'string') return;
  if (!append) turn.written = { lang: extension, code: content };
  if (RUNNABLE_FILE.test(path)) shown.file = String(path);
  const { linkedEditor } = app.prefs;
  if (linkedEditor && window.omni.files) window.omni.files.openIn(linkedEditor, [String(path)]);
}

/** Makes a call, shows it as a step of the reply, and queues what the model is told. */
async function useTool(turn, part, call) {
  const { reply, chat } = turn;
  turn.made.add(callKey(call));
  const shown = { name: call.name, summary: summarize(call) };
  (reply.tools ||= []).push(shown);
  app.rebuild(reply);
  const result = await runCall(turn, part, call, shown);
  Object.assign(shown, { ok: result.ok, output: result.output.slice(0, 4000), ...(result.undo ? { undo: result.undo } : {}) });
  if (result.ok) noteWritten(turn, call, shown);
  if (result.show) shown.file = result.show;
  app.persist();
  app.rebuild(reply);
  if (turn.signal.aborted) throw new Error('Stopped');
  if (result.show && app.isActive(chat)) app.showFile(result.show);

  turn.failures = result.ok ? 0 : turn.failures + 1;
  if (call.name === 'web_search' && result.ok) turn.searches.push(result.output);
  turn.answers.push(resultMessage(call.name, result) + (turn.failures >= MOST_FAILURES ? STOP_FAILING : ''));
  if (!turn.queued.length) say(turn, ['assistant', turn.spoken], ['user', turn.answers.splice(0).join('\n\n')]);
}

async function converse(turn, reveal) {
  const { reply, kind } = turn;
  for (; ; turn.step += 1) {
    const part = await nextPart(turn, reveal);
    const call = findCall(turn, part);
    if (!call) {
      if (askAgain(turn, part)) continue;
      return;
    }
    // The call itself is shown as a step, not as part of the answer.
    const said = kind.local ? tidy(call.before || '') : call.before;
    reply.content = said ? part.before + said : part.before.trimEnd();
    if (givesUp(turn)) return;
    if (isRepeat(turn, call)) {
      if (!toldToAnswer(turn, call)) return;
    } else {
      await useTool(turn, part, call);
    }
  }
}

function finish(turn) {
  const { reply, chat, entry, kind, signal } = turn;
  if (turn.plain) reply.content = dropCode(reply.content);
  if (kind.local && reply.content && !signal.aborted) reply.content += factNote(reply.content, turn.searches);
  if (!reply.content && !reply.tools) reply.error = 'The model returned an empty response.';
  else if (entry.provider === 'puter') estimateCost(reply, entry, chat);
}

// Says what is taking so long while nothing has arrived.
function watchWait(reply, entry) {
  const started = Date.now();
  return setInterval(() => {
    const note = $(`.message[data-id="${reply.id}"] .waiting`);
    const seconds = Math.round((Date.now() - started) / 1000);
    if (!note || seconds < 5) return;
    note.textContent = `Waiting for ${entry.source}… ${seconds}s${seconds < 20 ? '' : '. It is slow right now: press Stop to try a lighter model.'}`;
  }, 1000);
}

// Shows text a little each frame, so bursts arrive smoothly.
function revealer(reply, stream) {
  let frame = 0;
  const reveal = () => {
    frame = 0;
    const behind = reply.content.length - stream.shown;
    if (behind <= 0) return;
    stream.shown += app.prefs.reduceMotion ? behind : Math.max(2, Math.ceil(behind / 10));
    app.showText(reply);
    frame = requestAnimationFrame(reveal);
  };
  return { ask: () => { frame ||= requestAnimationFrame(reveal); }, end: () => cancelAnimationFrame(frame) };
}

/**
 * Writes a reply into the chat and settles when it is done, stopped or failed;
 * what went wrong is left on the reply itself.
 * @param {{ only?: string[], background?: boolean }} [options] only names the
 *   tools it may use: a scheduled one gets no way to change things.
 */
export async function writeReply(chat, reply, entry, { only, background } = {}) {
  const stream = { chatId: chat.id, controller: new AbortController(), shown: 0, background };
  const { signal } = stream.controller;
  app.streams.set(reply.id, stream);
  if (app.isActive(chat)) app.rebuild(reply);
  app.changed();
  const waiting = watchWait(reply, entry);
  const reveal = revealer(reply, stream);
  try {
    const turn = await prepare(chat, reply, entry, signal, only);
    await converse(turn, reveal.ask);
    finish(turn);
    if (!signal.aborted && !background) app.finished(reply, chat, turn.written);
  } catch (error) {
    if (signal.aborted) {
      reply.stopped = true;
    } else {
      reply.error = describeError(error);
      console.warn('Generation failed:', reply.error);
    }
  } finally {
    clearInterval(waiting);
    reveal.end();
    app.streams.delete(reply.id);
    app.persist();
    app.showText(reply);
    app.changed();
  }
}

// Puter reports no per-reply price, so this uses about 4 characters per token.
async function estimateCost(reply, entry, chat) {
  const sent = historyFor(chat, reply, entry).reduce((sum, m) => sum + m.content.length, 0);
  try {
    const model = (await loadCatalog()).find((m) => m.id === entry.model || m.aliases.includes(entry.model));
    if (!model || !chat.messages.includes(reply)) return;
    reply.cost = (sent * model.rates[0] + reply.content.length * model.rates[1]) / 4e6;
    app.persist();
    if (!app.streams.has(reply.id)) app.rebuild(reply);
  } catch (error) {
    console.warn('No price for this reply', error);
  }
}
