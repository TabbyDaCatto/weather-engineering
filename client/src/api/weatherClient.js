/**
 * HTTP Client Adapter communicating exclusively with the AetherGuard Express API.
 */
export async function checkServerHealth() {
  const res = await fetch('/api/health');
  if (!res.ok) throw new Error('Server unreachable');
  return res.json();
}

export async function fetchAviationRadar(icao) {
  const res = await fetch(`/api/aviation/radar?icao=${encodeURIComponent(icao)}`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export async function simulateTrailUpload({ file, gpxXml, departureIsoTime, paceMultiplier }) {
  if (file) {
    const formData = new FormData();
    formData.append('gpxFile', file);
    formData.append('departureIsoTime', departureIsoTime);
    formData.append('paceMultiplier', String(paceMultiplier));

    const res = await fetch('/api/trail/simulate', {
      method: 'POST',
      body: formData
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  const res = await fetch('/api/trail/simulate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ gpxXml, departureIsoTime, paceMultiplier })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}