// A lightweight 2D-canvas tabletop: background image + 5ft grid + draggable
// tokens + a ruler + persistent AoE shapes + fog of war. Built on the browser's
// native Canvas API (no game-engine dependency) to stay consistent with the rest
// of this project's "plain JS modules" approach.
//
// Coordinate spaces:
//   screen  — raw pointer event coordinates relative to the canvas element
//   world   — unzoomed pixels within the map image (screen = world*zoom + pan)
//   grid    — world / gridPx, so token position is resolution-independent
//
// Everything is drawn inside a single ctx.translate/scale so grid lines and
// tokens don't need per-shape zoom math — only pointer hit-testing does.
//
// Mouse: left button selects/drags tokens and shapes (or uses the active tool),
// right button drags to pan — a right click that doesn't move opens the context
// action instead (token menu, remove shape, reset ruler). In Select, dragging on
// empty map draws a selection box; with Shift held nothing moves: Shift+drag boxes more
// tokens into the selection (even starting on one) and Shift+click toggles one; dragging
// any selected token moves the whole selection. With Snap on (the default) tokens
// snap to whole squares (half squares for Tiny) and shapes snap unless Alt is held.
// Tokens can be moved off the map (negative squares). A selected square or cone
// shows a round handle to rotate it.
//
// Stacking: tokens are drawn by layer (scenery under creatures; Bring to front / Send
// to back set it), then larger under smaller, then the most recently moved on top —
// so a character dropped onto a big creature stands on top of it. Clicking a spot
// with several tokens asks which one you mean; the one picked is what a drag there moves.
//
// Fog of war is a single offscreen bitmap mask (one layer): the Draw Fog brush
// paints into it, the Erase Fog brush clears pixels out of it, so overlapping
// strokes merge into one shape and erasing removes only what the brush touches.
// The mask is exported as a PNG data URL for persistence.
//
// Dim light is a second mask of the same kind ("Dim" brush): areas the players can
// still see, but darkened and blurred, for distance or poor lighting. Painting dim
// over fog turns that darkness into dim; Reveal clears both.
//
// Performance: rendering is event-driven via a dirty flag rather than a
// continuous rAF loop. The canvas only redraws when something changes. Decoded
// images, round token sprites, the fog mask of each visited map and each map's
// pan/zoom are cached in memory (module level, so they survive panel remounts and
// map switches) — a re-render never re-decodes a base64 image.
//
// Fog first: when a map loads, players see the whole map covered by fog until its
// saved mask has been decoded and applied, so a reload / map switch / snapshot
// never flashes what's underneath. A new mask replaces the old one only once it's
// fully decoded.
//
// Creature tokens may carry a `_st` decoration from the VTT panel (conditions,
// HP fraction, hidden/invisible/dead, current turn, and `follow` for a grappled
// creature). A follower is drawn at its grappler's position plus an offset, so
// it moves with the grappler on every client before any write lands.

import { ringOffset } from "./creatures.js";

const FEET_PER_GRID = 5;
const FOG_MASK_PX_PER_GRID = 16; // mask resolution — fog edges are smoothed when scaled up
const FOG_MASK_MAX_DIM = 2048;
const DRAG_THRESHOLD_PX = 4;     // pointer travel below this counts as a click, not a drag
const DEFAULT_MAP_SIZE = { w: 1200, h: 800 };
const PENDING_MOVE_TTL_MS = 8000;  // keep showing a local move this long while the server catches up

// ---- Shared caches ----
// Base64 data URLs can be hundreds of KB; hashing the whole string on every Map
// lookup (per token, per frame) is itself a cost, so key by length + head + tail.
export function imageKey(src) {
  if (!src) return null;
  return src.length < 256 ? src : `${src.length}:${src.slice(0, 48)}:${src.slice(-96)}`;
}
const IMAGE_CACHE_MAX = 300;
const imageCache = new Map(); // key -> { img, ready, waiters: Set<fn> }
function cachedImage(src, onReady) {
  const key = imageKey(src);
  if (!key) return null;
  let entry = imageCache.get(key);
  if (entry) {
    imageCache.delete(key); imageCache.set(key, entry); // LRU bump
    if (!entry.ready && onReady) entry.waiters.add(onReady);
    return entry;
  }
  const img = new Image();
  entry = { img, ready: false, waiters: new Set(onReady ? [onReady] : []) };
  img.decoding = "async";
  img.onload = () => {
    entry.ready = true;
    entry.waiters.forEach(fn => fn(img)); entry.waiters.clear();
  };
  img.onerror = () => { entry.failed = true; entry.waiters.clear(); };
  img.src = src;
  imageCache.set(key, entry);
  if (imageCache.size > IMAGE_CACHE_MAX) imageCache.delete(imageCache.keys().next().value);
  return entry;
}
// Resolves with a decoded <img> (shared with the token cache), or null on failure.
export function loadImageCached(src) {
  return new Promise((resolve) => {
    if (!src) { resolve(null); return; }
    const entry = cachedImage(src, (img) => resolve(img));
    if (entry.ready) resolve(entry.img);
    else if (entry.failed) resolve(null);
    else entry.img.addEventListener("error", () => resolve(null), { once: true });
  });
}
const spriteCache = new Map();     // round token sprites, keyed by image + kind + pixel size
const SPRITE_CACHE_MAX = 400;
const fogCache = new Map();        // viewKey -> { dataUrl, canvas } last mask seen per map
const viewCache = new Map();       // viewKey -> { pan, zoom } so returning to a map keeps your view

export class VttCanvas {
  constructor(container, opts) {
    this.container = container;
    this.opts = opts;
    this.pan = { x: 0, y: 0 };
    this.zoom = 1;
    this.tokens = [];
    this.bgImage = null;
    this.tool = "select";
    this.drag = null;
    this.ruler = null;
    this.shape = null;
    this._images = new Map();

    // --- Selection ---
    this.selectedShape = null;
    this.selectedIds = new Set();  // selected token ids (multi-select)
    this.marquee = null;           // { a, b } world points of the selection box being drawn
    this.snap = true;              // tokens (and new shapes) snap to the grid; shapes: Alt places freely

    // --- Fog of war (single bitmap mask) ---
    this.fogBrushSize = 3; // brush diameter in grid squares
    this.fogBrushMin = 1;
    this.fogBrushMax = 15;
    this.fogMask = null;
    this.fogMaskCtx = null;
    this._fogMaskSrc = null;     // data URL currently shown in the mask (skips re-applying our own save)
    this._pendingFog = null;     // remote fog update that arrived mid-stroke
    this._fogLoadToken = 0;
    this._dimLoadToken = 0;
    this.dimStrength = 0.35; // 0.1 (barely shaded) to 0.9 (nearly dark); set per map by the DM
    this._hoverWorld = null;

    // --- Default grid size (set by map load, but defaults to 5ft grid) ---
    this.gridPx = 70;
    this.mapSize = null;
    this._isDm = !!opts.isDm;

    // --- Persistent AoE shapes (like tokens, stay until removed) ---
    this.persistentShapes = [];

    // --- Sync / cache state ---
    this._viewKey = null;          // usually the map id; scopes the fog + view caches
    this._fogReady = true;         // false while a map's fog is loading (players see full fog)
    this._pendingMoves = new Map(); // tokenId -> { x, y, until } optimistic local moves
    this._hasSavedView = false;

    // --- Performance: dirty flag (event-driven rendering) ---
    this._dirty = true;
    this._raf = null;

    this.canvas = document.createElement("canvas");
    this.canvas.style.touchAction = "none";
    this.container.appendChild(this.canvas);
    this.ctx = this.canvas.getContext("2d");

    this._resize = this._resize.bind(this);
    this._onPointerDown = this._onPointerDown.bind(this);
    this._onPointerMove = this._onPointerMove.bind(this);
    this._onPointerUp = this._onPointerUp.bind(this);
    this._onWheel = this._onWheel.bind(this);
    this._onContextMenu = this._onContextMenu.bind(this);
    this._onPointerLeave = this._onPointerLeave.bind(this);

    this._resizeObserver = new ResizeObserver(this._resize);
    this._resizeObserver.observe(this.container);
    this._resize();

    this.canvas.addEventListener("pointerdown", this._onPointerDown);
    window.addEventListener("pointermove", this._onPointerMove);
    window.addEventListener("pointerup", this._onPointerUp);
    this.canvas.addEventListener("pointerleave", this._onPointerLeave);
    this.canvas.addEventListener("wheel", this._onWheel, { passive: false });
    this.canvas.addEventListener("contextmenu", this._onContextMenu);

    this._ensureFogMask();

    // Start event-driven render loop
    this._markDirty();
  }

  // Tell the canvas it needs to redraw. Always schedules — never skips.
  // Multiple calls before the frame fires are coalesced into one draw.
  _markDirty() {
    if (this._raf) return; // already scheduled this frame
    this._raf = requestAnimationFrame(() => {
      this._raf = null;
      this._draw();
    });
  }

  _resize() {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    this.canvas.width = w * dpr;
    this.canvas.height = h * dpr;
    this.canvas.style.width = w + "px";
    this.canvas.style.height = h + "px";
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this._markDirty();
  }

  setBackground(base64) {
    if (!base64) { this.setBackgroundImage(null); return; }
    loadImageCached(base64).then(img => { if (img) this.setBackgroundImage(img); });
  }

  setBackgroundImage(img) {
    const changed = this.bgImage !== (img || null);
    this.bgImage = img || null;
    this._ensureFogMask();
    if (img && changed && !this._hasSavedView) { this._fitToView(); this._hasSavedView = true; }
    this._markDirty();
  }

  // Scope fog/view caches to a map. Restores that map's last pan/zoom and shows its
  // last known fog instantly; players get full fog until the live mask is applied.
  setViewKey(key) {
    if (this._viewKey) viewCache.set(this._viewKey, { pan: { ...this.pan }, zoom: this.zoom });
    this._viewKey = key || null;
    const saved = key ? viewCache.get(key) : null;
    this._hasSavedView = !!saved;
    if (saved) { this.pan = { ...saved.pan }; this.zoom = saved.zoom; }
    this._pendingMoves.clear();
    this.selectedShape = null;
    const cachedFog = key ? fogCache.get(key) : null;
    this._ensureFogMask();
    this.fogMaskCtx.clearRect(0, 0, this.fogMask.width, this.fogMask.height);
    this._fogLoadToken++;
    if (cachedFog) {
      this.fogMaskCtx.drawImage(cachedFog.canvas, 0, 0, this.fogMask.width, this.fogMask.height);
      this._fogMaskSrc = cachedFog.dataUrl;
      this._fogReady = true;
    } else {
      this._fogMaskSrc = undefined;
      this._fogReady = false;
    }
    this._markDirty();
  }

