import { getOrFetch } from '../infra/ttlCache.js';

function mapWmoCodeToCategory(code) {
  if (code === 0 || code === 1) return 'CLEAR';
  if (code === 2 || code === 3) return 'CLOUDY';
  if (code === 45 || code === 48) return 'FOG';
  if (code >= 95) return 'STORM';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'SNOW';
  if (code >= 51) return 'RAIN';
  return 'CLOUDY';
}

function mapOwmIdToCategory(id) {
  if (id >= 200 && id < 300) return 'STORM';
  if (id >= 300 && id < 600) return 'RAIN';
  if (id >= 600 && id < 700) return 'SNOW';
  if (id >= 700 && id < 800) return 'FOG';
  if (id === 800) return 'CLEAR';
  return 'CLOUDY';
}

/**
 * Fetches hourly forecasts from Open-Meteo (ECMWF, ICON, GFS) and optional OpenWeatherMap,
 * normalizing all responses into a unified hourly matrix + 48h antecedent rain total.
 */
export async function fetchEnsembleForecast(lat, lon) {
  const roundedLat = Number(lat).toFixed(3);
  const roundedLon = Number(lon).toFixed(3);
  const cacheKey = `ensemble:${roundedLat}:${roundedLon}`;

  return getOrFetch(cacheKey, 900, async () => {
    const omUrl =
      `https://api.open-meteo.com/v1/forecast?latitude=${roundedLat}&longitude=${roundedLon}` +
      `&hourly=temperature_2m,relative_humidity_2m,precipitation,surface_pressure,wind_speed_10m,weather_code` +
      `&models=ecmwf_ifs025,icon_seamless,gfs_seamless&past_days=2&forecast_days=3&wind_speed_unit=ms&timezone=UTC`;

    const requests = [fetch(omUrl).then((r) => {
      if (!r.ok) throw new Error(`Open-Meteo HTTP ${r.status}`);
      return r.json();
    })];

    const owmKey = process.env.OPENWEATHER_API_KEY;
    if (owmKey && owmKey !== 'your_openweathermap_key_here') {
      const owmUrl = `https://api.openweathermap.org/data/2.5/forecast?lat=${roundedLat}&lon=${roundedLon}&units=metric&appid=${owmKey}`;
      requests.push(fetch(owmUrl).then((r) => (r.ok ? r.json() : null)));
    }

    const [omResult, owmResult] = await Promise.allSettled(requests);
    if (omResult.status !== 'fulfilled' || !omResult.value?.hourly) {
      throw new Error('ENSEMBLE_UPSTREAM_FAILED: Unable to retrieve Open-Meteo multi-model data');
    }

    const hourly = omResult.value.hourly;
    const times = hourly.time || [];

    // Find current UTC hour index (past_days=2 means first 48 hours are historical)
    const nowIsoHour = new Date().toISOString().slice(0, 13) + ':00';
    let startIndex = times.findIndex((t) => t >= nowIsoHour);
    if (startIndex < 0) startIndex = Math.min(48, Math.max(0, times.length - 24));

    // Calculate 48-hour antecedent precipitation from ECMWF/ICON historical window
    let precipLast48hMm = 0;
    const histStart = Math.max(0, startIndex - 48);
    const histPrecipArr = hourly.precipitation_ecmwf_ifs025 || hourly.precipitation_icon_seamless || [];
    for (let i = histStart; i < startIndex; i++) {
      precipLast48hMm += Number(histPrecipArr[i] || 0);
    }

    // Build optional OWM lookup map (3-hourly intervals matched to nearest UTC hour)
    const owmByHour = new Map();
    if (owmResult?.status === 'fulfilled' && Array.isArray(owmResult.value?.list)) {
      for (const item of owmResult.value.list) {
        const iso = new Date(item.dt * 1000).toISOString().slice(0, 13) + ':00';
        owmByHour.set(iso, {
          modelName: 'OpenWeatherMap',
          tempC: item.main?.temp ?? null,
          windMs: item.wind?.speed ?? null,
          precipMm: (item.rain?.['3h'] || 0) / 3,
          pressureHpa: item.main?.pressure ?? null,
          humidityPct: item.main?.humidity ?? null,
          conditionCategory: mapOwmIdToCategory(item.weather?.[0]?.id || 800)
        });
      }
    }

    const modelConfigs = [
      { key: 'ecmwf_ifs025', label: 'ECMWF' },
      { key: 'icon_seamless', label: 'ICON' },
      { key: 'gfs_seamless', label: 'GFS' }
    ];

    const timeline = [];
    const endIndex = Math.min(times.length, startIndex + 36);

    for (let i = startIndex; i < endIndex; i++) {
      const timestamp = `${times[i]}:00Z`;
      const hourKey = times[i];
      const slices = [];

      for (const cfg of modelConfigs) {
        const temp = hourly[`temperature_2m_${cfg.key}`]?.[i];
        if (typeof temp === 'number') {
          slices.push({
            modelName: cfg.label,
            tempC: temp,
            windMs: hourly[`wind_speed_10m_${cfg.key}`]?.[i] ?? null,
            precipMm: hourly[`precipitation_${cfg.key}`]?.[i] ?? 0,
            pressureHpa: hourly[`surface_pressure_${cfg.key}`]?.[i] ?? null,
            humidityPct: hourly[`relative_humidity_2m_${cfg.key}`]?.[i] ?? null,
            conditionCategory: mapWmoCodeToCategory(hourly[`weather_code_${cfg.key}`]?.[i] ?? 1)
          });
        }
      }

      if (owmByHour.has(hourKey)) {
        slices.push(owmByHour.get(hourKey));
      }

      timeline.push({ timestamp, slices });
    }

    return {
      latitude: Number(roundedLat),
      longitude: Number(roundedLon),
      precipLast48hMm: Number(precipLast48hMm.toFixed(1)),
      timeline
    };
  });
}