/* Carpark Finder — Jurong East-Bukit Batok GRC
 *
 * Who it's for: Grassroots Leaders, who park free at every HDB carpark in the
 * GRC (any time, season lots included). The job: nearest carpark with space,
 * then one tap to drive there.
 *
 * Static data (built by scripts/build-data.mjs):
 *   data/carparks.json  HDB carparks inside the GRC, with lat/lng
 *   data/grc.geojson    GRC boundary (GE2025)
 * Live data:
 *   https://api.data.gov.sg/v1/transport/carpark-availability  (refreshed every 60 s)
 * Geocoding:
 *   Photon for suggestions while typing; Nominatim as a submit-only fallback.
 */
(() => {
  "use strict";

  const AVAIL_URL = "https://api.data.gov.sg/v1/transport/carpark-availability";
  const REFRESH_MS = 60_000;
  const NEAREST_N = 8;
  const STALE_MS = 60 * 60_000; // readings older than 1 h are flagged
  const RECENT_KEY = "jebb.recentPlaces";
  const LOT_LABEL = { Y: "Motorcycle", H: "Heavy vehicle", L: "Loading bay" };

  const $ = (id) => document.getElementById(id);
  const canHover = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  let carparks = [];
  let byId = new Map();
  let availability = new Map(); // id -> { lots: {C:{avail,total}}, updated }
  const markers = new Map(); // id -> L.Marker
  let you = null; // { lat, lng, label }
  let youMarker = null;
  let lastFetched = null;
  let showFull = false; // include full carparks in the nearest list
  let showAll = false; // list every carpark (keyboard / screen-reader path to all markers)
  let nearIds = new Set(); // carparks currently in the list
  let bestId = null; // nearest with space and a fresh reading

  // ---------- Map ----------
  const map = L.map("map", {
    zoomControl: false,
    minZoom: 11,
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
    minZoom: 11,
    maxZoom: 19,
    detectRetina: true,
    attribution:
      '<img src="https://www.onemap.gov.sg/web-assets/images/logo/om_logo.png" alt="" style="height:16px;width:16px;vertical-align:middle"/> ' +
      '<a href="https://www.onemap.gov.sg/" target="_blank" rel="noopener">OneMap</a> © contributors | ' +
      '<a href="https://www.sla.gov.sg/" target="_blank" rel="noopener">Singapore Land Authority</a>',
  }).addTo(map);

  // Pins show their free-lot count from zoom 15 up; further out they shrink to
  // dots, except the carparks in the list, which always keep their number.
  const syncZoomClass = () => map.getContainer().classList.toggle("zoomed-out", map.getZoom() < 15);
  map.on("zoomend", syncZoomClass);
  syncZoomClass();

  // Track whether a popup is open, so a tap that only dismisses it does nothing else.
  let popupOpen = false;
  let openerId = null; // list row that opened the current popup, for returning focus
  map.on("popupopen", (e) => {
    popupOpen = true;
    const el = e.popup.getElement();
    const pop = el?.querySelector(".pop");
    if (pop) {
      el.setAttribute("role", "dialog");
      el.setAttribute("aria-label", pop.dataset.label || "Carpark details");
    }
    // Opened from the list (keyboard or tap): put focus on the main action.
    if (openerId) el?.querySelector(".nav-btn")?.focus({ preventScroll: true });
  });
  map.on("popupclose", () => {
    popupOpen = false;
    if (openerId) {
      const back = $("list").querySelector(`li[data-id="${CSS.escape(openerId)}"] .row-main`);
      const a = document.activeElement;
      if (back && (!a || a === document.body || a.closest?.(".leaflet-popup"))) back.focus({ preventScroll: true });
      openerId = null;
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && popupOpen && !e.target.closest?.("#search")) map.closePopup();
  });

  const POPUP_OPTS = { autoPan: true, maxWidth: 300, autoPanPadding: [16, 16] };

  // Re-render an open popup from current data without Leaflet re-panning the map.
  // update() re-runs the bound content function; setContent(string) would replace
  // it for good and leave the popup showing old counts and distances.
  function refreshPopup(layer) {
    const popup = layer.getPopup();
    if (!popup) return;
    const prev = popup.options.autoPan;
    const hadFocus = popup.getElement()?.contains(document.activeElement);
    popup.options.autoPan = false;
    popup.update();
    popup.options.autoPan = prev;
    // update() rebuilds the content; keep a keyboard user's place on Navigate.
    if (hadFocus) popup.getElement()?.querySelector(".nav-btn")?.focus({ preventScroll: true });
  }

  // ---------- Helpers ----------
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  function haversine(a, b) {
    const R = 6371000, r = Math.PI / 180;
    const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  const fmtDist = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);
  const spokenDist = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} metres` : `${(m / 1000).toFixed(1)} kilometres`);
  const fmtTime = (d) => d.toLocaleTimeString("en-SG", { hour: "numeric", minute: "2-digit" });
  const isStale = (d) => Date.now() - d.getTime() > STALE_MS;
  function fmtAge(d) {
    const min = Math.round((Date.now() - d.getTime()) / 60_000);
    if (min < 1) return "just now";
    if (min < 60) return `${min} min ago`;
    const h = Math.floor(min / 60);
    if (h < 48) return `${h} h ago`;
    return `${Math.floor(h / 24)} days ago`;
  }
  // HDB's "Multi-Storey Car Park" etc., in the words people use.
  function shortType(t) {
    const s = String(t).toLowerCase();
    if (s.includes("multi")) return "Multi-storey";
    if (s.includes("basement")) return "Basement";
    if (s.includes("surface")) return "Open-air";
    if (s.includes("mechanised")) return "Mechanised";
    return String(t).replace(/ car park$/i, "");
  }

  // toast(msg, ms) or toast(msg, { ms, action: { label, run } })
  function toast(msg, opts = {}) {
    const { ms = 4000, action = null } = typeof opts === "number" ? { ms: opts } : opts;
    const t = $("toast");
    const btn = $("toast-action");
    toast.hasAction = !!action;
    t.hidden = false; // unhide first so screen readers notice the new text
    $("toast-msg").textContent = msg;
    btn.hidden = !action;
    btn.onclick = action ? () => { hide(); action.run(); } : null;
    if (action) btn.textContent = action.label;
    function hide() { t.hidden = true; clearTimeout(toast._t); }
    clearTimeout(toast._t);
    toast._t = setTimeout(hide, ms);
  }

  // An Undo toast only makes sense until the location changes again.
  function dismissUndo() {
    if (!toast.hasAction) return;
    $("toast").hidden = true;
    clearTimeout(toast._t);
    toast.hasAction = false;
  }

  // Bumped on every location change, so slow searches can tell they're out of date.
  let locVersion = 0;

  // Persistent messages at the top of the panel (outside the GRC, live counts
  // down, offline, location blocked). Unlike toasts they stay until resolved.
  const notes = new Map();
  function setNote(key, text) {
    if (text) notes.set(key, text);
    else notes.delete(key);
    const box = $("notes");
    box.innerHTML = "";
    for (const t of notes.values()) {
      const p = document.createElement("p");
      p.className = "note";
      p.textContent = t;
      box.appendChild(p);
    }
  }

  // Point-in-polygon for the GRC boundary ([lng, lat] coordinates).
  let grcGeom = null;
  function inRing([x, y], ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  const inPolygon = (pt, rings) => inRing(pt, rings[0]) && !rings.slice(1).some((h) => inRing(pt, h));
  function insideGrc(lat, lng) {
    if (!grcGeom) return true;
    const pt = [lng, lat];
    if (grcGeom.type === "Polygon") return inPolygon(pt, grcGeom.coordinates);
    if (grcGeom.type === "MultiPolygon") return grcGeom.coordinates.some((p) => inPolygon(pt, p));
    return true;
  }

  // ---------- Carpark state ----------
  function info(cp) {
    const live = availability.get(cp.id);
    const a = live?.lots?.C;
    const stale = !!(live?.updated && isStale(live.updated));
    let st = "na";
    if (a && a.total) {
      if (a.avail <= 0) st = "full";
      else if (a.avail < 10 || a.avail / a.total < 0.1) st = "low";
      else st = "ok";
    }
    return { live, a, st, stale };
  }

  // What the count says, in words, so status never depends on colour alone.
  function countWords({ a, st }) {
    if (st === "na") return { big: "–", small: "no live count" };
    if (st === "full") return { big: "Full", small: `0 of ${a.total}` };
    return { big: String(a.avail), small: st === "low" ? "left" : "free" };
  }

  function spokenStatus(cp) {
    const { a, st, stale } = info(cp);
    const s =
      st === "na" ? "no live count" :
      st === "full" ? "full" :
      `${a.avail} car ${a.avail === 1 ? "lot" : "lots"} free`;
    return stale ? `${s}, reading over an hour old` : s;
  }

  // ---------- Popups ----------
  const NAV_ICON =
    '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M21.7 11.3 12.7 2.3a1 1 0 0 0-1.4 0l-9 9a1 1 0 0 0 0 1.4l9 9a1 1 0 0 0 1.4 0l9-9a1 1 0 0 0 0-1.4ZM14 14.5V12h-4v3H8v-4a1 1 0 0 1 1-1h5V7.5l3.5 3.5-3.5 3.5Z"/></svg>';

  // Driving directions from the device's current location (Google Maps app on phones).
  const navUrl = (cp) =>
    `https://www.google.com/maps/dir/?api=1&destination=${cp.lat},${cp.lng}&travelmode=driving`;

  function popupHtml(cp) {
    const i = info(cp);
    const { live, a, st, stale } = i;
    const dist = you ? fmtDist(haversine(you, cp)) : null;

    let count;
    if (st === "na") count = `<p class="pop-count st-na"><b>No live count</b></p>`;
    else if (st === "full") count = `<p class="pop-count st-full"><b>Full</b> <span>0 of ${a.total} car lots free</span></p>`;
    else count = `<p class="pop-count st-${st}"><b>${a.avail}</b> <span>car ${a.avail === 1 ? "lot" : "lots"} free of ${a.total}</span></p>`;

    const others = live
      ? ["Y", "H", "L"].filter((k) => live.lots[k]).map((k) => `${LOT_LABEL[k]} ${live.lots[k].avail}`).join(" · ")
      : "";
    const reading = live?.updated
      ? `<p class="pop-reading${stale ? " stale" : ""}">${stale ? "⚠ " : ""}Reading from ${fmtTime(live.updated)} (${fmtAge(live.updated)})</p>`
      : "";
    const gantry = cp.gantry && cp.gantry < 9 ? `<p class="pop-note">Height limit ${cp.gantry} m</p>` : "";

    return `<div class="pop" data-label="${esc(cp.address)}">
      <h3>${esc(cp.address)}</h3>
      <p class="pop-sub"><span class="free-tag">Free for GLs</span> ${esc(shortType(cp.type))}${dist ? ` · ${dist} away` : ""}</p>
      ${count}
      ${reading}
      ${others ? `<p class="pop-note">${others}</p>` : ""}
      ${gantry}
      <a class="nav-btn" href="${navUrl(cp)}" target="_blank" rel="noopener">${NAV_ICON}Navigate in Google Maps</a>
      <p class="pop-id">Carpark ${esc(cp.id)}</p>
    </div>`;
  }

  function tooltipHtml(cp) {
    const i = info(cp);
    const w = countWords(i);
    const lots = i.st === "na" ? "No live count" : i.st === "full" ? `<b class="txt-full">Full</b>` : `<b class="txt-${i.st}">${w.big}</b> free of ${i.a.total}`;
    const age = i.live?.updated ? ` · <span class="${i.stale ? "txt-stale" : ""}">${i.stale ? "⚠ " : ""}${fmtAge(i.live.updated)}</span>` : "";
    return `<div class="tip"><div class="tip-addr">${esc(cp.address)}</div><div>${lots}${age}</div></div>`;
  }

  // ---------- Markers ----------
  // Each pin is a small pill showing the free-lot count, so status is readable
  // without colour. Markers are mouse/touch only; the list is the keyboard path.
  function pinClass(cp) {
    const { st, stale } = info(cp);
    return `pin st-${st}${stale ? " stale" : ""}${nearIds.has(cp.id) ? " near" : ""}${bestId === cp.id ? " best" : ""}`;
  }
  function pinText(cp) {
    const { a, st } = info(cp);
    if (st === "na") return "–";
    return a.avail > 999 ? "999+" : String(a.avail);
  }

  function drawCarparks() {
    for (const cp of carparks) {
      let m = markers.get(cp.id);
      if (!m) {
        m = L.marker([cp.lat, cp.lng], {
          icon: L.divIcon({ className: "pin-wrap", html: '<span class="pin"></span>', iconSize: [0, 0], popupAnchor: [0, -14], tooltipAnchor: [0, -14] }),
          keyboard: false,
          riseOnHover: true,
        }).addTo(map);
        m.bindPopup(() => popupHtml(cp), POPUP_OPTS);
        m.on("click", () => { openerId = null; });
        // Highlight the matching list row while this carpark's popup is open.
        m.on("popupopen", () => setActive(cp.id));
        m.on("popupclose", () => { if (activeId === cp.id) setActive(null); });
        if (canHover) {
          // Hover previews; tooltips are a separate layer, so they never close a popup.
          m.bindTooltip(() => tooltipHtml(cp), { direction: "top", opacity: 1, className: "cp-tip" });
        }
        markers.set(cp.id, m);
      }
      const pin = m.getElement()?.firstElementChild;
      if (pin) {
        pin.className = pinClass(cp);
        pin.textContent = pinText(cp);
      }
      // Keep listed carparks and the best bet on top of the cluster.
      m.setZIndexOffset(bestId === cp.id ? 900 : nearIds.has(cp.id) ? 500 : 0);
      if (m.isPopupOpen()) refreshPopup(m);
      if (m.getTooltip()?.isOpen()) m.getTooltip().update();
    }
  }

  // ---------- List ----------
  let activeId = null; // carpark whose popup is open
  function setActive(id) {
    activeId = id;
    $("list").querySelectorAll("li").forEach((li) => {
      const on = li.dataset.id === id;
      li.classList.toggle("is-active", on);
      if (on) li.setAttribute("aria-current", "true");
      else li.removeAttribute("aria-current");
    });
  }

  function rankedFromYou() {
    return carparks
      .map((cp) => ({ cp, d: haversine(you, cp), ...info(cp) }))
      .sort((x, y) => x.d - y.d);
  }

  function computeRows() {
    if (showAll) {
      const rows = you ? rankedFromYou() : carparks.map((cp) => ({ cp, d: null, ...info(cp) })).sort((x, y) => x.cp.address.localeCompare(y.cp.address, "en", { numeric: true }));
      return { rows, hiddenFull: 0 };
    }
    if (!you) return { rows: [], hiddenFull: 0 };
    const ranked = rankedFromYou();
    // Nearest carparks you can actually park in; full ones go behind a toggle.
    let rows = ranked.filter((r) => r.st !== "full").slice(0, NEAREST_N);
    const reach = rows.length ? rows[rows.length - 1].d : Infinity;
    const full = ranked.filter((r) => r.st === "full" && r.d <= reach);
    if (showFull) rows = [...rows, ...full].sort((x, y) => x.d - y.d);
    return { rows, hiddenFull: full.length };
  }

  function rowHtml(r, isBest) {
    const { cp, d, live, stale } = r;
    const w = countWords(r);
    const meta = [d != null ? fmtDist(d) : null, shortType(cp.type), live?.updated ? `<span class="${stale ? "txt-stale" : ""}">${stale ? "⚠ " : ""}${fmtAge(live.updated)}</span>` : null]
      .filter(Boolean)
      .join(" · ");
    const name = `${cp.address}${isBest ? ", best bet" : ""}, ${spokenStatus(cp)}${d != null ? `, ${spokenDist(d)} away` : ""}. Show on map`;
    return `
      <button type="button" class="row-main" aria-label="${esc(name)}">
        <span class="row-addr">${esc(cp.address)}</span>
        <span class="row-meta">${isBest ? '<span class="tag">Best bet</span>' : ""}${meta}</span>
      </button>
      <span class="row-count st-${r.st}${stale ? " stale" : ""}" aria-hidden="true"><b>${w.big}</b><small>${w.small}</small></span>
      <a class="go" href="${navUrl(cp)}" target="_blank" rel="noopener" aria-label="Drive to ${esc(cp.address)} in Google Maps">${NAV_ICON}<span>Go</span></a>`;
  }

  function openFromList(cp) {
    // Put the carpark in the lower part of the map so its popup (which opens
    // above the marker) has room instead of being clipped under the header.
    const z = Math.max(map.getZoom(), 17);
    const lift = Math.max(0, map.getSize().y / 2 - 40); // marker ~40px above the map's bottom edge
    const centre = map.unproject(map.project([cp.lat, cp.lng], z).subtract([0, lift]), z);
    map.closePopup();
    map.setView(centre, z, { animate: false });
    openerId = cp.id;
    markers.get(cp.id).openPopup();
  }

  function renderList() {
    const list = $("list");
    const { rows, hiddenFull } = computeRows();
    const inList = you || showAll;

    // Remember focus so a refresh doesn't throw keyboard users back to the top.
    const focused = document.activeElement?.closest?.("#list li");
    const focusId = focused?.dataset.id;
    const focusPart = document.activeElement?.classList.contains("go") ? ".go" : ".row-main";

    // Best bet: nearest fresh carpark with space. If that one only has a few lots
    // left, prefer one with plenty that's at most 150 m further away.
    bestId = null;
    if (you && !showAll) {
      const first = rows.find((r) => (r.st === "ok" || r.st === "low") && !r.stale);
      const roomier = first?.st === "low" ? rows.find((r) => r.st === "ok" && !r.stale && r.d <= first.d + 150) : null;
      bestId = (roomier || first)?.cp.id ?? null;
    }
    nearIds = new Set(you && !showAll ? rows.map((r) => r.cp.id) : []);

    $("start").hidden = !!inList;
    list.hidden = !inList;
    $("list-foot").hidden = !you;
    $("clear").hidden = !you && !showAll;
    $("list-title").textContent = showAll
      ? you ? `All carparks, nearest to ${you.label}` : "All carparks in the GRC"
      : you ? `Nearest to ${you.label}` : "Find a carpark";

    list.innerHTML = "";
    for (const r of rows) {
      const li = document.createElement("li");
      li.dataset.id = r.cp.id;
      li.className = `row${r.cp.id === bestId ? " is-best" : ""}${r.cp.id === activeId ? " is-active" : ""}`;
      if (r.cp.id === activeId) li.setAttribute("aria-current", "true");
      li.innerHTML = rowHtml(r, r.cp.id === bestId);
      li.querySelector(".row-main").addEventListener("click", () => openFromList(r.cp));
      list.appendChild(li);
    }
    if (focusId) list.querySelector(`li[data-id="${CSS.escape(focusId)}"] ${focusPart}`)?.focus({ preventScroll: true });

    // Toggles under the list
    const more = $("list-more");
    more.innerHTML = "";
    if (you && !showAll && hiddenFull > 0) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "link-btn";
      b.textContent = showFull ? "Hide full carparks" : `Show ${hiddenFull} full ${hiddenFull === 1 ? "carpark" : "carparks"} nearby`;
      b.addEventListener("click", () => { showFull = !showFull; renderList(); drawCarparks(); });
      more.appendChild(b);
    }
    if (inList) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "link-btn";
      b.textContent = showAll ? (you ? "Show nearest only" : "Back") : `Show all ${carparks.length} carparks`;
      b.addEventListener("click", () => { showAll = !showAll; renderList(); drawCarparks(); $("list-title").focus({ preventScroll: true }); });
      more.appendChild(b);
    }
  }

  function announce() {
    if (!you) return;
    const best = bestId && byId.get(bestId);
    $("summary").textContent = (notes.has("outside") ? notes.get("outside") + " " : "") + (best
      ? `Nearest to ${you.label}: best bet is ${best.address}, ${spokenDist(haversine(you, best))} away, ${spokenStatus(best)}.`
      : `Nearest to ${you.label}: no carpark nearby has a fresh live count. Check the list.`);
  }

  // ---------- Location ----------
  function clearYou() {
    locVersion++;
    dismissUndo();
    you = null;
    showFull = false;
    setNote("outside", null);
    setNote("locate", null);
    if (youMarker) { youMarker.remove(); youMarker = null; }
    document.body.classList.remove("has-location");
    map.invalidateSize(); // the phone map grows back when there's no location
    renderList();
    drawCarparks();
  }

  function setYou(lat, lng, label, { fit = true } = {}) {
    // A new location makes any open carpark popup stale; close it so its
    // auto-pan can't drag the map away from the place just chosen.
    if (fit) map.closePopup();
    locVersion++;
    dismissUndo(); // an older Undo would now undo the wrong thing
    setNote("locate", null); // there's a location now, however it was set
    you = { lat, lng, label };
    showAll = false;
    showFull = false;
    document.body.classList.add("has-location");
    if (!youMarker) {
      youMarker = L.marker([lat, lng], {
        icon: L.divIcon({ className: "", html: '<div class="you-marker"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
        zIndexOffset: 1000,
        keyboard: false,
        title: "",
      }).addTo(map);
    } else {
      youMarker.setLatLng([lat, lng]);
    }
    youMarker.bindPopup(() => `<b>${esc(you.label)}</b>`);
    youMarker.getElement()?.setAttribute("aria-label", `Your location: ${label}`);
    youMarker.getElement()?.setAttribute("role", "img");
    renderList();
    drawCarparks();

    // Say so when the location is outside the GRC, instead of silently listing far carparks.
    if (!insideGrc(lat, lng)) {
      const who = label === "your location" ? "You're" : `${label.charAt(0).toUpperCase()}${label.slice(1)} is`;
      const nearest = rankedFromYou()[0];
      setNote("outside", `${who} outside Jurong East–Bukit Batok GRC. The closest GRC carpark is ${fmtDist(nearest.d)} away.`);
    } else {
      setNote("outside", null);
    }
    announce();
    map.invalidateSize(); // the phone layout resizes the map once a location is set
    if (fit) {
      const nearest = rankedFromYou().filter((r) => r.st !== "full").slice(0, 4).map(({ cp }) => [cp.lat, cp.lng]);
      map.fitBounds(L.latLngBounds([[lat, lng], ...nearest]).pad(0.2), { maxZoom: 17, animate: !reduceMotion });
    }
    markers.forEach((m) => { if (m.isPopupOpen()) refreshPopup(m); });
  }

  // Change the location, keeping the search box in sync, and offer Undo when
  // the change came from a map pin.
  function moveTo(lat, lng, label, { query = "", undoable = false, fit = true } = {}) {
    const before = { you, query: input.value };
    input.value = query;
    setYou(lat, lng, label, { fit });
    if (undoable) {
      toast(`Location set to ${label}.`, {
        ms: 7000,
        action: {
          label: "Undo",
          run: () => {
            input.value = before.query;
            if (before.you) setYou(before.you.lat, before.you.lng, before.you.label);
            else clearYou();
          },
        },
      });
    }
  }

  let locating = false;
  function locate({ quiet = false } = {}) {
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
        input.focus();
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 }
    );
  }
  $("locate").addEventListener("click", () => locate());
  $("start-locate").addEventListener("click", () => locate());
  $("browse").addEventListener("click", () => { showAll = true; renderList(); drawCarparks(); $("list-title").focus({ preventScroll: true }); });
  $("clear").addEventListener("click", () => { input.value = ""; showAll = false; clearYou(); $("list-title").focus({ preventScroll: true }); });

  // Tapping the map offers "Set my location here" (with Undo) rather than
  // moving you straight away. A tap that only closes a popup does nothing else.
  let tapDismissedPopup = false;
  map.on("preclick", () => { tapDismissedPopup = popupOpen; });
  map.on("click", (e) => {
    if (tapDismissedPopup) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pin-btn";
    btn.textContent = "Set my location here";
    btn.addEventListener("click", () => {
      map.closePopup();
      moveTo(e.latlng.lat, e.latlng.lng, "the pinned spot", { undoable: true, fit: false });
      // The popup holding this button is gone; give focus a sensible home.
      $("list-title").focus({ preventScroll: true });
    });
    openerId = null;
    L.popup({ ...POPUP_OPTS, className: "pin-popup", minWidth: 0 }).setLatLng(e.latlng).setContent(btn).openOn(map);
    btn.focus({ preventScroll: true });
  });

  // ---------- Recent places ----------
  function loadRecent() {
    try { return JSON.parse(localStorage.getItem(RECENT_KEY)) || []; } catch { return []; }
  }
  function saveRecent(p) {
    try {
      const list = [p, ...loadRecent().filter((r) => r.label !== p.label)].slice(0, 4);
      localStorage.setItem(RECENT_KEY, JSON.stringify(list));
    } catch { /* storage blocked: recent places are a convenience only */ }
    renderRecent();
  }
  function renderRecent() {
    const items = loadRecent();
    const ul = $("recent-list");
    ul.innerHTML = "";
    for (const p of items) {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip";
      b.textContent = p.label;
      b.addEventListener("click", () => {
        moveTo(p.lat, p.lng, p.label, { query: p.label });
        saveRecent(p); // most recently used first
        $("list-title").focus({ preventScroll: true }); // this button disappears with the start screen
      });
      li.appendChild(b);
      ul.appendChild(li);
    }
    $("recent").hidden = items.length === 0;
  }

  // ---------- Address search ----------
  // Suggestions while typing: Photon (OSM geocoder built for autocomplete),
  // biased to Singapore and towards the GRC. Nominatim is a fallback on submit
  // only (its usage policy forbids autocomplete).
  const SG_BBOX = "103.59,1.15,104.10,1.48";
  const input = $("q");
  const results = $("results");
  let suggestions = []; // [{ lat, lng, label, detail }]
  let suggestionsFor = ""; // the query those suggestions answer
  let submitSeq = 0; // newest address search; older answers are dropped
  let active = -1;
  let typingTimer = null;
  let inflight = null;

  function hideResults() {
    results.hidden = true;
    results.innerHTML = "";
    suggestions = [];
    active = -1;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  }

  function fromPhoton(f) {
    const p = f.properties;
    const [lng, lat] = f.geometry.coordinates;
    const street = [p.housenumber, p.street].filter(Boolean).join(" ");
    const isPostcode = p.osm_value === "postcode";
    const label = isPostcode ? `Singapore ${p.name}` : p.name || street || p.locality || p.district;
    const detail = [p.name && street !== p.name ? street : "", p.locality || p.district, p.postcode && !isPostcode ? `S(${p.postcode})` : ""]
      .filter((s) => s && s !== label)
      .join(" · ");
    return { lat, lng, label, detail };
  }

  async function suggest(q, signal) {
    const params = new URLSearchParams({ q, limit: "8", lang: "en", bbox: SG_BBOX, lat: "1.345", lon: "103.75" });
    const res = await fetch(`https://photon.komoot.io/api/?${params}`, { signal });
    if (!res.ok) throw new Error(`Suggest error ${res.status}`);
    const json = await res.json();
    const kept = [];
    return json.features
      .filter((f) => f.properties.countrycode === "SG")
      .map(fromPhoton)
      .filter((s) => {
        if (!s.label) return false;
        // Same name within 200 m is the same place (e.g. a building mapped twice).
        const name = s.label.toLowerCase();
        if (kept.some((k) => k.name === name && haversine(k, s) < 200)) return false;
        kept.push({ name, lat: s.lat, lng: s.lng });
        return true;
      })
      .slice(0, 6);
  }

  async function nominatim(q, signal) {
    const params = new URLSearchParams({ format: "json", countrycodes: "sg", limit: "1" });
    if (/^\d{6}$/.test(q)) params.set("postalcode", q);
    else params.set("q", q);
    const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, { headers: { Accept: "application/json" }, signal });
    if (!res.ok) throw new Error(`Geocoder error ${res.status}`);
    const [h] = await res.json();
    if (!h) return null;
    const parts = h.display_name.split(",").map((s) => s.trim());
    const label = h.name || (/^\d+[A-Z]?$/i.test(parts[0]) ? `${parts[0]} ${parts[1]}` : parts[0]);
    return { lat: Number(h.lat), lng: Number(h.lon), label };
  }

  function choose(s) {
    hideResults();
    setNote("locate", null); // a searched place replaces the need for location
    input.blur(); // closes the phone keyboard so the map is visible
    saveRecent({ lat: s.lat, lng: s.lng, label: s.label });
    moveTo(s.lat, s.lng, s.label, { query: s.label });
    $("list-title").focus({ preventScroll: true });
  }

  function highlight(i) {
    const items = results.querySelectorAll("li");
    items.forEach((li, j) => li.setAttribute("aria-selected", String(j === i)));
    active = i;
    if (items[i]) {
      input.setAttribute("aria-activedescendant", items[i].id);
      items[i].scrollIntoView({ block: "nearest" });
    }
  }

  function renderSuggestions(q) {
    results.innerHTML = "";
    const words = q.split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const re = words.length ? new RegExp(`(${words.join("|")})`, "ig") : null;
    // Bold the matches on the plain name, escaping each piece, so a query can't
    // match inside an HTML entity like &amp;.
    const marked = (label) =>
      re ? label.split(re).map((part, i) => (i % 2 ? `<mark>${esc(part)}</mark>` : esc(part))).join("") : esc(label);
    suggestions.forEach((s, i) => {
      const li = document.createElement("li");
      li.id = `sugg-${i}`;
      li.setAttribute("role", "option");
      li.innerHTML = `<span class="s-label">${marked(s.label)}</span>` +
        (s.detail ? `<span class="s-detail">${esc(s.detail)}</span>` : "");
      // mousedown (not click) so it fires before the input loses focus
      li.addEventListener("mousedown", (e) => { e.preventDefault(); choose(s); });
      li.addEventListener("mousemove", () => { if (active !== i) highlight(i); });
      results.appendChild(li);
    });
    results.hidden = suggestions.length === 0;
    input.setAttribute("aria-expanded", String(!results.hidden));
    active = -1;
  }

  // A single non-selectable line in the dropdown: "Searching…", "No matches…".
  function showSearchStatus(text) {
    suggestions = [];
    active = -1;
    results.innerHTML = "";
    const li = document.createElement("li");
    li.className = "s-status";
    li.setAttribute("role", "option");
    li.setAttribute("aria-disabled", "true");
    li.textContent = text;
    li.addEventListener("mousedown", (e) => e.preventDefault());
    results.appendChild(li);
    results.hidden = false;
    input.setAttribute("aria-expanded", "true");
  }

  input.addEventListener("input", () => {
    const q = input.value.trim();
    clearTimeout(typingTimer);
    inflight?.abort();
    // The text changed, so any highlighted suggestion no longer stands for it.
    if (active >= 0) {
      results.querySelectorAll("li").forEach((li) => li.setAttribute("aria-selected", "false"));
      input.removeAttribute("aria-activedescendant");
      active = -1;
    }
    if (q.length < 2) return hideResults();
    if (!suggestions.length) showSearchStatus("Searching…");
    typingTimer = setTimeout(async () => {
      inflight = new AbortController();
      try {
        const found = await suggest(q, inflight.signal);
        if (input.value.trim() !== q) return;
        suggestions = found;
        suggestionsFor = q;
        if (found.length) renderSuggestions(q);
        else showSearchStatus("No matches yet. Press Enter to search anyway.");
      } catch (err) {
        if (err.name === "AbortError") return;
        console.warn(err);
        if (input.value.trim() === q) showSearchStatus("Suggestions aren't available. Press Enter to search.");
      }
    }, 250);
  });

  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      // Close the suggestions; never let the browser wipe the search box on Esc.
      e.preventDefault();
      return hideResults();
    }
    if (results.hidden || !suggestions.length) return;
    if (e.key === "ArrowDown") { e.preventDefault(); highlight((active + 1) % suggestions.length); }
    else if (e.key === "ArrowUp") { e.preventDefault(); highlight((active - 1 + suggestions.length) % suggestions.length); }
  });

  input.addEventListener("focus", () => { if (suggestions.length) { results.hidden = false; input.setAttribute("aria-expanded", "true"); } });
  input.addEventListener("blur", () => setTimeout(() => { results.hidden = true; input.setAttribute("aria-expanded", "false"); }, 150));

  $("search").addEventListener("submit", async (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (!q) return;
    clearTimeout(typingTimer);
    inflight?.abort();
    // Every submit supersedes any search still in flight.
    const mine = ++submitSeq;
    const btn = e.currentTarget.querySelector(".search-btn");
    btn.textContent = "Search";
    // Suggestions on screen only count if they answer exactly what's typed now.
    const fresh = suggestionsFor === q;
    if (fresh && active >= 0 && suggestions[active]) return choose(suggestions[active]);
    let top = fresh ? suggestions[0] : undefined; // read before the status line clears the list
    if (top) return choose(top);
    // The button only changes its label: a disabled submit button would block
    // Enter, and a newer search must always be able to start.
    btn.textContent = "Searching…";
    showSearchStatus("Searching…");
    // If the location changes, the text is edited, or a newer search starts
    // while this is in flight, its answer is out of date and must not move anyone.
    const v = locVersion;
    const stillCurrent = () => {
      if (mine !== submitSeq) return false;
      if (v !== locVersion) { hideResults(); return false; } // drop the "Searching…" line too
      return input.value.trim() === q;
    };
    try {
      top = (await suggest(q, AbortSignal.timeout(8000)).catch(() => []))[0];
      if (!stillCurrent()) return;
      if (!top) top = await nominatim(q, AbortSignal.timeout(10000));
      if (!stillCurrent()) return;
      if (!top) {
        showSearchStatus(`No match for "${q}" in Singapore. Try a street name or postal code.`);
        return;
      }
      choose(top);
    } catch (err) {
      console.error(err);
      if (mine === submitSeq) {
        showSearchStatus(
          err.name === "TimeoutError"
            ? "Search is taking too long. Check your connection and try again."
            : "Search failed. Check your connection and try again."
        );
      }
    } finally {
      if (mine === submitSeq) btn.textContent = "Search";
    }
  });

  // ---------- Live availability ----------
  // background: true for timed refreshes, which must not reshuffle the list
  // under someone's finger.
  async function loadAvailability({ background = false } = {}) {
    try {
      const res = await fetch(AVAIL_URL, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const next = new Map();
      for (const row of json.items?.[0]?.carpark_data ?? []) {
        if (!byId.has(row.carpark_number)) continue;
        const lots = {};
        for (const i of row.carpark_info) {
          const t = i.lot_type;
          lots[t] = { avail: (lots[t]?.avail ?? 0) + Number(i.lots_available), total: (lots[t]?.total ?? 0) + Number(i.total_lots) };
        }
        next.set(row.carpark_number, { lots, updated: new Date(row.update_datetime + "+08:00") });
      }
      availability = next;
      lastFetched = new Date();
      $("updated").textContent = `Live · ${fmtTime(lastFetched)}`;
      setNote("live", null);
    } catch (err) {
      console.error(err);
      $("updated").textContent = lastFetched ? `Not updating · ${fmtTime(lastFetched)}` : "Live counts unavailable";
      setNote(
        "live",
        lastFetched
          ? `Live counts aren't updating. Last update ${fmtTime(lastFetched)}, so counts may be out of date.`
          : "Live counts couldn't load, so carparks show without free-lot numbers. Retrying every minute."
      );
    }
    if (!background || !listBusy()) renderList();
    drawCarparks();
  }

  // The list counts as busy for a moment after a touch or click inside it.
  let listBusyUntil = 0;
  const listBusy = () => Date.now() < listBusyUntil;
  ["pointerdown", "focusin"].forEach((ev) =>
    $("list").addEventListener(ev, () => { listBusyUntil = Date.now() + 3000; })
  );

  // Offline: say so, and refresh as soon as the connection is back.
  const syncOnline = () =>
    setNote("offline", navigator.onLine ? null : "You're offline. Counts will update when you reconnect.");
  window.addEventListener("offline", syncOnline);
  window.addEventListener("online", () => { syncOnline(); loadAvailability({ background: true }); });
  syncOnline();

  // ---------- Boot ----------
  let boundary = null;
  const boundaryStyle = () => {
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--boundary").trim();
    return { color: accent, weight: 3, opacity: 0.9, dashArray: "8 6", fillColor: accent, fillOpacity: 0.08 };
  };
  darkQuery.addEventListener("change", () => {
    tiles.setUrl(tileUrl());
    boundary?.setStyle(boundaryStyle());
  });

  async function init() {
    renderRecent();
    const [cpData, grc] = await Promise.all([
      fetch("data/carparks.json").then((r) => r.json()),
      fetch("data/grc.geojson").then((r) => r.json()),
    ]);
    carparks = cpData.carparks;
    byId = new Map(carparks.map((c) => [c.id, c]));
    grcGeom = grc.features?.[0]?.geometry ?? null;

    boundary = L.geoJSON(grc, { style: boundaryStyle(), interactive: false }).addTo(map);
    map.invalidateSize(); // container may have been sized after L.map() ran
    map.fitBounds(boundary.getBounds(), { padding: [10, 10], maxZoom: 15, animate: false });

    renderList();
    drawCarparks();
    await loadAvailability();
    setInterval(() => loadAvailability({ background: true }), REFRESH_MS);
    // Keep "x min ago" labels current between fetches.
    setInterval(() => {
      if (document.hidden) return;
      if (!listBusy()) renderList();
      drawCarparks();
    }, 30_000);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && Date.now() - (lastFetched?.getTime() ?? 0) > REFRESH_MS) loadAvailability({ background: true });
    });

    // If location is already allowed, go straight to "near me".
    try {
      const perm = await navigator.permissions?.query({ name: "geolocation" });
      if (perm?.state === "granted" && !you) locate({ quiet: true });
    } catch { /* permissions API unavailable: wait for a tap */ }
  }

  init().catch((err) => {
    console.error("Carpark data failed to load:", err);
    toast("Couldn't load the carpark list. Check your connection and reload the page.", 10000);
  });
})();
