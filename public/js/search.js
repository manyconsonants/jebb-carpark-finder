// Address search.
// Suggestions while typing: Photon (OSM geocoder built for autocomplete),
// biased to Singapore and towards the GRC. Nominatim is a fallback on submit
// only (its usage policy forbids autocomplete).
import { $, state, insideGrc, nearestCarparkDist, focusTitle } from "./state.js";
import { haversine } from "./lib/geo.js";
import { esc, fmtDist } from "./lib/format.js";
import { setNote } from "./ui.js";
import { moveTo, saveRecent } from "./location.js";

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
  if (state.grcGeom && state.carparks.length) {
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
  state.lastNoMatch = false;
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
  if (state.lastNoMatch && state.you && document.activeElement !== input) {
    input.value = state.currentQuery;
    state.lastNoMatch = false;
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
  const v = state.locVersion;
  const stillCurrent = () => {
    if (mine !== submitSeq) return false;
    if (v !== state.locVersion) { hideResults(); return false; } // drop the "Searching…" line too
    return input.value.trim() === q;
  };
  try {
    top = (await suggest(q, AbortSignal.timeout(8000)).catch(() => []))[0];
    if (!stillCurrent()) return;
    if (!top) top = await nominatim(q, AbortSignal.timeout(10000));
    if (!stillCurrent()) return;
    if (!top) {
      state.lastNoMatch = true;
      showSearchStatus(`No match for "${q}" in Singapore. Try a street name or postal code.`);
      return;
    }
    choose(top);
  } catch (err) {
    console.error(err);
    if (mine === submitSeq) {
      state.lastNoMatch = true;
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
