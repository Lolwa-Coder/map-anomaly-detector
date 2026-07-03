/* ============================================================
   Map Anomaly Detector
   Cross-checks Google Maps against multiple independent mapping
   APIs (OSM Nominatim, Photon, Open-Meteo/GeoNames, BigDataCloud,
   OSRM, Valhalla) plus the device's live GNSS fix (NavIC/GPS on
   supported chipsets), and flags where they disagree.
   ============================================================ */

"use strict";

/* ---------------- map & base layers ---------------- */

const map = L.map("map", { zoomControl: true }).setView([28.6139, 77.209], 12);

const osmLayer = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution: "&copy; OpenStreetMap contributors",
});

// Google tile endpoints (unofficial, keyless) — used purely as a visual
// reference so provider pins can be checked against Google's rendering.
const googleRoad = L.tileLayer("https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}", {
  maxZoom: 20,
  attribution: "Map data &copy; Google",
});
const googleSat = L.tileLayer("https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}", {
  maxZoom: 20,
  attribution: "Imagery &copy; Google",
});
const esriSat = L.tileLayer(
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
  { maxZoom: 19, attribution: "Imagery &copy; Esri" }
);

googleRoad.addTo(map);

L.control
  .layers(
    {
      "Google (roads)": googleRoad,
      "Google (satellite)": googleSat,
      "OpenStreetMap": osmLayer,
      "Esri satellite": esriSat,
    },
    {},
    { collapsed: false, position: "topright" }
  )
  .addTo(map);

/* ---- OSM "X-ray" overlay: slide OSM data over the Google base
   layer to spot missing roads / geometric misalignment visually ---- */

const osmXray = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
});

const XrayControl = L.Control.extend({
  onAdd() {
    const div = L.DomUtil.create("div", "xray-control");
    div.innerHTML =
      '<label for="xraySlider">OSM x-ray <span id="xrayVal">off</span></label>' +
      '<input id="xraySlider" type="range" min="0" max="100" value="0" step="5">';
    L.DomEvent.disableClickPropagation(div);
    const slider = div.querySelector("#xraySlider");
    slider.addEventListener("input", () => {
      const v = +slider.value;
      div.querySelector("#xrayVal").textContent = v ? v + "%" : "off";
      if (v === 0) {
        map.removeLayer(osmXray);
      } else {
        if (!map.hasLayer(osmXray)) osmXray.addTo(map);
        osmXray.setOpacity(v / 100);
      }
    });
    return div;
  },
});
new XrayControl({ position: "bottomleft" }).addTo(map);

/* ---------------- shared helpers ---------------- */

const $ = (id) => document.getElementById(id);

function haversine(a, b) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

function fmtDist(m) {
  return m >= 1000 ? (m / 1000).toFixed(2) + " km" : Math.round(m) + " m";
}

function fmtDur(s) {
  const min = Math.round(s / 60);
  return min >= 60 ? Math.floor(min / 60) + " h " + (min % 60) + " min" : min + " min";
}

function fmtCoord(lat, lon) {
  return lat.toFixed(5) + ", " + lon.toFixed(5);
}

async function getJSON(url, opts = {}) {
  const res = await fetch(url, { signal: AbortSignal.timeout(9000), ...opts });
  if (!res.ok) throw new Error(url.split("/")[2] + " responded " + res.status);
  return res.json();
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
}

let toastTimer;
function toast(text, cls) {
  const el = $("verdictToast");
  el.textContent = text;
  el.className = cls;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 6000);
}

function circleMarker(lat, lon, color, popup) {
  const m = L.circleMarker([lat, lon], {
    radius: 9,
    color: "#101318",
    weight: 2,
    fillColor: color,
    fillOpacity: 0.95,
  });
  if (popup) m.bindPopup(popup);
  return m;
}

/* ---------------- tabs ---------------- */

let activeTab = "geocode";
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    activeTab = btn.dataset.tab;
    document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b === btn));
    document.querySelectorAll(".panel").forEach((p) =>
      p.classList.toggle("active", p.id === "panel-" + activeTab)
    );
  });
});

/* ============================================================
   1. GEOCODE CROSS-CHECK
   The same query is sent to independent geocoders; the spread
   between their answers is the anomaly signal.
   ============================================================ */

