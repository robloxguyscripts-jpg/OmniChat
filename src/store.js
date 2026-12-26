// The shapes the page passes around and saves.
/**
 * @typedef {{ name: string, text: string }} TextFile
 * @typedef {{ name: string, args: object, ok: boolean, output?: string, undo?: string }} ToolStep
 * @typedef {{ id: string, role: 'user'|'assistant', content: string, images?: string[], files?: TextFile[],
 *   model?: string, error?: string, stopped?: boolean, tools?: ToolStep[], arena?: string, lane?: 0|1, cost?: number }} Message
 * @typedef {{ id: string, title: string, createdAt: number, updatedAt: number, messages: Message[],
 *   pinned?: boolean, folder?: { name: string, files: TextFile[] }, project?: string }} Chat
 * @typedef {{ id: string, provider: string, model: string, label: string, images?: boolean, badge?: string }} ModelEntry
 */

const KEYS = {
  chats: 'omnichat.chats',
  settings: 'omnichat.settings',
  prefs: 'omnichat.prefs',
  projects: 'omnichat.projects'
};

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (error) {
    // Keep the unreadable value aside so the next save does not destroy it.
    console.warn(`Could not read ${key}`, error);
    try {
      localStorage.setItem(`${key}.corrupt`, localStorage.getItem(key));
    } catch { /* no room for a copy: starting matters more */ }
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (error) {
    console.warn(`Could not save ${key}`, error);
    return false;
  }
}

export const DEFAULT_SETTINGS = {
  anthropicKey: '',
  anthropicModels: 'claude-opus-5-6, claude-sonnet-5-6, claude-haiku-5-5',
  openaiKey: '',
  openaiModels: 'gpt-6.2-sol, gpt-6-luna',
  geminiKey: '',
  geminiModels: 'gemini-3.5-flash-lite, gemini-3.8-flash',
  openrouterKey: '',
  openrouterModels: 'openrouter/auto',
  groqKey: '',
  groqModels: 'openai/gpt-oss-120b',
  customBase: '',
  customKey: '',
  customModels: '',
  ollamaUrl: 'http://localhost:11434'
};

export const DEFAULT_PREFS = {
  model: 'puter|claude-sonnet-5-6',
  persona: 'default',
  customPrompt: '',
  customHidden: false,
  sidebarCollapsed: false,
  activeChatId: null,
  arena: false,
  modelB: 'puter|google/gemini-4-argon',
  accent: 'cobalt',
  background: 'midnight',
  mode: 'chat', // the last one used is remembered
  fontSize: 14,
  speed: 1,
  reduceMotion: false,
  useTemperature: false,
  temperature: 0.7,
  canvasWidth: 500,
  added: [],
  prompts: [
    { id: 'explain', title: 'explain', text: 'Explain this simply, with one example:\n\n' },
    { id: 'review', title: 'review', text: 'Review this code. List real bugs first, then improvements:\n\n' },
    { id: 'summarize', title: 'summarize', text: 'Summarize the key points in a short list:\n\n' }
  ],
  votes: {},
  mic: '',
  hotkey: true,
  onClose: 'ask', // or 'tray' or 'quit'
  linkedEditor: '',
  spotify: true, // the player in the sidebar, on Windows and macOS
  spotifyBeat: true, // its lines follow the computer's sound
  uiSize: 'auto',
  uiScale: 1,
  keyringAsked: false,
  autoUpdateCheck: true,
  askHotkey: true,
  project: '',
  schedules: [],
  seenVersion: ''
};

export const uid = () => crypto.randomUUID();

export const loadChats = () => {
  const chats = read(KEYS.chats, []);
  return Array.isArray(chats) ? chats.filter((chat) => chat?.id && Array.isArray(chat.messages)) : [];
};
// Whether this app was used here before. Asked before anything is saved.
export const usedBefore = () => Object.keys(localStorage).some((key) => key.startsWith('omnichat.'));
export const saveChats = (chats) => write(KEYS.chats, chats);
export const loadProjects = () => {
  const projects = read(KEYS.projects, []);
  return Array.isArray(projects) ? projects : [];
};
export const saveProjects = (projects) => write(KEYS.projects, projects);
// API keys are kept by the main process (see keys.js). The page holds only a
// stand-in for each, both here and in memory.
const SECRETS = ['anthropicKey', 'openaiKey', 'geminiKey', 'openrouterKey', 'groqKey', 'customKey'];
// Older encrypted keys that cannot be opened yet are kept as stored.
const locked = {};
export const lockedKeys = () => Object.keys(locked);

export function loadSettings() {
  const settings = { ...DEFAULT_SETTINGS, ...read(KEYS.settings, {}) };
  // Keys left in this storage by an older version, plain or encrypted, are
  // handed over and replaced by their stand-ins right away.
  return SECRETS.some((name) => settings[name]) ? saveSettings(settings).settings : settings;
}

// Hands the keys over and stores the rest. Answers with the settings to use from
// now on, and with what went wrong: "keys" when one could not be kept safely,
// "space" when nothing could be stored.
export function saveSettings(wanted) {
  const settings = { ...wanted };
  const stored = { ...wanted };
  const before = read(KEYS.settings, {});
  let failed = '';
  for (const name of SECRETS) {
    const value = String(wanted[name] || '');
    if (!value && locked[name]) {
      stored[name] = locked[name];
      continue;
    }
    const kept = window.omni?.keys?.set(name, value, wanted.customBase);
    if (typeof kept !== 'string') {
      // Never written here as typed. What was here before stays as it was.
      stored[name] = settings[name] = before[name] || '';
      if (value !== stored[name]) failed = 'keys';
    } else if (kept.startsWith('enc:v1:')) {
      locked[name] = stored[name] = kept;
      settings[name] = '';
    } else {
      delete locked[name];
      stored[name] = settings[name] = kept;
    }
  }
  if (!write(KEYS.settings, stored)) failed = 'space';
  return { settings, failed };
}

// A stored value of another kind than its default is not used.
export function loadPrefs() {
  const stored = read(KEYS.prefs, {}) || {};
  // "Keep running in the tray" of versions before 2.0.3.
  if (stored.keepInTray && !stored.onClose) stored.onClose = 'tray';
  const prefs = { ...DEFAULT_PREFS };
  for (const [name, fallback] of Object.entries(DEFAULT_PREFS)) {
    const value = stored[name];
    if (value === undefined || value === '') continue;
    const fits = fallback === null ? typeof value !== 'object' : value !== null && typeof value === typeof fallback && Array.isArray(value) === Array.isArray(fallback);
    if (fits) prefs[name] = value;
  }
  return prefs;
}
export const savePrefs = (prefs) => write(KEYS.prefs, prefs);
