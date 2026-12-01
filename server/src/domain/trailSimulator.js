import { haversineDistanceM } from '../parsers/gpxParser.js';

const ENVIRONMENTAL_LAPSE_RATE_C_PER_M = 0.0065; // -6.5°C per 1000m altitude gain

const SURFACE_FRICTION_PENALTY = {
  asphalt: 0.05,
  paved: 0.05,
  concrete: 0.05,
  gravel: 0.25,
  fine_gravel: 0.20,
  compacted: 0.20,
  rock: 0.45,
  scree: 0.65,
  ground: 0.55,
  dirt: 0.65,
  earth: 0.65,
  mud: 0.95,
  grass: 0.45,
  sand: 0.35,
  unknown: 0.40
};

/**
 * Tobler's Hiking Function:
 * W (km/h) = 6 * exp(-3.5 * |dh/dx + 0.05|)
 * Peak speed (~5.04 km/h) occurs on a gentle -5% downhill slope.
 */
export function calculateToblerSpeedKmh(slopeGradient, paceMultiplier = 1.0) {
  const clampedSlope = Math.max(-1.0, Math.min(1.0, slopeGradient));
  const baseSpeedKmh = 6.0 * Math.exp(-3.5 * Math.abs(clampedSlope + 0.05));
  return Math.max(0.5, Number((baseSpeedKmh * paceMultiplier).toFixed(2)));
}

/**
 * Adjusts base elevation temperature to target waypoint elevation using Environmental Lapse Rate,
 * plus wind chill cooling when wind > 1.3 m/s and temp <= 10°C.
 */
export function adjustTemperatureForAltitude(baseTempC, baseElevationM, targetElevationM, windMs = 0) {
  const deltaElevation = targetElevationM - baseElevationM;
  const ambientTempC = baseTempC - deltaElevation * ENVIRONMENTAL_LAPSE_RATE_C_PER_M;

  let apparentTempC = ambientTempC;
  if (ambientTempC <= 10 && windMs > 1.34) {
    const windKmh = windMs * 3.6;
    apparentTempC =
      13.12 +
      0.6215 * ambientTempC -
      11.37 * Math.pow(windKmh, 0.16) +
      0.3965 * ambientTempC * Math.pow(windKmh, 0.16);
  }

  return {
    ambientTempC: Number(ambientTempC.toFixed(1)),
    apparentTempC: Number(apparentTempC.toFixed(1))
  };
}

/**
 * Evaluates terrain mud/slip hazard index (0-100) from OSM surface tags,
 * slope steepness, 48h prior rainfall, and live segment rain.
 */
export function evaluateTerrainSlipRisk({
  surfaceTag = 'unknown',
  slopeGradient = 0,
  precipLast48hMm = 0,
  livePrecipMm = 0,
  ambientTempC = 15
}) {
  const normalizedSurface = String(surfaceTag || 'unknown').toLowerCase();
  const baseSurfaceFactor = SURFACE_FRICTION_PENALTY[normalizedSurface] ?? SURFACE_FRICTION_PENALTY.unknown;

  // Soil saturation builds up from 48h antecedent rain + live rain
  const moistureIndex = Math.min(1.0, (precipLast48hMm * 0.6 + livePrecipMm * 2.5) / 20.0);
  const steepnessFactor = Math.min(1.0, Math.abs(slopeGradient) / 0.35);

  let rawScore = (baseSurfaceFactor * 45 + moistureIndex * 40 + steepnessFactor * 15);

  // Verglas / black ice multiplier if wet surface drops near or below freezing
  const isIcy = ambientTempC <= 1.0 && (moistureIndex > 0.15 || livePrecipMm > 0);
  if (isIcy) {
    rawScore = Math.max(rawScore, 82);
  }

  const slipRiskScore = Math.min(100, Math.round(rawScore));
  let riskLevel = 'LOW';
  if (slipRiskScore >= 70) riskLevel = 'CRITICAL';
  else if (slipRiskScore >= 45) riskLevel = 'MODERATE';

  return {
    slipRiskScore,
    riskLevel,
    surfaceTag: normalizedSurface,
    isIcy
  };
}

/**
 * Runs a full spatiotemporal hike simulation across trail waypoints.
 * Matches each waypoint's computed arrival timestamp (via Tobler's Function)
 * with the closest hourly forecast slice and adjusts microclimate by altitude.
 */