const GEOCODERS = [
  {
    name: "OSM Nominatim",
    color: "#4f9cf9",
    async query(q) {
      const d = await getJSON(
        "https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=" +
          encodeURIComponent(q)
      );
      if (!d.length) return null;
      return { lat: +d[0].lat, lon: +d[0].lon, label: d[0].display_name };
    },
  },
  {
    name: "Photon (Komoot)",
    color: "#f5b942",
    async query(q) {
      const d = await getJSON(
        "https://photon.komoot.io/api/?limit=1&q=" + encodeURIComponent(q)
      );
      const f = d.features && d.features[0];
      if (!f) return null;
      const p = f.properties;
      return {
        lat: f.geometry.coordinates[1],
        lon: f.geometry.coordinates[0],
        label: [p.name, p.city, p.state, p.country].filter(Boolean).join(", "),
      };
    },
  },
  {
    name: "Open-Meteo (GeoNames)",
    color: "#3ecf8e",
    async query(q) {
      const d = await getJSON(
        "https://geocoding-api.open-meteo.com/v1/search?count=1&name=" +
          encodeURIComponent(q)
      );
      const r = d.results && d.results[0];
      if (!r) return null;
      return {
        lat: r.latitude,
        lon: r.longitude,
        label: [r.name, r.admin1, r.country].filter(Boolean).join(", "),
      };
    },
  },
];

const geocodeGroup = L.layerGroup().addTo(map);

$("searchForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const q = $("searchInput").value.trim();
  if (!q) return;

  const btn = $("searchBtn");
  btn.disabled = true;
  $("geocodeResults").innerHTML = '<div class="placeholder">Querying providers…</div>';
  geocodeGroup.clearLayers();

  const settled = await Promise.allSettled(GEOCODERS.map((g) => g.query(q)));
  btn.disabled = false;

  const hits = [];
  let html = "";
  settled.forEach((s, i) => {
    const g = GEOCODERS[i];
    if (s.status === "fulfilled" && s.value) {
      hits.push({ ...s.value, ...g });
      html += `<div class="card">
        <div class="src"><span class="dot" style="background:${g.color}"></span>${g.name}</div>
        <div>${escapeHtml(s.value.label)}</div>
        <div class="coords">${fmtCoord(s.value.lat, s.value.lon)}</div>
      </div>`;
    } else {
      const why = s.status === "rejected" ? "unreachable" : "no result";
      html += `<div class="card missing">
        <div class="src"><span class="dot" style="background:${g.color}"></span>${g.name}</div>
        <div class="coords">${why}</div>
      </div>`;
    }
  });

  // plot pins and measure the spread
  hits.forEach((h) =>
    circleMarker(h.lat, h.lon, h.color, `<b>${h.name}</b><br>${escapeHtml(h.label)}`)
      .addTo(geocodeGroup)
  );

  let verdict = "";
  if (hits.length >= 2) {
    let maxD = 0;
    for (let i = 0; i < hits.length; i++) {
      for (let j = i + 1; j < hits.length; j++) {
        const d = haversine(hits[i], hits[j]);
        maxD = Math.max(maxD, d);
        L.polyline(
          [
            [hits[i].lat, hits[i].lon],
            [hits[j].lat, hits[j].lon],
          ],
          { color: "#f4574d", weight: 1.5, dashArray: "5 6", opacity: 0.8 }
        )
          .bindTooltip(fmtDist(d), { permanent: false })
          .addTo(geocodeGroup);
      }
    }

    if (maxD < 250) {
      verdict = `<div class="verdict ok">✓ Consistent — providers agree within ${fmtDist(maxD)}.
        <small>Check the pin on the Google base layer; if Google's label sits elsewhere, Google is the outlier.</small></div>`;
      toast("Providers agree (spread " + fmtDist(maxD) + ")", "ok");
    } else if (maxD < 2000) {
      verdict = `<div class="verdict warn">⚠ Minor discrepancy — answers spread over ${fmtDist(maxD)}.
        <small>Possibly different entrances/POI centroids; compare against the Google layer.</small></div>`;
      toast("Minor discrepancy: spread " + fmtDist(maxD), "warn");
    } else {
      verdict = `<div class="verdict bad">✗ ANOMALY — providers disagree by ${fmtDist(maxD)}.
        <small>At least one map source places this somewhere else entirely. Verify on the Google layer before trusting any of them.</small></div>`;
      toast("ANOMALY: providers disagree by " + fmtDist(maxD), "bad");
    }

    map.fitBounds(L.latLngBounds(hits.map((h) => [h.lat, h.lon])).pad(0.4), {
      maxZoom: 16,
    });
  } else if (hits.length === 1) {
    verdict = `<div class="verdict warn">⚠ Only one provider found this place — no cross-check possible.
      <small>A place existing in one dataset but not others is itself a data anomaly.</small></div>`;
    map.setView([hits[0].lat, hits[0].lon], 15);
  } else {
    verdict = `<div class="verdict bad">✗ No provider could find this place.</div>`;
  }

  $("geocodeResults").innerHTML = verdict + html;
});

