import * as store from './store.js';
import { showWhatsNew } from './whats-new.js';
import { initWorkspace } from './workspace.js';
import { availableTools, unlessStopped, toolPrompt, nativeTools, visibleText, parseCall, summarize, resultMessage, toolChips, toolMemory, handedBack, searchFirst, needsTools, likelyTools, runaway, laterCalls, compact, takeOver, routeTools, tidy, factNote, wantsCode, dropCode, CALL_IT, MAX_STEPS } from './tools.js';
import { listModels, setAddedModels, streamChat, describeError, listProviderModels, stripThoughts, loadOllama, warmOllama, chooseRoute, forgetLimits } from './providers.js';
import { initProjects, currentProject, allProjects, projectPrompt, mergeProjects, toggleProjectMenu } from './projects.js';
import { due, dayKey } from './schedule.js';
import { initLibrary, openLibrary } from './ollama-library.js';
import { loadCatalog } from './catalog.js';
import { renderMarkdown, escapeHtml, copyButton } from './markdown.js';
import { ACCENTS, BACKGROUNDS, HEX, accentColour, applyAppearance, slidePill, selectSegment, initSpotlight } from './appearance.js';
import { initCanvas, openCanvas, runInWindow, canvasKind, closeAsk, setCanvasOpen, isCanvasOpen } from './canvas.js';
import { initVoice } from './voice.js';
import { DOCUMENT_EXTENSIONS, readDocument, readFolder } from './documents.js';
import { initExtras, openToolbox, applyNative } from './extras.js';
import { initSpotify } from './spotify.js';
import { TEXT_EXTENSIONS, IMAGE_TYPES, MAX_TEXT_CHARS, supportsImages, extensionOf, withFiles } from './files.js';

const $ = (selector) => document.querySelector(selector);

const PERSONAS = {
  default: '',
  concise: 'Be concise. Lead with the answer. Use short sentences and skip preamble and recaps.',
  creative: 'You are an imaginative creative partner. Offer vivid, original ideas and fresh angles, and avoid clichés.',
  coder: 'You are a senior software engineer. Give correct, production-ready code, name trade-offs and edge cases briefly, and prefer the simplest design that works.'
};

const SUGGESTIONS = {
  chat: [
    ['ph-chats-circle', 'Just chat', "Hey! Let's just chat. Ask me something about my day."],
    ['ph-compass', 'Help me decide', "I'm trying to decide something. Ask me a few questions first. It's about "],
    ['ph-calendar-check', 'Plan my day', 'Help me plan my day. Here is what I need to do: '],
    ['ph-popcorn', 'Recommend something', 'Recommend something to watch, read or play. Ask what I like first.'],
    ['ph-puzzle-piece', 'Play a word game', "Let's play a quick word game. Pick one and explain it in two lines."],
    ['ph-text-aa', 'Tighten my writing', 'Rewrite this to be clearer and shorter:\n\n']
  ],
  code: [
    ['ph-code', 'Build an HTML demo', 'Create a single-file HTML page with an animated analog clock.'],
    ['ph-bug', 'Debug an error', 'Help me debug this error:\n\n'],
    ['ph-terminal-window', 'Write a script', 'Write a Python script that '],
    ['ph-book-open', 'Explain this code', 'Explain what this code does:\n\n'],
    ['ph-magnifying-glass', 'Review my code', 'Review this code for bugs:\n\n'],
    ['ph-game-controller', 'Make a small game', 'Create a single-file HTML snake game.']
  ]
};
// One press to keep a casual talk going.
const QUICK_REPLIES = ['Tell me more', 'Say it more simply', 'What do you think?', 'Give me an example'];

const MAX_ATTACHMENTS = 6;

let chats = store.loadChats();
const usedBefore = store.usedBefore();
let settings = store.loadSettings();
if (store.lockedKeys().length) setTimeout(() => toast('A saved API key could not be decrypted. Enter it again in Settings.'), 1500);
const prefs = store.loadPrefs();
let activeId = chats.some((c) => c.id === prefs.activeChatId) ? prefs.activeChatId : null;
const streams = new Map(); // messageId -> { chatId, controller, shown }
let attachments = [];
let pendingFolder = null; // picked before the chat exists
let renamingId = null;
let confirmDeleteId = null;
let editingId = null;
let pinnedToBottom = true;
let lastTop = 0; // where the chat was at its last scroll
let saveTimer = 0;
let saveWarned = false;

setAddedModels(prefs.added);
const HEAVY = '<span class="heavy">drains free credit fast</span>';
const canSee = (entry) => entry.images ?? supportsImages(entry.model);

const activeChat = () => chats.find((c) => c.id === activeId) || null;
// A scheduled prompt answering in another chat does not hold this one up.
const isBusy = () => [...streams.values()].some((s) => !s.background || s.chatId === activeId);

/* ---------- persistence and feedback ---------- */

function persist() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  if (store.saveChats(chats)) {
    saveWarned = false;
  } else if (!saveWarned) {
    saveWarned = true;
    toast('Local storage is full, so recent changes are not saved. Export and delete old chats.');
  }
}

function persistSoon() {
  if (!saveTimer) saveTimer = setTimeout(persist, 600);
}

const persistPrefs = () => store.savePrefs(prefs);

let toastTimer = 0;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3800);
}

/* ---------- models ---------- */

function currentModel() {
  const models = listModels(settings);
  return models.find((m) => m.id === prefs.model) || models[0];
}

const badgeClass = (badge) => `badge badge-${badge.toLowerCase()}`;

function modelB() {
  const models = listModels(settings);
  return models.find((m) => m.id === prefs.modelB) || models[3];
}

const SLOTS = {
  A: { suffix: '', key: 'model', current: currentModel },
  B: { suffix: 'B', key: 'modelB', current: modelB }
};

function renderModelPill() {
  for (const { suffix, current } of Object.values(SLOTS)) {
    const model = current();
    // Puter names carry a vendor prefix; in "mistral:7b" that part is the model.
    $(`#modelName${suffix}`).textContent = model.provider === 'puter' ? model.model.replace(/^[a-z-]+:/, '') : model.model;
    $(`#modelPill${suffix}`).title = model.model;
    $(`#modelBadge${suffix}`).textContent = model.badge;
    $(`#modelBadge${suffix}`).className = badgeClass(model.badge);
  }
  applyImageSupport();
  updateStatus();
}

function renderModelMenu(slot) {
  const selected = SLOTS[slot].current().id;
  let group = '';
  $(`#modelMenu${SLOTS[slot].suffix}`).innerHTML = listModels(settings).map((m) => {
    const heading = m.group === group ? '' : `<div class="menu-group">${escapeHtml(group = m.group)}</div>`;
    const active = m.id === selected;
    return `${heading}<button class="menu-item${active ? ' active' : ''}" role="option" aria-selected="${active}" data-model="${escapeHtml(m.id)}">
      <i class="${active ? 'ph-fill ph-check-circle' : 'ph ph-circle'}"></i>
      <span class="menu-name">${escapeHtml(m.model)}${m.provider === 'puter' ? '' : `<small>${escapeHtml(m.source)}</small>`}${m.heavy ? HEAVY : ''}</span>
      <span class="${badgeClass(m.badge)}">${m.badge}</span>
    </button>`;
  }).join('') + '<button class="menu-item add-more" data-add><i class="ph-bold ph-plus"></i><span class="menu-name">Add more models</span></button>'
    + '<button class="menu-item add-more" data-ollama><i class="ph ph-hard-drives"></i><span class="menu-name">Download Ollama models</span></button>';
}

function warm(id) {
  if (!id?.startsWith('ollama|')) return;
  const name = id.slice('ollama|'.length);
  warmOllama(settings.ollamaUrl, name, () => toast(`Loading ${name} into memory. The first reply takes longer.`));
}

function setModel(id, slot = 'A') {
  prefs[SLOTS[slot].key] = id;
  persistPrefs();
  renderModelPill();
  warm(id);
}

function toggleModelMenu(open, slot = 'A') {
  const { suffix } = SLOTS[slot];
  const menu = $(`#modelMenu${suffix}`);
  const next = open ?? !menu.classList.contains('open');
  if (next) {
    renderModelMenu(slot);
    // Ollama may have been started or given a new model since.
    loadOllama(settings.ollamaUrl).then(() => { if (menu.classList.contains('open')) renderModelMenu(slot); });
  }
  menu.classList.toggle('open', next);
  $(`#modelPill${suffix}`).setAttribute('aria-expanded', String(next));
}

const closeMenus = () => Object.keys(SLOTS).forEach((slot) => toggleModelMenu(false, slot));

// The model button's tooltip: its full name, or why it cannot answer now.
function updateStatus() {
  const models = prefs.arena ? [currentModel(), modelB()] : [currentModel()];
  let trouble = '';
  if (!navigator.onLine && models.some((m) => !['custom', 'ollama'].includes(m.provider))) trouble = 'Offline';
  else if (!window.puter?.ai && models.some((m) => m.provider === 'puter')) trouble = 'Puter.js not loaded';
  $('#modelPill').title = trouble || currentModel().model;
}

function setArena(on) {
  prefs.arena = on;
  persistPrefs();
  applyArena();
}

function applyArena() {
  document.body.classList.toggle('arena', prefs.arena);
  $('#arenaBtn').classList.toggle('active', prefs.arena);
  $('#arenaBtn').setAttribute('aria-pressed', String(prefs.arena));
  $('#arenaBtn i').className = prefs.arena ? 'ph-fill ph-columns' : 'ph ph-columns';
  applyImageSupport();
  updateStatus();
}

/* ---------- sidebar ---------- */

function dayLabel(time) {
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  if (time >= startOfToday) return 'Today';
  if (time >= startOfToday - 86400000) return 'Yesterday';
  return 'Earlier';
}

function renderSidebar() {
  const query = $('#searchInput').value.trim().toLowerCase();
  const project = currentProject();
  const visible = chats
    .filter((c) => !project || c.project === project.id)
    .filter((c) => !query || c.title.toLowerCase().includes(query)
      || c.messages.some((m) => m.content.toLowerCase().includes(query)))
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updatedAt - a.updatedAt);

  let label = '';
  $('#chatList').innerHTML = visible.map((chat) => {
    const day = chat.pinned ? 'Pinned' : dayLabel(chat.updatedAt);
    const heading = day === label ? '' : `<div class="list-label">${(label = day)}</div>`;
    const active = chat.id === activeId;
    const icon = active ? 'ph-fill ph-chat-circle' : 'ph ph-chat-circle';
    if (chat.id === renamingId) {
      return `${heading}<div class="chat-row active" data-id="${chat.id}"><i class="${icon}"></i>
        <input class="rename-input" value="${escapeHtml(chat.title)}" maxlength="120" spellcheck="false"></div>`;
    }
    const confirming = chat.id === confirmDeleteId;
    return `${heading}<div class="chat-row${active ? ' active' : ''}" data-id="${chat.id}" tabindex="0">
      <i class="${icon}"></i>
      <span class="chat-title">${escapeHtml(chat.title)}${snippet(chat, query)}</span>
      <span class="row-actions${confirming ? ' show' : ''}">
        <button data-row="pin" title="${chat.pinned ? 'Unpin' : 'Pin'}"><i class="${chat.pinned ? 'ph-fill' : 'ph'} ph-push-pin-simple"></i></button>
        <button data-row="rename" title="Rename"><i class="ph ph-pencil-simple"></i></button>
        <button data-row="export" title="Export as Markdown"><i class="ph ph-download-simple"></i></button>
        <button data-row="delete" class="${confirming ? 'danger' : ''}" title="${confirming ? 'Click again to delete' : 'Delete'}"><i class="${confirming ? 'ph-fill' : 'ph'} ph-trash"></i></button>
      </span>
    </div>`;
  }).join('') || `<div class="list-empty">${query ? 'No matching chats' : 'Your chats will appear here'}</div>`;

  const input = $('.rename-input');
  if (input) {
    input.focus();
    input.select();
  }
}

