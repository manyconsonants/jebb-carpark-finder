// Live lot counts from data.gov.sg, refreshed every minute.
// Each carpark shows its own reading age; a failed fetch shows a note.
import { state } from "./state.js";
import { parseAvailability } from "./lib/carparks.js";
import { fmtTime } from "./lib/format.js";
import { setNote } from "./ui.js";
import { drawCarparks } from "./map.js";
import { renderList, listBusy } from "./list.js";

const AVAIL_URL = "https://api.data.gov.sg/v1/transport/carpark-availability";
const REFRESH_MS = 60_000;

// background: true for timed refreshes, which must not reshuffle the list
// under someone's finger.
export async function loadAvailability({ background = false } = {}) {
  try {
    const res = await fetch(AVAIL_URL, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    state.availability = parseAvailability(await res.json(), (id) => state.byId.has(id));
    state.lastFetched = new Date();
    setNote("live", null);
  } catch (err) {
    console.error(err);
    setNote(
      "live",
      state.lastFetched
        ? `Live counts aren't updating. Last update ${fmtTime(state.lastFetched)}, so counts may be out of date.`
        : "Live counts couldn't load, so carparks show without free-lot numbers. Retrying every minute."
    );
  }
  state.liveLoaded = true;
  if (!background || !listBusy()) renderList();
  drawCarparks();
}

// Timed refreshes, after the first load.
export function startLiveUpdates() {
  setInterval(() => loadAvailability({ background: true }), REFRESH_MS);
  // Keep "x min ago" labels current between fetches.
  setInterval(() => {
    if (document.hidden) return;
    if (!listBusy()) renderList();
    drawCarparks();
  }, 30_000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && Date.now() - (state.lastFetched?.getTime() ?? 0) > REFRESH_MS) loadAvailability({ background: true });
  });
}

// Offline: say so, and refresh as soon as the connection is back.
const syncOnline = () =>
  setNote("offline", navigator.onLine ? null : "You're offline. Counts will update when you reconnect.");
window.addEventListener("offline", syncOnline);
window.addEventListener("online", () => { syncOnline(); loadAvailability({ background: true }); });
syncOnline();
