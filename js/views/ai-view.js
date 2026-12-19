// AI Assistants: the user's list of AI connections (any number, each with its own name,
// provider, model and key). The one marked default opens in the chat button; the chat
// can switch between them. Keys are kept in this browser only.
import { h, escapeHtml, toast } from "../util.js";
import { getCurrentUser } from "../auth.js";
import { confirmDialog } from "../dialogs.js";
import { PROVIDERS, listModels, testAssistant } from "../ai/providers.js";
import { listAssistants, saveAssistant, removeAssistant, setDefaultAssistant, newAssistantId } from "../ai/store.js";
import { bookList, importBookPdf, removeImportedBook, searchKnowledge } from "../ai/knowledge.js";

const masked = (k) => k ? `${k.slice(0, 4)}…${k.slice(-4)}` : "no key";

// Add / edit form. Resolves to the saved assistant or null.
function openAssistantForm(user, existing = null) {
  const a = existing ? { ...existing } : { id: newAssistantId(), name: "", provider: "anthropic", model: PROVIDERS.anthropic.defaultModel, apiKey: "", baseUrl: "" };
  return new Promise(resolve => {
    const overlay = h("div", { class: "modal-overlay" });
    const box = h("form", { class: "modal-box ai-form", role: "dialog", "aria-label": existing ? "Edit AI assistant" : "Add AI assistant" });
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    const done = (r) => { overlay.remove(); document.removeEventListener("keydown", onKey); resolve(r); };
    const onKey = (e) => { if (e.key === "Escape") done(null); };
    document.addEventListener("keydown", onKey);

    box.appendChild(h("h3", {}, existing ? "Edit AI assistant" : "Add AI assistant"));
    const field = (label, el, hint) => {
      const row = h("div", { class: "ai-form-row" });
      row.appendChild(h("label", {}, escapeHtml(label)));
      row.appendChild(el);
      if (hint !== undefined) row.appendChild(h("div", { class: "meta ai-form-hint" }, hint));
      box.appendChild(row);
      return row;
    };
    const nameIn = h("input", { type: "text", value: a.name, placeholder: "e.g. Rules Sage, DM Helper", maxlength: "40", required: "" });
    field("Name", nameIn);
    const provSel = h("select", {});
    Object.entries(PROVIDERS).forEach(([id, p]) => provSel.appendChild(h("option", { value: id, selected: id === a.provider ? "selected" : null }, escapeHtml(p.label))));
    field("Provider", provSel);
    const keyWrap = h("div", { class: "ai-key" });
    const keyIn = h("input", { type: "password", value: a.apiKey || "", placeholder: "API key", autocomplete: "off", spellcheck: "false" });
    const eye = h("button", { type: "button", class: "btn sm ghost", title: "Show or hide the key" }, "Show");
    eye.addEventListener("click", () => { keyIn.type = keyIn.type === "password" ? "text" : "password"; eye.textContent = keyIn.type === "password" ? "Show" : "Hide"; });
    keyWrap.appendChild(keyIn); keyWrap.appendChild(eye);
    const keyRow = field("API key", keyWrap, "");
    const urlIn = h("input", { type: "url", value: a.baseUrl || "", placeholder: "" });
    const urlRow = field("Address", urlIn, "");
    const modelWrap = h("div", { class: "ai-model" });
    const modelIn = h("input", { type: "text", value: a.model || "", placeholder: "Model name", list: `${a.id}-models`, required: "" });
    const modelList = h("datalist", { id: `${a.id}-models` });
    const loadBtn = h("button", { type: "button", class: "btn sm ghost", title: "Ask the provider which models this key can use" }, "Load models");
    modelWrap.appendChild(modelIn); modelWrap.appendChild(modelList); modelWrap.appendChild(loadBtn);
    field("Model", modelWrap);

    const draft = () => ({ ...a, name: nameIn.value.trim(), provider: provSel.value, apiKey: keyIn.value.trim(), baseUrl: urlIn.value.trim(), model: modelIn.value.trim() });
    function syncProvider(first) {
      const p = PROVIDERS[provSel.value];
      keyRow.querySelector(".ai-form-hint").innerHTML = `${p.key ? "Stored only in this browser and sent only to this provider." : "Usually not needed for a local server; leave empty unless yours asks for one."}${p.keyUrl ? ` <a href="${p.keyUrl}" target="_blank" rel="noopener noreferrer">Get a key</a>` : ""}`;
      urlRow.hidden = !p.editUrl;
      urlIn.placeholder = p.baseUrl || "https://your-server/v1";
      if (!first) urlIn.value = p.editUrl ? p.baseUrl : "";
      else if (p.editUrl && !urlIn.value) urlIn.value = p.baseUrl;
      urlRow.querySelector(".ai-form-hint").textContent = p.hint || "";
      modelList.innerHTML = "";
      (p.models || []).forEach(m => modelList.appendChild(h("option", { value: m })));
      if (!first) modelIn.value = p.defaultModel || "";
      modelIn.placeholder = p.defaultModel || "Model name (Load models lists them)";
      if (!first && !nameIn.value.trim()) nameIn.placeholder = p.label;
    }
    syncProvider(true);
    provSel.addEventListener("change", () => syncProvider(false));
    loadBtn.addEventListener("click", async () => {
      loadBtn.disabled = true; loadBtn.textContent = "Loading…";
      try {
        const ids = await listModels(draft());
        modelList.innerHTML = "";
        ids.forEach(m => modelList.appendChild(h("option", { value: m })));
        toast(ids.length ? `${ids.length} models: pick one in the Model box` : "The provider didn't list any models");
        modelIn.focus();
      } catch (e) { toast(e?.message || String(e), "error"); }
      loadBtn.disabled = false; loadBtn.textContent = "Load models";
    });

    box.appendChild(h("p", { class: "meta ai-form-note" }, "Calls go straight from this browser to the provider with your key, and the provider bills you. When you let it see what's on screen, the assistant gets a summary of the character, campaign or map you have open."));
    const foot = h("div", { class: "ai-form-foot" });
    const test = h("button", { type: "button", class: "btn ghost" }, "Test");
    const cancel = h("button", { type: "button", class: "btn ghost" }, "Cancel");
    const save = h("button", { type: "submit", class: "btn primary" }, "Save");
    foot.appendChild(test); foot.appendChild(h("span", { class: "spacer" })); foot.appendChild(cancel); foot.appendChild(save);
    box.appendChild(foot);
    const valid = (d) => {
      if (!d.name) d.name = PROVIDERS[d.provider].label;
      if (!d.model) { toast("Choose a model", "error"); modelIn.focus(); return false; }
      if (PROVIDERS[d.provider].key && !d.apiKey) { toast("Paste the API key", "error"); keyIn.focus(); return false; }
      if (PROVIDERS[d.provider].editUrl && !/^https?:\/\//.test(d.baseUrl)) { toast("Give the server's address (http:// or https://)", "error"); urlIn.focus(); return false; }
      return true;
    };
    test.addEventListener("click", async () => {
      const d = draft();
      if (!valid(d)) return;
      test.disabled = true; test.textContent = "Testing…";
      try { const r = await testAssistant(d); toast(`${d.name} answered: “${r.slice(0, 60)}”`); } catch (e) { toast(e?.message || String(e), "error"); }
      test.disabled = false; test.textContent = "Test";
    });
    cancel.addEventListener("click", () => done(null));
    box.addEventListener("submit", (e) => {
      e.preventDefault();
      const d = draft();
      if (!valid(d)) return;
      saveAssistant(user.uid, d);
      toast(`${d.name} saved`);
      done(d);
    });
    setTimeout(() => nameIn.focus(), 0);
  });
}

export async function renderAiAssistants(container) {
  const user = getCurrentUser();
  const main = h("div", { class: "main ai-page" });
  const head = h("div", { class: "hb-page-head" });
  head.appendChild(h("h1", {}, "AI Assistants"));
  const add = h("button", { class: "btn primary", type: "button" }, "+ Add assistant");
  head.appendChild(add);
  main.appendChild(head);
  main.appendChild(h("p", { class: "meta" }, "Connect AI models you have access to (Claude, GPT, Gemini, OpenRouter, Open WebUI, Ollama, LM Studio and more) and give each a name. Open the chat with the button in the bottom-right corner on any page and pick which one to talk to. Players get a personal assistant for rules and their character; a DM's assistant can also draft monsters and other homebrew, NPCs, maps and encounters, which you confirm before anything is made. API keys stay in this browser: add them again on another device."));
  const listEl = h("div", { class: "ai-list" });
  main.appendChild(listEl);

  // The library the assistants search
  main.appendChild(h("h2", { class: "ai-lib-title" }, "Library"));
  main.appendChild(h("p", { class: "meta" }, "Every assistant can search the app's rules (spells, monsters, magic items, feats, classes, species, backgrounds, equipment and your homebrew) and the full text of the books below, and cites the book and page it used. Import a PDF of a book you own to add it. Imported books are read in this browser and stored only on this device."));
  const libEl = h("div", { class: "ai-list ai-books" });
  main.appendChild(libEl);
  const libBar = h("div", { class: "ai-lib-bar" });
  const importIn = h("input", { type: "file", accept: "application/pdf,.pdf", hidden: "", "aria-label": "Book PDF" });
  const importBtn = h("button", { class: "btn ghost", type: "button" }, "+ Import a book PDF");
  const progress = h("span", { class: "meta" });
  importBtn.addEventListener("click", () => importIn.click());
  importIn.addEventListener("change", async () => {
    const file = importIn.files?.[0];
    importIn.value = "";
    if (!file) return;
    importBtn.disabled = true;
    try {
      const b = await importBookPdf(file, { onProgress: (p, n) => { progress.textContent = `Reading page ${p} of ${n}…`; } });
      toast(`${b.title} added: ${b.pages} pages searchable as ${b.short}`);
    } catch (e) { toast(e?.message || String(e), "error"); }
    progress.textContent = "";
    importBtn.disabled = false;
  });
  // Try the search yourself
  const tryIn = h("input", { type: "search", placeholder: "Try a search, e.g. grapple escape", "aria-label": "Search the library" });
  const tryOut = h("div", { class: "ai-try-out" });
  let tryTimer = null;
  tryIn.addEventListener("input", () => {
    clearTimeout(tryTimer);
    tryTimer = setTimeout(async () => {
      const q = tryIn.value.trim();
      if (!q) { tryOut.innerHTML = ""; return; }
      const { results } = await searchKnowledge(q, { user, limit: 6 });
      tryOut.innerHTML = results.length ? results.map(r => `<div class="ai-try-hit"><b>${escapeHtml(r.source === "book" ? `${r.book} p. ${r.page}${r.heading ? ` · ${r.heading}` : ""}` : `${r.name} (${r.category})`)}</b><div class="meta">${escapeHtml(r.excerpt.slice(0, 220))}</div></div>`).join("") : '<div class="meta">Nothing found.</div>';
    }, 250);
  });
  libBar.appendChild(importBtn); libBar.appendChild(importIn); libBar.appendChild(progress);
  main.appendChild(libBar);
  main.appendChild(tryIn);
  main.appendChild(tryOut);
  async function drawBooks() {
    const books = await bookList();
    libEl.innerHTML = "";
    if (!books.length) libEl.appendChild(h("div", { class: "meta" }, "No rulebook text on this device yet: assistants search the app's rules data only."));
    books.forEach(b => {
      const row = h("div", { class: "compendium-row ai-row" });
      row.appendChild(h("div", { class: "ai-row-main" }, `<b>${escapeHtml(b.title)}</b> <span class="badge">${escapeHtml(b.short)}</span><div class="meta">${b.pages} pages · ${b.imported ? "imported into this browser" : "included with this site"}</div>`));
      if (b.imported) {
        const del = h("button", { class: "btn sm ghost", type: "button" }, "Remove");
        del.addEventListener("click", async () => { if (await confirmDialog(`Remove ${b.title} from this browser?`, { okLabel: "Remove", danger: true })) await removeImportedBook(b.id); });
        row.appendChild(del);
      }
      libEl.appendChild(row);
    });
  }
  drawBooks();
  container.appendChild(main);

  function draw() {
    const all = listAssistants(user.uid);
    listEl.innerHTML = "";
    if (!all.length) {
      const e = h("div", { class: "empty-state" }, "<p>No assistants yet.</p>");
      const b = h("button", { class: "btn primary", type: "button" }, "Add your first assistant");
      b.addEventListener("click", () => openAssistantForm(user));
      e.appendChild(b);
      listEl.appendChild(e);
      return;
    }
    all.forEach(a => {
      const p = PROVIDERS[a.provider] || PROVIDERS.custom;
      const row = h("div", { class: `compendium-row ai-row${a.isDefault ? " ai-default" : ""}` });
      row.appendChild(h("div", { class: "ai-row-main" }, `<b>${escapeHtml(a.name)}</b>${a.isDefault ? ' <span class="badge gold">Default</span>' : ""}
        <div class="meta">${escapeHtml(p.label)} · ${escapeHtml(a.model || "?")}${p.editUrl && a.baseUrl ? ` · ${escapeHtml(a.baseUrl)}` : ""} · ${escapeHtml(p.key || a.apiKey ? masked(a.apiKey) : "no key")}</div>`));
      const btns = h("div", { class: "hb-row-btns" });
      const btn = (label, title, fn) => { const b = h("button", { class: "btn sm ghost", type: "button", title }, label); b.addEventListener("click", fn); btns.appendChild(b); return b; };
      if (!a.isDefault) btn("Make default", "Open the chat with this one", () => setDefaultAssistant(user.uid, a.id));
      const t = btn("Test", "Send a short message to check the key, address and model", async () => {
        t.disabled = true; t.textContent = "Testing…";
        try { const r = await testAssistant(a); toast(`${a.name} answered: “${r.slice(0, 60)}”`); } catch (e) { toast(e?.message || String(e), "error"); }
        t.disabled = false; t.textContent = "Test";
      });
      btn("Edit", "Change its name, model or key", () => openAssistantForm(user, a));
      btn("Delete", "Remove it (and its key) from this browser", async () => {
        if (await confirmDialog(`Delete ${a.name}? Its API key is removed from this browser.`, { okLabel: "Delete", danger: true })) removeAssistant(user.uid, a.id);
      });
      row.appendChild(btns);
      listEl.appendChild(row);
    });
  }
  add.addEventListener("click", () => openAssistantForm(user));
  const onChange = () => draw();
  window.addEventListener("gt:ai-changed", onChange);
  window.addEventListener("gt:ai-books", drawBooks);
  draw();
  return () => { window.removeEventListener("gt:ai-changed", onChange); window.removeEventListener("gt:ai-books", drawBooks); };
}
