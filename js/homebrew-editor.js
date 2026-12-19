// The homebrew editor: one form per kind, producing entries in the same shape as the
// bundled data so character creation, sheets, the compendium and the VTT use them as-is.
import { h, escapeHtml, toast } from "./util.js";
import { compressImageToBase64, IMAGE_PRESETS } from "./image-utils.js";
import { KINDS, saveHomebrew, visibilityOf } from "./homebrew.js";

const ABILITIES = ["str", "dex", "con", "int", "wis", "cha"];
const DAMAGE = ["acid", "bludgeoning", "cold", "fire", "force", "lightning", "necrotic", "piercing", "poison", "psychic", "radiant", "slashing", "thunder"];
const SIZES = ["Tiny", "Small", "Medium", "Large", "Huge", "Gargantuan"];
const SCHOOLS = ["Abjuration", "Conjuration", "Divination", "Enchantment", "Evocation", "Illusion", "Necromancy", "Transmutation"];
const CASTERS = ["bard", "cleric", "druid", "paladin", "ranger", "sorcerer", "warlock", "wizard"];
const ITEM_TYPES = ["Wondrous Item", "Weapon", "Armor", "Potion", "Ring", "Rod", "Scroll", "Staff", "Wand"];
const RARITIES = ["Common", "Uncommon", "Rare", "Very Rare", "Legendary", "Artifact", "Varies"];
const FEAT_CATS = [["origin", "Origin"], ["general", "General"], ["fighting-style", "Fighting Style"], ["epic-boon", "Epic Boon"]];
// CR → [XP, proficiency bonus]
const CR = { "0": [10, 2], "1/8": [25, 2], "1/4": [50, 2], "1/2": [100, 2], "1": [200, 2], "2": [450, 2], "3": [700, 2], "4": [1100, 2], "5": [1800, 3], "6": [2300, 3], "7": [2900, 3], "8": [3900, 3], "9": [5000, 4], "10": [5900, 4], "11": [7200, 4], "12": [8400, 4], "13": [10000, 5], "14": [11500, 5], "15": [13000, 5], "16": [15000, 5], "17": [18000, 6], "18": [20000, 6], "19": [22000, 6], "20": [25000, 6], "21": [33000, 7], "22": [41000, 7], "23": [50000, 7], "24": [62000, 7], "25": [75000, 8], "26": [90000, 8], "27": [105000, 8], "28": [120000, 8], "29": [135000, 9], "30": [155000, 9] };
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const mod = (score) => Math.floor(((parseInt(score, 10) || 10) - 10) / 2);
const summaryOf = (text) => { const t = String(text || "").replace(/\s+/g, " ").trim(); return t.length > 220 ? `${t.slice(0, 217).replace(/\s\S*$/, "")}…` : t; };
const avgOf = (formula) => {
  const m = String(formula || "").replace(/\s+/g, "").match(/^(\d+)d(\d+)([+-]\d+)?$/i);
  return m ? Math.floor(parseInt(m[1], 10) * (parseInt(m[2], 10) + 1) / 2) + parseInt(m[3] || "0", 10) : null;
};

