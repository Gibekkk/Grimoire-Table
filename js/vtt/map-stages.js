// Map stages: other pictures of the same map ("before the flood", "bridge collapsed",
// "night"), so the DM can change how a place looks without touching its tokens, fog,
// grid or size. Each stage's picture lives in maps/{mapId}/stages (DM only, so players
// can't see what's coming). Showing a stage copies its picture onto the map doc, which
// is all the VTT ever draws, so nothing else needs to know stages exist.
//
// A stage picture with a different size is stretched to the map's size; tokens stay on
// their squares either way.
import { db } from "../db.js";
import { h, toast, escapeHtml } from "../util.js";
import { compressImageToBase64, IMAGE_PRESETS } from "../image-utils.js";
import { loadImageCached } from "./vtt-canvas.js";
import { confirmDialog, promptDialog, openDialog } from "../dialogs.js";

// Compressed picture plus its real size (the compressor reports 0 when it hits its last resort)
export async function preparePicture(file) {
  const result = await compressImageToBase64(file, IMAGE_PRESETS.mapBackground);
  if (result.width && result.height) return result;
  const img = await loadImageCached(result.dataUrl);
  return { ...result, width: img?.naturalWidth || 1200, height: img?.naturalHeight || 800 };
}

// Put a stage's picture on the map for everyone
export function showStage(campaignId, mapId, stage) {
  return db.maps.update(campaignId, mapId, { backgroundBase64: stage.backgroundBase64 || null, activeStageId: stage.id });
}

const nextOrder = (stages) => stages.reduce((m, s) => Math.max(m, s.order ?? 0), 0) + 1;

// Picks a picture, asks for a name, and adds it as a stage. The first time, the map's
// current picture becomes stage 1 so the DM can always switch back to it.
export async function addStageFromFile(campaignId, map, stages, file) {
  if (!map.backgroundBase64) { toast("Give the map a picture first; stages are other versions of it", "error"); return null; }
  let pic;
  try { pic = await preparePicture(file); } catch (err) { console.error(err); toast("Couldn't read that image", "error"); return null; }
  const fresh = !stages.length;
  const r = await openDialog({
    title: "New stage",
    message: "Another look for this map. Tokens, fog and the grid stay as they are when you switch.",
    okLabel: "Add stage",
    fields: [
      { name: "name", label: "Stage name", value: `Stage ${stages.length + (fresh ? 2 : 1)}`, placeholder: "e.g. Bridge collapsed" },
      { name: "show", type: "checks", options: [["show", "Show it to the players now"]], value: [] }
    ]
  });
  if (!r) return null;
  const name = r.name.trim() || `Stage ${stages.length + (fresh ? 2 : 1)}`;
  const mw = map.widthPx || pic.width, mh = map.heightPx || pic.height;
  if (Math.abs(pic.width / pic.height - mw / mh) > 0.03) {
    toast("That picture's shape differs from the map's, so it will be stretched to fit");
  }
  try {
    let order = nextOrder(stages);
    let activeStageId = map.activeStageId || null;
    if (fresh) {
      activeStageId = await db.mapStages.add(campaignId, map.id, { name: "Stage 1", backgroundBase64: map.backgroundBase64, order: 1 });
      order = 2;
    }
    const id = await db.mapStages.add(campaignId, map.id, { name, backgroundBase64: pic.dataUrl, order });
    const patch = { stageCount: stages.length + (fresh ? 2 : 1), activeStageId };
    if (r.show.includes("show")) Object.assign(patch, { activeStageId: id, backgroundBase64: pic.dataUrl });
    await db.maps.update(campaignId, map.id, patch);
    toast(r.show.includes("show") ? `Showing "${name}"` : `Stage "${name}" added`);
    return id;
  } catch (err) {
    console.error(err);
    toast("Couldn't save that stage", "error");
    return null;
  }
}

