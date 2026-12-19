import { db } from "../db.js";
import { getCurrentUser } from "../auth.js";
import { h, toast } from "../util.js";
import { navigate } from "../router.js";
import { mountTablePanel } from "./campaign/table-panel.js";
import { mountPartyPanel } from "./campaign/party-panel.js";
import { mountDmNotesPanel } from "./campaign/dm-notes-panel.js";
import { mountPartyInventoryPanel } from "./campaign/party-inventory-panel.js";
import { mountNpcPanel } from "./campaign/npc-panel.js";
import { mountSocialPanel } from "./campaign/social-panel.js";
import { mountCombatPanel } from "./campaign/combat-panel.js";
import { mountMapWorkshopPanel } from "./campaign/map-workshop-panel.js";
import { mountVttPanel } from "./campaign/vtt-panel.js";
import { mountInitiativeModal } from "./campaign/initiative-modal.js";
import { mountRollOverlay } from "./campaign/roll-overlay.js";
import { mountStoryPanel, storySummary } from "./campaign/story-panel.js";
import { setAiContext, once } from "../ai/context.js";
import { characterLine } from "../ai/summaries.js";
import { loadRuleset } from "../data-loader.js";

export async function renderCampaign(container, params) {
  const user = getCurrentUser();
  const campaign = await db.campaigns.get(params.id);
  if (!campaign) {
    container.innerHTML = `<div class="main"><div class="empty-state"><h3>Campaign not found</h3></div></div>`;
    return () => {};
  }
  const isDm = campaign.dmUid === user.uid;

  const wrap = h("div", { class: "main" });
  const backBtn = h("button", { class: "btn ghost sm" }, "\u2190 Dashboard");
  backBtn.addEventListener("click", () => navigate("/dashboard"));
  wrap.appendChild(backBtn);

  const header = h("div", { class: "card" });
  header.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px;">
      <div>
        <h1 style="margin-bottom:4px;">${campaign.name}</h1>
        <span class="badge gold">Invite code: ${campaign.inviteCode}</span>
        ${isDm ? '<span class="badge rune" style="margin-left:6px;">You are the DM</span>' : ""}
      </div>
      <div id="members"></div>
    </div>
  `;
  const membersEl = header.querySelector("#members");
  Object.entries(campaign.memberNames || {}).forEach(([uid, name]) => {
    const chip = h("span", { class: "badge", style: "margin-left:6px;" }, uid === campaign.dmUid ? `${name} (DM)` : name);
    membersEl.appendChild(chip);
  });
  const copyBtn = h("button", { class: "btn sm", style: "margin-top:10px;" }, "Copy Invite Code");
  copyBtn.addEventListener("click", () => {
    navigator.clipboard?.writeText(campaign.inviteCode);
    toast("Invite code copied");
  });
  header.appendChild(copyBtn);
  wrap.appendChild(header);

  const tabs = h("div", { class: "tabs" });
  const tabDefs = [
    { id: "table", label: "Game Table" },
    { id: "party", label: "Party" },
    { id: "combat", label: "Combat" },
    { id: "vtt", label: "VTT" },
    { id: "loot", label: "Party Loot" }
  ];
  if (isDm) tabDefs.push({ id: "npcs", label: "NPCs" }, { id: "social", label: "Social" }, { id: "workshop", label: "Map Workshop" }, { id: "story", label: "Story" }, { id: "notes", label: "DM Notes" });
  else tabDefs.push({ id: "story", label: "Journal" });
  const panelHost = h("div", {});

  let activeUnmount = null;
  let advMode = "normal";

  function sharedOnRoll(spec) {
    import("../dice/roll-logic.js").then(({ computeRoll }) => {
      const result = computeRoll({ ...spec, mode: advMode !== "normal" ? advMode : spec.mode });
      db.log.add(campaign.id, { type: "roll", uid: user.uid, displayName: user.displayName, label: spec.label, result });
    });
  }

  let mountToken = 0;
  const tabKey = `gt_campaign_tab_${campaign.id}`;
  function activateTab(tabId) {
    [...tabs.children].forEach(t => t.classList.toggle("active", t.dataset.id === tabId));
    const token = ++mountToken;
    activeUnmount?.();
    activeUnmount = null;
    panelHost.innerHTML = "";
    try { sessionStorage.setItem(tabKey, tabId); } catch { /* noop */ }
    const ctx = { campaignId: campaign.id, user, isDm, getAdvMode: () => advMode, onRoll: sharedOnRoll };
    // Async panels may resolve after the user already switched tabs — dispose those at once
    const adopt = (p) => Promise.resolve(p).then(u => {
      if (token === mountToken) activeUnmount = u;
      else if (typeof u === "function") u();
    });
    if (tabId === "table") {
      adopt(mountTablePanel(panelHost, { campaignId: campaign.id, user, activeCharacterName: () => null, getActiveModifiers: () => ({}) }));
    } else if (tabId === "party") {
      adopt(mountPartyPanel(panelHost, ctx));
    } else if (tabId === "combat") {
      adopt(mountCombatPanel(panelHost, { ...ctx, campaignLog: (entry) => db.log.add(campaign.id, entry) }));
    } else if (tabId === "vtt") {
      adopt(mountVttPanel(panelHost, ctx));
    } else if (tabId === "loot") {
      adopt(mountPartyInventoryPanel(panelHost, { campaignId: campaign.id, user }));
    } else if (tabId === "npcs") {
      adopt(mountNpcPanel(panelHost, ctx));
    } else if (tabId === "social") {
      adopt(mountSocialPanel(panelHost, ctx));
    } else if (tabId === "workshop") {
      adopt(mountMapWorkshopPanel(panelHost, ctx));
    } else if (tabId === "story") {
      adopt(mountStoryPanel(panelHost, ctx));
    } else if (tabId === "notes") {
      adopt(mountDmNotesPanel(panelHost, { campaignId: campaign.id }));
    }
  }

  tabDefs.forEach((t, i) => {
    const btn = h("button", { class: "tab-btn" }, t.label);
    btn.dataset.id = t.id;
    btn.addEventListener("click", () => activateTab(t.id));
    tabs.appendChild(btn);
  });

  wrap.appendChild(tabs);
  wrap.appendChild(panelHost);
  container.appendChild(wrap);

  let startTab = "table";
  try { startTab = sessionStorage.getItem(tabKey) || "table"; } catch { /* noop */ }
  activateTab(tabDefs.some(t => t.id === startTab) ? startTab : "table");

  // Live for the whole campaign view, independent of the active tab: a DM's
  // initiative request reaches a player anywhere in the app, and every roll
  // shows as an overlay + notification for the whole table.
  const unsubModal = mountInitiativeModal(campaign.id, user, (entry) => db.log.add(campaign.id, entry));
  const unsubRollOverlay = mountRollOverlay(campaign.id);

  // What the AI assistant knows about this campaign: the party, and for the DM the NPCs
  const unsubAi = setAiContext("campaign", async () => {
    const [ruleset, party, npcs, story] = await Promise.all([
      loadRuleset(),
      once(cb => db.characters.subscribeCampaignParty(campaign.id, cb)),
      isDm ? once(cb => db.characters.subscribeCampaignNpcs(campaign.id, cb)) : Promise.resolve([]),
      once(cb => isDm ? db.story.subscribe(campaign.id, cb) : db.story.subscribeRevealed(campaign.id, cb)).catch(() => [])
    ]);
    const lines = [`Campaign "${campaign.name}". The user is ${isDm ? "the Dungeon Master" : "a player"}.`];
    const players = Object.entries(campaign.memberNames || {}).filter(([uid]) => uid !== campaign.dmUid).map(([, n]) => n);
    if (players.length) lines.push(`Players: ${players.join(", ")}`);
    if (party.length) lines.push(`Party:\n${party.map(c => `- ${characterLine(c, ruleset)}`).join("\n")}`);
    if (npcs.length) lines.push(`NPCs on the roster:\n${npcs.slice(0, 30).map(c => `- ${characterLine(c, ruleset)}`).join("\n")}`);
    const st = storySummary(story || [], isDm);
    if (st) lines.push(`Story so far (${isDm ? "the DM's planner" : "what the DM shared"}):\n${st}`);
    return { label: `Campaign ${campaign.name}`, text: lines.join("\n"), campaignId: campaign.id, campaignName: campaign.name, isDm };
  });

  return () => { mountToken++; activeUnmount?.(); unsubModal(); unsubRollOverlay(); unsubAi(); };
}
