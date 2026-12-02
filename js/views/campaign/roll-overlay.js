import { db } from "../../db.js";
import { h, escapeHtml } from "../../util.js";
import { formatBreakdown, diceOf } from "../../dice/roll-logic.js";
import { DiceTray } from "../../dice/dice-tray.js";

// Mounted once per campaign view, independent of which tab is active — so a
// roll from the Actions tab, an NPC attack, or an initiative check is just as
// visible to the whole table as one made from the Game Table's dice tray.
export function mountRollOverlay(campaignId) {
  const overlay = h("div", { class: "roll-3d-overlay" });
  const stage = h("div", { class: "roll-3d-stage" });
  overlay.appendChild(stage);
  document.body.appendChild(overlay);
  const tray = new DiceTray(stage);

  const notifyStack = h("div", { class: "roll-notify-stack" });
  document.body.appendChild(notifyStack);

  let isInitialLoad = true;
  const seenIds = new Set();
  let hideTimer = null;

  // Rolls play one after another, in the order they were made. (Played at once, an attack's
  // damage roll started while its to-hit dice were still tumbling, and the to-hit result then
  // landed on top of the damage dice: the previous roll showing before the current one.)
  const queue = [];
  let playing = false;
  let disposed = false;
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  let lastShown = 0; // when the last result appeared: each stays up long enough to read
  function enqueue(entry) {
    queue.push(entry);
    // A long backlog (someone rolled many times quickly) skips to the most recent few
    if (queue.length > 3) queue.splice(0, queue.length - 3);
    if (!playing) drain();
  }
  async function drain() {
    playing = true;
    while (queue.length && !disposed) {
      const gap = lastShown + 1300 - performance.now();
      if (gap > 0) await wait(gap);
      const entry = queue.shift();
      if (!entry) continue;
      try { await playOverlay(entry); } catch (e) { console.warn("Roll overlay failed", e); }
    }
    playing = false;
  }

  async function playOverlay(entry) {
    const r = entry.result;
    clearTimeout(hideTimer);
    stage.querySelector(".roll-3d-result")?.remove();
    overlay.classList.add("show");
    // The dice are only for show: if they can't be drawn (no WebGL), the result still appears
    try {
      tray.clear(); // the last roll's dice mustn't show while the overlay fades in
      await tray.roll(diceOf(r), r.seed);
    } catch (e) { console.warn("3D dice unavailable", e); }
    if (disposed) return;
    const resultEl = h("div", { class: `roll-3d-result ${r.isCritHigh ? "crit-high" : ""} ${r.isCritLow ? "crit-low" : ""}` });
    resultEl.innerHTML = `
      <div class="who">${escapeHtml(entry.displayName)}</div>
      <div class="val">${r.total}</div>
      <div class="breakdown">${escapeHtml(entry.label || "")} \u2014 ${formatBreakdown(r)}${r.mode && r.mode !== "normal" ? ` (${r.mode})` : ""}</div>
    `;
    stage.appendChild(resultEl);
    lastShown = performance.now();
    hideTimer = setTimeout(() => { overlay.classList.remove("show"); }, 2800);
  }

  function showNotification(entry) {
    const r = entry.result;
    const card = h("div", { class: `roll-notify ${r.isCritHigh ? "crit-high" : ""} ${r.isCritLow ? "crit-low" : ""}` });
    card.innerHTML = `
      <div class="who">${escapeHtml(entry.displayName)}</div>
      <div class="what">${escapeHtml(entry.label || "Roll")}</div>
      <div class="result">${r.total}</div>
    `;
    notifyStack.appendChild(card);
    requestAnimationFrame(() => card.classList.add("show"));
    setTimeout(() => {
      card.classList.remove("show");
      setTimeout(() => card.remove(), 400);
    }, 4500);
  }

  const unsub = db.log.subscribe(campaignId, (entries) => {
    entries.forEach(entry => {
      if (entry.type === "roll" && !seenIds.has(entry.id) && !isInitialLoad) {
        enqueue(entry);
        showNotification(entry);
      }
      seenIds.add(entry.id);
    });
    isInitialLoad = false;
  });

  return () => { disposed = true; unsub(); clearTimeout(hideTimer); tray.dispose(); overlay.remove(); notifyStack.remove(); };
}
