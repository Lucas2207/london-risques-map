// Logement par borough, ward et LSOA : parc de la Valuation Office Agency (2025, tous les logements) et recensement de 2021 (ménages).
// Données : scripts/build_logement.py (logement.json ; logement_lsoa.json chargé à la demande). Wards : estimations à partir des LSOA.
let housingData;
let housingSectors;
// Prix de vente (prix.json, scripts/build_prix.py) et loyers privés (loyers.json, scripts/build_loyers.py) : ajoutés à chaque zone, champs p et r
let priceInfo = {};
const addPrices = (kind, zones, prices) => Object.entries(prices || {}).forEach(([code, p]) => { if (zones[code]) zones[code].p = p; });
const housingReady = Promise.all([getJson('logement.json'), getJson('prix.json'), getJson('loyers.json')]).then(([d, prix, loyers]) => {
  ['communes', 'quartiers', 'ensembles'].forEach((kind) => addPrices(kind, d[kind], prix[kind]));
  // r = [loyer moyen, 1, 2, 3, 4 chambres et plus, appartements, évolution sur un an, surface médiane des appartements loués]
  const rent = (code) => (loyers.communes[code] ? [...loyers.communes[code], prix.surfaces[code]?.[1] ?? null] : null);
  Object.keys(d.communes).forEach((code) => { d.communes[code].r = rent(code); });
  d.ensembles.pc.r = rent('pc');
  priceInfo = { debut: prix.debut, fin: prix.fin, loyers: loyers.mois };
  housingData = d;
  document.dispatchEvent(new Event('housing-ready'));
  return d;
});
let sectorsHousingPromise;
const housingSectorsReady = () => {
  sectorsHousingPromise = sectorsHousingPromise || Promise.all([getJson('logement_lsoa.json'), getJson('prix_lsoa.json')]).then(([d, prix]) => {
    addPrices('secteurs', d.secteurs, prix.secteurs);
    housingSectors = d.secteurs;
    document.dispatchEvent(new Event('housing-ready'));
    return d;
  });
  return sectorsHousingPromise;
};
// kind : communes, quartiers, secteurs ou ensembles (paris = Inner London, pc = Grand Londres)
const housingOf = (kind, code) => (kind === 'secteurs' ? housingSectors?.[code] : housingData?.[kind]?.[code]) || null;
const housingRef = () => housingOf('ensembles', avgPc() ? 'pc' : 'paris');

