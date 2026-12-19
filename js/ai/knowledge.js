// What the assistant can look up: the app's rules data (spells, monsters, magic items,
// feats, classes and their features, species, backgrounds, equipment, plus the user's
// homebrew) and the full text of rulebooks. Books come from data/books/ when the site
// has them (built locally from the PDFs by scripts/rules-build/build_books.py and kept
// out of git), and from PDFs the user imports into this browser (stored in IndexedDB).
//
// The books are OCR scans, so words are sometimes split ("Adve nture"): matching is done
// on letters-and-digits-only text, which makes split words match like whole ones.
import { loadRuleset } from "../data-loader.js";
import { loadHomebrewDocs, mergeHomebrew } from "../homebrew.js";

// ---------------- Imported books (IndexedDB) ----------------
const IDB = "gt_ai_books", STORE = "books";
function idb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(IDB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "id" });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function idbDo(mode, fn) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(req?.result); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}
export const listImportedBooks = async () => {
  try { return ((await idbDo("readonly", s => s.getAll())) || []).map(({ pages, ...b }) => ({ ...b, pages: pages.length })); } catch { return []; }
};
export async function removeImportedBook(id) { await idbDo("readwrite", s => s.delete(id)); bookCache = null; window.dispatchEvent(new CustomEvent("gt:ai-books")); }

// PDF → page texts in the browser with pdf.js. Two-column pages are read column by column.
const PDFJS = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs";
const PDFJS_WORKER = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs";
export async function importBookPdf(file, { title, short, onProgress } = {}) {
  const pdfjs = await import(PDFJS);
  pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const W = page.getViewport({ scale: 1 }).width;
    const items = (await page.getTextContent()).items.filter(i => i.str?.trim());
    const cols = [[], []];
    items.forEach(i => cols[i.transform[4] + (i.width || 0) / 2 < W / 2 ? 0 : 1].push(i));
    // One column if the right half is nearly empty or text crosses the middle a lot
    const crossing = items.filter(i => i.transform[4] < W * 0.45 && i.transform[4] + (i.width || 0) > W * 0.55).length;
    const groups = crossing > items.length * 0.2 || cols[1].length < 5 ? [items] : cols;
    const text = groups.map(g => {
      const sorted = [...g].sort((a, b) => (b.transform[5] - a.transform[5]) || (a.transform[4] - b.transform[4]));
      let out = "", y = null;
      sorted.forEach(i => {
        const iy = i.transform[5];
        if (y !== null) out += Math.abs(iy - y) > 3 ? (y - iy > 18 ? "\n\n" : "\n") : " ";
        out += i.str; y = iy;
      });
      return out;
    }).join("\n\n").replace(/(\w)-\n(\w)/g, "$1$2").replace(/[ \t]+/g, " ").trim();
    if (text.length > 40) pages.push({ p, text });
    page.cleanup();
    onProgress?.(p, doc.numPages);
  }
  await doc.destroy();
  if (!pages.length) throw new Error("No text found in this PDF (it may be images only, without OCR)");
  const name = title || file.name.replace(/\.pdf$/i, "").replace(/_/g, "'");
  const book = { id: `user_${Date.now().toString(36)}`, title: name, short: short || name.split(/\s+/).map(w => w[0]).join("").replace(/[^A-Za-z0-9]/g, "").slice(0, 5).toUpperCase() || "BOOK", pages, imported: true };
  await idbDo("readwrite", s => s.put(book));
  bookCache = null;
  window.dispatchEvent(new CustomEvent("gt:ai-books"));
  return { ...book, pages: pages.length };
}

// ---------------- Loading ----------------
const compact = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const spaced = (s) => ` ${String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ")}`;
let bookCache = null;   // Promise<{ books, chunks }>
let rulesCache = null;  // { key, entries }

// Site books listed in data/books/index.json (absent on the public site)
async function siteBooks() {
  try {
    const res = await fetch("data/books/index.json", { cache: "no-cache" });
    if (!res.ok) return [];
    const { books = [] } = await res.json();
    const loaded = await Promise.all(books.map(b => fetch(`data/books/${b.file}`).then(r => r.ok ? r.json() : null).catch(() => null)));
    return loaded.filter(Boolean);
  } catch { return []; }
}