// Field specs: { key, label, type, options, placeholder, help, half }
function fieldsFor(kind, ruleset) {
  const opt = (list) => list.map(x => Array.isArray(x) ? x : [x, typeof x === "string" ? cap(x) : String(x)]);
  switch (kind) {
    case "monster": return [
      { key: "size", label: "Size", type: "select", options: opt(SIZES), half: true, def: "Medium" },
      { key: "creatureType", label: "Type", type: "text", placeholder: "Fiend (Demon)", half: true, def: "Humanoid" },
      { key: "alignment", label: "Alignment", type: "text", placeholder: "Chaotic Evil", half: true, def: "Neutral" },
      { key: "cr", label: "Challenge Rating", type: "select", options: opt(Object.keys(CR)), half: true, def: "1" },
      { key: "ac", label: "Armor Class", type: "number", half: true, def: 12 },
      { key: "hpFormula", label: "Hit Dice", type: "text", placeholder: "4d8+4", half: true, help: "Average HP is worked out from this if you leave HP empty" },
      { key: "hpAverage", label: "Hit Points", type: "number", half: true },
      { key: "speed", label: "Speed", type: "text", placeholder: "30 ft., Fly 60 ft.", half: true, def: "30 ft." },
      { key: "abilityScores", label: "Ability Scores", type: "abilities" },
      { key: "saves", label: "Saving Throws", type: "text", placeholder: "Dex +5, Wis +3", half: true },
      { key: "skills", label: "Skills", type: "text", placeholder: "Perception +4, Stealth +6", half: true },
      { key: "resistances", label: "Resistances", type: "text", placeholder: "Cold, Fire", half: true },
      { key: "vulnerabilities", label: "Vulnerabilities", type: "text", placeholder: "Radiant", half: true },
      { key: "immunities", label: "Immunities (damage and conditions)", type: "text", placeholder: "Poison; Charmed, Poisoned" },
      { key: "senses", label: "Senses", type: "text", placeholder: "Darkvision 60 ft.", half: true, help: "Passive Perception is added for you" },
      { key: "languages", label: "Languages", type: "text", placeholder: "Common, Abyssal", half: true, def: "Common" },
      { key: "traits", label: "Traits", type: "entries" },
      { key: "actions", label: "Actions", type: "entries", help: "Write attacks the usual way and the dice roll on their own: \"Melee Attack Roll: +5, reach 5 ft. Hit: 7 (1d8 + 3) Slashing damage plus 3 (1d6) Fire damage.\"" },
      { key: "bonusActions", label: "Bonus Actions", type: "entries" },
      { key: "reactions", label: "Reactions", type: "entries" },
      { key: "legendaryActions", label: "Legendary Actions", type: "entries" },
      { key: "imageBase64", label: "Token picture", type: "image" }
    ];
    case "spell": return [
      { key: "level", label: "Level", type: "select", options: [["0", "Cantrip"], ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => [String(n), `Level ${n}`])], half: true, def: "1" },
      { key: "school", label: "School", type: "select", options: opt(SCHOOLS), half: true, def: "Evocation" },
      { key: "classes", label: "Spell lists", type: "multi", options: opt(CASTERS) },
      { key: "castingTime", label: "Casting Time", type: "text", half: true, def: "Action" },
      { key: "range", label: "Range", type: "text", half: true, def: "60 feet" },
      { key: "components", label: "Components", type: "text", half: true, def: "V, S" },
      { key: "material", label: "Material", type: "text", half: true, placeholder: "a pinch of sulfur" },
      { key: "duration", label: "Duration", type: "text", half: true, def: "Instantaneous" },
      { key: "flags", label: "", type: "bools", options: [["ritual", "Ritual"], ["concentration", "Concentration"], ["attackRoll", "Spell attack roll"]] },
      { key: "save", label: "Saving throw", type: "select", options: [["", "None"], ...ABILITIES.map(a => [a, a.toUpperCase()])], half: true },
      { key: "damageDice", label: "Damage dice", type: "text", half: true, placeholder: "3d6" },
      { key: "damageType", label: "Damage type", type: "select", options: [["", "None"], ...opt(DAMAGE)], half: true },
      { key: "healDice", label: "Healing dice", type: "text", half: true, placeholder: "2d8" },
      { key: "description", label: "Description", type: "textarea" },
      { key: "higherLevel", label: "Using a Higher-Level Spell Slot", type: "textarea", small: true }
    ];
    case "item": return [
      { key: "type", label: "Type", type: "select", options: opt(ITEM_TYPES), half: true, def: "Wondrous Item" },
      { key: "subtype", label: "Subtype", type: "text", half: true, placeholder: "Longsword, Any Light Armor…" },
      { key: "rarity", label: "Rarity", type: "select", options: opt(RARITIES), half: true, def: "Uncommon" },
      { key: "charges", label: "Charges", type: "text", half: true, placeholder: "3" },
      { key: "flags", label: "", type: "bools", options: [["attunement", "Requires attunement"]] },
      { key: "attunementBy", label: "Attunement by", type: "text", placeholder: "a Wizard", half: true },
      { key: "bonus", label: "Attack & damage bonus", type: "number", half: true },
      { key: "acBonus", label: "AC bonus", type: "number", half: true },
      { key: "saveBonus", label: "Saving throw bonus", type: "number", half: true },
      { key: "description", label: "Description", type: "textarea" }
    ];
    case "feat": return [
      { key: "category", label: "Category", type: "select", options: FEAT_CATS, half: true, def: "general" },
      { key: "prerequisite", label: "Prerequisite", type: "text", half: true, placeholder: "Level 4+, Strength 13+" },
      { key: "flags", label: "", type: "bools", options: [["repeatable", "Can be taken more than once"]] },
      { key: "description", label: "Description", type: "textarea" }
    ];
    case "species": return [
      { key: "creatureType", label: "Creature type", type: "text", half: true, def: "Humanoid" },
      { key: "speed", label: "Speed (ft.)", type: "number", half: true, def: 30 },
      { key: "size", label: "Size", type: "multi", options: opt(["Small", "Medium", "Large"]), def: ["Medium"] },
      { key: "darkvision", label: "Darkvision (ft., 0 for none)", type: "number", half: true, def: 0 },
      { key: "resistances", label: "Damage resistances", type: "multi", options: opt(DAMAGE) },
      { key: "traits", label: "Traits", type: "entries", levels: true }
    ];
    case "background": {
      const origin = (ruleset?.feats || []).filter(f => f.category === "origin");
      return [
        { key: "abilityScores", label: "Ability scores (pick 3)", type: "multi", options: ABILITIES.map(a => [a, a.toUpperCase()]), exactly: 3 },
        { key: "skills", label: "Skill proficiencies (pick 2)", type: "multi", options: (ruleset?.skills || []).map(s => [s.id, s.name]), exactly: 2 },
        { key: "featId", label: "Origin feat", type: "select", options: origin.map(f => [f.id, f.name]), half: true, def: "alert" },
        { key: "featList", label: "Magic Initiate spell list", type: "select", options: [["cleric", "Cleric"], ["druid", "Druid"], ["wizard", "Wizard"]], half: true, def: "wizard", showIf: (v) => v.featId === "magic-initiate" },
        { key: "tool", label: "Tool proficiency", type: "text", half: true, placeholder: "Thieves' Tools" },
        { key: "gold", label: "Gold with option A", type: "number", half: true, def: 10 },
        { key: "equipmentText", label: "Starting equipment (option A)", type: "textarea", small: true, placeholder: "Dagger, Traveler's Clothes, Pouch, 10 GP" }
      ];
    }
  }
  return [];
}

