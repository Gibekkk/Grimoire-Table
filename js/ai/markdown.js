// A small, safe Markdown renderer for chat replies: everything is escaped first, then
// a few constructs are turned back into HTML (code, bold, italics, headings, lists,
// links to http(s) only). Fenced ```grimoire blocks are left to the caller as actions.
import { escapeHtml } from "../util.js";

function inline(s) {
  return s
    .replace(/`([^`]+)`/g, (_, c) => `<code>${c}</code>`)
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<i>$2</i>")
    .replace(/(^|\W)_([^_\s][^_]*)_(?=\W|$)/g, "$1<i>$2</i>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
}

// Splits a reply into text and fenced code parts. An unclosed fence (still streaming)
// comes back with open: true.
export function splitFences(src) {
  const out = [];
  const re = /```([\w-]*)[^\n]*\n([\s\S]*?)(```|$)/g;
  let last = 0, m;
  while ((m = re.exec(src))) {
    if (m.index > last) out.push({ type: "text", text: src.slice(last, m.index) });
    out.push({ type: "code", lang: m[1].toLowerCase(), text: m[2], open: m[3] !== "```" });
    last = re.lastIndex;
    if (m[3] !== "```") break;
  }
  if (last < src.length) out.push({ type: "text", text: src.slice(last) });
  return out;
}

export function renderText(md) {
  const lines = escapeHtml(md).split("\n");
  let html = "", list = null, para = [];
  const flushPara = () => { if (para.length) { html += `<p>${inline(para.join("<br>"))}</p>`; para = []; } };
  const flushList = () => { if (list) { html += `<${list.tag}>${list.items.map(i => `<li>${inline(i)}</li>`).join("")}</${list.tag}>`; list = null; } };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    const ul = line.match(/^\s*[-*•]\s+(.*)$/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (h) { flushPara(); flushList(); html += `<h${Math.min(6, h[1].length + 3)}>${inline(h[2])}</h${Math.min(6, h[1].length + 3)}>`; }
    else if (ul || ol) {
      flushPara();
      const tag = ul ? "ul" : "ol";
      if (list && list.tag !== tag) flushList();
      list = list || { tag, items: [] };
      list.items.push((ul || ol)[1]);
    } else if (!line.trim()) { flushPara(); flushList(); }
    else { flushList(); para.push(line); }
  }
  flushPara(); flushList();
  return html;
}

export function renderCode(text, lang) {
  return `<pre class="ai-code"${lang ? ` data-lang="${escapeHtml(lang)}"` : ""}><code>${escapeHtml(text)}</code></pre>`;
}
