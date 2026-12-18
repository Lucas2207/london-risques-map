// Axes majeurs autour de Londres (routes, voies ferrées, aérodromes civils et militaires) : voies d'évacuation et d'acheminement possibles.
// Données : scripts/build_axes.py. Repère, pas un plan officiel d'évacuation.
let axesLegend = () => '';
(() => {
  const BOXES = { road: 'axes-road', rail: 'axes-rail', air: 'axes-air' };
  const AROUND = L.latLngBounds([50.75, -1.6], [52.35, 1.4]);
  const CENTRE = L.latLng(51.5074, -0.1278);
  const STYLE = { autoroute: { color: '#1d4ed8', weight: 4 }, nationale: { color: '#15803d', weight: 2.4 }, rail: { color: '#7c2d12', weight: 2.6, dashArray: '7 4' } };
  // Axes dont la destination est écrite sur la carte, à une soixantaine de kilomètres du centre
  const SIGNED = ['M1', 'A1(M)', 'M11', 'A12', 'A13', 'M2', 'M20', 'A21', 'M23', 'A3', 'M3', 'M4', 'M40'];
  map.createPane('axes').style.zIndex = 397;
  const groups = {};
  const signs = L.layerGroup();
  let fitted = false;

  function drawSigns(features) {
    signs.clearLayers();
    if (!checkbox(BOXES.road).checked || map.getZoom() > 11.5) { signs.remove(); return; }
    SIGNED.forEach((ref) => {
      const points = features.filter((f) => f.properties.ref === ref).flatMap((f) => (f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates)).flat();
      if (!points.length) return;
      const target = 62000;
      const [lon, lat] = points.reduce((best, p) => (Math.abs(CENTRE.distanceTo([p[1], p[0]]) - target) < Math.abs(CENTRE.distanceTo([best[1], best[0]]) - target) ? p : best));
      const places = features.find((f) => f.properties.ref === ref && f.properties.vers).properties.vers.split(', ');
      const short = places.length > 2 ? [places[0], places[places.length - 1]] : places;
      L.marker([lat, lon], { interactive: false, keyboard: false, zIndexOffset: 1000, icon: L.divIcon({ className: 'axis-sign', iconSize: null, html: `<span><b>${ref}</b> ${short.join(' · ')}</span>` }) }).addTo(signs);
    });
    signs.addTo(map);
  }

  const build = {
    async road() {
      const data = await getJson('transport/axes_routes.geojson');
      map.on('zoomend', () => drawSigns(data.features));
      checkbox(BOXES.road).addEventListener('change', () => drawSigns(data.features));
      drawSigns(data.features);
      return L.geoJSON([...data.features].sort((a, b) => b.properties.kind.localeCompare(a.properties.kind)), { pane: 'axes',
        style: ({ properties: p }) => ({ ...STYLE[p.kind], opacity: 0.85 }),
        onEachFeature: ({ properties: p }, layer) => layer.bindTooltip(() => `<b>${p.ref}</b>${p.vers ? ` → ${p.vers}` : ''}`, { sticky: true })
          .bindPopup(() => `<b>${p.ref}</b><br>${t(`axis_${p.kind}`)}${p.vers ? `<br>${t('axisTo')} : ${p.vers}` : ''}`) });
    },
    async rail() {
      const data = await getJson('transport/axes_rail.geojson');
      return L.geoJSON(data.features, { pane: 'axes', style: ({ properties: p }) => ({ ...STYLE.rail, opacity: p.nom ? 0.9 : 0.45, weight: p.nom ? 2.8 : 1.6 }),
        onEachFeature: ({ properties: p }, layer) => layer.bindTooltip(() => (p.nom ? `<b>${p.nom}</b> → ${p.vers}` : t('axisOtherRail')), { sticky: true })
          .bindPopup(() => (p.nom ? `<b>${p.nom}</b><br>${t('axisFrom')} : ${p.gares}<br>${t('axisTo')} : ${p.vers}` : t('axisOtherRail'))) });
    },
    async air() {
      const data = await getJson('transport/axes_air.geojson');
      const look = { civil: ['civil', 28], militaire: ['militaire', 25], 'aérodrome': ['aerodrome', 16] };
      return L.layerGroup(data.features.map(({ geometry, properties: p }) => {
        const [cls, size] = look[p.type];
        return L.marker([geometry.coordinates[1], geometry.coordinates[0]], { title: p.noms[lang], zIndexOffset: 400,
          icon: L.divIcon({ className: `hub airport ${cls}`, iconSize: [size, size], html: '<span>✈︎</span>' }) })
          .bindPopup(() => `<b>${p.noms[lang]}</b>${p.icao ? ` (${p.icao})` : ''}<br>${t({ civil: 'airport', militaire: 'militaryAirport', 'aérodrome': 'aerodrome' }[p.type])}`
            + `${p.dessert ? `<br>${t(`air_${p.dessert}`)}` : ''}${p.piste_m ? `<br>${t('runway')} : ${number(p.piste_m)} m${p.surface ? ` (${t(`surface_${p.surface}`)})` : ''}` : ''}`);
      }));
    },
  };

  Object.entries(BOXES).forEach(([key, id]) => checkbox(id).addEventListener('change', async () => {
    const on = () => checkbox(id).checked;
    try {
      if (on() && !groups[key]) groups[key] = build[key]();
      const layer = groups[key] && await groups[key];
      if (layer) { if (on()) layer.addTo(map); else map.removeLayer(layer); }
    } catch (error) { groups[key] = null; console.error(error); }
    if (on() && !fitted && !selectedCommune) { fitted = true; map.fitBounds(AROUND, framing()); }
    riskApi.updateMask();
    mapLegend.refresh();
  }));

  axesLegend = () => {
    const on = (key) => checkbox(BOXES[key])?.checked;
    const line = (style, label) => `<div><i class="swatch line" style="background:${style.color}"></i><span>${label}</span></div>`;
    const plane = (color, label) => `<div><i class="swatch dot" style="background:${color}"></i><span>✈︎ ${t(label)}</span></div>`;
    return (on('road') ? line(STYLE.autoroute, t('axis_autoroute')) + line(STYLE.nationale, t('axis_nationale')) : '')
      + (on('rail') ? line(STYLE.rail, t('axesRail')) : '') + (on('air') ? plane('#b3261e', 'airport') + plane('#5b6236', 'militaryAirport') + plane('#c26a1b', 'aerodrome') : '');
  };
})();