function snippet(chat, query) {
  if (!query) return '';
  const hit = chat.messages.find((m) => m.content.toLowerCase().includes(query));
  if (!hit) return '';
  const at = hit.content.toLowerCase().indexOf(query);
  const before = hit.content.slice(Math.max(0, at - 16), at);
  const after = hit.content.slice(at + query.length, at + query.length + 40);
  return `<small>${escapeHtml(before)}<mark>${escapeHtml(hit.content.slice(at, at + query.length))}</mark>${escapeHtml(after)}</small>`;
}

function jumpToMatch() {
  const query = $('#searchInput').value.trim().toLowerCase();
  const hit = query && activeChat()?.messages.find((m) => m.content.toLowerCase().includes(query));
  if (!hit) return;
  const el = $(`.message[data-id="${hit.id}"]`);
  pinnedToBottom = false;
  el.scrollIntoView({ block: 'center' });
  el.classList.remove('found');
  void el.offsetWidth; // restart the flash
  el.classList.add('found');
}

function commitRename(save) {
  const chat = chats.find((c) => c.id === renamingId);
  const value = $('.rename-input')?.value.trim();
  renamingId = null;
  if (save && chat && value) {
    chat.title = value;
    persist();
  }
  renderSidebar();
}

function selectChat(id) {
  activeId = id;
  editingId = null;
  pendingFolder = null;
  prefs.activeChatId = id;
  persistPrefs();
  renderSidebar();
  renderThread();
  renderFolder();
  $('#input').focus();
}

function newChat() {
  closeOverlays();
  $('#searchInput').value = '';
  selectChat(null);
}

// Lets the row slide away before the list is rebuilt.
function removeChat(id) {
  const row = $(`.chat-row[data-id="${id}"]`);
  if (!row || prefs.reduceMotion) return deleteChat(id);
  row.classList.add('leaving');
  setTimeout(() => deleteChat(id), 220);
}

function deleteChat(id) {
  streams.forEach((s) => { if (s.chatId === id) s.controller.abort(); });
  chats = chats.filter((c) => c.id !== id);
  confirmDeleteId = null;
  persist();
  if (activeId === id) selectChat(null);
  else renderSidebar();
}

