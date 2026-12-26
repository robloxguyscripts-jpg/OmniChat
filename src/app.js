import * as store from './store.js';
import { $, escapeHtml, toast } from './dom.js';
import { showWhatsNew } from './whats-new.js';
import { initWorkspace } from './workspace.js';
import { listModels, setAddedModels, loadOllama, warmOllama } from './providers.js';
import { initProjects, currentProject, allProjects, mergeProjects, toggleProjectMenu } from './projects.js';
import { due, dayKey } from './schedule.js';
import { initLibrary, openLibrary } from './ollama-library.js';
import { renderMarkdown } from './markdown.js';
import { badgeClass, HEAVY, messageMarkup, placeCaret } from './message-view.js';
import { initReplies, writeReply } from './reply.js';
import { initAttachments, attached, takeAttachments, takePendingFolder, applyImageSupport, renderFolder } from './attachments.js';
import { initKeySettings, openSettings } from './key-settings.js';
import { initCatalogWindow, openCatalog } from './catalog-window.js';
import { initPalette, openPalette } from './palette.js';
import { initDrawer, setDrawer } from './drawer.js';
import { applyAppearance, selectSegment, initSpotlight } from './appearance.js';
import { initCanvas, openCanvas, runInWindow, closeAsk, setCanvasOpen, isCanvasOpen } from './canvas.js';
import { canvasKind, withFiles } from './files.js';
import { initVoice } from './voice.js';
import { initExtras, openToolbox, applyNative } from './extras.js';
import { initSpotify } from './spotify.js';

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

let chats = store.loadChats();
const usedBefore = store.usedBefore();
let settings = store.loadSettings();
if (store.lockedKeys().length) setTimeout(() => toast('A saved API key could not be decrypted. Enter it again in Settings.'), 1500);
const prefs = store.loadPrefs();
let activeId = chats.some((c) => c.id === prefs.activeChatId) ? prefs.activeChatId : null;
const streams = new Map(); // messageId -> { chatId, controller, shown }
let renamingId = null;
let confirmDeleteId = null;
let editingId = null;
let pinnedToBottom = true;
let lastTop = 0; // where the chat was at its last scroll
let saveTimer = 0;
let saveWarned = false;

setAddedModels(prefs.added);

const activeChat = () => chats.find((c) => c.id === activeId) || null;
// A scheduled prompt answering in another chat does not hold this one up.
const isBusy = () => [...streams.values()].some((s) => !s.background || s.chatId === activeId);

/* ---------- persistence and feedback ---------- */

function saveChats() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  if (store.saveChats(chats)) {
    saveWarned = false;
  } else if (!saveWarned) {
    saveWarned = true;
    toast('Local storage is full, so recent changes are not saved. Export and delete old chats.');
  }
}

function saveChatsSoon() {
  if (!saveTimer) saveTimer = setTimeout(saveChats, 600);
}

const persistPrefs = () => store.savePrefs(prefs);

/* ---------- models ---------- */

function currentModel() {
  const models = listModels(settings);
  return models.find((m) => m.id === prefs.model) || models[0];
}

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
    saveChats();
  }
  renderSidebar();
}

