/**
 * Deterministic Lexical Tokenizer & State-Machine Parser for ICAO METAR Telemetry.
 * Converts raw compressed aviation weather strings into canonical domain DTOs.
 */

const WEATHER_PHENOMENA = {
  TS: 'Thunderstorm',
  RA: 'Rain',
  DZ: 'Drizzle',
  SN: 'Snow',
  GR: 'Hail',
  GS: 'Small Hail',
  FG: 'Fog',
  BR: 'Mist',
  HZ: 'Haze',
  SQ: 'Squall',
  FC: 'Funnel Cloud',
  SH: 'Showers',
  FZ: 'Freezing',
  BC: 'Patches',
  VC: 'In Vicinity'
};

const CLOUD_COVERAGE = {
  FEW: { label: 'Few', oktas: 2 },
  SCT: { label: 'Scattered', oktas: 4 },
  BKN: { label: 'Broken', oktas: 6 },
  OVC: { label: 'Overcast', oktas: 8 },
  VV:  { label: 'Vertical Visibility (Obscured)', oktas: 8 }
};

function knotsToMs(knots) {
  return Number((knots * 0.514444).toFixed(2));
}

function parseSignedTemp(token) {
  if (!token || token.includes('/')) return null;
  const isNegative = token.startsWith('M');
  const numeric = parseInt(isNegative ? token.slice(1) : token, 10);
  if (Number.isNaN(numeric)) return null;
  return isNegative ? -numeric : numeric;
}

