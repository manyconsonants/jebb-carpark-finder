import { test } from "node:test";
import assert from "node:assert/strict";
import { haversine, inRing, inPolygon, inGeometry, nearestDist } from "../public/js/lib/geo.js";
import { svy21ToLatLng } from "../scripts/svy21.mjs";

test("haversine: zero for the same point, ~111 m per 0.001° of latitude", () => {
  const p = { lat: 1.345, lng: 103.75 };
  assert.equal(haversine(p, p), 0);
  const d = haversine(p, { lat: 1.346, lng: 103.75 });
  assert.ok(Math.abs(d - 111.2) < 0.5, `got ${d}`);
});

test("haversine is symmetric", () => {
  const a = { lat: 1.33, lng: 103.74 }, b = { lat: 1.36, lng: 103.76 };
  assert.equal(haversine(a, b), haversine(b, a));
});

const square = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
const hole = [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]];

test("inRing: inside and outside a square", () => {
  assert.equal(inRing([5, 5], square), true);
  assert.equal(inRing([15, 5], square), false);
  assert.equal(inRing([-1, -1], square), false);
});

test("inPolygon: a point in a hole is outside", () => {
  assert.equal(inPolygon([2, 2], [square, hole]), true);
  assert.equal(inPolygon([5, 5], [square, hole]), false);
});

test("inGeometry: Polygon and MultiPolygon", () => {
  assert.equal(inGeometry([5, 5], { type: "Polygon", coordinates: [square] }), true);
  const far = square.map(([x, y]) => [x + 100, y]);
  const multi = { type: "MultiPolygon", coordinates: [[square], [far]] };
  assert.equal(inGeometry([105, 5], multi), true);
  assert.equal(inGeometry([50, 5], multi), false);
});

test("inGeometry rejects other geometry types", () => {
  assert.throws(() => inGeometry([0, 0], { type: "Point", coordinates: [0, 0] }), /Unsupported/);
});

test("nearestDist picks the closest point; Infinity for none", () => {
  const pt = { lat: 1.345, lng: 103.75 };
  const near = { lat: 1.346, lng: 103.75 }, far = { lat: 1.4, lng: 103.75 };
  assert.equal(nearestDist(pt, [far, near]), haversine(pt, near));
  assert.equal(nearestDist(pt, []), Infinity);
});

test("svy21ToLatLng: the SVY21 origin maps to its defined lat/lng", () => {
  const { lat, lng } = svy21ToLatLng(38744.572, 28001.642);
  assert.ok(Math.abs(lat - 1.366666) < 1e-6, `lat ${lat}`);
  assert.ok(Math.abs(lng - 103.833333) < 1e-6, `lng ${lng}`);
});

test("svy21ToLatLng: 1 km north and east of the origin is ~1 km away on the ground", () => {
  const o = svy21ToLatLng(38744.572, 28001.642);
  const n = svy21ToLatLng(38744.572 + 1000, 28001.642);
  const e = svy21ToLatLng(38744.572, 28001.642 + 1000);
  assert.ok(n.lat > o.lat && Math.abs(n.lng - o.lng) < 1e-9);
  assert.ok(e.lng > o.lng);
  // Within 1%: haversine assumes a spherical Earth, which overstates
  // north-south distances near the equator by about 0.6%.
  assert.ok(Math.abs(haversine(o, n) - 1000) < 10, `north ${haversine(o, n)}`);
  assert.ok(Math.abs(haversine(o, e) - 1000) < 10, `east ${haversine(o, e)}`);
});
