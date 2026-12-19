// Homebrew library: everything you've made (edit, hide/show, share with campaigns,
// copy, delete) and what others have shared in your campaigns (read, copy to yours).
import { db } from "../db.js";
import { h, escapeHtml, toast } from "../util.js";
import { getCurrentUser } from "../auth.js";
import { loadRuleset } from "../data-loader.js";
import { confirmDialog, chooseDialog } from "../dialogs.js";
import { KINDS, VISIBILITY, visibilityOf, toEntry, deleteHomebrew, saveHomebrew, mergeHomebrew } from "../homebrew.js";
import { openHomebrewEditor } from "../homebrew-editor.js";
import { itemInfoHtml } from "../item-info.js";

const para = (t) => escapeHtml(t || "").split("\n").filter(Boolean).map(p => `<p>${p}</p>`).join("");

// A readable summary of an entry (the compendium shows items its own way)
export function homebrewDetailHtml(entry, ruleset) {
  const k = entry.homebrew?.kind;
  const line = (label, v) => v || v === 0 ? `<div><span class="lbl">${escapeHtml(label)}</span> ${escapeHtml(String(v))}</div>` : "";
  const entries = (title, list) => list?.length ? `<h5>${escapeHtml(title)}</h5>${list.map(e => `<p><b>${escapeHtml(e.name)}.</b> ${escapeHtml(e.description || "")}</p>`).join("")}` : "";
  if (k === "item") return itemInfoHtml(ruleset, { kind: "magic", entry });
  if (k === "monster") {
    const a = entry.abilityScores || {};
    return `<div class="hb-detail-grid">${line("Size & type", `${entry.size} ${entry.creatureType}, ${entry.alignment}`)}${line("AC", entry.ac)}${line("HP", `${entry.hpAverage} (${entry.hpFormula})`)}${line("Speed", entry.speed)}${line("CR", `${entry.cr} (${entry.xp} XP)`)}${line("Senses", entry.senses)}${line("Languages", entry.languages)}${line("Saves", entry.saves)}${line("Skills", entry.skills)}${line("Resistances", entry.resistances)}${line("Immunities", entry.immunities)}</div>
      <div class="hb-detail-abilities">${["str", "dex", "con", "int", "wis", "cha"].map(x => `<span><b>${x.toUpperCase()}</b> ${a[x] ?? 10}</span>`).join("")}</div>
      ${entries("Traits", entry.traits)}${entries("Actions", entry.actions)}${entries("Bonus Actions", entry.bonusActions)}${entries("Reactions", entry.reactions)}${entries("Legendary Actions", entry.legendaryActions)}`;
  }
  if (k === "spell") return `<div class="hb-detail-grid">${line("Level", entry.level ? `Level ${entry.level} ${entry.school}` : `${entry.school} cantrip`)}${line("Casting time", `${entry.castingTime}${entry.ritual ? " (ritual)" : ""}`)}${line("Range", entry.range)}${line("Components", `${entry.components}${entry.material ? ` (${entry.material})` : ""}`)}${line("Duration", `${entry.concentration ? "Concentration, " : ""}${entry.duration}`)}${line("Spell lists", (entry.classes || []).join(", "))}${line("Damage", entry.damageDice ? `${entry.damageDice} ${entry.damageType || ""}` : "")}${line("Save", entry.save?.toUpperCase())}</div>${para(entry.description)}${entry.higherLevel ? `<p><b>Using a Higher-Level Spell Slot.</b> ${escapeHtml(entry.higherLevel)}</p>` : ""}`;
  if (k === "feat") return `<div class="hb-detail-grid">${line("Category", entry.category)}${line("Prerequisite", entry.prerequisite)}${entry.repeatable ? line("Repeatable", "Yes") : ""}</div>${para(entry.description)}`;
  if (k === "species") return `<div class="hb-detail-grid">${line("Type", entry.creatureType)}${line("Size", (entry.size || []).join(" or "))}${line("Speed", `${entry.speed} ft.`)}${line("Darkvision", entry.darkvision ? `${entry.darkvision} ft.` : "")}${line("Resistances", (entry.resistances || []).join(", "))}</div>${entries("Traits", (entry.traits || []).map(t => ({ ...t, name: t.unlockLevel > 1 ? `${t.name} (level ${t.unlockLevel})` : t.name })))}`;
  if (k === "background") {
    const sk = (id) => ruleset?.skills?.find(s => s.id === id)?.name || id;
    return `<div class="hb-detail-grid">${line("Ability scores", (entry.abilityScores || []).map(a => a.toUpperCase()).join(", "))}${line("Skills", (entry.skills || []).map(sk).join(", "))}${line("Tool", entry.tool)}${line("Origin feat", entry.feat)}${line("Equipment", `(A) ${entry.equipmentText}; or (B) ${entry.goldAlternative} GP`)}</div>`;
  }
  return "";
}

