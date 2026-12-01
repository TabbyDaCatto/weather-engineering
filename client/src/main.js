import { checkServerHealth, fetchAviationRadar, simulateTrailUpload } from './api/weatherClient.js';
import { initTrailMap, renderSimulatedRouteOnMap } from './map/trailMapController.js';
import { renderAviationDashboard, renderTrailDashboard } from './ui/dashboardRenderer.js';

const PELORITANI_DEMO_GPX = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="AetherGuard Peloritani Telemetry">
  <trk>
    <name>Monte Dinnammare Ridge (Messina)</name>
    <trkseg>
      <trkpt lat="38.1465" lon="15.4580"><ele>320</ele></trkpt>
      <trkpt lat="38.1482" lon="15.4601"><ele>415</ele></trkpt>
      <trkpt lat="38.1500" lon="15.4622"><ele>510</ele></trkpt>
      <trkpt lat="38.1528" lon="15.4645"><ele>690</ele></trkpt>
      <trkpt lat="38.1555" lon="15.4662"><ele>895</ele></trkpt>
      <trkpt lat="38.1586" lon="15.4678"><ele>1127</ele></trkpt>
      <trkpt lat="38.1620" lon="15.4710"><ele>940</ele></trkpt>
      <trkpt lat="38.1665" lon="15.4755"><ele>710</ele></trkpt>
    </trkseg>
  </trk>
</gpx>`;

document.addEventListener('DOMContentLoaded', async () => {
  const statusBadge = document.getElementById('serverStatusBadge');
  const aviationView = document.getElementById('aviationView');
  const trailView = document.getElementById('trailView');
  const tabAviationBtn = document.getElementById('tabAviationBtn');
  const tabTrailBtn = document.getElementById('tabTrailBtn');

  // Set default departure timestamp to current UTC hour
  const departureInput = document.getElementById('departureInput');
  departureInput.value = new Date().toISOString().slice(0, 16);

  // Health check
  try {
    await checkServerHealth();
    statusBadge.textContent = 'Engine Online';
  } catch {
    statusBadge.textContent = 'Offline';
    statusBadge.style.borderColor = '#ff4d4d';
    statusBadge.style.color = '#ff4d4d';
  }

  // Tab Switching
  tabAviationBtn.addEventListener('click', () => {
    aviationView.style.display = 'block';
    trailView.style.display = 'none';
    tabAviationBtn.classList.add('active-tab');
    tabTrailBtn.classList.remove('active-tab');
  });

  tabTrailBtn.addEventListener('click', () => {
    aviationView.style.display = 'none';
    trailView.style.display = 'block';
    tabTrailBtn.classList.add('active-tab');
    tabAviationBtn.classList.remove('active-tab');
    initTrailMap();
  });

  // Feature 2: Aviation Radar Scan
  const runAviationScan = async () => {
    const customIcao = document.getElementById('customIcaoInput').value.trim().toUpperCase();
    const icao = customIcao.length === 4 ? customIcao : document.getElementById('icaoSelect').value;
    const btn = document.getElementById('scanRadarBtn');
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Scanning...';

    try {
      const data = await fetchAviationRadar(icao);
      renderAviationDashboard(data);
    } catch (err) {
      alert(`Radar Error: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.innerHTML = '<i class="fa-solid fa-radar"></i> Scan Telemetry & Models';
    }
  };

  document.getElementById('scanRadarBtn').addEventListener('click', runAviationScan);
  document.getElementById('icaoSelect').addEventListener('change', () => {
    document.getElementById('customIcaoInput').value = '';
    runAviationScan();
  });

  // Feature 1: Trail Simulation (Uploaded GPX or Peloritani Demo)
  const executeTrailSim = async (useDemo = false) => {
    const fileInput = document.getElementById('gpxFileInput');
    const file = !useDemo ? fileInput.files?.[0] : null;
    if (!useDemo && !file) {
      alert('Please select a .gpx file first, or click "Load Monte Dinnammare Demo".');
      return;
    }

    const departureIsoTime = new Date(departureInput.value || Date.now()).toISOString();
    const paceMultiplier = parseFloat(document.getElementById('paceSelect').value);

    const btn = useDemo ? document.getElementById('demoPeloritaniBtn') : document.getElementById('runTrailSimBtn');
    const origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Simulating...';

    try {
      const result = await simulateTrailUpload({
        file,
        gpxXml: useDemo ? PELORITANI_DEMO_GPX : null,
        departureIsoTime,
        paceMultiplier
      });
      renderTrailDashboard(result);
      renderSimulatedRouteOnMap(result.simulation.timeline);
    } catch (err) {
      alert(`Simulation Error: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  };

  document.getElementById('runTrailSimBtn').addEventListener('click', () => executeTrailSim(false));
  document.getElementById('demoPeloritaniBtn').addEventListener('click', () => executeTrailSim(true));

  // Initial scan on load for Catania (LICC)
  runAviationScan();
});