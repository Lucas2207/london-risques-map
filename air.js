// Qualité de l'air : moyennes annuelles modélisées par le DEFRA (cartes de fond LAQM, grille de 1 km du Grand Londres, 2021-2025)
(() => {
  const toggleBox = checkbox('show-air');
  const options = document.getElementById('air-options');
  const pollutantSelect = document.getElementById('air-pollutant');
  const yearSelect = document.getElementById('air-year');
  const detailSelect = document.getElementById('air-detail');
  const detailNote = document.getElementById('air-detail-note');
  const thresholdSelect = document.getElementById('air-threshold');
  const thresholdNote = document.getElementById('air-threshold-note');
  const summaryBox = document.getElementById('air-summary');
  let token = 0; // invalide un affichage asynchrone devenu obsolète
  // Pas de modèle ouvert à l'échelle de la rue ici (le London Atmospheric Emissions Inventory n'est pas repris) : grille de 1 km seulement
  const STREET = { pollutants: [], years: [], bbox: [[0, 0], [0, 0]], dir: '' };
  let streetPixels; // { key, ctx, width, height } image courante lue pour l'infobulle
  let GRID_BOUNDS; // emprise de la grille de 1 km, calculée au chargement
  const COLORS = ['#fff7bc', '#fec44f', '#fe9929', '#d95f0e', '#993404'];
  // Moyennes annuelles (µg/m³) : limite légale du Royaume-Uni (Air Quality Standards Regulations 2010 ; PM2,5 : 20), limite UE à atteindre
  // au 1er janvier 2030 (directive (UE) 2024/2881, pour comparaison avec Paris ; l'Angleterre vise 10 µg/m³ de PM2,5 en 2040) et valeur guide OMS 2021.
  const LEGAL = { no2: { who: 10, y2030: 20, now: 40 }, pm10: { who: 15, y2030: 20, now: 40 }, pm25: { who: 5, y2030: 10, now: 20 } };
  // Ozone : le critère légal (jours au-dessus de 120 µg/m³ sur 8 h) n'est pas publié en carte ouverte par Airparif : seule la moyenne annuelle est montrée.
  const THRESHOLDS = ['now', 'y2030', 'who'];
  const thresholdsOf = () => THRESHOLDS.filter((k) => LEGAL[pollutant()] && k in LEGAL[pollutant()]);
  // Classes de couleur : bornes aux seuils (OMS, milieu OMS / UE 2030, UE 2030, UE actuelle) ; l'ozone n'a qu'une échelle indicative
  const BREAKS = { o3: [40, 45, 50, 55] };
  Object.entries(LEGAL).forEach(([k, v]) => { BREAKS[k] = [v.who, (v.who + v.y2030) / 2, v.y2030, v.now]; });
  const NAME = { no2: 'NO₂', pm10: 'PM10', pm25: 'PM2,5', o3: 'O₃' };
  map.createPane('air').style.zIndex = 361;
  map.getPane('air').style.pointerEvents = 'none';
  let data;
  let layer;
  let cells; // { bounds, rings, props } pour retrouver la cellule sous la souris
  const tip = L.tooltip({ sticky: false, className: 'air-tip', direction: 'top', offset: [0, -4] });

  const pollutant = () => pollutantSelect.value;
  const street = () => detailSelect.value === 'street' && STREET.pollutants.includes(pollutant());
  const yearIndex = () => data.annees.indexOf(Number(yearSelect.value));
  const value = (p) => p[pollutant()][yearIndex()]; // null : cellule hors du modèle
  const classOf = (v) => BREAKS[pollutant()].filter((b) => v > b).length;
  const fmt = (v) => number(v, 1);
  const unit = () => 'µg/m³';
  // Seuil comparé (µg/m³) ou null (échelle de classes) ; l'ozone n'a pas de seuil sur la moyenne annuelle
  const thr = () => (thresholdSelect.value !== 'none' && LEGAL[pollutant()] ? LEGAL[pollutant()][thresholdSelect.value] : null);
  const EXCEED = '#d73027';
  const OK = '#b7d7a8';
  const thrLabel = (key) => `${t(`air_thr_${key}`)} (${fmt(LEGAL[pollutant()][key])} ${unit()})`;

  const classLabel = (i) => { const b = BREAKS[pollutant()]; return i === 0 ? `≤ ${fmt(b[0])}` : i === COLORS.length - 1 ? `> ${fmt(b[3])}` : `${fmt(b[i - 1])} – ${fmt(b[i])}`; };
  function legend() {
    const limit = thr();
    const rows = limit === null ? COLORS.map((color, i) => [color, classLabel(i)])
      : [[EXCEED, `${t('airExceeds')} ${fmt(limit)}`], [OK, `≤ ${fmt(limit)}`]];
    const unitText = t('airUnit');
    const sub = limit === null ? unitText : `${t(`air_thr_${thresholdSelect.value}`)}<br>${unitText}`;
    mapLegend.setTheme(`${t(`air_${pollutant()}`)}, ${yearSelect.value}<br>${sub}`, rows);
  }

  function remove() {
    if (layer) map.removeLayer(layer);
    layer = null;
    map.off('mousemove', onMove);
    map.off('mousemove', onMoveStreet);
    map.off('mouseout', hideTip);
    hideTip();
  }

  const hideTip = () => { if (map.hasLayer(tip)) map.removeLayer(tip); };
  const inRing = (x, y, ring) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
  // Années (2020-2025) où la cellule dépasse le seuil
  const exceededYears = (p, key) => data.annees.filter((y, i) => p[pollutant()][i] > LEGAL[pollutant()][key]).join(', ');
  function onMove(e) {
    const { lng, lat } = e.latlng;
    const cell = cells.find((c) => lng >= c.bounds[0] && lng <= c.bounds[2] && lat >= c.bounds[1] && lat <= c.bounds[3]
      && c.polygons.some((poly) => inRing(lng, lat, poly[0]) && !poly.slice(1).some((hole) => inRing(lng, lat, hole))));
    if (!cell) { hideTip(); return; }
    const p = cell.props;
    const i = yearIndex();
    if (value(p) === null) { hideTip(); return; }
    tip.setLatLng(e.latlng)
      .setContent(`<b>${t(`air_${pollutant()}`)} ${yearSelect.value} : ${fmt(value(p))} ${unit()}</b><br>`
        + `${['no2', 'pm10', 'pm25'].filter((k) => k !== pollutant() && p[k][i] !== null).map((k) => `${NAME[k]} : ${number(p[k][i], 1)}`).join(' · ')}`
        + `${LEGAL[pollutant()] ? `<br>${thresholdsOf().map((k) => `<small>${thrLabel(k)} : ${exceededYears(p, k) || t('airNever')}</small>`).join('<br>')}` : ''}<br><small>${t('airCell')}</small>`);
    if (!map.hasLayer(tip)) tip.addTo(map);
  }

  const RGB = COLORS.map((c) => [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16)));
  function onMoveStreet(e) {
    if (!streetPixels || streetPixels.thresholdOnly) return;
    const [[south, west], [north, east]] = STREET.bbox;
    const { lng, lat } = e.latlng;
    if (lng < west || lng > east || lat < south || lat > north) { hideTip(); return; }
    const { ctx, width, height } = streetPixels;
    const [r, g, b, a] = ctx.getImageData(Math.floor(((lng - west) / (east - west)) * width), Math.floor(((north - lat) / (north - south)) * height), 1, 1).data;
    // La transparence partielle altère un peu les couleurs lues : on prend la classe la plus proche
    const dist = (c) => (c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2;
    const cls = a === 0 ? -1 : RGB.reduce((best, c, i) => (dist(c) < dist(RGB[best]) ? i : best), 0);
    if (cls < 0) { hideTip(); return; }
    tip.setLatLng(e.latlng).setContent(`<b>${t(`air_${pollutant()}`)} ${yearSelect.value} : ${classLabel(cls)} µg/m³</b><br><small>${t('airStreetCell')}</small>`);
    if (!map.hasLayer(tip)) tip.addTo(map);
  }
  // Charge l'image de la couche « rue » dans un canvas pour pouvoir lire la classe sous la souris
  function readStreet(url, myToken) {
    const img = new Image();
    img.onload = () => {
      if (myToken !== token) return;
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      streetPixels = { ctx, width: canvas.width, height: canvas.height };
      const limit = thr();
      if (limit === null) return;
      // Seuil choisi : on recolore chaque pixel selon sa classe (dépasse / ne dépasse pas)
      const firstClass = BREAKS[pollutant()].filter((b) => b <= limit).length;
      const source = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const out = ctx.createImageData(canvas.width, canvas.height);
      const cache = new Map();
      const classOfPixel = (r, g, b) => {
        const key = (r << 16) | (g << 8) | b;
        if (!cache.has(key)) cache.set(key, RGB.reduce((best, c, i) => ((c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2 < (RGB[best][0] - r) ** 2 + (RGB[best][1] - g) ** 2 + (RGB[best][2] - b) ** 2 ? i : best), 0));
        return cache.get(key);
      };
      const bad = [215, 48, 39, 184];
      const good = [183, 215, 168, 120];
      for (let i = 0; i < source.data.length; i += 4) {
        if (source.data[i + 3] === 0) continue;
        const c = classOfPixel(source.data[i], source.data[i + 1], source.data[i + 2]) >= firstClass ? bad : good;
        out.data.set(c, i);
      }
      ctx.putImageData(out, 0, 0);
      if (layer) map.removeLayer(layer);
      layer = L.imageOverlay(canvas.toDataURL(), STREET.bbox, { pane: 'air', interactive: false }).addTo(map);
      // la lecture sous la souris repose sur les classes d'origine : on la désactive ici et on indique le seuil
      streetPixels = { ctx: null, width: canvas.width, height: canvas.height, thresholdOnly: true };
    };
    img.src = url;
  }

  // Années proposées : 2021-2025
  function fillYears() {
    const years = street() ? STREET.years : [...data.annees].reverse();
    const current = yearSelect.value;
    yearSelect.innerHTML = '';
    years.forEach((y) => yearSelect.add(new Option(y, y)));
    yearSelect.value = years.includes(Number(current)) ? current : String(years[0]);
    detailNote.textContent = detailSelect.value === 'street' ? t(pollutant() === 'o3' ? 'airStreetNoO3' : 'airStreetNote') : '';
    thresholdSelect.disabled = !LEGAL[pollutant()];
    if (!LEGAL[pollutant()]) thresholdSelect.value = 'none';
    thresholdNote.textContent = pollutant() === 'o3' ? t('airO3Legal') : '';
  }

  // Part des cellules de 1 km au-dessus de chaque seuil, par année : toute la grille (Grand Londres) et cellules dont le centre est dans Inner London
  let parisCells;
  async function summary() {
    summaryBox.innerHTML = '';
    if (!LEGAL[pollutant()] || street()) return;
    if (!parisCells) {
      const r = await regionReady;
      const geometry = r.features[0].geometry;
      const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
      parisCells = cells.filter((c) => polygons.some((poly) => inRing((c.bounds[0] + c.bounds[2]) / 2, (c.bounds[1] + c.bounds[3]) / 2, poly[0])));
    }
    const share = (list, key, i) => {
      const known = list.filter((c) => c.props[pollutant()][i] !== null);
      return Math.round((100 * known.filter((c) => c.props[pollutant()][i] > LEGAL[pollutant()][key]).length) / known.length);
    };
    const row = (label, list, key) => `<tr><th scope="row">${label}</th>${data.annees.map((y, i) => `<td>${share(list, key, i)} %</td>`).join('')}</tr>`;
    summaryBox.innerHTML = `<p class="note"><b>${t('airSummaryTitle')} (${NAME[pollutant()]})</b></p><table class="compare-table air-summary"><thead><tr><td></td>${data.annees.map((y) => `<th>${y}</th>`).join('')}</tr></thead><tbody>`
      + thresholdsOf().map((key) => `<tr class="group"><th colspan="${data.annees.length + 1}">${thrLabel(key)}</th></tr>${row(t('airBelgium'), cells, key)}${row(`${t('airBrussels')} (${parisCells.length})`, parisCells, key)}`).join('')
      + `</tbody></table><p class="note">${t('airSummaryNote')}</p>`;
  }

  async function render() {
    options.hidden = !toggleBox.checked;
    remove();
    if (!toggleBox.checked) { if (!checkbox('show-pop').checked && !checkbox('show-crime').checked) mapLegend.setTheme(); return; }
    // Une seule couche thématique à la fois
    ['show-pop', 'show-crime'].forEach((id) => { if (checkbox(id).checked) checkbox(id).click(); });
    data = data || await getJson('air.geojson');
    if (!toggleBox.checked) return;
    fillYears();
    document.dispatchEvent(new Event('air-ready')); // la fiche de commune reprend les années
    const myToken = ++token;
    if (street()) {
      streetPixels = null;
      summaryBox.innerHTML = '';
      const url = `${DATA}${STREET.dir}/${pollutant()}_${yearSelect.value}.png`;
      if (thr() === null) layer = L.imageOverlay(url, STREET.bbox, { pane: 'air', interactive: false }).addTo(map);
      readStreet(url, myToken);
      map.on('mousemove', onMoveStreet);
      map.on('mouseout', hideTip);
      legend();
      map.getPane('mask').style.opacity = 0;
      if (!window.__airStreetFitted) { window.__airStreetFitted = true; map.fitBounds(STREET.bbox, { padding: [10, 10] }); }
      return;
    }
    if (!cells) {
      cells = data.features.map((f) => {
        const xs = f.geometry.coordinates.flat(2).map((c) => c[0]);
        const ys = f.geometry.coordinates.flat(2).map((c) => c[1]);
        return { bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], polygons: f.geometry.coordinates, props: f.properties };
      });
    }
    const limit = thr();
    layer = L.geoJSON(data, { pane: 'air', interactive: false, style: (f) => {
      const v = value(f.properties);
      if (v === null) return { stroke: false, fillOpacity: 0 };
      return limit === null ? { color: '#fff', weight: 0.3, fillColor: COLORS[classOf(v)], fillOpacity: 0.72 }
        : { color: '#fff', weight: 0.3, fillColor: v > limit ? EXCEED : OK, fillOpacity: v > limit ? 0.75 : 0.35 };
    } }).addTo(map);
    summary().catch(console.error);
    map.on('mousemove', onMove);
    map.on('mouseout', hideTip);
    legend();
    map.getPane('mask').style.opacity = 0;
    GRID_BOUNDS = GRID_BOUNDS || layer.getBounds();
    if (!window.__airFitted && !selectedCommune) { window.__airFitted = true; map.fitBounds(GRID_BOUNDS, { padding: [20, 20] }); }
  }

  // Utilisé par la fenêtre d'adresse : mêmes seuils, mêmes données
  window.airApi = {
    LEGAL, BREAKS, STREET, RGB, COLORS,
    load: () => (data ? Promise.resolve(data) : getJson('air.geojson').then((json) => { data = json; return json; })),
  };

  [toggleBox, pollutantSelect, yearSelect, detailSelect, thresholdSelect].forEach((el) => el.addEventListener('change', () => render().catch(console.error)));
  // Pop. / criminalité colorent aussi les communes : une seule à la fois
  ['show-pop', 'show-crime'].forEach((id) => checkbox(id).addEventListener('change', (e) => { if (e.target.checked && toggleBox.checked) { toggleBox.checked = false; render().catch(console.error); } }));
  // Notes, tableau et légende sont construits en JavaScript : on les refait quand la langue change
  const infoText = document.getElementById('air-info');
  const showInfo = () => { infoText.textContent = t(`airInfo_${pollutantSelect.value}`); };
  pollutantSelect.addEventListener('change', showInfo);
  showInfo();
  onLanguage(() => { showInfo(); if (toggleBox.checked && data) render().catch(console.error); });
  onTerritory(() => { if (toggleBox.checked && data) render().catch(console.error); });
})();