// Indicateurs : pourcentages (part des logements ou des ménages) et moyennes
const HOUSING = (() => {
  const sum = (a) => a.reduce((s, v) => s + v, 0);
  const pct = (part, total) => (total ? (part / total) * 100 : null);
  const mean = (counts, values) => {
    const n = sum(counts);
    return n ? counts.reduce((s, c, i) => s + c * values[i], 0) / n : null;
  };
  const known = (d) => sum(d.ve.slice(0, 7)); // période de construction connue
  return {
    sum,
    dwellings: (d) => sum(d.vt),
    households: (d) => sum(d.occ),
    flats: (d) => pct(d.vt[0], sum(d.vt)),
    houses: (d) => pct(d.vt[1] + d.vt[2] + d.vt[3] + d.vt[4], sum(d.vt)),
    owned: (d) => pct(d.occ[0] + d.occ[1], sum(d.occ)),
    shared: (d) => pct(d.occ[2], sum(d.occ)),
    social: (d) => pct(d.occ[3] + d.occ[4], sum(d.occ)),
    council: (d) => pct(d.occ[3], sum(d.occ)),
    association: (d) => pct(d.occ[4], sum(d.occ)),
    private: (d) => pct(d.occ[5], sum(d.occ)),
    beds: (d) => mean(d.vc.slice(0, 6), [1, 2, 3, 4, 5, 6]),
    rooms: (d) => mean(d.pi, [1, 2, 3, 4, 5, 6, 7, 8, 9]),
    pre1919: (d) => pct(d.ve[0] + d.ve[1], known(d)),
    since2000: (d) => pct(d.ve[5] + d.ve[6], known(d)),
    // Jardins (ONS d'après Ordnance Survey, 2020) : j = [maisons, avec jardin, surface (m²), appartements, avec espace extérieur]
    garden: (d) => (d.j ? pct(d.j[1] + d.j[4], d.j[0] + d.j[3]) : null),
    gardenHouses: (d) => (d.j ? pct(d.j[1], d.j[0]) : null),
    gardenFlats: (d) => (d.j ? pct(d.j[4], d.j[3]) : null),
    gardenSize: (d) => (d.j && d.j[1] ? d.j[2] / d.j[1] : null),
    // Ventes : p = [ventes, £/m², prix médian, ventes d'appartements, £/m², ventes de maisons, £/m²]
    price: (d) => d.p?.[1] ?? null,
    priceFlats: (d) => d.p?.[4] ?? null,
    priceHouses: (d) => d.p?.[6] ?? null,
    pricePaid: (d) => d.p?.[2] ?? null,
    // Loyer mensuel moyen ; au m² : loyer moyen des appartements ÷ surface médiane des appartements loués (estimation)
    rent: (d) => d.r?.[0] ?? null,
    rentSqm: (d) => (d.r?.[5] && d.r[7] ? d.r[5] / d.r[7] : null),
    // Certificats de performance énergétique (EPC, dernier certificat de chaque logement) : f = [certificats, surface médiane,
    // surface moyenne, appartements, médiane, maisons, médiane, pièces habitables en moyenne, classes A à G]
    floor: (d) => d.f?.[1] ?? null,
    floorMean: (d) => d.f?.[2] ?? null,
    floorFlats: (d) => d.f?.[4] ?? null,
    floorHouses: (d) => d.f?.[6] ?? null,
    ratingAC: (d) => (d.f ? pct(d.f[8] + d.f[9] + d.f[10], sum(d.f.slice(8, 15))) : null),
    ratingEG: (d) => (d.f ? pct(d.f[12] + d.f[13] + d.f[14], sum(d.f.slice(8, 15))) : null),
    epcCoverage: (d) => (d.f && sum(d.vt) ? Math.min(100, pct(d.f[0], sum(d.vt))) : null),
  };
})();
// Indicateurs de la couche et du comparateur : [clé, libellé, unité]
const HOUSING_INDICATORS = [['price', 'hPrice', '£'], ['priceFlats', 'hPriceFlats', '£'], ['priceHouses', 'hPriceHouses', '£'], ['pricePaid', 'hPricePaid', '£'],
  ['rentSqm', 'hRentSqm', '£'], ['rent', 'hRent', '£'], ['flats', 'hFlatsPct', '%'], ['houses', 'hHousesPct', '%'], ['owned', 'hOwnedPct', '%'], ['social', 'hSocialPct', '%'],
  ['council', 'hCouncilPct', '%'], ['association', 'hAssociationPct', '%'], ['private', 'hPrivatePct', '%'], ['beds', 'hBedsAvg', ''],
  ['pre1919', 'hPre1919', '%'], ['since2000', 'hSince2000', '%'], ['garden', 'hGardenPct', '%'], ['gardenFlats', 'hGardenFlatsPct', '%'],
  ['gardenSize', 'hGardenSize', 'm²'], ['floor', 'hFloorMedian', 'm²'], ['floorFlats', 'hFloorFlats', 'm²'], ['floorHouses', 'hFloorHouses', 'm²'],
  ['ratingAC', 'hRatingAC', '%'], ['ratingEG', 'hRatingEG', '%']];
const monthText = (month) => (month ? new Date(`${month}-15`).toLocaleDateString(LOCALES[lang], { year: 'numeric', month: 'long' }) : '');
const pounds = (v, digits = 0) => (v === null || v === undefined ? '—' : `£${number(v, digits)}`);
const perSqm = (v) => (v === null || v === undefined ? '—' : `${pounds(Math.round(v))}/m² <small>(${pounds(Math.round(v / 10.7639))}/sq ft)</small>`);
const priceGap = (v, ref, against) => (v === null || !ref ? '' : `<br>${vsRegion(v, ref).replace(t('regionAvg'), t(against)).replace(/: ([\d\s.,\u202f\u00a0]+<\/span>)$/, ': £$1')}`);
const HOUSING_YEARS = (key) => (key.startsWith('price') ? `${monthText(priceInfo.debut)} – ${monthText(priceInfo.fin)}` : key.startsWith('rent') ? monthText(priceInfo.loyers)
  : ['floor', 'floorFlats', 'floorHouses', 'ratingAC', 'ratingEG'].includes(key) ? t('hEpcYears')
  : ['garden', 'gardenHouses', 'gardenFlats', 'gardenSize'].includes(key) ? 2020
  : ['flats', 'houses', 'beds', 'pre1919', 'since2000'].includes(key) ? 2025 : 2021);