// The stage list, for the map editor (VTT panel and Map Workshop dialog).
// getMap() returns the latest map doc; call refresh(map) when it changes.
export function renderStagesSection(host, { campaignId, getMap }) {
  const mapId = getMap().id;
  let stages = [];
  host.classList.add("map-stages");
  const list = h("div", { class: "map-stages-list" });
  const file = h("input", { type: "file", accept: "image/*", style: "display:none;" });
  const add = h("button", { class: "btn sm", type: "button" }, "+ Add stage…");
  const hint = h("p", { class: "hint" });
  host.appendChild(list);
  host.appendChild(file);
  host.appendChild(add);
  host.appendChild(hint);

  let pendingReplace = null; // stage whose picture the file picker is replacing
  add.addEventListener("click", () => { pendingReplace = null; file.click(); });
  file.addEventListener("change", async () => {
    const f = file.files?.[0];
    file.value = "";
    if (!f) return;
    const target = pendingReplace;
    pendingReplace = null;
    if (!target) { add.disabled = true; await addStageFromFile(campaignId, getMap(), stages, f); add.disabled = false; return; }
    try {
      const pic = await preparePicture(f);
      await db.mapStages.update(campaignId, mapId, target.id, { backgroundBase64: pic.dataUrl });
      if (getMap().activeStageId === target.id) await db.maps.update(campaignId, mapId, { backgroundBase64: pic.dataUrl });
      toast(`Picture of "${target.name}" replaced`);
    } catch (err) { console.error(err); toast("Couldn't save that picture", "error"); }
  });

  async function rename(st) {
    const v = await promptDialog("Stage name", st.name || "", { title: "Rename stage", okLabel: "Rename" });
    if (v == null || !v.trim() || v.trim() === st.name) return;
    db.mapStages.update(campaignId, mapId, st.id, { name: v.trim() });
  }
  async function move(st, dir) {
    const i = stages.indexOf(st), j = i + dir;
    if (j < 0 || j >= stages.length) return;
    const other = stages[j];
    const a = st.order ?? i, b = other.order ?? j;
    await Promise.all([
      db.mapStages.update(campaignId, mapId, st.id, { order: b === a ? a + dir : b }),
      db.mapStages.update(campaignId, mapId, other.id, { order: a })
    ]);
  }
  async function remove(st) {
    const map = getMap();
    const active = map.activeStageId === st.id;
    if (active && stages.length > 1) { toast("That stage is showing; show another one before deleting it", "error"); return; }
    const msg = active ? "The map keeps this picture; it just won't be a stage any more." : "Its picture is deleted. The map and its tokens aren't affected.";
    if (!await confirmDialog(msg, { title: `Delete stage "${st.name}"?`, okLabel: "Delete", danger: true })) return;
    const left = stages.filter(x => x.id !== st.id).length; // counted before the list updates
    await db.mapStages.remove(campaignId, mapId, st.id);
    const patch = { stageCount: left };
    if (active) patch.activeStageId = null;
    db.maps.update(campaignId, mapId, patch);
  }

  function draw() {
    const map = getMap();
    list.innerHTML = "";
    stages.forEach((st, i) => {
      const active = map.activeStageId === st.id;
      const row = h("div", { class: `map-stage${active ? " active" : ""}` });
      const thumb = h("button", { class: "map-stage-thumb", type: "button", title: active ? "Showing now" : "Show this stage to everyone" });
      thumb.innerHTML = st.backgroundBase64 ? `<img src="${escapeHtml(st.backgroundBase64)}" alt="">` : `<span class="meta">None</span>`;
      const info = h("div", { class: "map-stage-info" });
      const top = h("div", { class: "map-stage-top" });
      top.appendChild(h("div", { class: "map-stage-name", title: st.name || "" }, `${i + 1}. ${escapeHtml(st.name || "Stage")}`));
      info.appendChild(top);
      const btns = h("div", { class: "map-stage-btns" });
      const show = h("button", { class: `btn sm ${active ? "ghost" : "primary"}`, type: "button", disabled: active ? "disabled" : null }, active ? "Showing" : "Show");
      const doShow = () => { if (!active) showStage(campaignId, mapId, st).then(() => toast(`Showing "${st.name}"`)).catch(err => { console.error(err); toast("Couldn't switch stage", "error"); }); };
      show.addEventListener("click", doShow);
      thumb.addEventListener("click", doShow);
      const mk = (label, title, fn, cls = "icon-btn") => { const b = h("button", { class: cls, type: "button", title }, label); b.addEventListener("click", fn); btns.appendChild(b); return b; };
      top.appendChild(show);
      mk("✎", "Rename", () => rename(st));
      mk("\u{1F5BC}", "Replace this stage's picture", () => { pendingReplace = st; file.click(); });
      const up = mk("↑", "Move up", () => move(st, -1)); if (i === 0) up.disabled = true;
      const dn = mk("↓", "Move down", () => move(st, 1)); if (i === stages.length - 1) dn.disabled = true;
      mk("✕", "Delete stage", () => remove(st));
      info.appendChild(btns);
      row.appendChild(thumb); row.appendChild(info);
      list.appendChild(row);
    });
    add.disabled = !map.backgroundBase64;
    hint.textContent = !map.backgroundBase64
      ? "Add a picture first. Stages are other versions of it."
      : stages.length
        ? "Showing a stage swaps the picture for everyone. Tokens, fog, grid and size stay. Players never see the stages you haven't shown."
        : "Add another picture of this place (flooded, on fire, at night). The current picture becomes stage 1, so you can switch back to it.";
  }

  const unsub = db.mapStages.subscribe(campaignId, mapId, (list) => { stages = list; draw(); });
  draw();
  return { refresh: draw, get stages() { return stages; }, dispose: () => unsub() };
}
