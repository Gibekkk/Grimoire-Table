// Story planner: the DM's session log (prep and recaps), story arcs with their quests
// and progress, and a lore book (places, factions, NPCs, secrets…). Anything the DM
// marks as shared shows up read-only in the players' Journal tab.
// Data: campaigns/{cid}/story/{id} with type "session" | "arc" | "quest" | "lore".
import { db } from "../../db.js";
import { h, escapeHtml, toast } from "../../util.js";
import { confirmDialog } from "../../dialogs.js";
import { renderText } from "../../ai/markdown.js";

export const LORE_KINDS = { location: "Location", faction: "Faction", npc: "NPC", item: "Item", history: "History", deity: "Deity", creature: "Creature", secret: "Secret", other: "Other" };
export const QUEST_STATUS = { todo: "Not started", active: "In progress", done: "Done", failed: "Failed" };
export const ARC_STATUS = { active: "Active", dormant: "Dormant", complete: "Complete" };
export const SESSION_PLAN_TEMPLATE = "Strong start:\n\nScenes:\n- \n\nSecrets & clues:\n- \n\nLocations:\n\nNPCs:\n\nEncounters:\n\nTreasure:\n";

const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.title || "").localeCompare(b.title || "");
const askAi = (text) => window.dispatchEvent(new CustomEvent("gt:ai-ask", { detail: { text } }));
const md = (s) => renderText(String(s || ""));

