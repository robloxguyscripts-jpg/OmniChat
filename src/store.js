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
    localStorage.setItem(`${key}.corrupt`, localStorage.getItem(key));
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
  keepInTray: false,
  onClose: '',
  autoUpdateCheck: true,
  askHotkey: true,
  project: '',
  schedules: [],
  seenVersion: ''
};

export const uid = () => crypto.randomUUID();

export const loadChats = () => {
  const chats = read(KEYS.chats, []);
  return Array.isArray(chats) ? chats : [];
};
export const saveChats = (chats) => write(KEYS.chats, chats);
export const loadProjects = () => {
  const projects = read(KEYS.projects, []);
  return Array.isArray(projects) ? projects : [];
};
export const saveProjects = (projects) => write(KEYS.projects, projects);
// API keys are encrypted on disk (see vault.js) and plain only in memory.
const SECRETS = ['geminiKey', 'openrouterKey', 'groqKey', 'customKey'];
// Keys that could not be decrypted are kept as stored, never overwritten.
const locked = {};
export const lockedKeys = () => Object.keys(locked);

export function loadSettings() {
  const settings = { ...DEFAULT_SETTINGS, ...read(KEYS.settings, {}) };
  let plain = false;
  for (const name of SECRETS) {
    const value = String(settings[name] || '');
    if (value.startsWith('enc:v1:')) {
      const opened = window.omni?.vault?.open(value);
      if (typeof opened !== 'string') locked[name] = value;
      settings[name] = opened || '';
    } else if (value) {
      plain = true;
    }
  }
  // Keys left in plain text by an older version are encrypted right away.
  if (plain) saveSettings(settings);
  return settings;
}

export function saveSettings(settings) {
  const stored = { ...settings };
  for (const name of SECRETS) {
    if (stored[name]) {
      stored[name] = window.omni?.vault?.seal(stored[name]) || stored[name];
      delete locked[name];
    } else if (locked[name]) {
      stored[name] = locked[name];
    }
  }
  return write(KEYS.settings, stored);
}
export const loadPrefs = () => ({ ...DEFAULT_PREFS, ...read(KEYS.prefs, {}) });
export const savePrefs = (prefs) => write(KEYS.prefs, prefs);
