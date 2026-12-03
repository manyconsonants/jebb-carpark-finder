// The Leaflet map: basemap, GRC boundary, carpark pins and desktop popups.
// Phones show carpark details in the panel instead (see showDetail in list.js).
import { $, state, info, canHover, darkQuery, reduceMotion, isPhone, css } from "./state.js";
import { popupHtml, tooltipHtml } from "./templates.js";
import { isOpenAir, matchesShelter } from "./lib/format.js";
import { setActive, showDetail, renderDetail, closeDetail } from "./list.js";

export const map = L.map("map", {
  zoomControl: false,
  minZoom: 12,
  maxZoom: 19,
  zoomAnimation: !reduceMotion,
  fadeAnimation: !reduceMotion,
  markerZoomAnimation: !reduceMotion,
}).setView([1.345, 103.75], 14);
// Zoom buttons sit bottom-right so they never cover popups or the search dropdown.
L.control.zoom({ position: "bottomright" }).addTo(map);

// OneMap's Night basemap in dark mode, so the screen isn't a bright slab at night.
const tileUrl = () =>
  `https://www.onemap.gov.sg/maps/tiles/${darkQuery.matches ? "Night" : "Default"}/{z}/{x}/{y}.png`;
const tiles = L.tileLayer(tileUrl(), {
  minZoom: 12,
  maxZoom: 19,
  detectRetina: true,
  attribution:
    '<img src="https://www.onemap.gov.sg/web-assets/images/logo/om_logo.png" alt="" style="height:16px;width:16px;vertical-align:middle"/> ' +
    '<a href="https://www.onemap.gov.sg/" target="_blank" rel="noopener">OneMap</a> © contributors | ' +
    '<a href="https://www.sla.gov.sg/" target="_blank" rel="noopener">Singapore Land Authority</a>',
}).addTo(map);

// Phones: a "Key" button on the map, since the panel's key is below the fold.
const KeyControl = L.Control.extend({
  // Top-left: the bottom edge belongs to the zoom buttons and the map credits,
  // which wrap across the whole width on narrow phones.
  options: { position: "topleft" },
  onAdd() {
    const box = L.DomUtil.create("div", "map-key");
    box.innerHTML =
      '<button type="button" class="map-key-btn" aria-expanded="false" aria-controls="map-key-panel">Key</button>' +
      `<div id="map-key-panel" class="map-key-panel" hidden>${$("legend").innerHTML}</div>`;
    L.DomEvent.disableClickPropagation(box);
    const btn = box.querySelector("button");
    const panel = box.querySelector(".map-key-panel");
    btn.addEventListener("click", () => {
      panel.hidden = !panel.hidden;
      btn.setAttribute("aria-expanded", String(!panel.hidden));
    });
    return box;
  },
});
new KeyControl().addTo(map);

// Pins show their free-lot count from zoom 15 up; further out they shrink to
// dots, except the carparks in the list, which always keep their number.
const syncZoomClass = () => map.getContainer().classList.toggle("zoomed-out", map.getZoom() < 15);
map.on("zoomend", syncZoomClass);
syncZoomClass();

// ---------- Popups (desktop) ----------
export const POPUP_OPTS = { autoPan: true, maxWidth: 300, autoPanPadding: [16, 16], offset: [0, -14] };
let currentPopup = null;
let popupOpen = false;
let switching = false; // true while one carpark popup replaces another
export const popupIsOpen = () => popupOpen;

map.on("popupopen", (e) => {
  popupOpen = true;
  currentPopup = e.popup;
  const el = e.popup.getElement();
  if (e.popup.cpId) {
    setActive(e.popup.cpId);
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", state.byId.get(e.popup.cpId)?.address || "Carpark details");
    // Opened from the list: put focus on the main action.
    if (e.popup.fromList) el.querySelector(".nav-btn")?.focus({ preventScroll: true });
  }
});
map.on("popupclose", (e) => {
  popupOpen = false;
  if (currentPopup === e.popup) currentPopup = null;
  if (!e.popup.cpId) return;
  if (state.activeId === e.popup.cpId) setActive(null);
  if (switching) return;
  // Closing a carpark that was opened from the list: go back to the view you had.
  const prev = state.prevView;
  if (e.popup.fromList && prev) {
    map.setView(prev.center, prev.zoom, { animate: !reduceMotion });
    const back = $("list").querySelector(`li[data-id="${CSS.escape(e.popup.cpId)}"] .row-main`);
    const a = document.activeElement;
    if (back && (!a || a === document.body || a.closest?.(".leaflet-popup"))) back.focus({ preventScroll: true });
  }
  state.prevView = null;
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || e.target.closest?.("#search")) return;
  if (popupOpen) map.closePopup();
  else if (state.detailId) closeDetail();
});