// « 254 m² (2 734 sq ft) »
const housingArea = (m2) => (m2 === null || m2 === undefined ? '—' : `${number(Math.round(m2))} m² <small>(${number(Math.round(m2 * 10.7639))} sq ft)</small>`);

// « 64 % (5 120) ▲ +18 pts · Grand Londres : 46 % »
const housingPct = (v) => (v === null ? '—' : `${number(v, v < 10 ? 1 : 0)} %`);
// Écart calculé sur les valeurs affichées (arrondies), pour que « 24 % · moyenne 23 % » donne bien +1 pt
function housingGap(v, ref, unit = '%', against = 'regionAvg') {
  if (v === null || ref === null || ref === undefined) return '';
  const shown = (x) => Number(x.toFixed((unit === '%' && x >= 10) || unit === 'm²' ? 0 : 1));
  const gap = Number((shown(v) - shown(ref)).toFixed(1));
  const side = gap > 0 ? 'up' : gap < 0 ? 'down' : 'eq';
  const arrow = gap > 0 ? '▲' : gap < 0 ? '▼' : '=';
  return `<span class="vs"><span class="arrow ${side}">${arrow}</span> ${gap > 0 ? '+' : ''}${number(gap, 1)}${unit === '%' ? ` ${t(Math.abs(gap) > 1 ? 'hPts' : 'hPt')}` : ''}`
    + `${unit === 'm²' ? ' m²' : ''} · ${t(against)} : ${unit === '%' ? housingPct(ref) : unit === 'm²' ? `${number(Math.round(ref))} m²` : number(ref, 1)}</span>`;
}

