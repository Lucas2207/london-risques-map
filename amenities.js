// Écoles (GIAS), commerces alimentaires (OpenStreetMap, Food Standards Agency), ambassades et consulats (FCDO), hôpitaux (CQC, NHS England) : points, nombre par borough, ward ou LSOA.
// Données : scripts/build_ecoles.py, build_commerces.py et build_lieux_utiles.py, refaites chaque semaine (automatisation/maj-donnees.yml).
const lieuxUtilesReady = getJson('lieux_utiles.json'); // partagé avec places.js (fiches, recherche par nom)
// range : genres du fichier gardés [premier, dernier exclu] ; own : rubrique à part dans la fiche d'un borough et le comparateur ;
// per : habitants du taux (0 : pas de taux) ; shape : forme des points, une par rubrique (la couleur dit le genre ; rond par défaut) ;
// steps : bornes fixes des classes, pour des lieux absents de la plupart des zones (celles-ci restent sans couleur)
const AMENITIES = {
  schools: { file: 'ecoles.json', kinds: 'niveaux', field: 'niveau', title: 'schools', prefix: 'sch_',
    colors: ['#f59e0b', '#2563eb', '#7c3aed', '#0891b2', '#16a34a', '#db2777', '#111827'],
    ramp: ['#e0ecf8', '#c0d8f0', '#97c0e4', '#69a3d5', '#4183c0', '#2362a3', '#0d4080'] },
  shops: { shape: 'square', file: 'commerces.json', kinds: 'genres', field: 'genre', title: 'shops', prefix: 'shop_',
    colors: ['#15803d', '#65a30d', '#b45309', '#b91c1c', '#0d9488', '#1d4ed8', '#7e22ce'],
    ramp: ['#e2f2dd', '#c4e5bb', '#9dd293', '#70ba6c', '#459c4c', '#247c36', '#0b5a24'] },
  embassies: { shape: 'triangle', file: 'lieux_utiles.json', source: lieuxUtilesReady, range: [0, 2], own: true, per: 0, note: () => t('embassiesNote'), kinds: 'genres', field: 'genre', title: 'placeEmbassies', prefix: 'place_',
    colors: ['#1e40af', '#38bdf8'], steps: { count: [1, 2, 3, 6, 11, 21, 51], km2: [0, 1, 5, 10, 20, 50, 100] },
    ramp: ['#fdebd3', '#fdd3a2', '#fdb06a', '#f98a3c', '#ec6a1e', '#cf4a0a', '#a52f05'] },
  hospitals: { shape: 'cross', file: 'lieux_utiles.json', source: lieuxUtilesReady, range: [2, 6], own: true, per: 1e5, note: () => placesApi.hospitalsNote(), kinds: 'genres', field: 'genre', title: 'placeHospitals', prefix: 'place_',
    colors: ['#dc2626', '#f97316', '#9333ea', '#a16207'], steps: { count: [1, 2, 3, 4, 6, 11], rate: [0, 0.5, 1, 2, 5, 10, 20, 50, 100, 200], km2: [0, 0.1, 0.5, 1, 5, 10, 20] },
    ramp: ['#d9f3ef', '#b3e5de', '#82d1c8', '#4fb8ae', '#2ea39a', '#168a82', '#066b66'] },
};
const GROUPED_AMENITIES = Object.keys(AMENITIES).filter((id) => !AMENITIES[id].own);
const amenityReady = Object.fromEntries(Object.entries(AMENITIES).map(([id, def]) => [id, (def.source || getJson(def.file)).then((json) => {
  const at = Object.fromEntries(json.champs.map((name, i) => [name, i]));
  const [first, end] = def.range || [0, json[def.kinds].length];
  def.kindList = json[def.kinds].slice(first, end);
  def.shown = new Set(def.kindList.keys()); // genres choisis : points et nombre par zone
  def.updated = json.maj;
  def.points = json.points.filter((row) => row[at[def.field]] >= first && row[at[def.field]] < end).map((row) => ({ row, lon: row[at.lon], lat: row[at.lat], kind: row[at[def.field]] - first, get: (name) => row[at[name]],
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
const lowerFirst = (text) => (/^\p{Lu}\p{Lu}/u.test(text) ? text : text[0].toLowerCase() + text.slice(1)); // « NHS hospital » garde son sigle
const amenityDetail = (id, counts) => counts.map((n, i) => [n, i]).filter(([n]) => n).sort((a, b) => b[0] - a[0])
  .map(([n, i]) => `${lowerFirst(t(`${AMENITIES[id].prefix}${AMENITIES[id].kindList[i]}`))} ${number(n)}`).join(', ');

// Fenêtre d'un ward : une ligne par famille
function amenityLinesHtml(code) {
  return Object.keys(AMENITIES).map((id) => {
    const counts = amenityCounts(id, 'quartiers', code);
    return counts ? `${t(AMENITIES[id].title)} : ${number(amenityTotal(counts))}${amenityTotal(counts) ? ` (${amenityDetail(id, counts)})` : ''}<br>` : '';
  }).join('');
}

// Fiche d'un borough : nombre par genre, pour 10 000 habitants, et tableau des wards
function amenitySectionHtml(p) {
  if (!population || !GROUPED_AMENITIES.every((id) => AMENITIES[id].counts)) return `<p class="note">${t('loading')}</p>`;
  const year = population.annees[population.annees.length - 1];
  const residents = getPopulation(p.NISCODE, year);
  const everyone = refCommunes().reduce((sum, c) => sum + getPopulation(c.properties.NISCODE, year), 0);
  const blocks = GROUPED_AMENITIES.map((id) => {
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

// Fiche d'un borough : ambassades et consulats, ou hôpitaux, par genre, et wards qui en ont
function ownSectionHtml(id, p) {
  const def = AMENITIES[id];
  if (!def.counts || !population) return `<p class="note">${t('loading')}</p>`;
  const counts = amenityCounts(id, 'communes', p.NISCODE);
  const total = amenityTotal(counts);
  const year = population.annees[population.annees.length - 1];
  const rate = (total / getPopulation(p.NISCODE, year)) * def.per;
  const ref = (amenityTotal(amenityCounts(id, 'ensembles')) / refCommunes().reduce((sum, c) => sum + getPopulation(c.properties.NISCODE, year), 0)) * def.per;
  const wards = (quartersData?.features || []).filter((f) => f.properties.arrondissement === p.NISCODE)
    .map(({ properties: q }) => [quarterName(q), amenityTotal(amenityCounts(id, 'quartiers', q.code))])
    .filter(([, n]) => n).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], lang));
  return `<dl class="facts"><dt><b>${t(`${id}All`)}</b></dt><dd>${number(total)}</dd>${counts.map((n, i) => `<dt>${t(`place_${def.kindList[i]}`)}</dt><dd>${number(n)}</dd>`).join('')}`
    + `${def.per ? `<dt>${t('per100k')}</dt><dd>${number(rate, 1)}<br>${vsRegion(rate, ref, 1)}</dd>` : ''}<dt>${t('perKm2')}</dt><dd>${number(total / (p.AREA / 1e6), 2)}</dd></dl>`
    + `${wards.length ? `<table class="series wards"><tr><th>${t('ward')}</th><th>${t('countWord')}</th></tr>${wards.map(([name, n]) => `<tr><td>${name}</td><td>${number(n)}</td></tr>`).join('')}</table>` : ''}<p class="note">${def.note()}</p>`;
}

// Classes à bornes fixes (steps) ; seules les classes atteintes par une zone restent, les zones à zéro n'ont pas de couleur
function stepScale(values, steps, palette, whole) {
  const found = values.filter((v) => v);
  const most = Math.max(0, ...found);
  const least = Math.min(...found);
  const from = steps.filter((s, i) => s <= most && !(steps[i + 1] <= least));
  const colors = from.map((_, i) => palette[from.length > 1 ? Math.round((i * (palette.length - 1)) / (from.length - 1)) : Math.floor(palette.length / 2)]);
  const label = (s, i) => {
    const next = from[i + 1];
    if (next === undefined) return whole && s === most ? number(s) : `≥ ${number(s, 2)}`;
    if (whole) return s === next - 1 ? number(s) : `${number(s)} – ${number(next - 1)}`;
    return s ? `${number(s, 2)} – ${number(next, 2)}` : `< ${number(next, 2)}`;
  };
  return { colorOf: (v) => (v ? colors[Math.max(0, from.filter((s) => v >= s).length - 1)] : null), classes: () => (most ? from.map((s, i) => [colors[i], label(s, i)]) : []) };
}

// Formes des points, à surface à peu près égale à celle du rond de même rayon (le losange est pris par les postes électriques)
const POINT_SHAPES = {
  square: [[-0.89, -0.89], [0.89, -0.89], [0.89, 0.89], [-0.89, 0.89]],
  triangle: [[0, -1.45], [1.3, 0.8], [-1.3, 0.8]],
  cross: [[-0.45, -1.15], [0.45, -1.15], [0.45, -0.45], [1.15, -0.45], [1.15, 0.45], [0.45, 0.45], [0.45, 1.15], [-0.45, 1.15], [-0.45, 0.45], [-1.15, 0.45], [-1.15, -0.45], [-0.45, -0.45]],
};
const ShapeMarker = L.CircleMarker.extend({
  _updatePath() {
    const shape = POINT_SHAPES[this.options.shape];
    if (!shape) { L.CircleMarker.prototype._updatePath.call(this); return; }
    const { x, y } = this._point;
    const corners = shape.map(([dx, dy]) => [x + dx * this._radius, y + dy * this._radius]);
    if (this._renderer instanceof L.Canvas) {
      if (!this._renderer._drawing || this._empty()) return;
      const ctx = this._renderer._ctx;
      ctx.beginPath();
      corners.forEach(([cx, cy], i) => (i ? ctx.lineTo(cx, cy) : ctx.moveTo(cx, cy)));
      ctx.closePath();
      this._renderer._fillStroke(ctx, this);
    } else this._renderer._setPath(this, this._empty() ? 'M0 0' : `M${corners.map((c) => c.join(' ')).join('L')}Z`);
  },
});
// Même forme, pour la légende et les boutons
const shapeIcon = (shape, color) => `<svg class="shape-icon" viewBox="-10 -10 20 20" aria-hidden="true">${POINT_SHAPES[shape]
  ? `<polygon points="${POINT_SHAPES[shape].map(([x, y]) => `${x * 6.3},${y * 6.3}`).join(' ')}" fill="${color}"/>` : `<circle r="6.3" fill="${color}"/>`}</svg>`;

// Couche de points (écoles, commerces, ravitaillement) : renvoie draw(points, couleur, fiche) ; draw(null) l'éteint.
// Trop de points à l'écran (limit) : points fins dessinés d'un bloc, cliquables en zoomant.
map.createPane('amenityDots').style.zIndex = 398;
map.getPane('amenityDots').style.pointerEvents = 'none';
map.createPane('amenityPoints').style.zIndex = 398;
const amenityDots = L.canvas({ pane: 'amenityDots' });
// limit : nombre de points cliquables ; far : rayon aux petites échelles (zoom inférieur à 11)
function pointLayer({ limit = 900, far = 5, shape } = {}) {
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
      const style = { color: '#fff', fillColor: colorOf(p), fillOpacity: 0.95, radius, shape };
      markers.set(p, fine ? new ShapeMarker([p.lat, p.lon], { ...style, renderer: amenityDots, pane: 'amenityDots', interactive: false, weight: 0.4 })
        : new ShapeMarker([p.lat, p.lon], { ...style, pane: 'amenityPoints', weight: radius < 5 ? 0.8 : 1.2 }).bindPopup(() => popup(p), { maxWidth: 290 }));
      group.addLayer(markers.get(p));
    });
    group.addTo(map);
  };
}

let amenityLegend = () => '';
(() => {
  map.createPane('amenityAreas').style.zIndex = 394;
  const areas = {};
  const draws = Object.fromEntries(Object.entries(AMENITIES).map(([id, { shape }]) => [id, pointLayer({ shape })]));
  const el = (id, name) => document.getElementById(`${id}-${name}`);
  const escape = (text) => String(text ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const kindName = (id, i) => t(`${AMENITIES[id].prefix}${AMENITIES[id].kindList[i]}`);

  function popup(id, p) {
    if (AMENITIES[id].source) return placesApi.sheet(p.row);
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
    const bounds = map.getBounds().pad(0.05);
    const inside = new Set(communes.map((c) => c.properties.NISCODE));
    const list = def.points.filter((p) => def.shown.has(p.kind) && inside.has(p.communes) && bounds.contains([p.lat, p.lon]));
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
    const shown = [...def.shown].sort((a, b) => a - b);
    if (!shown.length) { mapLegend.setTheme(); return; }
    const every = shown.length === def.kindList.length;
    const year = population.annees[population.annees.length - 1];
    const per = def.per || 1e4;
    const metricKey = { count: 'countWord', rate: per === 1e5 ? 'per100k' : 'per10k', km2: 'perKm2' }[metric];
    const codeOf = (p) => (level === 'communes' ? p.NISCODE : p.code);
    const countOf = (p) => { const c = amenityCounts(id, level, codeOf(p)); return shown.reduce((sum, i) => sum + c[i], 0); };
    const valueOf = (p) => {
      if (metric === 'count') return countOf(p);
      if (metric === 'km2') return countOf(p) / (level === 'communes' ? p.AREA / 1e6 : p.superficie);
      const residents = level === 'communes' ? getPopulation(p.NISCODE, year) : p.population;
      return residents >= 500 ? (countOf(p) / residents) * per : null; // trop peu d'habitants : taux sans signification
    };
    const nameOf = (p) => (level === 'communes' ? communeName(p) : level === 'quartiers' ? quarterName(p) : p.nom[lang] || p.nom.fr);
    const values = features.map((f) => valueOf(f.properties));
    const scale = def.steps ? stepScale(values, def.steps[metric], def.ramp, metric === 'count') : classScale(values, def.ramp, { minStep: metric === 'count' ? 1 : 0, whole: metric === 'count' });
    const format = (v) => (v === null ? '—' : number(v, metric === 'count' ? 0 : def.steps && v < 1 ? 2 : 1));
    const what = shown.length === 1 ? kindName(id, shown[0]) : t(def.title);
    const chosen = every || shown.length === 1 ? '' : `<br><small>${shown.map((i) => lowerFirst(kindName(id, i))).join(', ')}</small>`;
    clear();
    areas[id].push(L.geoJSON({ type: 'FeatureCollection', features }, { pane: 'amenityAreas', ...areaRenderer('amenityAreas', level),
      style: (f) => { const v = valueOf(f.properties); const none = def.steps && !v; return { color: none ? '#9ca3af' : '#fff', weight: level === 'communes' ? 1 : 0.5, opacity: none && level === 'secteurs' ? 0 : 0.6, fillOpacity: none ? 0.04 : 0.75, fillColor: v === null || none ? '#d1d5db' : scale.colorOf(v) }; },
      onEachFeature: ({ properties: p }, layer) => layer.bindTooltip(() => {
        const counts = amenityCounts(id, level, codeOf(p));
        return `<b>${nameOf(p)}</b><br>${what} : ${number(countOf(p))}${metric === 'count' ? '' : ` · ${format(valueOf(p))} ${t(metricKey).toLowerCase()}`}`
          + `${shown.length > 1 && countOf(p) ? `<br><small>${counts.map((n, i) => (n && def.shown.has(i) ? `${kindName(id, i)} ${number(n)}` : '')).filter(Boolean).join('<br>')}</small>` : ''}`;
      }, { sticky: true }) }).addTo(map));
    if (level !== 'communes') areas[id].push(L.geoJSON(communesLayer.toGeoJSON(), { pane: 'amenityAreas', ...areaRenderer('amenityAreas', level), interactive: false, style: { color: '#111827', weight: 1.6, fill: false } }).addTo(map));
    mapLegend.setTheme(`${what}${chosen}<br>${t(`hLevel_${level}`)}, ${t(metricKey).toLowerCase()}${rangeHtml(values, format)}`, [...(def.steps && values.some((v) => !v) ? [['transparent;outline:1px solid #9ca3af', t('noneHere')]] : []), ...scale.classes()]);
  }

  Object.keys(AMENITIES).forEach((id) => {
    const fill = () => {
      const def = AMENITIES[id];
      if (!def.kindList) return;
      el(id, 'kinds').innerHTML = def.kindList.map((_, i) => `<button type="button" class="kind-chip" data-kind="${i}" aria-pressed="${def.shown.has(i)}">${shapeIcon(def.shape, def.colors[i])}${kindName(id, i)}</button>`).join('')
        + `<button type="button" class="kind-chip every" data-kind="every">${t(def.shown.size === def.kindList.length ? 'kindsNone' : 'kindsAll')}</button>`;
      if (AMENITIES[id].updated) el(id, 'updated').textContent = `${t('updatedOn')} ${new Date(AMENITIES[id].updated).toLocaleDateString(LOCALES[lang], { year: 'numeric', month: 'long', day: 'numeric' })}. ${t('updatedWeekly')}`;
    };
    const show = () => {
      el(id, 'area-options').hidden = !checkbox(`count-${id}`).checked;
      mapLegend.refresh();
    };
    const points = () => drawPoints(id).catch(console.error);
    const colour = () => drawAreas(id).catch(console.error);
    checkbox(`show-${id}`).addEventListener('change', () => { show(); points(); });
    checkbox(`count-${id}`).addEventListener('change', () => { show(); if (!checkbox(`count-${id}`).checked) mapLegend.setTheme(); colour(); });
    // Les boutons règlent les points et les couleurs ; si rien n'est affiché, ils allument les points
    el(id, 'kinds').addEventListener('click', (e) => {
      const button = e.target.closest('[data-kind]');
      if (!button) return;
      const { shown, kindList } = AMENITIES[id];
      const { kind } = button.dataset;
      if (kind !== 'every') { if (!shown.delete(Number(kind))) shown.add(Number(kind)); }
      else if (shown.size === kindList.length) shown.clear();
      else kindList.forEach((_, i) => shown.add(i));
      fill();
      el(id, 'kinds').querySelector(`[data-kind="${kind}"]`).focus();
      if (shown.size && !checkbox(`show-${id}`).checked && !checkbox(`count-${id}`).checked) { checkbox(`show-${id}`).click(); return; }
      points();
      colour();
      mapLegend.refresh();
    });
    ['level', 'metric'].forEach((name) => el(id, name).addEventListener('change', colour));
    map.on('moveend', () => { if (checkbox(`show-${id}`).checked) points(); });
    onLanguage(() => { fill(); colour(); mapLegend.refresh(); });
    onTerritory(() => { points(); colour(); });
    amenityReady[id].then(() => { fill(); mapLegend.refresh(); });
  });

  amenityLegend = () => Object.entries(AMENITIES).filter(([id, def]) => checkbox(`show-${id}`)?.checked && def.kindList).map(([id, def]) => def.kindList
    .map((_, i) => (def.shown.has(i) ? `<div>${shapeIcon(def.shape, def.colors[i])}<span>${kindName(id, i)}</span></div>` : '')).join('')).join('');
})();
