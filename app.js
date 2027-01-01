const DATA = 'data/processed/';
const mapElement = document.getElementById('map');
const map = L.map('map', { zoomSnap: 0.25, zoomControl: false, maxZoom: 19 }).setView([51.5074, -0.1278], 11);
L.control.zoom({ position: 'bottomright' }).addTo(map);
L.control.scale({ imperial: false, position: 'bottomright' }).addTo(map);
map.on('zoomend', () => mapElement.classList.toggle('zoomed', map.getZoom() >= 13));

// Mobile : une fiche ouverte sur la carte (popup) s'affiche dans une section sous la carte, qui rétrécit au lieu d'être couverte
const mobileInfo = document.getElementById('mobile-info');
const mobileInfoBody = mobileInfo.querySelector('.mobile-info-body');
const isMobile = () => window.matchMedia('(max-width: 700px)').matches;
new ResizeObserver(() => map.invalidateSize({ pan: false })).observe(mapElement);
map.on('popupopen', (e) => {
  if (!isMobile()) return;
  mobileInfoBody.replaceChildren(e.popup._contentNode);
  mobileInfoBody.scrollTop = 0;
  mobileInfo.hidden = false;
  const at = e.popup.getLatLng();
  setTimeout(() => { map.invalidateSize({ pan: false }); map.panInside(at, { padding: [40, 40] }); }, 60);
});
map.on('popupclose', (e) => {
  if (!mobileInfoBody.contains(e.popup._contentNode)) return;
  mobileInfoBody.replaceChildren();
  mobileInfo.hidden = true;
});
mobileInfo.querySelector('.mobile-info-close').addEventListener('click', () => map.closePopup());

// Les limites restent sous les couches de risques
map.createPane('mask').style.zIndex = 350;
map.createPane('boundaries').style.zIndex = 390;
const highlightPane = map.createPane('highlight');
highlightPane.style.zIndex = 397;
highlightPane.style.pointerEvents = 'none';

const getJson = (file) => fetch(DATA + file).then((r) => {
  if (!r.ok) throw new Error(`${file} : ${r.status}`);
  return r.json();
});

const COMMUNE_STYLE = { color: '#34495e', weight: 1.4, fillColor: '#4a78c2', fillOpacity: 0.04 };
const HOVER_STYLE = { weight: 3, fillOpacity: 0.18 };
const checkbox = (id) => document.getElementById(id);

// Une seule couche colore les zones à la fois : en cocher une décoche les autres
const COLOUR_BOXES = ['show-pop', 'show-crime', 'show-housing', 'count-schools', 'count-shops', 'count-embassies', 'count-hospitals'];
document.addEventListener('change', (e) => {
  if (!COLOUR_BOXES.includes(e.target.id) || !e.target.checked) return;
  COLOUR_BOXES.forEach((id) => { if (id !== e.target.id && checkbox(id)?.checked) checkbox(id).click(); });
}, true);

// LSOA (près de 5 000 formes) : dessinées sur un canevas par volet ; en SVG, le navigateur laisse parfois des parties de la carte vides
const canvasOf = {};
const areaRenderer = (pane, level) => {
  if (level !== 'secteurs') return {};
  canvasOf[pane] = canvasOf[pane] || L.canvas({ pane, padding: 0.3 });
  return { renderer: canvasOf[pane] };
};
// Un canevas vide garde la souris pour lui et cache les infobulles des autres couches : retiré dès que sa couche est éteinte
let emptyCanvases;
map.on('layerremove', () => {
  clearTimeout(emptyCanvases);
  emptyCanvases = setTimeout(() => Object.values(canvasOf).forEach((c) => { if (map.hasLayer(c) && !c._drawFirst) map.removeLayer(c); }), 0);
});

