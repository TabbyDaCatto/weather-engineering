import { XMLParser } from 'fast-xml-parser';

const EARTH_RADIUS_M = 6371000;

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

/**
 * Great-circle Haversine distance in meters between two { lat, lon } points.
 */
export function haversineDistanceM(p1, p2) {
  const dLat = toRad(p2.lat - p1.lat);
  const dLon = toRad(p2.lon - p1.lon);
  const lat1 = toRad(p1.lat);
  const lat2 = toRad(p2.lat);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_M * c;
}

/**
 * Perpendicular cross-track distance (meters) from point P to line segment AB
 * using equirectangular projection (accurate for local trail segments).
 */
function perpendicularDistanceM(point, lineStart, lineEnd) {
  const latScale = (Math.PI / 180) * EARTH_RADIUS_M;
  const lonScale = latScale * Math.cos(toRad((lineStart.lat + lineEnd.lat) / 2));

  const x = (point.lon - lineStart.lon) * lonScale;
  const y = (point.lat - lineStart.lat) * latScale;
  const dx = (lineEnd.lon - lineStart.lon) * lonScale;
  const dy = (lineEnd.lat - lineStart.lat) * latScale;

  const segLenSq = dx * dx + dy * dy;
  if (segLenSq === 0) {
    return Math.hypot(x, y);
  }

  const t = Math.max(0, Math.min(1, (x * dx + y * dy) / segLenSq));
  const projX = t * dx;
  const projY = t * dy;
  return Math.hypot(x - projX, y - projY);
}

/**
 * Ramer-Douglas-Peucker (RDP) polyline simplification algorithm.
 * Reduces dense GPS tracks while preserving critical turns, ridges, and peaks.
 */
export function simplifyRdp(points, epsilonMeters = 25) {
  if (!Array.isArray(points) || points.length <= 2) {
    return points ? [...points] : [];
  }

  let maxDist = 0;
  let splitIndex = 0;
  const endIdx = points.length - 1;

  for (let i = 1; i < endIdx; i++) {
    const dist = perpendicularDistanceM(points[i], points[0], points[endIdx]);
    if (dist > maxDist) {
      maxDist = dist;
      splitIndex = i;
    }
  }

  if (maxDist > epsilonMeters) {
    const left = simplifyRdp(points.slice(0, splitIndex + 1), epsilonMeters);
    const right = simplifyRdp(points.slice(splitIndex), epsilonMeters);
    return [...left.slice(0, -1), ...right];
  }

  return [points[0], points[endIdx]];
}

function ensureArray(node) {
  if (!node) return [];
  return Array.isArray(node) ? node : [node];
}

/**
 * Parses a raw GPX XML string into normalized, optionally simplified trail waypoints.
 */
export function parseGpxXml(xmlString, { simplifyEpsilonM = 25, maxWaypoints = 60 } = {}) {
  if (typeof xmlString !== 'string' || !xmlString.trim()) {
    throw new Error('INVALID_GPX: Empty GPX content');
  }

  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_'
  });

  let parsed;
  try {
    parsed = parser.parse(xmlString);
  } catch (err) {
    throw new Error(`INVALID_GPX: Malformed XML (${err.message})`);
  }

  const gpx = parsed?.gpx;
  if (!gpx) {
    throw new Error('INVALID_GPX: Missing root <gpx> element');
  }

  let trackName = 'Unnamed Trail';
  let rawNodes = [];

  // Priority 1: <trk><trkseg><trkpt>
  const tracks = ensureArray(gpx.trk);
  if (tracks.length > 0) {
    trackName = tracks[0].name || trackName;
    for (const trk of tracks) {
      const segments = ensureArray(trk.trkseg);
      for (const seg of segments) {
        rawNodes.push(...ensureArray(seg.trkpt));
      }
    }
  }

  // Priority 2: <rte><rtept>
  if (rawNodes.length === 0 && gpx.rte) {
    const routes = ensureArray(gpx.rte);
    trackName = routes[0].name || trackName;
    for (const rte of routes) {
      rawNodes.push(...ensureArray(rte.rtept));
    }
  }

  // Priority 3: <wpt>
  if (rawNodes.length === 0 && gpx.wpt) {
    rawNodes = ensureArray(gpx.wpt);
  }

  const rawPoints = rawNodes
    .map((pt, idx) => {
      const lat = parseFloat(pt['@_lat']);
      const lon = parseFloat(pt['@_lon']);
      const ele = pt.ele !== undefined ? parseFloat(pt.ele) : 0;
      if (Number.isNaN(lat) || Number.isNaN(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
        return null;
      }
      return {
        index: idx,
        lat: Number(lat.toFixed(6)),
        lon: Number(lon.toFixed(6)),
        elevationM: Number.isNaN(ele) ? 0 : Number(ele.toFixed(1))
      };
    })
    .filter(Boolean);

  if (rawPoints.length < 2) {
    throw new Error('INVALID_GPX: Track must contain at least 2 valid geographic points');
  }

  // Compute total raw distance and elevation gain/loss before simplification
  let totalDistanceM = 0;
  let elevationGainM = 0;
  let elevationLossM = 0;
  let minElevationM = rawPoints[0].elevationM;
  let maxElevationM = rawPoints[0].elevationM;

  for (let i = 1; i < rawPoints.length; i++) {
    const prev = rawPoints[i - 1];
    const curr = rawPoints[i];
    totalDistanceM += haversineDistanceM(prev, curr);

    const dEle = curr.elevationM - prev.elevationM;
    if (dEle > 0) elevationGainM += dEle;
    else elevationLossM += Math.abs(dEle);

    if (curr.elevationM < minElevationM) minElevationM = curr.elevationM;
    if (curr.elevationM > maxElevationM) maxElevationM = curr.elevationM;
  }

  // Adaptive RDP simplification so API calls stay bounded while preserving terrain geometry
  let epsilon = simplifyEpsilonM;
  let simplifiedPoints = simplifyRdp(rawPoints, epsilon);
  while (simplifiedPoints.length > maxWaypoints && epsilon < 500) {
    epsilon *= 1.5;
    simplifiedPoints = simplifyRdp(rawPoints, epsilon);
  }

  return {
    name: String(trackName),
    rawPointCount: rawPoints.length,
    simplifiedPointCount: simplifiedPoints.length,
    compressionRatioPct: Number(((1 - simplifiedPoints.length / rawPoints.length) * 100).toFixed(1)),
    metrics: {
      totalDistanceKm: Number((totalDistanceM / 1000).toFixed(2)),
      elevationGainM: Math.round(elevationGainM),
      elevationLossM: Math.round(elevationLossM),
      minElevationM: Math.round(minElevationM),
      maxElevationM: Math.round(maxElevationM)
    },
    waypoints: simplifiedPoints
  };
}