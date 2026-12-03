// Builds public/data/carparks.json and public/data/grc.geojson.
//
// 1. Downloads the GE2025 electoral boundary GeoJSON from data.gov.sg and keeps
//    the Jurong East-Bukit Batok GRC feature.
// 2. Downloads the full HDB Carpark Information dataset (island-wide), converts
//    SVY21 x/y to WGS84 lat/lng, and marks carparks inside the GRC with
//    `grl: true` (free for Grassroots Leaders). The rest are paid.
//
// Run with: npm run build-data   (re-run if boundaries or carparks change)

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { svy21ToLatLng } from "./svy21.mjs";
import { inGeometry } from "../public/js/lib/geo.js";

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
      gantry: Number(r.gantry_height) || null,
    };
  })
  .filter((c) => Number.isFinite(c.lat) && Number.isFinite(c.lng))
  .map((c) => ({ ...c, grl: inGeometry([c.lng, c.lat], grc.geometry) }))
  .sort((a, b) => a.id.localeCompare(b.id));

const grlCount = carparks.filter((c) => c.grl).length;
console.log(`Carparks: ${carparks.length}, free for GRLs (inside ${GRC_NAME}): ${grlCount}`);
// Guard against a bad download wiping the deployed data (currently ~2,200 / ~117).
if (carparks.length < 1500 || grlCount < 50) {
  throw new Error(`Only ${carparks.length} carparks (${grlCount} in the GRC) found; not overwriting data files`);
}

// Leave the files alone when nothing changed, so generatedAt means "last
// changed" and the monthly refresh only commits real changes.
const grcJson = JSON.stringify({ type: "FeatureCollection", features: [grc] });
const previous = await readFile(new URL("carparks.json", OUT_DIR), "utf8").then(JSON.parse).catch(() => null);
const previousGrc = await readFile(new URL("grc.geojson", OUT_DIR), "utf8").catch(() => null);
if (JSON.stringify(previous?.carparks) === JSON.stringify(carparks) && previousGrc === grcJson) {
  console.log(`No changes since ${previous.generatedAt}; data files left as they are`);
} else {
  await mkdir(OUT_DIR, { recursive: true });
  await writeFile(
    new URL("carparks.json", OUT_DIR),
    // One carpark per line: compact, but diffs stay readable.
    `{"freeZone":${JSON.stringify(GRC_NAME)},"generatedAt":${JSON.stringify(new Date().toISOString())},"carparks":[\n` +
      carparks.map((c) => JSON.stringify(c)).join(",\n") +
      "\n]}\n"
  );
  await writeFile(new URL("grc.geojson", OUT_DIR), grcJson);
  console.log("Wrote public/data/carparks.json and public/data/grc.geojson");
}