export function mountStoryPanel(container, { campaignId, isDm }) {
  const wrap = h("div", { class: "story" });
  container.appendChild(wrap);
  let entries = [];
  const of = (type) => entries.filter(e => e.type === type);

  // Writes typed text a moment after the DM stops typing; flushed on unmount
  const pending = new Map();
  let timer = null;
  const flush = () => {
    clearTimeout(timer); timer = null;
    pending.forEach((patch, id) => db.story.update(campaignId, id, patch).catch(e => toast(e?.message || "Couldn't save", "error")));
    pending.clear();
  };
  const saveSoon = (id, patch) => {
    pending.set(id, { ...(pending.get(id) || {}), ...patch });
    const e = entries.find(x => x.id === id);
    if (e) Object.assign(e, patch);
    clearTimeout(timer); timer = setTimeout(flush, 600);
  };
  const saveNow = (id, patch) => { saveSoon(id, patch); flush(); };

  // Live updates rebuild the panel; the field being typed in keeps its focus, cursor and
  // scroll (found again by its aria-label and position), and so does the page scroll
  let drawn = false;
  let refreshLists = null; // lightweight refresh for filters that don't need a rebuild
  function draw() {
    const a = document.activeElement;
    let restore = null;
    if (drawn && a && wrap.contains(a) && a.getAttribute("aria-label")) {
      const sel = `[aria-label="${CSS.escape(a.getAttribute("aria-label"))}"]`;
      restore = { sel, i: [...wrap.querySelectorAll(sel)].indexOf(a), s: a.selectionStart, e: a.selectionEnd, top: a.scrollTop };
    }
    const scroller = wrap.closest(".main") || document.scrollingElement;
    const y = scroller?.scrollTop;
    drawn = true;
    wrap.innerHTML = "";
    refreshLists = null;
    if (isDm) drawDm(); else drawJournal();
    if (restore) {
      const el = [...wrap.querySelectorAll(restore.sel)][restore.i];
      if (el) { el.focus({ preventScroll: true }); try { if (restore.s != null) el.setSelectionRange(restore.s, restore.e); } catch { /* not a text field */ } el.scrollTop = restore.top; }
    }
    if (scroller && y != null) scroller.scrollTop = y;
  }

  // ---------------- DM ----------------
  const viewKey = `gt_story_view_${campaignId}`;
  let view = "sessions";
  try { view = sessionStorage.getItem(viewKey) || "sessions"; } catch { /* noop */ }
  let selected = null;
  let loreFilter = { kind: "all", q: "" };

  function drawDm() {
    const head = h("div", { class: "story-head" });
    const tabs = h("div", { class: "story-tabs" });
    [["sessions", "Sessions"], ["arcs", "Story arcs"], ["lore", "Lore"]].forEach(([id, label]) => {
      const b = h("button", { class: `chip-btn${view === id ? " active" : ""}`, type: "button" }, label);
      b.addEventListener("click", () => { flush(); view = id; try { sessionStorage.setItem(viewKey, id); } catch { /* noop */ } draw(); });
      tabs.appendChild(b);
    });
    head.appendChild(tabs);
    head.appendChild(h("span", { class: "meta" }, "👁 = shared with players in their Journal"));
    wrap.appendChild(head);
    const body = h("div", { class: "story-body" });
    wrap.appendChild(body);
    if (view === "arcs") drawArcs(body); else if (view === "lore") drawLore(body); else drawSessions(body);
  }

  // Sessions: list + editor
  function drawSessions(body) {
    const sessions = of("session").sort((a, b) => (b.number || 0) - (a.number || 0));
    if (!selected || !sessions.some(s => s.id === selected)) selected = (sessions.find(s => s.status !== "played") || sessions[0])?.id || null;
    const grid = h("div", { class: "story-split" });
    const listCol = h("div", { class: "story-list" });
    const add = h("button", { class: "btn primary sm", type: "button" }, "+ Plan next session");
    add.addEventListener("click", async () => {
      const number = Math.max(0, ...sessions.map(s => s.number || 0)) + 1;
      selected = await db.story.add(campaignId, { type: "session", number, title: "", date: "", status: "planned", plan: SESSION_PLAN_TEMPLATE, recap: "", questIds: [], revealed: false });
      draw();
    });
    listCol.appendChild(add);
    const items = h("div", { class: "story-items" });
    listCol.appendChild(items);
    const fillList = () => {
      items.innerHTML = "";
      if (!sessions.length) items.appendChild(h("p", { class: "meta" }, "No sessions yet. Plan your first one."));
      of("session").sort((a, b) => (b.number || 0) - (a.number || 0)).forEach(s => {
        const row = h("button", { class: `story-item${s.id === selected ? " active" : ""}`, type: "button" },
          `<b>Session ${escapeHtml(String(s.number ?? "?"))}</b>${s.title ? ` · ${escapeHtml(s.title)}` : ""}${s.revealed ? " 👁" : ""}
           <div class="meta">${s.status === "played" ? "Played" : "Planned"}${s.date ? ` · ${escapeHtml(s.date)}` : ""}</div>`);
        row.addEventListener("click", () => { flush(); selected = s.id; draw(); });
        items.appendChild(row);
      });
    };
    fillList();
    refreshLists = fillList;
    grid.appendChild(listCol);
    const ed = h("div", { class: "story-editor card" });
    grid.appendChild(ed);
    body.appendChild(grid);
    const s = sessions.find(x => x.id === selected);
    if (!s) { ed.appendChild(h("div", { class: "empty-state" }, "<h3>Session log</h3><p>Plan what's coming next, then write down what happened. Shared recaps become the players' journal.</p>")); return; }

    const row1 = h("div", { class: "story-row" });
    const num = h("input", { type: "number", min: "0", value: s.number ?? "", class: "story-num", "aria-label": "Session number" });
    num.addEventListener("input", () => saveSoon(s.id, { number: parseInt(num.value, 10) || 0 }));
    const title = h("input", { type: "text", value: s.title || "", placeholder: "Session title", "aria-label": "Session title", maxlength: "100" });
    title.addEventListener("input", () => saveSoon(s.id, { title: title.value }));
    const date = h("input", { type: "date", value: s.date || "", "aria-label": "Date" });
    date.addEventListener("change", () => saveNow(s.id, { date: date.value }));
    const status = h("select", { "aria-label": "Status" }, `<option value="planned">Planned</option><option value="played">Played</option>`);
    status.value = s.status || "planned";
    status.addEventListener("change", () => saveNow(s.id, { status: status.value }));
    row1.appendChild(num); row1.appendChild(title); row1.appendChild(date); row1.appendChild(status);
    ed.appendChild(row1);

    ed.appendChild(h("label", { class: "story-label" }, "Plan <span class=\"meta\">(only you see this)</span>"));
    const plan = h("textarea", { rows: "10", "aria-label": "Plan" });
    plan.value = s.plan || "";
    plan.addEventListener("input", () => saveSoon(s.id, { plan: plan.value }));
    ed.appendChild(plan);
    ed.appendChild(h("label", { class: "story-label" }, "Recap"));
    const recap = h("textarea", { rows: "6", placeholder: "What happened this session…", "aria-label": "Recap" });
    recap.value = s.recap || "";
    recap.addEventListener("input", () => saveSoon(s.id, { recap: recap.value }));
    ed.appendChild(recap);

    // Quests this session moves forward
    const quests = of("quest").sort(byOrder);
    if (quests.length) {
      ed.appendChild(h("label", { class: "story-label" }, "Quests in play"));
      const chips = h("div", { class: "story-chips" });
      quests.forEach(q => {
        const on = (s.questIds || []).includes(q.id);
        const c = h("button", { class: `chip-btn${on ? " active" : ""}`, type: "button", title: QUEST_STATUS[q.status] || "" }, escapeHtml(q.title || "Untitled"));
        c.addEventListener("click", () => {
          const ids = new Set(s.questIds || []);
          if (ids.has(q.id)) ids.delete(q.id); else ids.add(q.id);
          saveNow(s.id, { questIds: [...ids] });
          c.classList.toggle("active");
        });
        chips.appendChild(c);
      });
      ed.appendChild(chips);
    }

    const foot = h("div", { class: "story-foot" });
    foot.appendChild(shareToggle(s, "Players can read the title and recap"));
    foot.appendChild(h("span", { class: "spacer" }));
    const help = h("button", { class: "btn sm ghost", type: "button", title: "Opens the assistant with a request you can edit" }, "✦ Help me plan");
    help.addEventListener("click", () => askAi(`Help me prep session ${s.number}${s.title ? ` ("${s.title}")` : ""}. Use the story arcs, open quests, lore and last recap, and fill in my plan's sections (strong start, scenes, secrets & clues, locations, NPCs, encounters, treasure). My notes so far:\n${s.plan || "(none)"}`));
    const draft = h("button", { class: "btn sm ghost", type: "button", title: "Opens the assistant with a request you can edit" }, "✦ Polish the recap");
    draft.addEventListener("click", () => askAi(`Turn my notes from session ${s.number} into a short, vivid recap the players can read (past tense, no secrets they didn't learn). Notes:\n${s.recap || s.plan || "(none)"}`));
    const del = h("button", { class: "btn sm ghost danger", type: "button" }, "Delete");
    del.addEventListener("click", async () => { if (await confirmDialog(`Delete session ${s.number}?`, { okLabel: "Delete", danger: true })) { pending.delete(s.id); await db.story.remove(campaignId, s.id); selected = null; } });
    foot.appendChild(help); foot.appendChild(draft); foot.appendChild(del);
    ed.appendChild(foot);
  }

  function shareToggle(e, label) {
    const l = h("label", { class: "story-share", title: label });
    const cb = h("input", { type: "checkbox" });
    cb.checked = !!e.revealed;
    cb.addEventListener("change", () => saveNow(e.id, { revealed: cb.checked }));
    l.appendChild(cb);
    l.appendChild(h("span", {}, `👁 ${escapeHtml(label)}`));
    return l;
  }

  // Arcs with their quests, and quests that belong to no arc
  function drawArcs(body) {
    const bar = h("div", { class: "story-row" });
    const nameIn = h("input", { type: "text", placeholder: "New story arc, e.g. The Drowned Crown", "aria-label": "New arc title", maxlength: "100" });
    const add = h("button", { class: "btn primary sm", type: "button" }, "+ Add arc");
    const addArc = async () => {
      const t = nameIn.value.trim();
      if (!t) { nameIn.focus(); return; }
      nameIn.value = "";
      await db.story.add(campaignId, { type: "arc", title: t, summary: "", status: "active", order: of("arc").length, revealed: false });
    };
    add.addEventListener("click", addArc);
    nameIn.addEventListener("keydown", (e) => { if (e.key === "Enter") addArc(); });
    bar.appendChild(nameIn); bar.appendChild(add);
    body.appendChild(bar);
    const arcs = of("arc").sort(byOrder);
    if (!arcs.length && !of("quest").length) body.appendChild(h("div", { class: "empty-state" }, "<h3>Story arcs</h3><p>Group your plot into arcs, break each into quests or beats, and track how far the party has come.</p>"));
    arcs.forEach(a => body.appendChild(arcCard(a)));
    const loose = of("quest").filter(q => !q.arcId || !arcs.some(a => a.id === q.arcId));
    if (loose.length || arcs.length) body.appendChild(arcCard(null, loose));
  }

  function progress(quests) {
    const counted = quests.filter(q => q.status !== "failed");
    const done = counted.filter(q => q.status === "done").length;
    const pct = counted.length ? Math.round(100 * done / counted.length) : 0;
    return h("div", { class: "story-progress", title: `${done} of ${counted.length} done` }, `<div style="width:${pct}%"></div><span>${done}/${counted.length}</span>`);
  }

  function arcCard(a, looseQuests) {
    const quests = a ? of("quest").filter(q => q.arcId === a.id).sort(byOrder) : looseQuests.sort(byOrder);
    const card = h("div", { class: `card story-arc${a?.status === "complete" ? " is-complete" : ""}` });
    const top = h("div", { class: "story-row" });
    if (a) {
      const t = h("input", { type: "text", value: a.title || "", class: "story-arc-title", "aria-label": "Arc title", maxlength: "100" });
      t.addEventListener("input", () => saveSoon(a.id, { title: t.value }));
      const st = h("select", { "aria-label": "Arc status" }, Object.entries(ARC_STATUS).map(([k, v]) => `<option value="${k}">${v}</option>`).join(""));
      st.value = a.status || "active";
      st.addEventListener("change", () => saveNow(a.id, { status: st.value }));
      top.appendChild(t); top.appendChild(st); top.appendChild(progress(quests));
    } else {
      top.appendChild(h("h4", { class: "story-arc-title" }, "Loose threads"));
      top.appendChild(progress(quests));
    }
    card.appendChild(top);
    if (a) {
      const sum = h("textarea", { rows: "2", placeholder: "What this arc is about, where it's heading…", "aria-label": "Arc summary" });
      sum.value = a.summary || "";
      sum.addEventListener("input", () => saveSoon(a.id, { summary: sum.value }));
      card.appendChild(sum);
    }
    const list = h("div", { class: "story-quests" });
    quests.forEach((q, i) => list.appendChild(questRow(q, quests, i)));
    card.appendChild(list);
    const addRow = h("div", { class: "story-row" });
    const qIn = h("input", { type: "text", placeholder: "Add a quest or story beat…", "aria-label": "New quest", maxlength: "140" });
    const addQ = async () => {
      const t = qIn.value.trim();
      if (!t) return;
      qIn.value = "";
      await db.story.add(campaignId, { type: "quest", arcId: a?.id || null, title: t, details: "", status: "todo", order: quests.length, revealed: false });
    };
    qIn.addEventListener("keydown", (e) => { if (e.key === "Enter") addQ(); });
    const qBtn = h("button", { class: "btn sm ghost", type: "button" }, "Add");
    qBtn.addEventListener("click", addQ);
    addRow.appendChild(qIn); addRow.appendChild(qBtn);
    card.appendChild(addRow);
    if (a) {
      const foot = h("div", { class: "story-foot" });
      foot.appendChild(shareToggle(a, "Players see this arc and its shared quests"));
      foot.appendChild(h("span", { class: "spacer" }));
      const del = h("button", { class: "btn sm ghost danger", type: "button" }, "Delete arc");
      del.addEventListener("click", async () => {
        if (!(await confirmDialog(`Delete the arc "${a.title}"? Its ${quests.length} quests move to Loose threads.`, { okLabel: "Delete", danger: true }))) return;
        await Promise.all(quests.map(q => db.story.update(campaignId, q.id, { arcId: null })));
        await db.story.remove(campaignId, a.id);
      });
      foot.appendChild(del);
      card.appendChild(foot);
    }
    return card;
  }

  function questRow(q, siblings, i) {
    const row = h("div", { class: `story-quest is-${q.status || "todo"}` });
    const line = h("div", { class: "story-row" });
    const st = h("select", { class: "story-qstatus", "aria-label": "Quest status" }, Object.entries(QUEST_STATUS).map(([k, v]) => `<option value="${k}">${v}</option>`).join(""));
    st.value = q.status || "todo";
    st.addEventListener("change", () => { saveNow(q.id, { status: st.value }); row.className = `story-quest is-${st.value}`; });
    const t = h("input", { type: "text", value: q.title || "", "aria-label": "Quest title", maxlength: "140" });
    t.addEventListener("input", () => saveSoon(q.id, { title: t.value }));
    const more = h("button", { class: "icon-btn", type: "button", title: "Details" }, "⋯");
    const up = h("button", { class: "icon-btn", type: "button", title: "Move up", disabled: i === 0 ? "" : null }, "↑");
    const down = h("button", { class: "icon-btn", type: "button", title: "Move down", disabled: i === siblings.length - 1 ? "" : null }, "↓");
    const swap = (j) => { const o = siblings[j]; if (!o) return; saveSoon(q.id, { order: j }); saveNow(o.id, { order: i }); draw(); };
    up.addEventListener("click", () => swap(i - 1));
    down.addEventListener("click", () => swap(i + 1));
    const eye = h("button", { class: `icon-btn${q.revealed ? " on" : ""}`, type: "button", title: q.revealed ? "Shared with players (click to hide)" : "Hidden from players (click to share)" }, q.revealed ? "👁" : "◌");
    eye.addEventListener("click", () => { saveNow(q.id, { revealed: !q.revealed }); draw(); });
    const del = h("button", { class: "icon-btn", type: "button", title: "Delete" }, "✕");
    del.addEventListener("click", async () => { if (await confirmDialog(`Delete "${q.title}"?`, { okLabel: "Delete", danger: true })) db.story.remove(campaignId, q.id); });
    [st, t, more, up, down, eye, del].forEach(x => line.appendChild(x));
    row.appendChild(line);
    const det = h("div", { class: "story-qdetails", hidden: q.details ? null : "" });
    const arcSel = h("select", { "aria-label": "Arc" }, `<option value="">Loose thread</option>${of("arc").sort(byOrder).map(a => `<option value="${a.id}">${escapeHtml(a.title || "Untitled arc")}</option>`).join("")}`);
    arcSel.value = q.arcId || "";
    arcSel.addEventListener("change", () => { saveNow(q.id, { arcId: arcSel.value || null }); draw(); });
    const d = h("textarea", { rows: "2", placeholder: "Details, hooks, rewards, who's involved…", "aria-label": "Quest details" });
    d.value = q.details || "";
    d.addEventListener("input", () => saveSoon(q.id, { details: d.value }));
    det.appendChild(arcSel); det.appendChild(d);
    more.addEventListener("click", () => { det.hidden = !det.hidden; if (!det.hidden) d.focus(); });
    row.appendChild(det);
    return row;
  }

  // Lore book: filter + cards + editor
  function drawLore(body) {
    const bar = h("div", { class: "story-row story-lore-bar" });
    const search = h("input", { type: "search", placeholder: "Search lore…", value: loreFilter.q, "aria-label": "Search lore" });
    const add = h("button", { class: "btn primary sm", type: "button" }, "+ New lore");
    add.addEventListener("click", () => openLore(null));
    bar.appendChild(search); bar.appendChild(add);
    body.appendChild(bar);
    const kinds = h("div", { class: "story-chips" });
    [["all", "All"], ...Object.entries(LORE_KINDS)].forEach(([k, label]) => {
      const n = k === "all" ? of("lore").length : of("lore").filter(l => l.kind === k).length;
      if (k !== "all" && !n) return;
      const c = h("button", { class: `chip-btn${loreFilter.kind === k ? " active" : ""}`, type: "button" }, `${escapeHtml(label)} ${n}`);
      c.addEventListener("click", () => { loreFilter.kind = k; draw(); });
      kinds.appendChild(c);
    });
    body.appendChild(kinds);
    const grid = h("div", { class: "story-lore-grid" });
    body.appendChild(grid);
    const fill = () => {
      grid.innerHTML = "";
      const q = loreFilter.q.toLowerCase();
      const list = of("lore").filter(l => (loreFilter.kind === "all" || l.kind === loreFilter.kind)
        && (!q || [l.title, l.summary, l.body, ...(l.tags || [])].join(" ").toLowerCase().includes(q)))
        .sort((a, b) => String(a.title || "").localeCompare(b.title || ""));
      if (!list.length) grid.appendChild(h("p", { class: "meta" }, of("lore").length ? "Nothing matches." : "Your world's places, factions, people and secrets live here. Add the first entry."));
      list.forEach(l => {
        const c = h("button", { class: "story-lore-card", type: "button" },
          `<div class="story-lore-top"><span class="badge rune">${escapeHtml(LORE_KINDS[l.kind] || "Other")}</span>${l.revealed ? '<span title="Shared with players">👁</span>' : ""}</div>
           <b>${escapeHtml(l.title || "Untitled")}</b>
           <div class="meta">${escapeHtml((l.summary || l.body || "").slice(0, 160))}</div>
           ${(l.tags || []).length ? `<div class="story-tags">${l.tags.map(t => `<span>#${escapeHtml(t)}</span>`).join("")}</div>` : ""}`);
        c.addEventListener("click", () => openLore(l));
        grid.appendChild(c);
      });
    };
    search.addEventListener("input", () => { loreFilter.q = search.value; fill(); });
    fill();
    refreshLists = fill;
  }

  function openLore(l) {
    const overlay = h("div", { class: "modal-overlay" });
    const box = h("form", { class: "modal-box story-lore-form", role: "dialog", "aria-label": l ? "Edit lore" : "New lore" });
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    const close = () => { overlay.remove(); document.removeEventListener("keydown", onKey); };
    const onKey = (e) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", onKey);
    box.appendChild(h("h3", {}, l ? "Edit lore" : "New lore"));
    const row = h("div", { class: "story-row" });
    const kind = h("select", { "aria-label": "Kind" }, Object.entries(LORE_KINDS).map(([k, v]) => `<option value="${k}">${v}</option>`).join(""));
    kind.value = l?.kind || (loreFilter.kind !== "all" ? loreFilter.kind : "location");
    const title = h("input", { type: "text", value: l?.title || "", placeholder: "Name", "aria-label": "Name", maxlength: "100", required: "" });
    row.appendChild(kind); row.appendChild(title);
    box.appendChild(row);
    const summary = h("input", { type: "text", value: l?.summary || "", placeholder: "One-line summary", "aria-label": "Summary", maxlength: "200" });
    box.appendChild(summary);
    const body = h("textarea", { rows: "10", placeholder: "Details, history, connections, secrets…", "aria-label": "Details" });
    body.value = l?.body || "";
    box.appendChild(body);
    const tags = h("input", { type: "text", value: (l?.tags || []).join(", "), placeholder: "Tags, comma separated (e.g. sword coast, act 2)", "aria-label": "Tags" });
    box.appendChild(tags);
    const share = h("label", { class: "story-share" });
    const cb = h("input", { type: "checkbox" });
    cb.checked = !!l?.revealed;
    share.appendChild(cb); share.appendChild(h("span", {}, "👁 Players can read this entry (keep secrets in a separate, unshared entry)"));
    box.appendChild(share);
    const foot = h("div", { class: "story-foot" });
    if (l) {
      const del = h("button", { class: "btn sm ghost danger", type: "button" }, "Delete");
      del.addEventListener("click", async () => { if (await confirmDialog(`Delete "${l.title}"?`, { okLabel: "Delete", danger: true })) { await db.story.remove(campaignId, l.id); close(); } });
      foot.appendChild(del);
      const ai = h("button", { class: "btn sm ghost", type: "button" }, "✦ Expand with the assistant");
      ai.addEventListener("click", () => { close(); askAi(`Expand this ${LORE_KINDS[l.kind] || "lore"} entry for my campaign, consistent with the rest of my lore and story: give history, notable people, hooks and one secret. Entry: ${l.title}. ${l.summary || ""}\n${l.body || ""}`); });
      foot.appendChild(ai);
    }
    foot.appendChild(h("span", { class: "spacer" }));
    const cancel = h("button", { class: "btn ghost", type: "button" }, "Cancel");
    cancel.addEventListener("click", close);
    foot.appendChild(cancel);
    foot.appendChild(h("button", { class: "btn primary", type: "submit" }, "Save"));
    box.appendChild(foot);
    box.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!title.value.trim()) { title.focus(); return; }
      const data = { kind: kind.value, title: title.value.trim(), summary: summary.value.trim(), body: body.value, tags: tags.value.split(",").map(t => t.trim()).filter(Boolean).slice(0, 12), revealed: cb.checked };
      try {
        if (l) await db.story.update(campaignId, l.id, data); else await db.story.add(campaignId, { type: "lore", ...data });
        close();
      } catch (err) { toast(err?.message || "Couldn't save", "error"); }
    });
    setTimeout(() => title.focus(), 0);
  }

  // ---------------- Players: the Journal ----------------
  let journalQ = "";
  function drawJournal() {
    const sessions = of("session").sort((a, b) => (b.number || 0) - (a.number || 0));
    const arcs = of("arc").sort(byOrder);
    const quests = of("quest").sort(byOrder);
    const lore = of("lore").sort((a, b) => String(a.title || "").localeCompare(b.title || ""));
    if (!sessions.length && !arcs.length && !quests.length && !lore.length) {
      wrap.appendChild(h("div", { class: "empty-state" }, "<h3>Campaign journal</h3><p>Session recaps, quests and lore your DM shares will appear here.</p>"));
      return;
    }
    const cols = h("div", { class: "story-journal" });
    const left = h("div", {});
    left.appendChild(h("h3", {}, "Sessions"));
    if (!sessions.length) left.appendChild(h("p", { class: "meta" }, "No recaps shared yet."));
    sessions.forEach(s => left.appendChild(h("div", { class: "card story-recap" }, `<div class="story-recap-head"><b>Session ${escapeHtml(String(s.number ?? ""))}${s.title ? `: ${escapeHtml(s.title)}` : ""}</b><span class="meta">${escapeHtml(s.date || "")}</span></div>${md(s.recap) || '<p class="meta">No recap yet.</p>'}`)));
    const right = h("div", {});
    right.appendChild(h("h3", {}, "Quests"));
    const questList = (list) => list.map(q => `<li class="is-${q.status || "todo"}"><span class="story-qbadge">${escapeHtml(QUEST_STATUS[q.status] || "")}</span> ${escapeHtml(q.title || "")}${q.details ? `<div class="meta">${escapeHtml(q.details)}</div>` : ""}</li>`).join("");
    arcs.forEach(a => {
      const qs = quests.filter(q => q.arcId === a.id);
      const card = h("div", { class: "card story-arc" }, `<div class="story-row"><b class="story-arc-title">${escapeHtml(a.title || "")}</b><span class="badge">${escapeHtml(ARC_STATUS[a.status] || "")}</span></div>${a.summary ? `<p>${escapeHtml(a.summary)}</p>` : ""}<ul class="story-jquests">${questList(qs)}</ul>`);
      if (qs.length) card.firstChild.appendChild(progress(qs));
      right.appendChild(card);
    });
    const other = quests.filter(q => !arcs.some(a => a.id === q.arcId));
    if (other.length) right.appendChild(h("div", { class: "card story-arc" }, `<b class="story-arc-title">Other quests</b><ul class="story-jquests">${questList(other)}</ul>`));
    if (!arcs.length && !other.length) right.appendChild(h("p", { class: "meta" }, "No quests shared yet."));
    right.appendChild(h("h3", {}, "Lore"));
    const search = h("input", { type: "search", placeholder: "Search lore…", value: journalQ, "aria-label": "Search lore" });
    const grid = h("div", { class: "story-lore-grid" });
    const fill = () => {
      grid.innerHTML = "";
      const q = journalQ.toLowerCase();
      const list = lore.filter(l => !q || [l.title, l.summary, l.body, ...(l.tags || [])].join(" ").toLowerCase().includes(q));
      if (!list.length) grid.appendChild(h("p", { class: "meta" }, lore.length ? "Nothing matches." : "No lore shared yet."));
      list.forEach(l => {
        const c = h("details", { class: "story-lore-card" }, `<summary><span class="badge rune">${escapeHtml(LORE_KINDS[l.kind] || "Other")}</span> <b>${escapeHtml(l.title || "")}</b><div class="meta">${escapeHtml(l.summary || "")}</div></summary>${md(l.body)}`);
        grid.appendChild(c);
      });
    };
    search.addEventListener("input", () => { journalQ = search.value; fill(); });
    fill();
    refreshLists = fill;
    right.appendChild(search); right.appendChild(grid);
    cols.appendChild(left); cols.appendChild(right);
    wrap.appendChild(cols);
  }

  // Subscribed last: the demo backend calls back at once, before later declarations exist
  const unsub = isDm
    ? db.story.subscribe(campaignId, (list) => { entries = list.map(e => ({ ...e, ...(pending.get(e.id) || {}) })); draw(); })
    : db.story.subscribeRevealed(campaignId, (list) => { entries = list; draw(); });
  return () => { flush(); unsub(); };
}

