import { db } from "../../db.js";
import { h, toast, escapeHtml, showContextMenu } from "../../util.js";
import { VttCanvas, loadImageCached } from "../../vtt/vtt-canvas.js";
import { mountCharacterSheet } from "../../character-sheet.js";
import { COVER_AC_BONUS, COVER_LABELS } from "../../rules-engine.js";
import { navigate } from "../../router.js";
import { loadRuleset } from "../../data-loader.js";
import { mergeHomebrew, subscribeCampaignHomebrew, usable, ensureSharedWith } from "../../homebrew.js";
import { pickMonster, tokenSquaresForSize, monsterImageFor, monsterDefaultArt, once } from "../../monsters.js";
import { createCreatureTools } from "../../vtt/creature-panel.js";
import { revealed, SIZES, CONDITION_ABBR, SPEED_ZERO, isImmobile, effectDef, hasEffect, monsterTokenStats } from "../../vtt/creatures.js";
import { nextTurnPatch, mountCombatPanel } from "./combat-panel.js";
import { createMapLayoutSession, renderMapForm } from "../../vtt/map-editor.js";
import { showStage } from "../../vtt/map-stages.js";
import { createMapWindows } from "../../vtt/map-windows.js";
import { openDialog, confirmDialog, chooseDialog } from "../../dialogs.js";
import { setAiContext } from "../../ai/context.js";
import { findMonster } from "../../ai/actions.js";

// Decoded map backgrounds and token images live in vtt-canvas.js's shared
// session cache (loadImageCached), so switching maps never re-decodes them.
//
// Token kinds: "pc" / "npc" point at a character doc (refId); "monster" tokens
// carry their own state (`stats`, `loot`) and exist only on the map — removing
// one removes the monster. Any token can be `hidden` (DM-only). A grappled
// creature has `grappledBy` (grappler token id) + `grappleOffset` and moves with it.

const CONDITION_COLORS = { Grappled: "#b8742a", Prone: "#5a5f80", Invisible: "#3f6fb8" };
const EFFECT_COLORS = { buff: "#2f8f6f", debuff: "#7f4fb8", hazard: "#c2571a", neutral: "#50536e" };

const TOOLS = [
  { id: "select", icon: "⬉", label: "Select", key: "v", title: "Select (V) — left-drag tokens and shapes, right-drag to pan, click a creature for its panel" },
  { id: "ruler", icon: "\u{1F4CF}", label: "Ruler", key: "r", title: "Ruler (R) — drag to measure; right-click clears" },
  { id: "shape-rect", icon: "▭", label: "Square", key: "s", title: "Square / line AoE (S)" },
  { id: "shape-circle", icon: "◯", label: "Circle", key: "c", title: "Circle / sphere AoE (C) — drag across the diameter" },
  { id: "shape-cone", icon: "◁", label: "Cone", key: "t", title: "Cone AoE (T) — drag from the point of origin" }
];
const FOG_TOOLS = [
  { id: "draw-fog", icon: "☁", label: "Fog", key: "g", title: "Paint fog (G)" },
  { id: "draw-dim", icon: "◐", label: "Dim", key: "d", title: "Paint dim light (D): players still see the map there, darkened and blurred — distance, shadows, poor lighting. Painting it over fog turns that fog into dim." },
  { id: "erase-fog", icon: "☀", label: "Reveal", key: "e", title: "Reveal (E): erases fog and dim light" },
  { id: "erase-dim", icon: "◑", label: "Reveal dim", key: "x", title: "Reveal dim (X): erases only dim light, fog stays" }
];