// A page splits into chunks at blank lines, about 1,400 characters each; each chunk
// remembers the last heading-looking line (ALL CAPS or a short Title line) before it
function chunkPage(book, page) {
  const out = [];
  let active = "", heading = "", heads = [], buf = "";
  const push = () => {
    if (buf.trim().length > 30) out.push({ book: book.short, bookId: book.id, title: book.title, page: page.p, heading, heads: heads.join(" "), text: buf.trim() });
    buf = ""; heads = []; heading = active;
  };
  page.text.split(/\n{2,}/).forEach(par => {
    const first = par.split("\n")[0].trim();
    const isHead = first.length > 2 && first.length < 60 && /^[A-Z0-9 '’:,()&\-[\]{}]+$/.test(first) && /[A-Z]{3}/.test(first.replace(/\s/g, ""));
    // A new section starts a new chunk once the current one has some substance
    if ((isHead && buf.length > 350) || buf.length + par.length > 1400) push();
    if (isHead) { active = first; if (!buf) heading = first; heads.push(first); }
    buf += `${par}\n\n`;
  });
  push();
  return out;
}

export function loadBooks() {
  if (!bookCache) {
    bookCache = (async () => {
      let imported = [];
      try { imported = (await idbDo("readonly", s => s.getAll())) || []; } catch { /* private mode */ }
      const books = [...await siteBooks(), ...imported];
      const chunks = [];
      books.forEach(b => b.pages.forEach(p => chunkPage(b, p).forEach(c => { c.compact = compact(c.text); c.spaced = spaced(c.text); c.compactHead = compact(c.heading); c.compactHeads = compact(c.heads); c.spacedHeads = spaced(c.heads); chunks.push(c); })));
      return { books, chunks };
    })();
  }
  return bookCache;
}
export async function bookList() {
  const { books } = await loadBooks();
  return books.map(b => ({ id: b.id, title: b.title, short: b.short, pages: b.pages.length, imported: !!b.imported }));
}

// Rules entries, one per spell / monster / item / feature …, with a searchable text
const CATEGORIES = {
  spells: "spell", monsters: "monster", magicItems: "magic item", feats: "feat", classes: "class",
  classFeatures: "class feature", species: "species", backgrounds: "background", equipment: "equipment", classOptions: "class option"
};
export const CATEGORY_IDS = Object.keys(CATEGORIES);

function strings(v, out = [], depth = 0) {
  if (depth > 4 || v == null) return out;
  if (typeof v === "string") { if (!/^data:/.test(v)) out.push(v); }
  else if (typeof v === "number" || typeof v === "boolean") return out;
  else if (Array.isArray(v)) v.forEach(x => strings(x, out, depth + 1));
  else if (typeof v === "object") Object.entries(v).forEach(([k, x]) => { if (!/image|base64|token|portrait/i.test(k)) strings(x, out, depth + 1); });
  return out;
}

async function loadRules(user, campaignId) {
  const key = `${user?.uid || ""}|${campaignId || ""}`;
  if (rulesCache?.key === key && Date.now() - rulesCache.at < 60000) return rulesCache;
  let r = await loadRuleset();
  if (user) { try { r = mergeHomebrew(r, await loadHomebrewDocs({ uid: user.uid, campaignIds: campaignId ? [campaignId] : [] })); } catch { /* offline */ } }
  const entries = [];
  const add = (category, x, extra = {}) => {
    if (!x?.name) return;
    const text = strings(x).join(" · ");
    entries.push({ category, id: x.id || compact(x.name), name: x.name, homebrew: !!x.homebrew, item: x, text, compact: compact(text), spaced: spaced(text), compactName: compact(x.name), spacedName: spaced(x.name), ...extra });
  };
  ["spells", "monsters", "magicItems", "feats", "classes", "classFeatures", "species", "backgrounds"].forEach(c => (r[c] || []).forEach(x => add(c, x)));
  const eq = r.equipment || {};
  ["weapons", "armor", "ammo", "gear", "tools"].forEach(k => (eq[k] || []).forEach(x => add("equipment", x)));
  (eq.masteries || []).forEach?.(x => add("equipment", x));
  Object.entries(r.classOptions || {}).forEach(([k, list]) => (Array.isArray(list) ? list : []).forEach(x => add("classOptions", x, { group: k })));
  rulesCache = { key, at: Date.now(), entries, ruleset: r };
  return rulesCache;
}

// ---------------- Search ----------------
const STOP = new Set("a an and are as at be by can do does for from has have how i if in into is it its me my of on or should so than that the their them then there these they this to up was we what when where which who why will with you your about any rule rules".split(" "));
function terms(q) {
  const words = String(q || "").toLowerCase().match(/[a-z0-9]+/g) || [];
  const keep = words.filter(w => w.length > 1 && !STOP.has(w));
  return [...new Set((keep.length ? keep : words).map(w => w.length > 5 ? w.replace(/(ings?|ed|es|s)$/, "") : w.length > 3 ? w.replace(/s$/, "") : w))];
}
function count(hay, needle) {
  let n = 0, i = hay.indexOf(needle);
  while (i !== -1 && n < 50) { n++; i = hay.indexOf(needle, i + needle.length); }
  return n;
}
// Scores docs with BM25, plus name/heading and phrase bonuses. A term counts fully where
// a word starts with it, and partly where it only appears with spaces removed (OCR-split
// words like "Exhaust ion"), so "lair" doesn't match "clairvoyant" at full strength.
function termFreq(d, t) {
  const whole = count(d.spaced, ` ${t}`);
  const loose = count(d.compact, t) - whole;
  return whole + (loose > 0 ? 0.25 * loose : 0);
}
function rank(docs, q, { nameKey, headKey, headsKey } = {}) {
  const ts = terms(q);
  if (!ts.length || !docs.length) return [];
  const N = docs.length;
  const avg = docs.reduce((s, d) => s + d.compact.length, 0) / N || 1;
  const tf = ts.map(t => docs.map(d => termFreq(d, t)));
  const idf = tf.map(row => { const df = row.filter(f => f >= 1).length; return Math.log(1 + (N - df + 0.5) / (df + 0.5)); });
  const phrase = ts.length > 1 ? compact(q) : null;
  const stemmed = ts.join("");
  const k = 1.2, b = 0.6;
  const scored = docs.map((d, j) => {
    let s = 0, hit = 0;
    ts.forEach((t, i) => {
      const f = tf[i][j];
      if (f) { hit += Math.min(1, f); s += idf[i] * (f * (k + 1)) / (f + k * (1 - b + b * d.compact.length / avg)); }
      if (nameKey && d.spacedName.includes(` ${t}`)) s += idf[i] * (d[nameKey] === t ? 4 : 2);
      if (headsKey && d.spacedHeads.includes(` ${t}`)) s += idf[i] * 3;
    });
    // A section whose heading is the topic ("EXHAUSTION [CONDITION]" for "exhaustion levels")
    if (headsKey && d[headsKey] && (d[headsKey].startsWith(ts[0]) || d[headsKey].includes(stemmed))) s += 6 + 2 * ts.length;
    if (nameKey && d[nameKey] === compact(q)) s += 12;
    if (phrase && d.compact.includes(phrase)) s += 3 * ts.length;
    s *= (0.5 + 0.5 * hit / ts.length); // favour documents that match every word
    return { d, s };
  });
  return scored.filter(x => x.s > 0).sort((a, b) => b.s - a.s);
}

// A window of the text around the first match, tolerating split words
function snippet(text, q, len = 500) {
  const ts = terms(q).sort((a, b) => b.length - a.length);
  let at = -1;
  for (const t of ts) {
    const re = new RegExp(t.split("").map(c => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^a-z0-9]{0,2}"), "i");
    const m = re.exec(text);
    if (m) { at = m.index; break; }
  }
  if (at < 0 || text.length <= len) return text.slice(0, len);
  const start = Math.max(0, at - Math.floor(len / 3));
  return `${start ? "…" : ""}${text.slice(start, start + len)}${start + len < text.length ? "…" : ""}`;
}

// scope: "all" | "books" | a book code (PHB, DMG…) | a rules category | "homebrew"
export async function searchKnowledge(query, { scope = "all", limit = 8, user = null, campaignId = null } = {}) {
  const q = String(query || "").trim().slice(0, 200);
  if (!q) return { query: q, results: [] };
  limit = Math.max(1, Math.min(15, parseInt(limit, 10) || 8));
  const s = String(scope || "all");
  const results = [];
  const { books, chunks } = await loadBooks();
  const bookCodes = new Set(books.map(b => b.short.toLowerCase()));
  const wantBooks = s === "all" || s === "books" || bookCodes.has(s.toLowerCase());
  const wantRules = s === "all" || s === "homebrew" || CATEGORY_IDS.includes(s) || s === "magic-items";
  if (wantRules) {
    const { entries } = await loadRules(user, campaignId);
    const cat = s === "magic-items" ? "magicItems" : s;
    const pool = s === "all" ? entries : s === "homebrew" ? entries.filter(e => e.homebrew) : entries.filter(e => e.category === cat);
    rank(pool, q, { nameKey: "compactName" }).slice(0, limit).forEach(({ d, s: score }) => results.push({
      source: "rules", category: d.category, id: d.id, name: d.name, homebrew: d.homebrew || undefined, score: +score.toFixed(2), excerpt: snippet(d.text, q, 360)
    }));
  }
  if (wantBooks && chunks.length) {
    const pool = s === "all" || s === "books" ? chunks : chunks.filter(c => c.book.toLowerCase() === s.toLowerCase());
    rank(pool, q, { headsKey: "compactHeads" }).slice(0, limit).forEach(({ d, s: score }) => results.push({
      source: "book", book: d.book, bookTitle: d.title, page: d.page, heading: d.heading || undefined, score: +score.toFixed(2), excerpt: snippet(d.text, q, 700)
    }));
  }
  // Rules and book hits are scored separately: interleave them, the stronger list first
  let r = results.filter(x => x.source === "rules"), bk = results.filter(x => x.source === "book");
  if ((bk[0]?.score || 0) > (r[0]?.score || 0)) [r, bk] = [bk, r];
  const mixed = [];
  while ((r.length || bk.length) && mixed.length < limit) { if (r.length) mixed.push(r.shift()); if (bk.length && mixed.length < limit) mixed.push(bk.shift()); }
  return { query: q, scope: s, results: mixed, books: books.map(b => b.short) };
}

// The full entry, without pictures
export async function getEntry(category, id, { user = null, campaignId = null } = {}) {
  const { entries } = await loadRules(user, campaignId);
  const cat = category === "magic-items" ? "magicItems" : category;
  const n = compact(id);
  const e = entries.find(x => (!cat || x.category === cat) && (x.id === id || compact(x.id) === n))
    || entries.find(x => (!cat || x.category === cat) && x.compactName === n)
    || entries.find(x => x.compactName === n);
  if (!e) return { error: `No ${category || "entry"} with id or name "${id}". Search first to find the id.` };
  const clean = JSON.parse(JSON.stringify(e.item, (k, v) => (typeof v === "string" && v.startsWith("data:")) || /portrait|imageBase64|token/i.test(k) ? undefined : v));
  let json = JSON.stringify(clean);
  if (json.length > 12000) json = `${json.slice(0, 12000)}…(trimmed)`;
  return { category: e.category, id: e.id, name: e.name, homebrew: e.homebrew || undefined, entry: json };
}

// The whole text of a book page (and the next one if asked)
export async function readBookPage(book, page, { pages = 1 } = {}) {
  const { books } = await loadBooks();
  const b = books.find(x => x.short.toLowerCase() === String(book || "").toLowerCase() || x.id === book || x.title.toLowerCase() === String(book || "").toLowerCase());
  if (!b) return { error: `No book "${book}". Available: ${books.map(x => x.short).join(", ") || "none"}` };
  const p = parseInt(page, 10);
  const n = Math.max(1, Math.min(3, parseInt(pages, 10) || 1));
  const got = b.pages.filter(x => x.p >= p && x.p < p + n);
  if (!got.length) return { error: `${b.short} has no text on page ${page} (pages run ${b.pages[0]?.p}–${b.pages.at(-1)?.p})` };
  return { book: b.short, title: b.title, pages: got.map(x => ({ page: x.p, text: x.text })) };
}

// ---------------- Tools the assistant can call ----------------
const SCOPES = ["all", "books", "PHB", "DMG", "MM", "XGE", "TCE", "spells", "monsters", "magic-items", "feats", "classes", "classFeatures", "species", "backgrounds", "equipment", "classOptions", "homebrew"];
export const TOOLS = [
  {
    name: "search_rules",
    description: "Search this table's D&D library: the app's rules data (spells, monsters, magic items, feats, classes, class features, species, backgrounds, equipment, class options like invocations and maneuvers, and the user's homebrew) and the full text of the rulebooks (PHB 2024, DMG 2024, MM 2025, Xanathar's, Tasha's, and any the user imported). Returns ranked hits: rules entries with category and id, and book excerpts with book code and page. Use short keyword queries (\"grapple escape\", \"fireball\", \"cover half three-quarters\"); search again with other words if the first try misses.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords to look for" },
        scope: { type: "string", description: `Where to search: "all" (default), "books", one book code (e.g. PHB), or a rules category: ${SCOPES.slice(7).join(", ")}` },
        limit: { type: "integer", description: "How many hits, 1-15 (default 8)" }
      },
      required: ["query"],
      additionalProperties: false
    }
  },
  {
    name: "get_rule_entry",
    description: "The complete data for one rules entry found by search_rules (full stat block, spell text, item description, feature text…).",
    parameters: {
      type: "object",
      properties: {
        category: { type: "string", description: "The entry's category from the search result, e.g. spells, monsters, magicItems, feats, classFeatures" },
        id: { type: "string", description: "The entry's id (or exact name)" }
      },
      required: ["category", "id"],
      additionalProperties: false
    }
  },
  {
    name: "read_book_page",
    description: "The full text of a rulebook page (up to 3 pages in a row), for when a search excerpt isn't enough.",
    parameters: {
      type: "object",
      properties: {
        book: { type: "string", description: "Book code from a search result, e.g. PHB, DMG, MM, XGE, TCE" },
        page: { type: "integer", description: "Page number from the search result" },
        pages: { type: "integer", description: "How many pages from there, 1-3 (default 1)" }
      },
      required: ["book", "page"],
      additionalProperties: false
    }
  }
];

