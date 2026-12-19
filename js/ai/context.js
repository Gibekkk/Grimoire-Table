// What the assistant can see of the page it's opened on. Views register a provider
// while they're mounted (campaign, VTT, character sheet); the chat asks all of them
// before each message. A provider returns { label, text, campaignId?, isDm?, actions? }
// where actions are handlers for the action blocks the assistant may propose
// (e.g. place monsters on the open map).
const providers = new Map();

export function setAiContext(key, fn) {
  providers.set(key, fn);
  return () => { if (providers.get(key) === fn) providers.delete(key); };
}

const MAX_TEXT = 10000;

export async function gatherContext() {
  const parts = [];
  for (const [key, fn] of providers) {
    try {
      const c = await fn();
      if (c) parts.push({ key, ...c });
    } catch (e) { console.warn(`[grimoire] AI context "${key}" failed:`, e?.message); }
  }
  const campaign = parts.find(p => p.campaignId);
  const actions = Object.assign({}, ...parts.map(p => p.actions || {}));
  let text = parts.map(p => `## ${p.label}\n${p.text || ""}`.trim()).join("\n\n");
  if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT)}\n…(trimmed)`;
  return {
    text, labels: parts.map(p => p.label),
    campaignId: campaign?.campaignId || null, campaignName: campaign?.campaignName || null,
    isDm: !!campaign?.isDm, actions
  };
}

// The first value a subscribe-style db call delivers
export function once(subscribe) {
  return new Promise(resolve => {
    let done = false, unsub = null;
    unsub = subscribe((v) => { if (done) return; done = true; resolve(v); setTimeout(() => unsub?.(), 0); });
  });
}
