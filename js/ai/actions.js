// What the assistant can make in the app. It proposes an action as a fenced
// ```grimoire block holding one JSON object; the chat shows it as a card and nothing
// happens until the user presses its button (homebrew opens in the editor to review).
import { db } from "../db.js";
import { h, escapeHtml, toast } from "../util.js";
import { loadRuleset } from "../data-loader.js";
import { KINDS, loadHomebrewDocs, mergeHomebrew, usable } from "../homebrew.js";
import { openHomebrewEditor } from "../homebrew-editor.js";
import { createNpcFromMonster } from "../monsters.js";
import { once } from "./context.js";

// The fixed part of the system prompt (kept identical between requests so it caches)
export const SYSTEM_PROMPT = `You are the assistant built into Grimoire Table, a virtual tabletop and campaign manager for Dungeons & Dragons 5th edition using the 2024 rules (2024 Player's Handbook, Dungeon Master's Guide and Monster Manual).

For players you are a personal assistant: explain rules, help build and level characters, suggest tactics and spells, and keep track of what's on their sheet. For Dungeon Masters you also help prepare sessions: encounters, NPCs, monsters, maps, loot, plot hooks and pacing. Base answers on the 2024 rules; say when something is an optional rule or a judgment call. Be concise and use short Markdown (headings, lists, bold). Each user message may start with a "Page context" section describing what the user has open; use it, and don't repeat it back.

## Looking things up

You have tools to search this table's library: the app's rules data (spells, monsters, magic items, feats, classes and class features, species, backgrounds, equipment, class options, and the user's homebrew) and the full text of the rulebooks listed under "Library" in the page context. For questions about specific rules, spells, monsters, items, conditions or class features, search before answering instead of relying on memory, open the full entry or page when an excerpt isn't enough, and cite what you used, like (PHB p. 375) or (spell: Fireball). Book page numbers are the PDF's page numbers. The book text comes from scans, so it can contain split words or OCR typos; read through them and don't copy them. Where the 2024 books and older ones (Xanathar's, Tasha's) differ, the 2024 rules win; say when an option comes from an older book. If no tools are available, use any "Library excerpts" given with the message. When you propose NPCs or place monsters, use names or ids that the search found.

## Making things in the app

When the user asks you to create something the app can make, add one fenced code block per item with the language tag grimoire, holding a single JSON object. The app shows each block as a card and creates the item only when the user confirms, so propose freely, but only use actions the page context lists as available. Write a short sentence about each item outside the block. Keep JSON valid: double quotes, no comments, no trailing commas.

### homebrew (anyone): a homebrew entry, opened in the editor for the user to review
{"action":"homebrew","kind":"monster","name":"Bog Hag","data":{...}}
kind is one of monster, spell, item, feat, species, background. data fields by kind:
- monster: size ("Tiny"…"Gargantuan"), creatureType, alignment, cr (string: "0","1/8","1/4","1/2","1"…"30"), ac (number), hpFormula ("8d8+16"), hpAverage (number), speed ("30 ft., Swim 30 ft."), abilityScores {"str":10,"dex":10,"con":10,"int":10,"wis":10,"cha":10}, saves ("Dex +5, Wis +3"), skills ("Perception +4"), resistances, vulnerabilities, immunities, senses ("Darkvision 60 ft."), languages, and lists of {"name","description"} for traits, actions, bonusActions, reactions, legendaryActions. Write attacks in the 2024 style so the app can roll them: "Melee Attack Roll: +5, reach 5 ft. Hit: 7 (1d8 + 3) Slashing damage plus 3 (1d6) Poison damage." Saving throw effects: "Dexterity Saving Throw: DC 13, each creature in a 15-foot Cone. Failure: 14 (4d6) Fire damage. Success: Half damage." Give every monster at least one action.
- spell: level (0 for a cantrip, 1-9), school, classes (list of bard, cleric, druid, paladin, ranger, sorcerer, warlock, wizard), castingTime, range, components ("V, S, M"), material, duration, ritual, concentration, attackRoll (booleans), save ("str"…"cha" or null), damageDice ("8d6"), damageType (lowercase, e.g. "fire"), healDice, description, higherLevel.
- item (magic item): type (Wondrous Item, Weapon, Armor, Potion, Ring, Rod, Scroll, Staff, Wand), subtype, rarity (Common, Uncommon, Rare, Very Rare, Legendary, Artifact), attunement (boolean), attunementBy, charges, bonus, acBonus, saveBonus (numbers), description.
- feat: category (origin, general, fighting-style, epic-boon), prerequisite, repeatable (boolean), description.
- species: creatureType, size (list, e.g. ["Medium"]), speed (number), darkvision (number of feet, 0 for none), resistances (list of lowercase damage types), traits (list of {"name","description","unlockLevel"}).
- background: abilityScores (exactly 3 of "str","dex","con","int","wis","cha"), skills (exactly 2 skill ids, lowercase with hyphens, e.g. "sleight-of-hand"), featId (an origin feat id such as "alert", "magic-initiate", "savage-attacker", "skilled", "tough"), featList ("cleric", "druid" or "wizard" when featId is magic-initiate), tool, gold (number), equipmentText.

### npc (Dungeon Master, in their campaign): an NPC on the campaign roster
{"action":"npc","name":"Captain Vex","monster":"Bandit Captain","personality":"…","notes":"…"}
monster (optional) names an official or homebrew stat block to build the NPC from. Without it, give species (e.g. "human", "elf", "dwarf"), class (e.g. "fighter", "wizard"), level, abilityScores, hp, ac and alignment.

### map (Dungeon Master, in their campaign): a battle map drawn as SVG
{"action":"map","name":"Flooded Crypt","widthSquares":20,"heightSquares":15,"svg":"<svg xmlns=\\"http://www.w3.org/2000/svg\\" viewBox=\\"0 0 200 150\\">…</svg>"}
The SVG's viewBox is 10 units per 5-foot square (width = widthSquares × 10, height = heightSquares × 10). Draw a top-down battle map: fill the whole background, show floors, walls, doors, water, furniture and cover with simple shapes and muted colours, no grid lines (the app draws the grid), no external images or fonts, little or no text. Keep maps 10-30 squares on a side and the SVG under 15,000 characters.

### lore (Dungeon Master, in their campaign): an entry in the campaign's lore book
{"action":"lore","kind":"faction","title":"The Ashen Veil","summary":"One line","body":"Details in Markdown…","tags":["act 1"],"revealed":false}
kind is one of location, faction, npc, item, history, deity, creature, secret, other. revealed true lets the players read it in their Journal; keep secrets unrevealed.

### arc (Dungeon Master, in their campaign): a story arc with its quests or beats, for the story planner
{"action":"arc","title":"The Drowned Crown","summary":"…","quests":[{"title":"Find the smuggler's ledger","details":"…"}]}

### session (Dungeon Master, in their campaign): a planned session in the session log
{"action":"session","title":"Into the Sunken Vault","date":"2026-12-24","plan":"Strong start: …\n\nScenes:\n- …\n\nSecrets & clues:\n- …"}
The page context's "Story so far" shows the DM's arcs, quests, recent recaps, next session plan and lore; build on it and keep it consistent.

### place (Dungeon Master, with a map open in the VTT): put monsters on the open map
{"action":"place","monsters":[{"monster":"Goblin Warrior","count":3,"hidden":true}]}
monster is an official or homebrew monster name; hidden keeps them invisible to players until revealed.`;

