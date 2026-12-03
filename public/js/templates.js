// HTML for carpark details (desktop popup / phone panel), hover tooltips and list rows.
import { esc, fmtDist, fmtTime, fmtAge, shortType, isOpenAir } from "./lib/format.js";
import { haversine } from "./lib/geo.js";
import { countWords } from "./lib/carparks.js";
import { state, info } from "./state.js";

const LOT_LABEL = { Y: "Motorcycle", H: "Heavy vehicle", L: "Loading bay" };

export const NAV_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M21.7 11.3 12.7 2.3a1 1 0 0 0-1.4 0l-9 9a1 1 0 0 0 0 1.4l9 9a1 1 0 0 0 1.4 0l9-9a1 1 0 0 0 0-1.4ZM14 14.5V12h-4v3H8v-4a1 1 0 0 1 1-1h5V7.5l3.5 3.5-3.5 3.5Z"/></svg>';

// Driving directions from the device's current location (Google Maps app on phones).
export const navUrl = (cp) =>
  `https://www.google.com/maps/dir/?api=1&destination=${cp.lat},${cp.lng}&travelmode=driving`;

// Free for Grassroots Leaders (HDB inside the GRC). Paid carparks get no tag:
// the missing tag says it.
export const feeTag = (cp) => (cp.grl ? '<span class="tag grl">Free</span>' : "");
export const feeWords = (cp) => (cp.grl ? ", free parking" : "");

// Shelter is what matters about a carpark's type: open-air ones get a rain
// mark everywhere (pins, list, popups); the rest just say "Sheltered".
export const RAIN = '<span class="rain-mark" aria-hidden="true">🌧️</span>';
export const shelterText = (cp) => (isOpenAir(cp.type) ? `${RAIN}${esc(shortType(cp.type))}` : "Sheltered");
export const shelterWords = (cp) => (isOpenAir(cp.type) ? `, ${shortType(cp.type).toLowerCase()}` : ", sheltered");
const popupType = (cp) => (isOpenAir(cp.type) ? shelterText(cp) : `${esc(shortType(cp.type))}, sheltered`);

export function popupHtml(cp) {
  const { live, a, st, stale } = info(cp);
  const dist = state.you ? fmtDist(haversine(state.you, cp)) : null;

  let count;
  if (st === "pending") count = `<p class="pop-count st-na"><b>Loading live count…</b></p>`;
  else if (st === "na") count = `<p class="pop-count st-na"><b>No live count</b></p><p class="pop-note">HDB doesn't report this carpark's lots.${cp.grl ? " You can still park here free." : ""}</p>`;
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
  const best = cp.id === state.bestId ? `<p class="pop-note"><span class="tag">Best bet</span> Nearest carpark with plenty of free lots and a recent reading.</p>` : "";

  return `<div class="pop">
    <h3 tabindex="-1">${esc(cp.address)}</h3>
    <p class="pop-sub">${feeTag(cp)}${popupType(cp)}${dist ? ` · ${dist} away` : ""}</p>
    ${count}
    ${best}
    ${reading}
    ${others ? `<p class="pop-note">${others}</p>` : ""}
    ${gantry}
    <a class="nav-btn${st === "full" ? " quiet" : ""}" href="${navUrl(cp)}" target="_blank" rel="noopener" aria-label="Go: driving directions to ${esc(cp.address)} (opens Google Maps)">${NAV_ICON}Go</a>
  </div>`;
}

export function tooltipHtml(cp) {
  const i = info(cp);
  const w = countWords(i);
  const lots =
    i.st === "pending" ? "Loading live count…" :
    i.st === "na" ? "No live count" :
    i.st === "full" ? `<b class="txt-full">Full</b>` :
    `<b class="txt-${i.st}">${w.big}</b> free of ${i.a.total}`;
  const age = i.live?.updated ? ` · <span class="${i.stale ? "txt-stale" : ""}">${i.stale ? "⚠ " : ""}${fmtAge(i.live.updated)}</span>` : "";
  return `<div class="tip"><div class="tip-addr">${esc(cp.address)}</div><div>${lots}${age}</div><div class="tip-type">${feeTag(cp)}${shelterText(cp)}</div></div>`;
}

export function rowHtml(r, isBest, spoken) {
  const { cp, d, live, stale } = r;
  const w = countWords(r);
  const meta = [d != null ? fmtDist(d) : null, shelterText(cp), live?.updated ? `<span class="${stale ? "txt-stale" : ""}">${stale ? "⚠ " : ""}${fmtAge(live.updated)}</span>` : null]
    .filter(Boolean)
    .join(" · ");
  return `
    <button type="button" class="row-main" aria-label="${esc(spoken)}">
      <span class="row-addr">${esc(cp.address)}</span>
      <span class="row-meta">${isBest ? '<span class="tag">Best bet</span>' : ""}${feeTag(cp)}${meta}</span>
    </button>
    <span class="row-count st-${r.st}${stale ? " stale" : ""}" aria-hidden="true"><b>${w.big}</b><small>${w.small}</small></span>
    <a class="go${r.st === "full" ? " quiet" : ""}" href="${navUrl(cp)}" target="_blank" rel="noopener" aria-label="Go: driving directions to ${esc(cp.address)} (opens Google Maps)">${NAV_ICON}<span>Go</span></a>`;
}