  // Incoming token list from the server. Local drag previews and recent moves that
  // the server hasn't confirmed yet are kept, so a slow round trip (or a snapshot
  // for a different token) never snaps a token back to its old square.
  setTokens(tokens) {
    const dragging = this.drag?.type === "token" ? this.drag.token : null;
    const now = Date.now();
    const next = (tokens || []).map(t => {
      const p = this._pendingMoves.get(t.id);
      let out = t;
      if (p) {
        if ((t.x === p.x && t.y === p.y) || now > p.until) this._pendingMoves.delete(t.id);
        else out = { ...t, x: p.x, y: p.y };
      }
      if (dragging && dragging.id === t.id) {
        out = { ...out, _previewX: dragging._previewX, _previewY: dragging._previewY };
        // A grappled token being repositioned keeps the angle it's being dragged to
        if (out._st?.follow && dragging._st?.follow) out._st = { ...out._st, follow: dragging._st.follow };
        this.drag.token = out;
      }
      return out;
    });
    this.tokens = next;
    this._byId = new Map(next.map(t => [t.id, t]));
    this.selectedIds.forEach(id => { if (!this._byId.has(id)) this.selectedIds.delete(id); });
    this._sortTokens();
    this._markDirty();
  }

  // Bottom to top: layer (scenery -1, creatures 0, explicit front/back), larger under
  // smaller, then by z (bumped when a token is dropped) so the last one moved is on top.
  _sortTokens() {
    const layer = (t) => t.layer ?? (t.kind === "component" ? -1 : 0);
    const area = (t) => (t.w || 1) * (t.h || 1);
    this._drawOrder = [...this.tokens].sort((a, b) => layer(a) - layer(b) || area(b) - area(a) || (a.z || 0) - (b.z || 0));
  }

  setSnap(on) { this.snap = !!on; this._markDirty?.(); }
  setSelection(ids) { this.selectedIds = new Set(ids); this._markDirty(); this.opts.onSelectionChanged?.([...this.selectedIds]); }
  get selectedTokens() { return this.tokens.filter(t => this.selectedIds.has(t.id)); }

  // Grid position for a token: whole squares (half squares for Tiny) while snapping,
  // else quarter squares. Positions can go below 0: tokens may stand off the map.
  _snapPos(t, x, y) {
    if (!this.snap) return { x: Math.round(x * 4) / 4, y: Math.round(y * 4) / 4 };
    const step = (t.w || 1) < 1 ? 0.5 : 1;
    return { x: Math.round(x / step) * step, y: Math.round(y / step) * step };
  }
  // Shapes snap their anchor to grid intersections
  _snapGrid(v, free) { return this.snap && !free ? Math.round(v) : v; }

  // Rotates the selected square or cone (keyboard [ and ])
  rotateSelectedShape(radians) {
    const sh = this.selectedShape;
    if (!sh || sh.kind === "circle" || !this._canMoveShape(sh)) return false;
    sh.angle = (sh.angle || 0) + radians;
    this._markDirty();
    this.opts.onPersistentShapeMoved?.(sh);
    return true;
  }

  // Grid position a token is drawn at: drag preview, else its grappler's spot + offset, else x/y
  _posOf(t, depth = 0) {
    const f = t._st?.follow;
    if (f && depth < 4) {
      const leader = this._byId?.get(f.id);
      if (leader) { const p = this._posOf(leader, depth + 1); return { x: p.x + f.dx, y: p.y + f.dy }; }
    }
    return { x: t._previewX ?? t.x, y: t._previewY ?? t.y };
  }
  setGridPx(px) { this.gridPx = px || 70; this._ensureFogMask(); this._markDirty(); }
  setMapSize(w, h) {
    this.mapSize = w && h ? { w, h } : null;
    this._ensureFogMask();
    this._markDirty();
  }
  setTool(tool) {
    this.tool = tool;
    this.shape = null;
    this.ruler = null;
    this._updateCursor();
    this._markDirty();
  }

  // --- Fog API ---
  getFogBrushSize() { return this.fogBrushSize; }
  getFogBrushMin() { return this.fogBrushMin; }
  getFogBrushMax() { return this.fogBrushMax; }
  setFogBrushSize(size) {
    this.fogBrushSize = Math.max(this.fogBrushMin, Math.min(this.fogBrushMax, size));
    this._markDirty();
  }
  isDm() { return this._isDm; }

  _isFogTool(tool = this.tool) { return tool === "draw-fog" || tool === "erase-fog" || tool === "draw-dim" || tool === "erase-dim"; }

  // World size the fog mask covers: the background image, else the map's stored size.
  _worldSize() {
    return this.mapSize || (this.bgImage ? { w: this.bgImage.width, h: this.bgImage.height } : DEFAULT_MAP_SIZE);
  }

  // (Re)creates the mask canvas to match the current world size. Existing fog is
  // carried over (stretched) so a late-loading background doesn't wipe it.
  _ensureFogMask() {
    const world = this._worldSize();
    let scale = FOG_MASK_PX_PER_GRID / (this.gridPx || 70);
    scale = Math.min(scale, FOG_MASK_MAX_DIM / Math.max(world.w, world.h));
    const mw = Math.max(1, Math.round(world.w * scale));
    const mh = Math.max(1, Math.round(world.h * scale));
    if (this.fogMask && this.fogMask.width === mw && this.fogMask.height === mh) {
      this._fogScale = scale;
      return;
    }
    const resized = (old) => {
      const c = document.createElement("canvas");
      c.width = mw; c.height = mh;
      if (old) c.getContext("2d").drawImage(old, 0, 0, mw, mh);
      return c;
    };
    this.fogMask = resized(this.fogMask);
    this.fogMaskCtx = this.fogMask.getContext("2d");
    this.dimMask = resized(this.dimMask);
    this.dimMaskCtx = this.dimMask.getContext("2d");
    this._dimDirty = true;
    this._fogScale = scale;
  }

  // ---- Dim light ----
  setDimMask(dataUrl) {
    if (this.drag && this._isFogTool(this.drag.type)) { this._pendingDim = dataUrl; return; }
    if (dataUrl === this._dimSrc) return;
    this._ensureFogMask();
    const token = ++this._dimLoadToken;
    if (!dataUrl) {
      this._dimSrc = null;
      this.dimMaskCtx.clearRect(0, 0, this.dimMask.width, this.dimMask.height);
      this._dimDirty = true; this._markDirty();
      return;
    }
    const img = new Image();
    img.onload = () => {
      if (token !== this._dimLoadToken) return;
      this._ensureFogMask();
      this.dimMaskCtx.clearRect(0, 0, this.dimMask.width, this.dimMask.height);
      this.dimMaskCtx.drawImage(img, 0, 0, this.dimMask.width, this.dimMask.height);
      this._dimSrc = dataUrl;
      this._dimDirty = true; this._markDirty();
    };
    img.src = dataUrl;
  }
  setDimStrength(v) {
    const s = Math.max(0.1, Math.min(0.9, Number(v) || 0.35));
    if (s === this.dimStrength) return;
    this.dimStrength = s;
    this._dimDirty = true; this._markDirty();
  }
  // No pixel read-back to check for an empty mask: reading a canvas back makes the browser
  // keep it in main memory, and every frame then pays to re-upload it for drawing
  exportDimMask() {
    if (!this.dimMask) return null;
    this._dimSrc = this.dimMask.toDataURL("image/png");
    return this._dimSrc;
  }
  clearDim() {
    this._dimLoadToken++;
    this._dimSrc = null;
    this.dimMaskCtx?.clearRect(0, 0, this.dimMask.width, this.dimMask.height);
    this._dimDirty = true; this._markDirty();
  }

  // The darkened, blurred picture players see in dim areas. Built only on a player's client,
  // only when the dim mask, the picture or the strength changes (never per frame or per
  // brush stroke), at a low resolution since it's blurred anyway, then handed to the GPU
  // as an ImageBitmap so redrawing it every frame is cheap.
  _dimUnder(world) {
    const c = this._dimCache;
    if (!this._dimDirty && c && c.bg === this.bgImage && c.w === world.w && c.h === world.h && c.s === this.dimStrength) return c.bitmap || c.canvas;
    const s = this.dimStrength;
    this._dimDirty = false;
    const scale = Math.min(1, 900 / Math.max(world.w, world.h));
    const W = Math.max(1, Math.round(world.w * scale)), H = Math.max(1, Math.round(world.h * scale));
    const canvas = document.createElement("canvas"); canvas.width = W; canvas.height = H;
    const u = canvas.getContext("2d");
    if (this.bgImage) {
      // Strength 0.35 (default) leaves the picture about two thirds as bright, softly blurred
      u.filter = `blur(${Math.max(1, Math.round((2 + 6 * s) * scale))}px) brightness(${(1 - 0.75 * s).toFixed(2)}) saturate(${(1 - 0.5 * s).toFixed(2)})`;
      u.drawImage(this.bgImage, 0, 0, W, H);
      u.filter = "none";
    } else {
      u.fillStyle = `rgba(6,7,14,${(0.6 * s).toFixed(2)})`; u.fillRect(0, 0, W, H);
    }
    u.globalCompositeOperation = "destination-in";
    u.drawImage(this.dimMask, 0, 0, W, H);
    const cache = { canvas, bitmap: null, bg: this.bgImage, w: world.w, h: world.h, s };
    this._dimCache = cache;
    if (typeof createImageBitmap === "function") {
      createImageBitmap(canvas).then(bmp => { if (this._dimCache === cache) { cache.bitmap = bmp; this._markDirty(); } else bmp.close?.(); }).catch(() => {});
    }
    return canvas;
  }