// Turn the form's values into an entry like the bundled data's
function finish(kind, v, ruleset) {
  const num = (x) => (x === "" || x == null || isNaN(x)) ? null : Number(x);
  const flags = v.flags || {};
  switch (kind) {
    case "monster": {
      const scores = v.abilityScores;
      const [xp, pb] = CR[v.cr] || [200, 2];
      const hp = num(v.hpAverage) ?? avgOf(v.hpFormula) ?? 10;
      let senses = String(v.senses || "").trim();
      const pp = senses.match(/Passive Perception\s+(\d+)/i)?.[1];
      const passive = pp ? parseInt(pp, 10) : 10 + mod(scores.wis) + (parseInt(String(v.skills || "").match(/Perception\s*\+(\d+)/i)?.[1], 10) - mod(scores.wis) || 0);
      if (!pp) senses = `${senses ? `${senses}; ` : ""}Passive Perception ${passive}`;
      const out = { size: v.size, creatureType: v.creatureType || "Humanoid", alignment: v.alignment || "Neutral", ac: num(v.ac) ?? 10,
        initiative: mod(scores.dex), hpAverage: hp, hpFormula: v.hpFormula || `${hp}`, speed: v.speed || "30 ft.", abilityScores: scores,
        senses, languages: v.languages || "—", cr: v.cr, xp, pb, passivePerception: passive, treasure: [], token: null,
        actions: v.actions || [] };
      ["saves", "skills", "resistances", "vulnerabilities", "immunities"].forEach(k => { if (v[k]) out[k] = v[k]; });
      ["traits", "bonusActions", "reactions", "legendaryActions"].forEach(k => { if (v[k]?.length) out[k] = v[k]; });
      if (out.legendaryActions) out.legendaryUses = "Legendary Action Uses: 3. Immediately after another creature's turn, it can expend a use to take one of the following actions. It regains all expended uses at the start of each of its turns.";
      if (v.imageBase64) out.imageBase64 = v.imageBase64;
      return out;
    }
    case "spell": {
      const level = parseInt(v.level, 10) || 0;
      return { level, school: v.school, classes: v.classes || [], castingTime: v.castingTime || "Action", ritual: !!flags.ritual, range: v.range || "Self",
        components: v.components || "V, S", duration: v.duration || "Instantaneous", concentration: !!flags.concentration,
        damageDice: v.damageDice || null, damageType: v.damageType || null, save: v.save || null, attackRoll: !!flags.attackRoll,
        healDice: v.healDice || null, summary: summaryOf(v.description), description: v.description || "", higherLevel: v.higherLevel || null,
        material: v.material || null, cantripScaling: level === 0 && !!v.damageDice };
    }
    case "item":
      return { type: v.type, subtype: v.subtype || null, rarity: v.rarity, attunement: !!flags.attunement, attunementBy: v.attunementBy || null,
        charges: v.charges || null, bonus: num(v.bonus), acBonus: num(v.acBonus), saveBonus: num(v.saveBonus), attackBonus: null, variable: false,
        summary: summaryOf(v.description), description: v.description || "", themes: [] };
    case "feat":
      return { category: v.category, prerequisite: v.prerequisite || null, repeatable: !!flags.repeatable, summary: summaryOf(v.description), description: v.description || "", grants: {} };
    case "species":
      return { creatureType: v.creatureType || "Humanoid", size: v.size?.length ? v.size : ["Medium"], speed: num(v.speed) ?? 30,
        ...(num(v.darkvision) ? { darkvision: num(v.darkvision) } : {}), resistances: v.resistances || [],
        traits: (v.traits || []).map(t => ({ ...t, unlockLevel: t.unlockLevel || 1 })), choices: [] };
    case "background": {
      const feat = (ruleset?.feats || []).find(f => f.id === v.featId);
      const list = v.featId === "magic-initiate" ? v.featList : null;
      const gold = num(v.gold) ?? 0;
      return { abilityScores: v.abilityScores, featId: v.featId, featList: list, feat: `${feat?.name || v.featId}${list ? ` (${cap(list)})` : ""}`,
        skills: v.skills, tool: v.tool || "None", toolChoice: null, equipmentText: v.equipmentText || `${gold} GP`,
        equipment: { items: [], gold }, goldAlternative: 50 };
    }
  }
  return {};
}