// One line describing an official entry in the picker
function officialMeta(kind, e) {
  if (kind === "monster") return `CR ${e.cr} ${e.size || ""} ${e.creatureType || ""}`;
  if (kind === "spell") return e.level ? `Level ${e.level} ${e.school}` : `${e.school} cantrip`;
  if (kind === "item") return `${e.rarity || ""} ${e.type || ""}${e.subtype ? ` (${e.subtype})` : ""}`;
  if (kind === "feat") return ({ origin: "Origin", general: "General", "fighting-style": "Fighting Style", "epic-boon": "Epic Boon" })[e.category] || e.category || "";
  if (kind === "species") return `${(e.size || []).join(" or ")} ${e.creatureType || ""}`;
  if (kind === "background") return e.feat || "";
  return "";
}

// Search the official rules for one kind; resolves to the chosen entry or null
export function pickOfficial(kind, ruleset) {
  const list = (ruleset[KINDS[kind].list] || []).filter(e => !e.homebrew).sort((a, b) => a.name.localeCompare(b.name));
  return new Promise(resolve => {
    const overlay = h("div", { class: "modal-overlay" });
    const box = h("div", { class: "modal-box hb-pick", role: "dialog", "aria-label": `Copy an official ${KINDS[kind].label}` });
    const head = h("div", { class: "hb-ed-head" });
    head.appendChild(h("h3", {}, `Copy an official ${escapeHtml(KINDS[kind].label.toLowerCase())}`));
    const closeBtn = h("button", { class: "icon-btn", type: "button", title: "Close" }, "✕");
    head.appendChild(closeBtn);
    const search = h("input", { type: "search", placeholder: `Search ${list.length} ${KINDS[kind].plural.toLowerCase()}…`, "aria-label": "Search" });
    const results = h("div", { class: "hb-pick-list" });
    box.appendChild(head); box.appendChild(search); box.appendChild(results);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    const done = (r) => { overlay.remove(); document.removeEventListener("keydown", onKey); resolve(r); };
    const onKey = (e) => { if (e.key === "Escape") done(null); };
    document.addEventListener("keydown", onKey);
    closeBtn.addEventListener("click", () => done(null));
    overlay.addEventListener("click", (e) => { if (e.target === overlay) done(null); });
    const draw = () => {
      const q = search.value.trim().toLowerCase();
      const hits = list.filter(e => !q || `${e.name} ${officialMeta(kind, e)}`.toLowerCase().includes(q));
      results.innerHTML = "";
      hits.slice(0, 100).forEach(e => {
        const b = h("button", { type: "button", class: "hb-pick-row" }, `<b>${escapeHtml(e.name)}</b> <span class="meta">${escapeHtml(officialMeta(kind, e))}</span>`);
        b.addEventListener("click", () => done(e));
        results.appendChild(b);
      });
      if (!hits.length) results.appendChild(h("p", { class: "meta" }, "Nothing matches."));
      else if (hits.length > 100) results.appendChild(h("p", { class: "meta" }, `${hits.length - 100} more: keep typing to narrow it down.`));
    };
    search.addEventListener("input", draw);
    draw();
    setTimeout(() => search.focus(), 0);
  });
}

// A new library doc (not saved yet) built from an official entry, for the editor
export function docFromOfficial(kind, entry) {
  const { id, name, source, homebrew, ...data } = JSON.parse(JSON.stringify(entry));
  return { kind, name, basedOn: name, data, enabled: true, visibility: "private", campaignIds: [] };
}