export function parseAction(text) {
  try {
    const j = JSON.parse(text.trim());
    return j && typeof j === "object" && typeof j.action === "string" ? j : null;
  } catch { return null; }
}

// Which actions the current page allows, as a line for the page context
export function availableActions(ctx) {
  const list = ["homebrew"];
  if (ctx.campaignId && ctx.isDm) list.push("npc", "map", "lore", "arc", "session");
  if (ctx.actions?.place) list.push("place");
  return list;
}

const norm = (s) => String(s || "").trim().toLowerCase();
async function rulesetFor(user, campaignId) {
  const base = await loadRuleset();
  try { return mergeHomebrew(base, await loadHomebrewDocs({ uid: user.uid, campaignIds: campaignId ? [campaignId] : [] })); } catch { return base; }
}
export function findMonster(ruleset, name) {
  const list = (ruleset.monsters || []).filter(usable);
  const n = norm(name);
  return list.find(m => norm(m.id) === n || norm(m.name) === n) || list.find(m => norm(m.name).startsWith(n)) || list.find(m => norm(m.name).includes(n)) || null;
}

// ---------------- Doing them ----------------
async function doHomebrew(a, { user }) {
  if (!KINDS[a.kind]) throw new Error(`Unknown homebrew kind "${a.kind}"`);
  const ruleset = await loadRuleset();
  let campaigns = [];
  try { campaigns = await db.campaigns.listMine(user.uid); } catch { /* offline */ }
  const id = await openHomebrewEditor({ user, ruleset, campaigns, doc: { kind: a.kind, name: String(a.name || "").slice(0, 80), basedOn: "the assistant's draft", data: a.data && typeof a.data === "object" ? a.data : {}, enabled: true, visibility: "private", campaignIds: [] } });
  return id ? "Saved to your homebrew" : null;
}

