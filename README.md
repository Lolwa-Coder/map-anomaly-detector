# map-anomaly-detector

**Live app: https://lolwa-coder.github.io/map-anomaly-detector/**

A browser app that cross-checks Google Maps against multiple independent
mapping APIs — geocoders, routing engines, elevation models, and your
device's live GNSS fix (NavIC/GPS) — and flags where they disagree. The
disagreement between independent sources *is* the anomaly signal: it
validates all three spatial dimensions (horizontal position, road-network
topology, and elevation) using seven data sources, with Google Maps as the
switchable reference layer.

## Run locally

No build step, no API keys. Any static server works:

```
python -m http.server 8048
```

from the repo root, then open http://localhost:8048.

> The Live GNSS tab needs a secure context (HTTPS or localhost) for the
> browser Geolocation API — both the Pages deployment and localhost qualify.

## The four checks

| Tab | What it does | Sources compared |
| --- | --- | --- |
| **Geocode** | Sends the same place query to several geocoders, plots every answer over a Google base layer, and measures the spread (< 250 m ✓ consistent, < 2 km ⚠ minor, beyond that ✗ anomaly). | OSM Nominatim, Photon (Komoot), Open-Meteo/GeoNames |
| **Reverse** | Click a point; two independent services name that coordinate. Different locality names = boundary/naming anomaly. | OSM Nominatim, BigDataCloud |
| **Route** | Click A and B; two routing engines compute the drive. >25 % distance gap = road-network anomaly; >50 % ETA gap = speed-data anomaly; huge detour vs straight line = connectivity gap. | OSRM, Valhalla |
| **Route → Terrain** | The route geometry is resampled at 60 even geodesic intervals and each point is queried against two independent digital elevation models. A dual elevation profile is drawn; DEM divergence (mean >15 m or max >60 m) or an improbably steep road grade (>18 %, indicating road geometry cutting across terrain it shouldn't) is flagged and pinned on the map. Total ascent and steepest grade are reported. | Open-Meteo Elevation (Copernicus GLO-90 DEM), Open-Elevation (SRTM) |
| **Live GNSS** | Streams your device's live position (browser Geolocation). On NavIC-capable chipsets (most recent Indian-market phones) the fix already fuses NavIC/IRNSS with GPS/GLONASS/Galileo. The fix is reverse-checked against map data — if the address is wrong while your dot sits correctly on the Google layer, the map data is the anomaly, not your receiver. | Device GNSS + Nominatim |

Base layers (switchable, top-right): Google roads, Google satellite,
OpenStreetMap, Esri satellite — flip between them to see which provider's
rendering matches the plotted evidence.

**OSM X-ray (bottom-left slider):** overlays OpenStreetMap road data on top
of the current base layer at adjustable opacity. Slide it over Google
satellite/roads and misaligned geometry, missing roads, or renamed streets
in either dataset stand out immediately — a purely visual anomaly detector
that needs no API at all.

## A note on "NavIC API"

NavIC (IRNSS) is a satellite constellation, not a web service — there is no
HTTP API that returns NavIC positions. The correct way to use it in a web
app is exactly what this app does: request the device's GNSS fix via the
Geolocation API; hardware with NavIC support includes those satellites in
the fused fix automatically.

## Honest limitations

- Google's geocoder/routing APIs require a billed key, so Google
  participates as a **visual reference layer** (keyless tile endpoints),
  not as a queryable data source. Add a key and the Google Geocoding API
  could join the cross-check directly.
- Nominatim/Photon both derive from OSM, so they often agree with each
  other; Open-Meteo (GeoNames) and BigDataCloud provide the independent
  opinions.
- Public demo servers (Nominatim, OSRM, Valhalla) are rate-limited — this
  app is a demo/diagnostic tool, not a production service.
