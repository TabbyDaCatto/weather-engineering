import { getOrFetch } from '../infra/ttlCache.js';
import { haversineDistanceM } from '../parsers/gpxParser.js';

function inferSurfaceFromTags(tags = {}) {
  if (tags.surface) return tags.surface.toLowerCase();
  const hw = String(tags.highway || '').toLowerCase();
  if (hw === 'motorway' || hw === 'primary' || hw === 'secondary' || hw === 'tertiary' || hw === 'residential') {
    return 'asphalt';
  }
  if (hw === 'track') return 'dirt';
  if (hw === 'path' || hw === 'footway' || hw === 'bridleway') return 'ground';
  return 'ground';
}

/**
 * Queries OpenStreetMap Overpass API within the trail bounding box to assign real
 * trail surface materials (dirt, gravel, rock, asphalt) to each waypoint.
 */
export async function fetchTrailSurfaces(waypoints) {
  if (!Array.isArray(waypoints) || waypoints.length === 0) return [];

  const lats = waypoints.map((w) => w.lat);
  const lons = waypoints.map((w) => w.lon);
  const pad = 0.005;
  const south = (Math.min(...lats) - pad).toFixed(4);
  const west = (Math.min(...lons) - pad).toFixed(4);
  const north = (Math.max(...lats) + pad).toFixed(4);
  const east = (Math.max(...lons) + pad).toFixed(4);

  const cacheKey = `osm:${south}:${west}:${north}:${east}`;

  try {
    const { data: taggedNodes } = await getOrFetch(cacheKey, 3600, async () => {
      const query = `[out:json][timeout:6];way["highway"](${south},${west},${north},${east});out geom;`;
      const res = await fetch('https://overpass-api.de/api/interpreter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(6500)
      });
      if (!res.ok) throw new Error(`Overpass HTTP ${res.status}`);
      const json = await res.json();

      const samples = [];
      for (const el of json.elements || []) {
        const surface = inferSurfaceFromTags(el.tags);
        for (const pt of el.geometry || []) {
          samples.push({ lat: pt.lat, lon: pt.lon, surface });
        }
      }
      return samples;
    });

    if (!taggedNodes.length) {
      return waypoints.map(() => ({ surface: 'ground', source: 'fallback' }));
    }

    return waypoints.map((wp) => {
      let bestSurface = 'ground';
      let minDist = 150; // max 150m snap radius
      for (const node of taggedNodes) {
        const d = haversineDistanceM(wp, node);
        if (d < minDist) {
          minDist = d;
          bestSurface = node.surface;
        }
      }
      return { surface: bestSurface, source: minDist < 150 ? 'osm_overpass' : 'fallback' };
    });
  } catch {
    // Graceful degradation if Overpass is busy
    return waypoints.map(() => ({ surface: 'ground', source: 'fallback' }));
  }
}