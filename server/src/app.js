import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import multer from 'multer';
import path from 'path';
import { fileURLToPath } from 'url';

import { fetchEnsembleForecast } from './adapters/weatherEnsembleAdapter.js';
import { fetchDecodedMetar, getStationMetadata } from './adapters/aviationMetarAdapter.js';
import { fetchTrailSurfaces } from './adapters/osmSurfaceAdapter.js';
import {
  evaluateHourlyEnsemble,
  detectHiddenHazards,
  rankModelsAgainstMetar,
  calculateDewPoint
} from './domain/ensembleRadar.js';
import { parseGpxXml } from './parsers/gpxParser.js';
import { simulateTrailRoute } from './domain/trailSimulator.js';
import { getCacheStats } from './infra/ttlCache.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

app.use(cors());
app.use(express.json({ limit: '5mb' }));

// Serve the dark-mode client frontend statically
const clientDir = path.resolve(__dirname, '../../client');
app.use(express.static(clientDir));

// 1. Health & Cache Telemetry
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'OK',
    service: 'weather-engineering-server',
    timestamp: new Date().toISOString(),
    cache: getCacheStats()
  });
});

// 2. Feature 2 Endpoint: Aviation METAR Lexer + Multi-Model Ensemble Trust Radar
app.get('/api/aviation/radar', async (req, res) => {
  try {
    const icao = String(req.query.icao || 'LICC').toUpperCase();
    const meta = getStationMetadata(icao);
    const lat = req.query.lat ? parseFloat(req.query.lat) : meta.lat;
    const lon = req.query.lon ? parseFloat(req.query.lon) : meta.lon;

    const [metarRes, ensembleRes] = await Promise.allSettled([
      fetchDecodedMetar(icao),
      fetchEnsembleForecast(lat, lon)
    ]);

    const decodedMetar = metarRes.status === 'fulfilled' ? metarRes.value.data.decoded : null;
    const stationInfo = metarRes.status === 'fulfilled' ? metarRes.value.data.stationInfo : meta;
    const metarWarning = metarRes.status === 'rejected' ? metarRes.reason.message : null;

    if (ensembleRes.status !== 'fulfilled') {
      return res.status(502).json({ error: ensembleRes.reason.message });
    }

    const ensembleData = ensembleRes.value.data;

    // Evaluate statistical dispersion & trust score for each hourly slice
    const evaluatedTimeline = ensembleData.timeline.map((slot) => {
      const evaluation = evaluateHourlyEnsemble(slot.slices);
      const meanPressure = slot.slices.find((s) => typeof s.pressureHpa === 'number')?.pressureHpa ?? null;
      const meanHumidity = slot.slices.find((s) => typeof s.humidityPct === 'number')?.humidityPct ?? null;
      const meanTemp = evaluation.consensus?.meanTempC ?? null;

      return {
        timestamp: slot.timestamp,
        ...evaluation,
        pressureHpa: meanPressure,
        humidityPct: meanHumidity,
        dewPointC: calculateDewPoint(meanTemp, meanHumidity),
        models: slot.slices
      };
    });

    const consensusSeriesForHazards = evaluatedTimeline.map((h) => ({
      timestamp: h.timestamp,
      pressureHpa: h.pressureHpa,
      tempC: h.consensus?.meanTempC ?? null,
      humidityPct: h.humidityPct,
      dewPointC: h.dewPointC,
      windMs: h.consensus?.meanWindMs ?? null
    }));

    const hazards = detectHiddenHazards({
      hourlyConsensusSeries: consensusSeriesForHazards,
      decodedMetar
    });

    const currentModels = ensembleData.timeline[0]?.slices || [];
    const modelAccuracyRanking = rankModelsAgainstMetar(currentModels, decodedMetar);

    const avgTrustScore = evaluatedTimeline.length
      ? Math.round(evaluatedTimeline.slice(0, 12).reduce((s, x) => s + x.trustScore, 0) / Math.min(12, evaluatedTimeline.length))
      : 0;

    res.json({
      station: { icao, ...stationInfo },
      cacheHit: ensembleRes.value.cached,
      metar: decodedMetar,
      metarWarning,
      overall12hTrustScore: avgTrustScore,
      modelAccuracyRanking,
      hazards,
      timeline: evaluatedTimeline
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 3. Feature 1 Endpoint: Death Stranding GPX Spatiotemporal Trail Simulator
app.post('/api/trail/simulate', upload.single('gpxFile'), async (req, res) => {
  try {
    const rawXml = req.file ? req.file.buffer.toString('utf8') : req.body?.gpxXml;
    if (!rawXml) {
      return res.status(400).json({ error: 'Provide either a multipart gpxFile upload or gpxXml string.' });
    }

    const departureIsoTime = req.body?.departureIsoTime || new Date().toISOString();
    const paceMultiplier = req.body?.paceMultiplier ? parseFloat(req.body.paceMultiplier) : 1.0;

    const parsedTrail = parseGpxXml(rawXml, { simplifyEpsilonM: 25, maxWaypoints: 45 });
    const startWp = parsedTrail.waypoints[0];

    const [ensembleRes, surfaceSegments] = await Promise.all([
      fetchEnsembleForecast(startWp.lat, startWp.lon),
      fetchTrailSurfaces(parsedTrail.waypoints)
    ]);

    const ensembleData = ensembleRes.data;
    const hourlyConsensus = ensembleData.timeline.map((slot) => {
      const ev = evaluateHourlyEnsemble(slot.slices);
      return {
        timestamp: slot.timestamp,
        tempC: ev.consensus?.meanTempC ?? 15,
        windMs: ev.consensus?.meanWindMs ?? 2,
        precipMm: ev.consensus?.meanPrecipMm ?? 0,
        conditionCategory: ev.consensus?.dominantCategory ?? 'CLEAR'
      };
    });

    const simulation = simulateTrailRoute({
      waypoints: parsedTrail.waypoints,
      departureIsoTime,
      hourlyForecasts: hourlyConsensus,
      baseElevationM: startWp.elevationM,
      precipLast48hMm: ensembleData.precipLast48hMm,
      surfaceSegments,
      paceMultiplier
    });

    res.json({
      trail: {
        name: parsedTrail.name,
        rawPointCount: parsedTrail.rawPointCount,
        simplifiedPointCount: parsedTrail.simplifiedPointCount,
        compressionRatioPct: parsedTrail.compressionRatioPct,
        metrics: parsedTrail.metrics
      },
      antecedentPrecip48hMm: ensembleData.precipLast48hMm,
      simulation
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
if (process.env.NODE_ENV !== 'test') {
  app.listen(PORT, () => {
    console.log(`[Weather Engineering Server] Running on http://localhost:${PORT}`);
  });
}

export default app;