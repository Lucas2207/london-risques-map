// Écoles (GIAS) et commerces alimentaires (OpenStreetMap, Food Standards Agency) : points, nombre par borough, ward ou LSOA.
// Données : scripts/build_ecoles.py et build_commerces.py, refaites chaque semaine (automatisation/maj-donnees.yml).
const AMENITIES = {
  schools: { file: 'ecoles.json', kinds: 'niveaux', field: 'niveau', title: 'schools', prefix: 'sch_',
    colors: ['#f59e0b', '#2563eb', '#7c3aed', '#0891b2', '#16a34a', '#db2777', '#111827'],
    ramp: ['#e0ecf8', '#c0d8f0', '#97c0e4', '#69a3d5', '#4183c0', '#2362a3', '#0d4080'] },
  shops: { file: 'commerces.json', kinds: 'genres', field: 'genre', title: 'shops', prefix: 'shop_',
    colors: ['#15803d', '#65a30d', '#b45309', '#b91c1c', '#0d9488', '#1d4ed8', '#7e22ce'],
    ramp: ['#e2f2dd', '#c4e5bb', '#9dd293', '#70ba6c', '#459c4c', '#247c36', '#0b5a24'] },
};
const amenityReady = Object.fromEntries(Object.entries(AMENITIES).map(([id, def]) => [id, getJson(def.file).then((json) => {
  const at = Object.fromEntries(json.champs.map((name, i) => [name, i]));
  def.kindList = json[def.kinds];
  def.updated = json.maj;
  def.points = json.points.map((row) => ({ row, lon: row[at.lon], lat: row[at.lat], kind: row[at[def.field]], get: (name) => row[at[name]],
    communes: json.boroughs[row[at.borough]], quartiers: json.wards[row[at.ward]], secteurs: json.lsoa[row[at.lsoa]] }));
  // Nombre par zone et par genre : { communes: { code: [n0, n1, …] }, quartiers: …, secteurs: … }
  def.counts = { communes: {}, quartiers: {}, secteurs: {} };
  def.points.forEach((p) => Object.entries(def.counts).forEach(([level, table]) => {
    if (!p[level]) return;
    table[p[level]] = table[p[level]] || def.kindList.map(() => 0);
    table[p[level]][p.kind] += 1;
  }));
  document.dispatchEvent(new Event('amenities-ready'));
  return def;
})]));
Object.values(amenityReady).forEach((p) => p.catch(console.error));

const amenityTotal = (counts) => counts.reduce((s, n) => s + n, 0);
// Nombre par genre dans une zone ; « ensembles » = territoire de référence (Inner London ou Grand Londres)
function amenityCounts(id, level, code) {
  const def = AMENITIES[id];
  if (!def.counts) return null;
  if (level === 'ensembles') {
    return refCommunes().reduce((sum, c) => sum.map((n, i) => n + (def.counts.communes[c.properties.NISCODE]?.[i] || 0)), def.kindList.map(() => 0));
  }
  return def.counts[level][code] || def.kindList.map(() => 0);
}
const amenityDetail = (id, counts) => counts.map((n, i) => [n, i]).filter(([n]) => n).sort((a, b) => b[0] - a[0])
  .map(([n, i]) => `${t(`${AMENITIES[id].prefix}${AMENITIES[id].kindList[i]}`).toLowerCase()} ${number(n)}`).join(', ');

// Fenêtre d'un ward : une ligne par famille
function amenityLinesHtml(code) {
  return Object.keys(AMENITIES).map((id) => {
    const counts = amenityCounts(id, 'quartiers', code);
    return counts ? `${t(AMENITIES[id].title)} : ${number(amenityTotal(counts))}${amenityTotal(counts) ? ` (${amenityDetail(id, counts)})` : ''}<br>` : '';
  }).join('');
}