function exportChat(chat = activeChat()) {
  if (!chat) return toast('Open a chat to export it.');
  const parts = chat.messages.map((m) => {
    const who = m.role === 'user' ? 'You' : `Assistant (${m.model || 'unknown model'})`;
    const images = (m.images || []).map((src, i) => `![Image ${i + 1}](${src})`).join('\n\n');
    return `## ${who}\n\n${[images, withFiles(m.content, m.files), m.error && `> Error: ${m.error}`].filter(Boolean).join('\n\n')}`;
  });
  const blob = new Blob([`# ${chat.title}\n\n${parts.join('\n\n')}\n`], { type: 'text/markdown' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `${chat.title.replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').trim().slice(0, 60) || 'chat'}.md`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function toggleSidebar() {
  prefs.sidebarCollapsed = !prefs.sidebarCollapsed;
  persistPrefs();
  applySidebar();
}

function applySidebar() {
  $('#sidebar').classList.toggle('collapsed', prefs.sidebarCollapsed);
  $('#sidebar').inert = prefs.sidebarCollapsed;
}

/* ---------- thread ---------- */

function messageMarkup(message) {
  const action = (name, icon, label) => `<button class="act" type="button" data-action="${name}"><i class="ph ${icon}"></i><span>${label}</span></button>`;

  if (message.role === 'user') {
    const docs = message.files?.length ? `<div class="msg-files">${message.files.map((file) => `<span class="pill">${filePill(file.name)}</span>`).join('')}</div>` : '';
    const images = (message.images || []).map((src) => `<img src="${escapeHtml(src)}" alt="Attached image">`).join('');
    if (message.id === editingId) {
      return `<div class="bubble editing">
        ${images ? `<div class="msg-images">${images}</div>` : ''}
        <textarea class="edit-input">${escapeHtml(message.content)}</textarea>
        <div class="edit-row"><button class="btn" data-action="cancel-edit">Cancel</button><button class="btn primary" data-action="save-edit">Resend</button></div>
      </div>`;
    }
    return `${images ? `<div class="msg-images">${images}</div>` : ''}${docs}
      ${message.content ? `<div class="bubble">${escapeHtml(message.content)}</div>` : ''}
      <div class="msg-actions">${copyButton()}${action('edit', 'ph-pencil-simple', 'Edit and resend')}${action('fork', 'ph-git-fork', 'Branch')}</div>`;
  }

  const streaming = streams.has(message.id);
  let body;
  if (!streaming && !message.content && message.tools?.length) {
    body = '';
  } else if (streaming && !message.content) {
    body = '<div class="thinking" aria-label="Thinking"><span></span><span></span><span></span><span></span><span></span></div><small class="waiting" role="status"></small>';
  } else {
    const text = streaming ? message.content.slice(0, streams.get(message.id).shown) : message.content;
    body = `<div class="reply"><div class="markdown">${renderMarkdown(text)}</div></div>`;
  }
  const notes = [
      message.error ? `<div class="error-card"><i class="ph-fill ph-warning-circle"></i><span>${escapeHtml(message.error)}</span></div>${fallbackButton(message)}` : '',
    message.stopped ? '<div class="stopped">Stopped</div>' : ''
  ].join('');
  const actions = streaming ? '' : `<div class="msg-actions">${message.content ? copyButton() : ''}${action('regenerate', 'ph-arrows-clockwise', 'Regenerate')}${action('retry-with', 'ph-shuffle', 'Retry with')}${action('fork', 'ph-git-fork', 'Branch')}${voteButton(message)}${message.cost === undefined ? '' : `<span class="cost" title="Estimated from text length and list price">≈$${message.cost < 0.01 ? message.cost.toFixed(4) : message.cost.toFixed(2)}</span>`}</div>`;
  const meta = message.arena ? `<div class="msg-meta">${escapeHtml(message.model || '')}</div>` : '';
  return `${meta}${toolChips(message.tools)}${body}${notes}${actions}`;
}

// After a failure, offer a cheaper free model.
function fallbackEntry(message) {
  const models = listModels(settings);
  const pick = (name) => models.find((m) => m.id === `puter|${name}`);
  return message.modelId === 'puter|claude-haiku-5-5' ? pick('google/gemini-3.8-flash') : pick('claude-haiku-5-5');
}

const fallbackButton = (message) => `<button class="btn fallback" data-action="fallback"><i class="ph ph-arrows-clockwise"></i> Retry with ${escapeHtml(fallbackEntry(message).model)} (cheaper)</button>`;

function voteButton(message) {
  if (!message.arena || !message.content) return '';
  const won = prefs.votes[message.arena]?.id === message.id;
  return `<button class="act vote${won ? ' won' : ''}" type="button" data-action="vote"><i class="${won ? 'ph-fill' : 'ph'} ph-trophy"></i><span>${won ? 'Preferred' : 'Prefer this'}</span></button>`;
}

function vote(message) {
  const pair = activeChat().messages.filter((m) => m.arena === message.arena);
  const other = pair.find((m) => m.id !== message.id);
  if (!other?.content || pair.some((m) => streams.has(m.id))) return toast('Wait for both answers first.');
  if (other.model === message.model) return toast('Pick two different models to rank them.');
  if (prefs.votes[message.arena]?.id === message.id) delete prefs.votes[message.arena];
  else prefs.votes[message.arena] = { id: message.id, winner: message.model, loser: other.model };
  persistPrefs();
  pair.forEach(refreshFull);
}

// An inline caret after the last character, so it never sits on top of text.
function placeCaret(el) {
  const markdown = el.querySelector('.reply .markdown');
  if (!markdown) return;
  const walker = document.createTreeWalker(markdown, NodeFilter.SHOW_TEXT,
    (node) => (node.textContent.trim() && !node.parentElement.closest('.code-head') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP));
  let last = null;
  while (walker.nextNode()) last = walker.currentNode;
  if (!last) return;
  const caret = document.createElement('span');
  caret.className = 'caret';
  const end = last.textContent.trimEnd().length;
  const rest = last.splitText(end);
  rest.parentNode.insertBefore(caret, rest);
}

function createMessageElement(message, animate) {
  const el = document.createElement('article');
  el.className = `message ${message.role}${animate ? ' enter' : ''}`;
  el.dataset.id = message.id;
  el.innerHTML = messageMarkup(message);
  return el;
}

// Arena replies that answer the same prompt share a two-column row.
function appendMessage(message, animate) {
  const thread = $('#thread');
  const el = createMessageElement(message, animate);
  if (!message.arena) {
    thread.appendChild(el);
  } else {
    let row = thread.querySelector(`.arena-row[data-arena="${message.arena}"]`);
    if (!row) {
      row = document.createElement('div');
      row.className = 'arena-row';
      row.dataset.arena = message.arena;
      thread.appendChild(row);
    }
    row.appendChild(el);
  }
  return el;
}

// The home screen greeting changes every few seconds.
const GREETINGS = {
  chat: [
    ['ph-hand-waving', "What's up?"],
    ['ph-smiley', "How's your day going?"],
    ['ph-chats-circle', "What's on your mind?"],
    ['ph-lightbulb', 'Got an idea? Talk it through.'],
    ['ph-coffee', 'Grab a coffee. Ask away.']
  ],
  code: [
    ['ph-code', 'Hello, time to code?'],
    ['ph-rocket-launch', 'What are we building today?'],
    ['ph-bug', 'Got a bug to squash?']
  ]
};
let greeting = 0;
const modeSet = (sets) => sets[prefs.mode] || sets.chat;
const greetingMarkup = () => {
  const [icon, text] = modeSet(GREETINGS)[greeting % modeSet(GREETINGS).length];
  return `<span class="greet"><i class="ph-fill ${icon}"></i>${text}</span>`;
};
setInterval(() => {
  const title = document.querySelector('.greeting');
  if (!title || document.hidden) return;
  title.classList.add('leaving');
  setTimeout(() => {
    greeting += 1;
    title.innerHTML = greetingMarkup();
    title.classList.remove('leaving');
  }, 380 / prefs.speed);
}, 4200);

function renderThread() {
  const thread = $('#thread');
  const chat = activeChat();
  thread.replaceChildren();
  if (!chat || !chat.messages.length) {
    thread.innerHTML = `<div class="empty">
      <h1 class="greeting stagger" style="--i:0">${greetingMarkup()}</h1>
      <p class="stagger" style="--i:1">Type below, speak, or paste a screenshot with ${window.omni?.platform === 'darwin' ? 'Cmd' : 'Ctrl'}+V.</p>
      <div class="suggestions">${modeSet(SUGGESTIONS).map(([icon, title], i) => `<button class="stagger" style="--i:${i + 2}" data-suggestion="${i}"><i class="ph ${icon}"></i>${title}</button>`).join('')}</div>
    </div>`;
  } else {
    for (const message of chat.messages) {
      const el = appendMessage(message, false);
      if (streams.has(message.id)) placeCaret(el);
    }
  }
  updateSendButton();
  pinnedToBottom = true;
  scrollToBottom();
}

function refreshMessage(message) {
  const el = $(`.message[data-id="${message.id}"]`);
  if (!el) return;
  const reply = el.querySelector('.reply');
  if (streams.has(message.id) && reply) {
    // Update only the text so the rest of the message is not rebuilt.
    reply.querySelector('.markdown').innerHTML = renderMarkdown(message.content.slice(0, streams.get(message.id).shown));
  } else {
    el.innerHTML = messageMarkup(message);
  }
  if (streams.has(message.id)) placeCaret(el);
  if (pinnedToBottom) scrollToBottom();
}

function scrollToBottom() {
  const scroll = $('#scroll');
  scroll.scrollTop = scroll.scrollHeight;
  $('#jumpBtn').classList.remove('show');
}

/* ---------- generation ---------- */

function updateSendButton() {
  const button = $('#sendBtn');
  const busy = isBusy();
  button.classList.toggle('stop', busy);
  button.title = busy ? 'Stop (Esc)' : 'Send';
  const icon = busy ? 'ph-stop-circle' : 'ph-arrow-circle-up';
  if (!button.querySelector(`.${icon}`)) button.innerHTML = `<i class="ph-fill ${icon}"></i>`;
  const text = $('#input').value;
  button.disabled = !busy && !text.trim() && !attachments.length;
  const last = activeChat()?.messages.at(-1);
  $('#quickReplies').hidden = !(prefs.mode === 'chat' && !busy && !text && last?.role === 'assistant' && last.content && !last.error);
  $('#counter').textContent = text ? `${text.length.toLocaleString()} chars · ~${Math.ceil(text.length / 4).toLocaleString()} tokens` : '';
}

function stopStream() {
  streams.forEach((s) => { if (!s.background || s.chatId === activeId) s.controller.abort(); });
}

function systemPrompt() {
  return prefs.persona === 'custom' ? prefs.customPrompt.trim() : PERSONAS[prefs.persona] || '';
}

// Each arena lane sees its own earlier answers, not the other model's.
// Code mode, the default, is for building things; chat mode is for talking.
// Programs run on the user's computer as it is, where extra libraries are rare.
const ONLY_BUILT_IN = 'A program has to run as it is on this computer, so use only what comes with the language: the standard library of Python, C, C++ or Java. Do not use libraries that must be installed first, such as SFML, SDL, Boost, pygame, numpy or requests, unless the user names that library or you have checked that it is installed. For windows, drawing and games use tkinter in Python, Swing in Java, the Win32 API in C and C++ on Windows, or one HTML page. Never invent functions, headers or packages. If something really needs a library, say so first and give the install command.';
const MODE_PROMPTS = {
  code: 'You are in code mode: the user is building software. Give working, complete code. When asked for a program or script (Python, C, C++ or Java), put the whole program in one fenced code block tagged with its language: the app opens it and runs it itself, so do not save it to a file, run it with a tool or ask the user to open it. Use the file tools when the user asks for files or works on an existing or multi-file project; then read a file before changing it. Keep the explanation short.',
  chat: 'You are in chat mode: talk like a friendly person. Match the length and tone of the message, so small talk gets a short, warm reply without headings or lists, and a follow-up question when it helps. Answer directly. Write code or change files only when asked for.'
};

// A program that was asked for opens in the Canvas and runs there. Running
// still asks first unless the tools are on Full access.
const ASKS_FOR_PROGRAM = /\b(make|create|write|build|run|generate|give me|program|script|game)\b/i;
// Code a tool wrote to a file opens in the app too.
const WRITTEN = /\.(py|jsx?|tsx?|html?|css|svg|md|c|cpp|cc|h|hpp|java|cs|go|rs|rb|php|swift|kt|sh|ps1|sql|json|ya?ml|toml|xml|vue|svelte|lua|r|dart)$/i;
const SAVE_AS = { python: 'main.py', py: 'main.py', c: 'main.c', cpp: 'main.cpp', 'c++': 'main.cpp', html: 'index.html', svg: 'image.svg' };

// Offers to keep a program that was only shown, without replacing any file.
function saveBar(program) {
  if (!window.omni?.files) return null;
  const name = SAVE_AS[program.lang] || `${program.code.match(/public\s+class\s+(\w+)/)?.[1] || 'Main'}.java`;
  return {
    name,
    label: `Save this as ${name} in your workspace?`,
    answer: async (yes, renamed) => {
      if (!yes) return;
      let wanted = (renamed || name).replace(/\\/g, '/');
      if (!/\.[^./]+$/.test(wanted)) wanted += name.slice(name.lastIndexOf('.'));
      for (let n = 1; n <= 20; n += 1) {
        const file = n === 1 ? wanted : wanted.replace(/(\.[^./]+)$/, `-${n}$1`);
        const result = await window.omni.files.write(file, program.code);
        if (!result?.error) return toast(`Saved ${file}`);
      }
      toast('Could not save the file.');
    }
  };
}

// Sends a program that failed back to the model, with what it said.
function askToFix({ output, library, language, code }) {
  const box = $('#input');
  if (box.value.trim()) return toast('Send or clear your message first.');
  const known = activeChat()?.messages.some((m) => m.content?.includes(code.trim().slice(0, 300)));
  box.value = [
    `This program did not run:\n\n\`\`\`\n${output.slice(0, 1500)}\n\`\`\``,
    known ? '' : `The program:\n\n\`\`\`${language}\n${code.slice(0, 20000)}\n\`\`\``,
    library ? `"${library}" is not installed here. Rewrite it without it, using only what comes with the language, and keep what the program does.` : 'Fix it and give the whole program again.'
  ].filter(Boolean).join('\n\n');
  box.dispatchEvent(new Event('input', { bubbles: true }));
  send();
}

function runInApp(reply, chat, written) {
  const asked = chat.messages[chat.messages.indexOf(reply) - 1]?.content || '';
  if (reply.arena || chat.id !== activeId) return;
  if (written) return openCanvas(written.code, written.lang, ASKS_FOR_PROGRAM.test(asked));
  if (prefs.mode !== 'code' || !ASKS_FOR_PROGRAM.test(asked)) return;
  const block = [...reply.content.matchAll(/```(python|py|c\+\+|cpp|c|java|html|svg)[ \t]*\r?\n([\s\S]*?)```/gi)].pop();
  if (!block?.[2].trim()) return;
  const program = { lang: block[1].toLowerCase(), code: block[2] };
  openCanvas(program.code, program.lang, true, saveBar(program));
}

// Opens a workspace file in the Canvas, running it when it is a program.
async function showFile(file, run) {
  const result = await window.omni?.files?.read(file);
  if (!result || result.error) return toast(result?.error || 'The file could not be read.');
  const lang = file.split('.').pop().toLowerCase();
  // A click asks where to run; a run the model asked for starts in the app.
  if (run === 'ask' && canvasKind(lang) === 'run') return runInWindow(result.text, lang);
  openCanvas(result.text, lang, !!run);
}

function applyMode() {
  document.querySelectorAll('[data-appmode]').forEach((button) => {
    const on = button.dataset.appmode === prefs.mode;
    button.classList.toggle('active', on);
    button.setAttribute('aria-pressed', String(on));
    button.firstElementChild.classList.toggle('ph-fill', on);
    button.firstElementChild.classList.toggle('ph', !on);
  });
  $('#filesBtn').hidden = prefs.mode !== 'code';
  document.body.dataset.brand = prefs.mode;
  document.querySelector('.brand-name').setAttribute('aria-label', prefs.mode === 'code' ? 'OmniCode' : 'OmniChat');
  // Senior Coder is for Code mode only.
  const coder = $('#personaSelect').querySelector('[value="coder"]');
  if (coder) coder.hidden = coder.disabled = prefs.mode !== 'code';
  if (prefs.mode !== 'code' && prefs.persona === 'coder') setPersona('default');
  else requestAnimationFrame(renderPersona);
}
function setMode(mode) {
  if (prefs.mode === mode) return;
  prefs.mode = mode;
  persistPrefs();
  applyMode();
  if (!activeChat()?.messages.length) renderThread();
  else updateSendButton();
}
$('#appMode').addEventListener('click', (event) => {
  const button = event.target.closest('[data-appmode]');
  if (button) setMode(button.dataset.appmode);
});

function historyFor(chat, reply, entry) {
  const vision = canSee(entry);
  let end = chat.messages.indexOf(reply);
  while (reply.arena && chat.messages[end - 1]?.arena === reply.arena) end -= 1;
  const before = chat.messages.slice(0, end);
  const lane = reply.lane || 0;
  const hasLane = new Set(before.filter((m) => m.arena && (m.lane || 0) === lane && m.content).map((m) => m.arena));
  // What tools returned long ago is recalled only briefly.
  const recent = new Set(before.filter((m) => m.tools?.length).slice(-2));
  const history = before
    // A reply stopped or failed before it said anything still closes its request;
    // left out, the model takes that request as waiting and goes back to it.
    .filter((m) => m.role === 'user' || ((m.content || m.stopped || m.error || m.tools?.length) && (!m.arena || (m.lane || 0) === (hasLane.has(m.arena) ? lane : 0))))
    .map((m) => ({ role: m.role, content: withFiles(m.role === 'assistant' ? (stripThoughts(m.content) || '(That request ended without an answer and is over.)') + toolMemory(m.tools, recent.has(m) ? 1500 : 300) : m.content, m.files), images: vision ? m.images : undefined }))
    .filter((m) => m.role !== 'assistant' || m.content);
  const folder = chat.folder && `The user shared the folder "${chat.folder.name}". Use these files to answer.\n\n${withFiles('', chat.folder.files)}`;
  const last = before.findLast((m) => m.role === 'user')?.content || '';
  const coding = prefs.mode !== 'chat' || wantsCode(last, before.findLast((m) => m.role === 'assistant')?.content);
  const system = [MODE_PROMPTS[prefs.mode] || MODE_PROMPTS.code, coding && ONLY_BUILT_IN, systemPrompt(), projectPrompt(chat), folder].filter(Boolean).join('\n\n');
  if (system) history.unshift({ role: 'system', content: system });
  return history;
}

// only names the tools a run may use: a scheduled one gets no way to change things.
async function run(chat, reply, entry, { only, background } = {}) {
  const state = { chatId: chat.id, controller: new AbortController(), shown: 0, background };
  const { signal } = state.controller;
  streams.set(reply.id, state);
  if (chat.id === activeId) refreshFull(reply);
  updateSendButton();
  updateStatus();

  // Say what is taking so long while nothing has arrived.
  const started = Date.now();
  const waiting = setInterval(() => {
    const note = $(`.message[data-id="${reply.id}"] .waiting`);
    const seconds = Math.round((Date.now() - started) / 1000);
    if (!note || seconds < 5) return;
    note.textContent = `Waiting for ${entry.source}… ${seconds}s${seconds < 20 ? '' : '. It is slow right now: press Stop to try a lighter model.'}`;
  }, 1000);

  // Reveal buffered text a little each frame so bursts arrive smoothly.
  let frame = 0;
  const reveal = () => {
    frame = 0;
    const behind = reply.content.length - state.shown;
    if (behind <= 0) return;
    state.shown += prefs.reduceMotion ? behind : Math.max(2, Math.ceil(behind / 10));
    refreshMessage(reply);
    frame = requestAnimationFrame(reveal);
  };

  try {
    const messages = historyFor(chat, reply, entry);
    // Arena only compares answers, so neither side gets to act.
    const offered = reply.arena ? [] : await unlessStopped(availableTools(), signal);
    const asked = chat.messages[chat.messages.indexOf(reply) - 1]?.content || '';
    // These take tool descriptions of their own and count every token sent.
    const keyed = ['gemini', 'openrouter', 'groq', 'openai', 'anthropic'].includes(entry.provider);
    // Groq's free keys take few tokens a minute and few requests a day.
    const tight = entry.provider === 'groq';
    const allowed = only ? offered.filter((t) => only.includes(t.name)) : keyed && !needsTools(asked) ? [] : offered;
    const tools = entry.provider === 'ollama' && !only
      ? await unlessStopped(routeTools(asked, allowed, (choices) => chooseRoute(settings.ollamaUrl, entry.model, asked, choices, signal)), signal)
      : allowed;
    const plain = entry.provider === 'ollama' && !wantsCode(asked, chat.messages[chat.messages.indexOf(reply) - 2]?.content);
    if (plain) {
      if (messages[0]?.role !== 'system') messages.unshift({ role: 'system', content: '' });
      messages[0] = { ...messages[0], content: [messages[0].content, 'This message is not about coding. Answer in words only: no code and no scripts.'].filter(Boolean).join('\n\n') };
    }
    if (tools.length) {
      if (messages[0]?.role !== 'system') messages.unshift({ role: 'system', content: '' });
      messages[0] = { ...messages[0], content: [messages[0].content, toolPrompt(tools, entry.provider === 'ollama', keyed)].filter(Boolean).join('\n\n') };
    }
    let continuing = false; // the next part belongs straight after the last
    let reminded = false;
    let taken = false; // a handed-back command was run for a local model
    let failures = 0; // tool calls that failed one after another
    let written = null; // the last program the model saved to a file
    const searches = []; // what web searches returned, to check the answer against
    const local = entry.provider === 'ollama';
    // A small model can go round in circles; these say when to stop it.
    const made = new Set(); // calls already made for this reply
    let circled = false;
    let carried = 0; // times a cut off reply was asked to continue
    const queued = []; // further calls from the same reply, still to run
    const answers = []; // their results, sent back together
    let spoken = ''; // the reply that made them
    for (let step = 0; ; step += 1) {
      const before = !reply.content ? '' : continuing ? reply.content : `${reply.content}\n\n`;
      continuing = false;
      let raw = '';
      const direct = !step && local && !only ? searchFirst(asked, tools) : null;
      if (direct) raw = `<tool_call>${JSON.stringify({ name: direct.name, arguments: direct.args })}</tool_call>`;
      const halt = new AbortController();
      const next = queued.shift();
      const { cut } = direct || next ? { cut: false } : await streamChat({
        entry,
        settings,
        messages: local ? messages : compact(messages, tight),
        onFit: (what) => toast(what === 'reply' ? `${entry.source} only lets this key write a little per minute, so long replies arrive in parts.` : `Older parts of this chat were shortened to fit ${entry.source}'s limit.`),
        onWait: (seconds) => toast(`${entry.source} rate limit: going on in ${seconds} seconds.`),
        signal: local ? AbortSignal.any([signal, halt.signal]) : signal,
        temperature: prefs.useTemperature ? prefs.temperature : undefined,
        tools: tight ? likelyTools(nativeTools(tools), asked, 6000) : nativeTools(tools),
        onText: (text) => {
          if (signal.aborted || halt.signal.aborted) return;
          raw += text;
          const once = local ? runaway(raw) : null;
          if (once !== null) {
            raw = once;
            halt.abort();
          }
          const shown = tools.length ? visibleText(raw) : raw;
          const visible = local ? tidy(shown) : shown;
          if (visible) reply.content = before + visible;
          persistSoon();
          if (!frame) frame = requestAnimationFrame(reveal);
        }
      }).catch((error) => {
        // Stopped by the app for repeating itself: what it said once stands.
        if (halt.signal.aborted && !signal.aborted) return { cut: false };
        throw error;
      });
      let call = next || (tools.length && !signal.aborted ? parseCall(raw, tools.map((t) => t.name)) : null);
      if (!next) {
        spoken = call?.raw || '';
        if (call && !call.broken && !local) {
          const more = laterCalls(raw, call, tools.map((t) => t.name));
          queued.push(...more);
          if (more.length) spoken = raw;
        }
      }
      // A command quoted after it has run is not run a second time.
      if (!call && !taken && !cut && !halt.signal.aborted && !signal.aborted && entry.provider === 'ollama' && !made.size && step < MAX_STEPS) {
        call = takeOver(raw, chat.messages[chat.messages.indexOf(reply) - 1]?.content || '', tools.map((t) => t.name));
        taken = !!call;
      }
      if (!call) {
        if (!reminded && !(local && made.size) && !cut && !halt.signal.aborted && !signal.aborted && tools.length && step < MAX_STEPS && handedBack(raw, tools.map((t) => t.name))) {
          reminded = true;
          reply.content = before.trimEnd();
          messages.push({ role: 'assistant', content: raw }, { role: 'user', content: CALL_IT });
          continue;
        }
        // A reply that did not fit is asked to carry on where it stopped.
        if (!cut || halt.signal.aborted || signal.aborted || step >= MAX_STEPS || (local && carried >= 2)) break;
        carried += 1;
        continuing = true;
        messages.push({ role: 'assistant', content: raw }, { role: 'user', content: 'Your reply was cut off at the length limit. Continue exactly where it stopped, without repeating anything.' });
        continue;
      }
      // A call with no closing tag ran out of room before it was finished.
      const unfinished = call.broken && (cut || !/<\/(tool_call|function_call)>/.test(raw));
      // The call itself is shown as a step, not as part of the answer.
      const said = local ? tidy(call.before || '') : call.before;
      reply.content = said ? before + said : before.trimEnd();
      if (step >= MAX_STEPS) {
        reply.error = `Stopped after ${MAX_STEPS} tool steps. Ask it to continue.`;
        break;
      }
      // A model stuck on a failing tool is not allowed to go on forever.
      if (failures >= 3) {
        reply.content ||= 'I stopped after three tool calls in a row failed. The steps above show why.';
        break;
      }
      // The same call again, or a third search, gets no result: it is told to
      // answer, and stopped if it still will not.
      const key = `${call.name} ${JSON.stringify(call.args)}`;
      if (local && !call.broken && (made.has(key) || (call.name === 'web_search' && searches.length >= 2))) {
        if (circled) {
          const last = reply.tools?.at(-1)?.output || '';
          reply.content ||= last ? `\`\`\`\n${last.slice(0, 1500)}\n\`\`\`` : 'The model kept repeating itself, so I stopped it.';
          break;
        }
        circled = true;
        messages.push({ role: 'assistant', content: call.raw }, { role: 'user', content: 'You already have that result above. Do not call a tool again: answer my message now.' });
        continue;
      }
      made.add(key);
      const done = { name: call.name, summary: summarize(call) };
      (reply.tools ||= []).push(done);
      refreshFull(reply);
      // Only what was offered may run, whatever the model asks for.
      const result = call.broken || !tools.some((t) => t.name === call.name)
        ? { ok: false, output: unfinished ? 'Your tool call was cut off at the length limit and did not run. Send a shorter one: write a long file in several write_file calls, using "append": true after the first.' : call.broken ? 'The tool call was not valid JSON. Send it again.' : `The tool ${call.name} is not available here. Use only the listed tools.` }
        : await unlessStopped(window.omni.agent.call(call.name, call.args), signal).catch((error) => {
          if (signal.aborted) window.omni.agent.cancel(); // ends the command itself too
          Object.assign(done, { ok: false, output: 'Stopped' });
          throw error;
        });
      Object.assign(done, { ok: result.ok, output: result.output.slice(0, 4000), ...(result.undo ? { undo: result.undo } : {}) });
      persist();
      refreshFull(reply);
      if (signal.aborted) throw new Error('Stopped');
      failures = result.ok ? 0 : failures + 1;
      const extension = String(call.args?.path || '').match(WRITTEN)?.[1].toLowerCase();
      if (result.ok && /(write|create|save)\w*file/i.test(call.name) && extension && typeof call.args.content === 'string') {
        if (!call.args.append) written = { lang: extension, code: call.args.content };
        if (/^(py|c|cc|cpp|java|html?|svg)$/.test(extension)) done.file = String(call.args.path);
        // The linked editor follows along with what the model writes.
        if (prefs.linkedEditor && window.omni.files) window.omni.files.openIn(prefs.linkedEditor, String(call.args.path));
      }
      if (result.show) {
        done.file = result.show;
        if (chat.id === activeId) showFile(result.show, true);
      }
      if (done.file) {
        persist();
        refreshFull(reply);
      }
      const enough = failures >= 3 ? '\n\nThree tool calls in a row have failed. Do not call another: tell the user what failed and what they can do.' : '';
      if (call.name === 'web_search' && result.ok) searches.push(result.output);
      answers.push(resultMessage(call.name, result) + enough);
      if (queued.length) continue;
      messages.push({ role: 'assistant', content: spoken }, { role: 'user', content: answers.splice(0).join('\n\n') });
    }
    if (plain) reply.content = dropCode(reply.content);
    if (local && reply.content && !signal.aborted) reply.content += factNote(reply.content, searches);
    if (!reply.content && !reply.tools) reply.error = 'The model returned an empty response.';
    else if (entry.provider === 'puter') estimateCost(reply, entry, chat);
    if (!signal.aborted && !background) runInApp(reply, chat, written);
  } catch (error) {
    if (signal.aborted) {
      reply.stopped = true;
    } else {
      reply.error = describeError(error);
      console.warn('Generation failed:', reply.error);
    }
  } finally {
    clearInterval(waiting);
    cancelAnimationFrame(frame);
    streams.delete(reply.id);
    persist();
    refreshMessage(reply);
    updateSendButton();
    updateStatus();
  }
}

// Puter reports no per-reply price, so this uses about 4 characters per token.
async function estimateCost(reply, entry, chat) {
  const sent = historyFor(chat, reply, entry).reduce((sum, m) => sum + m.content.length, 0);
  try {
    const model = (await loadCatalog()).find((m) => m.id === entry.model || m.aliases.includes(entry.model));
    if (!model || !chat.messages.includes(reply)) return;
    reply.cost = (sent * model.rates[0] + reply.content.length * model.rates[1]) / 4e6;
    persist();
    if (!streams.has(reply.id)) refreshFull(reply);
  } catch (error) {
    console.warn('No price for this reply', error);
  }
}

function refreshFull(message) {
  const el = $(`.message[data-id="${message.id}"]`);
  if (el) el.innerHTML = messageMarkup(message);
}

function generate(chat, only) {
  const entries = only ? [only] : prefs.arena ? [currentModel(), modelB()] : [currentModel()];
  const arena = entries.length > 1 ? store.uid() : undefined;
  const replies = entries.map((entry, lane) => ({
    id: store.uid(), role: 'assistant', content: '', model: entry.model, modelId: entry.id, ...(arena ? { arena, lane } : {})
  }));
  chat.messages.push(...replies);
  chat.updatedAt = Date.now();
  persist();
  renderSidebar();
  if (chat.id === activeId) {
    replies.forEach((reply) => appendMessage(reply, true));
    pinnedToBottom = true;
    scrollToBottom();
  }
  replies.forEach((reply, i) => run(chat, reply, entries[i]));
}

// Runs a scheduled prompt in a chat of its own, without leaving the one open.
async function runSchedule(schedule) {
  const entry = listModels(settings).find((m) => m.id === schedule.model) || currentModel();
  const chat = { id: store.uid(), title: `${schedule.title} · ${new Date().toLocaleDateString()}`, createdAt: Date.now(), updatedAt: Date.now(), messages: [{ id: store.uid(), role: 'user', content: schedule.prompt }] };
  const reply = { id: store.uid(), role: 'assistant', content: '', model: entry.model, modelId: entry.id };
  chat.messages.push(reply);
  chats.push(chat);
  persist();
  renderSidebar();
  toast(`Running "${schedule.title}"`);
  await run(chat, reply, entry, { only: ['web_search', 'web_fetch'], background: true });
  window.omni?.notify(schedule.title, reply.error || reply.content.replace(/[#*`>]/g, ''));
}

function checkSchedules() {
  const now = new Date();
  for (const schedule of prefs.schedules.filter((s) => due(s, now))) {
    schedule.last = dayKey(now);
    persistPrefs();
    runSchedule(schedule);
  }
}

function launch() {
  const button = $('#sendBtn');
  button.classList.remove('launch');
  void button.offsetWidth; // restart the animation
  button.classList.add('launch');
}

function send() {
  const input = $('#input');
  const content = input.value.trim();
  if (!content && !attachments.length) return;
  if (isBusy()) return toast('A reply is still generating. Press Esc to stop it first.');

  let chat = activeChat();
  if (!chat) {
    const title = content.replace(/\s+/g, ' ').slice(0, 48) || attachments[0].name;
    chat = { id: store.uid(), title, createdAt: Date.now(), updatedAt: Date.now(), messages: [], folder: pendingFolder || undefined, project: currentProject()?.id };
    pendingFolder = null;
    chats.push(chat);
    activeId = prefs.activeChatId = chat.id;
    persistPrefs();
    $('#thread').replaceChildren();
  }

  const message = { id: store.uid(), role: 'user', content, images: attachments.filter((a) => a.url).map((a) => a.url), files: attachments.filter((a) => !a.url).map(({ name, text }) => ({ name, text })) };
  chat.messages.push(message);
  appendMessage(message, true);
  launch();

  input.value = '';
  attachments = [];
  renderAttachments();
  autosize();
  generate(chat);
}

function regenerate(messageId, chosen) {
  const chat = activeChat();
  if (isBusy()) return toast('Stop the current reply first.');
  let index = chat.messages.findIndex((m) => m.id === messageId);
  if (index < 0) return;
  const old = chat.messages[index];
  if (!old.arena) {
    chat.messages.splice(index);
    renderThread();
    return generate(chat, chosen);
  }
  // Redo one arena lane with its own model and keep the other answer.
  let end = index + 1;
  while (chat.messages[end]?.arena === old.arena) end += 1;
  chat.messages.splice(end);
  delete prefs.votes[old.arena];
  persistPrefs();
  const entry = chosen || listModels(settings).find((m) => m.id === old.modelId) || currentModel();
  const reply = { id: store.uid(), role: 'assistant', content: '', model: entry.model, modelId: entry.id, arena: old.arena, lane: old.lane };
  chat.messages[index] = reply;
  renderThread();
  run(chat, reply, entry);
}

function fork(messageId) {
  const chat = activeChat();
  let end = chat.messages.findIndex((m) => m.id === messageId) + 1;
  const { arena } = chat.messages[end - 1];
  while (arena && chat.messages[end]?.arena === arena) end += 1;
  const copy = {
    id: store.uid(), title: `${chat.title} (branch)`, createdAt: Date.now(), updatedAt: Date.now(),
    messages: structuredClone(chat.messages.slice(0, end).filter((m) => !streams.has(m.id))),
    folder: structuredClone(chat.folder),
    project: chat.project
  };
  chats.push(copy);
  persist();
  selectChat(copy.id);
  toast('Branched into a new chat');
}

function saveEdit(messageId) {
  const chat = activeChat();
  if (isBusy()) return toast('Stop the current reply first.');
  const index = chat.messages.findIndex((m) => m.id === messageId);
  const value = $(`.message[data-id="${messageId}"] .edit-input`).value.trim();
  const message = chat.messages[index];
  if (!value && !message.images?.length && !message.files?.length) return toast('The message cannot be empty.');
  message.content = value;
  chat.messages.splice(index + 1);
  editingId = null;
  renderThread();
  generate(chat);
}

/* ---------- copy and preview ---------- */

async function copy(button, text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    return toast('Could not access the clipboard.');
  }
  button.classList.add('copied');
  button.querySelector('.copy-label').textContent = 'Copied';
  setTimeout(() => {
    button.classList.remove('copied');
    button.querySelector('.copy-label').textContent = 'Copy';
  }, 1600);
}

function togglePreview(button) {
  const block = button.closest('.code-block');
  const open = block.querySelector('.preview-frame');
  if (open) {
    open.remove();
  } else {
    const code = block.querySelector('code').textContent;
    const frame = document.createElement('iframe');
    frame.className = 'preview-frame';
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.title = 'HTML preview';
    frame.addEventListener('load', () => frame.contentWindow.postMessage(code, '*'), { once: true });
    frame.src = '/preview.html';
    block.appendChild(frame);
  }
  block.classList.toggle('previewing', !open);
  button.innerHTML = open ? '<i class="ph ph-play"></i><span>Preview</span>' : '<i class="ph-fill ph-code"></i><span>Code</span>';
}

/* ---------- attachments ---------- */

// Screenshots are downscaled so chat history fits in localStorage.
async function compressImage(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const png = canvas.toDataURL('image/png');
  const jpeg = canvas.toDataURL('image/jpeg', 0.85);
  return png.length <= jpeg.length ? png : jpeg;
}

const imagesAllowed = () => (prefs.arena ? [currentModel(), modelB()] : [currentModel()]).every(canSee);

function applyImageSupport() {
  const images = imagesAllowed();
  $('#fileInput').accept = [...[...TEXT_EXTENSIONS, ...DOCUMENT_EXTENSIONS].map((e) => `.${e}`), ...(images ? IMAGE_TYPES : [])].join(',');
  $('#attachBtn').title = images ? 'Attach images or text files' : 'Attach text files (this model cannot read images)';
  $('#dropHint').textContent = `${images ? 'PNG, JPG, WebP, ' : ''}${[...DOCUMENT_EXTENSIONS, ...TEXT_EXTENSIONS].join(', ')}`;
  if (!images && attachments.some((a) => a.url)) {
    attachments = attachments.filter((a) => !a.url);
    renderAttachments();
    toast('Removed images: this model cannot read them.');
  }
}

async function addFiles(files) {
  for (const file of files) {
    if (attachments.length >= MAX_ATTACHMENTS) {
      toast(`Up to ${MAX_ATTACHMENTS} attachments per message.`);
      break;
    }
    try {
      if (IMAGE_TYPES.includes(file.type)) {
        if (!imagesAllowed()) {
          toast('This model cannot read images.');
          continue;
        }
        attachments.push({ id: store.uid(), name: file.name || 'image', url: await compressImage(file) });
      } else if (TEXT_EXTENSIONS.includes(extensionOf(file.name))) {
        if (file.size > MAX_TEXT_CHARS * 4) throw new Error('too large');
        const text = await file.text();
        if (text.length > MAX_TEXT_CHARS) throw new Error('too large');
        if (text.includes('\0')) throw new Error('binary');
        attachments.push({ id: store.uid(), name: file.name, text });
      } else if (DOCUMENT_EXTENSIONS.includes(extensionOf(file.name))) {
        attachments.push({ id: store.uid(), name: file.name, text: await readDocument(file) });
      } else {
        toast(`${file.name}: that file type is not supported.`);
      }
    } catch (error) {
      const why = { 'too large': 'is too large to attach', 'no text': 'has no readable text (a scan?)' }[error.message] || 'could not be read';
      console.warn('Attachment failed', error);
      toast(`${file.name || 'That file'} ${why}.`);
    }
  }
  renderAttachments();
}

const filePill = (name) => `<i class="ph ph-file-text"></i><span class="file-name">${escapeHtml(name)}</span>`;

function renderAttachments() {
  const tray = $('#attachments');
  const known = new Set([...tray.children].map((el) => el.dataset.id));
  const wanted = new Set(attachments.map((a) => a.id));
  [...tray.children].forEach((el) => { if (!wanted.has(el.dataset.id)) el.remove(); });
  for (const item of attachments) {
    if (known.has(item.id)) continue;
    const el = document.createElement('figure');
    el.dataset.id = item.id;
    el.className = item.url ? 'thumbnail' : 'pill';
    el.innerHTML = `${item.url ? `<img src="${item.url}" alt="${escapeHtml(item.name)}">` : filePill(item.name)}<button type="button" title="Remove"><i class="ph ph-x"></i></button>`;
    tray.appendChild(el);
  }
  updateSendButton();
}

/* ---------- folder chat ---------- */

function renderFolder() {
  const folder = activeChat()?.folder || pendingFolder;
  const chip = $('#folderChip');
  chip.hidden = !folder;
  if (folder) chip.querySelector('span').textContent = `${folder.name}: ${folder.files.length} file${folder.files.length === 1 ? '' : 's'} shared with every message`;
}

function setFolder(folder) {
  const chat = activeChat();
  if (chat) {
    chat.folder = folder;
    persist();
  } else {
    pendingFolder = folder;
  }
  renderFolder();
}

async function addFolder(list) {
  if (!list.length) return;
  const { skipped, ...folder } = await readFolder(list);
  if (!folder.files.length) return toast('No readable text or code files in that folder.');
  setFolder(folder);
  toast(`Added ${folder.files.length} files${skipped ? `, skipped ${skipped} (large, binary, build or secret files)` : ''}.`);
}

function autosize() {
  const input = $('#input');
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 200)}px`;
}

/* ---------- personas ---------- */

function renderPersona() {
  const tabs = $('#personas');
  selectSegment(tabs, tabs.querySelector(`[data-persona="${prefs.persona}"]`) || tabs.querySelector('button'));
  $('#personaSelect').value = prefs.persona;
  const custom = prefs.persona === 'custom';
  $('#customPersona').classList.toggle('open', custom && !prefs.customHidden);
  $('#customReopen').hidden = !(custom && prefs.customHidden);
}

// Closing only puts the box away; the personality stays in use.
function showCustomBox(show) {
  prefs.customHidden = !show;
  persistPrefs();
  renderPersona();
  (show ? $('#customPrompt') : $('#input')).focus();
}

function setPersona(value) {
  prefs.persona = value;
  if (value === 'custom') prefs.customHidden = false;
  persistPrefs();
  renderPersona();
  if (value === 'custom') $('#customPrompt').focus();
}

/* ---------- customize drawer ---------- */

const RANGES = { fontSize: ['#fontOut', (v) => `${v}px`], speed: ['#speedOut', (v) => `${v}x`], temperature: ['#tempOut', (v) => v.toFixed(1)] };

function renderDrawer() {
  $('#swatches').innerHTML = Object.entries(ACCENTS).map(([key, [name, hex]]) =>
    `<button type="button" data-accent="${key}" title="${name}" aria-label="${name}" class="${prefs.accent === key ? 'active' : ''}" style="--c:${hex}"><i class="ph-bold ph-check"></i></button>`).join('');
  $('#backgrounds').innerHTML = Object.entries(BACKGROUNDS).map(([key, [name, , , raised]]) =>
    `<button type="button" data-background="${key}" title="${name}" aria-label="${name}" class="${(prefs.background || 'midnight') === key ? 'active' : ''}" style="--c:${raised}"><i class="ph-bold ph-check"></i></button>`).join('');
  $('#accentPick').value = accentColour(prefs.accent).toLowerCase();
  if (document.activeElement !== $('#accentHex')) $('#accentHex').value = accentColour(prefs.accent);
  for (const [name, [output, format]] of Object.entries(RANGES)) {
    $(`#${name}`).value = prefs[name];
    $(output).textContent = format(prefs[name]);
  }
  $('#temperature').disabled = !prefs.useTemperature;
  $('#useTemperature').checked = prefs.useTemperature;
  $('#reduceMotion').checked = prefs.reduceMotion;
}

function updateAppearance(name, value) {
  prefs[name] = value;
  persistPrefs();
  applyAppearance(prefs);
  renderDrawer();
  requestAnimationFrame(() => slidePill($('#personas')));
}

function setDrawer(open) {
  if (open) renderDrawer();
  $('#drawer').classList.toggle('open', open);
  $('#drawer').inert = !open;
}

/* ---------- overlays: palette and settings ---------- */

const isOpen = (selector) => $(selector).classList.contains('open');

// Every dialog has the class "overlay". These two ask something, and are only
// closed by answering.
const QUESTIONS = '#keyringOverlay, #closeOverlay';
const openDialogs = () => [...document.querySelectorAll('.overlay.open')].filter((el) => !el.matches(QUESTIONS));

function closeOverlays() {
  openDialogs().forEach((el) => el.classList.remove('open'));
  retryId = null;
  setDrawer(false);
  closeMenus();
}

let retryId = null; // message awaiting a model choice
let paletteItems = [];
let paletteIndex = 0;

function commands() {
  if (retryId) {
    const id = retryId;
    return listModels(settings).map((m) => ({ group: `Retry with: ${m.group}`, icon: 'ph-shuffle', label: m.model, detail: m.source, badge: m.badge, heavy: m.heavy, run: () => regenerate(id, m) }));
  }
  return [
    { group: 'Actions', icon: 'ph-toolbox', label: 'Prompt library', run: () => openToolbox('prompts') },
    { group: 'Actions', icon: 'ph-clock', label: 'Scheduled prompts', run: () => openToolbox('schedule') },
    { group: 'Actions', icon: 'ph-hard-drives', label: 'Download Ollama models', run: openLibrary },
    { group: 'Actions', icon: 'ph-folders', label: 'Project folders', run: () => { if (prefs.sidebarCollapsed) toggleSidebar(); toggleProjectMenu(true); } },
    { group: 'Actions', icon: 'ph-floppy-disk', label: 'Backup and restore', run: () => openToolbox('backup') },
    { group: 'Actions', icon: 'ph-trophy', label: 'Arena ranking', run: () => openToolbox('ranking') },
    { group: 'Actions', icon: 'ph-app-window', label: 'Hotkey, tray and updates', run: () => openToolbox('app') },
    { group: 'Actions', icon: 'ph-folder-open', label: 'Chat with a folder', run: () => $('#folderInput').click() },
    ...listModels(settings).map((m) => ({
      group: m.group, icon: 'ph-cpu', label: m.model, detail: m.source, badge: m.badge, heavy: m.heavy,
      active: m.id === currentModel().id, run: () => setModel(m.id)
    })),
    { group: 'Actions', icon: 'ph-plus', label: 'Add more models', run: () => openCatalog('A') },
    { group: 'Actions', icon: 'ph-columns', label: 'Toggle Arena compare', active: prefs.arena, run: () => setArena(!prefs.arena) },
    { group: 'Actions', icon: 'ph-frame-corners', label: 'Toggle Live Canvas', detail: 'Ctrl \\', run: () => setCanvasOpen(!isCanvasOpen()) },
    { group: 'Actions', icon: 'ph-sliders-horizontal', label: 'Customize appearance', run: () => setDrawer(true) },
    { group: 'Actions', icon: 'ph-note-pencil', label: 'New chat', detail: 'Ctrl N', run: newChat },
    { group: 'Actions', icon: 'ph-sidebar-simple', label: 'Toggle sidebar', detail: 'Ctrl B', run: toggleSidebar },
    { group: 'Actions', icon: 'ph-gear-six', label: 'Settings and API keys', run: openSettings },
    { group: 'Actions', icon: 'ph-download-simple', label: 'Export current chat', run: () => exportChat() },
    { group: 'Actions', icon: 'ph-push-pin', label: 'Pin window on top', run: togglePin }
  ];
}

function renderPalette() {
  const terms = $('#paletteInput').value.trim().toLowerCase().split(/\s+/);
  paletteItems = commands().filter((c) => {
    const haystack = `${c.label} ${c.detail || ''} ${c.group} ${c.badge || ''}`.toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
  paletteIndex = Math.max(0, Math.min(paletteIndex, paletteItems.length - 1));
  let group = '';
  $('#paletteList').innerHTML = paletteItems.map((c, i) => {
    const heading = c.group === group ? '' : `<div class="menu-group">${escapeHtml(group = c.group)}</div>`;
    const selected = i === paletteIndex;
    return `${heading}<button class="menu-item${selected ? ' selected' : ''}" data-index="${i}">
      <i class="${c.active ? 'ph-fill ph-check-circle' : `${selected ? 'ph-fill' : 'ph'} ${c.icon}`}"></i>
      <span class="menu-name">${escapeHtml(c.label)}${c.detail ? `<small>${escapeHtml(c.detail)}</small>` : ''}${c.heavy ? HEAVY : ''}</span>
      ${c.badge ? `<span class="${badgeClass(c.badge)}">${c.badge}</span>` : ''}
    </button>`;
  }).join('') || '<div class="list-empty">Nothing matches</div>';
  $('#paletteList .selected')?.scrollIntoView({ block: 'nearest' });
}

function openPalette(retry) {
  closeOverlays();
  retryId = retry || null;
  $('#paletteInput').value = '';
  paletteIndex = 0;
  renderPalette();
  $('#paletteOverlay').classList.add('open');
  $('#paletteInput').focus();
}

function runPaletteItem(index) {
  const item = paletteItems[index];
  if (!item) return;
  closeOverlays();
  $('#input').focus();
  item.run();
}

function showKeyTab(tab) {
  selectSegment($('#keyTabs'), $(`#keyTabs [data-tab="${tab}"]`));
  document.querySelectorAll('#settingsForm fieldset').forEach((el) => { el.hidden = el.dataset.tab !== tab; });
}

const chosenModels = (form, provider) => form.elements[`${provider}Models`].value.split(',').map((name) => name.trim()).filter(Boolean);

function renderChips(box, models) {
  const chosen = new Set(chosenModels($('#settingsForm'), box.dataset.chips));
  box.innerHTML = models.map((id) => `<button type="button" class="${chosen.has(id) ? 'active' : ''}" aria-pressed="${chosen.has(id)}" data-chip="${escapeHtml(id)}"><i class="${chosen.has(id) ? 'ph-fill ph-check-circle' : 'ph ph-circle'}"></i>${escapeHtml(id)}</button>`).join('');
  box.hidden = !models.length;
}

async function checkKey(row) {
  const { provider } = row.dataset;
  const form = $('#settingsForm');
  const status = row.querySelector('span');
  const box = $(`[data-chips="${provider}"]`);
  const button = row.querySelector('button');
  const values = {};
  for (const name of Object.keys(store.DEFAULT_SETTINGS)) values[name] = form.elements[name].value.trim();
  if (provider === 'ollama') {
    status.textContent = 'Looking…';
    const { running, models } = await loadOllama(values.ollamaUrl);
    status.textContent = !running ? 'Ollama is not answering there. Is it running?'
      : models.length ? `Found ${models.join(', ')}. Pick one in the model menu.` : 'Ollama is running but has no models yet.';
    return renderModelPill();
  }
  if (provider === 'custom' ? !values.customBase : !values[`${provider}Key`]) {
    status.textContent = provider === 'custom' ? 'Enter the base URL first.' : 'Enter a key first.';
    return;
  }
  button.disabled = true;
  status.textContent = 'Checking…';
  try {
    const models = await listProviderModels(provider, values);
    status.textContent = `Connected. Click to pick from ${models.length} models.`;
    const chosen = new Set(chosenModels(form, provider));
    box.models = [...models.filter((id) => chosen.has(id)), ...models.filter((id) => !chosen.has(id))];
    renderChips(box, box.models);
  } catch (error) {
    status.textContent = describeError(error);
    box.hidden = true;
  } finally {
    button.disabled = false;
  }
}

function toggleChip(chip) {
  const box = chip.closest('[data-chips]');
  const form = $('#settingsForm');
  const names = new Set(chosenModels(form, box.dataset.chips));
  if (!names.delete(chip.dataset.chip)) names.add(chip.dataset.chip);
  form.elements[`${box.dataset.chips}Models`].value = [...names].join(', ');
  const scroll = box.scrollTop;
  renderChips(box, box.models);
  box.scrollTop = scroll;
}

function openSettings() {
  closeOverlays();
  const form = $('#settingsForm');
  for (const [name, value] of Object.entries(settings)) {
    if (form.elements[name]) form.elements[name].value = value;
  }
  document.querySelectorAll('[data-chips]').forEach((box) => { box.hidden = true; });
  document.querySelectorAll('.key-check span').forEach((el) => { el.textContent = ''; });
  $('#signOutBtn').hidden = !window.puter?.auth?.isSignedIn?.();
  $('#settingsOverlay').classList.add('open');
  showKeyTab('gemini');
  form.elements.geminiKey.focus();
}

function saveSettings(event) {
  event.preventDefault();
  const form = $('#settingsForm');
  const next = {};
  for (const name of Object.keys(store.DEFAULT_SETTINGS)) next[name] = form.elements[name].value.trim();
  if (next.customBase && !/^https?:\/\//i.test(next.customBase)) {
    return toast('The base URL must start with http:// or https://');
  }
  if (next.customBase && !next.customModels) return toast('Add at least one model ID for the custom endpoint.');
  const added = ['gemini', 'anthropic', 'openai', 'openrouter', 'groq', 'custom'].find((p) => {
    const field = p === 'custom' ? 'customBase' : `${p}Key`;
    return next[field] && next[field] !== settings[field];
  });
  const before = new Set(listModels(settings).map((m) => m.id));
  const saved = store.saveSettings(next);
  settings = saved.settings;
  forgetLimits();
  if (saved.failed === 'space') return toast('Settings could not be saved: local storage is full.');
  if (saved.failed === 'keys') return toast('The key could not be stored safely, so it was not saved. Try again after restarting OmniChat.');
  closeOverlays();
  const models = listModels(settings);
  const listed = (id) => models.some((m) => m.id === id);
  // A selected key model that was renamed or removed moves to another of the
  // same provider, instead of dropping back to a Puter one.
  const sibling = (id) => models.find((m) => m.badge === 'BYOK' && m.provider === String(id).split('|')[0]);
  const fresh = models.find((m) => m.badge === 'BYOK' && !before.has(m.id));
  const keyed = added && !String(prefs.model).startsWith(`${added}|`) && models.find((m) => m.provider === added);
  const chosen = fresh || keyed || (!listed(prefs.model) && sibling(prefs.model));
  if (!listed(prefs.modelB) && sibling(prefs.modelB)) setModel(sibling(prefs.modelB).id, 'B');
  if (chosen) setModel(chosen.id);
  else renderModelPill();
  toast(chosen ? `Saved. Now using ${chosen.model}` : 'Settings saved');
}

/* ---------- model catalog ---------- */

let catalog = [];
let catalogSlot = 'A';
const CATALOG_LIMIT = 60;

async function openCatalog(slot) {
  closeOverlays();
  catalogSlot = slot;
  $('#catalogInput').value = '';
  $('#catalogOverlay').classList.add('open');
  $('#catalogInput').focus();
  $('#catalogList').innerHTML = '<div class="list-empty">Loading Puter models…</div>';
  try {
    catalog = await loadCatalog();
    renderCatalog();
  } catch (error) {
    console.warn('Model list failed', error);
    $('#catalogList').innerHTML = '<div class="list-empty">Could not load the model list. Check your connection and reopen.</div>';
  }
}

function renderCatalog() {
  const terms = $('#catalogInput').value.trim().toLowerCase().split(/\s+/);
  const defaults = new Set(listModels(settings).filter((m) => m.group.startsWith('Free')).map((m) => m.model));
  const mine = new Set(prefs.added.map((m) => m.id));
  const matches = catalog.filter((m) => !defaults.has(m.id) && terms.every((t) => `${m.id} ${m.name} ${m.source}`.toLowerCase().includes(t)));
  matches.sort((a, b) => Number(mine.has(b.id)) - Number(mine.has(a.id)));
  const rows = matches.slice(0, CATALOG_LIMIT).map((m) => `<div class="catalog-row">
      <button class="menu-item" data-pick="${escapeHtml(m.id)}" title="${escapeHtml(m.id)}">
        <i class="${mine.has(m.id) ? 'ph-fill ph-check-circle' : 'ph ph-plus-circle'}"></i>
        <span class="menu-name">${escapeHtml(m.name)}<small>${escapeHtml(m.source)} · ${m.price}</small></span>${m.heavy ? HEAVY : ''}
      </button>${mine.has(m.id) ? `<button class="icon-btn" data-drop="${escapeHtml(m.id)}" title="Remove from my list"><i class="ph ph-trash"></i></button>` : ''}
    </div>`);
  if (matches.length > CATALOG_LIMIT) rows.push(`<div class="list-empty">${matches.length - CATALOG_LIMIT} more. Type to narrow the list.</div>`);
  $('#catalogList').innerHTML = rows.join('') || '<div class="list-empty">No model matches</div>';
}

function saveAdded(list) {
  prefs.added = list;
  setAddedModels(list);
  persistPrefs();
}

$('#catalogInput').addEventListener('input', renderCatalog);
$('#catalogClose').addEventListener('click', closeOverlays);
$('#catalogList').addEventListener('click', (event) => {
  const drop = event.target.closest('[data-drop]');
  if (drop) {
    saveAdded(prefs.added.filter((m) => m.id !== drop.dataset.drop));
    renderModelPill();
    return renderCatalog();
  }
  const pick = event.target.closest('[data-pick]');
  if (!pick) return;
  const model = catalog.find((m) => m.id === pick.dataset.pick);
  if (!prefs.added.some((m) => m.id === model.id)) saveAdded([...prefs.added, { id: model.id, heavy: model.heavy, images: model.images }]);
  setModel(`puter|${model.id}`, catalogSlot);
  closeOverlays();
  $('#input').focus();
});

/* ---------- window controls ---------- */

async function togglePin() {
  const pinned = await window.omni?.togglePin();
  const button = $('#pinBtn');
  button.classList.toggle('active', !!pinned);
  button.setAttribute('aria-pressed', String(!!pinned));
  button.title = pinned ? 'Unpin' : 'Pin on top';
  button.innerHTML = `<i class="${pinned ? 'ph-fill' : 'ph'} ph-push-pin"></i>`;
}

/* ---------- events ---------- */

$('#minBtn').addEventListener('click', () => window.omni?.minimize());
$('#maxBtn').addEventListener('click', () => window.omni?.maximize());
$('#closeBtn').addEventListener('click', () => { persist(); window.omni?.close(); });
$('#pinBtn').addEventListener('click', togglePin);
window.omni?.onMaximizeChange((maximized) => {
  $('#maxBtn').title = maximized ? 'Restore' : 'Maximize';
  $('#maxBtn').innerHTML = `<i class="ph ${maximized ? 'ph-copy-simple' : 'ph-square'}"></i>`;
});

$('#sidebarToggle').addEventListener('click', toggleSidebar);
$('#newChatBtn').addEventListener('click', newChat);
$('#searchInput').addEventListener('input', renderSidebar);
$('#settingsBtn').addEventListener('click', openSettings);

for (const [slot, { suffix }] of Object.entries(SLOTS)) {
  $(`#modelPill${suffix}`).addEventListener('click', () => toggleModelMenu(undefined, slot));
  $(`#modelMenu${suffix}`).addEventListener('click', (event) => {
    if (event.target.closest('[data-add]')) return openCatalog(slot);
    if (event.target.closest('[data-ollama]')) return openLibrary();
    const item = event.target.closest('[data-model]');
    if (!item) return;
    setModel(item.dataset.model, slot);
    closeMenus();
    $('#input').focus();
  });
}

document.addEventListener('pointerdown', (event) => {
  for (const [slot, { suffix }] of Object.entries(SLOTS)) {
    if (!$(`#modelMenu${suffix}`).parentElement.contains(event.target)) toggleModelMenu(false, slot);
  }
  if (!event.target.closest('#drawer, #drawerBtn, .overlay')) setDrawer(false);
  if (confirmDeleteId && !event.target.closest('[data-row="delete"]')) {
    confirmDeleteId = null;
    // Re-render after the click lands, so the pressed element is still there.
    setTimeout(renderSidebar, 150);
  }
});

$('#chatList').addEventListener('click', (event) => {
  const row = event.target.closest('.chat-row');
  if (!row || event.target.closest('.rename-input')) return;
  const { id } = row.dataset;
  const action = event.target.closest('[data-row]')?.dataset.row;
  if (action === 'pin') {
    const chat = chats.find((c) => c.id === id);
    chat.pinned = !chat.pinned;
    persist();
    renderSidebar();
  } else if (action === 'rename') {
    renamingId = id;
    renderSidebar();
  } else if (action === 'export') {
    exportChat(chats.find((c) => c.id === id));
  } else if (action === 'delete') {
    if (confirmDeleteId === id) return removeChat(id);
    confirmDeleteId = id;
    renderSidebar();
  } else {
    if (id !== activeId) selectChat(id);
    jumpToMatch();
  }
});
$('#chatList').addEventListener('dblclick', (event) => {
  const row = event.target.closest('.chat-row');
  if (!row || event.target.closest('[data-row], .rename-input')) return;
  renamingId = row.dataset.id;
  renderSidebar();
});
$('#chatList').addEventListener('keydown', (event) => {
  if (event.target.classList.contains('rename-input')) {
    if (event.key === 'Enter') commitRename(true);
    if (event.key === 'Escape') {
      event.stopPropagation();
      commitRename(false);
    }
  } else if (event.key === 'Enter' && event.target.classList.contains('chat-row')) {
    selectChat(event.target.dataset.id);
  }
});
$('#chatList').addEventListener('focusout', (event) => {
  if (event.target.classList.contains('rename-input') && renamingId) commitRename(true);
});

$('#quickReplies').innerHTML = QUICK_REPLIES.map((reply) => `<button type="button" class="pill">${reply}</button>`).join('');
$('#quickReplies').addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  $('#input').value = button.textContent;
  updateSendButton();
  $('#sendBtn').click();
});
$('#thread').addEventListener('click', (event) => {
  const suggestion = event.target.closest('[data-suggestion]');
  if (suggestion) {
    $('#input').value = modeSet(SUGGESTIONS)[suggestion.dataset.suggestion][2];
    autosize();
    updateSendButton();
    $('#input').focus();
    return;
  }
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const { action } = button.dataset;
  const id = button.closest('.message').dataset.id;
  const message = activeChat().messages.find((m) => m.id === id);
  if (action === 'copy') {
    const block = button.closest('.code-block');
    copy(button, block ? block.querySelector('code').textContent : message.content);
  } else if (action === 'canvas') {
    const block = button.closest('.code-block');
    openCanvas(block.querySelector('code').textContent, block.dataset.lang);
  } else if (action === 'show') {
    showFile(button.dataset.file, 'ask');
  } else if (action === 'fork') {
    fork(id);
  } else if (action === 'run') {
    const block = button.closest('.code-block');
    runInWindow(block.querySelector('code').textContent, block.dataset.lang);
  } else if (action === 'preview') {
    togglePreview(button);
  } else if (action === 'regenerate') {
    regenerate(id);
  } else if (action === 'undo') {
    const step = message.tools.find((t) => t.undo === button.dataset.undo);
    window.omni.agent.undo(step.undo).then((result) => {
      if (!result?.ok) return toast(result?.output || 'It could not be undone.');
      step.undone = true;
      persist();
      refreshFull(message);
      toast('Undone');
    });
  } else if (action === 'retry-with') {
    if (isBusy()) return toast('Stop the current reply first.');
    openPalette(id);
  } else if (action === 'fallback') {
    regenerate(id, fallbackEntry(message));
  } else if (action === 'vote') {
    vote(message);
  } else if (action === 'edit') {
    if (isBusy()) return toast('Stop the current reply first.');
    const previous = activeChat().messages.find((m) => m.id === editingId);
    editingId = id;
    if (previous) refreshMessage(previous);
    pinnedToBottom = false;
    refreshMessage(message);
    $('.edit-input').focus();
  } else if (action === 'cancel-edit') {
    editingId = null;
    refreshMessage(message);
  } else if (action === 'save-edit') {
    saveEdit(id);
  }
});
$('#thread').addEventListener('keydown', (event) => {
  if (!event.target.classList.contains('edit-input')) return;
  const id = event.target.closest('.message').dataset.id;
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    saveEdit(id);
  } else if (event.key === 'Escape') {
    event.stopPropagation();
    editingId = null;
    refreshMessage(activeChat().messages.find((m) => m.id === id));
  }
});

$('#scroll').addEventListener('scroll', () => {
  const el = $('#scroll');
  // Following resumes only on the way down, so the first step of a move upward
  // is not pulled back to the end.
  if (el.scrollHeight - el.scrollTop - el.clientHeight >= 48) pinnedToBottom = false;
  else if (el.scrollTop > lastTop) pinnedToBottom = true;
  lastTop = el.scrollTop;
  $('#jumpBtn').classList.toggle('show', !pinnedToBottom);
  $('#upBtn').classList.toggle('show', !!promptAbove());
});

// The nearest prompt of yours that has scrolled out of sight above.
function promptAbove() {
  const top = $('#scroll').getBoundingClientRect().top;
  return [...document.querySelectorAll('.message.user')].reverse().find((m) => m.getBoundingClientRect().top < top - 4);
}
// Animated here, as the built-in smooth scroll does not always move. Turning
// the wheel or pressing the mouse takes over.
let gliding = 0;
function glide(el, to, ms) {
  cancelAnimationFrame(gliding);
  const from = el.scrollTop;
  const began = performance.now();
  const step = (now) => {
    const part = ms ? Math.min(1, Math.max(0, now - began) / ms) : 1;
    el.scrollTop = from + (to - from) * (1 - (1 - part) ** 3);
    if (part < 1) gliding = requestAnimationFrame(step);
  };
  gliding = requestAnimationFrame(step);
}
for (const type of ['wheel', 'pointerdown', 'touchstart']) $('#scroll').addEventListener(type, () => cancelAnimationFrame(gliding), { passive: true });
$('#upBtn').addEventListener('click', () => {
  const prompt = promptAbove();
  if (!prompt) return;
  pinnedToBottom = false;
  const still = document.documentElement.classList.contains('reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const el = $('#scroll');
  const by = prompt.getBoundingClientRect().top - el.getBoundingClientRect().top - 12;
  glide(el, el.scrollTop + by, still ? 0 : 450 * (Number(getComputedStyle(document.documentElement).getPropertyValue('--t')) || 1));
});
$('#jumpBtn').addEventListener('click', () => {
  pinnedToBottom = true;
  scrollToBottom();
});

$('#input').addEventListener('input', () => {
  autosize();
  updateSendButton();
});
$('#input').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    send();
  }
});
$('#sendBtn').addEventListener('click', () => (isBusy() ? stopStream() : send()));

