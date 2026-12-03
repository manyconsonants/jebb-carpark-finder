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

test("a plausible island-wide number of carparks, with unique ids", () => {
  assert.ok(data.carparks.length >= 1500, `only ${data.carparks.length}`);
  const ids = data.carparks.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("every carpark has an id, address and coordinates in Singapore", () => {
  for (const c of data.carparks) {
    assert.ok(c.id && c.address, JSON.stringify(c));
    assert.ok(c.lat > 1.15 && c.lat < 1.48 && c.lng > 103.59 && c.lng < 104.1, `${c.id} is outside Singapore`);
  }
});

test("free for GRLs means exactly: inside the GRC", () => {
  for (const c of data.carparks) {
    assert.equal(c.grl, inGeometry([c.lng, c.lat], geom), `${c.id} grl flag is wrong`);
  }
  const free = data.carparks.filter((c) => c.grl).length;
  assert.ok(free >= 50, `only ${free} GRL-free carparks`);
});