// Échelle de couleurs commune (logement, population, criminalité, cartes côte à côte) : classes de même largeur à bornes rondes,
// réparties entre le 5e centile et « top » ; première et dernière classes ouvertes pour les valeurs extrêmes.
// Pas de quantiles : ils réunissent des valeurs très différentes et en séparent de presque égales.
// values : toutes les valeurs (nulles écartées) ; palette : couleurs ; minStep : plus petit pas ; max : bornes strictement inférieures.
function classScale(values, palette, { top = 0.95, minStep = 0, max = Infinity, whole = false } = {}) {
  const all = values.filter((v) => v !== null && v !== undefined && !Number.isNaN(v)).sort((a, b) => a - b);
  const at = (q) => all[Math.round(q * (all.length - 1))];
  const inner = palette.length - 2;
  const target = all.length ? Math.max((at(top) - at(0.05)) / inner, minStep) : 0;
  let limits = [];
  if (target > 0) {
    const power = 10 ** Math.floor(Math.log10(target));
    const step = [1, 2, 2.5, 5, 10].filter((m) => m !== 2.5 || power >= 10).map((m) => m * power)
      .reduce((best, s) => (Math.abs(Math.log(s / target)) < Math.abs(Math.log(best / target)) ? s : best));
    const first = Math.max(1, Math.round((at(0.05) + at(top)) / 2 / step - inner / 2));
    const decimals = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
    limits = Array.from({ length: inner + 1 }, (_, i) => Number(((first + i) * step).toFixed(decimals)))
      .filter((l) => l > all[0] && l <= all[all.length - 1] && l < max);
  }
  // Moins de classes que de couleurs : couleurs étalées sur toute la palette
  const colors = Array.from({ length: limits.length + 1 }, (_, i) => palette[limits.length ? Math.round((i * (palette.length - 1)) / limits.length) : Math.floor(palette.length / 2)]);
  const text = (l) => number(l, 2);
  // Nombres entiers (whole) : « 2 – 3 » puis « 4 – 5 », et « 1 » seul quand la classe ne contient qu'une valeur
  const wholeLabel = (from, to) => (from === to ? text(from) : `${text(from)} – ${text(to)}`);
  return {
    limits,
    colorOf: (v) => colors[limits.filter((l) => v >= l).length],
    // [[couleur, « 80 – 100 m² »], …] pour la légende
    classes: (suffix = '') => colors.map((color, i) => [color, whole && limits.length && i < limits.length
      ? wholeLabel(i ? limits[i - 1] : 0, limits[i] - 1) : !limits.length ? (all.length ? `${text(all[0])}${suffix}` : '—')
      : i === 0 ? `< ${text(limits[0])}${suffix}` : i === limits.length ? `≥ ${text(limits[i - 1])}${suffix}` : `${text(limits[i - 1])} – ${text(limits[i])}${suffix}`]),
  };
}
// « De la plus basse à la plus haute : 34 m² – 384 m² », sous le titre de la légende
function rangeHtml(values, format) {
  const all = values.filter((v) => v !== null && v !== undefined && !Number.isNaN(v));
  return all.length ? `<br><small>${t('hRange')} ${format(Math.min(...all))} – ${format(Math.max(...all))}</small>` : '';
}
// Remplaçable par une couche thématique (voir population.js et criminalite.js)
let styleFor = () => COMMUNE_STYLE;
// allCommunes : les 33 boroughs (14 d'Inner London, 19 d'Outer London) ; communes : celles du territoire choisi
// (Inner London seul, ou tout le Grand Londres ; variables « paris » / « pc » héritées de la carte de Paris) — toutes les moyennes et listes de la carte se calculent sur communes
const allCommunes = [];
const communes = [];
const inTerritory = (p) => petiteCouronne || (p.TERR || p.terr || 'paris') !== 'pc';
const territoryListeners = [];
const onTerritory = (listener) => territoryListeners.push(listener);
let communesLayer;
let regionBounds;
let regionOutline;
const regionReady = getJson('region.geojson');
const contactsReady = getJson('zones_police_contacts.json');
let contacts;
contactsReady.then((data) => { contacts = data; }).catch(console.error);
// Équipe de police de quartier de chaque ward de la Met (page et e-mail, data.police.uk) : scripts/fetch_police_quartiers.py
let wardTeams;
getJson('police_quartiers.json').then((data) => { wardTeams = data.quartiers; }).catch(console.error);