$('#attachBtn').addEventListener('click', () => $('#fileInput').click());
$('#folderBtn').addEventListener('click', () => $('#folderInput').click());
$('#folderChip button').addEventListener('click', () => setFolder(undefined));
$('#folderInput').addEventListener('change', async (event) => {
  await addFolder([...event.target.files]);
  event.target.value = '';
});
$('#fileInput').addEventListener('change', (event) => {
  addFiles([...event.target.files]);
  event.target.value = '';
});
$('#attachments').addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  const { id } = button.closest('figure').dataset;
  attachments = attachments.filter((a) => a.id !== id);
  renderAttachments();
});
document.addEventListener('paste', (event) => {
  if (document.querySelector('.overlay.open')) return;
  const files = [...(event.clipboardData?.files || [])];
  if (!files.length) return; // plain text pastes normally
  event.preventDefault();
  addFiles(files);
});
let dragDepth = 0;
const showDrop = (on) => $('#dropOverlay').classList.toggle('open', on);
const hasFiles = (event) => event.dataTransfer?.types.includes('Files');
document.addEventListener('dragenter', (event) => {
  if (!hasFiles(event)) return;
  dragDepth += 1;
  showDrop(true);
});
document.addEventListener('dragleave', (event) => {
  if (!hasFiles(event)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) showDrop(false);
});
// Dropped files must never navigate the window away from the app.
document.addEventListener('dragover', (event) => event.preventDefault());
document.addEventListener('drop', (event) => {
  event.preventDefault();
  dragDepth = 0;
  showDrop(false);
  closeOverlays();
  addFiles([...(event.dataTransfer?.files || [])]);
});