export async function mountVttPanel(container, { campaignId, user, isDm, getAdvMode, onRoll }) {
  const shell = h("div", { class: "vtt-shell" });
  const sidebar = h("div", { class: "vtt-sidebar" });
  const stage = h("div", { class: "vtt-stage" });
  shell.appendChild(sidebar);
  shell.appendChild(stage);
  container.appendChild(shell);

  const toolbar = h("div", { class: "vtt-toolbar" });
  const canvasHost = h("div", { class: "vtt-canvas-host" });
  // The creature panel sits over the canvas (below the toolbar) so it is visible in fullscreen too
  const popup = h("div", { class: "vtt-token-popup", style: "display:none;" });
  // Empty/loading states are an overlay — never wipe canvasHost, it owns the <canvas>
  const stageMessage = h("div", { class: "vtt-stage-message", style: "display:none;" });
  const syncBadge = h("span", { class: "vtt-sync-badge", title: "Sync status" });
  stage.appendChild(toolbar);
  stage.appendChild(canvasHost);
  stage.appendChild(stageMessage);
  function showStageMessage(html) {
    stageMessage.innerHTML = html ? `<div class="empty-state">${html}</div>` : "";
    stageMessage.style.display = html ? "flex" : "none";
  }
  const unsubSync = db.sync.subscribe(({ online, pending, lastError }) => {
    syncBadge.className = `vtt-sync-badge ${!online ? "offline" : pending ? "pending" : lastError ? "error" : "ok"}`;
    syncBadge.textContent = !online ? (pending ? `Offline • ${pending} queued` : "Offline") : pending ? `Syncing ${pending}…` : lastError ? "Sync error" : "Synced";
    syncBadge.title = !online ? "You're offline. Changes are saved locally and will sync when you reconnect." : lastError ? String(lastError.message || lastError) : "All changes saved";
  });

  // The rules plus homebrew (the campaign's shared entries and, for the DM, their own
  // library), kept live. Hidden homebrew stays here so tokens already using it still work;
  // pickers leave it out.
  const baseRuleset = await loadRuleset();
  let ruleset = baseRuleset;
  const monstersById = new Map((ruleset.monsters || []).map(m => [m.id, m]));
  let homebrewDocs = [];
  function applyHomebrew(docs = homebrewDocs) {
    homebrewDocs = docs;
    // plus the copies characters carry (a player's own species or feats that aren't shared)
    const extra = Object.assign({}, ...[...party, ...npcs].map(c => c.homebrew || {}));
    ruleset = mergeHomebrew(baseRuleset, docs, { includeHidden: true, extra });
    monstersById.clear();
    ruleset.monsters.forEach(m => monstersById.set(m.id, m));
  }

  let myCharacter = null;
  let allMaps = [];
  let currentMap = null;
  let tokens = [];
  let tokensLoaded = false;
  let mapEdit = null; // { session, panel, form } while the map editor is open
  let sidebarOpen = true;
  let unsubTokens = null, unsubMap = null;
  let combat = null;
  const charById = new Map();
  // Campaign members, to name the players who control a creature
  let campaignDoc = null;
  // (demo mode answers at once, before the panel below exists; the refresh waits a tick)
  const unsubCampaign = db.campaigns.subscribe(campaignId, (c) => { campaignDoc = c; setTimeout(() => { if (openTokenId) renderPopup(); }, 0); });
  const memberName = (uid) => campaignDoc?.memberNames?.[uid] || null;
  // Creature tokens the DM shared with this player
  const controls = (t) => (t.controllers || []).includes(user.uid);
  // A player character the DM shared with this player
  const sharesPc = (t) => (charById.get(t.refId)?.sharedWith || []).includes(user.uid);
  let party = [], npcs = [];

  // Tokens saved before bundled art existed have no image: show the default for their monster
  function artOf(t) {
    if (t.imageBase64) return t.imageBase64;
    const monsterId = t.kind === "monster" ? t.monsterId : t.kind === "npc" ? charById.get(t.refId)?.monsterId : null;
    return monsterDefaultArt(monstersById.get(monsterId));
  }

  const tools = createCreatureTools({
    campaignId, user, isDm,
    mapId: () => currentMap?.id,
    tokens: () => tokens,
    charOf: (t) => charById.get(t.refId),
    monsterOf: (t) => monstersById.get(t.monsterId),
    ruleset: () => ruleset,
    combat: () => combat,
    artOf,
    memberName,
    ready: () => tokensLoaded
  });

  const canvas = new VttCanvas(canvasHost, {
    canMoveToken: (token) => canMove(token),
    canMoveShape: (shape) => isDm || shape.ownerUid === user.uid,
    onTokenMoved: (token, x, y, followers) => handleTokenMoved(token, x, y, followers),
    onTokenClicked: (token) => showTokenPopup(token),
    onStackClicked: (list, x, y) => chooseFromStack(list, x, y),
    onTokenBlocked: (token) => explainBlocked(token),
    onGrappledMoved: (token, dx, dy) => tools.moveGrappled(token, dx, dy),
    moveBlockedWhy: (token, x, y) => tools.moveBlockedWhy(token, x, y),
    onMoveRefused: (why) => toast(why, "error"),
    onTokenContextMenu: (token, sx, sy, here) => isDm ? showTokenContextMenu(token, sx, sy, here) : showPlayerTokenMenu(token, sx, sy),
    isDm: isDm,
    currentUid: user.uid,
    onFogChanged: (dataUrl) => handleFogChanged(dataUrl),
    onDimChanged: (dataUrl) => { if (isDm && currentMap) db.dimMask.set(campaignId, currentMap.id, dataUrl); },
    onPersistentShapeAdded: (shape) => handleShapeAdded(shape),
    onPersistentShapeRemoved: (shape) => handleShapeRemoved(shape),
    onPersistentShapeMoved: (shape) => handleShapeMoved(shape)
  });
  canvasHost.appendChild(popup);

  // ---------------- Map windows (DM): other maps open beside the main one ----------------
  const mapWindows = isDm ? createMapWindows({
    host: canvasHost, campaignId, uid: user.uid,
    mapName: (id) => allMaps.find(m => m.id === id)?.name || "Map",
    mainMapId: () => loadedMapId,
    decorate: (t, list) => decorate(t, list),
    canMove: () => true,
    onTokenMoved: (mapId, _canvas, t, x, y) => db.tokens.update(campaignId, mapId, t.id, t.z ? { x, y, z: t.z } : { x, y }),
    onTokenMenu: (mapId, t, sx, sy, list, selection) => showWindowTokenMenu(mapId, t, sx, sy, list, selection),
    onMakeMain: (mapId) => loadMap(mapId),
    onIsMain: () => toast(allMaps.length > 1 ? "That's the main map already: open a different map in a window" : "Make a second map in Map Workshop to open it in a window beside this one", "error"),
    onTooMany: (n) => toast(`Up to ${n} map windows at once: close one first`, "error")
  }) : null;
  if (mapWindows) new ResizeObserver(() => mapWindows.fit()).observe(canvasHost);
  let windowsRestored = false;

  // A token in a map window: show/hide it, or send it to the main map or any other map.
  // Right-clicking one of several selected tokens acts on all of them.
  function showWindowTokenMenu(mapId, t, sx, sy, mapTokens = [t], selection = []) {
    const group = selection.length > 1 && selection.some(s => s.id === t.id) ? selection : [t];
    const many = group.length > 1;
    const what = many ? `${group.length} tokens` : (t.name || "Token");
    const items = [{ header: what }];
    const anyHidden = group.some(x => x.hidden);
    const them = many ? " them" : "";
    items.push({ label: anyHidden ? `\u{1F441} Show${them} to players` : `\u{1F576} Hide${them} from players`,
      action: () => Promise.all(group.map(x => db.tokens.update(campaignId, mapId, x.id, { hidden: !anyHidden }))) });
    if (currentMap && currentMap.id !== mapId) {
      items.push({ label: `Move ${many ? `${group.length} ` : ""}to ${currentMap.name || "the main map"}`, action: async () => {
        mapWindows?.clearSelection(mapId);
        const moved = await transferTokens(mapId, currentMap.id, group, mapTokens, mainViewSpawn(group));
        const extra = moved.length - group.length;
        toast(`${what}${extra > 0 ? ` (and ${extra} they're grappling)` : ""} moved to ${currentMap.name || "the main map"}`);
      } });
    }
    if (allMaps.length > 2 || (allMaps.length > 1 && currentMap?.id === mapId)) items.push({ label: `Move ${many ? `${group.length} ` : ""}to another map\u2026`, action: () => moveTokensToMap(group, { fromId: mapId, all: mapTokens }) });
    items.push({ label: "Make this the main map", action: () => loadMap(mapId) });
    showContextMenu(sx, sy, items);
  }

  // Where tokens arriving on the main map land: in formation, centred in the DM's view
  function mainViewSpawn(list) {
    const vc = canvas.screenToWorld(canvasHost.clientWidth / 2, canvasHost.clientHeight / 2);
    const g = currentMap?.gridPx || 70;
    const w = Math.max(...list.map(t => t.x + (t.w || 1))) - Math.min(...list.map(t => t.x));
    const ht = Math.max(...list.map(t => t.y + (t.h || 1))) - Math.min(...list.map(t => t.y));
    return { x: Math.floor(vc.x / g - w / 2), y: Math.floor(vc.y / g - ht / 2) };
  }

  // Players: when their character's token ends up where they can't see it (the DM moved
  // it to another map, or across this one), their view goes to it
  let lastMinePos = null;
  function followMine() {
    if (isDm || !myCharacter) return;
    const t = tokens.find(x => x.kind === "pc" && x.refId === myCharacter.id);
    if (!t) return;
    const key = `${loadedMapId}:${t.x},${t.y}`;
    if (key === lastMinePos) return;
    lastMinePos = key;
    requestAnimationFrame(() => {
      const g = currentMap?.gridPx || 70;
      const { w, h: tall } = tools.footprint(t);
      const cx = (t.x + w / 2) * g, cy = (t.y + tall / 2) * g;
      if (!canvas.isWorldPointVisible(cx, cy)) canvas.centerOnWorld(cx, cy);
    });
  }

  // ---------------- Token decoration (what the canvas draws on each creature) ----------------
  // list: the tokens t is among (its map's, for map windows). Never pass decorate to
  // .map() directly: the index would arrive as the list.
  function decorate(t, list = tokens) {
    if (!Array.isArray(list)) list = tokens;
    if (t.kind === "component") return t;
    const st = tools.stateOf(t);
    if (!st) return t;
    const conds = st.conditions.filter(c => CONDITION_ABBR[c]).map(c => ({ label: CONDITION_ABBR[c], color: CONDITION_COLORS[c] || "#9a3838" }));
    if (st.exhaustion) conds.push({ label: "Ex", color: "#8a6d1f" });
    st.effects.forEach(e => { const def = effectDef(e); if (def) conds.push({ label: def.abbr, color: EFFECT_COLORS[def.tone] }); });
    const g = t.grappledBy ? list.find(o => o.id === t.grappledBy) : null;
    // (grappleSync "add": a player grappled someone else's character; the condition lands from the DM's screen)
    const follow = g && (st.conditions.includes("Grappled") || t.grappleSync === "add") ? { id: g.id, ...tools.followOffset(t, g) } : null;
    const { w, h: tall } = tools.footprint(t);
    const cur = combat?.active ? combat.combatants?.[combat.currentTurnIndex] : null;
    const showHp = isDm || t.kind === "pc" || controls(t);
    return { ...t, w, h: tall, name: tools.displayName(t),
      imageBase64: isDm || controls(t) || revealed(t, "picture") ? artOf(t) : null, _st: {
      conds, follow, dead: st.dead, invisible: st.conditions.includes("Invisible") && !hasEffect(st.effects, "faerie-fire"),
      outline: hasEffect(st.effects, "faerie-fire"),
      hpFrac: showHp && st.hp.max ? st.hp.current / st.hp.max : null,
      turn: !!cur && cur.id === (t.kind === "monster" ? t.id : t.refId)
    } };
  }
  // While the map editor is open its unsaved grid and size show at once
  function withLayoutPreview(t) {
    const p = mapEdit?.session.previewToken(t);
    return p ? { ...t, ...p } : t;
  }
  let refreshQueued = false;
  function refreshTokens() {
    if (refreshQueued) return;
    refreshQueued = true;
    // A timer, not an animation frame: those pause in background tabs, and the DM's
    // client has to keep grapples and turn effects running while it isn't in front.
    setTimeout(() => {
      refreshQueued = false;
      // A player still sees a hidden creature they control (faded, as the DM does)
      canvas.setTokens(tokens.filter(t => isDm || !t.hidden || controls(t)).map(t => decorate(t)).map(withLayoutPreview));
      renderPopup();
      renderTurnBar();
      tools.reconcile();
      tools.processTurn();
    }, 16);
  }

  const unsubCombat = db.combat.subscribe(campaignId, (c) => { combat = c; refreshTokens(); mapWindows?.refresh(); });
  const unsubHomebrew = subscribeCampaignHomebrew(campaignId, isDm ? user.uid : null, (docs) => { applyHomebrew(docs); refreshTokens(); mapWindows?.refresh(); });
  function indexCharacters() {
    charById.clear();
    [...party, ...npcs].forEach(c => charById.set(c.id, c));
    if ([...party, ...npcs].some(c => c.homebrew)) applyHomebrew();
    refreshTokens();
    mapWindows?.refresh();
  }
  const unsubNpcs = db.characters.subscribeCampaignNpcs(campaignId, (list) => { npcs = list; indexCharacters(); });

  // ---------------- Movement rules ----------------
  function canMove(token) {
    const st = tools.stateOf(token);
    // Grappled: it can't move itself, but its grappler can swing it around
    if (token._st?.follow) {
      const g = tokens.find(t => t.id === token._st.follow.id);
      return !!g && tools.canMoveHeld(g);
    }
    if (!(isDm || (token.kind === "pc" && (token.refId === myCharacter?.id || sharesPc(token))) || controls(token))) return false;
    if (!isDm && st && (st.dead || isImmobile(st.conditions, st.effects))) return false;
    return true;
  }

  function explainBlocked(token) {
    const st = tools.stateOf(token);
    if (token._st?.follow) {
      const g = tokens.find(t => t.id === token._st.follow.id);
      toast(`${st?.name || token.name} is Grappled by ${g?.name || "another creature"} \u2014 it moves when they move, and only they can drag it around.`, "error");
    } else if (st && isImmobile(st.conditions, st.effects)) {
      const why = st.conditions.find(c => SPEED_ZERO.includes(c)) || st.effects.map(effectDef).find(d => d?.speedZero)?.name;
      toast(`${st.name} can't move \u2014 Speed 0 (${why})`, "error");
    } else if (st?.dead) {
      toast(`${st.name} is dead`, "error");
    } else if (!isDm) {
      toast("You can only move your own character and creatures the DM gave you", "error");
    }
  }

  // ---------------- Toolbar ----------------
  const fogSliderWrap = h("div", { class: "fog-slider-wrap", style: "display:none;" });
  const fogSliderLabel = h("span", { class: "fog-slider-label" }, "Brush:");
  const fogSlider = h("input", { type: "range", min: canvas.getFogBrushMin(), max: canvas.getFogBrushMax(), value: canvas.getFogBrushSize(), class: "fog-slider" });
  fogSlider.addEventListener("input", () => {
    if (!isDm) return;
    canvas.setFogBrushSize(parseInt(fogSlider.value));
    fogSliderLabel.textContent = `Brush: ${Math.round(canvas.getFogBrushSize() * 5)}ft`;
  });
  fogSliderWrap.appendChild(fogSliderLabel);
  fogSliderWrap.appendChild(fogSlider);

  // How dark dim light looks to players on this map (saved on the map doc)
  const dimStrengthWrap = h("div", { class: "fog-slider-wrap", style: "display:none;" });
  const dimStrengthLabel = h("span", { class: "fog-slider-label" }, "Dim: 35%");
  const dimStrength = h("input", { type: "range", min: "10", max: "90", value: "35", class: "fog-slider", title: "How dark dim light looks to players", "aria-label": "Dim light strength" });
  let dimSaveTimer = null;
  dimStrength.addEventListener("input", () => {
    const v = parseInt(dimStrength.value, 10) / 100;
    dimStrengthLabel.textContent = `Dim: ${dimStrength.value}%`;
    canvas.setDimStrength(v);
    clearTimeout(dimSaveTimer);
    dimSaveTimer = setTimeout(() => { if (currentMap) db.maps.update(campaignId, currentMap.id, { dimStrength: v }); }, 300);
  });
  dimStrengthWrap.appendChild(dimStrengthLabel);
  dimStrengthWrap.appendChild(dimStrength);

  let vttFullscreen = false;
  // Snap to grid: on unless this person turned it off (remembered in this browser)
  try { canvas.setSnap(localStorage.getItem("gt_vtt_snap") !== "0"); } catch { /* noop */ }
  const snapBtn = toolButton({ icon: "#", label: "Snap", title: "Snap tokens and shapes to the grid (N). Off, tokens can stand between squares." }, () => setSnap(!canvas.snap));
  function setSnap(on) {
    canvas.setSnap(on);
    try { localStorage.setItem("gt_vtt_snap", on ? "1" : "0"); } catch { /* noop */ }
    syncToolbar();
    toast(on ? "Snap to grid on" : "Snap to grid off: tokens can stand between squares");
  }
  const toolButtons = new Map();

  function toolButton({ icon, label, title }, onClick, extraClass = "") {
    const b = h("button", { class: `vtt-tool ${extraClass}`, title, type: "button" }, `<span class="ico">${icon}</span><span class="lbl">${label}</span>`);
    b.addEventListener("click", onClick);
    return b;
  }

  function setTool(id) {
    canvas.setTool(id);
    syncToolbar();
  }

  function syncToolbar() {
    toolButtons.forEach((b, id) => b.classList.toggle("active", canvas.tool === id));
    const isFogTool = isDm && ["draw-fog", "erase-fog", "draw-dim", "erase-dim"].includes(canvas.tool);
    dimStrengthWrap.style.display = isDm && (canvas.tool === "draw-dim" || canvas.tool === "erase-dim") ? "flex" : "none";
    fogSliderWrap.style.display = isFogTool ? "flex" : "none";
    if (isFogTool) {
      fogSlider.value = canvas.getFogBrushSize();
      fogSliderLabel.textContent = `Brush: ${Math.round(canvas.getFogBrushSize() * 5)}ft`;
    }
    mapEditBtn.classList.toggle("active", !!mapEdit);
    initiativeBtn.classList.toggle("active", !!combatDrawer);
    snapBtn.classList.toggle("active", canvas.snap);
    fsBtn.classList.toggle("active", vttFullscreen);
    fsBtn.querySelector(".lbl").textContent = vttFullscreen ? "Exit" : "Full";
  }

  const mapEditBtn = toolButton({ icon: "\u270E", label: "Edit Map", title: "Name, picture, size and a live grid for this map" }, () => toggleMapEditor());
  const fsBtn = toolButton({ icon: "⛶", label: "Full", title: "Fullscreen (F) — Esc to leave" }, () => toggleVttFullscreen());

  // Map stages (DM): swap this map's picture for another version of it; tokens, fog,
  // grid and size stay. Stages are added in Edit Map.
  let mapStages = [], unsubStages = null;
  const stageSel = h("select", { class: "vtt-map-select vtt-stage-select", title: "Stage: change the picture everyone sees (tokens and fog stay). Add stages in Edit Map.", style: "display:none;" });
  stageSel.addEventListener("change", () => {
    const st = mapStages.find(x => x.id === stageSel.value);
    if (!st || !currentMap) return;
    showStage(campaignId, currentMap.id, st).then(() => toast(`Showing "${st.name}"`)).catch(err => { console.error(err); toast("Couldn't switch stage", "error"); });
  });
  function renderStageSel() {
    stageSel.style.display = isDm && mapStages.length > 1 ? "" : "none";
    stageSel.innerHTML = "";
    const active = currentMap?.activeStageId;
    if (!mapStages.some(st => st.id === active)) stageSel.appendChild(h("option", { value: "", selected: "selected", disabled: "disabled" }, "Stage…"));
    mapStages.forEach((st, i) => stageSel.appendChild(h("option", { value: st.id, selected: st.id === active ? "selected" : null }, `\u25D1 ${i + 1}. ${escapeHtml(st.name || "Stage")}`)));
  }

  // Whose turn it is, with End Turn, so combat can be run from the map (and in fullscreen)
  const turnBar = h("div", { class: "vtt-turn-bar", style: "display:none;" });
  function renderTurnBar() {
    const cur = combat?.active ? combat.combatants?.[combat.currentTurnIndex] : null;
    turnBar.style.display = cur ? "inline-flex" : "none";
    if (!cur) return;
    turnBar.innerHTML = "";
    turnBar.appendChild(h("span", { class: "vtt-turn-text", title: "Current turn" }, `Round ${combat.round}: <b>${escapeHtml(isDm ? cur.dmName || cur.name : cur.name)}</b>`));
    // Whoever runs the creature can end its turn
    if (isDm || cur.ownerUid === user.uid || tokens.some(t => (t.id === cur.id || (t.kind !== "monster" && t.refId === cur.id)) && controls(t))) {
      const end = h("button", { class: "vtt-tool", type: "button", title: "End this turn" }, '<span class="lbl">End Turn</span>');
      end.addEventListener("click", () => db.combat.set(campaignId, nextTurnPatch(combat)));
      turnBar.appendChild(end);
    }
  }

  // ---------------- Initiative drawer ----------------
  // The Combat tab, docked over the map: reorder, roll, edit initiative, toggle actions,
  // end turns and end the fight without leaving the VTT (or fullscreen).
  let combatDrawer = null; // { el, unmount }
  const initiativeBtn = toolButton({ icon: "\u2630", label: "Initiative", title: "Initiative order: run or end the encounter from here (I)" }, () => toggleCombatDrawer());
  function toggleCombatDrawer() {
    if (combatDrawer) { closeCombatDrawer(); return; }
    closeMapEditor();
    const el = h("div", { class: "vtt-side-panel vtt-combat-drawer" });
    const head = h("div", { class: "map-form-head" }, "<h4>Initiative</h4>");
    const btns = h("div", { class: "cp-btn-row", style: "margin:0;" });
    if (isDm) {
      const add = h("button", { class: "btn sm", type: "button", title: "Put the creatures on this map into the initiative order" }, "+ From map");
      add.addEventListener("click", () => startEncounter());
      btns.appendChild(add);
    }
    const x = h("button", { class: "icon-btn", type: "button", title: "Close (Esc)" }, "\u2715");
    x.addEventListener("click", closeCombatDrawer);
    btns.appendChild(x);
    head.appendChild(btns);
    const body = h("div", { class: "vtt-combat-body" });
    el.appendChild(head); el.appendChild(body);
    canvasHost.appendChild(el);
    combatDrawer = { el, unmount: mountCombatPanel(body, { campaignId, user, isDm, campaignLog: (entry) => db.log.add(campaignId, entry) }) };
    syncToolbar();
  }
  function closeCombatDrawer() {
    if (!combatDrawer) return;
    combatDrawer.unmount?.();
    combatDrawer.el.remove();
    combatDrawer = null;
    syncToolbar();
  }

  function buildToolbar() {
    toolbar.innerHTML = "";
    toolButtons.clear();
    const sideBtn = toolButton({ icon: "☰", label: "", title: "Toggle sidebar" }, () => { sidebarOpen = !sidebarOpen; sidebar.style.display = sidebarOpen ? "flex" : "none"; requestAnimationFrame(() => canvas._resize()); }, "icon-only");
    toolbar.appendChild(sideBtn);

    const group = (items) => { const g = h("div", { class: "vtt-tool-group" }); items.forEach(i => g.appendChild(i)); toolbar.appendChild(g); return g; };
    const toolsGroup = group(TOOLS.map(t => { const b = toolButton(t, () => setTool(t.id)); toolButtons.set(t.id, b); return b; }));
    toolsGroup.appendChild(snapBtn);
    if (isDm) {
      const fogGroup = group(FOG_TOOLS.map(t => { const b = toolButton(t, () => setTool(t.id)); toolButtons.set(t.id, b); return b; }));
      fogGroup.appendChild(fogSliderWrap);
      fogGroup.appendChild(dimStrengthWrap);
      fogGroup.appendChild(toolButton({ icon: "■", label: "Fog all", title: "Cover the whole map in fog, then reveal what the players should see" }, async () => {
        if (!currentMap) return;
        if (!await confirmDialog("Anything already revealed gets covered too. Use Reveal to uncover areas afterwards.", { title: "Cover the whole map in fog?", okLabel: "Fog all" })) return;
        canvas.fillFog();
        handleFogChanged(canvas.exportFogMask());
        setTool("erase-fog");
        toast("Map covered in fog — the Reveal brush is ready");
      }));
      fogGroup.appendChild(toolButton({ icon: "✕", label: "Clear", title: "Remove all fog from this map" }, async () => {
        if (!currentMap) return;
        const pick = await chooseDialog({ title: "Clear this map's fog?", message: "Players will see whatever you clear.", choices: [
          { value: "dim", label: "Dim light only" }, { value: "fog", label: "Fog only" }, { value: "both", label: "Both", danger: true }
        ] });
        if (!pick) return;
        if (pick !== "dim") { canvas.clearFog(); handleFogChanged(null); }
        if (pick !== "fog") { canvas.clearDim(); db.dimMask.set(campaignId, currentMap.id, null); }
        toast(pick === "both" ? "Fog and dim light cleared" : pick === "fog" ? "Fog cleared" : "Dim light cleared");
      }, "danger"));
    }
    group([
      toolButton({ icon: "−", label: "", title: "Zoom out (−)" }, () => canvas.zoomBy(0.85), "icon-only"),
      toolButton({ icon: "+", label: "", title: "Zoom in (+)" }, () => canvas.zoomBy(1.15), "icon-only"),
      toolButton({ icon: "⤢", label: "Fit", title: "Fit the map to the view (0)" }, () => { canvas._fitToView(); canvas._hasSavedView = true; }),
      fsBtn
    ]);
    if (!isDm) group([initiativeBtn]);
    if (isDm) {
      group([toolButton({ icon: "\u2694", label: "Encounter", title: "Put the creatures on this map into the initiative order (monsters roll automatically)" }, () => startEncounter()), initiativeBtn]);
      group([mapEditBtn]);
      const mapSel = h("select", { class: "vtt-map-select", title: "Switch map" });
      allMaps.forEach(m => mapSel.appendChild(h("option", { value: m.id, selected: currentMap?.id === m.id ? "selected" : null }, m.name)));
      mapSel.addEventListener("change", () => loadMap(mapSel.value));
      toolbar.appendChild(mapSel);
      // Map windows: keep other maps in view beside this one
      const winBtn = toolButton({ icon: "\u29C9", label: "Windows", title: "Open other maps in floating windows over this one" }, () => {
        const r = winBtn.getBoundingClientRect();
        const others = allMaps.filter(m => m.id !== currentMap?.id);
        const items = [{ header: "Map windows" }];
        if (!others.length) items.push({ label: "No other maps yet", action: () => {} });
        others.forEach(m => items.push({ label: `${mapWindows.has(m.id) ? "\u2713 " : ""}${m.name}`, action: () => { mapWindows.has(m.id) ? mapWindows.close(m.id) : mapWindows.open(m.id); } }));
        showContextMenu(r.left, r.bottom + 4, items);
      });
      toolbar.appendChild(winBtn);
      toolbar.appendChild(stageSel);
      renderStageSel();
    }
    toolbar.appendChild(turnBar);
    renderTurnBar();
    toolbar.appendChild(h("span", { style: "flex:1;" }));
    toolbar.appendChild(syncBadge);
    syncToolbar();
  }

  // ---------------- FAB (DM adds tokens) ----------------
  const fabCharacters = h("button", { class: "vtt-fab" }, "\u{1F464}");
  fabCharacters.title = "Add a character or NPC token";
  const fabComponents = h("button", { class: "vtt-fab vtt-fab-secondary" }, "▢");
  fabComponents.title = "Add a component token";
  const fabMonsters = h("button", { class: "vtt-fab vtt-fab-monster" }, "\u{1F409}");
  fabMonsters.title = "Add monsters from the Monster Manual (they live on the map only)";
  if (isDm) { canvasHost.appendChild(fabCharacters); canvasHost.appendChild(fabComponents); canvasHost.appendChild(fabMonsters); }

  // Grid position that centers a token of the given size in the current view
  function viewCenterSpot(w, h) {
    const c = canvas.screenToWorld(canvasHost.clientWidth / 2, canvasHost.clientHeight / 2);
    const g = canvas.worldToGrid(c.x, c.y);
    return { x: Math.round(g.x - w / 2), y: Math.round(g.y - h / 2) };
  }

  // Token footprint for an NPC: its own stored size, else its catalog monster's size
  function npcTokenSquares(npc) {
    return tokenSquaresForSize(npc.size || monstersById.get(npc.monsterId)?.size);
  }

  // "Goblin Warrior", "Goblin Warrior 2", ... unique among this map's tokens
  function nextTokenNames(base, count) {
    const taken = new Set(tokens.map(t => (t.name || "").trim().toLowerCase()));
    const out = [];
    let n = 1;
    while (out.length < count) {
      const name = n === 1 ? base : `${base} ${n}`;
      if (!taken.has(name.toLowerCase())) { out.push(name); taken.add(name.toLowerCase()); }
      n++;
    }
    return out;
  }

  fabMonsters.addEventListener("click", async () => {
    if (!currentMap) { toast("Create a map first", "error"); return; }
    const pick = await pickMonster((ruleset.monsters || []).filter(usable), { campaignId, placement: true });
    if (!pick) return;
    const { monster, count, hidden } = pick;
    const names = await placeMonsters(monster, count, hidden);
    toast(`${count > 1 ? `${count} × ${monster.name}` : names[0]} placed${hidden ? " (hidden from players)" : ""}`);
  });

  // Puts `count` of a monster in the middle of the view, up to 4 to a row. `offsetRows`
  // starts lower down (several groups at once). Resolves to the token names.
  async function placeMonsters(monster, count, hidden, offsetRows = 0) {
    // The DM's own homebrew monster: share it with this campaign so players' panels show it
    ensureSharedWith(user, monster, campaignId).then(did => { if (did) toast(`${monster.name} is now shared with this campaign`); }).catch(() => {});
    const img = await monsterImageFor(campaignId, monster);
    const sq = tokenSquaresForSize(monster.size);
    const start = viewCenterSpot(sq * Math.min(count, 4), sq * Math.ceil(count / 4));
    const names = nextTokenNames(monster.name, count);
    // Not awaited one by one: on a slow connection each write waits for the server
    await Promise.all(names.map((name, i) => addToken({
      kind: "monster", monsterId: monster.id, name, imageBase64: img || null,
      x: start.x + (i % 4) * sq, y: start.y + offsetRows + Math.floor(i / 4) * sq, w: sq, h: sq,
      hidden: !!hidden, stats: monsterTokenStats(monster)
    })));
    return names;
  }

  // What the AI assistant sees of the VTT: the open map and who's on it (players only
  // what they can see), and for the DM a way to place the monsters it suggests
  const unsubAi = setAiContext("vtt", () => {
    if (!currentMap) return null;
    const g = currentMap.gridPx || 70;
    const shown = tokens.filter(t => t.kind !== "component" && (isDm || !t.hidden));
    const lines = [`Map open in the VTT: "${currentMap.name}" (${Math.round((currentMap.widthPx || 0) / g)} × ${Math.round((currentMap.heightPx || 0) / g)} squares).`];
    if (shown.length) lines.push(`Creatures on it:\n${shown.slice(0, 40).map(t => {
      const st = tools.stateOf(t);
      const seen = isDm || t.kind === "pc" || controls(t) || revealed(t, "details");
      return `- ${tools.displayName(t)} (${t.kind}) at square ${Math.round(t.x)},${Math.round(t.y)}${t.hidden ? ", hidden from players" : ""}${seen && st ? `, HP ${st.hp.current}/${st.hp.max}${st.conditions.length ? `, ${st.conditions.join(", ")}` : ""}` : ""}`;
    }).join("\n")}`);
    const cur = combat?.active ? combat.combatants?.[combat.currentTurnIndex] : null;
    if (cur) lines.push(`In combat, round ${combat.round || 1}; it's ${cur.name}'s turn.`);
    return {
      label: `Map ${currentMap.name}`, text: lines.join("\n"),
      actions: isDm ? { place: async (list) => {
        const placed = [], missing = [];
        let row = 0;
        for (const req of list.slice(0, 8)) {
          const m = findMonster(ruleset, req.monster || req.name || req.id);
          if (!m) { missing.push(req.monster || req.name || "?"); continue; }
          const count = Math.max(1, Math.min(12, parseInt(req.count, 10) || 1));
          await placeMonsters(m, count, req.hidden !== false && !!req.hidden, row);
          row += tokenSquaresForSize(m.size) * Math.ceil(count / 4) + 1;
          placed.push(`${count > 1 ? `${count} × ` : ""}${m.name}`);
        }
        if (!placed.length) throw new Error(`Couldn't find ${missing.join(", ")} in the rules or homebrew`);
        return `Placed ${placed.join(", ")} on ${currentMap.name}${missing.length ? ` (not found: ${missing.join(", ")})` : ""}`;
      } } : {}
    };
  });

  fabCharacters.addEventListener("click", async () => {
    const [partyList, npcList] = await Promise.all([
      once(cb => db.characters.subscribeCampaignParty(campaignId, cb)),
      once(cb => db.characters.subscribeCampaignNpcs(campaignId, cb))
    ]);
    const shownNpcs = npcList.filter(c => !c.hiddenFromRoster);
    const items = [];
    items.push({ header: "Player Characters" });
    if (partyList.length === 0) items.push({ label: "No player characters in this campaign yet", action: () => {} });
    partyList.forEach(c => items.push({ label: c.name, action: () => addToken({ kind: "pc", refId: c.id, name: c.name, imageBase64: c.portraitBase64 || null, ...viewCenterSpot(1, 1), w: 1, h: 1 }) }));
    items.push("---");
    items.push({ header: "NPCs" });
    if (shownNpcs.length === 0) items.push({ label: npcList.length ? "All NPCs are hidden — unhide them in the NPCs tab" : "No NPCs yet — create one in the NPCs tab", action: () => {} });
    shownNpcs.forEach(c => items.push({ label: c.name, action: () => {
      const sq = npcTokenSquares(c);
      addToken({ kind: "npc", refId: c.id, name: c.name, imageBase64: c.portraitBase64 || null, ...viewCenterSpot(sq, sq), w: sq, h: sq, hidden: true });
      toast(`${c.name} placed, hidden from players \u2014 right-click to show`);
    } }));
    const rect = fabCharacters.getBoundingClientRect();
    showContextMenu(rect.left, rect.top - 10, items);
  });

  fabComponents.addEventListener("click", async () => {
    const [library, folders] = await Promise.all([
      once(cb => db.componentLibrary.subscribe(campaignId, cb)),
      once(cb => db.componentFolders.subscribe(campaignId, cb))
    ]);
    const items = [];
    if (library.length === 0) {
      items.push({ label: "No components yet — create one in Map Workshop", action: () => {} });
    } else {
      const grouped = {};
      library.forEach(c => { const key = c.folderId || "__none__"; grouped[key] = grouped[key] || []; grouped[key].push(c); });
      Object.entries(grouped).forEach(([folderId, comps], i) => {
        if (i > 0) items.push("---");
        items.push({ header: folders.find(f => f.id === folderId)?.name || "No Folder" });
        comps.forEach(c => items.push({ label: c.name, action: () => addToken({ kind: "component", refId: c.id, name: c.name, imageBase64: c.imageBase64 || null, ...viewCenterSpot(c.defaultW || 1, c.defaultH || 1), w: c.defaultW || 1, h: c.defaultH || 1, isCover: c.isCover || false, coverType: c.coverType || "half" }) }));
      });
    }
    const rect = fabComponents.getBoundingClientRect();
    showContextMenu(rect.left, rect.top - 10, items);
  });

  async function addToken(token) {
    if (!currentMap) { toast("Create a map first", "error"); return; }
    const mapId = currentMap.id;
    await db.tokens.add(campaignId, mapId, token);
    // A player's VTT follows their character's currentMapId
    if (token.kind === "pc" && token.refId) await db.characters.update(token.refId, { currentMapId: mapId });
  }

  // ---------------- Moves (cover, grapple followers, movement used) ----------------
  async function handleTokenMoved(token, x, y, followers = []) {
    const mapId = currentMap.id;
    await db.tokens.update(campaignId, mapId, token.id, token.z ? { x, y, z: token.z } : { x, y });
    // Whoever drags the grappler moves what it holds (the rules let a grappler's player write
    // its followers). The DM's client still corrects them if a write doesn't land.
    await Promise.allSettled(followers.map(f => db.tokens.update(campaignId, mapId, f.token.id, { x: f.x, y: f.y })));
    if (token.kind === "pc" || token.kind === "npc") {
      const coverType = canvas.tokenOverlapsCover(token);
      const character = charById.get(token.refId) || await db.characters.get(token.refId);
      if (!character) return;
      const adjustments = (character.acAdjustments || []).filter(a => a.source !== "auto-cover");
      if (coverType) {
        adjustments.push({ id: "auto-cover", source: "auto-cover", label: `${COVER_LABELS[coverType]} (auto)`, value: COVER_AC_BONUS[coverType] || 0 });
      }
      const had = (character.acAdjustments || []).find(a => a.source === "auto-cover");
      if ((had?.label || null) !== (adjustments.find(a => a.source === "auto-cover")?.label || null)) await db.characters.update(token.refId, { acAdjustments: adjustments });
    }
    if (token.kind === "pc" && combat?.active) {
      const idx = combat.combatants.findIndex(c => c.id === token.refId);
      if (idx !== -1 && idx === combat.currentTurnIndex && !combat.combatants[idx].movementUsed) {
        const combatants = combat.combatants.map((c, i) => i === idx ? { ...c, movementUsed: true } : c);
        db.combat.set(campaignId, { combatants });
      }
    }
  }

  // ---------------- Creature panel ----------------
  let openTokenId = null;
  let popupStale = false;
  function showTokenPopup(token) {
    if (!token?.kind) return;
    openTokenId = token.id;
    renderPopup(true);
  }
  function closePopup() {
    openTokenId = null;
    popup.style.display = "none";
    popup.innerHTML = "";
  }
  function renderPopup(force = false) {
    if (!openTokenId) return;
    const t = tokens.find(x => x.id === openTokenId);
    if (!t || (!isDm && t.hidden && !controls(t))) { closePopup(); return; }
    // Don't rebuild under the cursor while someone is typing in the panel
    const active = document.activeElement;
    if (!force && popup.contains(active) && active.matches("input, select, textarea")) { popupStale = true; return; }
    popupStale = false;
    const scroll = popup.scrollTop;
    popup.style.display = "block";
    tools.render(popup, t, {
      onClose: closePopup,
      onSize: (tok, anchor) => { const r = anchor.getBoundingClientRect(); sizeMenu(tok, r.left, r.bottom); },
      onToggleHidden: toggleHidden,
      onControl: (tok) => giveControl([tok]),
      onRemove: removeToken,
      onOpenSheet: (tok) => navigate(`/character/${tok.refId}`)
    });
    popup.scrollTop = scroll;
  }
  popup.addEventListener("focusout", () => setTimeout(() => { if (popupStale && !popup.contains(document.activeElement)) renderPopup(); }, 0));

  function sizeMenu(token, x, y) {
    const items = [{ header: "Token size (PHB creature sizes)" }];
    SIZES.filter(s => s.id !== "small").forEach(s => items.push({
      label: `${(token.w || 1) === s.squares && (token.h || 1) === s.squares ? "✓ " : ""}${s.id === "medium" ? "Small / Medium" : s.label} — ${s.space}`,
      action: () => setTokenSize(token, s.squares)
    }));
    items.push("---");
    items.push({ label: "Custom…", action: async () => {
      const r = await openDialog({ title: `Size of ${token.name}`, message: "In 5 ft squares.", okLabel: "Resize", fields: [
        { name: "w", label: "Width", type: "number", value: token.w || 1, min: 0.25, step: 0.25 },
        { name: "h", label: "Height", type: "number", value: token.h || 1, min: 0.25, step: 0.25 }
      ] });
      if (!r) return;
      const w = Math.max(0.25, parseFloat(r.w) || 1), hh = Math.max(0.25, parseFloat(r.h) || w);
      db.tokens.update(campaignId, currentMap.id, token.id, { w, h: hh });
    } });
    showContextMenu(x, y, items);
  }
  function setTokenSize(token, squares) {
    db.tokens.update(campaignId, currentMap.id, token.id, { w: squares, h: squares });
  }
  function toggleHidden(token) {
    db.tokens.update(campaignId, currentMap.id, token.id, { hidden: !token.hidden });
    toast(token.hidden ? `${token.name} is now visible to players` : `${token.name} is hidden from players`);
  }
  async function removeToken(token) { return removeTokens([token]); }

  // Removes tokens, asking first when monsters are among them (they exist only on the map)
  async function removeTokens(list) {
    if (!list.length || !currentMap) return;
    const monsters = list.filter(t => t.kind === "monster");
    if (monsters.length) {
      const what = list.length === 1 ? list[0].name : `${list.length} tokens`;
      const ok = await confirmDialog(`Monsters exist only on the map, so ${monsters.length === 1 ? `${monsters[0].name} will be gone` : `${monsters.length} monsters will be gone`}.`, { title: `Remove ${what}?`, okLabel: "Remove", danger: true });
      if (!ok) return;
    }
    const mapId = currentMap.id;
    const ids = new Set(list.map(t => t.id));
    if (ids.has(openTokenId)) closePopup();
    canvas.setSelection([...canvas.selectedIds].filter(id => !ids.has(id)));
    await Promise.all(list.map(t => db.tokens.remove(campaignId, mapId, t.id)));
    // Monsters leave the initiative order too
    if (combat?.active && combat.combatants?.some(c => ids.has(c.id))) {
      const cur = combat.combatants[combat.currentTurnIndex]?.id;
      const combatants = combat.combatants.filter(c => !ids.has(c.id));
      db.combat.set(campaignId, combatants.length ? { combatants, currentTurnIndex: Math.max(0, combatants.findIndex(c => c.id === cur)) } : { active: false, combatants: [] });
    }
    if (list.length > 1) toast(`Removed ${list.length} tokens`);
  }

  // Hands creatures to players: they can then move them and, for monsters, run their HP,
  // conditions and rolls from the creature panel. Hidden ones stay hidden from everyone else.
  // A player character can be handed to other players too (someone runs an absent friend's
  // character): they get its token on every map and its whole sheet, recorded on the
  // character as `sharedWith`. Its owner always keeps control.
  async function giveControl(list) {
    const camp = campaignDoc || await db.campaigns.get(campaignId);
    const pcOwners = new Set(list.filter(t => t.kind === "pc").map(t => charById.get(t.refId)?.ownerUid).filter(Boolean));
    const players = (camp?.memberUids || []).filter(uid => uid !== camp?.dmUid && !pcOwners.has(uid)).map(uid => [uid, camp.memberNames?.[uid] || "Player"]);
    const ctlOf = (t) => t.kind === "pc" ? (charById.get(t.refId)?.sharedWith || []) : t.kind === "npc" ? [...new Set([...(t.controllers || []), ...(charById.get(t.refId)?.sharedWith || [])])] : (t.controllers || []);
    const current = [...new Set(list.flatMap(ctlOf))];
    const pcs = list.filter(t => t.kind === "pc");
    const r = await openDialog({
      title: list.length === 1 ? `Who controls ${list[0].name}?` : `Who controls these ${list.length} creatures?`,
      message: pcs.length
        ? `${pcs.length === 1 ? "Besides its owner, they" : "Besides their owners, they"} can move ${pcs.length === 1 ? "this character" : "these characters"} on any map and use the whole character sheet: HP, conditions, rolls, spells and inventory.`
        : list.some(t => t.kind === "npc") ? "They can move these NPCs, run them from their panels, grapple with them and use their whole sheets (HP, conditions, rolls, spells, inventory). The NPCs stay yours." : "They can move it and run it from its panel: HP, conditions, effects, rolls and grapples.",
      okLabel: "Save",
      fields: [{ name: "uids", type: "checks", value: current, options: players, empty: pcs.length ? "No other players have joined this campaign yet." : "No players have joined this campaign yet." }]
    });
    if (!r) return;
    await Promise.all(list.map(t => db.tokens.update(campaignId, currentMap.id, t.id, { controllers: r.uids })));
    // PCs and NPCs are shared through their character, so their sheets open for those players
    const charIds = [...new Set(list.filter(t => t.kind === "pc" || t.kind === "npc").map(t => t.refId).filter(Boolean))];
    await Promise.all(charIds.map(id => db.characters.update(id, { sharedWith: r.uids })));
    const names = r.uids.map(uid => camp.memberNames?.[uid] || "a player");
    toast(names.length ? `${list.length === 1 ? list[0].name : `${list.length} creatures`}: controlled by ${names.join(", ")}` : "Back under your control only");
  }

  // Reveal settings for several creatures at once (names stay as they are)
  async function setRevealFor(list) {
    const r = await openDialog({
      title: `What players see of ${list.length} creatures`,
      okLabel: "Save",
      fields: [
        { name: "alias", label: "Name shown while the real one is hidden (blank keeps each one's own)", placeholder: "Unknown creature" },
        { name: "reveal", label: "Show players", type: "checks", value: ["name", "picture", "details"].filter(k => list.every(t => revealed(t, k))),
          options: [["name", "Their real names"], ["picture", "Their pictures"], ["details", "Their type, health, conditions and effects"]] }
      ]
    });
    if (!r) return;
    const reveal = { name: r.reveal.includes("name"), picture: r.reveal.includes("picture"), details: r.reveal.includes("details") };
    await Promise.all(list.map(t => db.tokens.update(campaignId, currentMap.id, t.id, { reveal, ...(r.alias.trim() ? { alias: r.alias.trim() } : {}) })));
    list.forEach(t => tools.syncCombatName({ ...t, reveal, alias: r.alias.trim() || t.alias }, tools.stateOf(t)?.name || t.name));
    toast(`Updated what players see of ${list.length} creatures`);
  }

  // Sends tokens to another map, keeping how they stand relative to each other (a party
  // walking through a door arrives in formation). PCs' players follow them there.
  // fromId/all: a map window's map and tokens (default: the main map)
  async function moveTokensToMap(list, { fromId = currentMap?.id, all = tokens } = {}) {
    const others = allMaps.filter(m => m.id !== fromId);
    if (!others.length || !list.length) return;
    const r = await openDialog({
      title: list.length === 1 ? `Move ${list[0].name} to\u2026` : `Move ${list.length} tokens to\u2026`,
      okLabel: "Move",
      fields: [
        { name: "map", type: "select", size: Math.min(10, Math.max(4, others.length)), value: others[0].id, options: others.map(m => [m.id, m.name]) },
        { name: "go", type: "checks", value: [], options: [["go", "Open that map afterwards"]] }
      ]
    });
    if (!r?.map) return;
    const target = others.find(m => m.id === r.map);
    if (fromId === currentMap?.id) { if (list.some(t => t.id === openTokenId)) closePopup(); canvas.setSelection([]); }
    else mapWindows?.clearSelection(fromId);
    const spawn = target.id === currentMap?.id ? mainViewSpawn(list) : { x: 2, y: 2 };
    const moved = await transferTokens(fromId, target.id, list, all, spawn);
    const extra = moved.length - list.length;
    toast(`Moved ${list.length === 1 ? list[0].name : `${list.length} tokens`}${extra > 0 ? ` (and ${extra} they're grappling)` : ""} to ${target.name}`);
    if (r.go.includes("go")) loadMap(target.id);
  }

  // Moves tokens to another map in formation, keeping their ids so grapples between them
  // hold there. A grappler drags what it holds along; a creature that goes without its
  // grappler is let go. Resolves to every token that moved.
  async function transferTokens(fromId, toId, list, all, spawn) {
    const ids = new Set(list.map(t => t.id));
    const moving = [...list];
    for (let grew = true; grew;) {
      grew = false;
      all.forEach(t => { if (t.grappledBy && ids.has(t.grappledBy) && !ids.has(t.id)) { ids.add(t.id); moving.push(t); grew = true; } });
    }
    const minX = Math.min(...moving.map(t => t.x)), minY = Math.min(...moving.map(t => t.y));
    const held = (t) => t.grappledBy && ids.has(t.grappledBy);
    const send = async (t) => {
      const { _st, ...clean } = t;
      const offsets = Object.fromEntries(Object.entries(t.grappleOffsets || {}).filter(([id]) => ids.has(id)));
      const data = held(t) ? { ...clean, grappleOffsets: offsets } : { ...clean, grappledBy: null, grappleOffset: null, grappleOffsets: offsets };
      // Going without its grappler ends the grapple (and the Grappled condition)
      if (t.grappledBy && !held(t) && tools.stateOf(t)?.conditions.includes("Grappled")) {
        const conds = tools.stateOf(t).conditions.filter(c => c !== "Grappled");
        if (t.kind === "monster") data.stats = { ...(t.stats || {}), conditions: conds };
        else if (t.refId) await db.characters.update(t.refId, { conditions: conds }).catch(() => {});
      }
      await db.tokens.moveToMap(campaignId, fromId, toId, data, { x: spawn.x + (t.x - minX), y: spawn.y + (t.y - minY) });
      if (t.kind === "pc" && t.refId) await db.characters.update(t.refId, { currentMapId: toId });
    };
    // Grapplers land first, so the held never arrive without them
    await Promise.all(moving.filter(t => !held(t)).map(send));
    await Promise.all(moving.filter(held).map(send));
    // Those left behind forget moves queued for creatures that went
    await Promise.all(all.filter(t => !ids.has(t.id) && Object.keys(t.grappleOffsets || {}).some(id => ids.has(id))).map(t =>
      db.tokens.update(campaignId, fromId, t.id, { grappleOffsets: Object.fromEntries(Object.entries(t.grappleOffsets).filter(([id]) => !ids.has(id))) }).catch(() => {})));
    return moving;
  }

  // Stacking: front/back put a token above or below everything else of its kind
  function restack(list, layer) {
    const z = Date.now();
    list.forEach(t => db.tokens.update(campaignId, currentMap.id, t.id, { layer, z }));
  }

  // ---------------- DM context menu on tokens ----------------
  function showTokenContextMenu(token, sx, sy, here = []) {
    const raw = tokens.find(t => t.id === token.id) || token;
    // Right-clicking one of several selected tokens acts on all of them
    const selection = canvas.selectedTokens.map(t => tokens.find(x => x.id === t.id)).filter(Boolean);
    if (selection.length > 1 && selection.some(t => t.id === raw.id)) { showGroupMenu(selection, sx, sy); return; }
    const items = [];
    if (here.length > 1) {
      items.push({ header: "Tokens here (top first)" });
      here.forEach(t => items.push({ label: `${t.id === raw.id ? "\u25b8 " : ""}${t.name}`, action: () => { canvas.setSelection([t.id]); if (t.kind === "component") return; showTokenPopup(tokens.find(x => x.id === t.id) || t); } }));
      items.push("---");
    }
    if (raw.kind !== "component") {
      items.push({ label: "Creature panel…", action: () => showTokenPopup(raw) });
      if (raw.kind !== "pc") items.push({ label: "Name & what players see…", action: () => tools.editIdentity(raw) });
      if (raw.kind !== "monster") items.push({ label: "Open Character Sheet", action: () => navigate(`/character/${raw.refId}`) });
      items.push({ label: "Add to initiative", action: () => tools.addToInitiative([raw]) });
      const ctlCount = raw.kind === "pc" ? (charById.get(raw.refId)?.sharedWith || []).length : (raw.controllers || []).length;
      items.push({ label: `Give control\u2026${ctlCount ? ` (${ctlCount})` : ""}`, action: () => giveControl([raw]) });
      items.push(raw.grappledBy
        ? { label: "Release grapple", action: () => tools.releaseGrapple(raw) }
        : { label: "Grapple…", action: () => tools.chooseGrappler(raw, sx, sy) });
      items.push("---");
    }
    items.push({ label: raw.hidden ? "\u{1F441} Show to players" : "\u{1F576} Hide from players", action: () => toggleHidden(raw) });
    items.push({ label: "Size…", action: () => setTimeout(() => sizeMenu(raw, sx, sy), 0) });
    if (raw.kind !== "component") items.push({ label: "Outline colour…", action: () => setTimeout(() => tools.ringMenu([raw], sx, sy), 0) });
    items.push({ label: "Bring to front", action: () => restack([raw], 1) });
    items.push({ label: "Send to back", action: () => restack([raw], -1) });
    if (allMaps.length > 1) items.push({ label: "Move to another map\u2026", action: () => moveTokensToMap([raw]) });
    items.push("---");
    items.push({ label: "Remove from Map", danger: true, action: () => removeToken(raw) });
    showContextMenu(sx, sy, items);
  }

  // NPC tokens handed to players before NPC sheets were shared too: share the sheet
  // with the token's controllers (once per NPC per session)
  const npcShareChecked = new Set();
  function shareControlledNpcs() {
    tokens.forEach(t => {
      if (t.kind !== "npc" || !t.controllers?.length || npcShareChecked.has(t.refId)) return;
      const c = charById.get(t.refId);
      if (!c) return;
      npcShareChecked.add(t.refId);
      const missing = t.controllers.filter(uid => !(c.sharedWith || []).includes(uid));
      if (missing.length) db.characters.update(c.id, { sharedWith: [...(c.sharedWith || []), ...missing] }).catch(() => {});
    });
  }

  // A player's right-click on a creature they run (their PC, or one the DM gave them)
  function showPlayerTokenMenu(token, sx, sy) {
    const raw = tokens.find(t => t.id === token.id) || token;
    if (raw.kind === "component" || !tools.runs(raw)) return;
    const name = tools.displayName(raw);
    const items = [{ header: name }, { label: "Creature panel…", action: () => showTokenPopup(raw) }];
    if (raw.kind !== "monster" && tools.canEdit(raw)) {
      if (playableCharacters().some(c => c.id === raw.refId)) items.push({ label: "Show sheet in the side panel", action: () => { dockedCharId = raw.refId; sheetCharId = null; buildSidebar(); } });
      items.push({ label: "Open Character Sheet", action: () => navigate(`/character/${raw.refId}`) });
    }
    items.push("---");
    items.push({ label: "Grapple a creature…", action: () => setTimeout(() => tools.chooseTarget(raw, sx, sy), 0) });
    if (raw.grappledBy) items.push({ label: "Escape / release grapple", action: () => tools.releaseGrapple(raw) });
    tokens.filter(t => t.grappledBy === raw.id).forEach(t => items.push({ label: `Let go of ${tools.displayName(t)}`, action: () => tools.releaseGrapple(t) }));
    items.push({ label: "Outline colour…", action: () => setTimeout(() => tools.ringMenu([raw], sx, sy), 0) });
    showContextMenu(sx, sy, items);
  }

  // Puts the creatures on this map into initiative; offers to reveal hidden ones first
  async function startEncounter() {
    const creatures = tokens.filter(t => t.kind !== "component");
    const hidden = creatures.filter(t => t.hidden);
    let list = creatures.filter(t => !t.hidden);
    if (hidden.length) {
      // Spawned creatures start hidden, so starting a fight usually means revealing them
      const pick = await chooseDialog({
        title: `${hidden.length} hidden creature${hidden.length === 1 ? "" : "s"}`,
        message: `${hidden.map(t => t.name).slice(0, 8).join(", ")}${hidden.length > 8 ? "\u2026" : ""}\nPlayers will see the names of everyone in the initiative order.`,
        choices: [
          { value: "visible", label: list.length ? "Visible ones only" : "Nobody yet" },
          { value: "reveal", label: "Reveal and add them", primary: true }
        ]
      });
      if (!pick) return;
      if (pick === "reveal") {
        hidden.forEach(t => db.tokens.update(campaignId, currentMap.id, t.id, { hidden: false }));
        list = creatures;
      }
    }
    if (!list.length) { toast("No visible creatures on this map", "error"); return; }
    tools.addToInitiative(list);
  }

  // ---------------- Map editor ----------------
  function toggleMapEditor() {
    if (mapEdit) { closeMapEditor(); return; }
    closeCombatDrawer();
    if (!currentMap) { toast("Create a map first", "error"); return; }
    const panel = h("div", { class: "vtt-map-panel" });
    canvasHost.appendChild(panel);
    const session = createMapLayoutSession({
      campaignId, map: currentMap, tokens: () => tokens, shapes: () => docShapes,
      onChange: (l) => { canvas.setMapSize(l.widthPx, l.heightPx); canvas.setGridPx(l.gridPx); refreshTokens(); refreshShapes(); }
    });
    mapEdit = { session, panel, form: renderMapForm(panel, { campaignId, map: currentMap, session, onDone: closeMapEditor }) };
    syncToolbar();
  }
  function closeMapEditor() {
    if (!mapEdit) return;
    const { session, panel, form } = mapEdit;
    form.saveName();
    form.dispose?.();
    session.flush();
    panel.remove();
    mapEdit = null;
    syncToolbar();
    refreshTokens(); refreshShapes();
  }

  // Several tokens on one spot: pick one to select it (so a drag there moves it) and open its panel
  function chooseFromStack(list, x, y) {
    const kind = (t) => t.kind === "pc" ? "PC" : t.kind === "npc" ? "NPC" : t.kind === "monster" ? "Monster" : "Scenery";
    showContextMenu(x, y, [
      { header: `${list.length} tokens here (top first)` },
      ...list.map(t => ({ label: `${t.name || "Token"} \u2022 ${kind(t)}${t.hidden && isDm ? " \u2022 hidden" : ""}`, action: () => {
        canvas.setSelection(canMove(t) ? [t.id] : []);
        showTokenPopup(tokens.find(x => x.id === t.id) || t);
      } }))
    ]);
  }

  function showGroupMenu(list, sx, sy) {
    const creatures = list.filter(t => t.kind !== "component");
    const allHidden = list.every(t => t.hidden);
    const items = [{ header: `${list.length} selected` }];
    if (creatures.length) items.push({ label: "Add to initiative", action: () => tools.addToInitiative(creatures) });
    if (creatures.length) items.push({ label: "Give control\u2026", action: () => giveControl(creatures) });
    items.push({ label: allHidden ? "\u{1F441} Show to players" : "\u{1F576} Hide from players", action: () => {
      list.forEach(t => db.tokens.update(campaignId, currentMap.id, t.id, { hidden: !allHidden }));
      toast(allHidden ? `${list.length} tokens shown to players` : `${list.length} tokens hidden from players`);
    } });
    const npcsAndMobs = creatures.filter(t => t.kind !== "pc");
    if (npcsAndMobs.length) items.push({ label: "What players see\u2026", action: () => setRevealFor(npcsAndMobs) });
    if (creatures.length) items.push({ label: "Outline colour\u2026", action: () => setTimeout(() => tools.ringMenu(creatures, sx, sy), 0) });
    items.push({ label: "Bring to front", action: () => restack(list, 1) });
    items.push({ label: "Send to back", action: () => restack(list, -1) });
    if (allMaps.length > 1) items.push({ label: `Move ${list.length} to another map\u2026`, action: () => moveTokensToMap(list) });
    items.push("---");
    items.push({ label: `Remove ${list.length} from Map`, danger: true, action: () => removeTokens(list) });
    showContextMenu(sx, sy, items);
  }

  // ---------------- Fog of war handlers ----------------
  // Fog is one bitmap mask per map (maps/{mapId}/fogs/mask). Older maps stored
  // fog as an array of circles/strokes on the map doc (`fogs`); those are drawn
  // into the mask until the DM's first edit saves a mask and clears them.
  let legacyFogs = [];
  let fogMaskDoc;            // undefined until the first snapshot arrives
  let lastFogKey = null;
  let unsubFogs = null, unsubFogMask = null, unsubDim = null;

  function applyFog() {
    if (fogMaskDoc === undefined) return;
    const dataUrl = fogMaskDoc?.dataUrl || null;
    const legacy = dataUrl ? [] : legacyFogs;
    const key = (dataUrl || "") + "|" + (legacy.length ? JSON.stringify(legacy) : "");
    if (key === lastFogKey) return; // unrelated map-doc updates mustn't reset the fog
    lastFogKey = key;
    canvas.setFogMask(dataUrl, legacy);
  }

  async function handleFogChanged(dataUrl) {
    if (!currentMap || !isDm) return; // Non-DM can't modify fog
    const mapId = currentMap.id;
    lastFogKey = (dataUrl || "") + "|";
    await db.fogMask.set(campaignId, mapId, dataUrl);
    if (legacyFogs.length) {
      legacyFogs = [];
      await db.maps.updateFogs(campaignId, mapId, []);
    }
  }

  // ---------------- Persistent AoE shapes handlers ----------------
  // One doc per shape (db.shapes). Older maps kept every shape in one array on the
  // map doc — whole-array writes from two people at once lost one of the edits.
  // Those legacy shapes are shown merged and moved into docs on first touch.
  let currentShapes = [];
  let docShapes = [];
  let legacyShapes = [];
  function refreshShapes() {
    const ids = new Set(docShapes.map(sh => sh.id));
    currentShapes = [...docShapes, ...legacyShapes.filter(sh => !ids.has(sh.id))];
    canvas.setPersistentShapes(mapEdit ? currentShapes.map(sh => ids.has(sh.id) ? { ...sh, ...mapEdit.session.previewShape(sh) } : sh) : currentShapes);
  }
  async function migrateLegacyShapes(mapId) {
    if (!isDm || !legacyShapes.length) return;
    const toMove = legacyShapes;
    legacyShapes = [];
    await Promise.all(toMove.map(sh => db.shapes.set(campaignId, mapId, sh)));
    await db.maps.updatePersistentShapes(campaignId, mapId, []);
  }

  async function handleShapeAdded(shape) {
    if (!currentMap) return;
    await db.shapes.set(campaignId, currentMap.id, shape);
  }

  async function handleShapeRemoved(shape) {
    if (!currentMap) return;
    const mapId = currentMap.id;
    if (legacyShapes.some(sh => sh.id === shape.id)) {
      legacyShapes = legacyShapes.filter(sh => sh.id !== shape.id);
      await db.maps.updatePersistentShapes(campaignId, mapId, legacyShapes);
    }
    await db.shapes.remove(campaignId, mapId, shape.id);
  }

  async function handleShapeMoved(shape) {
    if (!currentMap) return;
    const { _previewX, _previewY, ...clean } = shape;
    await db.shapes.set(campaignId, currentMap.id, clean);
    if (legacyShapes.some(sh => sh.id === shape.id)) {
      legacyShapes = legacyShapes.filter(sh => sh.id !== shape.id);
      await db.maps.updatePersistentShapes(campaignId, currentMap.id, legacyShapes);
    }
  }

  // ---------------- VTT Fullscreen ----------------
  // The shell is pinned over the page with CSS (so page-level menus, dialogs,
  // toasts and dice still stack above it); the browser's own fullscreen is asked
  // for on the whole document, never on the shell, for the same reason.
  function toggleVttFullscreen(force) {
    const next = typeof force === "boolean" ? force : !vttFullscreen;
    if (next === vttFullscreen) return;
    vttFullscreen = next;
    shell.classList.toggle("vtt-shell--fullscreen", vttFullscreen);
    document.body.classList.toggle("vtt-fullscreen-open", vttFullscreen);
    try {
      if (vttFullscreen && !document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
      else if (!vttFullscreen && document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    } catch { /* not allowed here — the CSS fullscreen still works */ }
    syncToolbar();
    requestAnimationFrame(() => { canvas._resize(); });
  }
  const onFullscreenChange = () => { if (!document.fullscreenElement && vttFullscreen) toggleVttFullscreen(false); };
  document.addEventListener("fullscreenchange", onFullscreenChange);

  const onKey = (e) => {
    if (!shell.isConnected) return;
    const typing = e.target.closest?.("input, textarea, select, [contenteditable]");
    const modalOpen = document.querySelector(".modal-overlay, .ctx-menu");
    if (e.key === "Escape") {
      if (modalOpen) return; // the dialog/menu closes itself first
      if (openTokenId) { closePopup(); return; }
      if (mapEdit) { closeMapEditor(); return; }
      if (combatDrawer) { closeCombatDrawer(); return; }
      if (canvas.selectedIds.size || canvas.selectedShape) { canvas.setSelection([]); canvas.selectedShape = null; canvas._markDirty(); return; }
      if (vttFullscreen) toggleVttFullscreen(false);
      return;
    }
    if (typing || modalOpen || e.ctrlKey || e.metaKey || e.altKey) return;
    // Delete the selected shape, or (DM) the selected tokens
    if (e.key === "Delete" || e.key === "Backspace") {
      const shape = canvas.selectedShape;
      if (shape && (isDm || shape.ownerUid === user.uid)) {
        canvas.removePersistentShape(shape);
        canvas.selectedShape = null;
      } else if (isDm && canvas.selectedIds.size) {
        removeTokens(canvas.selectedTokens.map(t => tokens.find(x => x.id === t.id)).filter(Boolean));
      }
      e.preventDefault();
      return;
    }
    // Rotate the selected square or cone: [ and ] by 15°, with Shift by 45°
    if (e.key === "[" || e.key === "]" || e.key === "{" || e.key === "}") {
      const step = (e.shiftKey ? 45 : 15) * Math.PI / 180;
      if (canvas.rotateSelectedShape(e.key === "[" || e.key === "{" ? -step : step)) e.preventDefault();
      return;
    }
    const k = e.key.toLowerCase();
    const tool = [...TOOLS, ...(isDm ? FOG_TOOLS : [])].find(t => t.key === k);
    if (tool) { setTool(tool.id); e.preventDefault(); return; }
    if (k === "f") { toggleVttFullscreen(); e.preventDefault(); }
    else if (k === "n") { setSnap(!canvas.snap); e.preventDefault(); }
    else if (k === "i") { toggleCombatDrawer(); e.preventDefault(); }
    else if (k === "+" || k === "=") canvas.zoomBy(1.15);
    else if (k === "-") canvas.zoomBy(0.85);
    else if (k === "0") { canvas._fitToView(); canvas._hasSavedView = true; }
  };
  document.addEventListener("keydown", onKey);

  // ---------------- Sidebar content ----------------
  let sheetUnsub = null;
  let sheetCharId = null;
  // Characters this player can play: their own and any the DM shared with them
  let dockedCharId = null, playableKey = "";
  // Characters this player can run from the side panel: their own, PCs shared with them,
  // and NPCs the DM handed them
  function playableCharacters() {
    const npcShared = npcs.filter(c => (c.sharedWith || []).includes(user.uid));
    return [...party.filter(c => c.ownerUid === user.uid || (c.sharedWith || []).includes(user.uid)), ...npcShared]
      .sort((a, b) => (b.ownerUid === user.uid) - (a.ownerUid === user.uid));
  }

  // The DM's map list. Switching maps only moves the highlight, so the list (and the
  // sidebar) stay where they were scrolled; a rebuild (maps added or renamed) keeps the
  // scroll position and the filter text.
  let mapList = null; // { list, filter }
  function markCurrentMap() {
    if (!mapList?.list.isConnected) return false;
    mapList.list.querySelectorAll("button[data-map]").forEach(b => b.classList.toggle("primary", b.dataset.map === currentMap?.id));
    return true;
  }
  // Scroll only the list itself (scrollIntoView would also scroll the sidebar and the page)
  function revealCurrentMap() {
    const list = mapList?.list, btn = list?.querySelector("button.primary");
    if (!btn) return;
    const top = btn.offsetTop - list.offsetTop, bottom = top + btn.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }
  function buildSidebar() {
    // The player's docked sheet stays mounted (it live-updates itself); only
    // remount when the character itself changes.
    if (!isDm && sheetCharId && sheetCharId === (dockedCharId || myCharacter?.id) && sidebar.childElementCount) return;
    sheetUnsub?.(); sheetUnsub = null; sheetCharId = null;
    const prev = mapList?.list.isConnected ? { scroll: mapList.list.scrollTop, q: mapList.filter?.value || "", page: sidebar.scrollTop } : null;
    sidebar.innerHTML = "";
    if (isDm) {
      sidebar.appendChild(h("h3", {}, `Maps (${allMaps.length})`));
      const list = h("div", { class: "vtt-map-list" });
      const drawMaps = (q = "") => {
        list.innerHTML = "";
        allMaps.filter(m => !q || m.name.toLowerCase().includes(q.toLowerCase())).forEach(m => {
          const btn = h("button", { class: `btn sm block ${currentMap?.id === m.id ? "primary" : ""}`, "data-map": m.id }, escapeHtml(m.name));
          btn.addEventListener("click", () => loadMap(m.id));
          const win = h("button", { class: "btn sm ghost vtt-map-win", type: "button", title: `Open ${m.name} in a window (keep it in view beside the main map)`, "aria-label": `Open ${m.name} in a window` }, "\u29C9");
          win.addEventListener("click", () => mapWindows.open(m.id));
          btn.addEventListener("contextmenu", (e) => {
            e.preventDefault();
            showContextMenu(e.clientX, e.clientY, [
              { label: "Show as the main map", action: () => loadMap(m.id) },
              mapWindows.has(m.id) ? { label: "Close its window", action: () => mapWindows.close(m.id) } : { label: "Open in a window", action: () => mapWindows.open(m.id) }
            ]);
          });
          list.appendChild(h("div", { class: "vtt-map-row" }, [btn, win]));
        });
      };
      let filter = null;
      if (allMaps.length > 8) {
        filter = h("input", { type: "search", placeholder: "Find a map\u2026", "aria-label": "Find a map", class: "vtt-map-filter" });
        filter.value = prev?.q || "";
        filter.addEventListener("input", () => drawMaps(filter.value));
        sidebar.appendChild(filter);
      }
      drawMaps(filter?.value || "");
      sidebar.appendChild(list);
      mapList = { list, filter };
      if (prev) { list.scrollTop = prev.scroll; sidebar.scrollTop = prev.page; }
      else requestAnimationFrame(revealCurrentMap); // first time: show the current map
      sidebar.appendChild(h("div", { class: "vtt-help" }, `
        <h4>Quick help</h4>
        <p><b>Click</b> a creature: HP, conditions, defenses, rolls, loot.</p>
        <p><b>Right-click</b> a token: hide, size, grapple, initiative.</p>
        <p><b>Select</b>: drag on empty map for a box; hold Shift to select without moving anything (Shift+drag adds another box, Shift+click adds or removes a token); drag any selected token to move them all. Clicking a spot with several tokens asks which one you mean; then dragging there moves that one.</p>
        <p><b>Keys</b>: V select, R ruler, S/C/T AoE, G fog, D dim, E reveal, X reveal dim, N snap, I initiative, [ ] rotate AoE, Del remove, F fullscreen, 0 fit.</p>`));
    } else {
      // Their own character, plus any the DM shared with them (switch between them here)
      const playable = playableCharacters();
      const shown = playable.find(c => c.id === dockedCharId) || myCharacter || playable[0] || null;
      sidebar.appendChild(h("h3", {}, shown?.isNpc ? "Shared NPC" : shown && shown.ownerUid !== user.uid ? "Shared Character" : "Your Character"));
      if (!shown) { sidebar.appendChild(h("p", {}, "You don't have a character in this campaign yet.")); return; }
      if (playable.length > 1) {
        const pick = h("select", { class: "vtt-sheet-pick", "aria-label": "Character to show" });
        playable.forEach(c => pick.appendChild(h("option", { value: c.id, selected: c.id === shown.id ? "selected" : null }, `${escapeHtml(c.name)}${c.ownerUid === user.uid ? "" : ` (${escapeHtml(c.ownerName || "shared")})`}`)));
        pick.addEventListener("change", () => { dockedCharId = pick.value; sheetCharId = null; buildSidebar(); });
        sidebar.appendChild(pick);
      }
      const host = h("div", {});
      sidebar.appendChild(host);
      sheetCharId = shown.id;
      const mountedFor = shown.id;
      mountCharacterSheet(host, shown.id, { viewerUid: user.uid, isDm: false, getAdvMode, onRoll }).then(u => {
        if (sheetCharId === mountedFor) sheetUnsub = u; else u?.();
      });
    }
  }

  // ---------------- Map loading ----------------
  // Fog first: the canvas covers the map for players until this map's fog mask has
  // been decoded (instant when it was seen before this session), then the
  // background, tokens and shapes stream in underneath it.
  let unsubShapes = null;
  let loadedMapId = null;
  let shownBg = null;
  function applyMapDoc(map) {
    if (!map) return;
    currentMap = map;
    canvas.setDimStrength(map.dimStrength ?? 0.35);
    if (document.activeElement !== dimStrength) {
      dimStrength.value = String(Math.round((map.dimStrength ?? 0.35) * 100));
      dimStrengthLabel.textContent = `Dim: ${dimStrength.value}%`;
    }
    // The open editor owns grid and size: a snapshot of an earlier save mustn't pull them back
    if (!mapEdit) {
      canvas.setMapSize(map.widthPx, map.heightPx);
      canvas.setGridPx(map.gridPx);
    }
    renderStageSel();
    const bg = map.backgroundBase64 || null;
    if (bg === shownBg) return;
    shownBg = bg;
    if (!bg) { canvas.setBackgroundImage(null); return; }
    loadImageCached(bg).then(img => {
      if (shownBg !== bg || loadedMapId !== map.id) return; // superseded
      if (img) canvas.setBackgroundImage(img);
      else toast("Failed to load map background", "error");
    });
  }

  function loadMap(mapId) {
    if (!mapId) return;
    if (mapId === loadedMapId && currentMap) return; // already showing it
    // A map open in a window becomes the main map, and the main map takes its window
    if (mapWindows?.has(mapId)) {
      const geom = mapWindows.geometry(mapId);
      const old = loadedMapId;
      mapWindows.close(mapId);
      loadMainMap(mapId);
      if (old && allMaps.some(m => m.id === old)) mapWindows.open(old, geom);
      return;
    }
    loadMainMap(mapId);
  }
  function loadMainMap(mapId) {
    if (isDm) { try { localStorage.setItem(`gt_vtt_main_${campaignId}`, mapId); } catch { /* blocked */ } }
    closeMapEditor();
    unsubTokens?.(); unsubMap?.(); unsubFogs?.(); unsubFogMask?.(); unsubShapes?.(); unsubDim?.(); unsubStages?.();
    mapStages = []; unsubStages = null;
    const map = allMaps.find(m => m.id === mapId) || (currentMap?.id === mapId ? currentMap : null);
    loadedMapId = mapId;
    closePopup();
    showStageMessage(null);
    legacyFogs = []; fogMaskDoc = undefined; lastFogKey = null;
    docShapes = []; legacyShapes = []; currentShapes = [];
    tokens = [];
    canvas.setTokens([]);
    canvas.setPersistentShapes([]);
    canvas.setViewKey(`${campaignId}:${mapId}`);
    shownBg = undefined;
    if (map) applyMapDoc(map);
    unsubFogMask = db.fogMask.subscribe(campaignId, mapId, (doc) => {
      fogMaskDoc = doc;
      applyFog();
    });
    canvas.clearDim();
    unsubDim = db.dimMask.subscribe(campaignId, mapId, (doc) => canvas.setDimMask(doc?.dataUrl || null));
    if (isDm) unsubStages = db.mapStages.subscribe(campaignId, mapId, (list) => { mapStages = list; renderStageSel(); });
    tokensLoaded = false;
    unsubTokens = db.tokens.subscribe(campaignId, mapId, (t) => { tokens = t; tokensLoaded = true; refreshTokens(); if (isDm) shareControlledNpcs(); else followMine(); });
    unsubShapes = db.shapes.subscribe(campaignId, mapId, (list) => { docShapes = list; refreshShapes(); });
    unsubFogs = db.maps.subscribe(campaignId, mapId, (m) => {
      if (!m) return;
      applyMapDoc(m);
      legacyFogs = m.fogs || [];
      legacyShapes = m.persistentShapes || [];
      refreshShapes();
      applyFog();
      migrateLegacyShapes(mapId);
    });
    buildToolbar();
    if (!(isDm && markCurrentMap())) buildSidebar();
  }

  // ---------------- Boot ----------------
  let mapNames = "";
  const unsubMaps = db.maps.subscribeList(campaignId, async (list) => {
    allMaps = list;
    if (isDm) {
      mapWindows.sync(list);
      const names = list.map(m => `${m.id}:${m.name}`).join("|");
      if (names !== mapNames) { mapNames = names; if (loadedMapId) buildSidebar(); }
      // The DM comes back to the map they had up last (in this browser)
      if (!loadedMapId && list.length) { let last = null; try { last = localStorage.getItem(`gt_vtt_main_${campaignId}`); } catch { /* blocked */ } loadMap(list.some(m => m.id === last) ? last : list[0].id); }
      else if (loadedMapId && !list.some(m => m.id === loadedMapId)) { loadedMapId = null; currentMap = null; if (list.length) loadMap(list[0].id); }
      else buildToolbar();
      if (!windowsRestored && loadedMapId) { windowsRestored = true; mapWindows.restore(); }
      if (!list.length) showStageMessage("<h3>No maps yet</h3><p>Create one in Map Workshop.</p>");
    } else if (!list.length) {
      showStageMessage("<h3>No maps yet</h3><p>Your DM hasn't built one yet.</p>");
    }
  });

  // Party snapshots fire on any party member's change (HP, inventory, notes...).
  // For players, only a change of *their own* map reloads the VTT.
  let lastCharId = null;
  const unsubParty = db.characters.subscribeCampaignParty(campaignId, (list) => {
    party = list;
    indexCharacters();
    if (isDm) return;
    myCharacter = party.find(c => c.ownerUid === user.uid) || null;
    const key = playableCharacters().map(c => c.id).join(",");
    if (myCharacter?.id !== lastCharId || key !== playableKey) {
      lastCharId = myCharacter?.id || null; playableKey = key;
      if (dockedCharId && !key.split(",").includes(dockedCharId)) dockedCharId = null;
      sheetCharId = null; buildSidebar();
    }
    if (myCharacter?.currentMapId) {
      if (myCharacter.currentMapId !== loadedMapId) loadMap(myCharacter.currentMapId);
    } else {
      if (loadedMapId) {
        unsubTokens?.(); unsubFogs?.(); unsubFogMask?.(); unsubShapes?.(); unsubDim?.();
        loadedMapId = null; currentMap = null; tokens = [];
        canvas.setTokens([]); canvas.setPersistentShapes([]);
        closePopup();
      }
      showStageMessage(myCharacter ? "<h3>Not on a map yet</h3><p>Ask your DM to place you.</p>" : "<h3>No character here yet</h3><p>Join this campaign with a character first.</p>");
    }
  });

  buildToolbar();
  buildSidebar();
  return () => {
    closeMapEditor();
    closeCombatDrawer();
    unsubCampaign();
    unsubMaps(); unsubParty(); unsubNpcs(); unsubCombat(); unsubSync(); unsubHomebrew(); unsubAi();
    unsubTokens?.(); unsubMap?.(); unsubFogs?.(); unsubFogMask?.(); unsubShapes?.(); unsubDim?.(); unsubStages?.(); sheetUnsub?.();
    mapWindows?.dispose();
    document.removeEventListener("keydown", onKey);
    document.removeEventListener("fullscreenchange", onFullscreenChange);
    document.body.classList.remove("vtt-fullscreen-open");
    if (vttFullscreen && document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    canvas.dispose();
  };
}