// A text summary of the story for the AI assistant (the DM sees everything; players only
// what's shared, which is all their query returns)
export function storySummary(entries, isDm) {
  const of = (t) => entries.filter(e => e.type === t);
  const lines = [];
  const arcs = of("arc").sort(byOrder), quests = of("quest").sort(byOrder);
  arcs.forEach(a => {
    lines.push(`Arc "${a.title}" (${ARC_STATUS[a.status] || a.status || "active"})${a.summary ? `: ${a.summary.slice(0, 300)}` : ""}`);
    quests.filter(q => q.arcId === a.id).forEach(q => lines.push(`  - [${QUEST_STATUS[q.status] || "Not started"}] ${q.title}${q.details ? `: ${q.details.slice(0, 200)}` : ""}`));
  });
  const loose = quests.filter(q => !arcs.some(a => a.id === q.arcId));
  if (loose.length) { lines.push("Loose threads:"); loose.forEach(q => lines.push(`  - [${QUEST_STATUS[q.status] || "Not started"}] ${q.title}${q.details ? `: ${q.details.slice(0, 200)}` : ""}`)); }
  const sessions = of("session").sort((a, b) => (b.number || 0) - (a.number || 0));
  const played = sessions.filter(s => s.status === "played" || !isDm).slice(0, 3);
  played.forEach(s => lines.push(`Session ${s.number}${s.title ? ` "${s.title}"` : ""}${s.date ? ` (${s.date})` : ""} recap: ${(s.recap || "(none)").slice(0, 700)}`));
  const next = isDm ? sessions.filter(s => s.status !== "played").sort((a, b) => (a.number || 0) - (b.number || 0))[0] : null;
  if (next) lines.push(`Next session ${next.number}${next.title ? ` "${next.title}"` : ""} plan: ${(next.plan || "(empty)").slice(0, 900)}`);
  const lore = of("lore");
  if (lore.length) lines.push(`Lore (${lore.length}):\n${lore.slice(0, 40).map(l => `  - ${LORE_KINDS[l.kind] || "Other"}: ${l.title}${isDm && !l.revealed ? " (secret from players)" : ""}${l.summary ? `: ${l.summary.slice(0, 160)}` : ""}`).join("\n")}`);
  return lines.join("\n");
}
