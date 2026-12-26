// One file with the chats and settings, written out and read back in.
import * as store from './store.js';
import { $ } from './dom.js';

let app; // { toast, chats, prefs, projects, settings, restore }

export const initBackup = (hooks) => { app = hooks; };

const validId = (id) => typeof id === 'string' && /^[\w-]{1,64}$/.test(id);

export async function exportBackup() {
  const data = { app: 'OmniChat', format: 1, chats: app.chats(), prefs: app.prefs, projects: app.projects() };
  if ($('#backupKeys').checked) {
    const keys = await window.omni?.keys?.export();
    if (!keys) return app.toast('Not exported.');
    data.settings = { ...app.settings(), ...keys };
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
  link.download = `omnichat-backup-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

// A backup is a file from outside, so only well-formed values are taken from it.
export function cleanChat(chat) {
  if (!chat || !validId(chat.id) || !Array.isArray(chat.messages)) return null;
  const files = (list) => (Array.isArray(list) ? list.filter((f) => typeof f?.name === 'string' && typeof f.text === 'string') : []);
  const messages = chat.messages
    .filter((m) => m && validId(m.id) && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .map((m) => ({
      ...m,
      arena: validId(m.arena) ? m.arena : undefined,
      lane: m.lane === 1 ? 1 : 0,
      cost: Number.isFinite(m.cost) ? m.cost : undefined,
      images: Array.isArray(m.images) ? m.images.filter((src) => typeof src === 'string' && src.startsWith('data:image/')) : undefined,
      files: files(m.files)
    }));
  const folder = chat.folder && typeof chat.folder.name === 'string' ? { name: chat.folder.name, files: files(chat.folder.files) } : undefined;
  return {
    id: chat.id, title: String(chat.title || 'Chat').slice(0, 120), pinned: !!chat.pinned,
    createdAt: Number(chat.createdAt) || Date.now(), updatedAt: Number(chat.updatedAt) || Date.now(), messages, folder,
    project: validId(chat.project) ? chat.project : undefined
  };
}

export function cleanPrefs(incoming, current) {
  const next = {};
  for (const [key, fallback] of Object.entries(store.DEFAULT_PREFS)) {
    const value = incoming?.[key];
    if (key === 'activeChatId' || value === undefined || value === null) continue;
    if (typeof value === typeof fallback && Array.isArray(value) === Array.isArray(fallback)) next[key] = value;
  }
  const text = (v) => typeof v === 'string';
  next.prompts = [...current.prompts, ...(next.prompts || []).filter((p) => validId(p?.id) && text(p.title) && text(p.text) && !current.prompts.some((c) => c.id === p.id))];
  // Schedules from a file arrive switched off, so nothing runs by surprise.
  next.schedules = [...current.schedules, ...(next.schedules || [])
    .filter((s) => validId(s?.id) && text(s.title) && text(s.prompt) && text(s.time) && !current.schedules.some((c) => c.id === s.id))
    .map((s) => ({ ...s, on: false }))];
  next.added = [...current.added, ...(next.added || []).filter((m) => text(m?.id) && !current.added.some((c) => c.id === m.id))];
  next.votes = { ...Object.fromEntries(Object.entries(next.votes || {}).filter(([, v]) => text(v?.winner) && text(v?.loser))), ...current.votes };
  return next;
}

export async function importBackup(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    return app.toast('That file is not a readable backup.');
  }
  if (data?.app !== 'OmniChat' || !Array.isArray(data.chats)) return app.toast('That is not an OmniChat backup.');
  app.restore(
    data.chats.map(cleanChat).filter(Boolean),
    cleanPrefs(data.prefs, app.prefs),
    data.settings && Object.fromEntries(Object.keys(store.DEFAULT_SETTINGS).filter((k) => typeof data.settings[k] === 'string').map((k) => [k, data.settings[k]])),
    data.projects
  );
}