  // Replaces the fog with a saved mask (PNG data URL). Legacy maps stored fog as
  // an array of circles/strokes; when there's no mask yet those are rasterized in.
  setFogMask(dataUrl, legacyFogs = []) {
    if (this.drag && this._isFogTool(this.drag.type)) {
      this._pendingFog = { dataUrl, legacyFogs };
      return;
    }
    if (dataUrl && dataUrl === this._fogMaskSrc) { this._fogReady = true; this._markDirty(); return; }
    this._ensureFogMask();
    const ctx = this.fogMaskCtx;
    const loadToken = ++this._fogLoadToken;
    if (!dataUrl) {
      this._fogMaskSrc = null;
      ctx.clearRect(0, 0, this.fogMask.width, this.fogMask.height);
      this._rasterizeLegacyFogs(legacyFogs);
      this._fogReady = true;
      this._rememberFog(null);
      this._markDirty();
      return;
    }
    // Decode off-screen first; the old mask stays visible until the new one is ready.
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      if (loadToken !== this._fogLoadToken) return; // a newer update superseded this one
      this._ensureFogMask();
      this.fogMaskCtx.clearRect(0, 0, this.fogMask.width, this.fogMask.height);
      this.fogMaskCtx.drawImage(img, 0, 0, this.fogMask.width, this.fogMask.height);
      this._fogMaskSrc = dataUrl;
      this._fogReady = true;
      this._rememberFog(dataUrl);
      this._markDirty();
    };
    img.onerror = () => { if (loadToken === this._fogLoadToken) { this._fogReady = true; this._markDirty(); } };
    img.src = dataUrl;
  }

  // Keep a copy of the current mask for this map so switching back is instant.
  _rememberFog(dataUrl) {
    if (!this._viewKey || !this.fogMask) return;
    const copy = document.createElement("canvas");
    copy.width = this.fogMask.width; copy.height = this.fogMask.height;
    copy.getContext("2d").drawImage(this.fogMask, 0, 0);
    fogCache.set(this._viewKey, { dataUrl, canvas: copy });
    if (fogCache.size > 30) fogCache.delete(fogCache.keys().next().value);
  }

  isFogReady() { return this._fogReady; }

  _rasterizeLegacyFogs(fogs) {
    if (!fogs?.length) return;
    const ctx = this.fogMaskCtx;
    const s = this.gridPx * this._fogScale; // grid units -> mask px
    ctx.save();
    ctx.fillStyle = ctx.strokeStyle = "#000";
    ctx.lineCap = ctx.lineJoin = "round";
    for (const f of fogs) {
      if (f.kind === "stroke") {
        if (!f.points?.length) continue;
        ctx.lineWidth = (f.size || this.fogBrushSize) * s;
        ctx.beginPath();
        ctx.moveTo(f.points[0].x * s, f.points[0].y * s);
        f.points.forEach(p => ctx.lineTo(p.x * s, p.y * s));
        ctx.stroke();
      } else if (f.radius > 0) {
        ctx.beginPath(); ctx.arc(f.x * s, f.y * s, f.radius * s, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.restore();
  }

  clearFog() {
    this._fogLoadToken++;
    this._fogMaskSrc = null;
    this.fogMaskCtx?.clearRect(0, 0, this.fogMask.width, this.fogMask.height);
    this._fogReady = true;
    this._rememberFog(null);
    this._markDirty();
  }

  // Covers the whole map (the DM then reveals what the players should see)
  fillFog() {
    this._ensureFogMask();
    this._fogLoadToken++;
    this._pendingFog = null;
    this.fogMaskCtx.save();
    this.fogMaskCtx.globalCompositeOperation = "source-over";
    this.fogMaskCtx.fillStyle = "#000";
    this.fogMaskCtx.fillRect(0, 0, this.fogMask.width, this.fogMask.height);
    this.fogMaskCtx.restore();
    this._fogReady = true;
    this._markDirty();
  }

  exportFogMask() {
    if (!this.fogMask) return null;
    const dataUrl = this.fogMask.toDataURL("image/png");
    this._fogMaskSrc = dataUrl;
    this._rememberFog(dataUrl);
    return dataUrl;
  }

  // Paints (or erases) one brush segment into the mask, in world coordinates.
  // One brush stroke with the active fog tool
  _brush(from, to) {
    if (this.drag?.type === "draw-dim" || this.tool === "draw-dim" && !this.drag) {
      this._paintFog(from, to, false, this.dimMaskCtx);
      this._paintFog(from, to, true);
      this._dimDirty = true;
    } else if ((this.drag?.type || this.tool) === "erase-fog") {
      this._paintFog(from, to, true);
      this._paintFog(from, to, true, this.dimMaskCtx);
      this._dimDirty = true;
    } else if ((this.drag?.type || this.tool) === "erase-dim") {
      // Reveal dim: only lifts dim light; fog stays
      this._paintFog(from, to, true, this.dimMaskCtx);
      this._dimDirty = true;
    } else {
      this._paintFog(from, to, false);
    }
  }

  _paintFog(from, to, erase, target = this.fogMaskCtx) {
    const ctx = target;
    if (!ctx) return;
    const s = this._fogScale;
    ctx.save();
    ctx.globalCompositeOperation = erase ? "destination-out" : "source-over";
    ctx.fillStyle = ctx.strokeStyle = "#000";
    ctx.lineWidth = this.fogBrushSize * this.gridPx * s;
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.beginPath();
    if (from.x === to.x && from.y === to.y) {
      ctx.arc(to.x * s, to.y * s, ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.moveTo(from.x * s, from.y * s);
      ctx.lineTo(to.x * s, to.y * s);
      ctx.stroke();
    }
    ctx.restore();
    this._markDirty();
  }

  // True when the world point is covered by fog (used to hide fogged tokens from players).
  _isFogged(worldX, worldY) {
    if (!this.fogMaskCtx) return false;
    const mx = Math.floor(worldX * this._fogScale), my = Math.floor(worldY * this._fogScale);
    if (mx < 0 || my < 0 || mx >= this.fogMask.width || my >= this.fogMask.height) return false;
    return this.fogMaskCtx.getImageData(mx, my, 1, 1).data[3] > 127;
  }

  _updateCursor() {
    if (!this.canvas) return;
    if (this.drag?.type === "pan") this.canvas.style.cursor = "grabbing";
    else if (this.drag?.type === "token" || this.drag?.type === "shape-drag" || this.drag?.type === "shape-rotate") this.canvas.style.cursor = "grabbing";
    else if (this._isFogTool()) this.canvas.style.cursor = "none"; // brush outline is drawn instead
    else if (this.tool !== "select") this.canvas.style.cursor = "crosshair";
    else this.canvas.style.cursor = "";
  }

  // --- Persistent shapes API ---
  setPersistentShapes(shapes) { this.persistentShapes = shapes || []; this._markDirty(); }
  addPersistentShape(shape) {
    this.persistentShapes = [...this.persistentShapes, shape];
    this._markDirty();
    this.opts.onPersistentShapeAdded?.(shape);
  }
  removePersistentShape(shape) {
    this.persistentShapes = this.persistentShapes.filter(s => s.id !== shape.id);
    if (this.selectedShape?.id === shape.id) this.selectedShape = null;
    this._markDirty();
    this.opts.onPersistentShapeRemoved?.(shape);
  }

  _fitToView() {
    const world = this._worldSize();
    const { clientWidth: w, clientHeight: h } = this.container;
    this.zoom = Math.min(w / world.w, h / world.h, 1) || 1;
    this.pan = { x: (w - world.w * this.zoom) / 2, y: (h - world.h * this.zoom) / 2 };
    this._markDirty();
  }

  screenToWorld(sx, sy) {
    return { x: (sx - this.pan.x) / this.zoom, y: (sy - this.pan.y) / this.zoom };
  }
  worldToGrid(wx, wy) { return { x: wx / this.gridPx, y: wy / this.gridPx }; }
  gridToWorld(gx, gy) { return { x: gx * this.gridPx, y: gy * this.gridPx }; }

  _eventPos(e) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  // Every token under a point, topmost first
  _tokensAt(worldX, worldY) {
    // Players can't pick (or discover) tokens hidden under fog
    if (!this._isDm && this._isFogged(worldX, worldY)) return [];
    const out = [];
    const order = this._drawOrder || this.tokens;
    for (let i = order.length - 1; i >= 0; i--) {
      const t = order[i];
      const p = this._posOf(t);
      const tw = this.gridToWorld(p.x, p.y);
      const size = this.gridToWorld(t.w || 1, t.h || 1);
      if (worldX >= tw.x && worldX <= tw.x + size.x && worldY >= tw.y && worldY <= tw.y + size.y) out.push(t);
    }
    return out;
  }
  _tokenAt(worldX, worldY) { return this._tokensAt(worldX, worldY)[0] || null; }

  // The token a press picks: the selected one if it's in the stack (picked from the
  // stack list), else a token you can move over one stacked above it that you can't
  _pickToken(world) {
    const here = this._tokensAt(world.x, world.y);
    if (!here.length) return null;
    const chosen = here.find(t => this.selectedIds.has(t.id) && this.opts.canMoveToken(t));
    if (chosen) return chosen;
    const movable = here.filter(t => this.opts.canMoveToken(t));
    return (movable.length ? movable : here)[0];
  }

  // A click (not a drag) on a token: with several tokens on that spot, ask which one
  _clickToken(token, e) {
    const p = this._eventPos(e);
    const world = this.screenToWorld(p.x, p.y);
    const here = this._tokensAt(world.x, world.y);
    if (here.length > 1 && this.opts.onStackClicked) this.opts.onStackClicked(here, e.clientX, e.clientY);
    else this.opts.onTokenClicked?.(token);
  }

  _shapeAt(worldX, worldY) {
    // Search in reverse so the topmost shape is selected first
    for (let i = this.persistentShapes.length - 1; i >= 0; i--) {
      const s = this.persistentShapes[i];
      if (this._pointInShape(worldX, worldY, s)) return s;
    }
    return null;
  }

  // --- Pointer handlers ---

  _onPointerDown(e) {
    const { x: sx, y: sy } = this._eventPos(e);
    const world = this.screenToWorld(sx, sy);

    // Right (or middle) button: drag to pan; a click without movement becomes a context action
    if (e.button === 2 || e.button === 1) {
      this.drag = { type: "pan", button: e.button, startScreen: { x: sx, y: sy }, startPan: { ...this.pan }, moved: false };
      return;
    }
    if (e.button !== 0) return;

    if (this.tool === "select") {
      // Shift never moves anything: Shift+drag draws a selection box (even starting on a
      // token) that adds to the selection, so several areas can be gathered one after
      // another; Shift+click adds or removes the token under the pointer.
      if (e.shiftKey && e.pointerType !== "touch") {
        const under = this._pickToken(world);
        this.drag = { type: "marquee", startWorld: world, startScreen: { x: sx, y: sy }, add: true, moved: false,
          toggle: under && this.opts.canMoveToken(under) ? under.id : null };
        this._markDirty();
        return;
      }
      // The rotate handle of the selected shape comes first: it can sit over a token
      const sel = this.selectedShape;
      const hd = sel && this._canMoveShape(sel) ? this._rotateHandle(sel) : null;
      if (hd && Math.hypot(world.x - hd.x, world.y - hd.y) <= 11 / this.zoom) {
        this.drag = { type: "shape-rotate", shape: sel, pivot: hd.pivot, startScreen: { x: sx, y: sy }, moved: false };
        return;
      }
      const token = this._pickToken(world);
      if (token) {
        this.selectedShape = null;
        if (!this.opts.canMoveToken(token)) {
          this.drag = { type: "click", token, startScreen: { x: sx, y: sy }, moved: false };
          this._markDirty();
          return;
        }
        if (!this.selectedIds.has(token.id)) this.setSelection([token.id]);
        // Remember where inside the token it was grabbed so it doesn't snap its corner to the pointer
        const at = this._posOf(token);
        const tw = this.gridToWorld(at.x, at.y);
        // Other selected tokens move with it (not ones that follow a grappler)
        const group = token._st?.follow ? [] : this.selectedTokens
          .filter(t => t.id !== token.id && !t._st?.follow && this.opts.canMoveToken(t))
          .map(t => ({ id: t.id, x: t.x, y: t.y }));
        this.drag = {
          type: "token", token, group, origin: { x: at.x, y: at.y }, startScreen: { x: sx, y: sy }, moved: false,
          grabOffset: { x: world.x - tw.x, y: world.y - tw.y }
        };
        this._markDirty();
        return;
      }
      const shape = this._shapeAt(world.x, world.y);
      if (shape && this._canMoveShape(shape)) {
        this.selectedShape = shape;
        this.setSelection([]);
        const origGrid = shape.kind === "cone" ? { x: shape.originX, y: shape.originY } : { x: shape.x, y: shape.y };
        this.drag = { type: "shape-drag", shape, startWorld: world, startScreen: { x: sx, y: sy }, origGrid, moved: false };
        this._markDirty();
        return;
      }
      this.selectedShape = null;
      // Touch has no right button, so a finger on empty map still pans
      if (e.pointerType === "touch") {
        this.drag = { type: "pan", button: 0, startScreen: { x: sx, y: sy }, startPan: { ...this.pan }, moved: false };
      } else {
        // Empty map: drag a box to select tokens
        this.drag = { type: "marquee", startWorld: world, startScreen: { x: sx, y: sy }, add: false, moved: false };
      }
      this._markDirty();
      return;
    }

    if (this.tool === "ruler") {
      this.drag = { type: "ruler" };
      this.ruler = { startWorld: world, endWorld: world };
      this._markDirty();
      return;
    }

    if (this.tool === "shape-rect" || this.tool === "shape-circle") {
      const start = this._snapWorld(world, e.altKey);
      this.drag = { type: "shape" };
      this.shape = { kind: this.tool === "shape-rect" ? "rect" : "circle", startWorld: start, endWorld: start };
      this._markDirty();
      return;
    }

    if (this.tool === "shape-cone") {
      const origin = this._snapWorld(world, e.altKey);
      this.drag = { type: "shape-cone" };
      this.shape = { kind: "cone", origin, endWorld: { ...origin } };
      this._markDirty();
      return;
    }

    if (this._isFogTool() && this._isDm) {
      if (!this._fogReady) return; // the saved mask is still loading; don't paint over it
      this.drag = { type: this.tool, last: world };
      this._brush(world, world);
      return;
    }
  }

  // A world point on the nearest grid intersection when snapping
  _snapWorld(p, free) {
    if (!this.snap || free) return { ...p };
    return { x: Math.round(p.x / this.gridPx) * this.gridPx, y: Math.round(p.y / this.gridPx) * this.gridPx };
  }
  // Angles step by 15° when snapping
  _snapAngle(a, free) { return this.snap && !free ? Math.round(a / (Math.PI / 12)) * (Math.PI / 12) : a; }

  _onPointerMove(e) {
    const { x: sx, y: sy } = this._eventPos(e);
    const world = this.screenToWorld(sx, sy);

    if (this._isFogTool()) {
      this._hoverWorld = world;
      this._markDirty();
    }
    // The token under the pointer shows its full name
    // (only over this canvas: map windows mean several canvases share the page's pointer)
    if (!this.drag && this.tool === "select") {
      const id = e.target === this.canvas ? this._tokenAt(world.x, world.y)?.id || null : null;
      if (id !== this._hoverTokenId) { this._hoverTokenId = id; this._markDirty(); }
    }
    if (!this.drag) return;

    if (this.drag.startScreen && !this.drag.moved &&
        Math.hypot(sx - this.drag.startScreen.x, sy - this.drag.startScreen.y) > DRAG_THRESHOLD_PX) {
      this.drag.moved = true;
      this._updateCursor();
    }

    if (this.drag.type === "click") {
      // Tried to drag a token that can't move (Speed 0, grappled, not yours): say why once
      if (this.drag.moved && !this.drag.blockedShown) { this.drag.blockedShown = true; this.opts.onTokenBlocked?.(this.drag.token); }
      return;
    }
    if (this.drag.type === "pan") {
      if (!this.drag.moved) return;
      this.pan = { x: this.drag.startPan.x + (sx - this.drag.startScreen.x), y: this.drag.startPan.y + (sy - this.drag.startScreen.y) };
      this._markDirty();
    } else if (this.drag.type === "marquee") {
      if (!this.drag.moved) return;
      this.marquee = { a: this.drag.startWorld, b: world };
      this._markDirty();
    } else if (this.drag.type === "token") {
      if (!this.drag.moved) return;
      const { grabOffset, origin } = this.drag;
      const grid = this.worldToGrid(world.x - grabOffset.x, world.y - grabOffset.y);
      const t = this.drag.token;
      const leader = t._st?.follow ? this._byId?.get(t._st.follow.id) : null;
      if (leader) {
        // Grappled: it swings around its grappler, always touching, to whichever side the pointer is on
        const l = this._posOf(leader);
        const off = ringOffset(leader, t, grid.x - l.x, grid.y - l.y);
        t._st = { ...t._st, follow: { ...t._st.follow, dx: off.dx, dy: off.dy } };
        this._markDirty();
        return;
      }
      const p = this._snapPos(t, grid.x, grid.y);
      t._previewX = p.x; t._previewY = p.y;
      // The rest of the selection moves by the same number of squares
      const dx = p.x - origin.x, dy = p.y - origin.y;
      this.drag.group.forEach(g => {
        const o = this._byId.get(g.id);
        if (!o) return;
        const q = this._snapPos(o, g.x + dx, g.y + dy);
        o._previewX = q.x; o._previewY = q.y;
      });
      this._markDirty();
    } else if (this.drag.type === "shape-rotate") {
      if (!this.drag.moved) return;
      const { shape, pivot } = this.drag;
      const raw = Math.atan2(world.y - pivot.y, world.x - pivot.x);
      // A square's handle sits "up" from its center; a cone's sits along its axis
      shape.angle = this._snapAngle(shape.kind === "rect" ? raw + Math.PI / 2 : raw, e.altKey);
      this._markDirty();
    } else if (this.drag.type === "ruler") {
      this.ruler.endWorld = world;
      this._markDirty();
    } else if (this.drag.type === "shape") {
      this.shape.endWorld = this._snapWorld(world, e.altKey);
      // Circle: drag distance = diameter, center = midpoint; snapped, the center stays on an
      // intersection and the radius is whole squares
      if (this.shape.kind === "circle") {
        const a = this.shape.startWorld, b = this.shape.endWorld;
        const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        let diameter = Math.hypot(b.x - a.x, b.y - a.y);
        if (this.snap && !e.altKey) {
          const c = this._snapWorld(center);
          center.x = c.x; center.y = c.y;
          diameter = Math.max(1, Math.round(diameter / 2 / this.gridPx)) * 2 * this.gridPx;
        }
        this.shape._centerWorld = center;
        this.shape._diameter = diameter;
      }
      this._markDirty();
    } else if (this.drag.type === "shape-cone") {
      // Equilateral triangle: apex at the drag start, drag length = side length, drag direction = axis
      let dist = Math.hypot(world.x - this.shape.origin.x, world.y - this.shape.origin.y);
      if (this.snap && !e.altKey) dist = Math.max(1, Math.round(dist / this.gridPx)) * this.gridPx;
      this.shape._dist = dist;
      this.shape._angle = this._snapAngle(Math.atan2(world.y - this.shape.origin.y, world.x - this.shape.origin.x), e.altKey);
      this.shape.endWorld = world;
      this._markDirty();
    } else if (this._isFogTool(this.drag.type)) {
      const last = this.drag.last;
      if (Math.hypot(world.x - last.x, world.y - last.y) > 1) {
        this._brush(last, world);
        this.drag.last = world;
      }
    } else if (this.drag.type === "shape-drag") {
      if (!this.drag.moved) return;
      const { shape, startWorld, origGrid } = this.drag;
      const dx = (world.x - startWorld.x) / this.gridPx;
      const dy = (world.y - startWorld.y) / this.gridPx;
      if (shape.kind === "cone") {
        shape.originX = this._snapGrid(origGrid.x + dx, e.altKey);
        shape.originY = this._snapGrid(origGrid.y + dy, e.altKey);
      } else {
        shape.x = this._snapGrid(origGrid.x + dx, e.altKey);
        shape.y = this._snapGrid(origGrid.y + dy, e.altKey);
      }
      this._markDirty();
    }
  }

  _onPointerLeave() {
    if (this._hoverWorld) { this._hoverWorld = null; this._markDirty(); }
    if (this._hoverTokenId) { this._hoverTokenId = null; this._markDirty(); }
  }

  // Commits one token's drop; returns false if the move was refused
  _dropToken(t, finalX, finalY) {
    delete t._previewX; delete t._previewY;
    const why = this.opts.moveBlockedWhy?.(t, finalX, finalY);
    if (why) { this.opts.onMoveRefused?.(why); return false; }
    if (finalX === t.x && finalY === t.y) return true;
    const dx = finalX - t.x, dy = finalY - t.y;
    t.x = finalX; t.y = finalY;
    t.z = Date.now(); // dropped tokens come to the top of their stack
    this._sortTokens();
    this._pendingMoves.set(t.id, { x: finalX, y: finalY, until: Date.now() + PENDING_MOVE_TTL_MS });
    // Creatures it is grappling come along (they keep their offset)
    const followers = this.tokens.filter(o => o._st?.follow?.id === t.id).map(o => {
      const x = Math.round((t.x + o._st.follow.dx) * 4) / 4, y = Math.round((t.y + o._st.follow.dy) * 4) / 4;
      return { token: o, x, y, dx, dy };
    });
    this.opts.onTokenMoved?.(t, finalX, finalY, followers);
    return true;
  }

  _onPointerUp(e) {
    if (!this.drag) return;
    const drag = this.drag;
    this.drag = null;

    if (drag.type === "pan") {
      if (!drag.moved && drag.button === 2) this._handleContextClick(e);
    } else if (drag.type === "marquee") {
      if (drag.moved && this.marquee) {
        const { a, b } = this.marquee;
        const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
        const hit = this.tokens.filter(t => {
          if (!this.opts.canMoveToken(t)) return false;
          const q = this._posOf(t);
          const p = this.gridToWorld(q.x, q.y);
          const s = this.gridToWorld(t.w || 1, t.h || 1);
          return p.x < x1 && p.x + s.x > x0 && p.y < y1 && p.y + s.y > y0;
        }).map(t => t.id);
        this.setSelection(drag.add ? [...this.selectedIds, ...hit] : hit);
      } else if (drag.toggle) {
        // Shift+click on a token
        const ids = new Set(this.selectedIds);
        ids.has(drag.toggle) ? ids.delete(drag.toggle) : ids.add(drag.toggle);
        this.setSelection([...ids]);
      } else if (!drag.add) {
        this.setSelection([]);
      }
      this.marquee = null;
    } else if (drag.type === "token") {
      const t = drag.token;
      if (!drag.moved) {
        this._clickToken(t, e);
      } else if (t._st?.follow) {
        this.opts.onGrappledMoved?.(t, t._st.follow.dx, t._st.follow.dy);
      } else {
        const fallback = this._snapPos(t, t.x, t.y);
        this._dropToken(t, t._previewX ?? fallback.x, t._previewY ?? fallback.y);
        drag.group.forEach(g => {
          const o = this._byId.get(g.id);
          if (o && o._previewX != null) this._dropToken(o, o._previewX, o._previewY);
        });
      }
    } else if (drag.type === "click") {
      if (!drag.moved) this._clickToken(drag.token, e);
    } else if (drag.type === "shape-rotate") {
      if (drag.moved) this.opts.onPersistentShapeMoved?.(drag.shape);
    } else if (drag.type === "shape-drag") {
      // A plain click selects the shape (Delete removes it, the handle rotates it); a drag saves the move
      if (drag.moved) this.opts.onPersistentShapeMoved?.(drag.shape);
    } else if (drag.type === "shape") {
      // Make persistent shape (rect or circle)
      const { kind, startWorld, endWorld } = this.shape;
      if (kind === "rect") {
        // Always produce positive width/height regardless of drag direction
        const x = Math.min(startWorld.x, endWorld.x);
        const y = Math.min(startWorld.y, endWorld.y);
        const w2 = Math.abs(endWorld.x - startWorld.x) / this.gridPx;
        const h2 = Math.abs(endWorld.y - startWorld.y) / this.gridPx;
        if (w2 > 0.1 && h2 > 0.1) {
          this.addPersistentShape({
            id: "shape_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
            kind: "rect",
            x: x / this.gridPx,
            y: y / this.gridPx,
            w: w2,
            h: h2,
            angle: 0,
            ownerUid: this.opts.currentUid
          });
        }
      } else {
        // Circle: use diameter drag → radius = diameter / 2, center = midpoint
        const diameter = this.shape._diameter || 0;
        const center = this.shape._centerWorld || startWorld;
        const radius = diameter / 2 / this.gridPx;
        if (radius > 0.1) {
          this.addPersistentShape({
            id: "shape_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
            kind: "circle",
            x: center.x / this.gridPx,
            y: center.y / this.gridPx,
            radius: radius,
            ownerUid: this.opts.currentUid
          });
        }
      }
      this.shape = null;
    } else if (drag.type === "shape-cone") {
      // Make persistent cone shape (equilateral triangle, side length stored in grid units)
      const { origin, _dist, _angle } = this.shape;
      const dist = (_dist || 0) / this.gridPx;
      if (dist > 0.1) {
        this.addPersistentShape({
          id: "shape_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
          kind: "cone",
          originX: origin.x / this.gridPx,
          originY: origin.y / this.gridPx,
          angle: _angle ?? 0,
          distance: dist,
          ownerUid: this.opts.currentUid
        });
      }
      this.shape = null;
    } else if (this._isFogTool(drag.type)) {
      if (drag.type !== "erase-dim") this.opts.onFogChanged?.(this.exportFogMask());
      // Erasing can't create dim light, so a Reveal on a map without any saves nothing extra
      if (drag.type === "draw-dim" || (drag.type !== "draw-fog" && this._dimSrc)) this.opts.onDimChanged?.(this.exportDimMask());
      if (this._pendingFog) {
        const { dataUrl, legacyFogs } = this._pendingFog;
        this._pendingFog = null;
        this.setFogMask(dataUrl, legacyFogs);
      }
      if (this._pendingDim !== undefined) { const d = this._pendingDim; this._pendingDim = undefined; this.setDimMask(d); }
    }
    this._updateCursor();
    this._markDirty();
  }

  _onWheel(e) {
    e.preventDefault();
    this._hasSavedView = true;
    const { x: sx, y: sy } = this._eventPos(e);
    const worldBefore = this.screenToWorld(sx, sy);
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    this.zoom = Math.max(0.2, Math.min(4, this.zoom * factor));
    this.pan = { x: sx - worldBefore.x * this.zoom, y: sy - worldBefore.y * this.zoom };
    this._markDirty();
  }

  // Whether a world point (px) is on screen, at least `margin` screen px inside the edge
  isWorldPointVisible(wx, wy, margin = 48) {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return true;
    const sx = this.pan.x + wx * this.zoom, sy = this.pan.y + wy * this.zoom;
    return sx >= margin && sy >= margin && sx <= w - margin && sy <= h - margin;
  }
  // Pans so a world point (px) is in the middle of the view (zoom unchanged)
  centerOnWorld(wx, wy) {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return;
    this.pan = { x: w / 2 - wx * this.zoom, y: h / 2 - wy * this.zoom };
    this._hasSavedView = true;
    this._markDirty();
  }

  zoomBy(factor) {
    const { clientWidth: w, clientHeight: h } = this.container;
    const worldBefore = this.screenToWorld(w / 2, h / 2);
    this.zoom = Math.max(0.2, Math.min(4, this.zoom * factor));
    this.pan = { x: w / 2 - worldBefore.x * this.zoom, y: h / 2 - worldBefore.y * this.zoom };
    this._markDirty();
  }

  // The native menu is always suppressed: right button is pan, and a right
  // click that doesn't move is handled on pointerup (_handleContextClick).
  _onContextMenu(e) {
    e.preventDefault();
  }

  _handleContextClick(e) {
    const { x: sx, y: sy } = this._eventPos(e);
    const world = this.screenToWorld(sx, sy);

    // Reset ruler on right-click
    if (this.ruler) {
      this.ruler = null;
      this._markDirty();
      return;
    }

    // A token's menu wins over a shape it stands in; a stack lists everything under the pointer
    const here = this._tokensAt(world.x, world.y);
    if (here.length) { this.opts.onTokenContextMenu?.(here[0], e.clientX, e.clientY, here); return; }

    // Persistent shapes: right-click to remove (any tool)
    const shape = this._shapeAt(world.x, world.y);
    if (shape && this._canMoveShape(shape)) this.removePersistentShape(shape);
  }

  // Equilateral cone: apex at the origin, both edges `length` long at ±30° from
  // the aim direction, so the far edge is `length` long too — all three sides equal.
  _coneVertices(ox, oy, angle, length) {
    const a1 = angle - Math.PI / 6, a2 = angle + Math.PI / 6;
    return [
      { x: ox, y: oy },
      { x: ox + Math.cos(a1) * length, y: oy + Math.sin(a1) * length },
      { x: ox + Math.cos(a2) * length, y: oy + Math.sin(a2) * length }
    ];
  }

  _shapeCone(shape) {
    const origin = this.gridToWorld(shape.originX, shape.originY);
    return this._coneVertices(origin.x, origin.y, shape.angle, shape.distance * this.gridPx);
  }

  // A square/line AoE turns about its center by shape.angle (radians)
  _rectFrame(shape) {
    const w = shape.w * this.gridPx, h = shape.h * this.gridPx;
    return { cx: shape.x * this.gridPx + w / 2, cy: shape.y * this.gridPx + h / 2, w, h, a: shape.angle || 0 };
  }

  // Where a selected square or cone's rotate handle sits, and what it turns about
  _rotateHandle(shape) {
    const off = 26 / this.zoom;
    if (shape.kind === "rect") {
      const f = this._rectFrame(shape);
      const d = f.h / 2 + off;
      return { x: f.cx + Math.sin(f.a) * d, y: f.cy - Math.cos(f.a) * d, pivot: { x: f.cx, y: f.cy } };
    }
    if (shape.kind === "cone") {
      const o = this.gridToWorld(shape.originX, shape.originY);
      const len = shape.distance * this.gridPx * Math.cos(Math.PI / 6) + off;
      return { x: o.x + Math.cos(shape.angle) * len, y: o.y + Math.sin(shape.angle) * len, pivot: o };
    }
    return null;
  }

  // Check if a point is inside a persistent shape
  _pointInShape(px, py, shape) {
    if (shape.kind === "rect") {
      const f = this._rectFrame(shape);
      const dx = px - f.cx, dy = py - f.cy;
      const lx = dx * Math.cos(-f.a) - dy * Math.sin(-f.a), ly = dx * Math.sin(-f.a) + dy * Math.cos(-f.a);
      return Math.abs(lx) <= f.w / 2 && Math.abs(ly) <= f.h / 2;
    }
    if (shape.kind === "circle") {
      const pos = this.gridToWorld(shape.x, shape.y);
      const r = shape.radius * this.gridPx;
      return Math.hypot(px - pos.x, py - pos.y) <= r;
    }
    if (shape.kind === "cone") {
      const [a, b, c] = this._shapeCone(shape);
      return this._pointInTriangle(px, py, a.x, a.y, b.x, b.y, c.x, c.y);
    }
    return false;
  }

  // Check if the current user can move this shape
  _canMoveShape(shape) {
    if (this._isDm) return true;
    // Legacy shapes without ownerUid are treated as DM-owned (player can move them)
    if (shape.ownerUid == null) return true;
    return shape.ownerUid === this.opts.currentUid;
  }

  _pointInTriangle(px, py, x1, y1, x2, y2, x3, y3) {
    const d1 = (px - x2) * (y1 - y2) - (x1 - x2) * (py - y2);
    const d2 = (px - x3) * (y2 - y3) - (x2 - x3) * (py - y3);
    const d3 = (px - x1) * (y3 - y1) - (x3 - x1) * (py - y1);
    const hasNeg = (d1 < 0) || (d2 < 0) || (d3 < 0);
    const hasPos = (d1 > 0) || (d2 > 0) || (d3 > 0);
    return !(hasNeg && hasPos);
  }

  _getImage(src) {
    const entry = cachedImage(src, () => this._markDirty());
    return entry?.ready ? entry.img : null;
  }

  // Pre-rendered round token (clipped portrait or initial + ring) at a device-pixel
  // size bucket, so a frame is one drawImage per token instead of clip/arc/stroke.
  _tokenSprite(t, diameterPx) {
    const bucket = Math.max(16, Math.min(1024, Math.pow(2, Math.ceil(Math.log2(diameterPx)))));
    const img = this._getImage(t.imageBase64);
    // A chosen outline colour (ally / enemy / neutral) gets a thicker ring so it reads at a glance
    const ringColor = /^#[0-9a-f]{6}$/i.test(t.ringColor || "") ? t.ringColor : null;
    const key = `${t.kind}|${ringColor || ""}|${img ? imageKey(t.imageBase64) : "letter:" + (t.name || "?")[0]}|${bucket}`;
    let sprite = spriteCache.get(key);
    if (sprite) return sprite;
    const c = document.createElement("canvas");
    c.width = c.height = bucket;
    const g = c.getContext("2d");
    const r = bucket / 2, ring = Math.max(ringColor ? 3 : 2, bucket / (ringColor ? 16 : 28));
    g.save();
    g.beginPath(); g.arc(r, r, r - ring / 2, 0, Math.PI * 2); g.closePath(); g.clip();
    if (img && img.naturalWidth <= 64 && img.naturalHeight <= 64) {
      // Small pixel-art tile: the whole sprite on a dark disc, kept crisp
      g.fillStyle = "#1c1d2b";
      g.fillRect(0, 0, bucket, bucket);
      g.imageSmoothingEnabled = false;
      const size = bucket * 0.76, at = (bucket - size) / 2;
      g.drawImage(img, at, at, size, size);
    } else if (img) {
      // cover-fit the portrait into the circle
      const s = Math.max(bucket / img.naturalWidth, bucket / img.naturalHeight);
      const w = img.naturalWidth * s, h = img.naturalHeight * s;
      g.drawImage(img, (bucket - w) / 2, (bucket - h) / 2, w, h);
    } else {
      g.fillStyle = t.kind !== "pc" ? "#9a3838" : "#3f8f80";
      g.fillRect(0, 0, bucket, bucket);
      g.fillStyle = "#fff"; g.font = `${Math.round(r)}px sans-serif`; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillText((t.name || "?")[0].toUpperCase(), r, r + bucket * 0.03);
    }
    g.restore();
    g.strokeStyle = ringColor || (t.kind === "monster" ? "#e07a3a" : t.kind === "npc" ? "#c24b4b" : "#c69a3e");
    g.lineWidth = ring;
    g.beginPath(); g.arc(r, r, r - ring / 2, 0, Math.PI * 2); g.stroke();
    if (img || !t.imageBase64) {   // don't cache the placeholder while a portrait is still decoding
      spriteCache.set(key, c);
      if (spriteCache.size > SPRITE_CACHE_MAX) spriteCache.delete(spriteCache.keys().next().value);
    }
    return c;
  }

  // Splits a name into at most `maxLines` lines no wider than maxW (a single long word may
  // overflow rather than be cut); returns null if it doesn't fit
  _wrapName(ctx, text, maxW, maxLines) {
    const words = text.split(/\s+/).filter(Boolean);
    const lines = [];
    let cur = "";
    for (const w of words) {
      const next = cur ? `${cur} ${w}` : w;
      if (!cur || ctx.measureText(next).width <= maxW) cur = next;
      else { lines.push(cur); cur = w; }
    }
    if (cur) lines.push(cur);
    return lines.length <= maxLines ? lines : null;
  }

  // Token names in full: wrapped onto two lines and shrunk a little if needed, on a dark
  // tab so they read over any map. The hovered or selected token shows its name on one
  // line on top of everything. Only a name too long even for two smaller lines is shortened.
  _drawLabels(labels) {
    const ctx = this.ctx;
    const z = this.zoom;
    const focus = labels.filter(l => l.t.id === this._hoverTokenId || this.selectedIds.has(l.t.id));
    // In a stack only the top token is labelled (the count badge says more are there)
    const rest = labels.filter(l => !focus.includes(l) && !l.under);
    const draw = (l, full) => {
      const base = Math.max(10, Math.min(l.r * 0.4, this.gridPx * 0.3));
      const maxW = Math.max(l.w * 1.6, this.gridPx * 2);
      const name = l.t.name || "";
      let px = base, lines = null;
      if (full) {
        ctx.font = `bold ${px}px sans-serif`;
        lines = [name];
      } else {
        for (const k of [1, 0.88, 0.78]) {
          px = base * k;
          ctx.font = `bold ${px}px sans-serif`;
          lines = this._wrapName(ctx, name, maxW, 2);
          if (lines) break;
        }
        if (!lines) {
          // Extremely long: two lines, the second shortened
          const all = this._wrapName(ctx, name, maxW, 99) || [name];
          let second = all.slice(1).join(" ");
          while (second.length > 1 && ctx.measureText(second + "\u2026").width > maxW) second = second.slice(0, -1);
          lines = [all[0], second + "\u2026"];
        }
      }
      const lh = px * 1.18, pad = px * 0.3;
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      lines.forEach((line, i) => {
        const w = ctx.measureText(line).width;
        const y = l.y + 2 / z + lh * i + lh / 2;
        ctx.fillStyle = full ? "rgba(12,13,20,0.9)" : "rgba(12,13,20,0.68)";
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(l.cx - w / 2 - pad, y - lh / 2, w + pad * 2, lh, lh / 3);
        else ctx.rect(l.cx - w / 2 - pad, y - lh / 2, w + pad * 2, lh);
        ctx.fill();
        ctx.fillStyle = full ? "#ffd876" : "#fff";
        ctx.fillText(line, l.cx, y + px * 0.04);
      });
      ctx.textBaseline = "alphabetic";
    };
    rest.forEach(l => draw(l, false));
    focus.forEach(l => draw(l, true));
  }

  // --- Rendering ---

  _draw() {
    const ctx = this.ctx;
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return; // container not ready yet — wait for next resize
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#0c0d14";
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.translate(this.pan.x, this.pan.y);
    ctx.scale(this.zoom, this.zoom);

    // Visible world rectangle (for culling grid lines and tokens)
    const view = { x0: -this.pan.x / this.zoom, y0: -this.pan.y / this.zoom, x1: (w - this.pan.x) / this.zoom, y1: (h - this.pan.y) / this.zoom };
    const world = this._worldSize();
    // Players see nothing but fog until this map's fog has loaded
    const fogPending = !this._isDm && !this._fogReady;

    // Grid lines across a world rectangle — one batched path, only the visible lines
    const gridLines = (rx0, ry0, rx1, ry1, style) => {
      const gp = this.gridPx;
      const x0 = Math.max(rx0, view.x0), x1 = Math.min(rx1, view.x1);
      const y0 = Math.max(ry0, view.y0), y1 = Math.min(ry1, view.y1);
      if (x1 <= x0 || y1 <= y0) return;
      ctx.beginPath();
      for (let x = Math.ceil(x0 / gp) * gp; x <= x1; x += gp) { ctx.moveTo(x, y0); ctx.lineTo(x, y1); }
      for (let y = Math.ceil(y0 / gp) * gp; y <= y1; y += gp) { ctx.moveTo(x0, y); ctx.lineTo(x1, y); }
      ctx.strokeStyle = style;
      ctx.lineWidth = 1 / this.zoom;
      ctx.stroke();
    };
    const showGrid = this.gridPx && !fogPending;
    // Off the map (tokens can stand there): a faint grid, then the picture over it
    if (showGrid) gridLines(-Infinity, -Infinity, Infinity, Infinity, this.bgImage ? "rgba(198,154,62,0.16)" : "rgba(198,154,62,0.4)");
    if (this.bgImage) {
      ctx.drawImage(this.bgImage, 0, 0, world.w, world.h);
      if (showGrid) gridLines(0, 0, world.w, world.h, "rgba(198,154,62,0.4)");
      // Where the map ends
      ctx.strokeStyle = "rgba(198,154,62,0.55)";
      ctx.lineWidth = 2 / this.zoom;
      ctx.strokeRect(0, 0, world.w, world.h);
    }

    // Dim light. Players: the picture blurred and darkened under tokens, a light shade over
    // them. DM: just a see-through wash drawn straight from the mask, so painting stays cheap.
    const dimOn = !!this.dimMask && !fogPending && (!!this._dimSrc || ["draw-dim", "erase-fog", "erase-dim"].includes(this.drag?.type));
    if (dimOn && !this._isDm) ctx.drawImage(this._dimUnder(world), 0, 0, world.w, world.h);

    // Grapple tethers under the tokens
    if (!fogPending) this.tokens.forEach(t => {
      const f = t._st?.follow;
      const leader = f && this._byId?.get(f.id);
      if (!leader) return;
      const a = this._posOf(t), b = this._posOf(leader);
      ctx.strokeStyle = "rgba(224,185,92,0.85)"; ctx.lineWidth = 3 / this.zoom; ctx.setLineDash([6 / this.zoom, 4 / this.zoom]);
      ctx.beginPath();
      ctx.moveTo((a.x + (t.w || 1) / 2) * this.gridPx, (a.y + (t.h || 1) / 2) * this.gridPx);
      ctx.lineTo((b.x + (leader.w || 1) / 2) * this.gridPx, (b.y + (leader.h || 1) / 2) * this.gridPx);
      ctx.stroke(); ctx.setLineDash([]);
    });

    // Tokens, bottom to top; whatever is being dragged rides on top
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const dragged = this.drag?.type === "token" && this.drag.moved ? new Set([this.drag.token.id, ...(this.drag.group || []).map(g => g.id)]) : null;
    const order = dragged ? [...this._drawOrder.filter(t => !dragged.has(t.id)), ...this._drawOrder.filter(t => dragged.has(t.id))] : (this._drawOrder || this.tokens);
    // Tokens sharing exactly the same squares: the top one shows how many are there
    const stacks = new Map();
    order.forEach(t => { const p = this._posOf(t); const k = `${p.x},${p.y},${t.w || 1},${t.h || 1}`; stacks.set(k, { top: t.id, n: (stacks.get(k)?.n || 0) + 1 }); });
    const labels = [];
    if (!fogPending) order.forEach(t => {
      const { x: gx, y: gy } = this._posOf(t);
      const pos = this.gridToWorld(gx, gy);
      const size = this.gridToWorld(t.w || 1, t.h || 1);
      if (pos.x > view.x1 || pos.y > view.y1 || pos.x + size.x < view.x0 || pos.y + size.y + this.gridPx < view.y0) return;
      const st = t._st || {};
      if (t.kind === "component") {
        if (t.hidden) ctx.globalAlpha = 0.45;
        const img = this._getImage(t.imageBase64);
        if (img) ctx.drawImage(img, pos.x, pos.y, size.x, size.y);
        else { ctx.fillStyle = "rgba(198,154,62,0.35)"; ctx.fillRect(pos.x, pos.y, size.x, size.y); }
        ctx.globalAlpha = 1;
        if (this.selectedIds.has(t.id)) {
          ctx.strokeStyle = "#7ad7ff"; ctx.lineWidth = 2.5 / this.zoom; ctx.setLineDash([5 / this.zoom, 3 / this.zoom]);
          ctx.strokeRect(pos.x - 3 / this.zoom, pos.y - 3 / this.zoom, size.x + 6 / this.zoom, size.y + 6 / this.zoom); ctx.setLineDash([]);
        }
        if (t.isCover) {
          ctx.strokeStyle = "#56b8a5"; ctx.lineWidth = 2 / this.zoom;
          ctx.strokeRect(pos.x, pos.y, size.x, size.y);
        }
      } else {
        const d = Math.min(size.x, size.y);
        const cx = pos.x + size.x / 2, cy = pos.y + size.y / 2, r = d / 2;
        if (this.selectedIds.has(t.id)) {
          ctx.strokeStyle = "#7ad7ff"; ctx.lineWidth = 2.5 / this.zoom; ctx.setLineDash([5 / this.zoom, 3 / this.zoom]);
          ctx.beginPath(); ctx.arc(cx, cy, r + 4 / this.zoom, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
        }
        if (st.turn) {
          ctx.save();
          ctx.shadowColor = "rgba(255,216,118,0.9)"; ctx.shadowBlur = 14 / this.zoom;
          ctx.strokeStyle = "#ffd876"; ctx.lineWidth = 3 / this.zoom;
          ctx.beginPath(); ctx.arc(cx, cy, r + 3 / this.zoom, 0, Math.PI * 2); ctx.stroke();
          ctx.restore();
        }
        const sprite = this._tokenSprite(t, d * this.zoom * dpr);
        ctx.globalAlpha = t.hidden ? 0.45 : st.invisible ? 0.5 : 1;
        ctx.drawImage(sprite, cx - r, cy - r, d, d);
        ctx.globalAlpha = 1;
        if (st.dead) {
          ctx.fillStyle = "rgba(10,10,14,0.6)";
          ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = "#c24b4b"; ctx.lineWidth = Math.max(2 / this.zoom, r * 0.12);
          const k = r * 0.5;
          ctx.beginPath(); ctx.moveTo(cx - k, cy - k); ctx.lineTo(cx + k, cy + k); ctx.moveTo(cx + k, cy - k); ctx.lineTo(cx - k, cy + k); ctx.stroke();
        }
        if (st.outline) {
          ctx.strokeStyle = "#c58bff"; ctx.lineWidth = 2.5 / this.zoom;
          ctx.beginPath(); ctx.arc(cx, cy, r + 2 / this.zoom, 0, Math.PI * 2); ctx.stroke();
        }
        if (t.hidden) {
          ctx.strokeStyle = "rgba(255,255,255,0.8)"; ctx.lineWidth = 1.5 / this.zoom; ctx.setLineDash([4 / this.zoom, 3 / this.zoom]);
          ctx.beginPath(); ctx.arc(cx, cy, r + 1.5 / this.zoom, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
        }
        if (st.hpFrac != null && !st.dead) {
          const bw = d * 0.8, bh = Math.max(3 / this.zoom, Math.min(d * 0.09, this.gridPx * 0.09));
          const bx = cx - bw / 2, by = pos.y + size.y - bh * 1.6;
          ctx.fillStyle = "rgba(0,0,0,0.7)"; ctx.fillRect(bx - 1 / this.zoom, by - 1 / this.zoom, bw + 2 / this.zoom, bh + 2 / this.zoom);
          ctx.fillStyle = st.hpFrac <= 0.25 ? "#d65252" : st.hpFrac <= 0.5 ? "#e0b95c" : "#56b8a5";
          ctx.fillRect(bx, by, bw * Math.max(0, Math.min(1, st.hpFrac)), bh);
        }
        if (st.conds?.length) {
          // Condition badges along the top edge, right to left
          const br = Math.max(6 / this.zoom, Math.min(r * 0.3, this.gridPx * 0.17));
          const max = Math.max(1, Math.floor(d / (br * 2.1)));
          const shown = st.conds.length > max ? [...st.conds.slice(0, max - 1), { label: `+${st.conds.length - max + 1}`, color: "#3a3b4d" }] : st.conds;
          ctx.font = `bold ${br * 0.95}px sans-serif`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
          shown.forEach((c, i) => {
            const bxc = pos.x + size.x / 2 + r - br - i * br * 2.1, byc = pos.y + size.y / 2 - r + br * 0.4;
            ctx.fillStyle = c.color;
            ctx.beginPath(); ctx.arc(bxc, byc, br, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = "rgba(0,0,0,0.6)"; ctx.lineWidth = 1 / this.zoom; ctx.stroke();
            ctx.fillStyle = "#fff"; ctx.fillText(c.label, bxc, byc + br * 0.05);
          });
          ctx.textBaseline = "alphabetic";
        }
        // Names are drawn after every token (below) so no token covers a neighbour's name
        const stack = stacks.get(`${gx},${gy},${t.w || 1},${t.h || 1}`);
        labels.push({ t, cx, y: pos.y + size.y, r, w: size.x, under: stack?.n > 1 && stack.top !== t.id });
        if (stack?.n > 1 && stack.top === t.id) {
          const br = Math.max(7 / this.zoom, Math.min(r * 0.28, this.gridPx * 0.16));
          const bx = cx - r + br * 0.6, by = cy + r - br * 0.6;
          ctx.fillStyle = "#e0b95c"; ctx.beginPath(); ctx.arc(bx, by, br, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = "#201404"; ctx.font = `bold ${br * 1.1}px sans-serif`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
          ctx.fillText(String(stack.n), bx, by + br * 0.05);
          ctx.textBaseline = "alphabetic";
        }
      }
    });
    this._drawLabels(labels);

    if (dimOn) {
      ctx.save();
      ctx.globalAlpha = this._isDm ? 0.15 + 0.2 * this.dimStrength : 0.35 * this.dimStrength;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(this.dimMask, 0, 0, world.w, world.h);
      ctx.restore();
    }

    // Fog of war — one merged layer above tokens. Opaque for players, see-through for the DM.
    if (fogPending) {
      ctx.fillStyle = "#000";
      ctx.fillRect(Math.min(0, view.x0), Math.min(0, view.y0), Math.max(world.w, view.x1) - Math.min(0, view.x0), Math.max(world.h, view.y1) - Math.min(0, view.y0));
    } else if (this.fogMask) {
      ctx.save();
      ctx.globalAlpha = this._isDm ? 0.5 : 1;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(this.fogMask, 0, 0, world.w, world.h);
      ctx.restore();
    }

    // Ruler
    if (this.ruler) {
      const { startWorld, endWorld } = this.ruler;
      ctx.strokeStyle = "#e0b95c"; ctx.lineWidth = 2 / this.zoom; ctx.setLineDash([6 / this.zoom, 4 / this.zoom]);
      ctx.beginPath(); ctx.moveTo(startWorld.x, startWorld.y); ctx.lineTo(endWorld.x, endWorld.y); ctx.stroke();
      ctx.setLineDash([]);
      const dist = Math.hypot(endWorld.x - startWorld.x, endWorld.y - startWorld.y) / this.gridPx * FEET_PER_GRID;
      ctx.fillStyle = "#e0b95c"; ctx.font = `bold ${14 / this.zoom}px sans-serif`; ctx.textAlign = "left";
      ctx.shadowColor = "rgba(0,0,0,0.7)"; ctx.shadowBlur = 3;
      ctx.fillText(`${Math.round(dist)} ft`, endWorld.x + 8 / this.zoom, endWorld.y);
      ctx.shadowBlur = 0;
    }

    // Persistent shapes
    if (!fogPending) this._drawPersistentShapes();

    // Temporary shape preview (being drawn right now)
    if (this.shape) {
      this._drawShapePreview();
    }

    // Selection box
    if (this.marquee) {
      const { a, b } = this.marquee;
      ctx.fillStyle = "rgba(122,215,255,0.12)"; ctx.strokeStyle = "#7ad7ff"; ctx.lineWidth = 1.5 / this.zoom;
      ctx.setLineDash([5 / this.zoom, 3 / this.zoom]);
      ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      ctx.setLineDash([]);
    }

    // Fog brush outline
    if (this._isFogTool() && this._hoverWorld && this._isDm) {
      const { x: cx, y: cy } = this._hoverWorld;
      const r = this.fogBrushSize * this.gridPx / 2;
      ctx.strokeStyle = this.tool === "erase-fog" ? "rgba(255,120,120,0.9)" : this.tool === "erase-dim" ? "rgba(255,190,120,0.9)" : this.tool === "draw-dim" ? "rgba(140,170,255,0.9)" : "rgba(255,255,255,0.85)";
      ctx.lineWidth = 1.5 / this.zoom;
      ctx.setLineDash([4 / this.zoom, 4 / this.zoom]);
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.restore();
  }

  _drawPersistentShapes() {
    const ctx = this.ctx;
    for (const shape of this.persistentShapes) {
      // Draw highlight for selected shape
      if (this.selectedShape && this.selectedShape.id === shape.id) {
        this._drawShapeHighlight(shape);
      }
      if (shape.kind === "rect") {
        const f = this._rectFrame(shape);
        ctx.save();
        ctx.translate(f.cx, f.cy); ctx.rotate(f.a);
        ctx.fillStyle = "rgba(63,143,128,0.25)";
        ctx.strokeStyle = "#56b8a5";
        ctx.lineWidth = 2 / this.zoom;
        ctx.fillRect(-f.w / 2, -f.h / 2, f.w, f.h);
        ctx.strokeRect(-f.w / 2, -f.h / 2, f.w, f.h);
        ctx.restore();
        this._originDot(f.cx, f.cy);
        // Size label below it, whichever way it faces
        const feetW = Math.round(shape.w * FEET_PER_GRID);
        const feetH = Math.round(shape.h * FEET_PER_GRID);
        const below = Math.abs(f.w / 2 * Math.sin(f.a)) + Math.abs(f.h / 2 * Math.cos(f.a));
        this._shapeLabel(`${feetW}×${feetH} ft${f.a ? ` • ${Math.round(((f.a * 180 / Math.PI) % 360 + 360) % 360)}°` : ""}`, f.cx, f.cy + below + 16 / this.zoom);
      } else if (shape.kind === "circle") {
        const pos = this.gridToWorld(shape.x, shape.y);
        const r = shape.radius * this.gridPx;
        ctx.fillStyle = "rgba(63,143,128,0.25)";
        ctx.strokeStyle = "#56b8a5";
        ctx.lineWidth = 2 / this.zoom;
        ctx.beginPath(); ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        this._originDot(pos.x, pos.y);
        // Size label
        const feet = Math.round(shape.radius * FEET_PER_GRID);
        this._shapeLabel(`${feet} ft radius`, pos.x, pos.y + r + 16 / this.zoom);
      } else if (shape.kind === "cone") {
        this._drawConeTriangle(this._shapeCone(shape), `${Math.round(shape.distance * FEET_PER_GRID)} ft`);
      }
    }
  }

  // The point an area spreads from: a dot at the middle of squares and circles
  _originDot(x, y) {
    const ctx = this.ctx;
    const r = Math.max(3 / this.zoom, this.gridPx * 0.07);
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = "#e8fff9";
    ctx.fill();
    ctx.strokeStyle = "#1f5f54";
    ctx.lineWidth = 1.5 / this.zoom;
    ctx.stroke();
  }

  _shapeLabel(text, x, y) {
    const ctx = this.ctx;
    ctx.fillStyle = "#56b8a5"; ctx.font = `bold ${12 / this.zoom}px sans-serif`;
    ctx.textAlign = "center";
    ctx.shadowColor = "rgba(0,0,0,0.7)"; ctx.shadowBlur = 3;
    ctx.fillText(text, x, y);
    ctx.shadowBlur = 0;
  }

  _drawConeTriangle([a, b, c], label) {
    const ctx = this.ctx;
    ctx.fillStyle = "rgba(63,143,128,0.25)";
    ctx.strokeStyle = "#56b8a5";
    ctx.lineWidth = 2 / this.zoom;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineTo(c.x, c.y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    // Label at the centroid
    this._shapeLabel(label, (a.x + b.x + c.x) / 3, (a.y + b.y + c.y) / 3);
  }

  _drawShapeHighlight(shape) {
    const ctx = this.ctx;
    ctx.save();
    ctx.setLineDash([4 / this.zoom, 4 / this.zoom]);
    ctx.strokeStyle = "#e0b95c";
    ctx.lineWidth = 2 / this.zoom;
    const pad = 3 / this.zoom;
    if (shape.kind === "rect") {
      const f = this._rectFrame(shape);
      ctx.save();
      ctx.translate(f.cx, f.cy); ctx.rotate(f.a);
      ctx.strokeRect(-f.w / 2 - pad, -f.h / 2 - pad, f.w + pad * 2, f.h + pad * 2);
      ctx.restore();
    } else if (shape.kind === "circle") {
      const pos = this.gridToWorld(shape.x, shape.y);
      const r = shape.radius * this.gridPx;
      ctx.beginPath(); ctx.arc(pos.x, pos.y, r + pad, 0, Math.PI * 2); ctx.stroke();
    } else if (shape.kind === "cone") {
      const [a, b, c] = this._shapeCone(shape);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.lineTo(c.x, c.y);
      ctx.closePath();
      ctx.lineWidth = 4 / this.zoom;
      ctx.stroke();
    }
    ctx.setLineDash([]);
    // Rotate handle
    const hd = this._canMoveShape(shape) ? this._rotateHandle(shape) : null;
    if (hd) {
      ctx.strokeStyle = "#e0b95c"; ctx.lineWidth = 1.5 / this.zoom;
      ctx.beginPath(); ctx.moveTo(hd.pivot.x, hd.pivot.y); ctx.lineTo(hd.x, hd.y); ctx.stroke();
      ctx.fillStyle = "#e0b95c";
      ctx.beginPath(); ctx.arc(hd.x, hd.y, 7 / this.zoom, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#201404"; ctx.font = `bold ${10 / this.zoom}px sans-serif`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText("\u21bb", hd.x, hd.y + 0.5 / this.zoom);
      ctx.textBaseline = "alphabetic";
    }
    ctx.restore();
  }

  _drawShapePreview() {
    const ctx = this.ctx;
    const { kind, startWorld, endWorld } = this.shape;

    if (kind === "rect") {
      const x = Math.min(startWorld.x, endWorld.x), y = Math.min(startWorld.y, endWorld.y);
      const w2 = Math.abs(endWorld.x - startWorld.x), h2 = Math.abs(endWorld.y - startWorld.y);
      ctx.fillStyle = "rgba(63,143,128,0.25)"; ctx.strokeStyle = "#56b8a5"; ctx.lineWidth = 2 / this.zoom;
      ctx.fillRect(x, y, w2, h2); ctx.strokeRect(x, y, w2, h2);
      this._originDot(x + w2 / 2, y + h2 / 2);
      const feetW = Math.round((w2 / this.gridPx) * FEET_PER_GRID);
      const feetH = Math.round((h2 / this.gridPx) * FEET_PER_GRID);
      this._shapeLabel(`${feetW}×${feetH} ft`, x + w2 / 2, y + h2 + 16 / this.zoom);
    } else if (kind === "circle") {
      const diameter = this.shape._diameter || 0;
      const center = this.shape._centerWorld || startWorld;
      const r = diameter / 2;
      ctx.fillStyle = "rgba(63,143,128,0.25)"; ctx.strokeStyle = "#56b8a5"; ctx.lineWidth = 2 / this.zoom;
      ctx.beginPath(); ctx.arc(center.x, center.y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      if (r > 0) this._originDot(center.x, center.y);
      const feet = Math.round((r / this.gridPx) * FEET_PER_GRID);
      this._shapeLabel(`${feet} ft radius`, center.x, center.y + r + 16 / this.zoom);
    } else if (kind === "cone") {
      const { origin, _dist = 0, _angle = 0 } = this.shape;
      const feet = Math.round(_dist / this.gridPx * FEET_PER_GRID);
      this._drawConeTriangle(this._coneVertices(origin.x, origin.y, _angle, _dist), `${feet} ft`);
    }
  }

  // Bounding-box overlap check used for auto cover application.
  tokenOverlapsCover(token) {
    const p = this._byId?.get(token.id) ? this._posOf(this._byId.get(token.id)) : token;
    const tw = this.gridToWorld(p.x, p.y);
    const tsize = this.gridToWorld(token.w || 1, token.h || 1);
    const cx1 = tw.x, cy1 = tw.y, cx2 = tw.x + tsize.x, cy2 = tw.y + tsize.y;
    for (const other of this.tokens) {
      if (other.id === token.id || other.kind !== "component" || !other.isCover) continue;
      const ow = this.gridToWorld(other.x, other.y);
      const osize = this.gridToWorld(other.w || 1, other.h || 1);
      const ox1 = ow.x, oy1 = ow.y, ox2 = ow.x + osize.x, oy2 = ow.y + osize.y;
      if (cx1 < ox2 && cx2 > ox1 && cy1 < oy2 && cy2 > oy1) return other.coverType || "half";
    }
    return null;
  }

  dispose() {
    if (this._viewKey) viewCache.set(this._viewKey, { pan: { ...this.pan }, zoom: this.zoom });
    cancelAnimationFrame(this._raf);
    this._resizeObserver.disconnect();
    window.removeEventListener("pointermove", this._onPointerMove);
    window.removeEventListener("pointerup", this._onPointerUp);
    this.canvas.remove();
  }
}