// Fiche de borough (complète) ; wards : même contenu, chiffres estimés
function housingSectionHtml(d, kind) {
  if (!d) return `<p class="note">${t('loading')}</p>`;
  const H = HOUSING;
  const ref = housingRef();
  const total = H.sum(d.vt);
  const households = H.sum(d.occ);
  const share = (n, of) => `${housingPct(of ? (n / of) * 100 : null)} <small>(${number(n)})</small>`;
  const line = (label, html) => `<dt>${label}</dt><dd>${html}</dd>`;
  // Surfaces médianes : comparées à la médiane de l'ensemble
  const withGap = (key, html, unit = '%') => `${html}${ref ? `<br>${housingGap(H[key](d), H[key](ref), unit, key.startsWith('floor') ? 'regionMedian' : 'regionAvg')}` : ''}`;
  const known = H.sum(d.ve.slice(0, 7));
  const periods = ['hP0', 'hP1', 'hP2', 'hP3', 'hP4', 'hP5', 'hP6'].map((key, i) => `<tr><td>${t(key)}</td><td>${share(d.ve[i], known)}</td></tr>`).join('');
  const beds = ['1', '2', '3', '4', '5', '6+'].map((label, i) => `<td>${housingPct(H.sum(d.vc.slice(0, 6)) ? (d.vc[i] / H.sum(d.vc.slice(0, 6))) * 100 : null)}</td>`).join('');
  const prices = d.p ? `<p class="sub">${t('hSales')} (${HOUSING_YEARS('price')})</p><dl class="facts">`
    + line(t('hPriceShort'), `${perSqm(H.price(d))}${priceGap(H.price(d), ref && H.price(ref), 'regionMedian')}`)
    + (d.p[4] ? line(t('hFlats'), `${perSqm(d.p[4])} <small>· ${number(d.p[3])} ${t('hSalesWord')}</small>`) : '')
    + (d.p[6] ? line(t('hHouses'), `${perSqm(d.p[6])} <small>· ${number(d.p[5])} ${t('hSalesWord')}</small>`) : '')
    + line(t('hPricePaidShort'), `${pounds(d.p[2])}${priceGap(H.pricePaid(d), ref && H.pricePaid(ref), 'regionMedian')}`)
    + `</dl><p class="note">${t('hPriceNote')}</p>` : '';
  const rents = d.r ? `<p class="sub">${t('hRents')} (${HOUSING_YEARS('rent')})</p><dl class="facts">`
    + line(t('hRentShort'), `${pounds(d.r[0])}${t('perMonth')}${priceGap(d.r[0], ref && H.rent(ref), 'regionAvg')}${d.r[6] === null ? '' : `<br><small>${d.r[6] > 0 ? '+' : ''}${number(d.r[6], 1)} % ${t('overYear')}</small>`}`)
    + line(t('hRentSqmShort'), `${pounds(H.rentSqm(d), 1)}/m²${t('perMonth')} <small>(${t('estimate')})</small>`)
    + `</dl><table class="series"><tr><th>${t('hBedrooms')}</th>${['1', '2', '3', '4+'].map((b) => `<th>${b}</th>`).join('')}</tr><tr><td></td>${d.r.slice(1, 5).map((v) => `<td>${pounds(v)}</td>`).join('')}</tr></table>`
    + `<p class="note">${t('hRentNote')}</p>` : kind === 'communes' ? `<p class="note">${t('hRentNone')}</p>` : '';
  return prices + rents + `<p class="sub">${t('hStock')}</p><dl class="facts">`
    + line(t('hTotal'), number(total))
    + line(t('hFlats'), withGap('flats', share(d.vt[0], total)))
    + line(t('hHouses'), withGap('houses', share(d.vt[1] + d.vt[2] + d.vt[3] + d.vt[4], total))
      + `<br><small>${t('hTerraced')} ${housingPct(total ? (d.vt[1] / total) * 100 : null)} · ${t('hSemi')} ${housingPct(total ? (d.vt[2] / total) * 100 : null)}`
      + ` · ${t('hDetached')} ${housingPct(total ? (d.vt[3] / total) * 100 : null)} · ${t('hBungalow')} ${housingPct(total ? (d.vt[4] / total) * 100 : null)}</small>`)
    + (d.vt[5] ? line(t('hOther'), share(d.vt[5], total)) : '')
    + line(t('hBedsAvg'), withGap('beds', number(H.beds(d), 1), ''))
    + '</dl>'
    + `<table class="series"><tr><th>${t('hBedrooms')}</th>${['1', '2', '3', '4', '5', '6+'].map((b) => `<th>${b}</th>`).join('')}</tr><tr><td></td>${beds}</tr></table>`
    + `<table class="series"><tr><th>${t('hBuilt')}</th><th>${t('hShare')}</th></tr>${periods}</table>`
    + `<p class="sub">${t('hTenure')}</p><dl class="facts">`
    + line(t('hTotalHouseholds'), number(households))
    + line(t('hOwned'), withGap('owned', share(d.occ[0] + d.occ[1], households))
      + `<br><small>${t('hOutright')} ${housingPct(households ? (d.occ[0] / households) * 100 : null)} · ${t('hMortgage')} ${housingPct(households ? (d.occ[1] / households) * 100 : null)}</small>`)
    + line(t('hShared'), share(d.occ[2], households))
    + line(t('hSocial'), withGap('social', share(d.occ[3] + d.occ[4], households))
      + `<br><small>${t('hCouncil')} ${housingPct(households ? (d.occ[3] / households) * 100 : null)} · ${t('hAssociation')} ${housingPct(households ? (d.occ[4] / households) * 100 : null)}</small>`)
    + line(t('hPrivate'), withGap('private', share(d.occ[5], households)))
    + (d.occ[6] ? line(t('hFree'), share(d.occ[6], households)) : '')
    + line(t('hRoomsAvg'), withGap('rooms', number(H.rooms(d), 1), ''))
    + '</dl>'
    + (d.j ? `<p class="sub">${t('hGardens')}</p><dl class="facts">`
      + line(t('hGardenAll'), withGap('garden', housingPct(H.garden(d))))
      + line(t('hGardenHouses'), withGap('gardenHouses', housingPct(H.gardenHouses(d))))
      + line(t('hGardenFlats'), withGap('gardenFlats', housingPct(H.gardenFlats(d))))
      + line(t('hGardenSizeAvg'), withGap('gardenSize', housingArea(H.gardenSize(d)), 'm²'))
      + (d.jm ? line(t('hGardenSizeMedian'), housingArea(d.jm)) : '')
      + `</dl><p class="note">${t('hGardenNote')}</p>` : '')
    + (d.f ? `<p class="sub">${t('hEpc')}</p><dl class="facts">`
      + line(t('hEpcCount'), `${number(d.f[0])} <small>(${housingPct(H.epcCoverage(d))} ${t('hEpcOfHomes')})</small>`)
      + line(t('hFloorMedianShort'), withGap('floor', housingArea(H.floor(d)), 'm²'))
      + (d.f[4] ? line(t('hFloorFlatsShort'), withGap('floorFlats', housingArea(d.f[4]), 'm²')) : '')
      + (d.f[6] ? line(t('hFloorHousesShort'), withGap('floorHouses', housingArea(d.f[6]), 'm²')) : '')
      + line(t('hFloorMeanShort'), housingArea(H.floorMean(d)))
      + line(t('hRatingACShort'), withGap('ratingAC', housingPct(H.ratingAC(d))))
      + line(t('hRatingEGShort'), withGap('ratingEG', housingPct(H.ratingEG(d))))
      + '</dl>'
      + `<table class="series"><tr><th>${t('hRating')}</th>${'ABCDEFG'.split('').map((r) => `<th>${r}</th>`).join('')}</tr>`
      + `<tr><td></td>${d.f.slice(8, 15).map((n) => `<td>${housingPct(H.sum(d.f.slice(8, 15)) ? (n / H.sum(d.f.slice(8, 15))) * 100 : null)}</td>`).join('')}</tr></table>`
      + `<p class="note">${t('hEpcNote')}</p>` : '')
    + (kind === 'quartiers' ? `<p class="note">${t('hWardNote')}</p>` : '')
    + `<p class="note">${t('hNote')}</p>`;
}

