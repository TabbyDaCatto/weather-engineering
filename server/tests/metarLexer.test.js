import { parseMetar } from '../src/parsers/metarLexer.js';

describe('Aviation METAR Lexical Tokenizer (metarLexer.js)', () => {
  test('parses a standard Catania (LICC) METAR with gusts and QNH pressure', () => {
    const raw = 'LICC 270820Z 24015G28KT 9999 FEW025 18/09 Q1012';
    const result = parseMetar(raw);

    expect(result.station).toBe('LICC');
    expect(result.observationTimeUtc).toEqual({ day: 27, hour: 8, minute: 20, raw: '270820Z' });
    expect(result.wind.directionDeg).toBe(240);
    expect(result.wind.speedKt).toBe(15);
    expect(result.wind.gustKt).toBe(28);
    expect(result.visibility.meters).toBe(10000);
    expect(result.clouds).toHaveLength(1);
    expect(result.clouds[0]).toEqual({
      coverage: 'Few',
      oktas: 2,
      altitudeFt: 2500,
      convectiveType: null
    });
    expect(result.thermodynamics).toEqual({
      temperatureC: 18,
      dewPointC: 9,
      dewPointSpreadC: 9
    });
    expect(result.pressureHpa).toBe(1012);
  });

  test('detects severe thunderstorm, convective CB clouds, and directional wind shear', () => {
    const raw = 'SPECI LICR 141545Z 21018G34KT 180V260 1200 +TSRA BKN015CB OVC040 16/15 Q0998 RMK AO2';
    const result = parseMetar(raw);

    expect(result.reportType).toBe('SPECI');
    expect(result.wind.hasDirectionalShear).toBe(true);
    expect(result.wind.variableRangeDeg).toEqual([180, 260]);
    expect(result.visibility.isRestricted).toBe(true);
    expect(result.weatherConditions[0]).toEqual({
      raw: '+TSRA',
      intensity: 'Heavy',
      description: 'Thunderstorm Rain',
      isConvective: true
    });
    expect(result.hasConvectiveClouds).toBe(true);
    expect(result.ceilingFt).toBe(1500);
    expect(result.thermodynamics.dewPointSpreadC).toBe(1);
    expect(result.pressureHpa).toBe(998);
  });

  test('handles negative temperatures (M prefix), CAVOK, and automated sensor dropouts (////)', () => {
    const raw = 'LIMC 050350Z AUTO VRB03KT CAVOK M02/M04 Q1024';
    const result = parseMetar(raw);

    expect(result.isAutomated).toBe(true);
    expect(result.wind.isVariable).toBe(true);
    expect(result.visibility.isCavok).toBe(true);
    expect(result.thermodynamics).toEqual({
      temperatureC: -2,
      dewPointC: -4,
      dewPointSpreadC: 2
    });
  });

  test('gracefully survives missing automated sensor fields without throwing', () => {
    const raw = 'LICC 270900Z AUTO //////KT //// ///////// Q1015';
    const result = parseMetar(raw);

    expect(result.wind.speedKt).toBeNull();
    expect(result.visibility.meters).toBeNull();
    expect(result.thermodynamics.temperatureC).toBeNull();
    expect(result.pressureHpa).toBe(1015);
  });

  test('throws descriptive error on empty or corrupted ICAO header', () => {
    expect(() => parseMetar('')).toThrow('INVALID_METAR');
    expect(() => parseMetar('1234 270820Z 00000KT')).toThrow('INVALID_METAR');
  });
});