// Fiche d'un borough : nombre par genre, pour 10 000 habitants, et tableau des wards
function amenitySectionHtml(p) {
  if (!population || !Object.values(AMENITIES).every((def) => def.counts)) return `<p class="note">${t('loading')}</p>`;
  const year = population.annees[population.annees.length - 1];
  const residents = getPopulation(p.NISCODE, year);
  const everyone = refCommunes().reduce((sum, c) => sum + getPopulation(c.properties.NISCODE, year), 0);
  const blocks = Object.keys(AMENITIES).map((id) => {
    const counts = amenityCounts(id, 'communes', p.NISCODE);
    const rate = (amenityTotal(counts) / residents) * 1e4;
    const ref = (amenityTotal(amenityCounts(id, 'ensembles')) / everyone) * 1e4;
    const rows = counts.map((n, i) => (n ? `<dt>${t(`${AMENITIES[id].prefix}${AMENITIES[id].kindList[i]}`)}</dt><dd>${number(n)}</dd>` : '')).join('');
    return `<p class="sub">${t(AMENITIES[id].title)} : ${number(amenityTotal(counts))}</p><dl class="facts">${rows}<dt>${t('per10k')}</dt><dd>${number(rate, 1)}<br>${vsRegion(rate, ref, 1)}</dd></dl>`;
  }).join('');
  const wards = (quartersData?.features || []).filter((f) => f.properties.arrondissement === p.NISCODE)
    .map(({ properties: q }) => [quarterName(q), amenityTotal(amenityCounts('schools', 'quartiers', q.code)), amenityTotal(amenityCounts('shops', 'quartiers', q.code))])
    .sort((a, b) => a[0].localeCompare(b[0], lang));
  return `${blocks}<table class="series wards"><tr><th>${t('ward')}</th><th>${t('schools')}</th><th>${t('shopsShort')}</th></tr>`
    + `${wards.map(([name, a, b]) => `<tr><td>${name}</td><td>${number(a)}</td><td>${number(b)}</td></tr>`).join('')}</table><p class="note">${t('schoolsNote')} ${t('shopsNote')}</p>`;
}

// Couche de points (écoles, commerces, ravitaillement) : renvoie draw(points, couleur, fiche) ; draw(null) l'éteint.
// Trop de points à l'écran (limit) : points fins dessinés d'un bloc, cliquables en zoomant.
map.createPane('amenityDots').style.zIndex = 398;
map.getPane('amenityDots').style.pointerEvents = 'none';
map.createPane('amenityPoints').style.zIndex = 398;
const amenityDots = L.canvas({ pane: 'amenityDots' });
// limit : nombre de points cliquables ; far : rayon aux petites échelles (zoom inférieur à 11)
function pointLayer({ limit = 900, far = 5 } = {}) {
  const group = L.layerGroup();
  let look = null;
  let markers = new Map();
  return (list, colorOf, popup) => {
    if (!list) { group.clearLayers().remove(); markers = new Map(); look = null; return; }
    const fine = list.length > limit;
    const radius = fine ? (map.getZoom() >= 12 ? 3 : 2) : map.getZoom() >= 14 ? 7 : map.getZoom() >= 11 ? 5 : far;
    if (look !== `${fine}|${radius}`) { group.clearLayers(); markers = new Map(); look = `${fine}|${radius}`; }
    // Points déjà affichés gardés tels quels : ouvrir une fiche recentre la carte, et tout redessiner fermerait la fiche
    const wanted = new Set(list);
    markers.forEach((marker, p) => { if (!wanted.has(p) && !(marker.getPopup() && marker.isPopupOpen())) { group.removeLayer(marker); markers.delete(p); } });
    list.forEach((p) => {
      if (markers.has(p)) return;
      const style = { color: '#fff', fillColor: colorOf(p), fillOpacity: 0.95, radius };
      markers.set(p, fine ? L.circleMarker([p.lat, p.lon], { ...style, renderer: amenityDots, pane: 'amenityDots', interactive: false, weight: 0.4 })
        : L.circleMarker([p.lat, p.lon], { ...style, pane: 'amenityPoints', weight: radius < 5 ? 0.8 : 1.2 }).bindPopup(() => popup(p), { maxWidth: 290 }));
      group.addLayer(markers.get(p));
    });
    group.addTo(map);
  };
}