async function doNpc(a, { user, ctx }) {
  const campaignId = ctx.campaignId;
  const name = String(a.name || "").trim().slice(0, 80) || "Unnamed NPC";
  const ruleset = await rulesetFor(user, campaignId);
  const extra = { personality: String(a.personality || ""), ...(a.alignment ? { alignment: String(a.alignment) } : {}) };
  const m = a.monster ? findMonster(ruleset, a.monster) : null;
  if (a.monster && !m) throw new Error(`No monster called "${a.monster}" in the rules or your homebrew`);
  if (m) {
    const id = await createNpcFromMonster(m, { name, user, campaignId });
    const cur = await db.characters.get(id);
    await db.characters.update(id, { ...extra, notes: [a.notes, cur?.notes].filter(Boolean).join("\n\n") });
    return `${name} added to the NPC roster (from ${m.name})`;
  }
  const ABIL = ["str", "dex", "con", "int", "wis", "cha"];
  const scores = {};
  ABIL.forEach(k => { scores[k] = Math.max(1, Math.min(30, parseInt(a.abilityScores?.[k], 10) || 10)); });
  const level = Math.max(1, Math.min(20, parseInt(a.level, 10) || 1));
  const classId = (ruleset.classes || []).find(c => norm(c.id) === norm(a.class) || norm(c.name) === norm(a.class))?.id || null;
  const speciesId = (ruleset.species || []).find(s => norm(s.id) === norm(a.species) || norm(s.name) === norm(a.species))?.id || null;
  const hp = Math.max(1, parseInt(a.hp, 10) || 10);
  await db.characters.create({
    ownerUid: user.uid, ownerName: user.displayName, isNpc: true, name, portraitBase64: null,
    classId, classes: classId ? [{ classId, level, subclassId: null }] : [], speciesId, backgroundId: null,
    alignment: "", backstory: "", appearance: {}, level, xp: 0,
    abilityScores: scores, abilityOverrides: {}, skillOverrides: {}, savingThrowOverrides: {},
    skillProficiencies: [], skillExpertise: [], savingThrowProficiencies: [],
    equipmentChoice: "A", weaponMasteries: [], featChoices: {},
    hp: { current: hp, max: hp, temp: 0 }, hitDiceUsed: 0, armorClassOverride: parseInt(a.ac, 10) || null,
    acAdjustments: [], inspiration: false, currency: { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 },
    resourcesUsed: {}, spellsPrepared: [], spellSlotsUsed: {}, pactSlotsUsed: 0,
    campaignId, notes: String(a.notes || ""), ...extra
  });
  return `${name} added to the NPC roster`;
}

// SVG → a JPEG the size of the map (10 SVG units per square), within the map size limit
export function svgToMapImage(svg, wSq, hSq) {
  const gridPx = Math.max(30, Math.min(100, Math.floor(1400 / Math.max(wSq, hSq))));
  const W = wSq * gridPx, H = hSq * gridPx;
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = W; c.height = H;
      const g = c.getContext("2d");
      g.fillStyle = "#2b2b2b"; g.fillRect(0, 0, W, H);
      g.drawImage(img, 0, 0, W, H);
      let q = 0.88, url = c.toDataURL("image/jpeg", q);
      while (url.length > 900000 && q > 0.4) { q -= 0.12; url = c.toDataURL("image/jpeg", q); }
      resolve({ dataUrl: url, gridPx, widthPx: W, heightPx: H });
    };
    img.onerror = () => reject(new Error("The map drawing isn't valid SVG"));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
}

