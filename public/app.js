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
  const STALE_MS = 60 * 60_000; // a carpark's reading older than 1 h is flagged
  const UNDO_MS = 15_000;
  const RECENT_KEY = "jebb.recentPlaces";
  const LOT_LABEL = { Y: "Motorcycle", H: "Heavy vehicle", L: "Loading bay" };

  const $ = (id) => document.getElementById(id);
  const canHover = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
  const phoneQuery = window.matchMedia("(max-width: 760px)");
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const isPhone = () => phoneQuery.matches;
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  let carparks = [];
  let byId = new Map();
  let availability = new Map(); // id -> { lots: {C:{avail,total}}, updated }
  let liveLoaded = false; // first live fetch has finished (success or failure)
  const markers = new Map(); // id -> L.Marker
  let you = null; // { lat, lng, label }
  let youMarker = null;
  let currentQuery = ""; // the search text that produced the current location
  let lastFetched = null;
  let showFull = false; // include full carparks in the nearest list
  let showAll = false; // list every carpark (keyboard / screen-reader path to all markers)
  let nearIds = new Set(); // carparks currently in the nearest list
  let bestId = null; // nearest with plenty of space and a fresh reading
  let activeId = null; // carpark whose popup or detail is open
  let detailId = null; // phone: carpark shown in the panel's detail view

  // Keyboard vs pointer: move focus to headings only for keyboard users, so
  // taps don't leave a focus ring on the results heading.
  let kbd = false;
  document.addEventListener("keydown", (e) => { if (!e.metaKey && !e.ctrlKey) kbd = true; }, true);
  document.addEventListener("pointerdown", () => { kbd = false; }, true);
  const focusTitle = () => { if (kbd) $("list-title").focus({ preventScroll: true }); };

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
  // Phones show carpark details in the panel instead (see showDetail).
  const POPUP_OPTS = { autoPan: true, maxWidth: 300, autoPanPadding: [16, 16], offset: [0, -14] };
  let currentPopup = null;
  let popupOpen = false;
  let prevView = null; // map view to return to after a carpark opened from the list
  let switching = false; // true while one carpark popup replaces another

  map.on("popupopen", (e) => {
    popupOpen = true;
    currentPopup = e.popup;
    const el = e.popup.getElement();
    if (e.popup.cpId) {
      setActive(e.popup.cpId);
      el.setAttribute("role", "dialog");
      el.setAttribute("aria-label", byId.get(e.popup.cpId)?.address || "Carpark details");
      // Opened from the list: put focus on the main action.
      if (e.popup.fromList) el.querySelector(".nav-btn")?.focus({ preventScroll: true });
    }
  });
  map.on("popupclose", (e) => {
    popupOpen = false;
    if (currentPopup === e.popup) currentPopup = null;
    if (!e.popup.cpId) return;
    if (activeId === e.popup.cpId) setActive(null);
    if (switching) return;
    // Closing a carpark that was opened from the list: go back to the view you had.
    if (e.popup.fromList && prevView) {
      map.setView(prevView.center, prevView.zoom, { animate: !reduceMotion });
      const back = $("list").querySelector(`li[data-id="${CSS.escape(e.popup.cpId)}"] .row-main`);
      const a = document.activeElement;
      if (back && (!a || a === document.body || a.closest?.(".leaflet-popup"))) back.focus({ preventScroll: true });
    }
    prevView = null;
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.target.closest?.("#search")) return;
    if (popupOpen) map.closePopup();
    else if (detailId) closeDetail();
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
  function refreshPopup() {
    const p = currentPopup;
    if (!p?.cpId) return;
    const hadFocus = p.getElement()?.contains(document.activeElement);
    const prev = p.options.autoPan;
    p.options.autoPan = false;
    p.update();
    p.options.autoPan = prev;
    if (hadFocus) p.getElement()?.querySelector(".nav-btn")?.focus({ preventScroll: true });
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
  // Straight-line distances, so they're marked approximate.
  const fmtDist = (m) => (m < 1000 ? `~${Math.round(m / 10) * 10} m` : `~${(m / 1000).toFixed(1)} km`);
  const spokenDist = (m) => (m < 1000 ? `about ${Math.round(m / 10) * 10} metres` : `about ${(m / 1000).toFixed(1)} kilometres`);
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
  const nearestCarparkDist = (pt) => carparks.reduce((m, cp) => Math.min(m, haversine(pt, cp)), Infinity);

  // ---------- Toast ----------
  // toast(msg, ms) or toast(msg, { ms, action: { label, run } }).
  // Hovering or focusing the toast pauses its timer.
  let toastLeft = 0, toastStarted = 0;
  function hideToast() {
    $("toast").hidden = true;
    clearTimeout(toast._t);
    toast.hasAction = false;
    document.body.classList.remove("toast-open");
  }
  function startToastTimer(ms) {
    clearTimeout(toast._t);
    toastLeft = ms;
    toastStarted = Date.now();
    toast._t = setTimeout(hideToast, ms);
  }
  function toast(msg, opts = {}) {
    const { ms = 5000, action = null } = typeof opts === "number" ? { ms: opts } : opts;
    const t = $("toast");
    const btn = $("toast-action");
    toast.hasAction = !!action;
    t.hidden = false; // unhide first so screen readers notice the new text
    document.body.classList.add("toast-open");
    $("toast-msg").textContent = msg;
    btn.hidden = !action;
    btn.onclick = action ? () => { hideToast(); action.run(); } : null;
    if (action) btn.textContent = action.label;
    startToastTimer(ms);
  }
  const pauseToast = () => { clearTimeout(toast._t); toastLeft -= Date.now() - toastStarted; };
  const resumeToast = () => { if (!$("toast").hidden) startToastTimer(Math.max(toastLeft, 4000)); };
  ["mouseenter", "focusin"].forEach((ev) => $("toast").addEventListener(ev, pauseToast));
  ["mouseleave", "focusout"].forEach((ev) => $("toast").addEventListener(ev, resumeToast));

  // An Undo toast only makes sense until the location changes again.
  function dismissUndo() { if (toast.hasAction) hideToast(); }

  // Bumped on every location change, so slow searches can tell they're out of date.
  let locVersion = 0;

  // ---------- Notes ----------
  // Lasting messages at the top of the panel (outside the GRC, live counts
  // down, offline, location blocked). Unlike toasts they stay until resolved.
  // Notes change one at a time and only when their text changes, so screen
  // readers don't re-read them on every refresh and focus on a note survives.
  const notes = new Map();
  const noteEls = new Map();
  function setNote(key, text) {
    if ((notes.get(key) ?? null) === (text || null)) return;
    if (text) {
      notes.set(key, text);
      let p = noteEls.get(key);
      if (!p) {
        p = document.createElement("p");
        p.className = "note";
        p.dataset.key = key;
        p.tabIndex = -1;
        noteEls.set(key, p);
        $("notes").appendChild(p);
      }
      p.textContent = text;
    } else {
      notes.delete(key);
      noteEls.get(key)?.remove();
      noteEls.delete(key);
    }
  }

  // ---------- GRC boundary ----------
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
    let st = liveLoaded ? "na" : "pending";
    if (a && a.total) {
      if (a.avail <= 0) st = "full";
      else if (a.avail < 10 || a.avail / a.total < 0.1) st = "low";
      else st = "ok";
    }
    return { live, a, st, stale };
  }

  // What the count says, in words, so status never depends on colour alone.
  function countWords({ a, st }) {
    if (st === "pending") return { big: "…", small: "loading" };
    if (st === "na") return { big: "–", small: "no live count" };
    if (st === "full") return { big: "Full", small: `0 of ${a.total}` };
    return { big: String(a.avail), small: st === "low" ? "left" : "free" };
  }

  function spokenStatus(cp) {
    const { a, st, stale } = info(cp);
    const s =
      st === "pending" ? "live count loading" :
      st === "na" ? "no live count, you can still park here" :
      st === "full" ? "full" :
      `${a.avail} car ${a.avail === 1 ? "lot" : "lots"} free`;
    return stale ? `${s}, reading over an hour old` : s;
  }

  // ---------- Carpark details (popup on desktop, panel on phones) ----------
  const NAV_ICON =
    '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M21.7 11.3 12.7 2.3a1 1 0 0 0-1.4 0l-9 9a1 1 0 0 0 0 1.4l9 9a1 1 0 0 0 1.4 0l9-9a1 1 0 0 0 0-1.4ZM14 14.5V12h-4v3H8v-4a1 1 0 0 1 1-1h5V7.5l3.5 3.5-3.5 3.5Z"/></svg>';

  // Driving directions from the device's current location (Google Maps app on phones).
  const navUrl = (cp) =>
    `https://www.google.com/maps/dir/?api=1&destination=${cp.lat},${cp.lng}&travelmode=driving`;

  function popupHtml(cp) {
    const { live, a, st, stale } = info(cp);
    const dist = you ? fmtDist(haversine(you, cp)) : null;

    let count;
    if (st === "pending") count = `<p class="pop-count st-na"><b>Loading live count…</b></p>`;
    else if (st === "na") count = `<p class="pop-count st-na"><b>No live count</b></p><p class="pop-note">HDB doesn't report this carpark's lots. You can still park here free.</p>`;
    else if (st === "full") count = `<p class="pop-count st-full"><b>Full</b> <span>0 of ${a.total} car lots free</span></p>`;
    else count = `<p class="pop-count st-${st}"><b>${a.avail}</b> <span>car ${a.avail === 1 ? "lot" : "lots"} free of ${a.total}</span></p>`;

    const others = live
      ? ["Y", "H", "L"].filter((k) => live.lots[k]).map((k) => `${LOT_LABEL[k]} ${live.lots[k].avail}`).join(" · ")
      : "";
    const reading = live?.updated
      ? `<p class="pop-reading${stale ? " stale" : ""}">${stale ? "⚠ " : ""}Reading from ${fmtTime(live.updated)} (${fmtAge(live.updated)})</p>`
      : "";
    // Only height limits that could stop a car or van are worth showing.
    const gantry = cp.gantry && cp.gantry <= 2.4 ? `<p class="pop-warn">Height limit ${cp.gantry} m</p>` : "";
    const best = cp.id === bestId ? `<p class="pop-note"><span class="tag">Best bet</span> Nearest carpark with plenty of free lots and a recent reading.</p>` : "";

    return `<div class="pop">
      <h3 tabindex="-1">${esc(cp.address)}</h3>
      <p class="pop-sub">${esc(shortType(cp.type))}${dist ? ` · ${dist} away` : ""}</p>
      ${count}
      ${best}
      ${reading}
      ${others ? `<p class="pop-note">${others}</p>` : ""}
      ${gantry}
      <a class="nav-btn${st === "full" ? " quiet" : ""}" href="${navUrl(cp)}" target="_blank" rel="noopener" aria-label="Go: driving directions to ${esc(cp.address)} (opens Google Maps)">${NAV_ICON}Go</a>
    </div>`;
  }

  function tooltipHtml(cp) {
    const i = info(cp);
    const w = countWords(i);
    const lots =
      i.st === "pending" ? "Loading live count…" :
      i.st === "na" ? "No live count" :
      i.st === "full" ? `<b class="txt-full">Full</b>` :
      `<b class="txt-${i.st}">${w.big}</b> free of ${i.a.total}`;
    const age = i.live?.updated ? ` · <span class="${i.stale ? "txt-stale" : ""}">${i.stale ? "⚠ " : ""}${fmtAge(i.live.updated)}</span>` : "";
    return `<div class="tip"><div class="tip-addr">${esc(cp.address)}</div><div>${lots}${age}</div></div>`;
  }

  // Phones: carpark details replace the list in the panel, and the map frames
  // both you and the carpark, so you never lose your bearings.
  function showDetail(cp) {
    if (!prevView) prevView = { center: map.getCenter(), zoom: map.getZoom() };
    detailId = cp.id;
    setActive(cp.id);
    renderDetail();
    renderList();
    $("panel").scrollTop = 0;
    frameCarpark(cp, { phone: true });
    drawCarparks();
    $("detail-body").querySelector(kbd ? ".nav-btn" : "h3")?.focus({ preventScroll: true });
  }
  function renderDetail() {
    if (!detailId) return;
    const body = $("detail-body");
    const hadFocus = body.contains(document.activeElement);
    body.innerHTML = popupHtml(byId.get(detailId));
    if (hadFocus) body.querySelector(".nav-btn")?.focus({ preventScroll: true });
  }
  function closeDetail({ restore = true } = {}) {
    const id = detailId;
    if (!id) return;
    detailId = null;
    setActive(null);
    if (restore && prevView) map.setView(prevView.center, prevView.zoom, { animate: !reduceMotion });
    prevView = null;
    renderList();
    drawCarparks();
    $("list").querySelector(`li[data-id="${CSS.escape(id)}"] .row-main`)?.focus({ preventScroll: true });
  }
  $("detail-back").addEventListener("click", () => closeDetail());

  // Fit you and the carpark on screen (or just the carpark if there's no location).
  function frameCarpark(cp, { phone = false } = {}) {
    const opts = { maxZoom: 17, animate: false };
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

  function openCarpark(cp, { fromList = false } = {}) {
    if (isPhone()) return showDetail(cp);
    if (fromList) {
      if (!prevView) prevView = { center: map.getCenter(), zoom: map.getZoom() };
      switching = true;
      map.closePopup();
      switching = false;
      frameCarpark(cp);
    } else {
      prevView = null;
    }
    openCarparkPopup(cp, { fromList });
  }

  // ---------- Markers ----------
  // Each pin is a small pill showing the free-lot count, so status is readable
  // without colour. Markers are mouse/touch only; the list is the keyboard path.
  function pinClass(cp) {
    const { st, stale } = info(cp);
    return `pin st-${st}${stale ? " stale" : ""}${nearIds.has(cp.id) ? " near" : ""}${bestId === cp.id ? " best" : ""}${activeId === cp.id ? " selected" : ""}`;
  }
  function pinText(cp) {
    const { a, st } = info(cp);
    if (st === "pending") return "…";
    if (st === "na") return "–";
    return a.avail > 999 ? "999+" : String(a.avail);
  }

  function drawCarparks() {
    for (const cp of carparks) {
      let m = markers.get(cp.id);
      if (!m) {
        m = L.marker([cp.lat, cp.lng], {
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
      }
      const pin = m.getElement()?.firstElementChild;
      if (pin) {
        pin.className = pinClass(cp);
        pin.textContent = pinText(cp);
      }
      // Keep the open carpark, the best bet and listed carparks on top.
      m.setZIndexOffset(activeId === cp.id ? 1000 : bestId === cp.id ? 900 : nearIds.has(cp.id) ? 500 : 0);
      if (m.getTooltip()?.isOpen()) m.getTooltip().update();
    }
    refreshPopup();
    renderDetail();
    declutter();
  }

  // Zoomed in (15+), every pin shows its number, even where pins overlap; the
  // open carpark, Best bet and listed carparks sit on top (see setZIndexOffset).
  // Zoomed out, only listed carparks keep numbers, and where those overlap the
  // most useful one stays a pill while the others tuck into dots.
  function declutter() {
    if (!carparks.length) return;
    const zoomedOut = map.getZoom() < 15;
    if (!zoomedOut) {
      markers.forEach((m) => m.getElement()?.firstElementChild?.classList.remove("tucked"));
      return;
    }
    const rank = (cp) => {
      const { a, st, stale } = info(cp);
      const lots = (st === "ok" || st === "low") && !stale ? a.avail : -1;
      if (cp.id === activeId) return 1e7;
      if (cp.id === bestId) return 1e6;
      if (nearIds.has(cp.id)) return 1e5 + lots; // listed carparks: roomier ones win clashes
      return lots;
    };
    const placed = [];
    for (const cp of [...carparks].sort((x, y) => rank(y) - rank(x))) {
      const pin = markers.get(cp.id)?.getElement()?.firstElementChild;
      if (!pin) continue;
      const keep = rank(cp) >= 1e6; // the open carpark and the best bet always stay pills
      // Zoomed out, unlisted carparks are dots already and don't take space.
      if (zoomedOut && !keep && !nearIds.has(cp.id)) { pin.classList.remove("tucked"); continue; }
      const p = map.latLngToContainerPoint([cp.lat, cp.lng]);
      const clash = placed.some((q) => Math.abs(q.x - p.x) < 34 && Math.abs(q.y - p.y) < 26);
      const tuck = clash && !keep;
      pin.classList.toggle("tucked", tuck);
      if (!tuck) placed.push(p);
    }
  }
  map.on("zoomend moveend", declutter);

  // ---------- List ----------
  function setActive(id) {
    activeId = id;
    $("list").querySelectorAll("li").forEach((li) => {
      const on = li.dataset.id === id;
      li.classList.toggle("is-active", on);
      if (on) li.setAttribute("aria-current", "true");
      else li.removeAttribute("aria-current");
    });
    drawPinStates();
  }
  // Cheap pin refresh for selection changes.
  function drawPinStates() {
    markers.forEach((m, id) => {
      const pin = m.getElement()?.firstElementChild;
      if (pin) pin.classList.toggle("selected", id === activeId);
      m.setZIndexOffset(activeId === id ? 1000 : bestId === id ? 900 : nearIds.has(id) ? 500 : 0);
    });
  }

  function rankedFromYou() {
    return carparks
      .map((cp) => ({ cp, d: haversine(you, cp), ...info(cp) }))
      .sort((x, y) => x.d - y.d);
  }

  // Best bet: nearest fresh carpark with space. If that one only has a few lots
  // left, prefer one with plenty that's at most 150 m further away.
  function pickBest(rows) {
    const first = rows.find((r) => (r.st === "ok" || r.st === "low") && !r.stale);
    const roomier = first?.st === "low" ? rows.find((r) => r.st === "ok" && !r.stale && r.d <= first.d + 150) : null;
    return (roomier || first)?.cp.id ?? null;
  }

  function computeRows() {
    if (!you) {
      if (!showAll) return { rows: [], hiddenFull: 0, best: null };
      const rows = carparks.map((cp) => ({ cp, d: null, ...info(cp) }))
        .sort((x, y) => x.cp.address.localeCompare(y.cp.address, "en", { numeric: true }));
      return { rows, hiddenFull: 0, best: null };
    }
    const ranked = rankedFromYou();
    // Nearest carparks you can actually park in; full ones go behind a toggle.
    let near = ranked.filter((r) => r.st !== "full").slice(0, NEAREST_N);
    const reach = near.length ? near[near.length - 1].d : Infinity;
    const full = ranked.filter((r) => r.st === "full" && r.d <= reach);
    const best = pickBest(near);
    let rows = showAll ? ranked : showFull ? [...near, ...full].sort((x, y) => x.d - y.d) : near;
    // Best bet always comes first, so a glance at row 1 is the answer.
    if (best) rows = [rows.find((r) => r.cp.id === best), ...rows.filter((r) => r.cp.id !== best)].filter(Boolean);
    return { rows, hiddenFull: full.length, best, nearIds: near.map((r) => r.cp.id) };
  }

  function rowHtml(r, isBest) {
    const { cp, d, live, stale } = r;
    const w = countWords(r);
    const meta = [d != null ? fmtDist(d) : null, shortType(cp.type), live?.updated ? `<span class="${stale ? "txt-stale" : ""}">${stale ? "⚠ " : ""}${fmtAge(live.updated)}</span>` : null]
      .filter(Boolean)
      .join(" · ");
    const name = `${cp.address}${isBest ? ", best bet" : ""}, ${spokenStatus(cp)}${d != null ? `, ${spokenDist(d)} away` : ""}. Show details`;
    return `
      <button type="button" class="row-main" aria-label="${esc(name)}">
        <span class="row-addr">${esc(cp.address)}</span>
        <span class="row-meta">${isBest ? '<span class="tag">Best bet</span>' : ""}${meta}</span>
      </button>
      <span class="row-count st-${r.st}${stale ? " stale" : ""}" aria-hidden="true"><b>${w.big}</b><small>${w.small}</small></span>
      <a class="go${r.st === "full" ? " quiet" : ""}" href="${navUrl(cp)}" target="_blank" rel="noopener" aria-label="Go: driving directions to ${esc(cp.address)} (opens Google Maps)">${NAV_ICON}<span>Go</span></a>`;
  }

  function renderList() {
    const list = $("list");
    const { rows, hiddenFull, best, nearIds: near = [] } = computeRows();
    const inList = !!(you || showAll);

    // Remember focus so a refresh doesn't throw keyboard users back to the top.
    const focused = document.activeElement?.closest?.("#list li");
    const focusId = focused?.dataset.id;
    const focusPart = document.activeElement?.classList.contains("go") ? ".go" : ".row-main";

    bestId = best;
    nearIds = new Set(near);

    document.body.classList.toggle("at-start", !inList && !detailId);
    $("start").hidden = inList || !!detailId;
    $("detail").hidden = !detailId;
    list.hidden = !inList || !!detailId;
    $("list-more").hidden = !!detailId;
    $("list-foot").hidden = !you || !!detailId;
    $("clear").hidden = !inList;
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
    if (you && !showAll && hiddenFull > 0) {
      toggle(showFull ? "Hide full carparks" : `Show ${hiddenFull} full ${hiddenFull === 1 ? "carpark" : "carparks"} nearby`, () => { showFull = !showFull; });
    }
    if (inList) {
      toggle(showAll ? (you ? "Show nearest only" : "Back") : `Show all ${carparks.length} carparks`, () => { showAll = !showAll; });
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
    if (detailId) closeDetail({ restore: false });
    prevView = null; // nothing to go back to once the location is cleared
    map.closePopup();
    you = null;
    currentQuery = "";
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
    prevView = null; // a new location replaces any "go back" view
    if (detailId) closeDetail({ restore: false });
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
  function moveTo(lat, lng, label, { query = "", undoable = false, fit = true } = {}) {
    const before = { you, query: currentQuery };
    input.value = query;
    currentQuery = query;
    lastNoMatch = false;
    setYou(lat, lng, label, { fit });
    if (undoable) {
      toast(`Location set to ${label}.`, {
        ms: UNDO_MS,
        action: {
          label: "Undo",
          run: () => {
            input.value = before.query;
            currentQuery = before.query;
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
        // Focus the note itself: focusing the search box would open the phone
        // keyboard right over the explanation.
        $("notes").querySelector('[data-key="locate"]')?.focus({ preventScroll: false });
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 }
    );
  }
  $("locate").addEventListener("click", () => locate());
  $("start-locate").addEventListener("click", () => locate());
  $("clear").addEventListener("click", () => { input.value = ""; showAll = false; clearYou(); focusTitle(); });

  // Tapping the map offers "Set my location here" (with Undo) rather than
  // moving you straight away. A tap that only closes a popup does nothing else.
  let tapDismissedPopup = false;
  map.on("preclick", () => { tapDismissedPopup = popupOpen; });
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
  function saveRecent(p) {
    if (!insideGrc(p.lat, p.lng)) return;
    storeRecent([p, ...loadRecent().filter((r) => r.label !== p.label)]);
  }
  const X_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M18.3 5.7 16.9 4.3 12 9.2 7.1 4.3 5.7 5.7 10.6 12l-4.9 4.9 1.4 1.4 4.9-4.9 4.9 4.9 1.4-1.4-4.9-4.9z"/></svg>';
  function renderRecent() {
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
  let lastNoMatch = false;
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
    const area = p.locality || p.district;
    const detail = [p.name && street !== p.name ? street : "", area, p.postcode && !isPostcode ? `S(${p.postcode})` : ""]
      .filter((s) => s && s !== label)
      .join(" · ");
    return { lat, lng, label, detail, postcode: isPostcode ? "" : p.postcode, area, housenumber: p.housenumber, street: p.street };
  }

  async function suggest(q, signal) {
    const params = new URLSearchParams({ q, limit: "10", lang: "en", bbox: SG_BBOX, lat: "1.345", lon: "103.75" });
    const res = await fetch(`https://photon.komoot.io/api/?${params}`, { signal });
    if (!res.ok) throw new Error(`Suggest error ${res.status}`);
    const json = await res.json();
    const kept = [];
    let list = json.features
      .filter((f) => f.properties.countrycode === "SG")
      .map(fromPhoton)
      .filter((s) => {
        if (!s.label) return false;
        // Same name within 600 m is the same place (a building or a street mapped in pieces).
        const name = s.label.toLowerCase();
        if (kept.some((k) => k.name === name && haversine(k, s) < 600)) return false;
        kept.push({ name, lat: s.lat, lng: s.lng });
        return true;
      });
    // Places inside the GRC first; the rest say they're outside and how far.
    if (grcGeom && carparks.length) {
      list = list.map((s, i) => {
        const inside = insideGrc(s.lat, s.lng);
        const away = inside ? 0 : nearestCarparkDist(s);
        return { ...s, inside, away, i };
      });
      list.sort((x, y) => (x.inside === y.inside ? (x.inside ? x.i - y.i : x.away - y.away) : x.inside ? -1 : 1));
      list.forEach((s) => { if (!s.inside) s.outsideNote = `Outside GRC · ${fmtDist(s.away)} to nearest carpark`; });
    }
    list = list.slice(0, 6);
    // Names that still repeat get a short tell-apart in the dropdown (the chosen
    // place keeps its plain name in the heading).
    const counts = list.reduce((m, s) => m.set(s.label, (m.get(s.label) || 0) + 1), new Map());
    for (const s of list) {
      if (counts.get(s.label) > 1) s.tell = s.housenumber && s.street ? `${s.housenumber} ${s.street}` : s.postcode ? `S${s.postcode}` : s.area;
    }
    return list;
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
    setSearchStatus("");
    setNote("locate", null); // a searched place replaces the need for location
    input.blur(); // closes the phone keyboard so the map is visible
    saveRecent({ lat: s.lat, lng: s.lng, label: s.label });
    moveTo(s.lat, s.lng, s.label, { query: s.label });
    focusTitle();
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
      if (s.outsideNote) li.classList.add("is-outside");
      li.innerHTML = `<span class="s-label">${marked(s.label)}${s.tell ? ` <span class="s-tell">(${esc(s.tell)})</span>` : ""}</span>` +
        (s.detail ? `<span class="s-detail">${esc(s.detail)}</span>` : "") +
        (s.outsideNote ? `<span class="s-outside">${esc(s.outsideNote)}</span>` : "");
      // mousedown (not click) so it fires before the input loses focus
      li.addEventListener("mousedown", (e) => { e.preventDefault(); choose(s); });
      li.addEventListener("mousemove", () => { if (active !== i) highlight(i); });
      results.appendChild(li);
    });
    results.hidden = suggestions.length === 0;
    input.setAttribute("aria-expanded", String(!results.hidden));
    active = -1;
    const inside = suggestions.filter((s) => !s.outsideNote).length;
    const n = suggestions.length;
    setSearchStatus(`${n} ${n === 1 ? "suggestion" : "suggestions"}${inside < n ? `, ${inside} inside the GRC` : ""}. Use the arrow keys to choose.`);
  }

  // Announce search progress to screen readers (the dropdown lines aren't).
  function setSearchStatus(text) { $("search-status").textContent = text; }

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
    if (text !== "Searching…") setSearchStatus(text);
  }

  input.addEventListener("input", () => {
    const q = input.value.trim();
    clearTimeout(typingTimer);
    inflight?.abort();
    lastNoMatch = false;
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
  input.addEventListener("blur", () => setTimeout(() => {
    results.hidden = true;
    input.setAttribute("aria-expanded", "false");
    // After a search that found nothing, put back the text for the place being shown.
    if (lastNoMatch && you && document.activeElement !== input) {
      input.value = currentQuery;
      lastNoMatch = false;
    }
  }, 150));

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
    setSearchStatus("Searching…");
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
        lastNoMatch = true;
        showSearchStatus(`No match for "${q}" in Singapore. Try a street name or postal code.`);
        return;
      }
      choose(top);
    } catch (err) {
      console.error(err);
      if (mine === submitSeq) {
        lastNoMatch = true;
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
  // Each carpark shows its own reading age; a failed fetch shows a note.
  // background: true for timed refreshes, which must not reshuffle the list
  // under someone's finger.
  async function loadAvailability({ background = false } = {}) {
    let ok = true;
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
      setNote("live", null);
    } catch (err) {
      ok = false;
      console.error(err);
      setNote(
        "live",
        lastFetched
          ? `Live counts aren't updating. Last update ${fmtTime(lastFetched)}, so counts may be out of date.`
          : "Live counts couldn't load, so carparks show without free-lot numbers. Retrying every minute."
      );
    }
    liveLoaded = true;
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
  let outsideMask = null;
  const boundaryStyle = () => {
    const c = css("--boundary");
    return { color: c, weight: 3.5, opacity: 0.95, dashArray: "8 6", fill: false };
  };
  // Shade everything outside the GRC so "inside" is obvious at a glance.
  const maskStyle = () => ({ stroke: false, fillColor: css("--mask"), fillOpacity: Number(css("--mask-opacity")) || 0.2 });
  darkQuery.addEventListener("change", () => {
    tiles.setUrl(tileUrl());
    boundary?.setStyle(boundaryStyle());
    outsideMask?.setStyle(maskStyle());
  });
  // Rotating the phone or resizing the window changes which layout applies.
  phoneQuery.addEventListener("change", () => {
    if (!isPhone() && detailId) closeDetail({ restore: false });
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
    carparks = cpData.carparks;
    byId = new Map(carparks.map((c) => [c.id, c]));
    grcGeom = grc.features?.[0]?.geometry ?? null;

    if (grcGeom) {
      const toLatLng = (ring) => ring.map(([lng, lat]) => [lat, lng]);
      const polys = grcGeom.type === "Polygon" ? [grcGeom.coordinates] : grcGeom.coordinates;
      const world = [[-1, 101], [-1, 107], [4, 107], [4, 101]]; // well past the map's max bounds
      outsideMask = L.polygon([world, ...polys.map((p) => toLatLng(p[0]))], { ...maskStyle(), interactive: false }).addTo(map);
    }
    boundary = L.geoJSON(grc, { style: boundaryStyle(), interactive: false }).addTo(map);

    renderList();
    drawCarparks();
    // Fit the GRC once the layout has settled, so the first view isn't cropped.
    // Runs alongside the live-data load rather than in front of it.
    afterLayout().then(() => {
      map.invalidateSize();
      if (!you) map.fitBounds(boundary.getBounds(), { padding: [12, 12], maxZoom: 15, animate: false });
      declutter();
    });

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
