import {
  calculateDewPoint,
  evaluateHourlyEnsemble,
  detectHiddenHazards,
  rankModelsAgainstMetar
} from '../src/domain/ensembleRadar.js';
import { parseMetar } from '../src/parsers/metarLexer.js';

describe('Multi-Model Ensemble & Nowcasting Radar (ensembleRadar.js)', () => {
  test('computes accurate Magnus-Tetens dew point across temperature/humidity regimes', () => {
    expect(calculateDewPoint(20, 100)).toBeCloseTo(20.0, 1);
    expect(calculateDewPoint(20, 50)).toBeCloseTo(9.3, 1);
    expect(calculateDewPoint(null, 50)).toBeNull();
  });

  test('assigns HIGH trust score (>= 90%) when all 4 weather models strongly agree', () => {
    const models = [
      { modelName: 'OpenWeatherMap', tempC: 22.0, windMs: 3.1, precipMm: 0, conditionCategory: 'CLEAR' },
      { modelName: 'ECMWF', tempC: 22.3, windMs: 3.0, precipMm: 0, conditionCategory: 'CLEAR' },
      { modelName: 'ICON', tempC: 21.8, windMs: 3.4, precipMm: 0, conditionCategory: 'CLEAR' },
      { modelName: 'GFS', tempC: 22.1, windMs: 3.2, precipMm: 0, conditionCategory: 'CLEAR' }
    ];

    const result = evaluateHourlyEnsemble(models);
    expect(result.trustScore).toBeGreaterThanOrEqual(90);
    expect(result.trustLevel).toBe('HIGH');
    expect(result.dispersion.categoricalAgreementPct).toBe(100);
  });

  test('assigns LOW trust score (< 50%) when models diverge between Storm and Clear', () => {
    const models = [
      { modelName: 'OpenWeatherMap', tempC: 24.0, windMs: 2.0, precipMm: 0.0, conditionCategory: 'CLEAR' },
      { modelName: 'ECMWF', tempC: 16.5, windMs: 12.5, precipMm: 9.2, conditionCategory: 'STORM' },
      { modelName: 'ICON', tempC: 17.0, windMs: 11.0, precipMm: 7.5, conditionCategory: 'STORM' },
      { modelName: 'GFS', tempC: 23.5, windMs: 3.0, precipMm: 0.2, conditionCategory: 'CLEAR' }
    ];

    const result = evaluateHourlyEnsemble(models);
    expect(result.trustScore).toBeLessThan(50);
    expect(result.trustLevel).toBe('LOW');
    expect(result.dispersion.tempStdDevC).toBeGreaterThan(3.0);
  });

  test('detects rapid 3-hour barometric drop, convective CB cells, and directional wind shear', () => {
    const metar = parseMetar('LICC 270820Z 22016G29KT 200V270 3000 -TSRA BKN018CB 14/13 Q1004');
    const timeline = [
      { timestamp: '10:00', pressureHpa: 1014, tempC: 15, humidityPct: 80, windMs: 4 },
      { timestamp: '11:00', pressureHpa: 1012.5, tempC: 14.5, humidityPct: 85, windMs: 5 },
      { timestamp: '12:00', pressureHpa: 1011.0, tempC: 14.0, humidityPct: 90, windMs: 6 },
      { timestamp: '13:00', pressureHpa: 1009.5, tempC: 13.5, humidityPct: 95, windMs: 8 }
    ];

    const hazards = detectHiddenHazards({ hourlyConsensusSeries: timeline, decodedMetar: metar });
    const types = hazards.map((h) => h.type);

    expect(types).toContain('BAROMETRIC_DROP');
    expect(types).toContain('CONVECTIVE_STORM_CELL');
    expect(types).toContain('WIND_SHEAR_GUSTS');
  });

  test('detects dense radiation fog in calm saturated air and black ice near freezing', () => {
    const calmFogMetar = parseMetar('LICR 060450Z 04003KT 0800 FG OVC003 11/10 Q1021');
    const fogHazards = detectHiddenHazards({ decodedMetar: calmFogMetar });
    expect(fogHazards.map((h) => h.type)).toContain('DENSE_FOG_RISK');

    const iceTimeline = [
      { timestamp: '03:00', pressureHpa: 1020, tempC: 1.0, humidityPct: 96, windMs: 1.5 }
    ];
    const iceHazards = detectHiddenHazards({ hourlyConsensusSeries: iceTimeline });
    expect(iceHazards.map((h) => h.type)).toContain('BLACK_ICE_FROST');
  });

  test('ranks models by lowest real-time error against live METAR observation', () => {
    const metar = parseMetar('LICC 270820Z 24010KT 9999 FEW025 18/09 Q1012');
    const models = [
      { modelName: 'GFS', tempC: 21.5, windMs: 9.0 },
      { modelName: 'ECMWF', tempC: 18.2, windMs: 5.0 },
      { modelName: 'OpenWeatherMap', tempC: 19.5, windMs: 6.5 }
    ];

    const ranking = rankModelsAgainstMetar(models, metar);
    expect(ranking[0].modelName).toBe('ECMWF');
    expect(ranking[2].modelName).toBe('GFS');
  });
});