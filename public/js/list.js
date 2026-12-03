// The side panel: nearest-carpark list, phone detail view and screen-reader summary.
import { $, state, info, spokenStatus, reduceMotion, usingKeyboard, focusTitle, setShelter } from "./state.js";
import { haversine } from "./lib/geo.js";
import { spokenDist, matchesShelter } from "./lib/format.js";
import { nearestRows } from "./lib/carparks.js";
import { popupHtml, rowHtml, feeWords, shelterWords } from "./templates.js";
import { map, drawCarparks, drawPinStates, frameCarpark, openCarpark, saveView } from "./map.js";

export function setActive(id) {
  state.activeId = id;
  $("list").querySelectorAll("li").forEach((li) => {
    const on = li.dataset.id === id;
    li.classList.toggle("is-active", on);
    if (on) li.setAttribute("aria-current", "true");
    else li.removeAttribute("aria-current");
  });
  drawPinStates();
}

// Carparks that pass the All / Sheltered / Open-air filter.
const shown = () => state.carparks.filter((cp) => matchesShelter(cp, state.shelter));

export function rankedFromYou() {
  return shown()
    .map((cp) => ({ cp, d: haversine(state.you, cp), ...info(cp) }))
    .sort((x, y) => x.d - y.d);
}

// "Show all" lists every carpark within this distance (there are ~2,200
// island-wide, far too many for one list).
const ALL_WITHIN_M = 2000;
const grlCarparks = () => shown().filter((cp) => cp.grl);

function computeRows() {
  const { you, showAll, showFull } = state;
  if (!you) {
    // No location: "Show all" lists the GRL-free carparks, A to Z.
    if (!showAll) return { rows: [], hiddenFull: 0, best: null, nearIds: [] };
    const rows = grlCarparks().map((cp) => ({ cp, d: null, ...info(cp) }))
      .sort((x, y) => x.cp.address.localeCompare(y.cp.address, "en", { numeric: true }));
    return { rows, hiddenFull: 0, best: null, nearIds: [] };
  }
  const out = nearestRows(rankedFromYou(), { showFull, showAll });
  if (showAll) out.rows = out.rows.filter((r) => r.d <= ALL_WITHIN_M || r.cp.id === out.best);
  return out;
}

function rowLabel(r, isBest) {
  const { cp, d } = r;
  return `${cp.address}${isBest ? ", best bet" : ""}${feeWords(cp)}${shelterWords(cp)}, ${spokenStatus(cp)}${d != null ? `, ${spokenDist(d)} away` : ""}. Show details`;
}

