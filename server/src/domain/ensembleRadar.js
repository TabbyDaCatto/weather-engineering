/**
 * Multi-Model Ensemble Dispersion & Thermodynamic Nowcasting Engine.
 * Evaluates forecast trustworthiness across N weather models and detects
 * hidden mesoscale hazards (barometric drops, fog/ice dew point spread, METAR anomalies).
 */

function mean(values) {
  if (!values.length) return 0;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function stdDev(values) {
  if (values.length < 2) return 0;
  const avg = mean(values);
  const variance = values.reduce((acc, v) => acc + Math.pow(v - avg, 2), 0) / values.length;
  return Math.sqrt(variance);
}

/**
 * Magnus-Tetens formula to compute Dew Point (°C) from Temperature (°C) and Relative Humidity (%).
 */
export function calculateDewPoint(tempC, humidityPct) {
  if (tempC === null || tempC === undefined || humidityPct === null || humidityPct === undefined) {
    return null;
  }
  const clampedRh = Math.max(1, Math.min(100, humidityPct));
  const a = 17.625;
  const b = 243.04;
  const alpha = Math.log(clampedRh / 100) + (a * tempC) / (b + tempC);
  const dewPoint = (b * alpha) / (a - alpha);
  return Number(dewPoint.toFixed(2));
}

/**
 * Computes a 0-100% Trust Score for a single timestamp across N normalized model predictions.
 * Each entry in `modelSlices` has shape:
 * { modelName, tempC, windMs, precipMm, pressureHpa, humidityPct, conditionCategory }
 */
export function evaluateHourlyEnsemble(modelSlices) {
  const validSlices = (modelSlices || []).filter(Boolean);
  if (validSlices.length === 0) {
    return {
      modelCount: 0,
      trustScore: 0,
      trustLevel: 'UNAVAILABLE',
      dispersion: null,
      consensus: null
    };
  }

  // Degraded confidence penalty if fewer than 3 models responded
  const availabilityFactor = validSlices.length >= 4 ? 1.0 : validSlices.length === 3 ? 0.92 : 0.75;

  const temps = validSlices.map((m) => m.tempC).filter((v) => typeof v === 'number');
  const winds = validSlices.map((m) => m.windMs).filter((v) => typeof v === 'number');
  const precips = validSlices.map((m) => m.precipMm).filter((v) => typeof v === 'number');

  const tempSigma = stdDev(temps);
  const windSigma = stdDev(winds);
  const precipSigma = stdDev(precips);

  // Categorical agreement ratio (mode count / total models)
  const categoryCounts = {};
  for (const s of validSlices) {
    const cat = s.conditionCategory || 'UNKNOWN';
    categoryCounts[cat] = (categoryCounts[cat] || 0) + 1;
  }
  const maxCategoryAgreement = Math.max(...Object.values(categoryCounts));
  const categoricalRatio = maxCategoryAgreement / validSlices.length;

  // Normalize dispersion penalties against meteorological tolerance bounds:
  // Temp spread >= 4°C -> full penalty; Wind spread >= 6 m/s -> full penalty; Precip spread >= 5 mm -> full penalty
  const tempPenalty = Math.min(1, tempSigma / 4.0);
  const windPenalty = Math.min(1, windSigma / 6.0);
  const precipPenalty = Math.min(1, precipSigma / 5.0);
  const categoryPenalty = 1 - categoricalRatio;

  const weightedDisagreement =
    0.25 * tempPenalty +
    0.20 * windPenalty +
    0.30 * precipPenalty +
    0.25 * categoryPenalty;

  const rawConfidence = (1 - weightedDisagreement) * availabilityFactor * 100;
  const trustScore = Math.max(5, Math.min(100, Math.round(rawConfidence)));

  let trustLevel = 'HIGH';
  if (trustScore < 50) trustLevel = 'LOW';
  else if (trustScore < 75) trustLevel = 'MODERATE';

  return {
    modelCount: validSlices.length,
    trustScore,
    trustLevel,
    dispersion: {
      tempStdDevC: Number(tempSigma.toFixed(2)),
      windStdDevMs: Number(windSigma.toFixed(2)),
      precipStdDevMm: Number(precipSigma.toFixed(2)),
      categoricalAgreementPct: Math.round(categoricalRatio * 100)
    },
    consensus: {
      meanTempC: Number(mean(temps).toFixed(1)),
      meanWindMs: Number(mean(winds).toFixed(1)),
      meanPrecipMm: Number(mean(precips).toFixed(2)),
      dominantCategory: Object.entries(categoryCounts).sort((a, b) => b[1] - a[1])[0][0]
    }
  };
}

/**
 * Analyzes pressure tendencies (ΔP / 3h), Dew Point Spreads (T - Td),
 * and live METAR telemetry to surface hidden mesoscale hazards.
 */
export function detectHiddenHazards({ hourlyConsensusSeries = [], decodedMetar = null }) {
  const hazards = [];

  // 1. Barometric Tendency (ΔP over rolling 3-hour windows)
  for (let i = 3; i < hourlyConsensusSeries.length; i++) {
    const prev = hourlyConsensusSeries[i - 3];
    const curr = hourlyConsensusSeries[i];
    if (typeof prev?.pressureHpa === 'number' && typeof curr?.pressureHpa === 'number') {
      const deltaP = Number((curr.pressureHpa - prev.pressureHpa).toFixed(1));
      if (deltaP <= -3.0) {
        hazards.push({
          type: 'BAROMETRIC_DROP',
          severity: deltaP <= -5.0 ? 'HIGH' : 'MODERATE',
          timestamp: curr.timestamp || null,
          metricValue: deltaP,
          message: `Rapid pressure drop of ${deltaP} hPa over 3 hours indicates an approaching storm front or squall.`
        });
        break; // Report earliest imminent frontal drop
      }
    }
  }

  // 2. Thermodynamic Fog & Black Ice Detection (via Dew Point Spread)
  const checkThermoHazard = (tempC, dewPointC, windMs, sourceLabel, timestamp = null) => {
    if (tempC === null || dewPointC === null) return;
    const spread = Number((tempC - dewPointC).toFixed(1));
    if (spread <= 2.0) {
      if (tempC <= 2.0) {
        hazards.push({
          type: 'BLACK_ICE_FROST',
          severity: 'HIGH',
          source: sourceLabel,
          timestamp,
          metricValue: spread,
          message: `Near-freezing saturation (Temp ${tempC}°C, Dew Point ${dewPointC}°C): high risk of black ice and rime frost.`
        });
      } else if ((windMs ?? 0) <= 3.5) {
        hazards.push({
          type: 'DENSE_FOG_RISK',
          severity: 'MODERATE',
          source: sourceLabel,
          timestamp,
          metricValue: spread,
          message: `Dew point spread narrowed to ${spread}°C with light winds: high probability of dense radiation/coastal fog.`
        });
      }
    }
  };

  if (decodedMetar?.thermodynamics) {
    const { temperatureC, dewPointC } = decodedMetar.thermodynamics;
    checkThermoHazard(temperatureC, dewPointC, decodedMetar.wind?.speedMs, `METAR (${decodedMetar.station})`);

    // 3. Aviation Live Telemetry Hazards (Convective CB, Wind Shear, Severe Gusts)
    if (decodedMetar.hasConvectiveClouds || decodedMetar.weatherConditions?.some((w) => w.isConvective)) {
      hazards.push({
        type: 'CONVECTIVE_STORM_CELL',
        severity: 'HIGH',
        source: `METAR (${decodedMetar.station})`,
        message: 'Airport radar/observer reports active Cumulonimbus (CB) or thunderstorm activity in vicinity.'
      });
    }

    if (decodedMetar.wind?.hasDirectionalShear || (decodedMetar.wind?.gustKt ?? 0) >= 25) {
      hazards.push({
        type: 'WIND_SHEAR_GUSTS',
        severity: 'HIGH',
        source: `METAR (${decodedMetar.station})`,
        message: `Hazardous surface gusts (${decodedMetar.wind.gustKt ?? decodedMetar.wind.speedKt} kt) or directional wind shear detected.`
      });
    }
  }

  // Also scan the next 12 hours of forecast consensus for impending fog/ice
  for (const slot of hourlyConsensusSeries.slice(0, 12)) {
    const td = slot.dewPointC ?? calculateDewPoint(slot.tempC, slot.humidityPct);
    checkThermoHazard(slot.tempC, td, slot.windMs, 'Forecast Ensemble', slot.timestamp);
    if (hazards.some((h) => h.type === 'DENSE_FOG_RISK' || h.type === 'BLACK_ICE_FROST')) break;
  }

  return hazards;
}

/**
 * Benchmarks each weather model's current-hour prediction against live METAR ground truth.
 */
export function rankModelsAgainstMetar(currentModelSlices, decodedMetar) {
  if (!decodedMetar || decodedMetar.thermodynamics?.temperatureC === null) return [];

  const obsTemp = decodedMetar.thermodynamics.temperatureC;
  const obsWindMs = decodedMetar.wind?.speedMs;

  return currentModelSlices
    .map((m) => {
      const tempError = Math.abs(m.tempC - obsTemp);
      const windError = typeof obsWindMs === 'number' && typeof m.windMs === 'number'
        ? Math.abs(m.windMs - obsWindMs)
        : 0;
      // Composite error score (lower is better)
      const errorIndex = Number((tempError + 0.5 * windError).toFixed(2));
      return {
        modelName: m.modelName,
        tempErrorC: Number(tempError.toFixed(1)),
        windErrorMs: Number(windError.toFixed(1)),
        errorIndex
      };
    })
    .sort((a, b) => a.errorIndex - b.errorIndex);
}