export function parseMetar(rawMetar) {
  if (typeof rawMetar !== 'string' || !rawMetar.trim()) {
    throw new Error('INVALID_METAR: Input must be a non-empty string');
  }

  // Normalize whitespace and strip remarks section (RMK) so sensor noise doesn't pollute tokens
  const cleaned = rawMetar.trim().toUpperCase().split(/\s+RMK\b/)[0];
  const tokens = cleaned.split(/\s+/);

  let cursor = 0;

  // Optional report type prefix (METAR or SPECI)
  let reportType = 'METAR';
  if (tokens[cursor] === 'METAR' || tokens[cursor] === 'SPECI') {
    reportType = tokens[cursor];
    cursor++;
  }

  // State 1: ICAO Station Identifier (4-letter code, e.g., LICC, LICR)
  const stationToken = tokens[cursor];
  if (!stationToken || !/^[A-Z]{4}$/.test(stationToken)) {
    throw new Error(`INVALID_METAR: Missing or malformed ICAO station identifier at token "${stationToken}"`);
  }
  const station = stationToken;
  cursor++;

  // State 2: Observation Timestamp (DDHHMMZ)
  let observationTimeUtc = null;
  if (tokens[cursor] && /^\d{6}Z$/.test(tokens[cursor])) {
    const t = tokens[cursor];
    observationTimeUtc = {
      day: parseInt(t.slice(0, 2), 10),
      hour: parseInt(t.slice(2, 4), 10),
      minute: parseInt(t.slice(4, 6), 10),
      raw: t
    };
    cursor++;
  }

  // State 3: Optional Report Modifier (AUTO / COR)
  let isAutomated = false;
  if (tokens[cursor] === 'AUTO' || tokens[cursor] === 'COR') {
    isAutomated = tokens[cursor] === 'AUTO';
    cursor++;
  }

  // State 4: Surface Wind Vector + Optional Gusts + Directional Shear
  const wind = {
    directionDeg: null,
    isVariable: false,
    speedKt: null,
    speedMs: null,
    gustKt: null,
    gustMs: null,
    variableRangeDeg: null,
    hasDirectionalShear: false
  };

  if (tokens[cursor] && /^(VRB|\d{3}|\/{3})(\d{2,3}|\/{2,3})(G(\d{2,3}))?(KT|MPS)$/.test(tokens[cursor])) {
    const match = tokens[cursor].match(/^(VRB|\d{3}|\/{3})(\d{2,3}|\/{2,3})(?:G(\d{2,3}))?(KT|MPS)$/);
    const [, dirRaw, spdRaw, gustRaw, unit] = match;
    const toKt = (val) => (unit === 'MPS' ? Math.round(val * 1.94384) : val);

    if (dirRaw === 'VRB') {
      wind.isVariable = true;
    } else if (dirRaw !== '///') {
      wind.directionDeg = parseInt(dirRaw, 10);
    }

    if (!spdRaw.includes('/')) {
      wind.speedKt = toKt(parseInt(spdRaw, 10));
      wind.speedMs = knotsToMs(wind.speedKt);
    }

    if (gustRaw) {
      wind.gustKt = toKt(parseInt(gustRaw, 10));
      wind.gustMs = knotsToMs(wind.gustKt);
    }
    cursor++;
  }

  // Optional Wind Direction Variability (e.g., 210V270 -> 60 deg directional shear)
  if (tokens[cursor] && /^\d{3}V\d{3}$/.test(tokens[cursor])) {
    const [fromStr, toStr] = tokens[cursor].split('V');
    const fromDeg = parseInt(fromStr, 10);
    const toDeg = parseInt(toStr, 10);
    const spread = (toDeg - fromDeg + 360) % 360;
    wind.variableRangeDeg = [fromDeg, toDeg];
    wind.hasDirectionalShear = spread >= 60 && (wind.speedKt ?? 0) >= 10;
    cursor++;
  }

  // State 5: Prevailing Visibility or CAVOK
  const visibility = {
    meters: null,
    isCavok: false,
    isRestricted: false
  };

  if (tokens[cursor] === 'CAVOK') {
    visibility.meters = 10000;
    visibility.isCavok = true;
    cursor++;
  } else if (tokens[cursor] && /^\d{4}$/.test(tokens[cursor])) {
    const vis = parseInt(tokens[cursor], 10);
    visibility.meters = vis === 9999 ? 10000 : vis;
    visibility.isRestricted = visibility.meters < 5000;
    cursor++;
  } else if (tokens[cursor] === '////') {
    cursor++;
  }

  // Skip Runway Visual Range (RVR) tokens if present (e.g., R26/0800N)
  while (tokens[cursor] && /^R\d{2}[LCR]?\/\d{4}/.test(tokens[cursor])) {
    cursor++;
  }

  // State 6: Present Weather Phenomena (0 to N tokens, e.g., -TSRA, +FG, VCSH)
  const weatherConditions = [];
  const wxRegex = /^(\+|-|VC)?(MI|PR|BC|DR|BL|SH|TS|FZ)?(DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PO|SQ|FC|SS|DS)+$/;

  while (tokens[cursor] && wxRegex.test(tokens[cursor])) {
    const wxToken = tokens[cursor];
    let intensity = 'Moderate';
    let body = wxToken;

    if (body.startsWith('+')) {
      intensity = 'Heavy';
      body = body.slice(1);
    } else if (body.startsWith('-')) {
      intensity = 'Light';
      body = body.slice(1);
    } else if (body.startsWith('VC')) {
      intensity = 'Vicinity';
      body = body.slice(2);
    }

    const decodedParts = [];
    for (let i = 0; i < body.length; i += 2) {
      const code = body.slice(i, i + 2);
      decodedParts.push(WEATHER_PHENOMENA[code] || code);
    }

    weatherConditions.push({
      raw: wxToken,
      intensity,
      description: decodedParts.join(' '),
      isConvective: body.includes('TS') || body.includes('SQ')
    });
    cursor++;
  }

  // State 7: Cloud Layers (FEW025, BKN040CB, OVC012, NSC, NCD, CLR, SKC)
  const clouds = [];
  let hasConvectiveClouds = false;
  let ceilingFt = null;

  while (tokens[cursor]) {
    const tok = tokens[cursor];
    if (/^(NSC|NCD|CLR|SKC|\/{6})$/.test(tok)) {
      cursor++;
      break;
    }
    const cloudMatch = tok.match(/^(FEW|SCT|BKN|OVC|VV)(\d{3}|\/{3})(CB|TCU)?$/);
    if (!cloudMatch) break;

    const [, coverCode, altHundreds, convectiveType] = cloudMatch;
    const altitudeFt = altHundreds.includes('/') ? null : parseInt(altHundreds, 10) * 100;
    const isConvective = Boolean(convectiveType);

    if (isConvective) hasConvectiveClouds = true;
    if ((coverCode === 'BKN' || coverCode === 'OVC' || coverCode === 'VV') && altitudeFt !== null) {
      if (ceilingFt === null || altitudeFt < ceilingFt) {
        ceilingFt = altitudeFt;
      }
    }

    clouds.push({
      coverage: CLOUD_COVERAGE[coverCode].label,
      oktas: CLOUD_COVERAGE[coverCode].oktas,
      altitudeFt,
      convectiveType: convectiveType || null
    });
    cursor++;
  }

  // State 8: Temperature / Dew Point (e.g., 18/09 or M02/M05)
  let temperatureC = null;
  let dewPointC = null;
  let dewPointSpreadC = null;

  if (tokens[cursor] && /^(M?\d{2}|\/{2})\/(M?\d{2}|\/{2})$/.test(tokens[cursor])) {
    const [tempRaw, dewRaw] = tokens[cursor].split('/');
    temperatureC = parseSignedTemp(tempRaw);
    dewPointC = parseSignedTemp(dewRaw);
    if (temperatureC !== null && dewPointC !== null) {
      dewPointSpreadC = Number((temperatureC - dewPointC).toFixed(1));
    }
    cursor++;
  }

  // State 9: Altimeter / QNH Sea-Level Pressure (Q1012 in hPa or A2992 in inHg)
  let pressureHpa = null;
  while (tokens[cursor]) {
    const tok = tokens[cursor];
    if (/^Q\d{4}$/.test(tok)) {
      pressureHpa = parseInt(tok.slice(1), 10);
      break;
    }
    if (/^A\d{4}$/.test(tok)) {
      const inHg = parseInt(tok.slice(1), 10) / 100;
      pressureHpa = Math.round(inHg * 33.8639);
      break;
    }
    cursor++;
  }

  return {
    station,
    reportType,
    isAutomated,
    observationTimeUtc,
    wind,
    visibility,
    weatherConditions,
    clouds,
    ceilingFt,
    hasConvectiveClouds,
    thermodynamics: {
      temperatureC,
      dewPointC,
      dewPointSpreadC
    },
    pressureHpa,
    raw: rawMetar.trim()
  };
}