$('#personas').addEventListener('click', (event) => {
  const button = event.target.closest('[data-persona]');
  if (!button) return;
  setPersona(button.dataset.persona);
});
$('#customClose').addEventListener('click', () => showCustomBox(false));
$('#customReopen').addEventListener('click', () => showCustomBox(true));
$('#customPrompt').addEventListener('input', (event) => {
  prefs.customPrompt = event.target.value;
  persistPrefs();
});

$('#paletteInput').addEventListener('input', () => {
  paletteIndex = 0;
  renderPalette();
});
$('#paletteInput').addEventListener('keydown', (event) => {
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (step && paletteItems.length) {
    event.preventDefault();
    paletteIndex = (paletteIndex + step + paletteItems.length) % paletteItems.length;
    renderPalette();
  } else if (event.key === 'Enter') {
    event.preventDefault();
    runPaletteItem(paletteIndex);
  }
});
$('#paletteList').addEventListener('click', (event) => {
  const item = event.target.closest('[data-index]');
  if (item) runPaletteItem(Number(item.dataset.index));
});

for (const id of ['#paletteOverlay', '#catalogOverlay', '#settingsOverlay']) {
  $(id).addEventListener('pointerdown', (event) => {
    if (event.target === event.currentTarget) closeOverlays();
  });
}
$('#settingsForm').addEventListener('submit', saveSettings);
// A saved key shows as dots; typing replaces it rather than adding to it.
$('#settingsForm').addEventListener('focusin', (event) => { if (/Key$/.test(event.target.name)) event.target.select(); });
$('#settingsForm').addEventListener('click', (event) => {
  const chip = event.target.closest('[data-chip]');
  if (chip) toggleChip(chip);
  const check = event.target.closest('.key-check button');
  if (check) checkKey(check.parentElement);
});
$('#settingsClose').addEventListener('click', closeOverlays);
$('#settingsCancel').addEventListener('click', closeOverlays);
$('#signOutBtn').addEventListener('click', () => {
  window.puter.auth.signOut();
  $('#signOutBtn').hidden = true;
  toast('Signed out of Puter');
});