function openCarparkPopup(cp, { fromList = false } = {}) {
  switching = true;
  const p = L.popup(POPUP_OPTS).setLatLng([cp.lat, cp.lng]).setContent(() => popupHtml(cp));
  p.cpId = cp.id;
  p.fromList = fromList;
  p.openOn(map);
  switching = false;
}

// Re-render the open popup from current data without Leaflet re-panning the map,
// keeping a keyboard user's place on the Go button.
export function refreshPopup() {
  const p = currentPopup;
  if (!p?.cpId) return;
  const hadFocus = p.getElement()?.contains(document.activeElement);
  const prev = p.options.autoPan;
  p.options.autoPan = false;
  p.update();
  p.options.autoPan = prev;
  if (hadFocus) p.getElement()?.querySelector(".nav-btn")?.focus({ preventScroll: true });
}

// Fit you and the carpark on screen (or just the carpark if there's no location).
export function frameCarpark(cp, { phone = false } = {}) {
  const opts = { maxZoom: 17, animate: false };
  const you = state.you;
  if (you) {
    const bounds = L.latLngBounds([[you.lat, you.lng], [cp.lat, cp.lng]]);
    // Desktop popups open above the pin, so leave room at the top.
    if (phone) map.fitBounds(bounds, { ...opts, padding: [40, 40] });
    else map.fitBounds(bounds, { ...opts, paddingTopLeft: [40, 320], paddingBottomRight: [40, 40] });
  } else if (phone) {
    map.setView([cp.lat, cp.lng], Math.max(map.getZoom(), 16), { animate: false });
  } else {
    const z = Math.max(map.getZoom(), 16);
    const lift = Math.max(0, map.getSize().y / 2 - 60);
    map.setView(map.unproject(map.project([cp.lat, cp.lng], z).subtract([0, lift]), z), z, { animate: false });
  }
}

export const saveView = () => { if (!state.prevView) state.prevView = { center: map.getCenter(), zoom: map.getZoom() }; };

export function openCarpark(cp, { fromList = false } = {}) {
  if (isPhone()) return showDetail(cp);
  if (fromList) {
    saveView();
    switching = true;
    map.closePopup();
    switching = false;
    frameCarpark(cp);
  } else {
    state.prevView = null;
  }
  openCarparkPopup(cp, { fromList });
}

// ---------- Markers ----------
// Each pin is a small pill showing the free-lot count, so status is readable
// without colour. Markers are mouse/touch only; the list is the keyboard path.
// There are ~2,200 carparks island-wide, so only those on or near the screen
// get a marker; markers are created and removed as the map moves.
const markers = new Map(); // id -> L.Marker
// Below this zoom only listed, open and GRL-free carparks get a marker, so a
// wide view never paints thousands of pins.
const ALL_PINS_ZOOM = 14;

function pinClass(cp) {
  const { st, stale } = info(cp);
  const { nearIds, bestId, activeId } = state;
  return `pin st-${st}${stale ? " stale" : ""}${cp.grl ? " grl" : ""}${isOpenAir(cp.type) ? " open" : ""}${nearIds.has(cp.id) ? " near" : ""}${bestId === cp.id ? " best" : ""}${activeId === cp.id ? " selected" : ""}`;
}
function pinText(cp) {
  const { a, st } = info(cp);
  if (st === "pending") return "…";
  if (st === "na") return "–";
  return a.avail > 999 ? "999+" : String(a.avail);
}
// Keep the open carpark, the best bet and listed carparks on top.
const zFor = (id) => (state.activeId === id ? 1000 : state.bestId === id ? 900 : state.nearIds.has(id) ? 500 : 0);

// Carparks that should have a marker right now.
function visibleCarparks() {
  const bounds = map.getBounds().pad(0.2);
  const wide = map.getZoom() < ALL_PINS_ZOOM;
  return state.carparks.filter((cp) => {
    if (cp.id === state.activeId) return true;
    if (!matchesShelter(cp, state.shelter)) return false;
    if (cp.id === state.bestId || state.nearIds.has(cp.id)) return true;
    if (wide && !cp.grl) return false;
    return bounds.contains([cp.lat, cp.lng]);
  });
}

