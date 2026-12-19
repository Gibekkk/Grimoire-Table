// The floating assistant: a button in the bottom-right corner on every page that opens
// a chat with one of the user's AI assistants (picked from their list). It can see what
// the user has open (if they let it) and propose things to create as action cards.
import { h, escapeHtml, toast } from "../util.js";
import { navigate } from "../router.js";
import { listAssistants, defaultAssistant, loadChat, saveChat, loadPrefs, savePrefs, saveAssistant } from "./store.js";
import { TOOLS, runTool, toolLabel, retrievalContext, bookList } from "./knowledge.js";
import { PROVIDERS, streamChat } from "./providers.js";
import { gatherContext } from "./context.js";
import { SYSTEM_PROMPT, availableActions, parseAction, actionCard } from "./actions.js";
import { splitFences, renderText, renderCode } from "./markdown.js";

const OPEN_KEY = "gt_ai_open";

export function mountAiChat(root, user) {
  document.body.classList.add("has-ai-fab");
  const prefs = loadPrefs(user.uid);
  let messages = loadChat(user.uid);
  let busy = null; // AbortController while a reply streams

  const fab = h("button", { class: "ai-fab", type: "button", title: "AI assistant", "aria-label": "Open the AI assistant" },
    `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/><path d="M9 10h.01M12 10h.01M15 10h.01"/></svg>`);
  const panel = h("section", { class: "ai-panel", role: "dialog", "aria-label": "AI assistant", hidden: "" });
  root.appendChild(fab);
  root.appendChild(panel);

  // Header: which assistant, settings, new chat, close
  const head = h("div", { class: "ai-head" });
  const pick = h("select", { class: "ai-pick", "aria-label": "Assistant" });
  const gear = h("button", { class: "icon-btn", type: "button", title: "Manage AI assistants" }, "⚙");
  const fresh = h("button", { class: "icon-btn", type: "button", title: "New chat" }, "＋");
  const close = h("button", { class: "icon-btn", type: "button", title: "Close (Esc)" }, "✕");
  head.appendChild(h("span", { class: "ai-title" }, "Assistant"));
  head.appendChild(pick); head.appendChild(fresh); head.appendChild(gear); head.appendChild(close);

  const ctxBar = h("label", { class: "ai-ctx", title: "Send a summary of the page you have open (character, campaign, map) with each message" });
  const ctxBox = h("input", { type: "checkbox" });
  ctxBox.checked = prefs.shareContext !== false;
  const ctxText = h("span", {}, "Share what's on screen");
  ctxBar.appendChild(ctxBox); ctxBar.appendChild(ctxText);

  const list = h("div", { class: "ai-messages", "aria-live": "polite" });
  const empty = h("div", { class: "ai-empty" });
  const form = h("form", { class: "ai-compose" });
  const input = h("textarea", { rows: "2", placeholder: "Ask about rules, your character, or (as DM) have it make monsters, NPCs and maps…", "aria-label": "Message" });
  const send = h("button", { class: "btn primary", type: "submit" }, "Send");
  form.appendChild(input); form.appendChild(send);
  panel.appendChild(head); panel.appendChild(ctxBar); panel.appendChild(list); panel.appendChild(empty); panel.appendChild(form);

  const assistants = () => listAssistants(user.uid);
  const current = () => assistants().find(a => a.id === prefs.assistantId) || defaultAssistant(user.uid);

  function fillPicker() {
    const all = assistants();
    pick.innerHTML = "";
    all.forEach(a => pick.appendChild(h("option", { value: a.id }, escapeHtml(`${a.name} · ${PROVIDERS[a.provider]?.label || a.provider}`))));
    const cur = current();
    if (cur) pick.value = cur.id;
    pick.hidden = !all.length;
    const none = !all.length;
    empty.hidden = !none; list.hidden = none; form.hidden = none; ctxBar.hidden = none;
    if (none) {
      empty.innerHTML = `<p><b>No AI assistant yet.</b></p><p class="meta">Add one with your own API key from Claude, OpenAI, Gemini, OpenRouter, or a server you run (Open WebUI, Ollama, LM Studio…). Keys stay in this browser.</p>`;
      const add = h("button", { class: "btn primary", type: "button" }, "Add an AI assistant");
      add.addEventListener("click", () => { navigate("/ai"); });
      empty.appendChild(add);
    }
  }
  pick.addEventListener("change", () => { prefs.assistantId = pick.value; savePrefs(user.uid, prefs); });
  ctxBox.addEventListener("change", () => { prefs.shareContext = ctxBox.checked; savePrefs(user.uid, prefs); refreshContextLabel(); });
  gear.addEventListener("click", () => navigate("/ai"));
  fresh.addEventListener("click", () => {
    if (busy) busy.abort();
    messages = []; saveChat(user.uid, messages); draw();
    input.focus();
  });

  async function refreshContextLabel() {
    if (!ctxBox.checked) { ctxText.textContent = "Share what's on screen (off)"; return; }
    const c = await gatherContext();
    ctxText.textContent = c.labels.length ? `Share what's on screen: ${c.labels.join(", ")}` : "Share what's on screen (nothing open)";
  }

  // ---------------- Messages ----------------
  const getContext = () => gatherContext();
  function bubble(m) {
    const el = h("div", { class: `ai-msg ai-${m.role}${m.failed ? " ai-failed" : ""}` });
    if (m.role === "user") { el.innerHTML = renderText(m.text); return el; }
    if (m.by) el.appendChild(h("div", { class: "ai-by" }, escapeHtml(m.by)));
    if (m.steps?.length) el.appendChild(h("div", { class: "ai-steps" }, m.steps.map(s => `<span>🔎 ${escapeHtml(s)}</span>`).join("")));
    const body = h("div", { class: "ai-body" });
    m.acts = m.acts || {};
    splitFences(m.text || "").forEach((part, i) => {
      if (part.type === "text") { body.insertAdjacentHTML("beforeend", renderText(part.text)); return; }
      if (part.lang === "grimoire") {
        if (part.open) { body.appendChild(h("div", { class: "ai-action ai-drafting" }, "Drafting…")); return; }
        const a = parseAction(part.text);
        if (a) { body.appendChild(actionCard(a, { user, getContext, state: (m.acts[i] ||= {}), onDone: () => saveChat(user.uid, messages) })); return; }
      }
      body.insertAdjacentHTML("beforeend", renderCode(part.text, part.lang));
    });
    if (m.error) body.appendChild(h("div", { class: "ai-error" }, escapeHtml(m.error)));
    if (m.pending && !m.text) body.appendChild(h("div", { class: "ai-typing" }, "<span></span><span></span><span></span>"));
    el.appendChild(body);
    return el;
  }
  function draw() {
    list.innerHTML = "";
    if (!messages.length) list.appendChild(h("div", { class: "ai-hint meta" }, "Ask anything about the game. As a DM, try “Make a CR 3 swamp hag homebrew monster” or “Draw a 20×15 flooded crypt map”."));
    messages.forEach(m => list.appendChild(bubble(m)));
    list.scrollTop = list.scrollHeight;
  }
  let drawQueued = false;
  const drawSoon = () => { if (drawQueued) return; drawQueued = true; requestAnimationFrame(() => { drawQueued = false; draw(); }); };

  // What goes to the model: each user turn exactly as it was first sent, failed turns left out
  function apiHistory() {
    const out = [];
    messages.forEach((m, i) => {
      if (m.role === "user") {
        const reply = messages[i + 1];
        if (m.failed || !reply || reply.role !== "assistant" || !reply.text) return;
        out.push({ role: "user", content: m.sent || m.text });
        out.push({ role: "assistant", content: reply.text });
      }
    });
    return out;
  }

  async function ask(text) {
    const a = current();
    if (!a) { toast("Add an AI assistant first", "error"); return; }
    const ctx = await gatherContext();
    const acts = availableActions(ctx);
    const stamp = new Date().toLocaleString();
    let books = [];
    try { books = await bookList(); } catch { /* none */ }
    const library = `Library: the app's rules data${books.length ? ` and the full text of ${books.map(b => `${b.title} (${b.short})`).join(", ")}` : " (no rulebook text available on this device)"}.`;
    const context = ctxBox.checked && ctx.text
      ? `Page context (${stamp}):\n${ctx.text}\n\n${library}\nAvailable actions: ${acts.join(", ")}`
      : `Page context: not shared.\n\n${library}\nAvailable actions: ${acts.join(", ")}`;
    const userMsg = { role: "user", text, sent: `${context}\n\n---\n\n${text}`, at: Date.now() };
    const reply = { role: "assistant", text: "", by: a.name, at: Date.now(), pending: true, steps: [] };
    const lookup = { user, campaignId: ctx.campaignId };
    const history = apiHistory();
    messages.push(userMsg, reply);
    draw();
    busy = new AbortController();
    send.textContent = "Stop"; send.classList.remove("primary");
    try {
      const opts = {
        system: SYSTEM_PROMPT, messages: [...history, { role: "user", content: userMsg.sent }], signal: busy.signal,
        tools: TOOLS, runTool: (name, input) => runTool(name, input, lookup),
        onStep: (name, input) => { reply.steps.push(toolLabel(name, input)); drawSoon(); },
        // Models without tool calling get the top search hits for the question instead
        fallbackContext: () => retrievalContext(text, lookup).catch(() => ""),
        onToolsUnsupported: () => { saveAssistant(user.uid, { ...a, noTools: true }); }
      };
      for await (const chunk of streamChat(a, opts)) {
        reply.text += chunk;
        drawSoon();
      }
      if (!reply.text && !busy.signal.aborted) throw new Error(`${a.name} sent an empty reply.`);
    } catch (e) {
      reply.error = e?.message || String(e);
      if (!reply.text) userMsg.failed = true;
    } finally {
      delete reply.pending;
      if (busy?.signal.aborted && reply.text) reply.text += "\n\n_(stopped)_";
      if (busy?.signal.aborted && !reply.text) userMsg.failed = true;
      busy = null;
      send.textContent = "Send"; send.classList.add("primary");
      saveChat(user.uid, messages);
      draw();
    }
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (busy) { busy.abort(); return; }
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    ask(text);
  });
  input.addEventListener("keydown", (e) => {
    e.stopPropagation(); // keep the VTT's single-key shortcuts out of the chat box
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
    if (e.key === "Escape") toggle(false);
  });

  // ---------------- Open / close ----------------
  function toggle(open) {
    panel.hidden = !open;
    fab.classList.toggle("open", open);
    fab.setAttribute("aria-expanded", String(open));
    try { sessionStorage.setItem(OPEN_KEY, open ? "1" : "0"); } catch { /* noop */ }
    if (open) { fillPicker(); draw(); refreshContextLabel(); setTimeout(() => input.focus(), 0); }
  }
  fab.addEventListener("click", () => toggle(panel.hidden));
  close.addEventListener("click", () => toggle(false));
  panel.addEventListener("keydown", (e) => { if (e.key === "Escape") toggle(false); });
  window.addEventListener("gt:ai-changed", () => { if (!panel.hidden) fillPicker(); });
  // Other views open the chat with a request ready to edit and send ("✦ Help me plan")
  window.addEventListener("gt:ai-ask", (e) => {
    toggle(true);
    if (!assistants().length) return;
    input.value = String(e.detail?.text || "");
    setTimeout(() => { input.focus(); input.setSelectionRange(input.value.length, input.value.length); input.scrollTop = input.scrollHeight; }, 0);
  });
  window.addEventListener("hashchange", () => { if (!panel.hidden) setTimeout(refreshContextLabel, 800); });
  try { if (sessionStorage.getItem(OPEN_KEY) === "1") toggle(true); } catch { /* noop */ }
}
