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
  keepInTray: false,
  onClose: '',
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
  return Array.isArray(chats) ? chats : [];
};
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
  if (SECRETS.some((name) => settings[name])) saveSettings(settings);
  return settings;
}

export function saveSettings(settings) {
  const stored = { ...settings };
  for (const name of SECRETS) {
    const value = String(stored[name] || '');
    if (!value && locked[name]) {
      stored[name] = locked[name];
      continue;
    }
    const kept = window.omni?.keys?.set(name, value, settings.customBase);
    if (typeof kept !== 'string') continue; // could not be handed over: left as it is
    if (kept.startsWith('enc:v1:')) {
      locked[name] = kept;
      settings[name] = '';
    } else {
      delete locked[name];
      settings[name] = kept;
    }
    stored[name] = kept;
  }
  return write(KEYS.settings, stored);
}
export const loadPrefs = () => ({ ...DEFAULT_PREFS, ...read(KEYS.prefs, {}) });
export const savePrefs = (prefs) => write(KEYS.prefs, prefs);
