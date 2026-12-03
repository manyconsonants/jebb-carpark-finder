import { test } from "node:test";
import assert from "node:assert/strict";
import {
  STALE_MS, lotStatus, countWords, spokenStatusText, pickBest, nearestRows, parseAvailability,
} from "../public/js/lib/carparks.js";

const NOW = Date.parse("2026-12-03T12:00:00+08:00");
const reading = (avail, total, ageMs = 0) => ({ lots: { C: { avail, total } }, updated: new Date(NOW - ageMs) });
const status = (live, opts = {}) => lotStatus(live, { now: NOW, ...opts });

test("lotStatus: pending before the first fetch, na after it", () => {
  assert.equal(status(undefined, { liveLoaded: false }).st, "pending");
  assert.equal(status(undefined).st, "na");
  assert.equal(status({ lots: { Y: { avail: 3, total: 5 } }, updated: new Date(NOW) }).st, "na", "no car lots");
  assert.equal(status(reading(0, 0)).st, "na", "zero total");
});

test("lotStatus: full / low / ok thresholds", () => {
  assert.equal(status(reading(0, 200)).st, "full");
  assert.equal(status(reading(-2, 200)).st, "full", "negative counts from the feed");
  assert.equal(status(reading(9, 50)).st, "low", "under 10 lots");
  assert.equal(status(reading(15, 200)).st, "low", "under 10% of lots");
  assert.equal(status(reading(10, 50)).st, "ok");
  assert.equal(status(reading(20, 200)).st, "ok");
});

test("lotStatus: stale after one hour", () => {
  assert.equal(status(reading(50, 100, STALE_MS)).stale, false);
  assert.equal(status(reading(50, 100, STALE_MS + 1)).stale, true);
  assert.equal(status(undefined).stale, false);
});

test("countWords and spokenStatusText never rely on colour alone", () => {
  assert.deepEqual(countWords({ st: "full", a: { avail: 0, total: 80 } }), { big: "Full", small: "0 of 80" });
  assert.deepEqual(countWords({ st: "low", a: { avail: 4, total: 80 } }), { big: "4", small: "left" });
  assert.deepEqual(countWords({ st: "ok", a: { avail: 40, total: 80 } }), { big: "40", small: "free" });
  assert.equal(spokenStatusText({ st: "ok", a: { avail: 1 }, stale: false }), "1 car lot free");
  assert.equal(spokenStatusText({ st: "ok", a: { avail: 40 }, stale: true }), "40 car lots free, reading over an hour old");
});

// Rows as the app builds them: nearest first.
const row = (id, d, st, stale = false) => ({ cp: { id }, d, st, stale });

test("pickBest: nearest fresh carpark with space", () => {
  assert.equal(pickBest([row("A", 100, "full"), row("B", 200, "ok", true), row("C", 300, "ok")]), "C");
  assert.equal(pickBest([row("A", 100, "na"), row("B", 200, "full")]), null);
});

test("pickBest: a roomier carpark up to 150 m further beats a nearly full one", () => {
  assert.equal(pickBest([row("A", 100, "low"), row("B", 250, "ok")]), "B");
  assert.equal(pickBest([row("A", 100, "low"), row("B", 251, "ok")]), "A");
});

test("nearestRows: hides full carparks, counts the hidden ones, best bet first", () => {
  const ranked = [row("A", 50, "full"), row("B", 100, "low"), row("C", 200, "ok"), row("D", 300, "ok"), row("E", 900, "full")];
  const r = nearestRows(ranked, { n: 3 });
  assert.deepEqual(r.rows.map((x) => x.cp.id), ["C", "B", "D"]);
  assert.equal(r.best, "C");
  assert.equal(r.hiddenFull, 1, "only full carparks within reach of the list count");
  assert.deepEqual(r.nearIds, ["B", "C", "D"]);
});

test("nearestRows: showFull merges full ones back in distance order", () => {
  const ranked = [row("A", 50, "full"), row("B", 100, "ok"), row("C", 200, "ok")];
  const r = nearestRows(ranked, { n: 2, showFull: true });
  assert.deepEqual(r.rows.map((x) => x.cp.id), ["B", "A", "C"]);
});

test("nearestRows: showAll lists everything", () => {
  const ranked = [row("A", 50, "full"), row("B", 100, "ok"), row("C", 200, "ok")];
  assert.equal(nearestRows(ranked, { n: 1, showAll: true }).rows.length, 3);
});

test("parseAvailability sums lots by type, keeps known carparks, reads SGT times", () => {
  const json = {
    items: [{
      carpark_data: [
        {
          carpark_number: "BBM1",
          update_datetime: "2026-12-03T11:55:00",
          carpark_info: [
            { lot_type: "C", lots_available: "10", total_lots: "100" },
            { lot_type: "C", lots_available: "5", total_lots: "20" },
            { lot_type: "Y", lots_available: "2", total_lots: "8" },
          ],
        },
        { carpark_number: "ZZZ9", update_datetime: "2026-12-03T11:55:00", carpark_info: [] },
      ],
    }],
  };
  const m = parseAvailability(json, (id) => id === "BBM1");
  assert.deepEqual([...m.keys()], ["BBM1"]);
  assert.deepEqual(m.get("BBM1").lots, { C: { avail: 15, total: 120 }, Y: { avail: 2, total: 8 } });
  assert.equal(m.get("BBM1").updated.toISOString(), "2026-12-03T03:55:00.000Z");
});

test("parseAvailability tolerates an empty response", () => {
  assert.equal(parseAvailability({}).size, 0);
});