// Commune sélectionnée (code INS) : voir commune.js
let selectedCommune = null;
const selectionListeners = [];
document.getElementById('commune-select').addEventListener('change', (e) => selectCommune(e.target.value || null));
const onSelection = (listener) => selectionListeners.push(listener);

// Marges laissées aux encarts quand on cadre la carte
function framing() {
  if (window.innerWidth <= 700) return { padding: [15, 15] };
  return { paddingTopLeft: [330, 20], paddingBottomRight: [selectedCommune ? 360 : 20, 20] };
}

// Désélection : la carte reste où elle est (recadrage sur tout le territoire seulement avec overview, bouton de réinitialisation)
function selectCommune(code, overview = false) {
  selectedCommune = code;
  map.closePopup();
  document.getElementById('commune-select').value = code || '';
  selectionListeners.forEach((listener) => listener());
  const commune = communes.find((c) => c.properties.NISCODE === code);
  if (commune) map.fitBounds(commune.layer.getBounds(), framing());
  else if (overview && regionBounds) map.fitBounds(regionBounds, framing());
}

// Point dans un polygone GeoJSON (règle pair-impair)
function inGeometry([x, y], geometry) {
  const polygons = geometry.type === 'MultiPolygon' ? geometry.coordinates : [geometry.coordinates];
  return polygons.some((rings) => {
    let inside = false;
    rings.forEach((ring) => {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
    });
    return inside;
  });
}

// Commune d'un quartier, d'après son point d'étiquette
const quarterCommunes = new Map();
function communeOfQuarter(p) {
  if (!quarterCommunes.has(p.code) && communes.length) quarterCommunes.set(p.code, p.arrondissement || null);
  return quarterCommunes.get(p.code);
}

// Wards d'un borough (les wards sont inclus dans leur borough : code ONS du borough dans « arrondissement »)
const quarterOverlaps = new Map();
function quartersOverlapping(niscode) {
  if (!quarterOverlaps.has(niscode) && quartersData) {
    quarterOverlaps.set(niscode, new Set(quartersData.features.filter((f) => f.properties.arrondissement === niscode).map((f) => f.properties.code)));
  }
  return quarterOverlaps.get(niscode) || new Set();
}

// Commandement de police (Basic Command Unit de la Met, ou City of London Police) : numéro non urgent (101) et urgences (999, 112)
function policeHtml(zoneCode, wardCode) {
  const zone = contacts?.zones[zoneCode];
  if (!zone) return `${t('policeZone')} ${zoneCode}`;
  const team = wardCode && wardTeams?.[wardCode];
  const teamLine = team ? `${t('wardTeam')} : ${[team[0] && `<a href="${team[0]}" target="_blank" rel="noopener">${t('wardTeamPage')}</a>`,
    team[1] && `<a href="mailto:${encodeURIComponent(team[1]).replace('%40', '@')}" title="${team[1]}">${t('wardTeamEmail')}</a>`].filter(Boolean).join(' · ')}<br>` : '';
  return `${t('policeLabel')} : ${zone.nom[lang]}<br>${zone.adresse ? `${zone.adresse}<br>` : ''}${teamLine}`
    + `${t('phone')} : <a href="tel:${zone.telephone.replace(/\s/g, '')}">${zone.telephone}</a><br>`
    + `${t('emergency')} : <a href="tel:${contacts.urgence}">${contacts.urgence}</a> · <a href="tel:${contacts.urgence_eu}">${contacts.urgence_eu}</a>`;
}