const squares = (v, d) => Math.max(5, Math.min(40, parseInt(v, 10) || d));
function cleanSvg(svg) {
  let s = String(svg || "").trim();
  if (!/^<svg[\s>]/i.test(s)) return null;
  if (!/xmlns=/.test(s)) s = s.replace(/^<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  return s;
}

async function doMap(a, { ctx }) {
  const name = String(a.name || "").trim().slice(0, 80) || "New map";
  const wSq = squares(a.widthSquares, 20), hSq = squares(a.heightSquares, 15);
  const svg = cleanSvg(a.svg);
  let map = { name, backgroundBase64: null, gridPx: 70, widthPx: wSq * 70, heightPx: hSq * 70 };
  if (svg) { const r = await svgToMapImage(svg, wSq, hSq); map = { name, backgroundBase64: r.dataUrl, gridPx: r.gridPx, widthPx: r.widthPx, heightPx: r.heightPx }; }
  await db.maps.create(ctx.campaignId, map);
  return `${name} added to your maps (${wSq}×${hSq} squares)`;
}

const KINDS_LORE = ["location", "faction", "npc", "item", "history", "deity", "creature", "secret", "other"];
const str = (v, n) => String(v ?? "").slice(0, n);
async function doLore(a, { ctx }) {
  const title = str(a.title || a.name, 100).trim() || "Untitled";
  await db.story.add(ctx.campaignId, {
    type: "lore", kind: KINDS_LORE.includes(a.kind) ? a.kind : "other", title, summary: str(a.summary, 200), body: str(a.body || a.details, 20000),
    tags: (Array.isArray(a.tags) ? a.tags : []).map(t => str(t, 40)).filter(Boolean).slice(0, 12), revealed: a.revealed === true
  });
  return `${title} added to your lore`;
}
async function doArc(a, { ctx }) {
  const title = str(a.title || a.name, 100).trim() || "New arc";
  const arcId = await db.story.add(ctx.campaignId, { type: "arc", title, summary: str(a.summary, 4000), status: "active", order: Date.now() % 100000, revealed: false });
  const quests = (Array.isArray(a.quests) ? a.quests : []).slice(0, 30);
  await Promise.all(quests.map((q, i) => db.story.add(ctx.campaignId, {
    type: "quest", arcId, title: str(typeof q === "string" ? q : q.title, 140) || `Beat ${i + 1}`, details: str(q.details, 4000), status: "todo", order: i, revealed: false
  })));
  return `Arc "${title}" added with ${quests.length} quests`;
}
async function doSession(a, { ctx }) {
  const all = await once(cb => db.story.subscribe(ctx.campaignId, cb));
  const number = Math.max(0, ...all.filter(e => e.type === "session").map(e => e.number || 0)) + 1;
  await db.story.add(ctx.campaignId, {
    type: "session", number, title: str(a.title, 100), date: /^\d{4}-\d{2}-\d{2}$/.test(a.date || "") ? a.date : "", status: "planned",
    plan: str(a.plan, 20000), recap: "", questIds: [], revealed: false
  });
  return `Session ${number} planned in your session log`;
}

async function doPlace(a, { ctx }) {
  if (!ctx.actions?.place) throw new Error("Open the VTT with a map first");
  return ctx.actions.place(Array.isArray(a.monsters) ? a.monsters : []);
}

const RUN = { homebrew: doHomebrew, npc: doNpc, map: doMap, place: doPlace, lore: doLore, arc: doArc, session: doSession };

// ---------------- Cards ----------------
function summary(a) {
  const k = KINDS[a.kind]?.label || a.kind;
  if (a.action === "homebrew") {
    const d = a.data || {};
    const bits = a.kind === "monster" ? [`CR ${d.cr ?? "?"}`, d.size, d.creatureType, d.ac && `AC ${d.ac}`, d.hpAverage && `HP ${d.hpAverage}`]
      : a.kind === "spell" ? [d.level ? `Level ${d.level}` : "Cantrip", d.school] : a.kind === "item" ? [d.rarity, d.type] : [d.category || d.creatureType];
    return { title: `Homebrew ${k}: ${a.name || "Untitled"}`, meta: bits.filter(Boolean).join(" · "), button: "Review in editor" };
  }
  if (a.action === "npc") return { title: `NPC: ${a.name || "Unnamed"}`, meta: a.monster ? `Stat block: ${a.monster}` : [a.species, a.class, a.level && `level ${a.level}`].filter(Boolean).join(" "), button: "Add to roster" };
  if (a.action === "map") return { title: `Map: ${a.name || "New map"}`, meta: `${squares(a.widthSquares, 20)} × ${squares(a.heightSquares, 15)} squares`, button: "Create map" };
  if (a.action === "lore") return { title: `Lore: ${a.title || a.name || "Untitled"}`, meta: [a.kind, a.summary, a.revealed ? "shared with players" : null].filter(Boolean).join(" · "), button: "Add to lore" };
  if (a.action === "arc") return { title: `Story arc: ${a.title || "New arc"}`, meta: (a.quests || []).map(q => typeof q === "string" ? q : q.title).filter(Boolean).join(" → "), button: "Add to story" };
  if (a.action === "session") return { title: `Session plan: ${a.title || "Next session"}`, meta: [a.date, String(a.plan || "").split("\n")[0]].filter(Boolean).join(" · "), button: "Add to session log" };
  if (a.action === "place") return { title: "Place monsters", meta: (a.monsters || []).map(m => `${m.count > 1 ? `${m.count} × ` : ""}${m.monster || m.name || "?"}${m.hidden ? " (hidden)" : ""}`).join(", "), button: "Place on map" };
  return { title: `Unknown action "${a.action}"`, meta: "", button: null };
}

function blockedWhy(a, ctx) {
  if (!RUN[a.action]) return "The app doesn't know this action.";
  if (["npc", "map", "lore", "arc", "session"].includes(a.action) && !(ctx.campaignId && ctx.isDm)) return "Open your campaign as its DM to use this.";
  if (a.action === "place" && !ctx.actions?.place) return "Open the VTT (as DM) with a map to place monsters.";
  return null;
}

// state: { done?: string } kept by the caller so a re-render doesn't offer it again
export function actionCard(a, { user, getContext, state, onDone }) {
  const s = summary(a);
  const card = h("div", { class: `ai-action ai-action-${escapeHtml(a.action)}` });
  card.appendChild(h("div", { class: "ai-action-title" }, escapeHtml(s.title)));
  if (s.meta) card.appendChild(h("div", { class: "ai-action-meta" }, escapeHtml(s.meta)));
  if (a.action === "map" && cleanSvg(a.svg)) {
    card.appendChild(h("img", { class: "ai-map-preview", alt: "Map preview", src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(cleanSvg(a.svg))}` }));
  }
  const row = h("div", { class: "ai-action-row" });
  if (state.done) row.appendChild(h("span", { class: "ai-action-done" }, `✓ ${escapeHtml(state.done)}`));
  else if (s.button) {
    const b = h("button", { class: "btn sm primary", type: "button" }, escapeHtml(s.button));
    b.addEventListener("click", async () => {
      const ctx = await getContext();
      const why = blockedWhy(a, ctx);
      if (why) { toast(why, "error"); return; }
      b.disabled = true;
      try {
        const msg = await RUN[a.action](a, { user, ctx });
        if (msg) { state.done = msg; onDone?.(); toast(msg); row.innerHTML = ""; row.appendChild(h("span", { class: "ai-action-done" }, `✓ ${escapeHtml(msg)}`)); }
        else b.disabled = false;
      } catch (e) {
        console.error(e);
        toast(e?.message || String(e), "error");
        b.disabled = false;
      }
    });
    row.appendChild(b);
  }
  const raw = h("button", { class: "btn sm ghost", type: "button", title: "Show the JSON the assistant wrote" }, "{ }");
  raw.addEventListener("click", () => {
    const pre = card.querySelector("pre");
    if (pre) pre.remove(); else card.appendChild(h("pre", { class: "ai-code" }, `<code>${escapeHtml(JSON.stringify(a, null, 2))}</code>`));
  });
  row.appendChild(raw);
  card.appendChild(row);
  return card;
}