function selectChat(id) {
  activeId = id;
  editingId = null;
  takePendingFolder();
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
  saveChats();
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

const messageView = (message) => messageMarkup(message, {
  shown: streams.get(message.id)?.shown,
  editing: message.id === editingId,
  voted: !!message.arena && prefs.votes[message.arena]?.id === message.id,
  cheaper: fallbackEntry(message).model
});

// After a failure, offer a cheaper free model.
function fallbackEntry(message) {
  const models = listModels(settings);
  const pick = (name) => models.find((m) => m.id === `puter|${name}`);
  return message.modelId === 'puter|claude-haiku-5-5' ? pick('google/gemini-3.8-flash') : pick('claude-haiku-5-5');
}

function vote(message) {
  const pair = activeChat().messages.filter((m) => m.arena === message.arena);
  const other = pair.find((m) => m.id !== message.id);
  if (!other?.content || pair.some((m) => streams.has(m.id))) return toast('Wait for both answers first.');
  if (other.model === message.model) return toast('Pick two different models to rank them.');
  if (prefs.votes[message.arena]?.id === message.id) delete prefs.votes[message.arena];
  else prefs.votes[message.arena] = { id: message.id, winner: message.model, loser: other.model };
  persistPrefs();
  pair.forEach(rebuildMessage);
}

function createMessageElement(message, animate) {
  const el = document.createElement('article');
  el.className = `message ${message.role}${animate ? ' enter' : ''}`;
  el.dataset.id = message.id;
  el.innerHTML = messageView(message);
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

function updateReplyText(message) {
  const el = $(`.message[data-id="${message.id}"]`);
  if (!el) return;
  const reply = el.querySelector('.reply');
  if (streams.has(message.id) && reply) {
    // Update only the text so the rest of the message is not rebuilt.
    reply.querySelector('.markdown').innerHTML = renderMarkdown(message.content.slice(0, streams.get(message.id).shown));
  } else {
    el.innerHTML = messageView(message);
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
  button.disabled = !busy && !text.trim() && !attached().length;
  const last = activeChat()?.messages.at(-1);
  $('#quickReplies').hidden = !(prefs.mode === 'chat' && !busy && !text && last?.role === 'assistant' && last.content && !last.error);
  $('#counter').textContent = text ? `${text.length.toLocaleString()} chars · ~${Math.ceil(text.length / 4).toLocaleString()} tokens` : '';
}

function stopStream() {
  streams.forEach((s) => { if (!s.background || s.chatId === activeId) s.controller.abort(); });
}

// A program that was asked for opens in the Canvas and runs there. Running
// still asks first unless the tools are on Full access.
const ASKS_FOR_PROGRAM = /\b(make|create|write|build|run|generate|give me|program|script|game)\b/i;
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
// mode: nothing shows the file, 'canvas' also runs it there, and 'ask' lets a
// click choose between the Canvas and a run window.
async function showFile(file, mode) {
  const result = await window.omni?.files?.read(file);
  if (!result || result.error) return toast(result?.error || 'The file could not be read.');
  const lang = file.split('.').pop().toLowerCase();
  if (mode === 'ask' && canvasKind(lang) === 'run') return runInWindow(result.text, lang);
  openCanvas(result.text, lang, !!mode);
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

function rebuildMessage(message) {
  const el = $(`.message[data-id="${message.id}"]`);
  if (el) el.innerHTML = messageView(message);
}

function generate(chat, only) {
  const entries = only ? [only] : prefs.arena ? [currentModel(), modelB()] : [currentModel()];
  const arena = entries.length > 1 ? store.uid() : undefined;
  const replies = entries.map((entry, lane) => ({
    id: store.uid(), role: 'assistant', content: '', model: entry.model, modelId: entry.id, ...(arena ? { arena, lane } : {})
  }));
  chat.messages.push(...replies);
  chat.updatedAt = Date.now();
  saveChats();
  renderSidebar();
  if (chat.id === activeId) {
    replies.forEach((reply) => appendMessage(reply, true));
    pinnedToBottom = true;
    scrollToBottom();
  }
  replies.forEach((reply, i) => writeReply(chat, reply, entries[i]));
}

// Runs a scheduled prompt in a chat of its own, without leaving the one open.
async function runSchedule(schedule) {
  const entry = listModels(settings).find((m) => m.id === schedule.model) || currentModel();
  const chat = { id: store.uid(), title: `${schedule.title} · ${new Date().toLocaleDateString()}`, createdAt: Date.now(), updatedAt: Date.now(), messages: [{ id: store.uid(), role: 'user', content: schedule.prompt }] };
  const reply = { id: store.uid(), role: 'assistant', content: '', model: entry.model, modelId: entry.id };
  chat.messages.push(reply);
  chats.push(chat);
  saveChats();
  renderSidebar();
  toast(`Running "${schedule.title}"`);
  await writeReply(chat, reply, entry, { only: ['web_search', 'web_fetch'], background: true });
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

function animateSend() {
  const button = $('#sendBtn');
  button.classList.remove('launch');
  void button.offsetWidth; // restart the animation
  button.classList.add('launch');
}

function send() {
  const input = $('#input');
  const content = input.value.trim();
  if (!content && !attached().length) return;
  if (isBusy()) return toast('A reply is still generating. Press Esc to stop it first.');

  let chat = activeChat();
  if (!chat) {
    const title = content.replace(/\s+/g, ' ').slice(0, 48) || attached()[0].name;
    chat = { id: store.uid(), title, createdAt: Date.now(), updatedAt: Date.now(), messages: [], folder: takePendingFolder(), project: currentProject()?.id };
    chats.push(chat);
    activeId = prefs.activeChatId = chat.id;
    persistPrefs();
    $('#thread').replaceChildren();
  }

  const files = takeAttachments();
  const message = { id: store.uid(), role: 'user', content, images: files.filter((a) => a.url).map((a) => a.url), files: files.filter((a) => !a.url).map(({ name, text }) => ({ name, text })) };
  chat.messages.push(message);
  appendMessage(message, true);
  animateSend();

  input.value = '';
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
  writeReply(chat, reply, entry);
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
  saveChats();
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

/* ---------- overlays: palette and settings ---------- */

const isOpen = (selector) => $(selector).classList.contains('open');

// Every dialog has the class "overlay". These two ask something, and are only
// closed by answering.
const QUESTIONS = '#keyringOverlay, #closeOverlay';
const openDialogs = () => [...document.querySelectorAll('.overlay.open')].filter((el) => !el.matches(QUESTIONS));

function closeOverlays() {
  openDialogs().forEach((el) => el.classList.remove('open'));
  setDrawer(false);
  closeMenus();
}

// What the palette lists: models to retry a message with, or everything.
function commands(retryId) {
  if (retryId) {
    return listModels(settings).map((m) => ({ group: `Retry with: ${m.group}`, icon: 'ph-shuffle', label: m.model, detail: m.source, badge: m.badge, heavy: m.heavy, run: () => regenerate(retryId, m) }));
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
$('#closeBtn').addEventListener('click', () => { saveChats(); window.omni?.close(); });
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
    saveChats();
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
      saveChats();
      rebuildMessage(message);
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
    if (previous) updateReplyText(previous);
    pinnedToBottom = false;
    updateReplyText(message);
    $('.edit-input').focus();
  } else if (action === 'cancel-edit') {
    editingId = null;
    updateReplyText(message);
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
    updateReplyText(activeChat().messages.find((m) => m.id === id));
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

for (const id of ['#paletteOverlay', '#catalogOverlay', '#settingsOverlay']) {
  $(id).addEventListener('pointerdown', (event) => {
    if (event.target === event.currentTarget) closeOverlays();
  });
}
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

window.addEventListener('beforeunload', saveChats);
window.addEventListener('resize', renderPersona);
window.addEventListener('online', updateStatus);
window.addEventListener('offline', updateStatus);

$('#arenaBtn').addEventListener('click', () => setArena(!prefs.arena));
$('#canvasBtn').addEventListener('click', () => setCanvasOpen(!isCanvasOpen()));
$('#drawerBtn').addEventListener('click', () => setDrawer(!isOpen('#drawer')));
$('#personaSelect').addEventListener('change', (event) => setPersona(event.target.value));
/* ---------- start ---------- */

$('#customPrompt').value = prefs.customPrompt;
// One part failing to start must not stop the ones after it.
function failedToStart(name, error) {
  console.error(`${name} did not start`, error);
  toast(`${name} did not start: ${error.message}`);
}
function start(name, run) {
  try {
    return run();
  } catch (error) {
    failedToStart(name, error);
  }
}
// Puts text in the message box for the person to send.
function compose(text) {
  const input = $('#input');
  input.value = text;
  input.dispatchEvent(new Event('input'));
  input.focus();
}

$('#personaSelect').innerHTML = [...document.querySelectorAll('#personas button')].map((b) => `<option value="${b.dataset.persona}">${b.textContent}</option>`).join('');
applyAppearance(prefs);
initSpotlight();
initReplies({
  prefs, streams, persist: saveChats, persistSoon: saveChatsSoon,
  settings: () => settings,
  isActive: (chat) => chat.id === activeId,
  changed: () => { updateSendButton(); updateStatus(); },
  showText: updateReplyText,
  rebuild: rebuildMessage,
  showFile: (file) => showFile(file, 'canvas'),
  finished: runInApp
});
initAttachments({ activeChat, persist: saveChats, changed: updateSendButton, closeOverlays, models: () => (prefs.arena ? [currentModel(), modelB()] : [currentModel()]) });
initKeySettings({ prefs, settings: () => settings, useSettings: (next) => { settings = next; }, setModel, modelsChanged: renderModelPill, closeOverlays });
initCatalogWindow({ prefs, persistPrefs, settings: () => settings, setModel, modelsChanged: renderModelPill, closeOverlays });
initPalette({ commands, closeOverlays });
initDrawer({ prefs, persistPrefs });
start('The Canvas', () => initCanvas({ prefs, persistPrefs, copy, toast, fix: askToFix }));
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
  saveChats();
  $('#closeRemember').checked = false;
  $('#closeOverlay').classList.add('open');
  $('#closeTray').focus();
});
$('#closeTray').addEventListener('click', () => closeChoice('tray'));
$('#closeQuit').addEventListener('click', () => closeChoice('quit'));
$('#closeCancel').addEventListener('click', () => closeChoice('cancel'));
start('Voice input', () => initVoice({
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
}));
initProjects({
  openedProject: () => setMode('code'),
  prefs,
  persistPrefs,
  saveChats,
  toast,
  closeOverlays,
  renderSidebar,
  activeChat,
  chats: () => chats
});
start('The Ollama library', () => initLibrary({
  toast,
  closeOverlays,
  settings: () => settings,
  changed: renderModelPill,
  use: (id) => { closeOverlays(); setModel(id); $('#input').focus(); }
}));
loadOllama(settings.ollamaUrl).then(({ models }) => { if (models.length) renderModelPill(); });
applyMode();
start('The workspace panel', () => initWorkspace({ toast, prefs, persistPrefs, compose }));
start("What's new", () => showWhatsNew(prefs, persistPrefs, usedBefore));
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
const spotify = start('The Spotify player', () => initSpotify(prefs));
initExtras({
  prefs,
  spotify,
  openCode: () => setMode('code'),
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
}).catch((error) => failedToStart('The toolbox', error));
$('#input').focus();