// Fenêtre d'un ward : population (estimation ONS mi-2025), densité et superficie
function quarterPopup(p) {
  const commune = communes.find((c) => c.properties.NISCODE === communeOfQuarter(p));
  const value = (v) => (v === null || v === undefined ? t('notShown') : number(Math.round(v)));
  const figures = `${t('inhabitants')} (${QUARTER_YEAR}) : ${value(p.population)}${p.estimation ? '*' : ''}<br>${t('density')} : ${value(p.densite)}<br>`;
  return `<b>${quarterName(p)}</b><br>${commune ? `${t('commune')} : ${communeName(commune.properties)}<br>` : ''}${figures}`
    + `${t('area')} : ${number(p.superficie, 2)} km²<br>`
    + `${stopsOf('quartiers', String(p.code)) ? `${stopsLine(stopsOf('quartiers', String(p.code)))}<br>` : ''}`
    + `${typeof housingOf === 'function' && housingOf('quartiers', String(p.code)) ? `${housingLinesHtml(housingOf('quartiers', String(p.code)))}<small>${t('hWardNote')}</small><br>` : ''}`
    + `${typeof amenityLinesHtml === 'function' ? amenityLinesHtml(String(p.code)) : ''}`
    + `${typeof supplyLineHtml === 'function' ? supplyLineHtml(String(p.code)) : ''}`
    + `${commune ? `${policeHtml(commune.properties.POLICEZONE, String(p.code))}<br>` : ''}<small>${t('srcQuarters')}</small><br>`
    + `<div class="row">${compareButton(`q:${p.code}`)}`
    + `${commune ? `<button type="button" class="action" data-commune="${commune.properties.NISCODE}">${t('zoomCommune')}</button>` : ''}</div>`;
}
document.addEventListener('click', (e) => {
  const button = e.target.closest('[data-commune]');
  if (button) selectCommune(button.dataset.commune);
});

// Année de la population des wards et des LSOA (estimations de mi-année de l'ONS)
const QUARTER_YEAR = 2025;
const compareButton = (id) => `<button type="button" class="action" data-compare-id="${id}">${t('addCompare')}</button>`;

function refreshCommunes() {
  if (communesLayer) communesLayer.setStyle((feature) => styleFor(feature));
}

// Inner et Outer London (définition statistique de l'ONS), pour regrouper les boroughs dans le menu
const DEPARTMENTS = { I: 'Inner London', O: 'Outer London' };
function refreshNames() {
  // Inner London d'abord, puis Outer London, chacun par ordre alphabétique
  communes.sort((a, b) => (a.properties.DEP || 'I').localeCompare(b.properties.DEP || 'I')
    || communeName(a.properties).localeCompare(communeName(b.properties), lang, { numeric: true }));
  // Menu déroulant des communes (la recherche par nom reste disponible dessous)
  const select = document.getElementById('commune-select');
  const option = (c) => `<option value="${c.properties.NISCODE}">${communeName(c.properties)}</option>`;
  select.innerHTML = `<option value="">${t('chooseCommune')}</option>`
    + (petiteCouronne
      ? Object.entries(DEPARTMENTS).map(([dep, name]) => `<optgroup label="${name}">${communes.filter((c) => (c.properties.DEP || 'I') === dep).map(option).join('')}</optgroup>`).join('')
      : communes.map(option).join(''));
  select.value = selectedCommune || '';
  const list = document.getElementById('communes-list');
  list.innerHTML = '';
  communes.forEach((c) => {
    c.button.textContent = communeName(c.properties);
    list.appendChild(c.button.parentElement);
  });
}

