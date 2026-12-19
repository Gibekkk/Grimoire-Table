// The user's AI assistants (name, provider, model, key) and chat history.
// Both stay in this browser's localStorage, per signed-in account: API keys are never
// written to Firestore, so they don't leave this device except in calls to the
// provider the user chose.
const LIST_KEY = (uid) => `gt_ai_assistants_${uid}`;
const CHAT_KEY = (uid) => `gt_ai_chat_${uid}`;
const PREF_KEY = (uid) => `gt_ai_prefs_${uid}`;
const MAX_MESSAGES = 60;

const read = (k, fallback) => { try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full or blocked */ } };
const changed = () => window.dispatchEvent(new CustomEvent("gt:ai-changed"));

export function listAssistants(uid) {
  return read(LIST_KEY(uid), []).filter(a => a && a.id && a.provider);
}

export function saveAssistant(uid, assistant) {
  const list = listAssistants(uid);
  const i = list.findIndex(a => a.id === assistant.id);
  if (i >= 0) list[i] = assistant; else list.push(assistant);
  if (!list.some(a => a.isDefault)) list[0].isDefault = true;
  write(LIST_KEY(uid), list);
  changed();
}

export function removeAssistant(uid, id) {
  const list = listAssistants(uid).filter(a => a.id !== id);
  if (list.length && !list.some(a => a.isDefault)) list[0].isDefault = true;
  write(LIST_KEY(uid), list);
  changed();
}

export function setDefaultAssistant(uid, id) {
  write(LIST_KEY(uid), listAssistants(uid).map(a => ({ ...a, isDefault: a.id === id })));
  changed();
}

export function defaultAssistant(uid) {
  const list = listAssistants(uid);
  return list.find(a => a.isDefault) || list[0] || null;
}

export const newAssistantId = () => `ai_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// Chat: [{ role: "user"|"assistant", text, sent?, at, by? }] - `sent` is exactly what
// went to the model for a user turn (page context + question), so the history the
// model sees only ever grows at the end.
export function loadChat(uid) { return read(CHAT_KEY(uid), []); }
export function saveChat(uid, messages) { write(CHAT_KEY(uid), messages.slice(-MAX_MESSAGES)); }

export function loadPrefs(uid) { return { shareContext: true, assistantId: null, ...read(PREF_KEY(uid), {}) }; }
export function savePrefs(uid, prefs) { write(PREF_KEY(uid), prefs); }
