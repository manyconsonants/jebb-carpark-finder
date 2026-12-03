/* Carpark Finder — Jurong East-Bukit Batok GRC
 *
 * Who it's for: Grassroots Leaders, who park free at every HDB carpark in the
 * GRC (any time, season lots included). The job: nearest carpark with space,
 * then one tap to drive there.
 *
 * Modules (all under js/):
 *   lib/       pure logic shared with Node (geo, formatting, carpark status) — unit-tested
 *   state.js   shared app state and DOM helpers
 *   ui.js      toasts and notes
 *   map.js     Leaflet map, pins, popups, GRC boundary
 *   list.js    nearest list, phone detail view
 *   location.js  Near me, map taps, recent places
 *   search.js  address search (Photon suggestions, Nominatim fallback)
 *   live.js    live lot counts from data.gov.sg
 *
 * Static data (built by scripts/build-data.mjs):
 *   data/carparks.json  HDB carparks inside the GRC, with lat/lng
 *   data/grc.geojson    GRC boundary (GE2025)
 */
import { state, phoneQuery, isPhone } from "./state.js";
import { toast } from "./ui.js";
import { map, drawCarparks, showGrc, fitGrc } from "./map.js";
import { renderList, closeDetail } from "./list.js";
import { renderRecent, locate } from "./location.js";
import "./search.js";
import { loadAvailability, startLiveUpdates } from "./live.js";

// Rotating the phone or resizing the window changes which layout applies.
phoneQuery.addEventListener("change", () => {
  if (!isPhone() && state.detailId) closeDetail({ restore: false });
  map.invalidateSize();
});

// Wait for layout to settle — but never more than 300 ms: background tabs
// don't run animation frames, and the data load mustn't wait on them.
const afterLayout = () =>
  Promise.race([
    new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
    new Promise((r) => setTimeout(r, 300)),
  ]);

async function init() {
  renderRecent();
  const [cpData, grc] = await Promise.all([
    fetch("data/carparks.json").then((r) => r.json()),
    fetch("data/grc.geojson").then((r) => r.json()),
  ]);
  state.carparks = cpData.carparks;
  state.byId = new Map(state.carparks.map((c) => [c.id, c]));
  state.grcGeom = grc.features?.[0]?.geometry ?? null;
  showGrc(grc);

  renderList();
  drawCarparks();
  // Fit the GRC once the layout has settled, so the first view isn't cropped.
  // Runs alongside the live-data load rather than in front of it.
  afterLayout().then(fitGrc);

  await loadAvailability();
  startLiveUpdates();

  // If location is already allowed, go straight to "near me".
  try {
    const perm = await navigator.permissions?.query({ name: "geolocation" });
    if (perm?.state === "granted" && !state.you) locate({ quiet: true });
  } catch { /* permissions API unavailable: wait for a tap */ }
}

init().catch((err) => {
  console.error("Carpark data failed to load:", err);
  toast("Couldn't load the carpark list. Check your connection and reload the page.", 10000);
});