// Case « Petite couronne » : change la liste active, les contours, puis prévient les couches (onTerritory)
function applyTerritory() {
  communes.length = 0;
  allCommunes.forEach((c) => {
    const on = inTerritory(c.properties);
    if (on) communes.push(c);
    if (communesLayer) (on ? communesLayer.addLayer(c.layer) : communesLayer.removeLayer(c.layer));
  });
  refreshNames();
  refreshPolice();
}
function setTerritory(on) {
  if (on === petiteCouronne) return;
  petiteCouronne = on;
  window.localStorage.setItem('london-pc', on ? '1' : '0');
  const url = new URL(window.location.href);
  // Outer London est affiché par défaut : seul le choix contraire est gardé dans l'adresse
  if (on) url.searchParams.delete('pc'); else url.searchParams.set('pc', '0');
  window.history.replaceState(null, '', url);
  regionCache = null;
  map.closePopup();
  applyTerritory();
  translatePage();
  regionReady.then(drawRegion).catch(console.error);
  if (selectedCommune && !communes.some((c) => c.properties.NISCODE === selectedCommune)) selectCommune(null);
  territoryListeners.forEach((listener) => listener());
  regionReady.then(() => { if (!selectedCommune) map.fitBounds(regionBounds, framing()); });
}
checkbox('show-pc').checked = petiteCouronne;
checkbox('show-pc').addEventListener('change', (e) => setTerritory(e.target.checked));
if (petiteCouronne) translatePage();

// Contour de la région + voile sur l'extérieur
const WORLD = [[-85, -180], [85, -180], [85, 180], [-85, 180]];
const outerRings = (geometry) => (geometry.type === 'MultiPolygon' ? geometry.coordinates : [geometry.coordinates])
  .map((p) => p[0].map(([lon, lat]) => [lat, lon]));

// Territoire affiché : contour et voile d'Inner London, ou du Grand Londres (la limite d'Inner London reste tracée)
let regionMask;
let parisLine;
const regionFeature = (region) => region.features.find((f) => f.properties.TERR === (petiteCouronne ? 'pc' : 'paris'));
function drawRegion(region) {
  [regionOutline, regionMask, parisLine].forEach((layer) => { if (layer) map.removeLayer(layer); });
  const feature = regionFeature(region);
  regionOutline = L.geoJSON(feature, { pane: 'boundaries', interactive: false, style: { color: '#1f2a37', weight: 3, fill: false } }).addTo(map);
  regionBounds = regionOutline.getBounds();
  regionMask = L.polygon([WORLD, ...outerRings(feature.geometry)],
    { pane: 'mask', stroke: false, fillColor: '#6b7280', fillOpacity: 0.28, interactive: false }).addTo(map);
  parisLine = petiteCouronne ? L.geoJSON(region.features[0], { pane: 'boundaries', interactive: false, style: { color: '#1f2a37', weight: 2.4, fill: false } }).addTo(map) : null;
}
regionReady.then((region) => {
  drawRegion(region);
  map.fitBounds(regionBounds, framing());
}).catch(console.error);

getJson('communes.geojson').then((data) => {
  communesLayer = L.geoJSON(data, {
    pane: 'boundaries',
    style: COMMUNE_STYLE,
    // Le clic sur le territoire donne les infos du quartier (voir population.js) ; la commune se choisit par son nom
    interactive: false,
    onEachFeature: (feature, layer) => {
      const p = feature.properties;
      const button = document.createElement('button');
      button.type = 'button';
      button.addEventListener('click', () => selectCommune(p.NISCODE));
      const item = document.createElement('li');
      item.appendChild(button);
      allCommunes.push({ properties: p, layer, button });
    },
  }).addTo(map);
  applyTerritory();
}).catch((error) => {
  console.error(error);
  document.getElementById('communes-list').textContent = t('loadError');
});

// Une couleur par commandement (12 BCU de la Met et City of London Police) ; deux zones voisines n'ont jamais la même couleur
const POLICE_COLORS = { CITY: '#f0e442', CW: '#e69f00', CN: '#56b4e9', CE: '#009e73', CS: '#cc79a7', NA: '#0072b2', NE: '#e69f00',
  NW: '#009e73', EA: '#cc79a7', SE: '#56b4e9', SN: '#0072b2', SW: '#e69f00', WA: '#d55e00' };
