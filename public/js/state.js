// Shared app state and small DOM helpers. Every other app module imports this;
// it imports only the pure lib modules, so it never takes part in a cycle.
import { lotStatus, spokenStatusText } from "./lib/carparks.js";

export const $ = (id) => document.getElementById(id);
export const canHover = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
export const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
export const phoneQuery = window.matchMedia("(max-width: 760px)");
export const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
export const isPhone = () => phoneQuery.matches;
export const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// The shelter filter is remembered on this device (a driver who wants cover
// usually always does).
const SHELTER_KEY = "shelterFilter";
const SHELTERS = ["all", "sheltered", "open"];
function loadShelter() {
  try { const v = localStorage.getItem(SHELTER_KEY); return SHELTERS.includes(v) ? v : "all"; } catch { return "all"; }
}
export function setShelter(v) {
  state.shelter = SHELTERS.includes(v) ? v : "all";
  try { localStorage.setItem(SHELTER_KEY, state.shelter); } catch { /* storage blocked */ }
}

export const state = {
  carparks: [],
  byId: new Map(),
  availability: new Map(), // id -> { lots: {C:{avail,total}}, updated }
  liveLoaded: false, // first live fetch has finished (success or failure)
  lastFetched: null,
  you: null, // { lat, lng, label }
  currentQuery: "", // the search text that produced the current location
  lastNoMatch: false, // the last search found nothing (search box shows the failed text)
  locVersion: 0, // bumped on every location change, so slow searches can tell they're out of date
  showFull: false, // include full carparks in the nearest list
  showAll: false, // list every carpark (keyboard / screen-reader path to all markers)
  shelter: loadShelter(), // "all" | "sheltered" | "open": which carparks the list and map show
  nearIds: new Set(), // carparks currently in the nearest list
  bestId: null, // nearest with plenty of space and a fresh reading
  activeId: null, // carpark whose popup or detail is open
  detailId: null, // phone: carpark shown in the panel's detail view
  prevView: null, // map view to return to after a carpark opened from the list
};

export function info(cp) {
  const live = state.availability.get(cp.id);
  return { live, ...lotStatus(live, { liveLoaded: state.liveLoaded }) };
}
export const spokenStatus = (cp) => spokenStatusText(info(cp));


// Keyboard vs pointer: move focus to headings only for keyboard users, so
// taps don't leave a focus ring on the results heading.
let kbd = false;
document.addEventListener("keydown", (e) => { if (!e.metaKey && !e.ctrlKey) kbd = true; }, true);
document.addEventListener("pointerdown", () => { kbd = false; }, true);
export const usingKeyboard = () => kbd;
export const focusTitle = () => { if (kbd) $("list-title").focus({ preventScroll: true }); };