/* ============================================================
   2. REVERSE-GEOCODE CHECK
   One coordinate → two independent reverse geocoders.
   ============================================================ */

const reverseGroup = L.layerGroup().addTo(map);

async function reverseNominatim(lat, lon) {
  const d = await getJSON(
    `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}`
  );
  const a = d.address || {};
  return {
    label: d.display_name || "(no address)",
    locality: a.city || a.town || a.village || a.suburb || a.county || "",
  };
}

async function reverseBigDataCloud(lat, lon) {
  const d = await getJSON(
    `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`
  );
  return {
    label:
      [d.locality, d.city, d.principalSubdivision, d.countryName]
        .filter(Boolean)
        .join(", ") || "(no address)",
    locality: d.city || d.locality || "",
  };
}

async function runReverseCheck(lat, lon) {
  reverseGroup.clearLayers();
  circleMarker(lat, lon, "#c77dff", "Checked point").addTo(reverseGroup);
  $("reverseResults").innerHTML =
    '<div class="placeholder">Reverse-geocoding ' + fmtCoord(lat, lon) + "…</div>";

  const [nom, bdc] = await Promise.allSettled([
    reverseNominatim(lat, lon),
    reverseBigDataCloud(lat, lon),
  ]);

  const card = (name, color, r) =>
    r.status === "fulfilled"
      ? `<div class="card"><div class="src"><span class="dot" style="background:${color}"></span>${name}</div>
         <div>${escapeHtml(r.value.label)}</div></div>`
      : `<div class="card missing"><div class="src"><span class="dot" style="background:${color}"></span>${name}</div>
         <div class="coords">unreachable</div></div>`;

  let verdict = "";
  if (nom.status === "fulfilled" && bdc.status === "fulfilled") {
    const a = nom.value.locality.toLowerCase();
    const b = bdc.value.locality.toLowerCase();
    const agree = a && b && (a.includes(b) || b.includes(a));
    verdict = agree
      ? `<div class="verdict ok">✓ Both services agree this is in “${escapeHtml(nom.value.locality)}”.</div>`
      : `<div class="verdict warn">⚠ Locality mismatch: “${escapeHtml(nom.value.locality || "?")}” vs “${escapeHtml(bdc.value.locality || "?")}”.
         <small>Boundary or naming disagreement between datasets — check how Google labels this point.</small></div>`;
  }

  $("reverseResults").innerHTML =
    `<div class="card"><div class="coords">Point: ${fmtCoord(lat, lon)}</div></div>` +
    verdict +
    card("OSM Nominatim", "#4f9cf9", nom) +
    card("BigDataCloud", "#3ecf8e", bdc);
}

/* ============================================================
   3. ROUTING CROSS-CHECK — OSRM vs Valhalla
   ============================================================ */

const routeGroup = L.featureGroup().addTo(map);
let routeA = null;
let routeB = null;

// Valhalla returns Google-style encoded polylines with 1e-6 precision.
function decodePolyline6(str) {
  let index = 0, lat = 0, lon = 0;
  const coords = [];
  while (index < str.length) {
    for (const which of [0, 1]) {
      let shift = 0, result = 0, byte;
      do {
        byte = str.charCodeAt(index++) - 63;
        result |= (byte & 0x1f) << shift;
        shift += 5;
      } while (byte >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += delta;
      else lon += delta;
    }
    coords.push([lat / 1e6, lon / 1e6]);
  }
  return coords;
}

async function routeOSRM(a, b) {
  const d = await getJSON(
    `https://router.project-osrm.org/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=full&geometries=geojson`
  );
  const r = d.routes && d.routes[0];
  if (!r) throw new Error("OSRM found no route");
  return {
    distance: r.distance,
    duration: r.duration,
    line: r.geometry.coordinates.map(([lon, lat]) => [lat, lon]),
  };
}

async function routeValhalla(a, b) {
  const d = await getJSON("https://valhalla1.openstreetmap.de/route", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      locations: [
        { lat: a.lat, lon: a.lon },
        { lat: b.lat, lon: b.lon },
      ],
      costing: "auto",
    }),
  });
  const leg = d.trip && d.trip.legs && d.trip.legs[0];
  if (!leg) throw new Error("Valhalla found no route");
  return {
    distance: d.trip.summary.length * 1000,
    duration: d.trip.summary.time,
    line: decodePolyline6(leg.shape),
  };
}