let amenityLegend = () => '';
(() => {
  map.createPane('amenityAreas').style.zIndex = 394;
  const areas = {};
  const draws = Object.fromEntries(Object.keys(AMENITIES).map((id) => [id, pointLayer()]));
  const el = (id, name) => document.getElementById(`${id}-${name}`);
  const escape = (text) => String(text ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const kindsOn = (id) => (el(id, 'kind').value === 'all' ? null : Number(el(id, 'kind').value));
  const kindName = (id, i) => t(`${AMENITIES[id].prefix}${AMENITIES[id].kindList[i]}`);

  function popup(id, p) {
    const head = `<b>${escape(p.get('nom')) || kindName(id, p.kind)}</b><br>${kindName(id, p.kind)}`;
    if (id === 'schools') {
      const site = p.get('site');
      return `${head}${p.get('prive') ? ` · ${t('schoolPrivate')}` : ''}<br>${p.get('ages') ? `${t('schoolAges')} : ${p.get('ages').replace('-', ' – ')}<br>` : ''}`
        + `${p.get('eleves') ? `${t('schoolPupils')} : ${number(p.get('eleves'))}<br>` : ''}${escape(p.get('code_postal'))}<br>`
        + `${site ? `<a href="${escape(site)}" target="_blank" rel="noopener">${t('schoolSite')}</a> · ` : ''}`
        + `<a href="https://get-information-schools.service.gov.uk/Establishments/Establishment/Details/${p.get('urn')}" target="_blank" rel="noopener">${t('schoolSheet')}</a>`;
    }
    const ref = p.get('ref');
    return `${head}<br>${p.get('horaires') ? `${t('shopHours')} : ${escape(p.get('horaires'))}<br>` : ''}<small>${ref.startsWith('fsa/')
      ? `<a href="https://ratings.food.gov.uk/business/${ref.slice(4)}" target="_blank" rel="noopener">Food Standards Agency</a>`
      : `<a href="https://www.openstreetmap.org/${ref}" target="_blank" rel="noopener">OpenStreetMap</a>`}</small>`;
  }

  async function drawPoints(id) {
    const def = AMENITIES[id];
    if (!checkbox(`show-${id}`).checked) { draws[id](null); return; }
    await amenityReady[id];
    if (!checkbox(`show-${id}`).checked) return;
    const only = kindsOn(id);
    const bounds = map.getBounds().pad(0.05);
    const inside = new Set(communes.map((c) => c.properties.NISCODE));
    const list = def.points.filter((p) => (only === null || p.kind === only) && inside.has(p.communes) && bounds.contains([p.lat, p.lon]));
    draws[id](list, (p) => def.colors[p.kind], (p) => popup(id, p));
  }

  // Couleur par zone : nombre, nombre pour 10 000 habitants ou par km²
  async function drawAreas(id) {
    const def = AMENITIES[id];
    const clear = () => { (areas[id] || []).forEach((layer) => map.removeLayer(layer)); areas[id] = []; };
    clear();
    if (!checkbox(`count-${id}`).checked) return;
    const level = el(id, 'level').value;
    const metric = el(id, 'metric').value;
    await Promise.all([amenityReady[id], populationReady]);
    let features;
    if (level === 'communes') features = communes.map((c) => c.layer.feature);
    else { const data = level === 'quartiers' ? await quartersReady : await sectorsReady(); features = data.features.filter((f) => inTerritory(f.properties)); }
    if (!checkbox(`count-${id}`).checked || el(id, 'level').value !== level || el(id, 'metric').value !== metric) return;
    const only = kindsOn(id);
    const year = population.annees[population.annees.length - 1];
    const codeOf = (p) => (level === 'communes' ? p.NISCODE : p.code);
    const countOf = (p) => { const c = amenityCounts(id, level, codeOf(p)); return only === null ? amenityTotal(c) : c[only]; };
    const valueOf = (p) => {
      if (metric === 'count') return countOf(p);
      if (metric === 'km2') return countOf(p) / (level === 'communes' ? p.AREA / 1e6 : p.superficie);
      const residents = level === 'communes' ? getPopulation(p.NISCODE, year) : p.population;
      return residents >= 500 ? (countOf(p) / residents) * 1e4 : null; // trop peu d'habitants : taux sans signification
    };
    const nameOf = (p) => (level === 'communes' ? communeName(p) : level === 'quartiers' ? quarterName(p) : p.nom[lang] || p.nom.fr);
    const values = features.map((f) => valueOf(f.properties));
    const scale = classScale(values, def.ramp, { minStep: metric === 'count' ? 1 : 0, whole: metric === 'count' });
    const format = (v) => (v === null ? '—' : number(v, metric === 'count' ? 0 : 1));
    const what = only === null ? t(def.title) : kindName(id, only);
    clear();
    areas[id].push(L.geoJSON({ type: 'FeatureCollection', features }, { pane: 'amenityAreas', ...areaRenderer('amenityAreas', level),
      style: (f) => { const v = valueOf(f.properties); return { color: '#fff', weight: level === 'communes' ? 1 : 0.5, opacity: 0.6, fillOpacity: 0.75, fillColor: v === null ? '#d1d5db' : scale.colorOf(v) }; },
      onEachFeature: ({ properties: p }, layer) => layer.bindTooltip(() => {
        const counts = amenityCounts(id, level, codeOf(p));
        return `<b>${nameOf(p)}</b><br>${what} : ${number(countOf(p))}${metric === 'count' ? '' : ` · ${format(valueOf(p))} ${t(metric === 'km2' ? 'perKm2' : 'per10k').toLowerCase()}`}`
          + `${only === null && amenityTotal(counts) ? `<br><small>${counts.map((n, i) => (n ? `${kindName(id, i)} ${number(n)}` : '')).filter(Boolean).join('<br>')}</small>` : ''}`;
      }, { sticky: true }) }).addTo(map));
    if (level !== 'communes') areas[id].push(L.geoJSON(communesLayer.toGeoJSON(), { pane: 'amenityAreas', ...areaRenderer('amenityAreas', level), interactive: false, style: { color: '#111827', weight: 1.6, fill: false } }).addTo(map));
    mapLegend.setTheme(`${what}<br>${t(`hLevel_${level}`)}, ${t({ count: 'countWord', rate: 'per10k', km2: 'perKm2' }[metric]).toLowerCase()}${rangeHtml(values, format)}`, scale.classes());
  }

  Object.keys(AMENITIES).forEach((id) => {
    const fill = () => {
      const value = el(id, 'kind').value || 'all';
      el(id, 'kind').innerHTML = `<option value="all">${t(`${id}All`)}</option>${(AMENITIES[id].kindList || []).map((_, i) => `<option value="${i}">${kindName(id, i)}</option>`).join('')}`;
      el(id, 'kind').value = value;
      if (AMENITIES[id].updated) el(id, 'updated').textContent = `${t('updatedOn')} ${new Date(AMENITIES[id].updated).toLocaleDateString(LOCALES[lang], { year: 'numeric', month: 'long', day: 'numeric' })}. ${t('updatedWeekly')}`;
    };
    const show = () => {
      el(id, 'options').hidden = !checkbox(`show-${id}`).checked && !checkbox(`count-${id}`).checked;
      el(id, 'area-options').hidden = !checkbox(`count-${id}`).checked;
      mapLegend.refresh();
    };
    const points = () => drawPoints(id).catch(console.error);
    const colour = () => drawAreas(id).catch(console.error);
    checkbox(`show-${id}`).addEventListener('change', () => { show(); points(); });
    checkbox(`count-${id}`).addEventListener('change', () => { show(); if (!checkbox(`count-${id}`).checked) mapLegend.setTheme(); colour(); });
    el(id, 'kind').addEventListener('change', () => { points(); colour(); mapLegend.refresh(); });
    ['level', 'metric'].forEach((name) => el(id, name).addEventListener('change', colour));
    map.on('moveend', () => { if (checkbox(`show-${id}`).checked) points(); });
    onLanguage(() => { fill(); colour(); mapLegend.refresh(); });
    onTerritory(() => { points(); colour(); });
    amenityReady[id].then(() => { fill(); mapLegend.refresh(); });
  });

  amenityLegend = () => Object.entries(AMENITIES).filter(([id, def]) => checkbox(`show-${id}`)?.checked && def.kindList).map(([id, def]) => def.kindList
    .map((_, i) => (kindsOn(id) === null || kindsOn(id) === i ? `<div><i class="swatch dot" style="background:${def.colors[i]}"></i><span>${kindName(id, i)}</span></div>` : '')).join('')).join('');
})();
