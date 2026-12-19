// Homebrew: content players and DMs make themselves (monsters, spells, magic items,
// feats, species, backgrounds) that the rest of the app treats like the bundled rules.
//
// Where it lives
// - Each creator's library: `homebrew/{id}` docs { ownerUid, ownerName, kind, name, data,
//   enabled, campaignIds, createdAt, updatedAt }. Only the creator reads or writes these.
// - Sharing to a campaign writes a copy to `campaigns/{cid}/homebrew/{id}` that every
//   member can read; the creator's saves keep those copies in step.
// - `enabled: false` hides an entry: it isn't offered for new characters or encounters,
//   but anything already using it keeps working.
// - A character that picks homebrew keeps a copy of it (`character.homebrew`), so its
//   sheet still works for the DM and party even when the entry is in someone's private
//   library, or is later hidden or deleted.
//
// In the ruleset an entry's id is `hb-<docId>` (never clashes with bundled ids) and it
// carries `homebrew: { docId, ownerUid, ownerName, enabled }`.
import { db } from "./db.js";
import { loadRuleset } from "./data-loader.js";

export const KINDS = {
  monster: { list: "monsters", label: "Monster", plural: "Monsters" },
  spell: { list: "spells", label: "Spell", plural: "Spells" },
  item: { list: "magicItems", label: "Magic Item", plural: "Magic Items" },
  feat: { list: "feats", label: "Feat", plural: "Feats" },
  species: { list: "species", label: "Species", plural: "Species" },
  background: { list: "backgrounds", label: "Background", plural: "Backgrounds" }
};
const LISTS = Object.values(KINDS).map(k => k.list);

export const hbId = (docId) => `hb-${docId}`;
export const isHomebrew = (entry) => !!entry?.homebrew;
// Offered for new picks (hidden entries aren't)
export const usable = (entry) => !entry?.homebrew || entry.homebrew.enabled !== false;

export function toEntry(doc) {
  return {
    ...(doc.data || {}),
    id: hbId(doc.id),
    name: doc.name,
    source: `Homebrew by ${doc.ownerName || "someone"}`,
    homebrew: { docId: doc.id, ownerUid: doc.ownerUid, ownerName: doc.ownerName || "", enabled: doc.enabled !== false, kind: doc.kind }
  };
}

// The bundled ruleset with homebrew added. `docs` are library/campaign docs (the newest
// copy of each wins); `extra` are entries already in ruleset form (character copies),
// used only when no doc supplies that id. Hidden entries are left out unless their id
// is in `keepIds` (things already in use) or `includeHidden` is set.
export function mergeHomebrew(base, docs = [], { extra = {}, keepIds = new Set(), includeHidden = false } = {}) {
  const newest = new Map();
  docs.forEach(d => {
    if (!d || !KINDS[d.kind]) return;
    const cur = newest.get(d.id);
    if (!cur || (d.updatedAt || 0) >= (cur.updatedAt || 0)) newest.set(d.id, d);
  });
  const entries = [...newest.values()].map(toEntry);
  const have = new Set(entries.map(e => e.id));
  Object.values(extra || {}).forEach(e => { if (e?.id && !have.has(e.id) && e.homebrew?.kind) entries.push(e); });
  const out = { ...base };
  LISTS.forEach(l => { out[l] = [...(base[l] || [])]; });
  entries.forEach(e => {
    if (!includeHidden && !usable(e) && !keepIds.has(e.id)) return;
    out[KINDS[e.homebrew.kind].list].push(e);
  });
  const byId = (list) => new Map((list || []).map(x => [x.id, x]));
  Object.defineProperty(out, "index", {
    enumerable: false,
    value: {
      ...(base.index || {}),
      species: byId(out.species), backgrounds: byId(out.backgrounds), feats: byId(out.feats),
      spells: byId(out.spells), monsters: byId(out.monsters)
    }
  });
  out.homebrewCount = entries.length;
  return out;
}

// Library docs of this user plus the shared docs of these campaigns
export async function loadHomebrewDocs({ uid = null, campaignIds = [] } = {}) {
  const lists = await Promise.all([
    uid ? db.homebrew.listMine(uid).catch(() => []) : [],
    ...[...new Set(campaignIds.filter(Boolean))].map(cid => db.homebrew.listCampaign(cid).catch(() => []))
  ]);
  return lists.flat();
}

// Ids of homebrew entries a character refers to (species, background, feats, spells...)
export function homebrewIdsIn(obj) {
  const ids = new Set();
  JSON.stringify(obj || {}, (k, v) => { if (typeof v === "string" && /^hb-[A-Za-z0-9_-]+$/.test(v) && k !== "id") ids.add(v); return v; });
  return ids;
}