export async function renderHomebrew(container) {
  const user = getCurrentUser();
  const base = await loadRuleset();
  let campaigns = [];
  try { campaigns = await db.campaigns.listMine(user.uid); } catch { /* offline */ }
  let mine = [], shared = new Map(), pub = []; // shared: campaignId -> docs; pub: everyone's public entries
  let kindFilter = "", q = "";
  const open = new Set();
  try { kindFilter = sessionStorage.getItem("gt_hb_kind") || ""; } catch { /* noop */ }

  const main = h("div", { class: "main homebrew-page" });
  const head = h("div", { class: "hb-page-head" });
  head.appendChild(h("h1", {}, "Homebrew"));
  const newBtn = h("button", { class: "btn primary", type: "button" }, "+ New homebrew");
  head.appendChild(newBtn);
  main.appendChild(head);
  main.appendChild(h("p", { class: "meta" }, "Make your own monsters, spells, magic items, feats, species and backgrounds, from scratch or by copying an official one. Each is Private (only you), Campaign (everyone in the campaigns you pick can use it in character creation, on sheets and, for monsters, in the VTT) or Public (anyone can find and copy it). Hide one to stop it being picked: anything already using it keeps working."));
  const controls = h("div", { class: "compendium-controls" });
  const kindSel = h("select", { "aria-label": "Kind" });
  kindSel.appendChild(h("option", { value: "" }, "All kinds"));
  Object.entries(KINDS).forEach(([k, d]) => kindSel.appendChild(h("option", { value: k, selected: kindFilter === k ? "selected" : null }, d.plural)));
  const search = h("input", { type: "search", placeholder: "Search homebrew…", "aria-label": "Search homebrew" });
  controls.appendChild(search); controls.appendChild(kindSel);
  main.appendChild(controls);
  const mineBox = h("section", { class: "hb-section" });
  const sharedBox = h("section", { class: "hb-section" });
  const pubBox = h("section", { class: "hb-section" });
  main.appendChild(mineBox); main.appendChild(sharedBox); main.appendChild(pubBox);
  container.appendChild(main);

  const rulesetNow = () => mergeHomebrew(base, [...mine, ...[...shared.values()].flat(), ...pub], { includeHidden: true });
  const campName = (id) => campaigns.find(c => c.id === id)?.name || "a campaign";
  const matches = (d) => (!kindFilter || d.kind === kindFilter) && (!q || `${d.name} ${KINDS[d.kind]?.label} ${JSON.stringify(d.data || {})}`.toLowerCase().includes(q));

  async function edit(doc) {
    await openHomebrewEditor({ user, doc, ruleset: rulesetNow(), campaigns });
  }
  async function createNew() {
    const kind = await chooseDialog({ title: "New homebrew", message: "What are you making?", choices: Object.entries(KINDS).map(([k, d]) => ({ value: k, label: d.label })) });
    if (!kind) return;
    const how = await chooseDialog({ title: `New ${KINDS[kind].label.toLowerCase()}`, message: "Start from scratch, or copy an official one and change what you like?",
      choices: [{ value: "blank", label: "Start blank" }, { value: "official", label: `Copy an official ${KINDS[kind].label.toLowerCase()}…` }] });
    if (!how) return;
    if (how === "official") {
      const entry = await pickOfficial(kind, base);
      if (!entry) return;
      await edit(docFromOfficial(kind, entry));
      return;
    }
    await edit({ kind, enabled: true, visibility: "private", campaignIds: [] });
  }
  newBtn.addEventListener("click", createNew);

  function row(doc, { own, isPublic = false }) {
    const entry = toEntry(doc);
    const r = h("div", { class: `compendium-row hb-row ${doc.enabled === false ? "hb-hidden" : ""}` });
    const key = `${own ? "m" : isPublic ? "p" : "s"}:${doc.id}`;
    const vis = visibilityOf(doc);
    const top = h("div", { class: "hb-row-top" });
    const toggle = h("button", { class: "compendium-toggle", type: "button", "aria-expanded": String(open.has(key)) },
      `<span class="arrow">${open.has(key) ? "▾" : "▸"}</span> <b>${escapeHtml(doc.name)}</b> <span class="badge">${escapeHtml(KINDS[doc.kind]?.label || doc.kind)}</span>${doc.enabled === false ? ` <span class="badge hb-badge-hidden">Hidden</span>` : ""} <span class="meta">${own
        ? `<span class="badge hb-vis-badge hb-vis-${vis}">${VISIBILITY[vis]}</span> ${vis === "private" ? "Only you" : [vis === "public" ? "Anyone can copy it" : "", doc.campaignIds?.length ? `Shared with ${escapeHtml(doc.campaignIds.map(campName).join(", "))}` : ""].filter(Boolean).join(" · ")}`
        : `by ${escapeHtml(doc.ownerName || "someone")}`}</span>`);
    top.appendChild(toggle);
    const btns = h("div", { class: "hb-row-btns" });
    const btn = (label, title, fn, cls = "btn sm ghost") => { const b = h("button", { class: cls, type: "button", title }, label); b.addEventListener("click", fn); btns.appendChild(b); };
    if (own) {
      btn("Edit", "Change it (shared copies update too)", () => edit(doc));
      btn(doc.enabled === false ? "Show" : "Hide", doc.enabled === false ? "Make it available to pick again" : "Stop it being picked for new characters and encounters (anything using it keeps working)",
        async () => { await saveHomebrew(user, { ...doc, enabled: doc.enabled === false }, doc); toast(doc.enabled === false ? `${doc.name} is available again` : `${doc.name} is hidden`); });
      btn("Copy", "Make a copy to build on", () => edit({ kind: doc.kind, name: `${doc.name} (copy)`, data: JSON.parse(JSON.stringify(doc.data || {})), enabled: true, visibility: "private", campaignIds: [] }));
      btn("Delete", "Delete it from your library and every campaign", async () => {
        if (!await confirmDialog(`Delete ${doc.name}? Characters that already use it keep their copy, but it's gone from your library${doc.campaignIds?.length ? " and your campaigns" : ""}.`, { okLabel: "Delete", danger: true })) return;
        await deleteHomebrew(doc); toast(`${doc.name} deleted`);
      });
    } else {
      btn("Copy to my library", "Make your own copy you can change", () => edit({ kind: doc.kind, name: doc.name, basedOn: `${doc.name} by ${doc.ownerName || "someone"}`, data: JSON.parse(JSON.stringify(doc.data || {})), enabled: true, visibility: "private", campaignIds: [] }));
    }
    top.appendChild(btns);
    const body = h("div", { class: "compendium-body" }, open.has(key) ? homebrewDetailHtml(entry, rulesetNow()) : "");
    body.hidden = !open.has(key);
    toggle.addEventListener("click", () => {
      open.has(key) ? open.delete(key) : open.add(key);
      if (open.has(key)) body.innerHTML = homebrewDetailHtml(entry, rulesetNow());
      body.hidden = !open.has(key);
      toggle.setAttribute("aria-expanded", String(open.has(key)));
      toggle.querySelector(".arrow").textContent = open.has(key) ? "▾" : "▸";
    });
    r.appendChild(top); r.appendChild(body);
    return r;
  }

  function draw() {
    mineBox.innerHTML = "";
    const myList = mine.filter(matches).sort((a, b) => a.name.localeCompare(b.name));
    mineBox.appendChild(h("h2", {}, `My homebrew (${mine.length})`));
    if (!mine.length) {
      const empty = h("div", { class: "empty-state" }, "<p>Nothing here yet.</p>");
      const b = h("button", { class: "btn primary", type: "button" }, "Make your first homebrew");
      b.addEventListener("click", createNew);
      empty.appendChild(b);
      mineBox.appendChild(empty);
    } else if (!myList.length) mineBox.appendChild(h("p", { class: "meta" }, "Nothing matches."));
    myList.forEach(d => mineBox.appendChild(row(d, { own: true })));

    sharedBox.innerHTML = "";
    const others = campaigns.map(c => [c, (shared.get(c.id) || []).filter(d => d.ownerUid !== user.uid && matches(d))]).filter(([, l]) => l.length);
    if (others.length) {
      sharedBox.appendChild(h("h2", {}, "Shared in my campaigns"));
      others.forEach(([c, list]) => {
        sharedBox.appendChild(h("h3", { class: "hb-camp" }, escapeHtml(c.name)));
        list.sort((a, b) => a.name.localeCompare(b.name)).forEach(d => sharedBox.appendChild(row(d, { own: false })));
      });
    }

    // Everyone else's public homebrew (hidden ones aren't offered)
    pubBox.innerHTML = "";
    const pubAll = pub.filter(d => d.ownerUid !== user.uid && d.enabled !== false);
    pubBox.appendChild(h("h2", {}, `Public homebrew (${pubAll.length})`));
    const pubList = pubAll.filter(matches).sort((a, b) => a.name.localeCompare(b.name));
    if (!pubAll.length) pubBox.appendChild(h("p", { class: "meta" }, "Nobody has made anything public yet. Set one of yours to Public to share it with everyone."));
    else if (!pubList.length) pubBox.appendChild(h("p", { class: "meta" }, "Nothing matches."));
    pubList.slice(0, 200).forEach(d => pubBox.appendChild(row(d, { own: false, isPublic: true })));
    if (pubList.length > 200) pubBox.appendChild(h("p", { class: "meta" }, `${pubList.length - 200} more: search to narrow it down.`));
  }

  const unsubs = [db.homebrew.subscribeMine(user.uid, (list) => { mine = list; draw(); }), db.homebrew.subscribePublic((list) => { pub = list; draw(); })];
  campaigns.forEach(c => unsubs.push(db.homebrew.subscribeCampaign(c.id, (list) => { shared.set(c.id, list); draw(); })));
  search.addEventListener("input", () => { q = search.value.trim().toLowerCase(); draw(); });
  kindSel.addEventListener("change", () => { kindFilter = kindSel.value; try { sessionStorage.setItem("gt_hb_kind", kindFilter); } catch { /* noop */ } draw(); });
  draw();
  return () => unsubs.forEach(u => u());
}
