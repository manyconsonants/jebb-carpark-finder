// Carpark status and ranking rules. Pure functions, unit-tested in Node.

export const STALE_MS = 60 * 60_000; // a carpark's reading older than 1 h is flagged
export const NEAREST_N = 8;

// Car-lot status from a carpark's live reading.
// st: "pending" (first fetch not done), "na" (no live count), "full", "low", "ok".
export function lotStatus(live, { liveLoaded = true, now = Date.now() } = {}) {
  const a = live?.lots?.C;
  const stale = !!(live?.updated && now - live.updated.getTime() > STALE_MS);
  let st = liveLoaded ? "na" : "pending";
  if (a && a.total) {
    if (a.avail <= 0) st = "full";
    else if (a.avail < 10 || a.avail / a.total < 0.1) st = "low";
    else st = "ok";
  }
  return { a, st, stale };
}

// What the count says, in words, so status never depends on colour alone.
export function countWords({ a, st }) {
  if (st === "pending") return { big: "…", small: "loading" };
  if (st === "na") return { big: "–", small: "no live count" };
  if (st === "full") return { big: "Full", small: `0 of ${a.total}` };
  return { big: String(a.avail), small: st === "low" ? "left" : "free" };
}

export function spokenStatusText({ a, st, stale }) {
  const s =
    st === "pending" ? "live count loading" :
    st === "na" ? "no live count, you can still park here" :
    st === "full" ? "full" :
    `${a.avail} car ${a.avail === 1 ? "lot" : "lots"} free`;
  return stale ? `${s}, reading over an hour old` : s;
}

// Best bet: nearest fresh carpark with space. If that one only has a few lots
// left, prefer one with plenty that's at most 150 m further away.
// `rows` are sorted nearest first: [{ cp, d, st, stale }].
export function pickBest(rows) {
  const first = rows.find((r) => (r.st === "ok" || r.st === "low") && !r.stale);
  const roomier = first?.st === "low" ? rows.find((r) => r.st === "ok" && !r.stale && r.d <= first.d + 150) : null;
  return (roomier || first)?.cp.id ?? null;
}

// The list shown for a location. `ranked` is every carpark, nearest first.
// Nearest carparks you can actually park in; full ones go behind a toggle.
// Best bet always comes first, so a glance at row 1 is the answer.
export function nearestRows(ranked, { n = NEAREST_N, showFull = false, showAll = false } = {}) {
  const near = ranked.filter((r) => r.st !== "full").slice(0, n);
  const reach = near.length ? near[near.length - 1].d : Infinity;
  const full = ranked.filter((r) => r.st === "full" && r.d <= reach);
  const best = pickBest(near);
  let rows = showAll ? ranked : showFull ? [...near, ...full].sort((x, y) => x.d - y.d) : near;
  if (best) rows = [rows.find((r) => r.cp.id === best), ...rows.filter((r) => r.cp.id !== best)].filter(Boolean);
  return { rows, hiddenFull: full.length, best, nearIds: near.map((r) => r.cp.id) };
}

// data.gov.sg carpark-availability response -> Map(id -> { lots: {C:{avail,total}}, updated }).
// Lot counts of the same type are summed; only carparks `isKnown` accepts are kept.
export function parseAvailability(json, isKnown = () => true) {
  const next = new Map();
  for (const row of json.items?.[0]?.carpark_data ?? []) {
    if (!isKnown(row.carpark_number)) continue;
    const lots = {};
    for (const i of row.carpark_info) {
      const t = i.lot_type;
      lots[t] = { avail: (lots[t]?.avail ?? 0) + Number(i.lots_available), total: (lots[t]?.total ?? 0) + Number(i.total_lots) };
    }
    next.set(row.carpark_number, { lots, updated: new Date(row.update_datetime + "+08:00") });
  }
  return next;
}