function resetRoute() {
  routeA = routeB = null;
  routeGroup.clearLayers();
  $("routeA").textContent = "—";
  $("routeB").textContent = "—";
  $("routeResults").innerHTML = "";
}

$("routeClear").addEventListener("click", resetRoute);

async function handleRouteClick(lat, lon) {
  if (routeA && routeB) resetRoute();
  const pt = { lat, lon };
  if (!routeA) {
    routeA = pt;
    $("routeA").textContent = fmtCoord(lat, lon);
    circleMarker(lat, lon, "#4f9cf9", "A").addTo(routeGroup);
    return;
  }
  routeB = pt;
  $("routeB").textContent = fmtCoord(lat, lon);
  circleMarker(lat, lon, "#f4574d", "B").addTo(routeGroup);

  $("routeResults").innerHTML =
    '<div class="placeholder">Asking both routing engines…</div>';

  const [osrm, valhalla] = await Promise.allSettled([
    routeOSRM(routeA, routeB),
    routeValhalla(routeA, routeB),
  ]);

  // measure crow-fly between the road-snapped endpoints, not the raw
  // clicks — engines may snap far from the click in sparse road networks
  const snapped =
    osrm.status === "fulfilled"
      ? osrm.value.line
      : valhalla.status === "fulfilled"
        ? valhalla.value.line
        : null;
  const crow = snapped
    ? haversine(
        { lat: snapped[0][0], lon: snapped[0][1] },
        { lat: snapped[snapped.length - 1][0], lon: snapped[snapped.length - 1][1] }
      )
    : haversine(routeA, routeB);
  const rows = [["Straight line", fmtDist(crow), "—"]];
  let html = "";

  if (osrm.status === "fulfilled") {
    L.polyline(osrm.value.line, { color: "#4f9cf9", weight: 5, opacity: 0.75 })
      .bindTooltip("OSRM")
      .addTo(routeGroup);
    rows.push(["OSRM", fmtDist(osrm.value.distance), fmtDur(osrm.value.duration)]);
  }
  if (valhalla.status === "fulfilled") {
    L.polyline(valhalla.value.line, {
      color: "#3ecf8e",
      weight: 3,
      opacity: 0.9,
      dashArray: "8 6",
    })
      .bindTooltip("Valhalla")
      .addTo(routeGroup);
    rows.push([
      "Valhalla",
      fmtDist(valhalla.value.distance),
      fmtDur(valhalla.value.duration),
    ]);
  }

  html += `<table class="compare"><tr><th>Engine</th><th>Distance</th><th>ETA</th></tr>${rows
    .map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td></tr>`)
    .join("")}</table>`;

  let verdict = "";
  if (osrm.status === "fulfilled" && valhalla.status === "fulfilled") {
    const d1 = osrm.value.distance;
    const d2 = valhalla.value.distance;
    const distDiff = Math.abs(d1 - d2) / Math.min(d1, d2);
    const durDiff =
      Math.abs(osrm.value.duration - valhalla.value.duration) /
      Math.min(osrm.value.duration, valhalla.value.duration);
    const detour = Math.min(d1, d2) / crow;

    if (distDiff > 0.25) {
      verdict = `<div class="verdict bad">✗ ANOMALY — engines disagree on the route itself (${Math.round(distDiff * 100)}% distance, ${Math.round(durDiff * 100)}% ETA).
        <small>Likely broken/one-way/road-closure data along this corridor. Compare against Google's suggested route.</small></div>`;
      toast("Routing anomaly: engines disagree", "bad");
    } else if (durDiff > 0.5) {
      verdict = `<div class="verdict warn">⚠ Engines agree on the road (${Math.round(distDiff * 100)}% distance apart) but disagree ${Math.round(durDiff * 100)}% on ETA.
        <small>Speed-limit / road-class data differs between datasets — Google's live-traffic ETA is a third opinion worth checking.</small></div>`;
      toast("ETA anomaly: speed data disagrees", "warn");
    } else if (detour > 2.5 && crow > 500) {
      verdict = `<div class="verdict warn">⚠ Route is ${detour.toFixed(1)}× the straight-line distance.
        <small>Both engines agree, but such a long detour can indicate a missing road or connectivity gap in the map data.</small></div>`;
    } else {
      verdict = `<div class="verdict ok">✓ Both engines agree (within ${Math.round(distDiff * 100)}% distance, ${Math.round(durDiff * 100)}% ETA).</div>`;
    }
  } else if (osrm.status === "fulfilled" || valhalla.status === "fulfilled") {
    verdict = `<div class="verdict warn">⚠ Only one engine responded — no cross-check possible.</div>`;
  } else {
    verdict = `<div class="verdict bad">✗ Neither routing engine could route between these points.</div>`;
  }

  const bestLine =
    osrm.status === "fulfilled"
      ? osrm.value.line
      : valhalla.status === "fulfilled"
        ? valhalla.value.line
        : null;
  const terrain = bestLine
    ? '<button id="terrainBtn" type="button" class="mini">⛰ Analyze terrain along route</button><div id="terrainOut"></div>'
    : "";

  $("routeResults").innerHTML = verdict + html + terrain;
  if (bestLine)
    $("terrainBtn").addEventListener("click", () => analyzeTerrain(bestLine));
  map.fitBounds(routeGroup.getBounds().pad(0.2));
}