document.addEventListener('keydown', (event) => {
  const key = event.key.toLowerCase();
  if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && key === 'e') {
    event.preventDefault();
    setMode(prefs.mode === 'code' ? 'chat' : 'code');
    toast(prefs.mode === 'code' ? 'Code mode' : 'Chat mode');
  } else if ((event.ctrlKey || event.metaKey) && !event.altKey && key === 'k') {
    event.preventDefault();
    if (isOpen('#paletteOverlay')) closeOverlays();
    else openPalette();
  } else if ((event.ctrlKey || event.metaKey) && !event.altKey && key === 'n') {
    event.preventDefault();
    newChat();
  } else if ((event.ctrlKey || event.metaKey) && !event.altKey && key === 'b') {
    event.preventDefault();
    toggleSidebar();
  } else if ((event.ctrlKey || event.metaKey) && !event.altKey && (event.code === 'Backslash' || event.key === '\\')) {
    event.preventDefault();
    setCanvasOpen(!isCanvasOpen());
  } else if (event.key === 'Escape') {
    if (isOpen('#keyringOverlay')) $('#keyringLater').click();
    else if (isOpen('#closeOverlay')) closeChoice('cancel');
    else if (openDialogs().length || ['#projectMenu', '#modelMenu', '#modelMenuB', '#drawer'].some(isOpen)) {
      closeOverlays();
      toggleProjectMenu(false);
      $('#input').focus();
    } else {
      stopStream();
    }
  }
});

