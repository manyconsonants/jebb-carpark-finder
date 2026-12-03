// Checks the committed (or freshly rebuilt) data files before they're deployed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { inGeometry } from "../public/js/lib/geo.js";

const load = async (name) => JSON.parse(await readFile(new URL(`../public/data/${name}`, import.meta.url), "utf8"));
const data = await load("carparks.json");
const grc = await load("grc.geojson");
const geom = grc.features[0].geometry;

test("boundary is the Jurong East-Bukit Batok GRC", () => {
  assert.equal(grc.features.length, 1);
  assert.match(grc.features[0].properties.ED_DESC_FU, /JURONG EAST-BUKIT BATOK GRC/i);
  assert.ok(["Polygon", "MultiPolygon"].includes(geom.type));
});

test("a plausible number of carparks, with unique ids", () => {
  assert.ok(data.carparks.length >= 50, `only ${data.carparks.length}`);
  const ids = data.carparks.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("every carpark has an address and sits inside the GRC", () => {
  for (const c of data.carparks) {
    assert.ok(c.id && c.address, JSON.stringify(c));
    assert.ok(Number.isFinite(c.lat) && Number.isFinite(c.lng), c.id);
    assert.ok(inGeometry([c.lng, c.lat], geom), `${c.id} is outside the GRC`);
  }
});
