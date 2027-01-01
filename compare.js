// Comparateur : boroughs entre eux, wards entre eux, LSOA entre eux, ou dans le temps (années × boroughs / ensemble du territoire).
// Une « colonne » = un territoire à une année. Tableau et cartes côte à côte lisent les mêmes colonnes.
// Un territoire = { id, type, name(), searchNames, area, popAt(year), crimeAt(indicator, year) } ;
// d'autres villes pourront suivre le même modèle (docs/extension.md).
let pickTerritory = () => false; // remplacé ici ; appelé par les noms cliquables de la carte (labels.js)

(() => {
  const MAX = 4;
  // Dans le temps : toutes les années de criminalité (2021-2025) tiennent dans le tableau
  const yearsMax = () => Math.max(MAX, crimeData ? crimeData.annees.length : 0);
  const crimeYears = () => (crimeData ? [...crimeData.annees] : [BASE_YEAR]);
  const COLORS = ['#d95f02', '#1b9e77', '#7570b3', '#e7298a'];
  const BASE_YEAR = QUARTER_YEAR; // wards et LSOA n'ont que la population de mi-2025
  const SECTOR_YEAR = QUARTER_YEAR;
  const SINGLE = ['quarter', 'sector']; // niveaux sans criminalité ni série temporelle
  const panel = document.getElementById('compare');
  const state = { mode: 'territories', level: 'commune', chosen: [], scopes: [], years: [], year: BASE_YEAR, metric: 'rate', highlight: true, picking: false };
  let query = '';
  let message = '';
  let region;
  let highlightLayer = null;

  const plain = (s) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
  const typeOf = (id) => (id === 'r' ? 'region' : id[0] === 'q' ? 'quarter' : id[0] === 's' ? 'sector' : 'commune');
  const onlyYear = (type) => (type === 'sector' ? SECTOR_YEAR : BASE_YEAR);

  // ---- Territoires -------------------------------------------------------------------------
  const communeTerritory = ({ properties: p, layer }) => ({
    id: `c:${p.NISCODE}`, type: 'commune', code: p.NISCODE, name: () => communeName(p), feature: () => layer.feature,
    searchNames: [p.NAMEFRE, p.NAMEEN, p.NOMOFF, ...(p.NUM ? [String(p.NUM)] : p.CP || [])],
    area: p.AREA / 1e6,
    popAt: (year) => (population.annees.includes(year) ? getPopulation(p.NISCODE, year) : null),
    ratePopAt: (year) => getPopulation(p.NISCODE, year),
    crimeAt: (indicator, year) => (crimeData.annees.includes(year) ? crimeData.communes[p.NISCODE][indicator][crimeData.annees.indexOf(year)] : null),
    stops: () => stopsOf('communes', p.NISCODE),
    housing: () => housingOf('communes', p.NISCODE),
  });
  const quarterTerritory = (feature) => {
    const p = feature.properties;
    return {
      id: `q:${p.code}`, type: 'quarter', code: p.code, name: () => quarterName(p), feature: () => feature, commune: communeOfQuarter(p),
      searchNames: Object.values(p.noms), area: p.superficie, popAt: (year) => (year === BASE_YEAR ? p.population : null), density: p.densite,
      crimeAt: () => null, stops: () => stopsOf('quartiers', String(p.code)), housing: () => housingOf('quartiers', String(p.code)),
    };
  };
  const sectorTerritory = (feature) => {
    const p = feature.properties;
    return {
      id: `s:${p.code}`, type: 'sector', code: p.code, name: () => p.nom[lang] || p.nom.fr, feature: () => feature, commune: p.commune,
      searchNames: [p.nom.fr, p.code], area: p.superficie, popAt: (year) => (year === SECTOR_YEAR ? p.population : null), density: p.densite,
      crimeAt: () => null, stops: () => null, housing: () => housingOf('secteurs', p.code),
    };
  };
  const regionTerritory = () => ({
    id: 'r', type: 'region', name: () => t('regionWhole'), searchNames: [t('regionWhole'), 'London', 'Londres', 'Inner London', ...(avgPc() ? ['Greater London', 'Grand Londres', 'Outer London'] : [])],
    area: refCommunes().reduce((sum, c) => sum + c.properties.AREA / 1e6, 0),
    popAt: (year) => (population.annees.includes(year) ? refCommunes().reduce((sum, c) => sum + getPopulation(c.properties.NISCODE, year), 0) : null),
    // Valeur nulle (City of London pour les indicateurs regroupés par sa police) : écartée aussi de la population
    ratePopAt: (year, indicator) => refCommunes().filter((c) => !indicator || !crimeData.annees.includes(year)
      || crimeData.communes[c.properties.NISCODE][indicator][crimeData.annees.indexOf(year)] !== null)
      .reduce((sum, c) => sum + getPopulation(c.properties.NISCODE, year), 0),
    crimeAt: (indicator, year) => (crimeData.annees.includes(year)
      ? refCommunes().reduce((sum, c) => sum + (crimeData.communes[c.properties.NISCODE][indicator][crimeData.annees.indexOf(year)] || 0), 0) : null),
    // Ensemble : chaque station une fois (pas la somme des communes)
    stops: () => regionStops(),
    housing: () => housingRef(),
  });
  const territoriesOf = (type) => {
    if (type === 'commune') return communes.map(communeTerritory);
    if (type === 'quarter') return (quartersData?.features || []).map(quarterTerritory);
    if (type === 'sector') return (sectorsData?.features || []).filter((f) => inTerritory(f.properties)).map(sectorTerritory);
    return [regionTerritory()];
  };
  const find = (id) => territoriesOf(typeOf(id)).find((x) => x.id === id);
  const byName = (a, b) => a.name().localeCompare(b.name(), lang, { numeric: true });
  // Années proposées : population 2018-2025 et criminalité 2021-2025 (les cases sans donnée restent vides)
  const allYears = () => [...new Set([...population.annees, ...(crimeData ? crimeData.annees : [])])].sort();

  // Colonnes à comparer
  function columns() {
    if (state.mode === 'time') {
      const scopes = state.scopes.map(find).filter(Boolean);
      return scopes.flatMap((territory, i) => [...state.years].sort().map((year) => ({ territory, year, color: COLORS[i] })));
    }
    return state.chosen.map(find).filter(Boolean).map((territory, i) => ({ territory, year: state.year, color: COLORS[i] }));
  }

  // ---- Valeurs -------------------------------------------------------------------------------
  const show = (v, digits = 0) => (v === null || v === undefined || Number.isNaN(v) ? '—' : number(v, digits));
  const crimeDigits = (v) => (v !== null && v < 1 ? 2 : v < 10 ? 1 : 0);
  function crimeValue({ territory, year }, indicator) {
    const count = territory.crimeAt(indicator, year);
    if (count === null || !crimeData) return null;
    if (state.metric === 'count') return count;
    if (state.metric === 'km2') return count / territory.area;
    return (count / (territory.ratePopAt ? territory.ratePopAt(year, indicator) : territory.popAt(year))) * 1000;
  }
  const densityValue = ({ territory, year }) => {
    if (territory.density !== undefined) return year === onlyYear(territory.type) ? territory.density : null;
    const pop = territory.popAt(year);
    return pop === null ? null : pop / territory.area;
  };

  // Lignes communes au tableau et aux cartes : { label, values, digits | crime, group }
  function rows(cols, ref) {
    const all = ref ? [ref, ...cols] : cols;
    const list = [
      { label: t('inhabitants'), values: all.map((c) => c.territory.popAt(c.year)), digits: 0, trend: true },
      { label: `${t('area')} (km²)`, values: all.map((c) => c.territory.area), digits: 2 },
      { label: t('density'), values: all.map(densityValue), digits: 0, vs: true, trend: true },
    ];
    if (crimeData && cols.some((c) => !SINGLE.includes(c.territory.type))) {
      list.push({ group: t('crime') });
      Object.keys(crimeData.indicateurs).forEach((key) => list.push({ label: t(`ind_${key}`), values: all.map((c) => crimeValue(c, key)), crime: true, vs: state.metric !== 'count', trend: true }));
    }
    // Transports en commun (réseau actuel, indépendant de l'année) : pas pour les IRIS
    if (stopStats && cols.some((c) => c.territory.type !== 'sector')) {
      const stop = (c, k) => c.territory.stops?.()?.[k] ?? null;
      list.push({ group: t('transportStops'), plain: true });
      list.push({ label: t('stopsAll'), values: all.map((c) => stop(c, 'total')), digits: 0 });
      list.push({ label: t('stopsMetro'), values: all.map((c) => stop(c, 'metro')), digits: 0 });
      list.push({ label: t('stopsRailPlus'), values: all.map((c) => (stop(c, 'rer') === null ? null : stop(c, 'rer') + stop(c, 'transilien'))), digits: 0 });
      list.push({ label: t('stopsTram'), values: all.map((c) => stop(c, 'tram')), digits: 0 });
      list.push({ label: t('stopsBus'), values: all.map((c) => stop(c, 'bus')), digits: 0 });
      list.push({ label: t('stopsLines'), values: all.map((c) => stop(c, 'lignes')), digits: 0 });
      list.push({ label: t('stopsPerKm2'), values: all.map((c) => (stop(c, 'total') === null ? null : stop(c, 'total') / c.territory.area)), digits: 1, vs: true });
    }
    // Logement (VOA 2025, recensement 2021) : même valeur quelle que soit l'année ; wards estimés à partir des LSOA
    if (housingData && state.mode === 'territories') {
      if (cols.some((c) => c.territory.type === 'sector')) housingSectorsReady();
      const value = (c, key) => { const d = c.territory.housing?.(); return d ? HOUSING[key](d) : null; };
      list.push({ group: t('housing'), plain: true });
      list.push({ label: t('hDwellings'), values: all.map((c) => value(c, 'dwellings')), digits: 0 });
      HOUSING_INDICATORS.forEach(([key, label, unit]) => list.push({ label: t(label), values: all.map((c) => value(c, key)), digits: unit === '' || key === 'rentSqm' ? 1 : 0, vs: true }));
    }
    // Écoles et commerces alimentaires (relevé actuel)
    if (state.mode === 'territories' && Object.values(AMENITIES).every((def) => def.counts)) {
      const LEVELS = { commune: 'communes', quarter: 'quartiers', sector: 'secteurs', region: 'ensembles' };
      const counts = (c, id) => amenityCounts(id, LEVELS[c.territory.type], c.territory.code);
      list.push({ group: t('amenitiesTitle'), plain: true });
      GROUPED_AMENITIES.forEach((id) => {
        const def = AMENITIES[id];
        list.push({ label: t(def.title), values: all.map((c) => amenityTotal(counts(c, id))), digits: 0 });
        list.push({ label: `${t(def.title)}, ${t('per10k').toLowerCase()}`, values: all.map((c) => { const people = c.territory.popAt(c.year); return people ? (amenityTotal(counts(c, id)) / people) * 1e4 : null; }), digits: 1, vs: true });
      });
      list.push({ label: t('shop_supermarche'), values: all.map((c) => counts(c, 'shops')[0]), digits: 0 });
      ['hospitals', 'embassies'].forEach((id) => {
        const def = AMENITIES[id];
        list.push({ group: t(def.title), plain: true });
        list.push({ label: t(`${id}All`), values: all.map((c) => amenityTotal(counts(c, id))), digits: 0 });
        if (def.per) list.push({ label: `${t(`${id}All`)}, ${t('per100k').toLowerCase()}`, values: all.map((c) => { const people = c.territory.popAt(c.year); return people ? (amenityTotal(counts(c, id)) / people) * def.per : null; }), digits: 1, vs: true });
        def.kindList.forEach((kind, i) => list.push({ label: t(`place_${kind}`), values: all.map((c) => counts(c, id)[i]), digits: 0 }));
      });
      if (supply.points) {
        const placed = (c) => supplyCounts(LEVELS[c.territory.type], c.territory.code);
        const official = (c) => supplyOfficial(LEVELS[c.territory.type], c.territory.code);
        const rate = (n, c) => { const people = c.territory.popAt(c.year); return people && n !== undefined ? (n / people) * 1e5 : null; };
        list.push({ group: t('supply'), plain: true });
        list.push({ label: t('fuelStations'), values: all.map((c) => placed(c)[0]), digits: 0 });
        list.push({ label: `${t('fuelStations')}, ${t('per100k').toLowerCase()}`, values: all.map((c) => rate(placed(c)[0], c)), digits: 1, vs: true });
        // Nombre officiel de bornes : publié par borough seulement
        if (cols.some((c) => official(c))) {
          list.push({ label: t('evOfficial'), values: all.map((c) => official(c)?.[0] ?? null), digits: 0 });
          list.push({ label: `${t('evOfficial')}, ${t('per100k').toLowerCase()}`, values: all.map((c) => rate(official(c)?.[0], c)), digits: 0, vs: true });
          list.push({ label: t('evOfficialFast'), values: all.map((c) => official(c)?.[1] ?? null), digits: 0 });
        }
      }
    }
    return list;
  }

  const colName = (c) => c.territory.name();
  const colTitle = (c) => (state.mode === 'time' ? `${colName(c)} · ${c.year}` : colName(c));
  const select = (name, options, value) => `<select data-setting="${name}">${options.map(([v, label]) => `<option value="${v}"${String(v) === String(value) ? ' selected' : ''}>${label}</option>`).join('')}</select>`;
  const metricSelect = () => select('metric', [['rate', t('rate')], ['count', t('count')], ['km2', t('km2')]], state.metric);
  const yearSelect = () => select('year', (SINGLE.includes(state.level) && state.mode === 'territories' ? [onlyYear(state.level)] : allYears().reverse()).map((y) => [y, y]), state.year);

  // ▲ rouge / ▼ bleue : valeur au-dessus / en dessous de la Région (écart ≥ 1 %, pourcentage au survol)
  function gapArrow(value, reference, against = t('regionAvg')) {
    if (value === null || value === undefined || !reference) return '';
    const gap = Math.round((value / reference - 1) * 100);
    if (Math.abs(gap) < 1) return '';
    return `<span class="arrow ${gap > 0 ? 'up' : 'down'}" title="${gap > 0 ? '+' : ''}${number(gap)} % · ${against}">${gap > 0 ? '▲' : '▼'}</span> `;
  }
  // Dans le temps : évolution entre la première et la dernière année (en %), colonne ajoutée quand un seul territoire est suivi
  function change(first, last) {
    if (first === null || first === undefined || last === null || last === undefined || !first) return '—';
    const gap = Math.round((last / first - 1) * 100);
    return `<span class="${gap > 0 ? 'up' : gap < 0 ? 'down' : ''}">${gap > 0 ? '+' : ''}${number(gap)} %</span>`;
  }

  function table(cols) {
    if (!cols.length) return '';
    const head = cols.map((c) => `<th scope="col" style="--col:${c.color}">${state.mode === 'time' ? `${colName(c)}<br>${c.year}` : colName(c)}`
      + `${state.mode === 'territories' ? `<button type="button" class="remove" data-remove="${c.territory.id}" title="${t('remove')}" aria-label="${t('remove')} ${colName(c)}">×</button>` : ''}</th>`).join('');
    // Colonne de référence : la Région entière (sauf si elle est déjà comparée)
    const ref = state.mode === 'territories' && !cols.some((c) => c.territory.type === 'region') ? { territory: regionTerritory(), year: state.year } : null;
    const refHead = ref ? `<th scope="col" class="ref">${t('regionColumn')}</th>` : '';
    // Dans le temps : chaque année comparée à la première année du même territoire ; un seul territoire : colonne d'évolution
    const time = state.mode === 'time';
    const firstOf = cols.map((c) => cols.findIndex((o) => o.territory.id === c.territory.id));
    const trend = time && new Set(cols.map((c) => c.territory.id)).size === 1 && cols.length >= 2;
    const trendHead = trend ? `<th scope="col" class="change">${t('changeColumn')}<br>${cols[0].year}→${cols[cols.length - 1].year}</th>` : '';
    const arrow = (r, v, i) => {
      if (time) return r.trend && i !== firstOf[i] ? gapArrow(v, r.values[firstOf[i]], `${t('vsYear')} ${cols[firstOf[i]].year}`) : '';
      return ref && i > 0 && r.vs ? gapArrow(v, r.values[0]) : '';
    };
    const body = rows(cols, ref).map((r) => {
      if (r.group) return `<tr class="group"><th colspan="${cols.length + (ref ? 2 : 1) + (trend ? 1 : 0)}">${r.group}${r.plain ? '' : ` ${metricSelect()}`}</th></tr>`;
      return `<tr><th scope="row">${r.label}</th>${r.values.map((v, i) => `<td${ref && i === 0 ? ' class="ref"' : ''}>${arrow(r, v, i)}${show(v, r.crime ? crimeDigits(v) : r.digits)}</td>`).join('')}`
        + `${trend ? `<td class="change">${r.trend ? change(r.values[0], r.values[r.values.length - 1]) : ''}</td>` : ''}</tr>`;
    }).join('');
    const single = cols.some((c) => SINGLE.includes(c.territory.type));
    const sectors = cols.some((c) => c.territory.type === 'sector');
    const notes = [
      single ? t('noQuarterCrime') : '',
      sectors ? t('sectorYearOnly') : (single && state.year !== BASE_YEAR ? t('quarterYearOnly') : t('crimeYears')),
      t(sectors ? 'compareCareSectors' : 'compareCare'), crimeData ? t('crimeNote') : '', stopStats ? t('stopsNote') : '', housingData && state.mode === 'territories' ? `${t('hNote')}${cols.some((c) => c.territory.type === 'quarter') ? ` ${t('hWardNote')}` : ''}` : '', `${t('srcPop')} · ${t('srcQuarters')}${sectors ? ` · ${t('srcSectors')}` : ''} · ${t('srcCrime')}`,
    ].filter(Boolean).map((n) => `<p class="note">${n}</p>`).join('');
    return `<table class="compare-table"><thead><tr><td></td>${refHead}${head}${trendHead}</tr></thead><tbody>${body}</tbody></table>${notes}`;
  }

  // ---- Sélection ---------------------------------------------------------------------------
  // Territoires proposés : toujours du même type que ceux déjà choisis
  const selection = () => (state.mode === 'time' ? state.scopes : state.chosen);
  const pool = () => {
    if (state.mode === 'time') return [regionTerritory(), ...territoriesOf('commune').sort(byName)].filter((x) => !state.scopes.includes(x.id));
    return territoriesOf(state.level).sort(byName).filter((x) => !state.chosen.includes(x.id));
  };

  function dropdown() {
    const items = pool();
    const option = (x) => `<option value="${x.id}">${x.name()}</option>`;
    let html;
    if (state.mode === 'territories' && SINGLE.includes(state.level)) {
      const groups = new Map();
      items.forEach((x) => { if (!groups.has(x.commune)) groups.set(x.commune, []); groups.get(x.commune).push(x); });
      const named = [...groups.keys()].map((code) => ({ code, props: communes.find((c) => c.properties.NISCODE === code)?.properties }));
      html = named.filter((g) => g.props).sort((a, b) => communeName(a.props).localeCompare(communeName(b.props), lang, { numeric: true }))
        .map((g) => `<optgroup label="${communeName(g.props)}">${groups.get(g.code).sort(byName).map(option).join('')}</optgroup>`).join('')
        + named.filter((g) => !g.props).map((g) => groups.get(g.code).sort(byName).map(option).join('')).join('');
    } else html = items.map(option).join('');
    return `<select id="compare-select" aria-label="${t('pickList')}"><option value="">${t('pickList')}</option>${html}</select>`;
  }

  function matches() {
    const q = plain(query.trim());
    if (!q) return '';
    const found = pool().filter((x) => x.searchNames.some((n) => plain(n).includes(q)))
      .sort((a, b) => plain(b.name()).startsWith(q) - plain(a.name()).startsWith(q)).slice(0, 8);
    return found.length ? found.map((x) => `<li><button type="button" data-pick="${x.id}">${x.name()} <small>${t(x.type === 'region' ? 'typeRegion' : x.type)}</small></button></li>`).join('')
      : `<li class="note">${t('noMatch')}</li>`;
  }

  function picker() {
    if (selection().length >= MAX) return `<p class="note">${t('compareFull')} ${t('pickRemoveHint')}</p>`;
    const communeClick = state.mode === 'time' || state.level === 'commune';
    return `<div class="row">${dropdown()}</div>`
      + `<input type="search" id="compare-input" placeholder="${t('compareInput')}" aria-label="${t('compareInput')}" autocomplete="off"><ul id="compare-list">${matches()}</ul>`
      + `<p class="note">${communeClick ? t('pickingCommune') : state.level === 'sector' ? t('pickingSector') : t('pickingQuarter')}</p>`;
  }

  function controls() {
    const seg = (name, items, value) => `<div class="seg" role="group">${items.map(([v, label]) => `<button type="button" data-${name}="${v}" aria-pressed="${String(v) === String(value)}">${label}</button>`).join('')}</div>`;
    let html = `<div class="row">${seg('mode', [['territories', t('modeTerritories')], ['time', t('modeTime')]], state.mode)}</div>${averageSelectHtml()}`;
    if (state.mode === 'territories') {
      html += `<div class="row">${seg('level', [['commune', t('communes')], ['quarter', t('pluralQuarters')], ['sector', t('pluralSectors')]], state.level)}<label class="inline">${t('year')} ${yearSelect()}</label></div>`;
    } else {
      html += `<p class="note">${t('timeHelp')}</p><div class="years"><b>${t('yearsPick')}</b> `
        + `${allYears().map((y) => `<label class="inline"><input type="checkbox" data-year="${y}"${state.years.includes(y) ? ' checked' : ''}> ${y}</label>`).join(' ')}</div>`
        + `<b>${t('scopesPick')}</b>${state.scopes.length ? `<div class="chips">${state.scopes.map((id, i) => `<span class="chip" style="border-color:${COLORS[i]}">${find(id)?.name() || id}<button type="button" data-remove="${id}" aria-label="${t('remove')}">×</button></span>`).join('')}</div>` : ''}`;
    }
    return html;
  }

  function actions(cols) {
    const ok = cols.length >= 2 && cols.length <= (state.mode === 'time' ? yearsMax() : MAX);
    return `<div class="row actions"><label class="inline"><input type="checkbox" data-highlight${state.highlight ? ' checked' : ''}> ${t('highlightOnMap')}</label>`
      + `<button type="button" class="action" data-side${ok ? '' : ' disabled'}>${t('sideBySide')}</button>`
      + `${state.mode === 'time' ? `<button type="button" class="action" data-region-years>${t('splitOpen')}</button>` : ''}</div>`
      + (cols.length && !ok ? `<p class="note">${t('sideNeedTwo')}</p>` : '');
  }

  // ---- Surlignage sur la carte principale ------------------------------------------------
  // La carte ne bouge pas : la sélection est surlignée là où elle est, sans recadrage
  function drawHighlight() {
    if (highlightLayer) { map.removeLayer(highlightLayer); highlightLayer = null; }
    if (panel.hidden || !state.highlight) return;
    const seen = new Set();
    const group = L.featureGroup();
    columns().forEach((c) => {
      if (seen.has(c.territory.id) || c.territory.type === 'region') return;
      seen.add(c.territory.id);
      L.geoJSON(c.territory.feature(), { pane: 'highlight', interactive: false, style: { color: c.color, weight: 3.5, fillColor: c.color, fillOpacity: 0.28 } })
        .bindTooltip(c.territory.name(), { permanent: true, direction: 'center', className: 'compare-tip' }).addTo(group);
    });
    if (!group.getLayers().length) return;
    highlightLayer = group.addTo(map);
  }

  // ---- Panneau -------------------------------------------------------------------------------
  function render() {
    if (panel.hidden) return;
    const cols = columns();
    panel.innerHTML = `<header><h2>${t('compareTitle')}</h2><button type="button" data-close>${t('close')}</button></header>`
      + controls() + (message ? `<p class="warn">${message}</p>` : '') + picker() + actions(cols) + table(cols);
    const input = document.getElementById('compare-input');
    if (input) input.value = query;
    // Ligne des noms fixée sous la barre de titre
    panel.style.setProperty('--cmp-head', `${panel.querySelector(':scope > header').offsetHeight - 12}px`);
    drawHighlight();
    drawPickLayer().catch(console.error);
  }

  function open() { panel.hidden = false; render(); }
  function closePanel() {
    panel.hidden = true;
    state.picking = false;
    drawHighlight();
    drawPickLayer().catch(console.error);
  }

  function add(id) {
    message = '';
    const type = typeOf(id);
    if (state.mode === 'time') {
      if (SINGLE.includes(type)) message = t('timeCommunesOnly');
      else if (!state.scopes.includes(id) && state.scopes.length < MAX) state.scopes.push(id);
    } else if (type === 'region' || (state.chosen.length && type !== state.level)) message = t('sameTypeOnly');
    else {
      state.level = type;
      if (SINGLE.includes(type)) state.year = onlyYear(type);
      if (!state.chosen.includes(id) && state.chosen.length < MAX) state.chosen.push(id);
    }
    query = '';
    panel.hidden = false;
    render();
  }

  // Noms cliquables de la carte : comparateur ouvert, un clic sur un territoire du niveau choisi l'ajoute (ou le retire s'il y est déjà)
  pickTerritory = (id) => {
    if (panel.hidden || typeOf(id) !== pickLevel()) return false;
    const list = selection();
    if (list.includes(id)) {
      list.splice(list.indexOf(id), 1);
      message = '';
      render();
    } else if (list.length < MAX) add(id);
    else { message = `${t('compareFull')} ${t('pickRemoveHint')}`; render(); }
    return true;
  };

  // ---- Choix direct sur la carte ------------------------------------------------------------
  // Comparateur ouvert : les territoires du niveau choisi (arrondissements et communes, quartiers ou IRIS) sont tracés
  // et cliquables, avec leur nom au survol ; au-dessus des autres couches tant que le panneau est ouvert
  const pickPane = map.createPane('comparePick');
  pickPane.style.zIndex = 399;
  let pickLayer = null;
  let pickKey = '';
  const pickLevel = () => (panel.hidden ? null : state.mode === 'time' ? 'commune' : state.level);
  const PICK_STYLE = { color: '#334155', weight: 1, opacity: 0.7, fillColor: '#334155', fillOpacity: 0.02 };
  const HOVER_PICK = { weight: 2.5, opacity: 1, fillOpacity: 0.12 };
  async function drawPickLayer() {
    const level = pickLevel();
    const key = level ? `${level}|${petiteCouronne}|${lang}` : '';
    if (key === pickKey) return;
    pickKey = key;
    if (pickLayer) { map.removeLayer(pickLayer); pickLayer = null; }
    if (!level) return;
    if (level === 'sector') await sectorsReady();
    if (level === 'quarter') await quartersReady;
    if (pickKey !== key) return; // l'utilisateur a changé d'avis pendant le chargement
    const list = territoriesOf(level);
    pickLayer = L.featureGroup();
    list.forEach((x) => {
      L.geoJSON(x.feature(), { pane: 'comparePick', style: PICK_STYLE })
        .bindTooltip(() => `${x.name()}${selection().includes(x.id) ? ` · ${t('pickClickRemove')}` : ''}`, { sticky: true, className: 'compare-hover' })
        .on('mouseover', (e) => e.layer.setStyle(HOVER_PICK))
        .on('mouseout', (e) => e.layer.setStyle(PICK_STYLE))
        .on('click', (e) => { L.DomEvent.stop(e); pickTerritory(x.id); e.target.getTooltip()?.update(); })
        .addTo(pickLayer);
    });
    pickLayer.addTo(map);
  }

  document.getElementById('compare-open').addEventListener('click', open);
  // Boutons placés dans les fiches de la carte
  document.addEventListener('click', (e) => {
    // « Criminalité au fil des années » : le borough seul, sur toutes les années de criminalité
    const years = e.target.closest('[data-compare-years]');
    if (years) {
      Object.assign(state, { mode: 'time', scopes: [years.dataset.compareYears], years: crimeYears(), picking: false });
      message = '';
      query = '';
      panel.hidden = false;
      render();
      map.closePopup();
      return;
    }
    const button = e.target.closest('[data-compare-id]');
    if (!button) return;
    add(button.dataset.compareId);
    map.closePopup();
  }, true);

  panel.addEventListener('click', (e) => {
    const target = e.target.closest('button');
    if (!target) return;
    const d = target.dataset;
    message = '';
    if (d.pick) add(d.pick);
    else if (d.remove) {
      const list = selection();
      list.splice(list.indexOf(d.remove), 1);
      render();
    } else if ('close' in d) closePanel();
    else if (d.mode) {
      state.mode = d.mode;
      state.picking = false;
      if (d.mode === 'time' && !state.years.length) state.years = crimeYears();
      render();
    } else if (d.level) {
      if (d.level !== state.level) {
        state.level = d.level;
        state.chosen = [];
        if (SINGLE.includes(d.level)) state.year = onlyYear(d.level);
        else if (!allYears().includes(state.year)) state.year = BASE_YEAR;
        if (d.level === 'sector') sectorsReady().then(() => render()).catch(console.error);
      }
      state.picking = false;
      render();
    } else if ('side' in d) openSide();
    else if ('regionYears' in d) document.getElementById('split-open').click();
  });
  panel.addEventListener('input', (e) => {
    if (e.target.id !== 'compare-input') return;
    query = e.target.value;
    document.getElementById('compare-list').innerHTML = matches();
  });
  panel.addEventListener('change', (e) => {
    const el = e.target;
    message = '';
    if (el.id === 'compare-select') { if (el.value) add(el.value); return; }
    if (el.dataset.setting === 'year') state.year = Number(el.value);
    else if (el.dataset.setting === 'metric') state.metric = el.value;
    else if ('highlight' in el.dataset) state.highlight = el.checked;
    else if (el.dataset.year) {
      const year = Number(el.dataset.year);
      if (el.checked && state.years.length >= yearsMax()) message = t('yearsPick');
      else if (el.checked) state.years.push(year);
      else state.years = state.years.filter((y) => y !== year);
    } else return;
    render();
  });

  // ---- Cartes côte à côte ------------------------------------------------------------------
  const side = document.getElementById('cmp-split');
  const grid = document.getElementById('cmp-grid');
  let maps = [];
  let lock = false;
  const dark = () => document.documentElement.dataset.theme === 'dark';

  function drawPane(col, mapObject) {
    const faint = { color: dark() ? '#6b7280' : '#94a3b8', weight: 0.8, fillColor: dark() ? '#2a2c35' : '#f8fafc', fillOpacity: 1, interactive: false };
    const all = col.territory.type === 'quarter' ? quartersData.features : col.territory.type === 'sector' ? sectorsData.features : communes.map((c) => c.layer.feature);
    L.geoJSON({ type: 'FeatureCollection', features: all }, { style: faint }).addTo(mapObject);
    let bounds;
    if (col.territory.type === 'region') {
      const whole = region.features.find((f) => f.properties.TERR === (avgPc() ? 'pc' : 'paris'));
      L.geoJSON(whole, { interactive: false, style: { color: col.color, weight: 3, fillColor: col.color, fillOpacity: 0.25 } }).addTo(mapObject);
      bounds = L.geoJSON(whole).getBounds();
    } else {
      const layer = L.geoJSON(col.territory.feature(), { interactive: false, style: { color: col.color, weight: 3.5, fillColor: col.color, fillOpacity: 0.4 } }).addTo(mapObject);
      layer.bindTooltip(col.territory.name(), { permanent: true, direction: 'center', className: 'compare-tip' });
      bounds = layer.getBounds();
    }
    mapObject.invalidateSize();
    mapObject.fitBounds(bounds, { padding: [24, 24] });
    // La mise en page de la grille peut finir après l'ajout de la carte : on recadre une fois qu'elle est stable
    setTimeout(() => { if (mapObject._container?.isConnected) { mapObject.invalidateSize(); mapObject.fitBounds(bounds, { padding: [24, 24], animate: false }); } }, 300);
  }

  function infoHtml(list, index, cols) {
    return `<table class="compare-table pane-table"><tbody>${list.map((r) => {
      if (r.group) return `<tr class="group"><th colspan="2">${r.group}</th></tr>`;
      const v = r.values[index];
      const max = Math.max(0, ...r.values.filter((x) => x !== null));
      const bar = v !== null && max > 0 ? `<i class="bar" style="width:${Math.max(2, (v / max) * 100)}%;background:${cols[index].color}"></i>` : '';
      return `<tr><th scope="row">${r.label}</th><td>${show(v, r.crime ? crimeDigits(v) : r.digits)}${bar}</td></tr>`;
    }).join('')}</tbody></table>`;
  }

  function buildSide() {
    const cols = columns();
    maps.forEach((m) => m.remove());
    maps = [];
    grid.innerHTML = '';
    grid.dataset.count = cols.length;
    document.getElementById('cmp-title').textContent = t('sideBySide');
    document.getElementById('cmp-controls').innerHTML = `<label class="inline">${t('crime')} ${metricSelect()}</label>`
      + (state.mode === 'territories' ? ` <label class="inline">${t('year')} ${yearSelect()}</label>` : '');
    document.getElementById('cmp-note').textContent = state.mode === 'time' ? t('crimeYears')
      : (cols.some((c) => c.territory.type === 'sector') ? `${t('noQuarterCrime')} ${t('sectorYearOnly')}` : cols.some((c) => c.territory.type === 'quarter') ? `${t('noQuarterCrime')} ${t('quarterYearOnly')}` : t('crimeYears'));
    document.getElementById('cmp-back').textContent = t('backCompare');
    side.querySelectorAll('[data-lang]').forEach((el) => el.setAttribute('aria-pressed', String(el.dataset.lang === lang)));
    const list = rows(cols);
    const sameTerritory = cols.every((c) => c.territory.id === cols[0].territory.id);
    cols.forEach((c, i) => {
      const el = document.createElement('div');
      el.className = 'cmp-pane';
      el.innerHTML = `<h3 style="border-left:6px solid ${c.color}">${colTitle(c)}</h3><div class="cmp-map"></div><div class="cmp-info">${infoHtml(list, i, cols)}</div>`;
      grid.appendChild(el);
      const m = L.map(el.querySelector('.cmp-map'), { zoomControl: false, attributionControl: false, zoomSnap: 0.25, zoomDelta: 0.5, minZoom: 9 });
      // Cartes d'un même territoire (comparaison dans le temps) : déplacements synchronisés
      if (sameTerritory) {
        m.on('move', () => {
          if (lock) return;
          lock = true;
          maps.forEach((o) => { if (o !== m) o.setView(m.getCenter(), m.getZoom(), { animate: false }); });
          lock = false;
        });
      }
      maps.push(m);
      drawPane(c, m);
    });
  }

  function openSide() {
    regionReady.then((r) => {
      region = r;
      const cols = columns();
      if (cols.length < 2 || cols.length > (state.mode === 'time' ? yearsMax() : MAX)) return;
      side.hidden = false;
      document.body.classList.add('split-mode');
      map.closePopup();
      buildSide();
    }).catch(console.error);
  }

  function closeSide() {
    side.hidden = true;
    document.body.classList.remove('split-mode');
    maps.forEach((m) => m.remove());
    maps = [];
    map.invalidateSize();
    render();
  }
  document.getElementById('cmp-back').addEventListener('click', closeSide);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !side.hidden) closeSide(); });
  side.addEventListener('change', (e) => {
    if (e.target.dataset.setting === 'metric') state.metric = e.target.value;
    else if (e.target.dataset.setting === 'year') state.year = Number(e.target.value);
    else return;
    buildSide();
  });
  side.querySelectorAll('[data-lang]').forEach((el) => el.addEventListener('click', () => setLanguage(el.dataset.lang)));
  new MutationObserver(() => { if (!side.hidden) buildSide(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  window.addEventListener('resize', () => maps.forEach((m) => m.invalidateSize()));

  onLanguage(() => { if (!side.hidden) buildSide(); render(); });
  onAverage(() => { if (!side.hidden) buildSide(); render(); });
  ['housing-ready', 'amenities-ready', 'supply-ready'].forEach((name) => document.addEventListener(name, () => { if (!panel.hidden) render(); }));
  // Petite couronne retirée : ses communes et IRIS quittent la comparaison ; les totaux « ensemble » changent de territoire
  onTerritory(() => {
    state.chosen = state.chosen.filter((id) => typeOf(id) === 'region' || typeOf(id) === 'quarter' || find(id));
    if (!side.hidden) buildSide();
    render();
  });
  Promise.all([crimeReady, quartersReady, populationReady, stopsReady]).then(() => render()).catch(console.error);
})();