// Runs a tool call; bad input comes back as { error } for the model to correct
export async function runTool(name, input, { user = null, campaignId = null } = {}) {
  const i = input && typeof input === "object" ? input : {};
  try {
    if (name === "search_rules") {
      if (typeof i.query !== "string" || !i.query.trim()) return { error: "query must be a non-empty string" };
      return await searchKnowledge(i.query, { scope: i.scope || "all", limit: i.limit, user, campaignId });
    }
    if (name === "get_rule_entry") {
      if (typeof i.id !== "string" || !i.id.trim()) return { error: "id must be a non-empty string" };
      return await getEntry(typeof i.category === "string" ? i.category : "", i.id, { user, campaignId });
    }
    if (name === "read_book_page") {
      if (!Number.isFinite(Number(i.page))) return { error: "page must be a number" };
      return await readBookPage(i.book, i.page, { pages: i.pages });
    }
    return { error: `Unknown tool ${name}` };
  } catch (e) {
    return { error: e?.message || String(e) };
  }
}

// A one-line label for the chat ("Searched “grapple”")
export function toolLabel(name, input = {}) {
  if (name === "search_rules") return `Searched “${String(input.query || "").slice(0, 60)}”${input.scope && input.scope !== "all" ? ` in ${input.scope}` : ""}`;
  if (name === "get_rule_entry") return `Opened ${input.category || "entry"}: ${input.id || "?"}`;
  if (name === "read_book_page") return `Read ${input.book || "?"} p. ${input.page ?? "?"}${input.pages > 1 ? `–${Number(input.page) + Number(input.pages) - 1}` : ""}`;
  return name;
}

// For models without tool calling: the top hits for the question, as text
export async function retrievalContext(question, opts) {
  const { results } = await searchKnowledge(question, { ...opts, limit: 6 });
  if (!results.length) return "";
  return `Library excerpts found for this question (an automatic search; may be incomplete):\n${results.map(r => r.source === "book"
    ? `- [${r.book} p. ${r.page}${r.heading ? `, ${r.heading}` : ""}] ${r.excerpt}`
    : `- [${r.category}: ${r.name} (id ${r.id})${r.homebrew ? ", homebrew" : ""}] ${r.excerpt}`).join("\n")}`;
}
