// Accidents corporels de la circulation (STATS19, Department for Transport, géolocalisés, 2021-2025)
(() => {
  const SEVERITY_COLORS = { 1: '#d00000', 2: '#ff5a00', 3: '#ffb000' };
  const toggleBox = checkbox('show-accidents');
  const options = document.getElementById('accidents-options');
  const severitySelect = document.getElementById('accidents-severity');
  const usersSelect = document.getElementById('accidents-users');
  const yearSelect = document.getElementById('accidents-year');
  const summary = document.getElementById('accidents-summary');
  const legend = document.getElementById('accidents-legend');
  map.createPane('accidents').style.zIndex = 396;
  const renderer = L.canvas({ padding: 0.3, pane: 'accidents', tolerance: 4 });
  let points = null;
  let layer = null;

  const ready = getJson('accidents.json').then((json) => { points = json.points; return points; });

  function filtered() {
    const severity = Number(severitySelect.value);
    const users = Number(usersSelect.value);
    const year = Number(yearSelect.value);
    // p[5] : 0 = Inner London, 1 = Outer London (affichée seulement si la case est cochée)
    return points.filter((p) => (petiteCouronne || !p[5]) && (!year || p[2] === year) && p[3] <= severity && (!users || (p[4] & users)));
  }
  function fillYears() {
    const first = 2021;
    const last = 2025;
    const current = yearSelect.value || '0';
    yearSelect.innerHTML = `<option value="0">${t('accidentsAllYears')} (${first}-${last})</option>` + Array.from({ length: last - first + 1 }, (_, i) => `<option value="${last - i}">${last - i}</option>`).join('');
    yearSelect.value = current;
  }
  function refreshTexts() {
    const severityLabels = { 3: t('accidentsAll'), 2: t('accidentsSerious'), 1: t('accidentsFatal') };
    [...severitySelect.options].forEach((o) => { o.textContent = severityLabels[o.value]; });
    [...usersSelect.options].forEach((o) => { o.textContent = t(`accidentsUsers_${o.value}`); });
    fillYears();
    legend.innerHTML = [[3, 'accidentsLight'], [2, 'accidentsSeriousShort'], [1, 'accidentsFatalShort']]
      .map(([k, key]) => `<span class="dot-item"><i class="dot" style="background:${SEVERITY_COLORS[k]}"></i>${t(key)}</span>`).join('');
  }
  // Un cercle par lieu : les accidents au même point sont regroupés, la taille suit leur nombre et la couleur la gravité la plus forte
  const radius = (count, severity) => {
    const zoomFactor = Math.min(1, Math.max(0.4, (map.getZoom() - 9) / 5));
    return Math.min(16, 1.6 + 0.9 * Math.sqrt(count) + (severity === 1 ? 1 : 0)) * zoomFactor;
  };
  function group(list) {
    const places = new Map();
    list.forEach((p) => {
      const key = `${p[0]},${p[1]}`;
      const place = places.get(key) || { lat: p[1], lng: p[0], count: 0, severity: 3, serious: 0, fatal: 0 };
      place.count += 1;
      if (p[3] <= 2) place.serious += 1;
      if (p[3] === 1) place.fatal += 1;
      place.severity = Math.min(place.severity, p[3]);
      places.set(key, place);
    });
    return [...places.values()];
  }
  const tooltip = (g) => `${g.count} ${t(g.count > 1 ? 'accidentsPlural' : 'accidentsSingular')}${g.serious ? ` · ${g.serious} ${t(g.serious > 1 ? 'accidentsSeriousWord' : 'accidentsSeriousWord1')}` : ''}${g.fatal ? ` · ${g.fatal} ${t(g.fatal > 1 ? 'accidentsFatalWord' : 'accidentsFatalWord1')}` : ''}`;
  let places = [];
  let circles = [];
  const labels = L.layerGroup();
  function drawLabels() {
    labels.clearLayers();
    if (!layer) return;
    const zoom = map.getZoom();
    const minimum = zoom >= 16 ? 2 : zoom >= 15 ? 3 : zoom >= 14 ? 6 : zoom >= 13 ? 12 : 25;
    const bounds = map.getBounds().pad(0.1);
    circles.forEach((c) => {
      if (c.group.count >= minimum && bounds.contains(c.getLatLng())) {
        labels.addLayer(L.marker(c.getLatLng(), { pane: 'accidentLabels', interactive: false, icon: L.divIcon({ className: 'accident-count', html: `<span>${c.group.count}</span>`, iconSize: [30, 20] }) }));
      }
    });
  }
  map.createPane('accidentLabels').style.zIndex = 397;
  map.on('zoomend', () => { circles.forEach((c) => c.setRadius(radius(c.group.count, c.group.severity))); });
  map.on('zoomend moveend', drawLabels);
  function removePoints() { if (layer) { map.removeLayer(layer); layer = null; } labels.clearLayers(); map.removeLayer(labels); circles = []; }
  function render() {
    removePoints();
    options.hidden = !toggleBox.checked;
    if (!toggleBox.checked) return;
    ready.then(() => {
      if (!toggleBox.checked) return;
      const list = filtered();
      places = group(list);
      circles = places.map((g) => {
        const c = L.circleMarker([g.lat, g.lng], { renderer, radius: radius(g.count, g.severity), color: SEVERITY_COLORS[g.severity], fillColor: SEVERITY_COLORS[g.severity], fillOpacity: 0.8, weight: 1, opacity: 1 });
        c.group = g;
        c.bindTooltip(() => tooltip(g));
        return c;
      });
      layer = L.layerGroup(circles).addTo(map);
      labels.addTo(map);
      drawLabels();
      summary.textContent = `${number(list.length)} ${t('accidentsCount')} · ${number(places.length)} ${t('accidentsPlaces')}`;
      if (map.getZoom() < 11 && !selectedCommune) map.setView([51.5074, -0.1278], 12);
    }).catch(console.error);
  }
  // (pas de zones à forte concentration d'accidents publiées pour Londres)


  toggleBox.addEventListener('change', render);
  [severitySelect, usersSelect, yearSelect].forEach((el) => el.addEventListener('change', render));
  refreshTexts();
  onLanguage(refreshTexts);
  onTerritory(() => { if (toggleBox.checked) render(); });

  // Accidents dans un rayon donné autour d'un point (fenêtre d'adresse)
  window.accidentsApi = {
    near: async (latlng, radius = 100) => {
      await ready;
      const near = points.filter((p) => map.distance([p[1], p[0]], latlng) <= radius);
      return { total: near.length, serious: near.filter((p) => p[3] <= 2).length, fatal: near.filter((p) => p[3] === 1).length, radius, first: 2021, last: 2025 };
    },
  };
})();
