// Builds public/data/carparks.json and public/data/grc.geojson.
//
// 1. Downloads the GE2025 electoral boundary GeoJSON from data.gov.sg and keeps
//    the Jurong East-Bukit Batok GRC feature.
// 2. Downloads the full HDB Carpark Information dataset, converts SVY21 x/y to
//    WGS84 lat/lng, and keeps carparks that fall inside the GRC.
//
// Run with: npm run build-data   (re-run if boundaries or carparks change)

import { mkdir, writeFile } from "node:fs/promises";
import { svy21ToLatLng } from "./svy21.mjs";

const GRC_NAME = "JURONG EAST-BUKIT BATOK GRC";
const BOUNDARY_DATASET = "d_7ddf956dfc1c59080bf95bba1c58a5d2"; // Electoral Boundary 2025 (GeoJSON)
const CARPARK_DATASET = "d_23f946fa557947f93a8043bbef41dd09"; // HDB Carpark Information
const OUT_DIR = new URL("../public/data/", import.meta.url);

async function getJson(url, attempt = 1) {
  const res = await fetch(url);
  if ((res.status === 429 || res.status >= 500) && attempt < 6) {
    const wait = 2000 * attempt;
    console.warn(`  ${res.status} from ${new URL(url).host}, retrying in ${wait / 1000}s`);
    await new Promise((r) => setTimeout(r, wait));
    return getJson(url, attempt + 1);
  }
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return res.json();
}

async function fetchBoundary() {
  const poll = await getJson(
    `https://api-open.data.gov.sg/v1/public/api/datasets/${BOUNDARY_DATASET}/poll-download`
  );
  const url = poll?.data?.url;
  if (!url) throw new Error("No download URL for boundary dataset: " + JSON.stringify(poll));
  const fc = await getJson(url);
  const feature = fc.features.find(
    (f) => (f.properties.ED_DESC_FU || "").toUpperCase() === GRC_NAME
  );
  if (!feature) throw new Error(`${GRC_NAME} not found in boundary data`);
  return feature;
}

async function fetchCarparks() {
  const records = [];
  let path = `/api/action/datastore_search?resource_id=${CARPARK_DATASET}&limit=1000`;
  for (;;) {
    const page = await getJson(`https://data.gov.sg${path}`);
    const { records: batch, total, _links } = page.result;
    records.push(...batch);
    if (batch.length === 0 || records.length >= total) break;
    path = _links.next;
    await new Promise((r) => setTimeout(r, 400)); // be gentle with rate limits
  }
  return records;
}

// Ray-casting point-in-polygon. `rings` = [outer, ...holes], coords are [lng, lat].
function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function inPolygon(pt, rings) {
  return inRing(pt, rings[0]) && !rings.slice(1).some((h) => inRing(pt, h));
}
function inGeometry(pt, geom) {
  if (geom.type === "Polygon") return inPolygon(pt, geom.coordinates);
  if (geom.type === "MultiPolygon") return geom.coordinates.some((p) => inPolygon(pt, p));
  throw new Error("Unsupported geometry " + geom.type);
}

const titleCase = (s) =>
  s.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase()).replace(/\bBlk\b/g, "Blk");

const grc = await fetchBoundary();
console.log(`Boundary: ${grc.properties.ED_DESC_FU} (${grc.geometry.type})`);

const all = await fetchCarparks();
console.log(`Carpark records: ${all.length}`);

const carparks = all
  .map((r) => {
    const { lat, lng } = svy21ToLatLng(Number(r.y_coord), Number(r.x_coord));
    return {
      id: r.car_park_no,
      address: titleCase(r.address),
      lat: +lat.toFixed(6),
      lng: +lng.toFixed(6),
      type: titleCase(r.car_park_type),
      system: titleCase(r.type_of_parking_system),
      shortTerm: r.short_term_parking,
      free: r.free_parking,
      night: r.night_parking,
      gantry: Number(r.gantry_height) || null,
    };
  })
  .filter((c) => Number.isFinite(c.lat) && inGeometry([c.lng, c.lat], grc.geometry))
  .sort((a, b) => a.id.localeCompare(b.id));

console.log(`Inside ${GRC_NAME}: ${carparks.length}`);
// Guard against a bad download wiping the deployed data (currently ~117).
if (carparks.length < 50) throw new Error(`Only ${carparks.length} carparks found; not overwriting data files`);

await mkdir(OUT_DIR, { recursive: true });
await writeFile(
  new URL("carparks.json", OUT_DIR),
  JSON.stringify({ grc: GRC_NAME, generatedAt: new Date().toISOString(), carparks }, null, 1)
);
await writeFile(
  new URL("grc.geojson", OUT_DIR),
  JSON.stringify({ type: "FeatureCollection", features: [grc] })
);
console.log("Wrote public/data/carparks.json and public/data/grc.geojson");
