// AI providers. Claude goes through Anthropic's official SDK (loaded from a CDN the
// first time a Claude assistant is used). Everything else speaks the OpenAI-style
// chat-completions API (OpenAI, Gemini, OpenRouter, Open WebUI, Ollama, LM Studio,
// Groq, Mistral, DeepSeek, xAI, or any compatible server), called with fetch.
// Calls go straight from the browser to the provider with the user's own key.

const ANTHROPIC_SDK = "https://esm.sh/@anthropic-ai/sdk@1.23.0";
let sdkPromise = null;
const loadAnthropic = () => (sdkPromise ||= import(ANTHROPIC_SDK).then(m => m.default || m.Anthropic));

// kind: "anthropic" | "openai". local: a server on the user's own machine or network
// (it has to allow this site's origin, see `hint`).
export const PROVIDERS = {
  anthropic: { label: "Claude (Anthropic)", kind: "anthropic", baseUrl: "https://api.anthropic.com", key: true, defaultModel: "claude-opus-5-5",
    models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"], keyUrl: "https://platform.claude.com/settings/keys" },
  openai: { label: "OpenAI (GPT)", kind: "openai", baseUrl: "https://api.openai.com/v1", key: true, keyUrl: "https://platform.openai.com/api-keys" },
  gemini: { label: "Google Gemini", kind: "openai", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", key: true, keyUrl: "https://aistudio.google.com/apikey" },
  openrouter: { label: "OpenRouter", kind: "openai", baseUrl: "https://openrouter.ai/api/v1", key: true, keyUrl: "https://openrouter.ai/keys" },
  openwebui: { label: "Open WebUI", kind: "openai", baseUrl: "http://localhost:3000/api", key: true, editUrl: true, local: true,
    hint: "Your Open WebUI address followed by /api. Make an API key under Settings → Account. The server must allow this site in its CORS settings (CORS_ALLOW_ORIGIN)." },
  ollama: { label: "Ollama (local)", kind: "openai", baseUrl: "http://localhost:11434/v1", key: false, editUrl: true, local: true,
    hint: "Start Ollama with OLLAMA_ORIGINS set to this site's address so the browser may call it." },
  lmstudio: { label: "LM Studio (local)", kind: "openai", baseUrl: "http://localhost:1234/v1", key: false, editUrl: true, local: true,
    hint: "Turn on the local server and enable CORS in LM Studio's server settings." },
  groq: { label: "Groq", kind: "openai", baseUrl: "https://api.groq.com/openai/v1", key: true },
  mistral: { label: "Mistral", kind: "openai", baseUrl: "https://api.mistral.ai/v1", key: true },
  deepseek: { label: "DeepSeek", kind: "openai", baseUrl: "https://api.deepseek.com/v1", key: true },
  xai: { label: "xAI (Grok)", kind: "openai", baseUrl: "https://api.x.ai/v1", key: true },
  custom: { label: "Other (OpenAI-compatible)", kind: "openai", baseUrl: "", key: true, editUrl: true,
    hint: "Any server with an OpenAI-style /chat/completions endpoint. Give the address up to (not including) /chat/completions." }
};

const providerOf = (a) => PROVIDERS[a.provider] || PROVIDERS.custom;
const baseOf = (a) => String(a.baseUrl || providerOf(a).baseUrl || "").replace(/\/+$/, "");

// ---------------- Claude ----------------
// Effort is set explicitly where the model's default differs from high; fallbacks
// (re-running a declined request on another model inside the same call) where the
// API offers them. Both only on Anthropic's own endpoint.
const EFFORT_MEDIUM = new Set(["claude-opus-5-5", "claude-haiku-5-5"]);
const FALLBACK_MODELS = new Set(["claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"]);
const bigOutput = (model) => /^claude-(opus|sonnet|haiku|fable|mythos)-(5|4-[5-9])/.test(model);

async function anthropicClient(a) {
  const Anthropic = await loadAnthropic();
  const custom = a.baseUrl && baseOf(a) !== PROVIDERS.anthropic.baseUrl;
  return { Anthropic, client: new Anthropic({ apiKey: a.apiKey, dangerouslyAllowBrowser: true, ...(custom ? { baseURL: baseOf(a) } : {}) }), custom };
}

function anthropicError(Anthropic, e) {
  if (e instanceof Anthropic.AuthenticationError) return "Claude didn't accept the API key. Check it under AI Assistants.";
  if (e instanceof Anthropic.PermissionDeniedError) return "This API key isn't allowed to use that model.";
  if (e instanceof Anthropic.NotFoundError) return "Claude doesn't know that model name. Pick another under AI Assistants.";
  if (e instanceof Anthropic.RateLimitError) return "Claude is rate limiting this key. Wait a moment and try again.";
  if (e instanceof Anthropic.APIConnectionError) return "Couldn't reach Claude. Check your connection.";
  if (e instanceof Anthropic.APIError) return `Claude returned an error${e.status ? ` (${e.status})` : ""}: ${e.message}`;
  return e?.message || String(e);
}

// tools: [{ name, description, parameters }]; runTool(name, input) → result object;
// onStep(name, input) is told about each call (for the chat's "Searched …" lines).
const MAX_ROUNDS = 8;

async function* streamAnthropic(a, { system, messages, signal, tools = [], runTool, onStep }) {
  const { Anthropic, client, custom } = await anthropicClient(a);
  const model = a.model || PROVIDERS.anthropic.defaultModel;
  const convo = messages.map(m => ({ role: m.role, content: m.content }));
  const base = {
    model, max_tokens: bigOutput(model) ? 32000 : 8192,
    system: [{ type: "text", text: system }],
    cache_control: { type: "ephemeral" } // the system prompt, tools and the history so far are reused next turn
  };
  if (EFFORT_MEDIUM.has(model)) base.output_config = { effort: "medium" };
  if (tools.length && runTool) base.tools = tools.map(t => ({ name: t.name, description: t.description, input_schema: t.parameters, ...(custom ? {} : { eager_input_streaming: true }) }));
  const withFallback = FALLBACK_MODELS.has(model) && !custom;
  let wrote = false;
  try {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const params = { ...base, messages: convo };
      if (round === MAX_ROUNDS - 1) delete params.tools; // last round: answer with what it has
      const stream = withFallback
        ? client.beta.messages.stream({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" })
        : client.messages.stream(params);
      const stop = () => stream.abort();
      signal?.addEventListener("abort", stop, { once: true });
      let sep = wrote;
      for await (const ev of stream) {
        if (ev.type === "content_block_delta" && ev.delta.type === "text_delta" && ev.delta.text) {
          if (sep) { yield "\n\n"; sep = false; }
          wrote = true;
          yield ev.delta.text;
        }
      }
      const final = await stream.finalMessage();
      signal?.removeEventListener("abort", stop);
      if (final.stop_reason === "refusal") { yield `\n\n_Claude declined to answer this one${final.stop_details?.explanation ? `: ${final.stop_details.explanation}` : "."}_`; return; }
      if (final.stop_reason === "max_tokens") { yield "\n\n_(The answer hit the length limit and was cut off.)_"; return; }
      if (final.stop_reason !== "tool_use") return;
      // Run the lookups, hand the results back (the reply's content goes back unchanged)
      convo.push({ role: "assistant", content: final.content });
      const results = [];
      for (const block of final.content.filter(b => b.type === "tool_use")) {
        onStep?.(block.name, block.input);
        const out = await runTool(block.name, block.input);
        results.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify(out), ...(out?.error ? { is_error: true } : {}) });
      }
      convo.push({ role: "user", content: results });
    }
  } catch (e) {
    if (signal?.aborted || e instanceof Anthropic.APIUserAbortError) return;
    throw new Error(anthropicError(Anthropic, e));
  }
}

// ---------------- OpenAI-compatible ----------------
function headersFor(a) {
  const h = { "Content-Type": "application/json" };
  if (a.apiKey) h.Authorization = `Bearer ${a.apiKey}`;
  if (a.provider === "openrouter") { h["HTTP-Referer"] = location.origin; h["X-Title"] = "Grimoire Table"; }
  return h;
}

async function httpError(res, a) {
  let detail = "";
  try { const j = await res.json(); detail = j?.error?.message || j?.message || j?.detail || ""; } catch { /* not JSON */ }
  const who = a.name || providerOf(a).label;
  if (res.status === 401 || res.status === 403) return `${who} didn't accept the API key${detail ? `: ${detail}` : ""}.`;
  if (res.status === 404) return `${who}: not found (${detail || "check the address and model name"}).`;
  if (res.status === 429) return `${who} is rate limiting this key. Wait a moment and try again.`;
  return `${who} returned an error (${res.status})${detail ? `: ${detail}` : ""}.`;
}

function networkHint(a, e) {
  const p = providerOf(a);
  return `Couldn't reach ${a.name || p.label} at ${baseOf(a) || "(no address)"}. ${p.local || p.editUrl ? "Check the address, that the server is running, and that it allows this site (CORS)." : "Check your connection."}${e?.message ? ` (${e.message})` : ""}`;
}

// Servers or models without function calling reject `tools`; then the request is sent
// again without them and `fallbackContext()` (an automatic search) is added instead.
const toolsRejected = (status, text) => (status === 400 || status === 422 || status === 500) && /tool|function/i.test(text);

async function* streamOpenAI(a, { system, messages, signal, tools = [], runTool, onStep, fallbackContext, onToolsUnsupported }) {
  const convo = [{ role: "system", content: system }, ...messages.map(m => ({ role: m.role, content: m.content }))];
  let useTools = !!(tools.length && runTool && !a.noTools);
  if (!useTools && fallbackContext) {
    const extra = await fallbackContext();
    if (extra) convo[convo.length - 1] = { role: "user", content: `${convo.at(-1).content}\n\n${extra}` };
  }
  let wrote = false;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const body = { model: a.model, stream: true, messages: convo };
    if (useTools && round < MAX_ROUNDS - 1) body.tools = tools.map(t => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
    let res;
    try {
      res = await fetch(`${baseOf(a)}/chat/completions`, { method: "POST", headers: headersFor(a), signal, body: JSON.stringify(body) });
    } catch (e) {
      if (signal?.aborted) return;
      throw new Error(networkHint(a, e));
    }
    if (!res.ok) {
      const text = await res.clone().text().catch(() => "");
      if (body.tools && round === 0 && toolsRejected(res.status, text)) {
        useTools = false; round--;
        onToolsUnsupported?.();
        if (fallbackContext) { const extra = await fallbackContext(); if (extra) convo[convo.length - 1] = { role: "user", content: `${convo.at(-1).content}\n\n${extra}` }; }
        continue;
      }
      throw new Error(await httpError(res, a));
    }
    let text = "", finish = null;
    const calls = [];
    const sep = wrote;
    const emit = function* (t) { if (!t) return; if (sep && !text) yield "\n\n"; text += t; wrote = true; yield t; };
    // Servers that ignore stream:true answer with one JSON body
    if (!(res.headers.get("content-type") || "").includes("event-stream")) {
      const j = await res.json().catch(() => null);
      const msg = j?.choices?.[0]?.message || {};
      yield* emit(msg.content || "");
      (msg.tool_calls || []).forEach((c, i) => calls[i] = { id: c.id, name: c.function?.name, args: c.function?.arguments || "" });
      finish = j?.choices?.[0]?.finish_reason;
    } else {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      try {
        outer: for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let nl;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line.startsWith("data:")) continue;
            const data = line.slice(5).trim();
            if (data === "[DONE]") break outer;
            let j; try { j = JSON.parse(data); } catch { continue; }
            if (j.error) throw new Error(`${a.name || providerOf(a).label}: ${j.error.message || j.error}`);
            const c = j.choices?.[0];
            if (c?.delta?.content) yield* emit(c.delta.content);
            (c?.delta?.tool_calls || []).forEach(tc => {
              const k = tc.index ?? calls.length;
              const cur = calls[k] ||= { id: "", name: "", args: "" };
              if (tc.id) cur.id = tc.id;
              if (tc.function?.name) cur.name += tc.function.name;
              if (tc.function?.arguments) cur.args += tc.function.arguments;
            });
            if (c?.finish_reason) finish = c.finish_reason;
          }
        }
      } catch (e) {
        if (signal?.aborted) return;
        throw e;
      }
    }
    const todo = calls.filter(c => c && c.name);
    if (!todo.length) {
      if (finish === "length") yield "\n\n_(The answer hit the length limit and was cut off.)_";
      return;
    }
    todo.forEach((c, i) => { if (!c.id) c.id = `call_${round}_${i}`; });
    convo.push({ role: "assistant", content: text || null, tool_calls: todo.map(c => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.args || "{}" } })) });
    for (const c of todo) {
      let input = {};
      let out;
      try { input = c.args ? JSON.parse(c.args) : {}; } catch { out = { error: "The arguments weren't valid JSON" }; }
      onStep?.(c.name, input);
      if (!out) out = await runTool(c.name, input);
      convo.push({ role: "tool", tool_call_id: c.id, content: JSON.stringify(out) });
    }
  }
}