// Fields the form doesn't edit but a copied entry (an official one, say) relies on:
// species choices and extra HP, feat benefits, starting gear, monster art and treasure.
// They're carried over unless the form produced something of its own.
const NOT_DATA = new Set(["id", "name", "source", "homebrew", "index"]);
const CARRY = { species: ["choices"], feat: ["grants"], monster: ["token", "treasure", "legendaryUses"], item: ["themes", "attackBonus", "variable"], background: ["toolChoice"] };
function withCarried(kind, out, orig, fields) {
  if (!orig) return out;
  const formKeys = new Set(fields.map(f => f.key));
  // Anything the form owns stays as the form left it (a cleared field is meant to be gone)
  Object.entries(orig).forEach(([k, x]) => { if (!NOT_DATA.has(k) && !formKeys.has(k) && !(k in out) && x !== undefined) out[k] = x; });
  (CARRY[kind] || []).forEach(k => {
    const x = orig[k];
    if (x != null && !(Array.isArray(x) && !x.length) && !(typeof x === "object" && !Array.isArray(x) && !Object.keys(x).length)) out[k] = x;
  });
  if (kind === "monster" && !out.legendaryActions) delete out.legendaryUses;
  if (kind === "background" && orig.equipment?.items?.length) out.equipment = { ...out.equipment, items: orig.equipment.items };
  return out;
}

