// "Where am I": device location, tapping the map, and recent places.
import { $, state, insideGrc, nearestCarparkDist, reduceMotion, focusTitle } from "./state.js";
import { fmtDist } from "./lib/format.js";
import { toast, dismissUndo, setNote } from "./ui.js";
import { map, drawCarparks, refreshPopup, popupIsOpen, POPUP_OPTS } from "./map.js";
import { renderList, closeDetail, announce, rankedFromYou } from "./list.js";

const UNDO_MS = 15_000;
const RECENT_KEY = "jebb.recentPlaces";
const input = $("q");
let youMarker = null;

export function clearYou() {
  state.locVersion++;
  dismissUndo();
  if (state.detailId) closeDetail({ restore: false });
  state.prevView = null; // nothing to go back to once the location is cleared
  map.closePopup();
  state.you = null;
  state.currentQuery = "";
  state.showFull = false;
  setNote("outside", null);
  setNote("locate", null);
  if (youMarker) { youMarker.remove(); youMarker = null; }
  document.body.classList.remove("has-location");
  map.invalidateSize(); // the phone map grows back when there's no location
  renderList();
  drawCarparks();
}

export function setYou(lat, lng, label, { fit = true } = {}) {
  state.prevView = null; // a new location replaces any "go back" view
  if (state.detailId) closeDetail({ restore: false });
  // A new location makes any open carpark popup stale; close it so its
  // auto-pan can't drag the map away from the place just chosen.
  if (fit) map.closePopup();
  state.locVersion++;
  dismissUndo(); // an older Undo would now undo the wrong thing
  setNote("locate", null); // there's a location now, however it was set
  state.you = { lat, lng, label };
  state.showAll = false;
  state.showFull = false;
  document.body.classList.add("has-location");
  if (!youMarker) {
    youMarker = L.marker([lat, lng], {
      icon: L.divIcon({ className: "", html: '<div class="you-marker"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
      zIndexOffset: 2000,
      keyboard: false,
      interactive: false,
    }).addTo(map);
  } else {
    youMarker.setLatLng([lat, lng]);
  }
  youMarker.getElement()?.setAttribute("aria-label", `Your location: ${label}`);
  youMarker.getElement()?.setAttribute("role", "img");
  renderList();
  $("panel").scrollTop = 0; // results start at the top, with Best bet in view
  drawCarparks();

  // Say so when the location is outside the GRC, instead of silently listing far carparks.
  if (!insideGrc(lat, lng)) {
    const who = label === "your location" ? "You're" : `${label.charAt(0).toUpperCase()}${label.slice(1)} is`;
    setNote("outside", `${who} outside Jurong East–Bukit Batok GRC. The closest GRC carpark is ${fmtDist(nearestCarparkDist({ lat, lng }))} away.`);
  } else {
    setNote("outside", null);
  }
  announce();
  map.invalidateSize(); // the phone layout resizes the map once a location is set
  if (fit) {
    const nearest = rankedFromYou().filter((r) => r.st !== "full").slice(0, 4).map(({ cp }) => [cp.lat, cp.lng]);
    map.fitBounds(L.latLngBounds([[lat, lng], ...nearest]).pad(0.2), { maxZoom: 17, animate: !reduceMotion });
  }
  refreshPopup();
}

// Change the location, keeping the search box in sync, and offer Undo when
// the change came from a map pin.
export function moveTo(lat, lng, label, { query = "", undoable = false, fit = true } = {}) {
  const before = { you: state.you, query: state.currentQuery };
  input.value = query;
  state.currentQuery = query;
  state.lastNoMatch = false;
  setYou(lat, lng, label, { fit });
  if (undoable) {
    toast(`Location set to ${label}.`, {
      ms: UNDO_MS,
      action: {
        label: "Undo",
        run: () => {
          input.value = before.query;
          state.currentQuery = before.query;
          if (before.you) setYou(before.you.lat, before.you.lng, before.you.label);
          else clearYou();
        },
      },
    });
  }
}

let locating = false;
export function locate({ quiet = false } = {}) {
  if (!navigator.geolocation) {
    if (!quiet) toast("This browser can't share your location. Search an address instead.");
    return;
  }
  if (locating) return;
  locating = true;
  const buttons = [$("locate"), $("start-locate")];
  const labels = buttons.map((b) => b.querySelector("span").textContent);
  buttons.forEach((b) => { b.disabled = true; b.setAttribute("aria-busy", "true"); b.querySelector("span").textContent = "Locating…"; });
  const done = () => {
    locating = false;
    buttons.forEach((b, i) => { b.disabled = false; b.removeAttribute("aria-busy"); b.querySelector("span").textContent = labels[i]; });
  };
  navigator.geolocation.getCurrentPosition(
    (pos) => { done(); setNote("locate", null); moveTo(pos.coords.latitude, pos.coords.longitude, "your location"); },
    (err) => {
      done();
      if (quiet) return;
      // A lasting note (not a toast), so the way to fix it stays on screen.
      setNote(
        "locate",
        err.code === 1
          ? "Location is blocked for this site. To use Near me, allow location in your browser's site settings, then try again. You can still search an address."
          : "Couldn't get your location. Try Near me again, or search an address."
      );
      // Focus the note itself: focusing the search box would open the phone
      // keyboard right over the explanation.
      $("notes").querySelector('[data-key="locate"]')?.focus({ preventScroll: false });
    },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 }
  );
}
$("locate").addEventListener("click", () => locate());
$("start-locate").addEventListener("click", () => locate());
$("clear").addEventListener("click", () => { input.value = ""; state.showAll = false; clearYou(); focusTitle(); });

// Tapping the map offers "Set my location here" (with Undo) rather than
// moving you straight away. A tap that only closes a popup does nothing else.
let tapDismissedPopup = false;
map.on("preclick", () => { tapDismissedPopup = popupIsOpen(); });
map.on("click", (e) => {
  if (tapDismissedPopup) return;
  const outside = !insideGrc(e.latlng.lat, e.latlng.lng);
  const box = document.createElement("div");
  box.className = "pin-prompt";
  if (outside) {
    const p = document.createElement("p");
    p.className = "pin-warn";
    p.textContent = "This spot is outside the GRC.";
    box.appendChild(p);
  }
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "pin-btn";
  btn.textContent = outside ? "Set my location here anyway" : "Set my location here";
  btn.addEventListener("click", () => {
    map.closePopup();
    moveTo(e.latlng.lat, e.latlng.lng, "the pinned spot", { undoable: true, fit: false });
    focusTitle(); // the popup holding this button is gone
  });
  box.appendChild(btn);
  L.popup({ ...POPUP_OPTS, offset: [0, 0], className: "pin-popup", minWidth: 0 }).setLatLng(e.latlng).setContent(box).openOn(map);
  btn.focus({ preventScroll: true });
});

// ---------- Recent places ----------
// Only places inside the GRC are worth keeping; at most four, newest first.
function loadRecent() {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY)) || []; } catch { return []; }
}
function storeRecent(list) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 4))); } catch { /* storage blocked */ }
  renderRecent();
}
export function saveRecent(p) {
  if (!insideGrc(p.lat, p.lng)) return;
  storeRecent([p, ...loadRecent().filter((r) => r.label !== p.label)]);
}
const X_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M18.3 5.7 16.9 4.3 12 9.2 7.1 4.3 5.7 5.7 10.6 12l-4.9 4.9 1.4 1.4 4.9-4.9 4.9 4.9 1.4-1.4-4.9-4.9z"/></svg>';
export function renderRecent() {
  const items = loadRecent();
  const ul = $("recent-list");
  ul.innerHTML = "";
  items.forEach((p, i) => {
    const li = document.createElement("li");
    li.className = "chip-wrap";
    const b = document.createElement("button");
    b.type = "button";
    b.className = `chip${i === 0 ? " chip-last" : ""}`;
    b.textContent = p.label;
    b.addEventListener("click", () => {
      moveTo(p.lat, p.lng, p.label, { query: p.label });
      saveRecent(p); // most recently used first
      focusTitle(); // this button disappears with the start screen
    });
    const x = document.createElement("button");
    x.type = "button";
    x.className = "chip-x";
    x.innerHTML = X_ICON;
    x.setAttribute("aria-label", `Remove ${p.label} from recent places`);
    x.addEventListener("click", () => {
      storeRecent(loadRecent().filter((r) => r.label !== p.label));
      ($("recent-list").querySelector(".chip") || $("start-locate")).focus({ preventScroll: true });
    });
    li.append(b, x);
    ul.appendChild(li);
  });
  $("recent").hidden = items.length === 0;
}