/* ============================================================
   3b. TERRAIN CROSS-CHECK
   The route geometry is resampled at even geodesic intervals and
   the same points are sent to two independent elevation datasets
   (Open-Meteo → Copernicus GLO-90 DEM, Open-Elevation → SRTM).
   Divergence between DEMs, or an improbably steep road grade,
   marks a terrain/geometry anomaly.
   ============================================================ */

// even distance-based resampling of a [lat,lon] polyline
function resampleLine(line, n) {
  const pts = line.map(([lat, lon]) => ({ lat, lon }));
  const cum = [0];
  for (let i = 1; i < pts.length; i++)
    cum.push(cum[i - 1] + haversine(pts[i - 1], pts[i]));
  const total = cum[cum.length - 1];
  const samples = [];
  let seg = 1;
  for (let k = 0; k < n; k++) {
    const target = (total * k) / (n - 1);
    while (seg < cum.length - 1 && cum[seg] < target) seg++;
    const t = (target - cum[seg - 1]) / (cum[seg] - cum[seg - 1] || 1);
    samples.push({
      lat: pts[seg - 1].lat + (pts[seg].lat - pts[seg - 1].lat) * t,
      lon: pts[seg - 1].lon + (pts[seg].lon - pts[seg - 1].lon) * t,
      d: target,
    });
  }
  return { samples, total };
}

async function elevOpenMeteo(samples) {
  const lats = samples.map((s) => s.lat.toFixed(5)).join(",");
  const lons = samples.map((s) => s.lon.toFixed(5)).join(",");
  const d = await getJSON(
    `https://api.open-meteo.com/v1/elevation?latitude=${lats}&longitude=${lons}`
  );
  return d.elevation;
}

async function elevOpenElevation(samples) {
  const d = await getJSON("https://api.open-elevation.com/api/v1/lookup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      locations: samples.map((s) => ({ latitude: s.lat, longitude: s.lon })),
    }),
    signal: AbortSignal.timeout(15000),
  });
  return d.results.map((r) => r.elevation);
}