// Code inconnu : couleur tirée du nom, dans la même palette
const PALETTE = ['#e69f00', '#56b4e9', '#009e73', '#cc79a7', '#0072b2', '#d55e00', '#f0e442'];
const policeColor = (code) => POLICE_COLORS[code] || PALETTE[[...String(code)].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 9973, 7) % PALETTE.length];
const policeLayer = L.geoJSON(null, {
  pane: 'boundaries',
  onEachFeature: (feature, layer) => layer.bindTooltip(() => contacts?.zones[feature.properties.POLICEZONE]?.nom[lang] || '', { sticky: true }),
  style: (feature) => ({ color: policeColor(feature.properties.POLICEZONE), weight: 3, fillColor: policeColor(feature.properties.POLICEZONE), fillOpacity: 0.3 }),
});
let policeData;
function refreshPolice() {
  if (!policeData) return;
  policeLayer.clearLayers();
  policeLayer.addData({ ...policeData, features: policeData.features.filter((f) => inTerritory(f.properties)) });
}
getJson('zones_police.geojson').then((data) => { policeData = data; refreshPolice(); }).catch(console.error);

const toggle = (layer, on) => { if (layer) (on ? layer.addTo(map) : map.removeLayer(layer)); };
checkbox('show-communes').addEventListener('change', (e) => toggle(communesLayer, e.target.checked));
checkbox('show-police').addEventListener('change', (e) => toggle(policeLayer, e.target.checked));
document.getElementById('reset').addEventListener('click', () => selectCommune(null, true));

const normalize = (s) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
document.getElementById('search').addEventListener('input', (e) => {
  const query = normalize(e.target.value);
  communes.forEach((c) => {
    const p = c.properties;
    const names = `${p.NAMEFRE} ${p.NAMEEN} ${p.NOMOFF} ${p.NISCODE}`;
    c.button.parentElement.hidden = !normalize(names).includes(query);
  });
});

// Couches de risques : voir risques.js (remplit riskLayers)
const riskLayers = [];

onLanguage(() => { map.closePopup(); refreshNames(); });

// Moyennes de référence (Inner London, ou Grand Londres : total des boroughs ÷ population ou superficie)
const refCommunes = () => (avgPc() ? communes : communes.filter((c) => c.properties.DEP === 'I'));
const averageListeners = [];
const onAverage = (listener) => averageListeners.push(listener);
function setAverage(pc) {
  averagePc = pc;
  window.localStorage.setItem('london-avg', pc ? 'pc' : 'paris');
  regionCache = null;
  map.closePopup();
  document.querySelectorAll('select[data-average]').forEach((el) => { el.value = pc ? 'pc' : 'paris'; });
  translatePage();
  averageListeners.forEach((listener) => listener());
}
// Choix de la moyenne : seulement quand la petite couronne est cochée
const averageSelectHtml = () => (petiteCouronne
  ? `<label class="avg-choice">${t('averageRef')} <select data-average><option value="paris"${avgPc() ? '' : ' selected'}>${t('averageParis')}</option>`
    + `<option value="pc"${avgPc() ? ' selected' : ''}>${t('averagePc')}</option></select></label>` : '');
document.addEventListener('change', (e) => { if (e.target.matches('select[data-average]')) setAverage(e.target.value === 'pc'); });
const refreshAverageBox = () => { document.getElementById('average-box').innerHTML = averageSelectHtml(); };
refreshAverageBox();
onTerritory(refreshAverageBox);
onLanguage(refreshAverageBox);