// Fenêtre d'un ward : trois lignes
function housingLinesHtml(d) {
  if (!d) return '';
  const H = HOUSING;
  return `${d.p ? `${t('hPricePopup')} : ${perSqm(d.p[1])} · ${number(d.p[0])} ${t('hSalesWord')}<br>` : ''}${t('hDwellings')} : ${number(H.dwellings(d))} (${t('hFlats').toLowerCase()} ${housingPct(H.flats(d))}, ${t('hHouses').toLowerCase()} ${housingPct(H.houses(d))})<br>`
    + `${t('hTenureShort')} : ${t('hOwned').toLowerCase()} ${housingPct(H.owned(d))}, ${t('hSocial').toLowerCase()} ${housingPct(H.social(d))}, ${t('hPrivate').toLowerCase()} ${housingPct(H.private(d))}<br>`
    + `${t('hBedsAvg')} : ${number(H.beds(d), 1)} · ${t('hPre1919Short')} : ${housingPct(H.pre1919(d))}<br>`
    + (d.f ? `${t('hFloorShort')} : ${housingArea(H.floor(d))} · ${t('hRatingACPopup')} : ${housingPct(H.ratingAC(d))}<br>` : '')
    + (d.j ? `${t('hGardenShort')} : ${housingPct(H.garden(d))} (${t('hHouses').toLowerCase()} ${housingPct(H.gardenHouses(d))}, ${t('hFlats').toLowerCase()} ${housingPct(H.gardenFlats(d))})<br>` : '');
}

