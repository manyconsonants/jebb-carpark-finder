# Carpark Finder — Jurong East-Bukit Batok GRC

Finds the nearest HDB carparks inside Jurong East-Bukit Batok GRC from your current location, a searched address/postal code, or a point tapped on the map. Carparks are plotted on a OneMap basemap and coloured by live car-lot availability; hover (desktop) or tap/click a marker for a popup with lots, parking rules and directions.

## Who it's for

Grassroots Leaders who get free parking at **any HDB carpark in Jurong East-Bukit Batok GRC**, at any hour, including season-parking lots. So every HDB carpark inside the GRC is shown; none are filtered by hours or by short-term/season rules. URA and private carparks are out of scope.

Each carpark's popup shows when its live reading was taken. Readings more than 1 hour old are faded on the map and flagged. A **Navigate in Google Maps** button opens driving directions from the device's current location.

**Live:** https://manyconsonants.github.io/jebb-carpark-finder/

## Deploy

Every push to `main` deploys `public/` to GitHub Pages (`.github/workflows/pages.yml`). On the 1st of each month the workflow also re-runs `build-data`, so new or changed HDB carparks are picked up. You can trigger that refresh any time from the repo's Actions tab ("Run workflow").

## Run locally

```
npm run build-data   # one-off: fetch boundary + carpark info, filter to the GRC
npm start            # http://localhost:5173
```

No dependencies beyond Node 18+. Geolocation needs `localhost` or HTTPS.

## Data sources

| Data | Source | When |
|---|---|---|
| GRC boundary | data.gov.sg *Electoral Boundary 2025 (GeoJSON)* `d_7ddf956dfc1c59080bf95bba1c58a5d2` | build time |
| Carpark locations & info | data.gov.sg *HDB Carpark Information* `d_23f946fa557947f93a8043bbef41dd09` (SVY21 → WGS84 in `scripts/svy21.mjs`) | build time |
| Live lots | `https://api.data.gov.sg/v1/transport/carpark-availability` | in browser, every 60 s |
| Address search | OpenStreetMap Nominatim | in browser, on submit |
| Map tiles | OneMap (Singapore Land Authority) | in browser |

Only HDB carparks are covered (no malls/private). Some carparks have no live feed and show grey.
