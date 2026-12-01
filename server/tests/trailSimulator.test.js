import { parseGpxXml, simplifyRdp, haversineDistanceM } from '../src/parsers/gpxParser.js';
import {
  calculateToblerSpeedKmh,
  adjustTemperatureForAltitude,
  evaluateTerrainSlipRisk,
  simulateTrailRoute
} from '../src/domain/trailSimulator.js';

const SAMPLE_PELORITANI_GPX = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Garmin">
  <trk>
    <name>Dinnammare Ridge Loop</name>
    <trkseg>
      <trkpt lat="38.1500" lon="15.4600"><ele>400</ele></trkpt>
      <trkpt lat="38.1501" lon="15.4610"><ele>420</ele></trkpt>
      <trkpt lat="38.1502" lon="15.4620"><ele>440</ele></trkpt>
      <trkpt lat="38.1580" lon="15.4680"><ele>1127</ele></trkpt>
      <trkpt lat="38.1650" lon="15.4750"><ele>650</ele></trkpt>
    </trkseg>
  </trk>
</gpx>`;

describe('GPX XML Parser & Ramer-Douglas-Peucker Simplifier (gpxParser.js)', () => {
  test('parses track metadata, computes Haversine distance, elevation gain, and simplifies collinear points', () => {
    const result = parseGpxXml(SAMPLE_PELORITANI_GPX, { simplifyEpsilonM: 15 });

    expect(result.name).toBe('Dinnammare Ridge Loop');
    expect(result.rawPointCount).toBe(5);
    // Collinear intermediate points on the first straight leg get compressed by RDP
    expect(result.simplifiedPointCount).toBeLessThan(5);
    expect(result.metrics.elevationGainM).toBe(727); // 400 -> 1127
    expect(result.metrics.elevationLossM).toBe(477); // 1127 -> 650
    expect(result.metrics.totalDistanceKm).toBeGreaterThan(2.0);
  });

  test('preserves sharp switchbacks in Ramer-Douglas-Peucker while pruning straight-line noise', () => {
    const points = [
      { lat: 38.0000, lon: 15.0000, elevationM: 100 },
      { lat: 38.0000, lon: 15.0050, elevationM: 100 }, // collinear
      { lat: 38.0000, lon: 15.0100, elevationM: 100 }, // collinear
      { lat: 38.0080, lon: 15.0100, elevationM: 200 }  // sharp 90-degree turn
    ];
    const simplified = simplifyRdp(points, 20);
    expect(simplified).toHaveLength(3);
    expect(simplified[1].lon).toBe(15.01);
  });

  test('throws descriptive errors on malformed XML or missing coordinates', () => {
    expect(() => parseGpxXml('')).toThrow('INVALID_GPX');
    expect(() => parseGpxXml('<gpx><trk><trkseg><trkpt lat="38.1" lon="15.4"/></trkseg></trk></gpx>')).toThrow('at least 2 valid');
  });
});

describe('Tobler Spatiotemporal Trail Simulator (trailSimulator.js)', () => {
  test('Tobler Hiking Function peaks around -5% downhill and slows sharply on steep climbs', () => {
    const gentleDownhill = calculateToblerSpeedKmh(-0.05);
    const flatGround = calculateToblerSpeedKmh(0.0);
    const steepClimb = calculateToblerSpeedKmh(0.25); // 25% incline

    expect(gentleDownhill).toBeCloseTo(6.0, 1);
    expect(flatGround).toBeCloseTo(5.04, 1);
    expect(steepClimb).toBeLessThan(2.2);
  });

  test('Environmental Lapse Rate cools ridge altitude by 6.5°C per 1000m + applies wind chill', () => {
    const { ambientTempC, apparentTempC } = adjustTemperatureForAltitude(16.5, 0, 1000, 8.0);
    expect(ambientTempC).toBeCloseTo(10.0, 1);
    expect(apparentTempC).toBeLessThan(ambientTempC);
  });

  test('detects CRITICAL mud/slip hazard on steep wet dirt trails and icy rock', () => {
    const muddySlope = evaluateTerrainSlipRisk({
      surfaceTag: 'mud',
      slopeGradient: 0.28,
      precipLast48hMm: 22,
      livePrecipMm: 3.0,
      ambientTempC: 11
    });
    expect(muddySlope.riskLevel).toBe('CRITICAL');
    expect(muddySlope.slipRiskScore).toBeGreaterThanOrEqual(75);

    const icyRock = evaluateTerrainSlipRisk({
      surfaceTag: 'rock',
      slopeGradient: 0.15,
      precipLast48hMm: 8,
      livePrecipMm: 0.5,
      ambientTempC: 0.2
    });
    expect(icyRock.isIcy).toBe(true);
    expect(icyRock.riskLevel).toBe('CRITICAL');
  });

  test('simulates full spatiotemporal route timeline matching arrival ETAs with hourly weather', () => {
    const waypoints = [
      { lat: 38.1500, lon: 15.4600, elevationM: 200 },
      { lat: 38.1580, lon: 15.4680, elevationM: 1100 }
    ];
    const forecasts = [
      { timestamp: '2026-12-01T08:00:00Z', tempC: 15.0, windMs: 3.0, precipMm: 0, conditionCategory: 'CLEAR' },
      { timestamp: '2026-12-01T09:00:00Z', tempC: 13.0, windMs: 11.0, precipMm: 4.5, conditionCategory: 'RAIN' }
    ];

    const sim = simulateTrailRoute({
      waypoints,
      departureIsoTime: '2026-12-01T08:00:00Z',
      hourlyForecasts: forecasts,
      baseElevationM: 200,
      precipLast48hMm: 18,
      surfaceSegments: [{ surface: 'gravel' }, { surface: 'mud' }]
    });

    expect(sim.timeline).toHaveLength(2);
    // Summit is 900m higher -> ~5.85°C cooler than forecast base
    expect(sim.timeline[1].microclimate.ambientTempC).toBeLessThan(8.0);
    expect(sim.timeline[1].segmentAlert).toBe('HIGH_HAZARD');
    expect(sim.summary.estimatedDurationMinutes).toBeGreaterThan(20);
  });
});