export function simulateTrailRoute({
  waypoints,
  departureIsoTime,
  hourlyForecasts = [],
  baseElevationM = 0,
  precipLast48hMm = 0,
  surfaceSegments = [],
  paceMultiplier = 1.0
}) {
  if (!Array.isArray(waypoints) || waypoints.length < 2) {
    throw new Error('INVALID_TRAIL: At least 2 waypoints are required for simulation');
  }

  const startMs = new Date(departureIsoTime).getTime();
  if (Number.isNaN(startMs)) {
    throw new Error('INVALID_DEPARTURE_TIME: departureIsoTime must be a valid ISO timestamp');
  }

  // Helper to find closest forecast hour for a given epoch ms
  const findForecastAt = (epochMs) => {
    if (!hourlyForecasts.length) {
      return { tempC: 18, windMs: 2.5, precipMm: 0, conditionCategory: 'CLEAR' };
    }
    let best = hourlyForecasts[0];
    let minDiff = Math.abs(new Date(best.timestamp).getTime() - epochMs);
    for (const fc of hourlyForecasts) {
      const diff = Math.abs(new Date(fc.timestamp).getTime() - epochMs);
      if (diff < minDiff) {
        minDiff = diff;
        best = fc;
      }
    }
    return best;
  };

  let cumulativeDistanceM = 0;
  let elapsedHours = 0;
  const simulatedSegments = [];

  for (let i = 0; i < waypoints.length; i++) {
    const curr = waypoints[i];
    let segmentDistanceM = 0;
    let slopeGradient = 0;
    let speedKmh = calculateToblerSpeedKmh(0, paceMultiplier);

    if (i > 0) {
      const prev = waypoints[i - 1];
      segmentDistanceM = haversineDistanceM(prev, curr);
      const deltaEle = curr.elevationM - prev.elevationM;
      slopeGradient = segmentDistanceM > 1 ? deltaEle / segmentDistanceM : 0;
      speedKmh = calculateToblerSpeedKmh(slopeGradient, paceMultiplier);
      const segmentHours = (segmentDistanceM / 1000) / speedKmh;
      elapsedHours += segmentHours;
      cumulativeDistanceM += segmentDistanceM;
    }

    const arrivalEpochMs = startMs + elapsedHours * 3600 * 1000;
    const arrivalIso = new Date(arrivalEpochMs).toISOString();
    const forecast = findForecastAt(arrivalEpochMs);

    const { ambientTempC, apparentTempC } = adjustTemperatureForAltitude(
      forecast.tempC,
      baseElevationM,
      curr.elevationM,
      forecast.windMs
    );

    const surfaceTag = surfaceSegments[i]?.surface || 'ground';
    const terrainHazard = evaluateTerrainSlipRisk({
      surfaceTag,
      slopeGradient,
      precipLast48hMm,
      livePrecipMm: forecast.precipMm || 0,
      ambientTempC
    });

    // Composite segment severity (Death Stranding Timefall / Terrain Hazard rating)
    let segmentAlert = 'SAFE';
    if (terrainHazard.riskLevel === 'CRITICAL' || (forecast.windMs ?? 0) >= 14 || apparentTempC <= -2) {
      segmentAlert = 'HIGH_HAZARD';
    } else if (terrainHazard.riskLevel === 'MODERATE' || (forecast.precipMm ?? 0) >= 1.5 || (forecast.windMs ?? 0) >= 9) {
      segmentAlert = 'CAUTION';
    }

    simulatedSegments.push({
      waypointIndex: i,
      lat: curr.lat,
      lon: curr.lon,
      elevationM: curr.elevationM,
      cumulativeDistanceKm: Number((cumulativeDistanceM / 1000).toFixed(2)),
      slopePct: Number((slopeGradient * 100).toFixed(1)),
      toblerSpeedKmh: speedKmh,
      etaIso: arrivalIso,
      elapsedMinutes: Math.round(elapsedHours * 60),
      microclimate: {
        ambientTempC,
        apparentTempC,
        windMs: forecast.windMs ?? 0,
        precipMm: forecast.precipMm ?? 0,
        conditionCategory: forecast.conditionCategory || 'CLEAR'
      },
      terrainHazard,
      segmentAlert
    });
  }

  const highHazardCount = simulatedSegments.filter((s) => s.segmentAlert === 'HIGH_HAZARD').length;
  const maxSlipRisk = Math.max(...simulatedSegments.map((s) => s.terrainHazard.slipRiskScore));
  const minApparentTempC = Math.min(...simulatedSegments.map((s) => s.microclimate.apparentTempC));

  return {
    summary: {
      totalDistanceKm: Number((cumulativeDistanceM / 1000).toFixed(2)),
      estimatedDurationMinutes: Math.round(elapsedHours * 60),
      departureIso: new Date(startMs).toISOString(),
      estimatedArrivalIso: simulatedSegments[simulatedSegments.length - 1].etaIso,
      minApparentTempC,
      maxSlipRiskScore: maxSlipRisk,
      highHazardSegments: highHazardCount
    },
    timeline: simulatedSegments
  };
}