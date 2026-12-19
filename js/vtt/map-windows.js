// Map windows (DM): other maps open as floating windows over the main map, each a live
// view of its own map (picture, tokens, fog, dim light, shapes), so the DM can keep an eye
// on and move tokens in several places without switching maps. Windows can be dragged by
// their title bar, resized from the corner, minimised, swapped with the main map, and
// they come back where they were next time (remembered per campaign, in this browser).
import { db } from "../db.js";
import { h, escapeHtml } from "../util.js";
import { VttCanvas, loadImageCached } from "./vtt-canvas.js";

const MAX_WINDOWS = 4;
const MIN_W = 260, MIN_H = 180;

// deps: { host, campaignId, uid, mapName(id), mainMapId(), decorate(t, tokens), canMove(t),
//         onTokenMoved(mapId, canvas, token, x, y, followers), onTokenMenu(mapId, token, sx, sy, mapTokens, selection),
//         onMakeMain(mapId), onTooMany() }
export function createMapWindows(deps) {
  const { host, campaignId } = deps;
  const key = `gt_vtt_windows_${campaignId}`;
  const wins = new Map(); // mapId -> window

  function save() {
    const list = [...wins.values()].map(w => ({ mapId: w.mapId, x: w.x, y: w.y, w: w.w, h: w.h, min: w.min }));
    try { localStorage.setItem(key, JSON.stringify(list)); } catch { /* storage blocked */ }
  }

  function clamp(w) {
    const W = host.clientWidth || 800, H = host.clientHeight || 600;
    w.w = Math.max(MIN_W, Math.min(w.w, W));
    w.h = Math.max(MIN_H, Math.min(w.h, H));
    w.x = Math.max(0, Math.min(w.x, W - 120));
    w.y = Math.max(0, Math.min(w.y, H - 36));
  }
  function place(w) {
    clamp(w);
    Object.assign(w.el.style, { left: `${w.x}px`, top: `${w.y}px`, width: `${w.w}px`, height: w.min ? "" : `${w.h}px` });
    w.el.classList.toggle("minimised", !!w.min);
  }
  // The window last touched sits on top (all stay under the creature panel and menus)
  function focus(w) {
    wins.forEach(o => o.el.classList.toggle("focused", o === w));
    w.el.classList.add("focused");
  }

  function open(mapId, geom = null) {
    if (wins.has(mapId)) { const w = wins.get(mapId); if (w.min) { w.min = false; place(w); } focus(w); return w; }
    if (mapId === deps.mainMapId()) { deps.onIsMain?.(); return null; }
    if (wins.size >= MAX_WINDOWS) { deps.onTooMany?.(MAX_WINDOWS); return null; }
    const n = wins.size;
    const w = {
      mapId, tokens: [], map: null,
      x: geom?.x ?? 24 + n * 28, y: geom?.y ?? 24 + n * 28,
      w: geom?.w ?? Math.round((host.clientWidth || 900) * 0.42), h: geom?.h ?? Math.round((host.clientHeight || 600) * 0.48),
      min: !!geom?.min
    };
    w.el = h("div", { class: "vtt-window", role: "dialog", "aria-label": `Map window: ${deps.mapName(mapId)}` });
    const head = h("div", { class: "vtt-window-head" });
    w.titleEl = h("span", { class: "vtt-window-title" }, escapeHtml(deps.mapName(mapId)));
    head.appendChild(w.titleEl);
    const btn = (label, title, fn) => { const b = h("button", { class: "icon-btn", type: "button", title }, label); b.addEventListener("click", (e) => { e.stopPropagation(); fn(); }); head.appendChild(b); return b; };
    btn("⇄", "Make this the main map (the main map takes this window)", () => deps.onMakeMain(mapId));
    btn("⤢", "Fit the map to the window", () => w.canvas._fitToView());
    w.minBtn = btn("–", "Minimise", () => { w.min = !w.min; place(w); save(); });
    btn("✕", "Close window", () => close(mapId));
    const body = h("div", { class: "vtt-window-body" });
    w.el.appendChild(head); w.el.appendChild(body);
    host.appendChild(w.el);
    place(w); focus(w);

    w.el.addEventListener("pointerdown", () => focus(w), true);
    head.addEventListener("dblclick", () => { w.min = !w.min; place(w); save(); });
    // Drag by the title bar
    head.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || e.target.closest("button")) return;
      e.preventDefault();
      const sx = e.clientX, sy = e.clientY, ox = w.x, oy = w.y;
      head.setPointerCapture(e.pointerId);
      const move = (ev) => { w.x = ox + ev.clientX - sx; w.y = oy + ev.clientY - sy; place(w); };
      const up = () => { head.removeEventListener("pointermove", move); head.removeEventListener("pointerup", up); head.removeEventListener("pointercancel", up); save(); };
      head.addEventListener("pointermove", move);
      head.addEventListener("pointerup", up);
      head.addEventListener("pointercancel", up);
    });
    // Resized from the corner (CSS resize): remember the size
    let sizeTimer = null;
    w.ro = new ResizeObserver(() => {
      if (w.min) return;
      const r = w.el.getBoundingClientRect();
      if (Math.abs(r.width - w.w) < 1 && Math.abs(r.height - w.h) < 1) return;
      w.w = Math.round(r.width); w.h = Math.round(r.height);
      clearTimeout(sizeTimer); sizeTimer = setTimeout(save, 300);
    });
    w.ro.observe(w.el);

    w.canvas = new VttCanvas(body, {
      // Grapples are run from the main map, where their follow rules live
      canMoveToken: (t) => deps.canMove(t) && !t.grappledBy && !Object.keys(t.grappleOffsets || {}).length,
      onTokenMoved: (t, x, y, followers) => deps.onTokenMoved(mapId, w.canvas, t, x, y, followers),
      onTokenContextMenu: (t, sx, sy) => deps.onTokenMenu(mapId, w.tokens.find(x => x.id === t.id) || t, sx, sy, w.tokens,
        w.canvas.selectedTokens.map(s => w.tokens.find(x => x.id === s.id)).filter(Boolean)),
      isDm: true, currentUid: deps.uid
    });
    w.canvas.setViewKey(`win:${campaignId}:${mapId}`);
    let shownBg, docShapes = [], legacyShapes = [], fogDoc, fogKey = null;
    const drawShapes = () => {
      const ids = new Set(docShapes.map(sh => sh.id));
      w.canvas.setPersistentShapes([...docShapes, ...legacyShapes.filter(sh => !ids.has(sh.id))]);
    };
    // Only when the fog itself changed (other map-doc updates mustn't reset it)
    const drawFog = () => {
      if (fogDoc === undefined) return;
      const dataUrl = fogDoc?.dataUrl || null;
      const legacy = dataUrl ? [] : w.map?.fogs || [];
      const k = (dataUrl || "") + "|" + (legacy.length ? JSON.stringify(legacy) : "");
      if (k === fogKey) return;
      fogKey = k;
      w.canvas.setFogMask(dataUrl, legacy);
    };
    w.unsubs = [
      db.maps.subscribe(campaignId, mapId, (m) => {
        if (!m) { close(mapId); return; }
        w.map = m;
        w.titleEl.textContent = m.name || "Map";
        w.canvas.setMapSize(m.widthPx, m.heightPx);
        w.canvas.setGridPx(m.gridPx);
        w.canvas.setDimStrength(m.dimStrength ?? 0.35);
        legacyShapes = m.persistentShapes || [];
        drawShapes(); drawFog();
        const bg = m.backgroundBase64 || null;
        if (bg !== shownBg) {
          shownBg = bg;
          if (!bg) w.canvas.setBackgroundImage(null);
          else loadImageCached(bg).then(img => { if (shownBg === bg && img) w.canvas.setBackgroundImage(img); });
        }
      }),
      db.tokens.subscribe(campaignId, mapId, (list) => { w.tokens = list; redraw(w); }),
      db.shapes.subscribe(campaignId, mapId, (list) => { docShapes = list; drawShapes(); }),
      db.fogMask.subscribe(campaignId, mapId, (doc) => { fogDoc = doc; drawFog(); }),
      db.dimMask.subscribe(campaignId, mapId, (doc) => w.canvas.setDimMask(doc?.dataUrl || null))
    ];
    wins.set(mapId, w);
    save();
    return w;
  }

  function redraw(w) { w.canvas.setTokens(w.tokens.map(t => deps.decorate(t, w.tokens))); }

  function close(mapId) {
    const w = wins.get(mapId);
    if (!w) return;
    wins.delete(mapId);
    w.unsubs.forEach(u => u());
    w.ro.disconnect();
    w.canvas.dispose();
    w.el.remove();
    save();
  }

  return {
    open, close,
    has: (mapId) => wins.has(mapId),
    clearSelection: (mapId) => wins.get(mapId)?.canvas.setSelection([]),
    get count() { return wins.size; },
    geometry: (mapId) => { const w = wins.get(mapId); return w ? { x: w.x, y: w.y, w: w.w, h: w.h, min: w.min } : null; },
    // Combat turn, conditions or characters changed: redraw every window's tokens
    refresh() { wins.forEach(redraw); },
    // Maps renamed or deleted
    sync(maps) {
      const ids = new Set(maps.map(m => m.id));
      [...wins.keys()].forEach(id => { if (!ids.has(id)) close(id); });
    },
    // The host was resized (sidebar toggled, fullscreen): keep every window inside it
    fit() { wins.forEach(place); },
    restore() {
      let list = [];
      try { list = JSON.parse(localStorage.getItem(key) || "[]"); } catch { /* none */ }
      list.forEach(g => open(g.mapId, g));
    },
    dispose() { [...wins.keys()].forEach(id => { const w = wins.get(id); wins.delete(id); w.unsubs.forEach(u => u()); w.ro.disconnect(); w.canvas.dispose(); w.el.remove(); }); }
  };
}
