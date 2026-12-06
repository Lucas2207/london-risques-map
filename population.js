// Couche population : population et densité par borough (ONS, estimations de mi-année 2018-2025), par ward ou par LSOA (mi-2025)
// getPopulation(code, annee) sert aussi au taux de criminalité par habitant : pour une année sans population publiée,
// on prend la plus récente qui la précède.
let population;
let sectorsData;
const sectorsReady = () => (sectorsData ? Promise.resolve(sectorsData) : getJson('secteurs.geojson').then((json) => { sectorsData = json; return json; }));
const populationReady = getJson('population.json').then((json) => { population = json; return json; });
const getPopulation = (ins, year) => {
  const years = population.annees;
  const usable = years.filter((y) => y <= year);
  const chosen = usable.length ? usable[usable.length - 1] : years[0];
  return population.communes[ins][years.indexOf(chosen)];
};
let popLayer;

(() => {
  const COLORS = ['#eff3ff', '#bdd7e7', '#6baed6', '#3182bd', '#08519c'];
  // Les 704 wards permettent un découpage plus fin que les 33 boroughs
  const QUARTER_COLORS = ['#f1f6fc', '#d3e3f3', '#a9cce5', '#7fb2d8', '#4f93c8', '#2b6cae', '#0b3d7a'];
  const toggleBox = checkbox('show-pop');
  const options = document.getElementById('pop-options');
  const metricSelect = document.getElementById('pop-metric');
  const yearSelect = document.getElementById('pop-year');
  const levelSelect = document.getElementById('pop-level');
  const NO_DATA = '#d1d5db';
  let quarters; // couche des quartiers, créée à la première demande
  // Les quartiers passent au-dessus des communes, dont le contour est redessiné par-dessus
  map.createPane('quarters').style.zIndex = 395;
  const outlinePane = map.createPane('outlines');
  outlinePane.style.zIndex = 396;
  outlinePane.style.pointerEvents = 'none';
  let outlines;

  const format = (v) => number(Math.round(v));
  const density = (p, year) => getPopulation(p.NISCODE, year) / (p.AREA / 1e6);
  const value = (p, year) => (metricSelect.value === 'density' ? density(p, year) : getPopulation(p.NISCODE, year));

  function breaks() {
    const all = communes.flatMap((c) => population.annees.map((y) => value(c.properties, y))).sort((a, b) => a - b);
    return [0.2, 0.4, 0.6, 0.8].map((q) => all[Math.floor(q * (all.length - 1))]);
  }

  const colorFor = (v, limits, colors = COLORS) => colors[limits.filter((limit) => v > limit).length];

  function showLegend(title, limits, colors = COLORS) {
    const bounds = [0, ...limits];
    mapLegend.setTheme(title, colors.map((color, i) => [color,
      i === colors.length - 1 ? `${t('moreThan')} ${format(bounds[i])}` : `${i ? number(Math.round(bounds[i]) + 1) : 0} – ${format(bounds[i + 1])}`]));
  }

  // Commune choisie : les quartiers qui débordent sont découpés à ses limites (clip-path sur le calque, recalculé au zoom)
  function applyClip() {
    const pane = map.getPane('quarters');
    const commune = communes.find((c) => c.properties.NISCODE === selectedCommune);
    if (!pane) return;
    if (!commune || !quarters || levelSelect.value === 'secteurs' || !map.hasLayer(quarters)) { pane.style.clipPath = ''; return; }
    const { geometry } = commune.layer.feature;
    const polygons = geometry.type === 'MultiPolygon' ? geometry.coordinates : [geometry.coordinates];
    const path = polygons.flat().map((ring) => `M${ring.map(([lon, lat]) => { const point = map.latLngToLayerPoint([lat, lon]); return `${point.x.toFixed(1)} ${point.y.toFixed(1)}`; }).join(' L')}Z`).join(' ');
    pane.style.clipPath = `path(evenodd, '${path}')`;
  }
  map.on('zoomend viewreset', applyClip);

  function removeQuarters() {
    const pane = map.getPane('quarters');
    if (pane) pane.style.clipPath = '';
    if (quarters) map.removeLayer(quarters);
    if (outlines) map.removeLayer(outlines);
  }

  // Wards (704) ou LSOA (4 990), population mi-2025 : même rendu, 7 classes
  async function renderQuarters() {
    const sectors = levelSelect.value === 'secteurs';
    const data = sectors ? await sectorsReady() : await quartersReady.then(() => quartersData);
    // L'utilisateur a pu changer d'avis pendant le chargement
    if (!toggleBox.checked || levelSelect.value !== (sectors ? 'secteurs' : 'quartiers')) return;
    removeQuarters();
    const field = metricSelect.value === 'density' ? 'densite' : 'population';
    // Seuils calculés sur le territoire choisi (Inner London ou Grand Londres)
    const all = data.features.filter((f) => inTerritory(f.properties)).map((f) => f.properties[field]).filter((v) => v !== null).sort((a, b) => a - b);
    const limits = Array.from({ length: QUARTER_COLORS.length - 1 }, (_, i) => all[Math.floor(((i + 1) / QUARTER_COLORS.length) * (all.length - 1))]);
    const spill = !sectors && selectedCommune ? quartersOverlapping(selectedCommune) : new Set();
    quarters = L.geoJSON(data, {
      pane: 'quarters',
      // Commune choisie : seuls ses quartiers sont affichés
      filter: (f) => inTerritory(f.properties) && (!selectedCommune || (sectors ? f.properties.commune === selectedCommune : spill.has(f.properties.code))),
      style: (f) => ({
        color: '#fff', weight: 0.8, fillOpacity: 0.8,
        fillColor: f.properties[field] === null ? NO_DATA : colorFor(f.properties[field], limits, QUARTER_COLORS),
      }),
      interactive: sectors,
      onEachFeature: (f, layer) => {
        if (!sectors) return;
        const q = f.properties;
        layer.bindTooltip(`<b>${q.nom[lang] || q.nom.fr}</b><br>${number(q.population)} ${t('residents').toLowerCase()}${q.densite === null ? '' : `<br>${number(Math.round(q.densite))} ${t('unitKm2Short')}`}`, { sticky: true });
      },
    }).addTo(map);
    outlines = outlines || L.geoJSON(communesLayer.toGeoJSON(), {
      pane: 'outlines', interactive: false, style: { color: '#111827', weight: 1.8, fill: false },
    });
    outlines.addTo(map);
    applyClip();
    showLegend(`${field === 'densite' ? t('density') : t('population')} ${t(sectors ? 'perSector' : 'perQuarter')}, ${QUARTER_YEAR}${spill.size && [...spill].some((c) => communeOfQuarter(quartersData.features.find((f) => f.properties.code === c).properties) !== selectedCommune) ? `<br>${t('quartersSpill')}` : ''}`, limits, QUARTER_COLORS);
  }

  function render() {
    const byQuarter = levelSelect.value !== 'communes';
    options.hidden = !toggleBox.checked;
    yearSelect.hidden = byQuarter;
    const note = document.getElementById('pop-note');
    note.hidden = !byQuarter;
    note.dataset.i18n = levelSelect.value === 'secteurs' ? 'sectorNote' : 'quarterNote';
    note.textContent = t(note.dataset.i18n);
    removeQuarters();
    if (toggleBox.checked && byQuarter && communesLayer) {
      if (checkbox('show-crime').checked) checkbox('show-crime').click();
      styleFor = () => COMMUNE_STYLE;
      map.closePopup();
      renderQuarters().catch(console.error);
    } else if (toggleBox.checked && population && communesLayer) {
      // Une seule couche colore les communes à la fois
      if (checkbox('show-crime').checked) checkbox('show-crime').click();
      const limits = breaks();
      const year = Number(yearSelect.value);
      styleFor = (feature) => ({
        ...COMMUNE_STYLE,
        fillOpacity: 0.72,
        fillColor: colorFor(value(feature.properties, year), limits),
      });
      showLegend(`${metricSelect.value === 'density' ? t('density') : t('population')}, ${year}`, limits);
      if (!checkbox('show-communes').checked) checkbox('show-communes').click();
    } else {
      styleFor = () => COMMUNE_STYLE;
      if (!checkbox('show-crime').checked) mapLegend.setTheme();
    }
    refreshCommunes();
  }

  populationReady.then(() => {
    [...population.annees].reverse().forEach((year) => yearSelect.add(new Option(year, year)));
    toggleBox.disabled = false;
  }).catch(console.error);

  [toggleBox, levelSelect, metricSelect, yearSelect].forEach((el) => el.addEventListener('change', render));
  onLanguage(() => { if (toggleBox.checked) render(); });
  onSelection(() => { if (toggleBox.checked && levelSelect.value !== 'communes') render(); });
  // Contour des communes redessiné (petite couronne ajoutée ou retirée), seuils recalculés
  onTerritory(() => { outlines = null; if (toggleBox.checked) render(); });

  // Utilisé par la fiche de commune
  popLayer = {
    quartersShown: () => toggleBox.checked && levelSelect.value !== 'communes',
    showQuarters(on, level = 'quartiers') {
      levelSelect.value = level;
      toggleBox.checked = on;
      toggleBox.dispatchEvent(new Event('change'));
    },
  };
})();
