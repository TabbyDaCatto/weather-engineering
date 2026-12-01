/**
 * Leaflet Map Controller for Spatiotemporal Trail Hazard Visualization.
 */
let mapInstance = null;
let routeLayerGroup = null;

const ALERT_COLORS = {
  SAFE: '#28a745',
  CAUTION: '#ffd85c',
  HIGH_HAZARD: '#ff4d4d'
};

export function initTrailMap(containerId = 'trailMap') {
  if (mapInstance) {
    setTimeout(() => mapInstance.invalidateSize(), 100);
    return mapInstance;
  }

  // Default centered on Strait of Messina / Peloritani Mountains
  mapInstance = L.map(containerId).setView([38.155, 15.468], 13);

  // OpenTopoMap provides free topographic contour lines & relief shading without API keys
  L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
    attribution: 'Map data: © OpenStreetMap contributors, SRTM | Style: © OpenTopoMap (CC-BY-SA)',
    maxZoom: 17
  }).addTo(mapInstance);

  routeLayerGroup = L.layerGroup().addTo(mapInstance);
  return mapInstance;
}

export function renderSimulatedRouteOnMap(timeline) {
  const map = initTrailMap();
  routeLayerGroup.clearLayers();

  if (!Array.isArray(timeline) || timeline.length === 0) return;

  const bounds = [];

  for (let i = 0; i < timeline.length; i++) {
    const pt = timeline[i];
    bounds.push([pt.lat, pt.lon]);

    if (i > 0) {
      const prev = timeline[i - 1];
      const color = ALERT_COLORS[pt.segmentAlert] || ALERT_COLORS.SAFE;
      L.polyline(
        [
          [prev.lat, prev.lon],
          [pt.lat, pt.lon]
        ],
        { color, weight: 6, opacity: 0.92 }
      ).addTo(routeLayerGroup);
    }

    const markerColor = ALERT_COLORS[pt.segmentAlert] || ALERT_COLORS.SAFE;
    const etaTime = new Date(pt.etaIso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });

    const marker = L.circleMarker([pt.lat, pt.lon], {
      radius: i === 0 || i === timeline.length - 1 ? 8 : 5,
      fillColor: markerColor,
      color: '#1e1e1e',
      weight: 2,
      fillOpacity: 1
    });

    marker.bindPopup(`
      <div style="color:#1e1e1e; font-family:Poppins,sans-serif; font-size:12px; line-height:1.45;">
        <strong>Waypoint #${pt.waypointIndex + 1} (${pt.elevationM}m)</strong><br/>
        <b>ETA:</b> ${etaTime} UTC (+${pt.elapsedMinutes} min)<br/>
        <b>Tobler Speed:</b> ${pt.toblerSpeedKmh} km/h (Slope ${pt.slopePct}%)<br/>
        <b>Ridge Temp:</b> ${pt.microclimate.ambientTempC}°C (Feels ${pt.microclimate.apparentTempC}°C)<br/>
        <b>Surface:</b> ${pt.terrainHazard.surfaceTag} • <b>Slip Risk:</b> ${pt.terrainHazard.slipRiskScore}/100 (${pt.terrainHazard.riskLevel})
      </div>
    `);

    marker.addTo(routeLayerGroup);
  }

  map.fitBounds(bounds, { padding: [30, 30] });
}