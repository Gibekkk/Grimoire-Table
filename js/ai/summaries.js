// Short text descriptions of game data for the assistant's page context
const nameOf = (list, id) => (list || []).find(x => x.id === id)?.name || id || "";

export function classLine(c, ruleset) {
  const classes = (c.classes?.length ? c.classes : c.classId ? [{ classId: c.classId, level: c.level || 1 }] : [])
    .map(k => `${nameOf(ruleset?.classes, k.classId)}${k.subclassId ? ` (${k.subclassId})` : ""} ${k.level || 1}`);
  return classes.join(" / ");
}

// One line per character: who, what, how hurt
export function characterLine(c, ruleset) {
  const bits = [c.name];
  const cls = classLine(c, ruleset);
  const species = c.speciesId ? nameOf(ruleset?.species, c.speciesId) : "";
  if (species || cls) bits.push(`${species} ${cls}`.trim());
  else if (c.monsterId) bits.push(`stat block: ${nameOf(ruleset?.monsters, c.monsterId)}`);
  if (c.hp) bits.push(`HP ${c.hp.current}/${c.hp.max}${c.hp.temp ? ` +${c.hp.temp} temp` : ""}`);
  if (c.armorClassOverride) bits.push(`AC ${c.armorClassOverride}`);
  if (c.conditions?.length) bits.push(`conditions: ${c.conditions.join(", ")}`);
  if (c.exhaustion) bits.push(`exhaustion ${c.exhaustion}`);
  if (c.ownerName && !c.isNpc) bits.push(`played by ${c.ownerName}`);
  return bits.join(" · ");
}

// A fuller sheet for the character the user has open
export function characterDetail(c, ruleset, inventory = []) {
  const lines = [characterLine(c, ruleset)];
  if (c.level) lines.push(`Level ${c.level}${c.xp ? `, ${c.xp} XP` : ""}`);
  if (c.backgroundId) lines.push(`Background: ${nameOf(ruleset?.backgrounds, c.backgroundId)}`);
  if (c.alignment) lines.push(`Alignment: ${c.alignment}`);
  const a = c.abilityScores || {};
  lines.push(`Ability scores: ${["str", "dex", "con", "int", "wis", "cha"].map(k => `${k.toUpperCase()} ${(a[k] ?? 10) + (c.abilityOverrides?.[k] || 0)}`).join(", ")}`);
  if (c.skillProficiencies?.length) lines.push(`Skill proficiencies: ${c.skillProficiencies.map(s => nameOf(ruleset?.skills, s)).join(", ")}${c.skillExpertise?.length ? ` (expertise: ${c.skillExpertise.join(", ")})` : ""}`);
  if (c.savingThrowProficiencies?.length) lines.push(`Save proficiencies: ${c.savingThrowProficiencies.join(", ")}`);
  const feats = Object.values(c.featChoices || {}).flat().filter(x => typeof x === "string");
  if (feats.length) lines.push(`Feats: ${feats.map(f => nameOf(ruleset?.feats, f)).join(", ")}`);
  if (c.spellsPrepared?.length) lines.push(`Spells: ${c.spellsPrepared.map(s => nameOf(ruleset?.spells, s)).join(", ")}`);
  const used = Object.entries(c.spellSlotsUsed || {}).filter(([, n]) => n).map(([l, n]) => `level ${l}: ${n} used`);
  if (used.length) lines.push(`Spell slots used: ${used.join(", ")}`);
  if (c.concentration) lines.push(`Concentrating on: ${c.concentration.name || c.concentration}`);
  if (inventory.length) lines.push(`Inventory: ${inventory.slice(0, 40).map(i => `${i.name}${i.quantity > 1 ? ` ×${i.quantity}` : ""}${i.equipped ? " (equipped)" : ""}`).join(", ")}`);
  const cur = c.currency || {};
  const coins = ["pp", "gp", "ep", "sp", "cp"].filter(k => cur[k]).map(k => `${cur[k]} ${k}`);
  if (coins.length) lines.push(`Coins: ${coins.join(", ")}`);
  if (c.personality) lines.push(`Personality: ${String(c.personality).slice(0, 300)}`);
  return lines.join("\n");
}