window.addEventListener('beforeunload', persist);
window.addEventListener('resize', renderPersona);
window.addEventListener('online', updateStatus);
window.addEventListener('offline', updateStatus);

$('#arenaBtn').addEventListener('click', () => setArena(!prefs.arena));
$('#canvasBtn').addEventListener('click', () => setCanvasOpen(!isCanvasOpen()));
$('#drawerBtn').addEventListener('click', () => setDrawer(!isOpen('#drawer')));
$('#drawerClose').addEventListener('click', () => setDrawer(false));
$('#swatches').addEventListener('click', (event) => {
  const swatch = event.target.closest('[data-accent]');
  if (swatch) updateAppearance('accent', swatch.dataset.accent);
});
$('#backgrounds').addEventListener('click', (event) => {
  const swatch = event.target.closest('[data-background]');
  if (swatch) updateAppearance('background', swatch.dataset.background);
});
$('#accentPick').addEventListener('input', (event) => updateAppearance('accent', event.target.value.toUpperCase()));
// A code takes effect once it is complete; the "#" may be left off.
$('#accentHex').addEventListener('input', (event) => {
  const hex = `#${event.target.value.trim().replace(/^#/, '')}`;
  if (HEX.test(hex)) updateAppearance('accent', hex.toUpperCase());
});
for (const name of Object.keys(RANGES)) {
  $(`#${name}`).addEventListener('input', (event) => updateAppearance(name, Number(event.target.value)));
}
for (const name of ['reduceMotion', 'useTemperature']) {
  $(`#${name}`).addEventListener('change', (event) => updateAppearance(name, event.target.checked));
}
$('#personaSelect').addEventListener('change', (event) => setPersona(event.target.value));
$('#keyTabs').addEventListener('click', (event) => {
  const tab = event.target.closest('[data-tab]');
  if (tab) showKeyTab(tab.dataset.tab);
});