// Yields the reply's text as it arrives. messages: [{ role, content }]
export function streamChat(a, opts) {
  return providerOf(a).kind === "anthropic" ? streamAnthropic(a, opts) : streamOpenAI(a, opts);
}

// Model names the assistant's provider offers (for the picker)
export async function listModels(a) {
  if (providerOf(a).kind === "anthropic") {
    const { Anthropic, client } = await anthropicClient(a);
    try {
      const ids = [];
      for await (const m of client.models.list()) ids.push(m.id);
      return ids;
    } catch (e) { throw new Error(anthropicError(Anthropic, e)); }
  }
  let res;
  try { res = await fetch(`${baseOf(a)}/models`, { headers: headersFor(a) }); } catch (e) { throw new Error(networkHint(a, e)); }
  if (!res.ok) throw new Error(await httpError(res, a));
  const j = await res.json();
  const list = Array.isArray(j) ? j : j.data || j.models || [];
  return list.map(m => typeof m === "string" ? m : m.id || m.name).filter(Boolean).sort();
}

// A short round trip to check the key, address and model
export async function testAssistant(a) {
  let out = "";
  for await (const t of streamChat(a, { system: "Reply with the single word: ready", messages: [{ role: "user", content: "Are you there?" }] })) {
    out += t;
    if (out.length > 200) break;
  }
  return out.trim();
}
