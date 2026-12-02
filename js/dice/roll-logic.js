import { rollDie } from "../rules-engine.js";

// spec: { sides, count, modifier, mode: 'normal'|'advantage'|'disadvantage', label, isPercentile }
// Advantage/disadvantage per PHB 2024 apply to a single d20 test: roll two d20s,
// keep the higher (advantage) or lower (disadvantage).
export function computeRoll(spec) {
  if (spec.parts?.length > 1) return computeMultiRoll(spec);
  if (spec.parts?.length === 1) spec = { ...spec, ...spec.parts[0], parts: undefined };
  const { sides, count = 1, modifier = 0, mode = "normal", label = "", isPercentile = false } = spec;

  if (isPercentile) {
    const tens = rollDie(10) - 1; // 0-9, represents 00/10/.../90
    const units = rollDie(10) - 1; // 0-9
    const subtotal = (tens === 0 && units === 0) ? 100 : tens * 10 + units;
    const total = subtotal + modifier;
    return {
      label, sides: 100, count: 1, modifier, mode,
      rawRolls: [tens * 10, units], kept: [subtotal], subtotal, total,
      isCritHigh: false, isCritLow: false, isPercentile: true,
      seed: Math.floor(Math.random() * 2 ** 31)
    };
  }

  let rawRolls = [];
  let kept = [];

  if (sides === 20 && mode !== "normal" && count === 1) {
    const a = rollDie(20), b = rollDie(20);
    rawRolls = [a, b];
    kept = [mode === "advantage" ? Math.max(a, b) : Math.min(a, b)];
  } else {
    for (let i = 0; i < count; i++) rawRolls.push(rollDie(sides));
    kept = rawRolls;
  }

  const subtotal = kept.reduce((a, b) => a + b, 0);
  const total = subtotal + modifier;
  const isCritHigh = sides === 20 && count === 1 && kept[0] === 20;
  const isCritLow = sides === 20 && count === 1 && kept[0] === 1;

  return {
    label, sides, count, modifier, mode,
    rawRolls, kept, subtotal, total,
    isCritHigh, isCritLow,
    seed: Math.floor(Math.random() * 2 ** 31) // cosmetic only — drives the visual tumble
  };
}

// Damage of several types in one roll ("1d8 + 3 Slashing plus 2d6 Fire"): every part is
// rolled, the total is their sum, and each part keeps its own dice and type.
// spec.parts: [{ count, sides, modifier, type }]; spec.modifier is anything added on top
// (bless-style extra dice), so give 0 there when the parts carry their own bonuses. The flat fields (sides, rawRolls, ...)
// describe the first part so older readers of the log still show something sensible.
function computeMultiRoll(spec) {
  const { label = "", modifier: extraMod = 0 } = spec;
  const parts = spec.parts.map((p, i) => {
    const count = p.count || 1, sides = p.sides;
    const rawRolls = Array.from({ length: count }, () => rollDie(sides));
    const subtotal = rawRolls.reduce((a, b) => a + b, 0);
    const modifier = (p.modifier || 0) + (i === 0 ? extraMod : 0);
    return { type: p.type || "", sides, count, modifier, rawRolls, subtotal, total: subtotal + modifier };
  });
  const total = parts.reduce((a, p) => a + p.total, 0);
  return {
    label, parts, total, mode: "normal",
    sides: parts[0].sides, count: parts[0].count, modifier: parts.reduce((a, p) => a + p.modifier, 0),
    rawRolls: parts.flatMap(p => p.rawRolls), kept: parts.flatMap(p => p.rawRolls), subtotal: parts.reduce((a, p) => a + p.subtotal, 0),
    isCritHigh: false, isCritLow: false,
    seed: Math.floor(Math.random() * 2 ** 31)
  };
}

// The dice to throw for a result (one group per part of a multi-type roll)
export function diceOf(result) {
  if (result.isPercentile) return [{ sides: 10, count: 2 }];
  if (result.parts?.length) return result.parts.map(p => ({ sides: p.sides, count: p.rawRolls.length }));
  return [{ sides: result.sides, count: result.rawRolls.length }];
}

// Spells that deal two damage types at once ("2d10 Bludgeoning damage and 4d6 Cold
// damage"): the extra parts after the spell's main damage. Alternatives ("Radiant or
// Necrotic") and damage that comes later aren't combined.
const DAMAGE_TYPES = "Acid|Bludgeoning|Cold|Fire|Force|Lightning|Necrotic|Piercing|Poison|Psychic|Radiant|Slashing|Thunder";
const TWO_TYPES = new RegExp(`(\\d+d\\d+)\\s+(${DAMAGE_TYPES})\\s+damage,?\\s+(?:and|plus)\\s+(?:takes\\s+)?(\\d+)d(\\d+)\\s+(${DAMAGE_TYPES})\\s+damage`, "i");
export function spellExtraDamage(spell) {
  const m = String(spell?.description || "").match(TWO_TYPES);
  if (!m || m[2].toLowerCase() === m[5].toLowerCase()) return [];
  return [{ count: parseInt(m[3], 10), sides: parseInt(m[4], 10), modifier: 0, type: m[5].toLowerCase() }];
}

export function parseNotation(notation) {
  // "2d6+3", "1d20", "1d8-1"
  const m = notation.replace(/\s+/g, "").match(/^(\d*)d(\d+)([+-]\d+)?$/i);
  if (!m) return null;
  return {
    count: m[1] ? parseInt(m[1], 10) : 1,
    sides: parseInt(m[2], 10),
    modifier: m[3] ? parseInt(m[3], 10) : 0
  };
}

export function formatBreakdown(result) {
  if (result.isPercentile) return `(percentile: ${result.subtotal})`;
  if (result.parts?.length) {
    return result.parts.map(p => {
      const mod = p.modifier ? ` ${p.modifier >= 0 ? "+" : "-"} ${Math.abs(p.modifier)}` : "";
      return `${p.count}d${p.sides}(${p.rawRolls.join(" + ")})${mod} = ${p.total} ${p.type}`.trim();
    }).join("  +  ");
  }
  const dicePart = result.mode !== "normal" && result.rawRolls.length === 2
    ? `(${result.rawRolls.join(", ")} \u2192 ${result.kept[0]})`
    : `(${result.rawRolls.join(" + ")})`;
  const modPart = result.modifier ? ` ${result.modifier >= 0 ? "+" : "-"} ${Math.abs(result.modifier)}` : "";
  return `d${result.sides}${dicePart}${modPart}`;
}