// The ruleset for a character: the viewer's library (if they can use it), the character's
// campaign, and the copies the character carries. Hidden entries stay only if it uses them.
export async function loadRulesetForCharacter(character, { viewerUid = null } = {}) {
  const base = await loadRuleset();
  const ownerView = viewerUid && (character?.ownerUid === viewerUid || (character?.sharedWith || []).includes(viewerUid));
  const docs = await loadHomebrewDocs({ uid: ownerView ? viewerUid : null, campaignIds: [character?.campaignId] });
  const used = homebrewIdsIn({ ...character, homebrew: undefined });
  return mergeHomebrew(base, docs, { extra: character?.homebrew || {}, keepIds: used });
}

// Bundled ruleset + the copies a character carries (cheap; for lists like the dashboard)
export function withCharacterHomebrew(base, character) {
  if (!character?.homebrew || !Object.keys(character.homebrew).length) return base;
  return mergeHomebrew(base, [], { extra: character.homebrew, includeHidden: true });
}

// The `homebrew` map a character should carry: a copy of every entry it refers to.
// Returns null when the stored copies are already current.
export function homebrewSnapshot(character, ruleset) {
  const ids = homebrewIdsIn({ ...character, homebrew: undefined });
  const want = {};
  ids.forEach(id => {
    const e = LISTS.map(l => (ruleset[l] || []).find(x => x.id === id)).find(Boolean) || character.homebrew?.[id];
    if (e) want[id] = e;
  });
  const cur = character.homebrew || {};
  const same = Object.keys(want).length === Object.keys(cur).length && Object.keys(want).every(id => JSON.stringify(want[id]) === JSON.stringify(cur[id]));
  return same ? null : want;
}

// ---------------- Saving ----------------
// Firestore can't store `undefined`; drop it (and empty strings in optional fields stay)
function clean(v) {
  if (Array.isArray(v)) return v.map(clean).filter(x => x !== undefined);
  if (v && typeof v === "object") {
    const o = {};
    Object.entries(v).forEach(([k, x]) => { const c = clean(x); if (c !== undefined) o[k] = c; });
    return o;
  }
  return v === undefined ? undefined : v;
}

// Who can see an entry: "private" (only its creator), "campaign" (the campaigns it's
// shared with) or "public" (anyone; it can be shared with campaigns as well).
// Entries saved before this setting existed go by their campaigns.
export const VISIBILITY = { private: "Private", campaign: "Campaign", public: "Public" };
export function visibilityOf(doc) {
  if (VISIBILITY[doc?.visibility]) return doc.visibility;
  return doc?.campaignIds?.length ? "campaign" : "private";
}

// Create or update a library entry and keep its campaign copies in step.
// doc: { id?, kind, name, data, enabled, visibility, campaignIds }; prev: the doc before this save.
export async function saveHomebrew(user, doc, prev = null) {
  const now = Date.now();
  const visibility = visibilityOf(doc);
  const body = clean({
    ownerUid: user.uid, ownerName: user.displayName || "Someone",
    kind: doc.kind, name: (doc.name || "").trim() || "Untitled", data: doc.data || {},
    enabled: doc.enabled !== false, visibility,
    campaignIds: visibility === "private" ? [] : [...new Set(doc.campaignIds || [])],
    createdAt: prev?.createdAt || now, updatedAt: now
  });
  let id = doc.id;
  if (id) await db.homebrew.update(id, body);
  else id = await db.homebrew.create(body);
  const before = new Set(prev?.campaignIds || []);
  await Promise.all([
    ...body.campaignIds.map(cid => db.homebrew.setCampaignCopy(cid, id, body)),
    ...[...before].filter(cid => !body.campaignIds.includes(cid)).map(cid => db.homebrew.removeCampaignCopy(cid, id))
  ]);
  return id;
}

export async function deleteHomebrew(doc) {
  await Promise.all((doc.campaignIds || []).map(cid => db.homebrew.removeCampaignCopy(cid, doc.id).catch(() => {})));
  await db.homebrew.remove(doc.id);
}

// Using your own homebrew in a campaign (placing a monster, making an NPC from it):
// share it there so the players' screens can show it too. Returns true if it shared it.
export async function ensureSharedWith(user, entry, campaignId) {
  if (!entry?.homebrew || !campaignId || entry.homebrew.ownerUid !== user?.uid) return false;
  const doc = (await db.homebrew.listMine(user.uid)).find(d => d.id === entry.homebrew.docId);
  if (!doc || (doc.campaignIds || []).includes(campaignId)) return false;
  const visibility = visibilityOf(doc) === "public" ? "public" : "campaign";
  await saveHomebrew(user, { ...doc, visibility, campaignIds: [...(doc.campaignIds || []), campaignId] }, doc);
  return true;
}

// Live homebrew for a campaign screen: the campaign's shared entries plus this user's
// library. cb(docs) fires on every change. Returns an unsubscribe function.
export function subscribeCampaignHomebrew(campaignId, uid, cb) {
  let shared = [], mine = [];
  const emit = () => cb([...shared, ...mine]);
  const u1 = db.homebrew.subscribeCampaign(campaignId, (l) => { shared = l; emit(); });
  const u2 = uid ? db.homebrew.subscribeMine(uid, (l) => { mine = l; emit(); }) : () => {};
  return () => { u1(); u2(); };
}