// Initial form values from a saved entry (the reverse of finish where it matters)
function startValues(kind, data, fields) {
  const v = {};
  fields.forEach(f => {
    if (f.type === "bools") { v.flags = {}; f.options.forEach(([k]) => { v.flags[k] = !!data[k]; }); return; }
    let x = data[f.key];
    if (kind === "background" && f.key === "gold") x = data.equipment?.gold;
    if (kind === "spell" && f.key === "level" && x != null) x = String(x);
    if (typeof x === "boolean" && f.type !== "bools") x = null; // e.g. official spells' material: true
    if (x === undefined || x === null) x = f.def ?? (f.type === "multi" || f.type === "entries" ? [] : f.type === "abilities" ? { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 } : "");
    v[f.key] = Array.isArray(x) ? x.map(e => (e && typeof e === "object") ? { ...e } : e) : (x && typeof x === "object") ? { ...x } : x;
  });
  return v;
}

// Opens the editor. doc: an existing library doc (or { kind } for a new one; `data` and
// `name` may be prefilled, e.g. when copying). Resolves to the saved id, or null.
export function openHomebrewEditor({ user, doc, ruleset, campaigns = [] }) {
  const kind = doc.kind;
  const fields = fieldsFor(kind, ruleset);
  const values = startValues(kind, doc.data || {}, fields);
  let name = doc.name || "";
  let enabled = doc.enabled !== false;
  let visibility = visibilityOf(doc);
  let shareTo = new Set(doc.campaignIds || []);
  return new Promise(resolve => {
    const overlay = h("div", { class: "modal-overlay" });
    const box = h("div", { class: "modal-box homebrew-editor", role: "dialog", "aria-label": `${doc.id ? "Edit" : "New"} homebrew ${KINDS[kind].label}` });
    const head = h("div", { class: "hb-ed-head" });
    head.appendChild(h("h3", {}, `${doc.id ? "Edit" : "New"} ${escapeHtml(KINDS[kind].label)}${doc.basedOn && !doc.id ? ` <span class="meta">based on ${escapeHtml(doc.basedOn)}</span>` : ""}`));
    const closeBtn = h("button", { class: "icon-btn", type: "button", title: "Close" }, "✕");
    head.appendChild(closeBtn);
    const body = h("div", { class: "hb-ed-body" });
    const foot = h("div", { class: "hb-ed-foot" });
    box.appendChild(head); box.appendChild(body); box.appendChild(foot);
    overlay.appendChild(box);
    document.body.appendChild(overlay);

    const done = (r) => { overlay.remove(); document.removeEventListener("keydown", onKey); resolve(r); };
    const onKey = (e) => { if (e.key === "Escape" && !overlay.querySelector(".dialog-overlay")) done(null); };
    document.addEventListener("keydown", onKey);
    closeBtn.addEventListener("click", () => done(null));

    const grid = h("div", { class: "hb-ed-grid" });
    const nameIn = h("input", { type: "text", value: name, placeholder: `${KINDS[kind].label} name`, "aria-label": "Name", maxlength: "80" });
    nameIn.addEventListener("input", () => { name = nameIn.value; });
    const nameRow = h("div", { class: "hb-field full" });
    nameRow.appendChild(h("label", {}, "Name"));
    nameRow.appendChild(nameIn);
    grid.appendChild(nameRow);
    body.appendChild(grid);

    const rows = [];
    function drawField(f) {
      const row = h("div", { class: `hb-field ${f.half ? "half" : "full"}` });
      if (f.label) row.appendChild(h("label", {}, escapeHtml(f.label)));
      const set = (x) => { values[f.key] = x; refreshShown(); };
      if (f.type === "text" || f.type === "number") {
        const i = h("input", { type: f.type, value: values[f.key] ?? "", placeholder: f.placeholder || null });
        i.addEventListener("input", () => { values[f.key] = f.type === "number" ? (i.value === "" ? "" : Number(i.value)) : i.value; });
        row.appendChild(i);
      } else if (f.type === "textarea") {
        const t = h("textarea", { rows: f.small ? "3" : "6", placeholder: f.placeholder || null });
        t.value = values[f.key] || "";
        t.addEventListener("input", () => { values[f.key] = t.value; });
        row.appendChild(t);
      } else if (f.type === "select") {
        const s = h("select", {});
        // A copied value the list doesn't have (an official "Medium or Small") stays pickable
        const opts = values[f.key] !== "" && values[f.key] != null && !f.options.some(([val]) => String(val) === String(values[f.key])) ? [[values[f.key], String(values[f.key])], ...f.options] : f.options;
        opts.forEach(([val, lbl]) => s.appendChild(h("option", { value: val, selected: String(values[f.key]) === String(val) ? "selected" : null }, escapeHtml(lbl))));
        if (values[f.key] === "" || values[f.key] == null) values[f.key] = s.value;
        s.addEventListener("change", () => set(s.value));
        row.appendChild(s);
      } else if (f.type === "multi") {
        const wrap = h("div", { class: "hb-chips" });
        const cur = new Set(values[f.key] || []);
        f.options.forEach(([val, lbl]) => {
          const b = h("button", { type: "button", class: `btn sm ${cur.has(val) ? "primary" : "ghost"}`, "aria-pressed": String(cur.has(val)) }, escapeHtml(lbl));
          b.addEventListener("click", () => {
            cur.has(val) ? cur.delete(val) : cur.add(val);
            b.classList.toggle("primary", cur.has(val)); b.classList.toggle("ghost", !cur.has(val)); b.setAttribute("aria-pressed", String(cur.has(val)));
            values[f.key] = f.options.map(o => o[0]).filter(o => cur.has(o));
          });
          wrap.appendChild(b);
        });
        row.appendChild(wrap);
      } else if (f.type === "bools") {
        const wrap = h("div", { class: "hb-bools" });
        f.options.forEach(([k, lbl]) => {
          const l = h("label", { class: "hb-check" });
          const c = h("input", { type: "checkbox", checked: values.flags[k] ? "checked" : null });
          c.addEventListener("change", () => { values.flags[k] = c.checked; });
          l.appendChild(c); l.appendChild(document.createTextNode(` ${lbl}`));
          wrap.appendChild(l);
        });
        row.appendChild(wrap);
      } else if (f.type === "abilities") {
        const wrap = h("div", { class: "hb-abilities" });
        ABILITIES.forEach(a => {
          const cell = h("label", { class: "hb-ability" }, `<span>${a.toUpperCase()}</span>`);
          const i = h("input", { type: "number", min: "1", max: "30", value: values[f.key][a] ?? 10, "aria-label": a.toUpperCase() });
          i.addEventListener("input", () => { values[f.key][a] = parseInt(i.value, 10) || 10; });
          cell.appendChild(i);
          wrap.appendChild(cell);
        });
        row.appendChild(wrap);
      } else if (f.type === "entries") {
        const list = h("div", { class: "hb-entries" });
        const draw = () => {
          list.innerHTML = "";
          (values[f.key] || []).forEach((e, i) => {
            const card = h("div", { class: "hb-entry" });
            const top = h("div", { class: "hb-entry-top" });
            const n = h("input", { type: "text", value: e.name || "", placeholder: "Name", "aria-label": `${f.label} ${i + 1} name` });
            n.addEventListener("input", () => { e.name = n.value; });
            top.appendChild(n);
            if (f.levels) {
              const lv = h("input", { type: "number", min: "1", max: "20", value: e.unlockLevel || 1, title: "Character level this trait starts at", "aria-label": "From level", class: "hb-entry-level" });
              lv.addEventListener("input", () => { e.unlockLevel = parseInt(lv.value, 10) || 1; });
              top.appendChild(lv);
            }
            const del = h("button", { type: "button", class: "icon-btn", title: "Remove" }, "✕");
            del.addEventListener("click", () => { values[f.key].splice(i, 1); draw(); });
            top.appendChild(del);
            const d = h("textarea", { rows: "2", placeholder: "What it does" });
            d.value = e.description || "";
            d.addEventListener("input", () => { e.description = d.value; });
            card.appendChild(top); card.appendChild(d);
            list.appendChild(card);
          });
          const add = h("button", { type: "button", class: "btn sm ghost" }, `+ Add ${f.label.replace(/s$/, "").toLowerCase()}`);
          add.addEventListener("click", () => { (values[f.key] = values[f.key] || []).push({ name: "", description: "" }); draw(); list.querySelector(".hb-entry:last-of-type input")?.focus(); });
          list.appendChild(add);
        };
        draw();
        row.appendChild(list);
      } else if (f.type === "image") {
        const wrap = h("div", { class: "hb-image" });
        const draw = () => {
          wrap.innerHTML = "";
          wrap.appendChild(h("div", { class: "portrait-preview" }, values[f.key] ? `<img src="${values[f.key]}" alt="">` : `<span>${escapeHtml((name || "?")[0].toUpperCase())}</span>`));
          const file = h("input", { type: "file", accept: "image/*", "aria-label": "Choose a picture" });
          file.addEventListener("change", async () => {
            const fl = file.files?.[0];
            if (!fl) return;
            try { values[f.key] = (await compressImageToBase64(fl, IMAGE_PRESETS.token)).dataUrl; draw(); } catch { toast("Couldn't read that picture", "error"); }
          });
          wrap.appendChild(file);
          if (values[f.key]) { const rm = h("button", { type: "button", class: "btn sm ghost" }, "Remove"); rm.addEventListener("click", () => { values[f.key] = ""; draw(); }); wrap.appendChild(rm); }
        };
        draw();
        row.appendChild(wrap);
      }
      if (f.help) row.appendChild(h("div", { class: "meta hb-help" }, escapeHtml(f.help)));
      rows.push({ f, row });
      grid.appendChild(row);
    }
    function refreshShown() { rows.forEach(({ f, row }) => { row.style.display = f.showIf && !f.showIf(values) ? "none" : ""; }); }
    fields.forEach(drawField);
    refreshShown();

    // Visibility and sharing
    const share = h("div", { class: "hb-share" });
    const en = h("label", { class: "hb-check" });
    const enBox = h("input", { type: "checkbox", checked: enabled ? "checked" : null });
    enBox.addEventListener("change", () => { enabled = enBox.checked; });
    en.appendChild(enBox);
    en.appendChild(document.createTextNode(" Available to use (untick to hide it; anything already using it keeps working)"));
    share.appendChild(en);
    share.appendChild(h("div", { class: "hb-share-title" }, "Who can see it"));
    const visRow = h("div", { class: "hb-vis", role: "radiogroup", "aria-label": "Who can see it" });
    const VIS = [
      ["private", "Private", "Only you. Characters that already use it keep their copy."],
      ["campaign", "Campaign", "Everyone in the campaigns you tick can use it."],
      ["public", "Public", "Anyone can find it on their Homebrew page and copy it. Tick campaigns to use it there too."]
    ];
    const visHelp = h("div", { class: "meta hb-vis-help" });
    const campBox = h("div", { class: "hb-vis-camps" });
    const drawVis = () => {
      visRow.querySelectorAll("button").forEach(b => { const on = b.dataset.v === visibility; b.classList.toggle("primary", on); b.classList.toggle("ghost", !on); b.setAttribute("aria-checked", String(on)); });
      visHelp.textContent = VIS.find(v => v[0] === visibility)[2];
      campBox.hidden = visibility === "private";
    };
    VIS.forEach(([v, label]) => {
      const b = h("button", { type: "button", class: "btn sm ghost", role: "radio", "data-v": v }, label);
      b.addEventListener("click", () => { visibility = v; drawVis(); });
      visRow.appendChild(b);
    });
    share.appendChild(visRow);
    share.appendChild(visHelp);
    if (!campaigns.length) campBox.appendChild(h("div", { class: "meta" }, "You aren't in any campaigns yet."));
    campaigns.forEach(c => {
      const l = h("label", { class: "hb-check" });
      const cb = h("input", { type: "checkbox", checked: shareTo.has(c.id) ? "checked" : null });
      cb.addEventListener("change", () => { cb.checked ? shareTo.add(c.id) : shareTo.delete(c.id); });
      l.appendChild(cb); l.appendChild(document.createTextNode(` ${c.name}`));
      campBox.appendChild(l);
    });
    share.appendChild(campBox);
    drawVis();
    body.appendChild(share);

    const cancel = h("button", { type: "button", class: "btn ghost" }, "Cancel");
    cancel.addEventListener("click", () => done(null));
    const save = h("button", { type: "button", class: "btn primary" }, "Save");
    save.addEventListener("click", async () => {
      if (!name.trim()) { toast("Give it a name first", "error"); nameIn.focus(); return; }
      const bad = fields.find(f => f.exactly && (values[f.key] || []).length !== f.exactly && !(f.showIf && !f.showIf(values)));
      if (bad) { toast(`${bad.label}: choose exactly ${bad.exactly}`, "error"); return; }
      if (kind === "monster" && !(values.actions || []).some(a => a.name?.trim())) { toast("Give the monster at least one action", "error"); return; }
      const strip = (list) => (list || []).filter(e => e.name?.trim() || e.description?.trim()).map(e => ({ ...e, name: (e.name || "").trim(), description: (e.description || "").trim() }));
      fields.filter(f => f.type === "entries").forEach(f => { values[f.key] = strip(values[f.key]); });
      if (visibility === "campaign" && !shareTo.size) { toast("Tick a campaign to share it with, or make it Private", "error"); return; }
      save.disabled = true;
      try {
        const camps = visibility === "private" ? [] : [...shareTo];
        const data = withCarried(kind, finish(kind, values, ruleset), doc.data, fields);
        const id = await saveHomebrew(user, { id: doc.id, kind, name, data, enabled, visibility, campaignIds: camps }, doc.id ? doc : null);
        const where = [visibility === "public" ? "public" : "", camps.length ? `shared with ${camps.length} campaign${camps.length > 1 ? "s" : ""}` : ""].filter(Boolean).join(" and ");
        toast(`${name.trim()} saved${where ? ` (${where})` : ""}`);
        done(id);
      } catch (e) {
        console.error(e);
        toast(`Couldn't save: ${e?.message || e}`, "error");
        save.disabled = false;
      }
    });
    foot.appendChild(cancel); foot.appendChild(save);
    setTimeout(() => nameIn.focus(), 0);
  });
}