let regionCache;
function regionFigures() {
  if (regionCache) return regionCache;
  if (!population || !crimeData || !communes.length) return null;
  const ref = refCommunes();
  const popYear = population.annees[population.annees.length - 1];
  const people = ref.reduce((sum, c) => sum + getPopulation(c.properties.NISCODE, popYear), 0);
  const area = ref.reduce((sum, c) => sum + c.properties.AREA / 1e6, 0);
  const i = crimeData.annees.length - 1;
  const crimeYear = crimeData.annees[i];
  const rate = {};
  // Valeur nulle (City of London pour les indicateurs regroupés par sa police) : écartée du total comme de la population
  Object.keys(crimeData.indicateurs).forEach((key) => {
    const counted = ref.filter((c) => crimeData.communes[c.properties.NISCODE][key][i] !== null);
    const residents = counted.reduce((sum, c) => sum + getPopulation(c.properties.NISCODE, crimeYear), 0);
    rate[key] = (counted.reduce((sum, c) => sum + crimeData.communes[c.properties.NISCODE][key][i], 0) / residents) * 1000;
  });
  regionCache = { density: people / area, rate, crimeYear, crimeIndex: i };
  return regionCache;
}
// « ▲ +28 % · Région : 6 005 » : écart à la moyenne régionale
function vsRegion(value, reference, digits = 0) {
  if (!reference) return '';
  const gap = Math.round((value / reference - 1) * 100);
  const arrow = gap > 0 ? '▲' : gap < 0 ? '▼' : '=';
  const side = gap > 0 ? 'up' : gap < 0 ? 'down' : 'eq';
  return `<span class="vs"><span class="arrow ${side}">${arrow}</span> ${gap > 0 ? '+' : ''}${number(gap)} % · ${t('regionAvg')} : ${number(reference, digits)}</span>`;
}

// Eau du robinet : compagnie d'eau du borough (Thames Water presque partout ; Affinity Water au nord-ouest, SES Water au sud,
// Essex & Suffolk Water à l'est), outil de qualité par code postal, et inspection de l'eau potable (DWI)
const WATER_LINKS = {
  dwi: 'https://www.dwi.gov.uk/',
  thames: 'https://www.thameswater.co.uk/help/water-and-waste-help/water-quality/check-your-water-quality',
  affinity: 'https://www.affinitywater.co.uk/water-quality',
  ses: 'https://seswater.co.uk/household/your-water/water-quality',
  essex: 'https://www.eswater.co.uk/waterquality',
};
// Compagnies d'eau par borough (zones d'approvisionnement, à quelques rues près sur les limites)
// Indicatif : la compagnie se vérifie avec le code postal
const WATER_COMPANY = { E09000003: 'Thames Water, Affinity Water', E09000005: 'Thames Water, Affinity Water',
  E09000015: 'Affinity Water, Thames Water', E09000017: 'Affinity Water, Thames Water',
  E09000029: 'SES Water, Thames Water', E09000008: 'Thames Water, SES Water', E09000016: 'Essex & Suffolk Water',
  E09000002: 'Essex & Suffolk Water, Thames Water', E09000026: 'Essex & Suffolk Water, Thames Water' };
const pfasHtml = () => `<p class="sub">${t('pfasTitle')}</p><p class="note">${t('pfasText')}</p>`;
// Liens des compagnies qui desservent le borough (toutes si le borough n'est pas connu) ; Thames Water par défaut.
// Code postal complet : lien direct vers la page de résultats de Thames Water (#/results/SW1A2AA)
const FULL_POSTCODE = /^[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}$/i;
const waterLink = (href, label) => `<p><a class="action link" href="${href}" target="_blank" rel="noopener">${label}</a></p>`;
const waterLinksHtml = (dep, code, postcode) => {
  const company = code ? WATER_COMPANY[code] || 'Thames Water' : 'Thames Water, Affinity Water, SES Water, Essex & Suffolk Water';
  const full = postcode && FULL_POSTCODE.test(postcode.trim());
  return (/Thames/.test(company) ? waterLink(full ? `${WATER_LINKS.thames}#/results/${postcode.replace(/\s/g, '').toUpperCase()}` : WATER_LINKS.thames,
    full ? `${t('addressWaterLinkPc')} ${postcode.trim().toUpperCase()} (Thames Water)` : t('addressWaterLink')) : '')
    + (/Affinity/.test(company) ? waterLink(WATER_LINKS.affinity, t('addressWaterLinkAffinity')) : '')
    + (/SES/.test(company) ? waterLink(WATER_LINKS.ses, t('addressWaterLinkSes')) : '')
    + (/Essex/.test(company) ? waterLink(WATER_LINKS.essex, t('addressWaterLinkEssex')) : '')
    + waterLink(WATER_LINKS.dwi, t('addressWaterLink2'));
};
const waterTextHtml = (dep, postcodes, code) => `<p class="note">${t('addressWaterText')}</p>`
  + (code ? `<p class="note">${t('addressWaterHint')} : <b>${WATER_COMPANY[code] || 'Thames Water'}</b>${postcodes ? ` · ${postcodes}` : ''}</p>` : '');