/* ---------- start ---------- */

$('#customPrompt').value = prefs.customPrompt;
$('#personaSelect').innerHTML = [...document.querySelectorAll('#personas button')].map((b) => `<option value="${b.dataset.persona}">${b.textContent}</option>`).join('');
$('#drawer').inert = true;
applyAppearance(prefs);
initSpotlight();
initCanvas(prefs, persistPrefs, copy, toast, askToFix);
// A tool wants to write a code file: it is shown here first.
window.omni?.onPropose?.((file) => openCanvas(file.content, file.path.split('.').pop().toLowerCase(), false, {
  label: `Write ${file.path.split(/[\\/]/).pop()} to your workspace?`, answer: (yes) => window.omni.answerProposal(file.id, yes)
}), () => closeAsk());

/* ---------- closing the window ---------- */

const closeChoice = (choice) => {
  $('#closeOverlay').classList.remove('open');
  if (choice !== 'cancel' && $('#closeRemember').checked) {
    prefs.onClose = choice;
    persistPrefs();
    applyNative();
  }
  window.omni.answerClose(choice);
};
window.omni?.onClosing?.(() => {
  persist();
  $('#closeRemember').checked = false;
  $('#closeOverlay').classList.add('open');
  $('#closeTray').focus();
});
$('#closeTray').addEventListener('click', () => closeChoice('tray'));
$('#closeQuit').addEventListener('click', () => closeChoice('quit'));
$('#closeCancel').addEventListener('click', () => closeChoice('cancel'));
initVoice({
  button: $('#micBtn'),
  device: () => prefs.mic,
  bars: $('#bars'),
  toast,
  onText: (text) => {
    const input = $('#input');
    input.value = `${input.value}${input.value && !/\s$/.test(input.value) ? ' ' : ''}${text}`;
    autosize();
    updateSendButton();
  }
});
initProjects({
  openedProject: () => setMode('code'),
  prefs,
  persistPrefs,
  persist,
  toast,
  closeOverlays,
  renderSidebar,
  activeChat,
  chats: () => chats
});
initLibrary({
  toast,
  closeOverlays,
  settings: () => settings,
  changed: renderModelPill,
  use: (id) => { closeOverlays(); setModel(id); $('#input').focus(); }
});
loadOllama(settings.ollamaUrl).then(({ models }) => { if (models.length) renderModelPill(); });
applyMode();
initWorkspace(toast, { prefs, persistPrefs });
showWhatsNew(prefs, persistPrefs, usedBefore);
// An Ollama set up from the app needs a moment to start before it can load.
setTimeout(() => warm(prefs.model), 3000);
window.omni?.onAsk(({ text, note }) => {
  if (note) return toast(note);
  if (!text) return $('#input').focus();
  newChat();
  const input = $('#input');
  input.value = `"""\n${text}\n"""\n\n${input.value}`;
  autosize();
  updateSendButton();
  input.setSelectionRange(input.value.length, input.value.length);
});
// Puter.js needs a moment to load before a prompt that is already due can run.
setTimeout(checkSchedules, 5000);
setInterval(checkSchedules, 30000);
applyArena();
applySidebar();
renderModelPill();
renderSidebar();
renderThread();
renderPersona();
renderFolder();
// macOS: native traffic lights and the Cmd key.
document.body.dataset.platform = window.omni?.platform || '';
if (window.omni?.platform === 'darwin') {
  document.querySelectorAll('kbd').forEach((el) => { el.textContent = el.textContent.replace('Ctrl', 'Cmd'); });
  document.querySelectorAll('[title*="Ctrl"]').forEach((el) => { el.title = el.title.replace('Ctrl', 'Cmd'); });
}
document.fonts.ready.then(renderPersona);
initSpotify(prefs);
initExtras({
  prefs,
  persistPrefs,
  toast,
  stop: stopStream,
  closeOverlays,
  projects: allProjects,
  model: () => currentModel(),
  runSchedule,
  chats: () => chats,
  settings: () => settings,
  restore(incoming, nextPrefs, keys, projects) {
    streams.forEach((s) => s.controller.abort());
    if (!mergeProjects(projects)) return toast('Not enough local storage for that backup.');
    const byId = new Map(chats.map((c) => [c.id, c]));
    for (const chat of incoming) {
      if (!byId.has(chat.id) || chat.updatedAt > byId.get(chat.id).updatedAt) byId.set(chat.id, chat);
    }
    chats = [...byId.values()];
    if (!store.saveChats(chats)) return toast('Not enough local storage for that backup.');
    Object.assign(prefs, nextPrefs);
    persistPrefs();
    if (keys && store.saveSettings({ ...settings, ...keys }).failed) return toast('The chats were restored, but the API keys could not be stored.');
    location.reload();
  }
});
$('#input').focus();