// Couche : un indicateur par borough, ward ou LSOA
(() => {
  const box = checkbox('show-housing');
  const options = document.getElementById('housing-options');
  const indicatorSelect = document.getElementById('housing-indicator');
  const levelSelect = document.getElementById('housing-level');
  const COLORS = ['#fde3c8', '#fdcc9a', '#fdb170', '#fb924a', '#f0712b', '#d95314', '#a63603'];
  map.createPane('housing').style.zIndex = 394;
  let layer;
  let outlines;

  function fillIndicators() {
    const value = indicatorSelect.value || 'price';
    indicatorSelect.innerHTML = HOUSING_INDICATORS.map(([key, label]) => `<option value="${key}"${key === value ? ' selected' : ''}>${t(label)}</option>`).join('');
  }

  function remove() {
    if (layer) map.removeLayer(layer);
    if (outlines) map.removeLayer(outlines);
    layer = null;
  }

  async function render() {
    options.hidden = !box.checked;
    remove();
    if (!box.checked) return;
    const key = indicatorSelect.value;
    // Loyers : publiés par borough seulement
    [...levelSelect.options].forEach((o) => { o.disabled = key.startsWith('rent') && o.value !== 'communes'; });
    if (key.startsWith('rent')) levelSelect.value = 'communes';
    const level = levelSelect.value;
    const [, label, unit] = HOUSING_INDICATORS.find(([k]) => k === key);
    await housingReady;
    let features;
    if (level === 'communes') features = communes.map((c) => c.layer.feature);
    else if (level === 'quartiers') { await quartersReady; features = quartersData.features.filter((f) => inTerritory(f.properties)); }
    else { const [sectors] = await Promise.all([sectorsReady(), housingSectorsReady()]); features = sectors.features.filter((f) => inTerritory(f.properties)); }
    // Réglages changés pendant le chargement
    if (!box.checked || levelSelect.value !== level || indicatorSelect.value !== key) return;
    const codeOf = (f) => (level === 'communes' ? f.properties.NISCODE : f.properties.code);
    const valueOf = (f) => { const d = housingOf(level, codeOf(f)); return d ? HOUSING[key](d) : null; };
    const values = features.map(valueOf).filter((v) => v !== null).sort((a, b) => a - b);
    const scale = classScale(values, COLORS, { minStep: unit === '' ? 0.1 : 1, max: unit === '%' ? 100 : Infinity });
    const colorOf = (v) => (v === null ? '#d1d5db' : scale.colorOf(v));
    const format = (v) => (unit === '%' ? housingPct(v) : unit === 'm²' ? `${number(Math.round(v))} m²` : unit === '£' ? pounds(v, key === 'rentSqm' ? 1 : 0) : number(v, 1));
    const nameOf = (f) => (level === 'communes' ? communeName(f.properties) : level === 'quartiers' ? quarterName(f.properties) : f.properties.nom[lang] || f.properties.nom.fr);
    remove();
    layer = L.geoJSON({ type: 'FeatureCollection', features }, {
      pane: 'housing', ...areaRenderer('housing', level),
      // Couleurs fondues avec le fond (style.css, mix-blend-mode) : rues et noms restent lisibles
      style: (f) => ({ color: '#fff', weight: level === 'communes' ? 1 : 0.5, opacity: 0.6, fillOpacity: 0.75, fillColor: colorOf(valueOf(f)) }),
      onEachFeature: (f, l) => l.bindTooltip(() => `<b>${nameOf(f)}</b><br>${t(label)} : ${format(valueOf(f))}`, { sticky: true }),
    }).addTo(map);
    if (level !== 'communes') {
      outlines = L.geoJSON(communesLayer.toGeoJSON(), { pane: 'housing', ...areaRenderer('housing', level), interactive: false, style: { color: '#111827', weight: 1.6, fill: false } }).addTo(map);
    }
    mapLegend.setTheme(`${t(label)}<br>${t(`hLevel_${level}`)}, ${HOUSING_YEARS(key)}${rangeHtml(values, format)}`, scale.classes(unit && unit !== '£' ? ` ${unit}` : ''));
  }

  box.addEventListener('change', () => {
    if (!box.checked) mapLegend.setTheme();
    render().catch(console.error);
  });
  [levelSelect, indicatorSelect].forEach((el) => el.addEventListener('change', () => render().catch(console.error)));
  fillIndicators();
  onLanguage(() => { fillIndicators(); if (box.checked) render().catch(console.error); });
  onTerritory(() => { if (box.checked) render().catch(console.error); });
})();