export function renderList() {
  const list = $("list");
  const { rows, hiddenFull, best, nearIds } = computeRows();
  const { you, detailId } = state;
  const inList = !!(you || state.showAll);

  // Remember focus so a refresh doesn't throw keyboard users back to the top.
  const focused = document.activeElement?.closest?.("#list li");
  const focusId = focused?.dataset.id;
  const focusPart = document.activeElement?.classList.contains("go") ? ".go" : ".row-main";

  state.bestId = best;
  state.nearIds = new Set(nearIds);

  document.body.classList.toggle("at-start", !inList && !detailId);
  $("start").hidden = inList || !!detailId;
  $("detail").hidden = !detailId;
  $("shelter-filter").hidden = !!detailId;
  $("shelter-filter").querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.shelter === state.shelter)));
  list.hidden = !inList || !!detailId;
  $("list-more").hidden = !!detailId;
  $("list-foot").hidden = !you || !!detailId;
  $("clear").hidden = !inList;
  $("list-title").textContent = state.showAll
    ? you ? `All carparks within 2 km of ${you.label}` : "Free carparks"
    : you ? `Nearest to ${you.label}` : "Find a carpark";

  list.innerHTML = "";
  for (const r of rows) {
    const isBest = r.cp.id === best;
    const li = document.createElement("li");
    li.dataset.id = r.cp.id;
    li.className = `row${isBest ? " is-best" : ""}${r.cp.id === state.activeId ? " is-active" : ""}`;
    if (r.cp.id === state.activeId) li.setAttribute("aria-current", "true");
    li.innerHTML = rowHtml(r, isBest, rowLabel(r, isBest));
    li.querySelector(".row-main").addEventListener("click", () => openCarpark(r.cp, { fromList: true }));
    list.appendChild(li);
  }
  if (focusId) list.querySelector(`li[data-id="${CSS.escape(focusId)}"] ${focusPart}`)?.focus({ preventScroll: true });

  // Toggles under the list
  const more = $("list-more");
  more.innerHTML = "";
  const toggle = (text, fn) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "link-btn";
    b.textContent = text;
    b.addEventListener("click", () => { fn(); renderList(); drawCarparks(); $("panel").scrollTop = 0; focusTitle(); });
    more.appendChild(b);
  };
  if (you && !state.showAll && hiddenFull > 0) {
    toggle(state.showFull ? "Hide full carparks" : `Show ${hiddenFull} full ${hiddenFull === 1 ? "carpark" : "carparks"} nearby`, () => { state.showFull = !state.showFull; });
  }
  if (inList) {
    const allLabel = you ? "Show all carparks within 2 km" : `Show all ${grlCarparks().length} free carparks`;
    toggle(state.showAll ? (you ? "Show nearest only" : "Back") : allLabel, () => { state.showAll = !state.showAll; });
  }
}

export function announce() {
  const { you, bestId } = state;
  if (!you) return;
  const best = bestId && state.byId.get(bestId);
  $("summary").textContent = best
    ? `Nearest to ${you.label}: best bet is ${best.address}${feeWords(best)}, ${spokenDist(haversine(you, best))} away, ${spokenStatus(best)}.`
    : `Nearest to ${you.label}: no carpark nearby has a fresh live count. Check the list.`;
}

// ---------- Phone detail view ----------
// Carpark details replace the list in the panel, and the map frames both you
// and the carpark, so you never lose your bearings.
export function showDetail(cp) {
  saveView();
  state.detailId = cp.id;
  setActive(cp.id);
  renderDetail();
  renderList();
  $("panel").scrollTop = 0;
  frameCarpark(cp, { phone: true });
  drawCarparks();
  $("detail-body").querySelector(usingKeyboard() ? ".nav-btn" : "h3")?.focus({ preventScroll: true });
}
export function renderDetail() {
  if (!state.detailId) return;
  const body = $("detail-body");
  const hadFocus = body.contains(document.activeElement);
  body.innerHTML = popupHtml(state.byId.get(state.detailId));
  if (hadFocus) body.querySelector(".nav-btn")?.focus({ preventScroll: true });
}
export function closeDetail({ restore = true } = {}) {
  const id = state.detailId;
  if (!id) return;
  state.detailId = null;
  setActive(null);
  const prev = state.prevView;
  if (restore && prev) map.setView(prev.center, prev.zoom, { animate: !reduceMotion });
  state.prevView = null;
  renderList();
  drawCarparks();
  $("list").querySelector(`li[data-id="${CSS.escape(id)}"] .row-main`)?.focus({ preventScroll: true });
}
$("detail-back").addEventListener("click", () => closeDetail());

// All / Sheltered / Open-air: narrows both the list and the map pins.
$("shelter-filter").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-shelter]");
  if (!b || b.dataset.shelter === state.shelter) return;
  setShelter(b.dataset.shelter);
  renderList();
  drawCarparks();
  announce();
});

// The list counts as busy for a moment after a touch or click inside it, so
// timed refreshes don't reshuffle it under someone's finger.
let listBusyUntil = 0;
export const listBusy = () => Date.now() < listBusyUntil;
["pointerdown", "focusin"].forEach((ev) =>
  $("list").addEventListener(ev, () => { listBusyUntil = Date.now() + 3000; })
);