function makeMarker(cp) {
  const m = L.marker([cp.lat, cp.lng], {
    icon: L.divIcon({ className: "pin-wrap", html: '<span class="pin"></span>', iconSize: [0, 0], tooltipAnchor: [0, -14] }),
    keyboard: false,
    riseOnHover: true,
  }).addTo(map);
  m.on("click", () => openCarpark(cp));
  if (canHover) {
    // Hover previews; tooltips are a separate layer, so they never close a popup.
    m.bindTooltip(() => tooltipHtml(cp), { direction: "top", opacity: 1, className: "cp-tip" });
  }
  markers.set(cp.id, m);
  return m;
}

// Add markers that came into view, drop ones that left, refresh the rest.
function syncMarkers() {
  const show = visibleCarparks();
  const ids = new Set(show.map((cp) => cp.id));
  markers.forEach((m, id) => {
    if (!ids.has(id)) { m.remove(); markers.delete(id); }
  });
  for (const cp of show) {
    const m = markers.get(cp.id) || makeMarker(cp);
    const pin = m.getElement()?.firstElementChild;
    if (pin) {
      pin.className = pinClass(cp);
      pin.textContent = pinText(cp);
      // Open-air: a rain badge on the top-left corner (Free ✓ takes the top-right).
      if (isOpenAir(cp.type)) pin.insertAdjacentHTML("beforeend", '<b class="rain">🌧️</b>');
    }
    m.setZIndexOffset(zFor(cp.id));
    if (m.getTooltip()?.isOpen()) m.getTooltip().update();
  }
  declutter();
}

export function drawCarparks() {
  if (!state.carparks.length) return;
  syncMarkers();
  refreshPopup();
  renderDetail();
}
// syncMarkers ends with declutter, so moving the map needs nothing else.
map.on("moveend", () => { if (state.carparks.length) syncMarkers(); });

// Cheap pin refresh for selection changes.
export function drawPinStates() {
  markers.forEach((m, id) => {
    m.getElement()?.firstElementChild?.classList.toggle("selected", id === state.activeId);
    m.setZIndexOffset(zFor(id));
  });
}

// Zoomed in (15+), every pin shows its number, even where pins overlap; the
// open carpark, Best bet and listed carparks sit on top (see zFor).
// Zoomed out, only listed carparks keep numbers, and where those overlap the
// most useful one stays a pill while the others tuck into dots.
export function declutter() {
  if (!markers.size) return;
  if (map.getZoom() >= 15) {
    markers.forEach((m) => m.getElement()?.firstElementChild?.classList.remove("tucked"));
    return;
  }
  const rank = (cp) => {
    const { a, st, stale } = info(cp);
    const lots = (st === "ok" || st === "low") && !stale ? a.avail : -1;
    if (cp.id === state.activeId) return 1e7;
    if (cp.id === state.bestId) return 1e6;
    if (state.nearIds.has(cp.id)) return 1e5 + lots; // listed carparks: roomier ones win clashes
    return lots;
  };
  const placed = [];
  const shown = [...markers.keys()].map((id) => state.byId.get(id)).filter(Boolean);
  for (const cp of shown.sort((x, y) => rank(y) - rank(x))) {
    const pin = markers.get(cp.id)?.getElement()?.firstElementChild;
    if (!pin) continue;
    const keep = rank(cp) >= 1e6; // the open carpark and the best bet always stay pills
    // Zoomed out, unlisted carparks are dots already and don't take space.
    if (!keep && !state.nearIds.has(cp.id)) { pin.classList.remove("tucked"); continue; }
    const p = map.latLngToContainerPoint([cp.lat, cp.lng]);
    const clash = placed.some((q) => Math.abs(q.x - p.x) < 34 && Math.abs(q.y - p.y) < 26);
    const tuck = clash && !keep;
    pin.classList.toggle("tucked", tuck);
    if (!tuck) placed.push(p);
  }
}

// ---------- GRC boundary (the free zone) ----------
// HDB carparks inside the GRC are free for GRLs, so the GRC gets a dashed
// edge and a light tint; outside it is ordinary (paid) map.
let boundary = null;
const boundaryStyle = () => ({
  color: css("--boundary"), weight: 3.5, opacity: 0.95, dashArray: "8 6",
  fill: true, fillColor: css("--boundary"), fillOpacity: Number(css("--zone-opacity")) || 0.06,
});
darkQuery.addEventListener("change", () => {
  tiles.setUrl(tileUrl());
  boundary?.setStyle(boundaryStyle());
});

export function showGrc(grc) {
  boundary = L.geoJSON(grc, { style: boundaryStyle(), interactive: false }).addTo(map);
}

// Frame the whole GRC (first view, before any location is chosen).
export function fitGrc() {
  map.invalidateSize();
  if (!state.you && boundary) map.fitBounds(boundary.getBounds(), { padding: [12, 12], maxZoom: 15, animate: false });
  declutter();
}
