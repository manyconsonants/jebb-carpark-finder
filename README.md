# Carpark Finder — Jurong East-Bukit Batok GRC

Finds the nearest HDB carparks inside Jurong East-Bukit Batok GRC from your current location, a searched address/postal code, or a point tapped on the map. Carparks are plotted on a OneMap basemap and coloured by live car-lot availability; hover (desktop) or tap/click a marker for a popup with lots, parking rules and directions.

## Who it's for

Grassroots Leaders who get free parking at **any HDB carpark in Jurong East-Bukit Batok GRC**, at any hour, including season-parking lots. So every HDB carpark inside the GRC is shown; none are filtered by hours or by short-term/season rules. URA and private carparks are out of scope.

Each carpark's popup shows when its live reading was taken. Readings more than 1 hour old are faded on the map and flagged. A **Navigate in Google Maps** button opens driving directions from the device's current location.

**Live:** https://manyconsonants.github.io/jebb-carpark-finder/

## Deploy

Every push to `main` deploys `public/` to GitHub Pages (`.github/workflows/pages.yml`). Every deploy runs `npm test` first. On the 1st of each month the workflow also re-runs `build-data`, so new or changed HDB carparks are picked up; if the data changed (and the tests pass) it commits the new files to `main` before deploying, so the repo always matches the live site. You can trigger that refresh any time from the repo's Actions tab ("Run workflow"). If `main` is branch-protected, allow GitHub Actions to push to it, or the commit step will fail.

## Run locally

```
npm run build-data   # one-off: fetch boundary + carpark info, filter to the GRC
npm start            # http://localhost:5173
npm test             # unit tests + data checks (node:test)
```

No dependencies beyond Node 20+. Geolocation needs `localhost` or HTTPS.

## Code layout

The browser app is plain ES modules under `public/js/` (no build step). `main.js` boots it; `map.js`, `list.js`, `location.js`, `search.js` and `live.js` each own one part of the UI, sharing state through `state.js`. Pure logic (geometry, formatting, carpark status and ranking) lives in `public/js/lib/`, is shared with `scripts/build-data.mjs`, and is what `test/` covers.

## Data sources

| Data | Source | When |
|---|---|---|
| GRC boundary | data.gov.sg *Electoral Boundary 2025 (GeoJSON)* `d_7ddf956dfc1c59080bf95bba1c58a5d2` | build time |
| Carpark locations & info | data.gov.sg *HDB Carpark Information* `d_23f946fa557947f93a8043bbef41dd09` (SVY21 → WGS84 in `scripts/svy21.mjs`) | build time |
| Live lots | `https://api.data.gov.sg/v1/transport/carpark-availability` | in browser, every 60 s |
| Address search | OpenStreetMap Nominatim | in browser, on submit |
| Map tiles | OneMap (Singapore Land Authority) | in browser |

Only HDB carparks are covered (no malls/private). Some carparks have no live feed and show grey.