function drawProfile(canvas, samples, total, s1, s2) {
  const W = 640, H = 260, padL = 46, padR = 10, padT = 26, padB = 26;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");

  const all = [...(s1 || []), ...(s2 || [])].filter(Number.isFinite);
  let lo = Math.min(...all), hi = Math.max(...all);
  if (hi - lo < 10) { hi += 5; lo -= 5; }
  const x = (i) => padL + (samples[i].d / total) * (W - padL - padR);
  const y = (v) => padT + (1 - (v - lo) / (hi - lo)) * (H - padT - padB);

  ctx.fillStyle = "#1a1d26";
  ctx.fillRect(0, 0, W, H);

  // horizontal grid + elevation labels
  ctx.strokeStyle = "#2c3140";
  ctx.fillStyle = "#9aa1b3";
  ctx.font = "11px system-ui";
  ctx.textAlign = "right";
  for (let g = 0; g <= 4; g++) {
    const v = lo + ((hi - lo) * g) / 4;
    ctx.beginPath();
    ctx.moveTo(padL, y(v));
    ctx.lineTo(W - padR, y(v));
    ctx.stroke();
    ctx.fillText(Math.round(v) + " m", padL - 5, y(v) + 4);
  }
  // distance labels
  ctx.textAlign = "center";
  for (let g = 0; g <= 4; g++) {
    const d = (total * g) / 4;
    const px = padL + ((W - padL - padR) * g) / 4;
    ctx.fillText(fmtDist(d), px, H - 8);
  }

  const series = (vals, color, fill) => {
    if (!vals) return;
    if (fill) {
      ctx.beginPath();
      ctx.moveTo(x(0), y(vals[0]));
      vals.forEach((v, i) => ctx.lineTo(x(i), y(v)));
      ctx.lineTo(x(vals.length - 1), H - padB);
      ctx.lineTo(x(0), H - padB);
      ctx.closePath();
      ctx.fillStyle = color + "22";
      ctx.fill();
    }
    ctx.beginPath();
    ctx.moveTo(x(0), y(vals[0]));
    vals.forEach((v, i) => ctx.lineTo(x(i), y(v)));
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
  };
  series(s1, "#3ecf8e", true);
  series(s2, "#f5b942", false);

  // legend
  ctx.font = "12px system-ui";
  ctx.textAlign = "left";
  if (s1) {
    ctx.fillStyle = "#3ecf8e";
    ctx.fillText("● Open-Meteo (Copernicus DEM)", padL, 15);
  }
  if (s2) {
    ctx.fillStyle = "#f5b942";
    ctx.fillText("● Open-Elevation (SRTM)", padL + 210, 15);
  }
}

async function analyzeTerrain(line) {
  const out = $("terrainOut");
  const btn = $("terrainBtn");
  btn.disabled = true;
  out.innerHTML =
    '<div class="placeholder">Sampling 60 points against two terrain datasets…</div>';

  const { samples, total } = resampleLine(line, 60);
  const [om, oe] = await Promise.allSettled([
    elevOpenMeteo(samples),
    elevOpenElevation(samples),
  ]);
  btn.disabled = false;

  const s1 = om.status === "fulfilled" ? om.value : null;
  const s2 = oe.status === "fulfilled" ? oe.value : null;
  if (!s1 && !s2) {
    out.innerHTML =
      '<div class="verdict bad">✗ Neither elevation service responded.</div>';
    return;
  }

  // ascent + steepest grade from the primary series
  const main = s1 || s2;
  let ascent = 0, maxGrade = 0, gradeAt = 0;
  for (let i = 1; i < main.length; i++) {
    const dE = main[i] - main[i - 1];
    if (dE > 0) ascent += dE;
    const dD = samples[i].d - samples[i - 1].d;
    const g = dD > 0 ? Math.abs(dE) / dD : 0;
    if (g > maxGrade) { maxGrade = g; gradeAt = i; }
  }

  // divergence between the two DEMs
  let maxDiff = 0, meanDiff = 0, diffAt = 0;
  if (s1 && s2) {
    for (let i = 0; i < s1.length; i++) {
      const d = Math.abs(s1[i] - s2[i]);
      meanDiff += d;
      if (d > maxDiff) { maxDiff = d; diffAt = i; }
    }
    meanDiff /= s1.length;
  }

  let verdict = "";
  if (s1 && s2 && (meanDiff > 15 || maxDiff > 60)) {
    const p = samples[diffAt];
    circleMarker(p.lat, p.lon, "#f4574d", `Terrain datasets disagree by ${Math.round(maxDiff)} m here`)
      .addTo(routeGroup);
    verdict = `<div class="verdict bad">✗ TERRAIN ANOMALY — DEMs disagree by up to ${Math.round(maxDiff)} m (mean ${meanDiff.toFixed(1)} m).
      <small>The worst point is marked red on the map — one elevation dataset is wrong there, so distrust hill/visibility rendering.</small></div>`;
    toast("Terrain anomaly: elevation datasets disagree", "bad");
  } else if (maxGrade > 0.18) {
    const p = samples[gradeAt];
    circleMarker(p.lat, p.lon, "#f5b942", `Improbable ${Math.round(maxGrade * 100)}% road grade`)
      .addTo(routeGroup);
    verdict = `<div class="verdict warn">⚠ Improbably steep segment: ${Math.round(maxGrade * 100)}% grade (marked on map).
      <small>Real roads rarely exceed ~15% — the road geometry likely cuts across terrain it shouldn't (misaligned road in the map data).</small></div>`;
  } else if (s1 && s2) {
    verdict = `<div class="verdict ok">✓ Terrain datasets agree (mean difference ${meanDiff.toFixed(1)} m) and grades are plausible.</div>`;
  } else {
    verdict = `<div class="verdict warn">⚠ Only one elevation dataset responded — profile shown without cross-check.</div>`;
  }

  out.innerHTML =
    verdict +
    '<canvas id="profileCanvas" class="profile"></canvas>' +
    `<table class="compare">
      <tr><th>Total ascent</th><td>${Math.round(ascent)} m</td></tr>
      <tr><th>Steepest grade</th><td>${(maxGrade * 100).toFixed(1)}%</td></tr>
      ${s1 && s2 ? `<tr><th>DEM divergence</th><td>mean ${meanDiff.toFixed(1)} m · max ${Math.round(maxDiff)} m</td></tr>` : ""}
    </table>`;
  drawProfile($("profileCanvas"), samples, total, s1, s2);
}

