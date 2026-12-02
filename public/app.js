/* Carpark Finder — Jurong East-Bukit Batok GRC
 *
 * Static data (built by scripts/build-data.mjs):
 *   data/carparks.json  HDB carparks inside the GRC, with lat/lng
 *   data/grc.geojson    GRC boundary (GE2025)
 * Live data:
 *   https://api.data.gov.sg/v1/transport/carpark-availability  (refreshed every 60 s)
 * Geocoding:
 *   OpenStreetMap Nominatim (search only on submit, per its usage policy)
 */
(() => {
  "use strict";

  const AVAIL_URL = "https://api.data.gov.sg/v1/transport/carpark-availability";
  const REFRESH_MS = 60_000;
  const NEAREST_N = 10;
  const LOT_LABEL = { C: "Car", Y: "Motorcycle", H: "Heavy vehicle", L: "Loading bay" };

  const $ = (id) => document.getElementById(id);
  const canHover = window.matchMedia("(hover: hover) and (pointer: fine)").matches;

  let carparks = [];
  let availability = new Map(); // id -> { lots: {C:{avail,total}}, updated }
  let markers = new Map(); // id -> L.CircleMarker
  let you = null; // { lat, lng, label }
  let youMarker = null;
  let lastFetched = null;

  // ---------- Map ----------
  const map = L.map("map", { zoomControl: true, minZoom: 11, maxZoom: 19 }).setView([1.345, 103.75], 14);
  L.tileLayer("https://www.onemap.gov.sg/maps/tiles/Default/{z}/{x}/{y}.png", {
    minZoom: 11,
    maxZoom: 19,
    detectRetina: true,
    attribution:
      '<img src="https://www.onemap.gov.sg/web-assets/images/logo/om_logo.png" style="height:16px;width:16px;vertical-align:middle"/> ' +
      '<a href="https://www.onemap.gov.sg/" target="_blank" rel="noopener">OneMap</a> © contributors | ' +
      '<a href="https://www.sla.gov.sg/" target="_blank" rel="noopener">Singapore Land Authority</a>',
  }).addTo(map);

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
  const fmtTime = (d) => d.toLocaleTimeString("en-SG", { hour: "numeric", minute: "2-digit" });
  const STALE_MS = 60 * 60_000; // readings older than 1 h are flagged
  const isStale = (d) => Date.now() - d.getTime() > STALE_MS;
  function fmtAge(d) {
    const min = Math.round((Date.now() - d.getTime()) / 60_000);
    if (min < 1) return "just now";
    if (min < 60) return `${min} min ago`;
    const h = Math.floor(min / 60);
    if (h < 48) return `${h} h ago`;
    return `${Math.floor(h / 24)} days ago`;
  }

  function toast(msg, ms = 3500) {
    const t = $("toast");
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => (t.hidden = true), ms);
  }

  function status(cp) {
    const a = availability.get(cp.id)?.lots?.C;
    if (!a || !a.total) return "na";
    if (a.avail <= 0) return "full";
    if (a.avail < 10 || a.avail / a.total < 0.1) return "low";
    return "ok";
  }
  const COLORS = () => {
    const s = getComputedStyle(document.documentElement);
    return { ok: s.getPropertyValue("--ok"), low: s.getPropertyValue("--low"), full: s.getPropertyValue("--full"), na: s.getPropertyValue("--na") };
  };

  // ---------- Popups ----------
  function popupHtml(cp) {
    const live = availability.get(cp.id);
    const st = status(cp);
    const dist = you ? fmtDist(haversine(you, cp)) : null;

    let availHtml;
    if (live) {
      const order = ["C", "Y", "H", "L"].filter((k) => live.lots[k]);
      availHtml = order
        .map((k) => {
          const l = live.lots[k];
          const cls = k === "C" ? `txt-${st}` : "";
          return `<div><b class="${cls}">${l.avail}</b><span>${LOT_LABEL[k] || k} / ${l.total}</span></div>`;
        })
        .join("");
    } else {
      availHtml = `<div><b class="txt-na">–</b><span>No live data</span></div>`;
    }

    let updated = "";
    if (live?.updated) {
      const stale = isStale(live.updated);
      updated = `<div class="reading${stale ? " stale" : ""}">${stale ? "⚠ " : ""}Reading from ${fmtTime(live.updated)} (${fmtAge(live.updated)})</div>`;
    }
    return `<div class="pop">
      <h3>${esc(cp.address)}</h3>
      <div class="id">${esc(cp.id)} · ${esc(cp.type)}${dist ? ` · ${dist} away` : ""}</div>
      <div class="avail">${availHtml}</div>
      ${updated}
      <dl>
        <dt>Night parking</dt><dd>${esc(cp.night)}</dd>
        ${cp.gantry ? `<dt>Gantry height</dt><dd>${cp.gantry >= 9 ? "None" : cp.gantry + " m"}</dd>` : ""}
        <dt>System</dt><dd>${esc(cp.system)}</dd>
      </dl>
      <a class="nav-btn" href="${navUrl(cp)}" target="_blank" rel="noopener">
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M21.7 11.3 12.7 2.3a1 1 0 0 0-1.4 0l-9 9a1 1 0 0 0 0 1.4l9 9a1 1 0 0 0 1.4 0l9-9a1 1 0 0 0 0-1.4ZM14 14.5V12h-4v3H8v-4a1 1 0 0 1 1-1h5V7.5l3.5 3.5-3.5 3.5Z"/></svg>
        Navigate in Google Maps
      </a>
    </div>`;
  }

  // Driving directions from the device's current location (Google Maps app on phones).
  const navUrl = (cp) =>
    `https://www.google.com/maps/dir/?api=1&destination=${cp.lat},${cp.lng}&travelmode=driving`;

  // ---------- Markers ----------
  function drawCarparks() {
    const c = COLORS();
    for (const cp of carparks) {
      const st = status(cp);
      const upd = availability.get(cp.id)?.updated;
      const faded = upd && isStale(upd); // old reading: show faded so it isn't trusted at a glance
      const style = { radius: 8, weight: 2, color: "#fff", fillColor: c[st], fillOpacity: faded ? 0.35 : 0.95 };
      let m = markers.get(cp.id);
      if (!m) {
        m = L.circleMarker([cp.lat, cp.lng], style).addTo(map);
        m.bindPopup(() => popupHtml(cp), { autoPan: true, maxWidth: 300 });
        if (canHover) {
          // Hover previews the popup; a click pins it open.
          m.on("mouseover", () => { if (!m._pinned) m.openPopup(); });
          m.on("mouseout", () => { if (!m._pinned) m.closePopup(); });
          m.on("click", () => { m._pinned = true; m.openPopup(); });
          m.on("popupclose", () => { m._pinned = false; });
        }
        m.bindTooltip(`${cp.id}`, { direction: "top", offset: [0, -6], opacity: 0.9 });
        markers.set(cp.id, m);
      } else {
        m.setStyle(style);
        if (m.isPopupOpen()) m.setPopupContent(popupHtml(cp));
      }
    }
  }

  // ---------- Nearest list ----------
  function renderList() {
    const list = $("list");
    list.innerHTML = "";
    let items;
    if (you) {
      items = carparks
        .map((cp) => ({ cp, d: haversine(you, cp) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, NEAREST_N);
      $("list-title").textContent = `Nearest to ${you.label}`;
      $("hint").hidden = true;
    } else {
      // No location yet: show carparks with the most free car lots.
      items = carparks
        .map((cp) => ({ cp, d: null }))
        .sort((a, b) => (availability.get(b.cp.id)?.lots?.C?.avail ?? -1) - (availability.get(a.cp.id)?.lots?.C?.avail ?? -1))
        .slice(0, NEAREST_N);
      $("list-title").textContent = "Most free lots right now";
    }

    for (const { cp, d } of items) {
      const live = availability.get(cp.id);
      const a = live?.lots?.C;
      const st = status(cp);
      const stale = live?.updated && isStale(live.updated);
      const age = live?.updated ? `<span class="age${stale ? " stale" : ""}">${stale ? "⚠ " : ""}${fmtAge(live.updated)}</span>` : "";
      const li = document.createElement("li");
      li.tabIndex = 0;
      li.innerHTML = `
        <span class="addr">${esc(cp.address)}</span>
        <span class="lots txt-${st}${stale ? " faded" : ""}">${a ? a.avail : "–"}<small>${a ? `of ${a.total}` : "no data"}</small></span>
        <span class="meta">${d != null ? fmtDist(d) + " · " : ""}${esc(cp.id)} · ${esc(cp.type)}${age ? " · " + age : ""}</span>`;
      const open = () => {
        map.setView([cp.lat, cp.lng], Math.max(map.getZoom(), 17));
        const m = markers.get(cp.id);
        m._pinned = true;
        m.openPopup();
      };
      li.addEventListener("click", open);
      li.addEventListener("keydown", (e) => { if (e.key === "Enter") open(); });
      list.appendChild(li);
    }
  }

  // ---------- Location ----------
  function setYou(lat, lng, label, { fit = true } = {}) {
    you = { lat, lng, label };
    if (!youMarker) {
      youMarker = L.marker([lat, lng], {
        icon: L.divIcon({ className: "", html: '<div class="you-marker"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
        zIndexOffset: 1000,
        keyboard: false,
      }).addTo(map);
    } else {
      youMarker.setLatLng([lat, lng]);
    }
    youMarker.bindPopup(`<b>${esc(label)}</b>`);
    renderList();
    if (fit) {
      const nearest = carparks
        .map((cp) => ({ cp, d: haversine(you, cp) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, 5)
        .map(({ cp }) => [cp.lat, cp.lng]);
      map.fitBounds(L.latLngBounds([[lat, lng], ...nearest]).pad(0.25), { maxZoom: 17 });
    }
    // Refresh any open popup so it shows the distance.
    markers.forEach((m, id) => { if (m.isPopupOpen()) m.setPopupContent(popupHtml(carparks.find((c) => c.id === id))); });
  }

  $("locate").addEventListener("click", () => {
    if (!navigator.geolocation) return toast("Location isn't available in this browser.");
    const btn = $("locate");
    btn.disabled = true;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        btn.disabled = false;
        setYou(pos.coords.latitude, pos.coords.longitude, "your location");
      },
      (err) => {
        btn.disabled = false;
        toast(err.code === 1 ? "Location permission was denied. Search an address instead." : "Couldn't get your location. Try searching an address.");
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 }
    );
  });

  map.on("click", (e) => setYou(e.latlng.lat, e.latlng.lng, "the pinned spot", { fit: false }));

  // ---------- Address search ----------
  // Suggestions while typing: Photon (OSM geocoder built for autocomplete),
  // biased to Singapore and towards the GRC. Nominatim is a fallback on submit
  // only (its usage policy forbids autocomplete).
  const SG_BBOX = "103.59,1.15,104.10,1.48";
  const input = $("q");
  const results = $("results");
  let suggestions = []; // [{ lat, lng, label, detail }]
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
    const seen = new Set();
    return json.features
      .filter((f) => f.properties.countrycode === "SG")
      .map(fromPhoton)
      .filter((s) => {
        const key = `${s.label}|${s.detail}`;
        if (!s.label || seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 6);
  }

  async function nominatim(q) {
    const params = new URLSearchParams({ format: "json", countrycodes: "sg", limit: "1" });
    if (/^\d{6}$/.test(q)) params.set("postalcode", q);
    else params.set("q", q);
    const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`Geocoder error ${res.status}`);
    const [h] = await res.json();
    if (!h) return null;
    const parts = h.display_name.split(",").map((s) => s.trim());
    const label = h.name || (/^\d+[A-Z]?$/i.test(parts[0]) ? `${parts[0]} ${parts[1]}` : parts[0]);
    return { lat: Number(h.lat), lng: Number(h.lon), label };
  }

  function choose(s) {
    hideResults();
    input.value = s.label;
    input.blur(); // closes the phone keyboard so the map is visible
    setYou(s.lat, s.lng, s.label);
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
    const re = new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").split(/\s+/).filter(Boolean).join("|")})`, "ig");
    suggestions.forEach((s, i) => {
      const li = document.createElement("li");
      li.id = `sugg-${i}`;
      li.setAttribute("role", "option");
      li.innerHTML = `<span class="s-label">${esc(s.label).replace(re, "<mark>$1</mark>")}</span>` +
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

  input.addEventListener("input", () => {
    const q = input.value.trim();
    clearTimeout(typingTimer);
    inflight?.abort();
    if (q.length < 2) return hideResults();
    typingTimer = setTimeout(async () => {
      inflight = new AbortController();
      try {
        suggestions = await suggest(q, inflight.signal);
        if (input.value.trim() === q) renderSuggestions(q);
      } catch (err) {
        if (err.name !== "AbortError") console.warn(err);
      }
    }, 250);
  });

  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") return hideResults();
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
    if (active >= 0 && suggestions[active]) return choose(suggestions[active]);
    try {
      const top = (suggestions.length ? suggestions : await suggest(q))[0] || (await nominatim(q));
      if (!top) return toast(`No match for "${q}" in Singapore.`);
      choose(top);
    } catch (err) {
      console.error(err);
      toast("Address search failed. Check your connection and try again.");
    }
  });

  // ---------- Live availability ----------
  async function loadAvailability() {
    try {
      const res = await fetch(AVAIL_URL, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const wanted = new Set(carparks.map((c) => c.id));
      const next = new Map();
      for (const row of json.items?.[0]?.carpark_data ?? []) {
        if (!wanted.has(row.carpark_number)) continue;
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
    } catch (err) {
      console.error(err);
      $("updated").textContent = lastFetched ? `Stale · ${fmtTime(lastFetched)}` : "Live data unavailable";
    }
    drawCarparks();
    renderList();
  }

  // ---------- Boot ----------
  async function init() {
    const [cpData, grc] = await Promise.all([
      fetch("data/carparks.json").then((r) => r.json()),
      fetch("data/grc.geojson").then((r) => r.json()),
    ]);
    carparks = cpData.carparks;

    const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
    const layer = L.geoJSON(grc, {
      style: { color: accent, weight: 3, opacity: 0.9, dashArray: "8 6", fillColor: accent, fillOpacity: 0.1 },
      interactive: false,
    }).addTo(map);
    map.invalidateSize(); // container may have been sized after L.map() ran
    map.fitBounds(layer.getBounds(), { padding: [10, 10], maxZoom: 15 });

    drawCarparks();
    renderList();
    await loadAvailability();
    setInterval(loadAvailability, REFRESH_MS);
    // Keep "x min ago" labels current between fetches.
    setInterval(() => { if (!document.hidden) { drawCarparks(); renderList(); } }, 30_000);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && Date.now() - (lastFetched?.getTime() ?? 0) > REFRESH_MS) loadAvailability();
    });
  }

  init().catch((err) => {
    console.error(err);
    toast("Couldn't load carpark data. Run `npm run build-data` and reload.", 8000);
  });
})();
