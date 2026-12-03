// Geometry helpers shared by the browser app and scripts/build-data.mjs.
// Coordinates in GeoJSON order: [lng, lat].

// Great-circle distance in metres between two { lat, lng } points.
export function haversine(a, b) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Ray-casting point-in-ring test.
export function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// `rings` = [outer, ...holes].
export const inPolygon = (pt, rings) => inRing(pt, rings[0]) && !rings.slice(1).some((h) => inRing(pt, h));

export function inGeometry(pt, geom) {
  if (geom.type === "Polygon") return inPolygon(pt, geom.coordinates);
  if (geom.type === "MultiPolygon") return geom.coordinates.some((p) => inPolygon(pt, p));
  throw new Error("Unsupported geometry " + geom.type);
}

// Distance in metres from `pt` to the closest of `points`.
export const nearestDist = (pt, points) => points.reduce((m, p) => Math.min(m, haversine(pt, p)), Infinity);