/* ============================================================
   4. LIVE GNSS (NavIC / GPS)
   The browser Geolocation API surfaces the device's fused GNSS
   fix; NavIC-capable chipsets include IRNSS satellites in it.
   ============================================================ */

const gnssGroup = L.layerGroup().addTo(map);
let gnssWatchId = null;
let lastReverseAt = 0;

$("gnssBtn").addEventListener("click", () => {
  if (gnssWatchId !== null) {
    navigator.geolocation.clearWatch(gnssWatchId);
    gnssWatchId = null;
    $("gnssBtn").textContent = "Start live tracking";
    return;
  }
  if (!navigator.geolocation) {
    $("gnssResults").innerHTML =
      '<div class="verdict bad">Geolocation is not available in this browser.</div>';
    return;
  }
  $("gnssBtn").textContent = "Stop tracking";
  $("gnssResults").innerHTML = '<div class="placeholder">Waiting for a GNSS fix…</div>';

  gnssWatchId = navigator.geolocation.watchPosition(
    async (pos) => {
      const { latitude: lat, longitude: lon, accuracy } = pos.coords;
      gnssGroup.clearLayers();
      circleMarker(lat, lon, "#c77dff", "Your GNSS fix").addTo(gnssGroup);
      L.circle([lat, lon], {
        radius: accuracy,
        color: "#c77dff",
        weight: 1,
        fillOpacity: 0.12,
      }).addTo(gnssGroup);
      map.setView([lat, lon], Math.max(map.getZoom(), 16));

      let html = `<div class="card">
        <div class="src"><span class="dot" style="background:#c77dff"></span>Device GNSS fix</div>
        <div class="coords">${fmtCoord(lat, lon)} · ±${Math.round(accuracy)} m accuracy</div>
        <div class="coords">On NavIC-capable hardware this fix already fuses NavIC (IRNSS) with GPS/GLONASS/Galileo.</div>
      </div>`;

      // cross-check the fix against a map provider (rate-limited)
      if (Date.now() - lastReverseAt > 15000) {
        lastReverseAt = Date.now();
        try {
          const r = await reverseNominatim(lat, lon);
          html += `<div class="card">
            <div class="src"><span class="dot" style="background:#4f9cf9"></span>Map data says you are at</div>
            <div>${escapeHtml(r.label)}</div>
            <div class="coords">If this address is wrong while your blue-dot position looks right on the Google layer, the map data — not your receiver — is the anomaly.</div>
          </div>`;
        } catch {
          /* reverse check is best-effort */
        }
      }
      $("gnssResults").innerHTML = html;
    },
    (err) => {
      $("gnssResults").innerHTML = `<div class="verdict bad">✗ ${escapeHtml(err.message)}</div>`;
      $("gnssBtn").textContent = "Start live tracking";
      gnssWatchId = null;
    },
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 }
  );
});

/* ---------------- map click routing by tab ---------------- */

map.on("click", (e) => {
  const { lat, lng } = e.latlng;
  if (activeTab === "reverse") runReverseCheck(lat, lng);
  else if (activeTab === "route") handleRouteClick(lat, lng);
});