const POSTCODES = {};
const postcodesOf = (p) => POSTCODES[p.NISCODE] || (p.CP || []).join(', ');

// Arrêts de transport par borough et par ward (scripts/analyse_arrets.py, réseau TfL relevé le 6 décembre 2026).
// Une station sur une limite compte des deux côtés ; les ensembles (Inner London, Grand Londres) sans doublon.
let stopStats = null;
const stopsReady = getJson('transport/arrets_stats.json').then((d) => { stopStats = d; return d; }).catch((e) => { console.error(e); return null; });
const STOP_KEYS = ['total', 'metro', 'rer', 'transilien', 'tram', 'bus', 'lignes'];
const stopsOf = (kind, code) => {
  const v = stopStats?.[kind]?.[code];
  return v ? Object.fromEntries(STOP_KEYS.map((k, i) => [k, v[i]])) : null;
};
const regionStops = () => stopsOf('ensembles', avgPc() ? 'pc' : 'paris');
const regionArea = () => refCommunes().reduce((sum, c) => sum + c.properties.AREA / 1e6, 0);
// Tableaux complets (CSV) : publiés avec le site, dans analyses/
const analysesUrl = (file) => `${DATA.replace('data/processed/', '')}analyses/${file}`;
// Fiche : arrêts par mode, densité au km² comparée à l'ensemble du territoire
function stopsHtml(s, km2, csvFile) {
  if (!s) return `<p class="note">${t('stopsNone')}</p>`;
  const ref = regionStops();
  const row = (label, v) => `<dt>${label}</dt><dd>${number(v)}</dd>`;
  return `<dl class="facts">${row(t('stopsAll'), s.total)}${row(t('stopsMetro'), s.metro)}${row(t('stopsRer'), s.rer)}${row(t('stopsTransilien'), s.transilien)}`
    + `${row(t('stopsTram'), s.tram)}${row(t('stopsBus'), s.bus)}${row(t('stopsLines'), s.lignes)}`
    + `<dt>${t('stopsPerKm2')}</dt><dd>${number(s.total / km2, 1)}<br>${ref ? vsRegion(s.total / km2, ref.total / regionArea(), 1) : ''}</dd></dl>`
    + `<p class="note">${t('stopsMethod')} <a href="${analysesUrl(csvFile)}" target="_blank" rel="noopener">${t('stopsCsv')}</a></p>`;
}
// Une ligne pour la fenêtre d'un quartier ou d'une adresse
// « Transport stops : 13 (Underground and DLR stations 1, bus stops 13) » ; en anglais, majuscule gardée pour les noms propres
const stopKind = (key) => (lang === 'fr' || ['stopsBus', 'stopsTram'].includes(key) ? t(key).charAt(0).toLowerCase() + t(key).slice(1) : t(key));
const stopsLine = (s) => (s ? `${t('stopsTransport')} : ${number(s.total)} (${[['metro', 'stopsMetro'], ['rer', 'stopsRer'], ['transilien', 'stopsTransilien'], ['tram', 'stopsTram'], ['bus', 'stopsBus']]
  .filter(([k]) => s[k]).map(([k, key]) => `${stopKind(key)} ${number(s[k])}`).join(', ')})` : '');
