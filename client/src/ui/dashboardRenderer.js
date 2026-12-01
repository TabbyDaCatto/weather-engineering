/**
 * DOM View Renderer for Aviation Radar & Trail Simulator panels.
 */

export function renderHazardsBanner(hazards = []) {
  const alertBox = document.getElementById('alertBox');
  const alertMessage = document.getElementById('alertMessage');

  if (!hazards.length) {
    alertBox.style.display = 'none';
    return;
  }

  alertBox.style.display = 'block';
  alertMessage.innerHTML = hazards
    .map((h) => `<div><strong>[${h.type}]</strong> ${h.message}</div>`)
    .join('');
}

export function renderAviationDashboard(data) {
  renderHazardsBanner(data.hazards || []);

  document.getElementById('rawMetarText').textContent =
    data.metar?.raw || `No live METAR (${data.metarWarning || 'Unavailable'})`;

  const scoreEl = document.getElementById('overallTrustScore');
  scoreEl.textContent = `${data.overall12hTrustScore}%`;
  scoreEl.style.color =
    data.overall12hTrustScore >= 75 ? '#7dff9b' : data.overall12hTrustScore >= 50 ? '#ffd85c' : '#ff4d4d';

  if (data.metar) {
    const m = data.metar;
    const gustTxt = m.wind.gustKt ? ` G${m.wind.gustKt}kt` : '';
    const shearTxt = m.wind.hasDirectionalShear ? ' [SHEAR!]' : '';
    document.getElementById('metarWind').textContent =
      m.wind.speedKt !== null ? `${m.wind.directionDeg ?? 'VRB'}° @ ${m.wind.speedKt}kt${gustTxt}${shearTxt}` : 'Sensor Missing';

    const t = m.thermodynamics;
    document.getElementById('metarThermo').textContent =
      t.temperatureC !== null ? `${t.temperatureC}°C / ${t.dewPointC}°C (Δ ${t.dewPointSpreadC}°C)` : '--';

    document.getElementById('metarPressure').textContent =
      m.pressureHpa ? `${m.pressureHpa} hPa` : '--';

    const ceilTxt = m.ceilingFt ? `Ceil ${m.ceilingFt}ft` : 'No Ceiling';
    document.getElementById('metarVisClouds').textContent =
      `${m.visibility.meters ?? '--'}m • ${ceilTxt}`;
  }

  // Model Accuracy Ranking
  const rankingContainer = document.getElementById('modelRankingList');
  if (!data.modelAccuracyRanking || data.modelAccuracyRanking.length === 0) {
    rankingContainer.innerHTML = '<p style="opacity:0.75;">Live METAR observation required to rank model accuracy.</p>';
  } else {
    rankingContainer.innerHTML = data.modelAccuracyRanking
      .map(
        (r, idx) => `
        <div class="ranking-item">
          <div style="font-weight:600; color:#ffd85c;">#${idx + 1} ${r.modelName}</div>
          <div style="font-size:0.82rem; margin-top:4px;">
            Temp Error: <b>${r.tempErrorC}°C</b> • Wind Error: <b>${r.windErrorMs} m/s</b>
          </div>
          <div style="font-size:0.78rem; opacity:0.8;">Composite Error Index: ${r.errorIndex}</div>
        </div>`
      )
      .join('');
  }

  // Hourly Ensemble Cards
  const cardsContainer = document.getElementById('ensembleTimelineCards');
  cardsContainer.innerHTML = (data.timeline || [])
    .slice(0, 18)
    .map((slot) => {
      const hourStr = new Date(slot.timestamp).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'UTC'
      });
      const badgeColor =
        slot.trustLevel === 'HIGH' ? '#7dff9b' : slot.trustLevel === 'MODERATE' ? '#ffd85c' : '#ff4d4d';

      return `
        <div class="forecast-card">
          <div style="display:flex; justify-content:space-between; font-size:0.82rem; margin-bottom:6px;">
            <span>${hourStr} UTC</span>
            <strong style="color:${badgeColor};">${slot.trustScore}%</strong>
          </div>
          <div style="font-size:1.15rem; font-weight:600;">${slot.consensus?.meanTempC ?? '--'}°C</div>
          <div style="font-size:0.8rem; opacity:0.85;">${slot.consensus?.dominantCategory ?? '--'} • ${slot.consensus?.meanWindMs ?? 0} m/s</div>
          <div style="font-size:0.75rem; color:#ccc; margin-top:6px;">
            σT: ${slot.dispersion?.tempStdDevC ?? 0}°C • Agree: ${slot.dispersion?.categoricalAgreementPct ?? 0}%
          </div>
        </div>`;
    })
    .join('');
}

export function renderTrailDashboard(payload) {
  const { trail, antecedentPrecip48hMm, simulation } = payload;
  const s = simulation.summary;

  document.getElementById('trailCompression').textContent =
    `${trail.rawPointCount} → ${trail.simplifiedPointCount} pts (-${trail.compressionRatioPct}%)`;

  document.getElementById('trailDuration').textContent =
    `${s.totalDistanceKm} km • ${s.estimatedDurationMinutes} min`;

  document.getElementById('trailMinTemp').textContent =
    `${s.minApparentTempC}°C (Peak ${trail.metrics.maxElevationM}m)`;

  document.getElementById('trailSlipRisk').textContent =
    `${s.maxSlipRiskScore}/100 (${antecedentPrecip48hMm} mm/48h)`;

  // Surface dynamic hazards in global banner if high-risk segments exist
  if (s.highHazardSegments > 0) {
    renderHazardsBanner([
      {
        type: 'TRAIL_TIMEFALL_HAZARD',
        message: `${s.highHazardSegments} segment(s) along "${trail.name}" exceed critical mud/ice slip or wind-chill thresholds.`
      }
    ]);
  } else {
    renderHazardsBanner([]);
  }

  const timelineContainer = document.getElementById('trailTimelineCards');
  timelineContainer.innerHTML = simulation.timeline
    .map((pt) => {
      const eta = new Date(pt.etaIso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
      const borderCol =
        pt.segmentAlert === 'HIGH_HAZARD' ? '#ff4d4d' : pt.segmentAlert === 'CAUTION' ? '#ffd85c' : '#28a745';

      return `
        <div class="forecast-card" style="border-left: 4px solid ${borderCol};">
          <div style="font-size:0.8rem; color:#ffd85c;">WP #${pt.waypointIndex + 1} • ${eta} UTC</div>
          <div style="font-size:1.05rem; font-weight:600; margin:3px 0;">${pt.elevationM}m (${pt.slopePct}%)</div>
          <div style="font-size:0.82rem;">Temp: <b>${pt.microclimate.ambientTempC}°C</b> (Feels ${pt.microclimate.apparentTempC}°C)</div>
          <div style="font-size:0.8rem; opacity:0.85;">Speed: ${pt.toblerSpeedKmh} km/h</div>
          <div style="font-size:0.76rem; color:#ccc; margin-top:5px;">
            ${pt.terrainHazard.surfaceTag.toUpperCase()} • Slip ${pt.terrainHazard.slipRiskScore}/100
          </div>
        </div>`;
    })
    .join('');
}