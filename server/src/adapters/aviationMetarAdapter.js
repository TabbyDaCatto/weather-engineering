import { getOrFetch } from '../infra/ttlCache.js';
import { parseMetar } from '../parsers/metarLexer.js';

const STATION_COORDS = {
  LICC: { name: 'Catania Fontanarossa', lat: 37.4668, lon: 15.0664 },
  LICR: { name: 'Reggio Calabria Tito Minniti', lat: 38.0712, lon: 15.6516 },
  LICJ: { name: 'Palermo Falcone-Borsellino', lat: 38.1760, lon: 13.0910 },
  LICT: { name: 'Trapani Birgi', lat: 37.9114, lon: 12.4880 },
  LIRF: { name: 'Roma Fiumicino', lat: 41.8003, lon: 12.2389 }
};

export function getStationMetadata(icaoCode) {
  const code = String(icaoCode || 'LICC').trim().toUpperCase();
  return STATION_COORDS[code] || { name: `ICAO ${code}`, lat: 38.1938, lon: 15.5540 };
}

/**
 * Fetches live raw METAR telemetry from AviationWeather.gov and decodes it via metarLexer.
 */
export async function fetchDecodedMetar(icaoCode = 'LICC') {
  const code = String(icaoCode || 'LICC').trim().toUpperCase();
  if (!/^[A-Z]{4}$/.test(code)) {
    throw new Error(`INVALID_ICAO: "${code}" must be a 4-letter airport code`);
  }

  return getOrFetch(`metar:${code}`, 300, async () => {
    const url = `https://aviationweather.gov/api/data/metar?ids=${code}&format=raw`;
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) {
      throw new Error(`METAR_UPSTREAM_HTTP_${response.status}`);
    }
    const rawText = (await response.text()).trim();
    if (!rawText) {
      throw new Error(`NO_METAR_AVAILABLE: No active telemetry returned for ${code}`);
    }
    const firstLine = rawText.split(/\r?\n/)[0];
    return {
      stationInfo: getStationMetadata(code),
      decoded: parseMetar(firstLine)
    };
  });
}