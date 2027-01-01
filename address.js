// Recherche d'adresse (rues et numéros d'OpenStreetMap, codes postaux de Code-Point Open ; adresses.json chargé au premier usage) :
// point sur la carte et fenêtre avec les chiffres de la LSOA, du ward et du borough
(() => {
  const form = document.getElementById('address-form');
  const input = document.getElementById('address');
  const message = document.getElementById('address-msg');
  const results = document.getElementById('address-results');
  const marker = L.layerGroup().addTo(map);
  let found = [];
  let areas = {};
  let crimeFilter = 'all';
  const highlight = L.layerGroup().addTo(map);
  // Contour du territoire dont la section est ouverte (quartier par défaut)
  function outline(part) {
    highlight.clearLayers();
    const feature = areas[part] || areas.quarter;
    if (feature) L.geoJSON(feature, { pane: 'highlight', interactive: false, style: { color: '#f59e0b', weight: 4, fillColor: '#f59e0b', fillOpacity: 0.12 } }).addTo(highlight);
  }

  const say = (text) => { message.textContent = text || ''; message.hidden = !text; };
  const label = (r) => r.label;
  const inFeature = (point, feature) => inGeometry([point.lng, point.lat], feature.geometry);
  const named = (names) => names[lang] || names.fr;

  function communeStats(commune) {
    const p = commune.properties;
    const region = regionFigures();
    let html = '';
    if (population) {
      const year = population.annees[population.annees.length - 1];
      const residents = getPopulation(p.NISCODE, year);
      html += `${t('inhabitants')} (${year}) : ${number(residents)}<br>${t('density')} : ${number(Math.round(residents / (p.AREA / 1e6)))} ${vsRegion(residents / (p.AREA / 1e6), region?.density)}<br>${t('area')} : ${number(p.AREA / 1e6, 2)} km²`;
    }
    if (crimeData && population && region) {
      const i = region.crimeIndex;
      const record = crimeData.communes[p.NISCODE];
      const residents = getPopulation(p.NISCODE, region.crimeYear);
      const rows = Object.keys(crimeData.indicateurs).map((key) => {
        const rate = record[key][i] === null ? null : (record[key][i] / residents) * 1000;
        const gap = rate === null ? null : Math.round((rate / region.rate[key] - 1) * 100);
        return `<tr data-row="${key}"${crimeFilter !== 'all' && crimeFilter !== key ? ' hidden' : ''}><td><button type="button" class="pick" data-indicator="${key}" aria-pressed="false" title="${t('addressShowLayer')}">${t(`ind_${key}`)}</button></td><td>${number(rate, rate < 1 ? 2 : rate < 10 ? 1 : 0)}</td><td>${number(region.rate[key], region.rate[key] < 1 ? 2 : region.rate[key] < 10 ? 1 : 0)}</td>`
          + `<td class="vs">${gap === null ? '' : `${gap > 0 ? '▲ +' : gap < 0 ? '▼ ' : '= '}${number(gap)} %`}</td></tr>`;
      }).join('');
      html += `<p class="sub">${t('addressCrime')} (${region.crimeYear}), ${t('addressPer1000')}</p><select data-crime-filter aria-label="${t('addressFactChoice')}"><option value="all">${t('addressAllFacts')}</option>${Object.keys(crimeData.indicateurs).map((key) => `<option value="${key}"${key === crimeFilter ? ' selected' : ''}>${t(`ind_${key}`)}</option>`).join('')}</select><p class="note">${t('addressPickHint')}</p><table class="series"><tr><th></th><th>${communeName(p)}</th><th>${t('regionAvg')}</th><th></th></tr>${rows}</table>`;
    }
    return html;
  }


  // --- Qualité de l'air à l'adresse : cellule de 1 km (DEFRA) ; pas de modèle à l'échelle de la rue ici ---
  const streetImages = {};
  function streetClass(pollutant, year, latlng) {
    const api = window.airApi;
    const [[south, west], [north, east]] = api.STREET.bbox;
    if (latlng.lng < west || latlng.lng > east || latlng.lat < south || latlng.lat > north) return Promise.resolve(null);
    const key = `${api.STREET.dir}/${pollutant}_${year}`;
    streetImages[key] = streetImages[key] || new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0);
        resolve(ctx);
      };
      img.onerror = () => resolve(null);
      img.src = `${DATA}${key}.png`;
    });
    return streetImages[key].then((ctx) => {
      if (!ctx) return null;
      const { width, height } = ctx.canvas;
      const [r, g, b, a] = ctx.getImageData(Math.floor(((latlng.lng - west) / (east - west)) * width), Math.floor(((north - latlng.lat) / (north - south)) * height), 1, 1).data;
      if (a === 0) return null;
      const dist = (c) => (c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2;
      return api.RGB.reduce((best, c, i) => (dist(c) < dist(api.RGB[best]) ? i : best), 0);
    });
  }
  async function airFor(latlng) {
    const api = window.airApi;
    if (!api) return null;
    const data = await api.load();
    const cell = data.features.find((f) => inGeometry([latlng.lng, latlng.lat], f.geometry));
    const years = data.annees;
    const grid = cell ? { props: cell.properties, year: years[years.length - 1], index: years.length - 1 } : null;
    const streetYear = api.STREET.years[0];
    const street = {};
    await Promise.all(api.STREET.pollutants.map(async (k) => { street[k] = await streetClass(k, streetYear, latlng); }));
    return { grid, street, streetYear };
  }
  function airHtml(air) {
    if (!air || (!air.grid && Object.values(air.street).every((v) => v === null))) return `<p class="note">${t('addressAirNone')}</p>`;
    const { LEGAL, BREAKS } = window.airApi;
    const NAME = { no2: 'NO₂', pm10: 'PM10', pm25: 'PM2,5' };
    const classText = (k, i) => { const b = BREAKS[k]; return i === 0 ? `≤ ${number(b[0], 1)}` : i === 4 ? `> ${number(b[3], 1)}` : `${number(b[i - 1], 1)} – ${number(b[i], 1)}`; };
    let html = '';
    if (air.grid) {
      const { props, index, year } = air.grid;
      const rows = ['no2', 'pm10', 'pm25'].map((k) => {
        const v = props[k][index];
        const l = LEGAL[k];
        return `<tr><td>${NAME[k]}</td><td>${number(v, 1)}</td><td>${l.now}${v > l.now ? ' <b class="vs">▲</b>' : ''}</td><td>${l.y2030}${v > l.y2030 ? ' <b class="vs">▲</b>' : ''}</td><td>${l.who}${v > l.who ? ' <b class="vs">▲</b>' : ''}</td></tr>`;
      }).join('');
      html += `<p class="sub">${t('addressAirGrid')} (${year}, µg/m³)</p><table class="series"><tr><th></th><th>${t('addressHere')}</th><th>${t('air_thr_now')}</th><th>${t('air_thr_y2030')}</th><th>${t('air_thr_who')}</th></tr>${rows}</table>`;
    }
    const streetRows = ['no2', 'pm10', 'pm25'].filter((k) => air.street[k] !== null && air.street[k] !== undefined)
      .map((k) => `<tr><td>${NAME[k]}</td><td>${classText(k, air.street[k])}</td></tr>`).join('');
    if (streetRows) html += `<p class="sub">${t('addressAirStreet')} (${air.streetYear}, µg/m³)</p><table class="series">${streetRows}</table>`;
    return `${html}<p class="note">${t('addressAirNote')}</p>`;
  }

  // --- Eau du robinet : compagnie d'eau (indicatif), outil de qualité par code postal, DWI ---
  const waterHtml = (r) => waterTextHtml(null, r.pc, r.borough)
    + waterLinksHtml(null, r.borough, r.pc)
    + pfasHtml();

  // Bruit : tranche de décibels lue sur les cartes du Defra
  function bandText(b) {
    if (!b || b.lo === null || b.lo === undefined) return '—';
    if (b.lo === 0) return `${t('noiseBelow')} ${number(b.hi)} dB`;
    if (b.lo >= 75) return `${t('noiseAtLeast')} ${number(b.lo)} dB`;
    return `${number(b.lo)}–${number(b.hi)} dB`;
  }
  function noiseHtml(noise) {
    if (!noise || Object.values(noise).every((v) => !v || v.lo === null || v.lo === undefined)) return `<p class="note">${t('addressNoiseNone')}</p>`;
    const rows = ['road', 'rail', 'air'].map((k) => `<tr><td>${t(`noiseSource_${k}`)}</td><td>${bandText(noise[k])}</td><td>${noise[k]?.year ?? ''}</td></tr>`).join('');
    return `<table class="series"><tr><th></th><th>Lden</th><th></th></tr>${rows}</table><p class="note">${t('noiseGuideNote')}</p>`;
  }

  // Résumé de tête : chaque ligne nomme le territoire auquel le chiffre s'applique (commune entière, quartier, adresse)
  function gapBadge(value, reference) {
    if (!reference) return '';
    const gap = Math.round((value / reference - 1) * 100);
    if (gap === 0) return `<span class="vs">= ${t('regionAvg')}</span>`;
    return `<span class="vs"><span class="arrow ${gap > 0 ? 'up' : 'down'}">${gap > 0 ? '▲' : '▼'}</span> ${gap > 0 ? '+' : ''}${number(gap)} % ${t('summaryVsRegion')}</span>`;
  }
  function summaryHtml(commune, quarter, air, noise) {
    const region = regionFigures();
    const line = (label, scope, value) => `<div class="sum"><span>${label} <small>(${scope})</small></span><span>${value}</span></div>`;
    let html = '';
    if (commune && region && crimeData && population) {
      // Le résumé prend les cambriolages de logement (City of London : pas de chiffre séparé, regroupés par sa police)
      const p = commune.properties;
      const count = crimeData.communes[p.NISCODE].cambriolage_habitation[region.crimeIndex];
      const rate = count === null ? null : (count / getPopulation(p.NISCODE, region.crimeYear)) * 1000;
      if (rate !== null) html += line(`${t('summaryCrime')} · ${communeName(p)}`, `${t('summaryWholeCommune')}, ${region.crimeYear}`, `${number(rate, 1)} ${t('addressPer1000')} ${gapBadge(rate, region.rate.cambriolage_habitation)}`);
    }
    if (quarter && quarter.properties.densite) {
      const p = quarter.properties;
      html += line(`${t('density')} · ${quarterName(p)}`, t('summaryQuarter'), `${number(Math.round(p.densite))} ${gapBadge(p.densite, region?.density)}`);
    }
    if (air?.grid) {
      const { props, index, year } = air.grid;
      const who = window.airApi.LEGAL.no2.who;
      const v = props.no2[index];
      if (v !== null) html += line(`NO₂`, `${t('summaryAirCell')}, ${year}`, `${number(v, 1)} µg/m³ ${v > who ? `<span class="vs"><span class="arrow up">▲</span> ${t('summaryAboveWho')}</span>` : `<span class="vs"><span class="arrow down">▼</span> ${t('summaryBelowWho')}</span>`}`);
    }
    const road = noise?.road;
    if (road && road.lo !== null && road.lo !== undefined) {
      const mark = road.lo >= 55 ? `<span class="vs"><span class="arrow up">▲</span> ${t('summaryAboveWhoNoise')}</span>` : road.hi <= 50 ? `<span class="vs"><span class="arrow down">▼</span> ${t('summaryBelowWhoNoise')}</span>` : '';
      html += line(t('summaryNoise'), `${t('summaryNoiseCell')}, ${road.year}`, `${bandText(road)} ${mark}`);
    }
    return html ? `<div class="summary"><p class="sub">${t('summaryTitle')}</p>${html}</div>` : '';
  }

  async function popup(r, latlng) {
    const [sectors, , air, noise, accidents] = await Promise.all([sectorsReady(), quartersReady, airFor(latlng).catch((error) => { console.error(error); return null; }), window.noiseApi.at(latlng).catch((error) => { console.error(error); return null; }), window.accidentsApi.near(latlng).catch((error) => { console.error(error); return null; })]);
    const commune = communes.find((c) => inFeature(latlng, c.layer.feature));
    const quarter = quartersData.features.find((f) => inFeature(latlng, f));
    const sector = sectors.features.find((f) => inFeature(latlng, f));
    const open = { sector: false, quarter: false, commune: false, air: false, noise: false, accidents: false, water: false };
    const part = (id, title, name, body) => `<details data-part="${id}"${open[id] ? ' open' : ''}><summary><b>${title}</b> : ${name}</summary>${body}</details>`;
    let rows = '';
    if (sector) {
      const p = sector.properties;
      rows += part('sector', t('addressSector'), named(p.nom), `${t('inhabitants')} (${QUARTER_YEAR}) : ${number(p.population)}<br>${t('density')} : ${p.densite === null ? '—' : `${number(Math.round(p.densite))} ${vsRegion(p.densite, regionFigures()?.density)}`}`);
    }
    if (quarter) {
      const p = quarter.properties;
      rows += part('quarter', t('addressQuarter'), quarterName(p), `${t('inhabitants')} (${QUARTER_YEAR}) : ${number(p.population)}${p.estimation ? '*' : ''}<br>${t('density')} : ${number(Math.round(p.densite))} ${vsRegion(p.densite, regionFigures()?.density)}`);
    }
    if (commune) rows += part('commune', t('addressCommune'), communeName(commune.properties), communeStats(commune));
    rows += part('air', t('air'), '', airHtml(air)).replace(' : </summary>', '</summary>');
    rows += part('noise', t('addressNoise'), '', noiseHtml(noise)).replace(' : </summary>', '</summary>');
    if (accidents) rows += part('accidents', t('addressAccidents'), '', `<p>${accidents.total ? t('addressAccidentsText').replace('{r}', accidents.radius).replace('{n}', number(accidents.total)).replace('{s}', number(accidents.serious)) : t('addressAccidentsNone').replace('{r}', accidents.radius)}</p><p class="note">${t('accidentsNote')}</p>`).replace(' : </summary>', '</summary>');
    if (r.borough) rows += part('water', t('addressWater'), '', waterHtml(r)).replace(' : </summary>', '</summary>');
    const buttons = `<div class="row">${commune ? `<button type="button" class="action" data-commune="${commune.properties.NISCODE}">${t('zoomCommune')}</button>` : ''}`
      + `${quarter ? compareButton(`q:${quarter.properties.code}`) : ''}</div>`;
    areas = { sector, quarter, commune: commune?.layer.feature };
    return `<div class="address-popup">${r.place ? placesApi.head(r.place) : `<b>${label(r)}</b>`}${r.estimated ? `<p class="note">${t('addressEstimated')}</p>` : ''}${summaryHtml(commune, quarter, air, noise)}${rows}${buttons}<small>${t('regionAvgNote')}<br>${t('addressSource')}</small></div>`;
  }

  async function show(r) {
    const latlng = L.latLng(r.lat, r.lon);
    close();
    say('');
    // Résultat dans Outer London alors que seul Inner London est affiché : sa fiche a besoin du Grand Londres
    if (!petiteCouronne && r.borough && !communes.some((c) => c.properties.NISCODE === r.borough)) {
      checkbox('show-pc').checked = true;
      // Le changement de territoire recadre la carte : on attend la fin de ce mouvement avant d'aller à l'adresse
      const settled = new Promise((resolve) => { map.once('moveend', resolve); setTimeout(resolve, 1000); });
      setTerritory(true);
      await settled;
    }
    marker.clearLayers();
    L.marker(latlng, { title: label(r) }).addTo(marker);
    map.setView(latlng, Math.max(map.getZoom(), 16), { animate: true });
    const content = await popup(r, latlng);
    const box = L.popup({ maxWidth: 320, offset: [0, -45], autoPan: true, autoPanPaddingTopLeft: window.innerWidth > 700 ? [330, 20] : [15, 15], autoPanPaddingBottomRight: [20, 20] })
      .setLatLng(latlng).setContent(content);
    box.once('remove', () => highlight.clearLayers());
    box.openOn(map);
    outline('quarter');
  }


  // --- Recherche dans le registre : rue, numéro, code postal ---
  // Format compact (scripts/build_adresses.py) : rues = [voie, district postal, rang du borough, numéros, points en écarts successifs],
  // codes = [code postal, rang du borough, écarts de latitude et de longitude] ; Inner London (adresses.json) et Outer London (adresses_pc.json), cherchés ensemble
  let registry;
  // Abréviations acceptées pour chaque mot ; plusieurs sens possibles (« st » : Street ou Saint)
  const SHORT = { road: 'rd', avenue: 'ave av aven avn', boulevard: 'bvd blvd boul bld bd blv', street: 'st str strt', saint: 'st', lane: 'ln la', place: 'pl plc', square: 'sq sqr',
    crescent: 'cres cr cresc crs', gardens: 'gdns gdn gds grdns', garden: 'gdn', terrace: 'ter terr tce', court: 'ct crt', drive: 'dr drv', grove: 'gr gro grv', green: 'grn gn', park: 'pk',
    hill: 'hl', close: 'cl clo', market: 'mkt', broadway: 'bdwy bway bwy', parade: 'pde par', walk: 'wk wlk', way: 'wy', yard: 'yd', mount: 'mt', mews: 'mws', highway: 'hwy', heights: 'hts',
    view: 'vw', village: 'vlg', estate: 'est', buildings: 'bldgs', building: 'bldg', house: 'hse ho', station: 'stn sta', circus: 'cir circ', bridge: 'br brg bdg', embankment: 'emb embk embkt',
    quay: 'qy', promenade: 'prom', approach: 'app appr', common: 'cmn', fields: 'flds', field: 'fld', gate: 'gte', alley: 'aly', arcade: 'arc', centre: 'ctr cntr center', passage: 'psge pass',
    north: 'n nth', south: 's sth', east: 'e', west: 'w', upper: 'upr up', lower: 'lwr low', great: 'gt grt', little: 'lt lit', old: 'od', and: 'n', king: 'kg', queen: 'qn' };
  const MEANINGS = {};
  Object.entries(SHORT).forEach(([word, list]) => list.split(' ').forEach((a) => { (MEANINGS[a] = MEANINGS[a] || []).push(word); }));
  const split = (text) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/&/g, ' and ').replace(/[’']/g, '').replace(/[^a-z0-9 ]+/g, ' ')
    .trim().split(/\s+/).filter(Boolean);
  // Noms du registre : « St » est « Street » en fin de nom, « Saint » ailleurs
  const plain = (text) => split(text).map((w, i, all) => {
    const ends = i && i === all.length - 1;
    if (w === 'st') return ends ? 'street' : 'saint';
    return ends && { rd: 1, ave: 1 }[w] ? MEANINGS[w][0] : w;
  });
  // Mot tapé : lui-même ou l'un de ses sens
  const senses = (w) => [w, ...(MEANINGS[w] || [])];
  const prepare = (json) => {
    const names = json.boroughs.map((code) => allCommunes.find((c) => c.properties.NISCODE === code));
    json.rues = json.rues.map(([voie, district, b, numeros, points]) => ({
      fr: voie, pc: district, borough: json.boroughs[b], p: points, list: numeros.split(' '), tokens: plain(voie), name: plain(voie).join(' '),
      town: names[b] ? plain(names[b].properties.NAMEEN).join(' ') : '',
    }));
    const codes = new Map();
    let lat = 0; let lon = 0;
    json.codes.forEach(([pc, b, dlat, dlon]) => {
      lat += dlat; lon += dlon;
      codes.set(pc.replace(/\s/g, ''), { pc, borough: json.boroughs[b], lat: lat / json.echelle, lon: lon / json.echelle });
    });
    json.codes = codes;
    return json;
  };
  const loadRegistry = async () => {
    registry = registry || Promise.all(['adresses.json', 'adresses_pc.json'].map((file) => getJson(file).then(prepare))).then(([inner, outer]) => (
      { echelle: inner.echelle, rues: inner.rues.concat(outer.rues.map((entry) => Object.assign(entry, { outer: true }))), codes: new Map([...inner.codes, ...outer.codes]) }));
    registry.catch(() => { registry = null; }); // échec du réseau : nouvel essai à la recherche suivante
    return registry;
  };
  const townOf = (street) => {
    const c = allCommunes.find((x) => x.properties.NISCODE === street.borough);
    return c ? communeName(c.properties) : '';
  };
  const numeric = (n) => parseInt(n, 10) || 0;
  const pointOf = (street, scale, index) => {
    let lat = 0; let lon = 0;
    for (let i = 0; i <= index; i += 1) { lat += street.p[2 * i]; lon += street.p[2 * i + 1]; }
    return [lat / scale, lon / scale];
  };
  const resultFor = (street, scale, index) => {
    const [lat, lon] = pointOf(street, scale, index);
    const number = street.list[index];
    return { lat, lon, number, street: street.fr, pc: street.pc, borough: street.borough,
      label: `${number ? `${number} ` : ''}${street.fr}, ${street.pc ? `${street.pc} ` : ''}${townOf(street)}` };
  };

  // « 10 Downing Street », « 221b Baker St, NW1 », « Baker Street 221 », « SW1A 1AA » : le numéro peut précéder ou suivre la voie
  const FULL_POSTCODE = /^([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})$/i;
  const DISTRICT = /^[A-Z]{1,2}\d[A-Z\d]?$/i;
  function parse(query) {
    const [head, ...tail] = query.split(',');
    const rest = tail.join(' ').trim();
    let postcode = null;
    let district = null;
    // Code postal complet n'importe où (« SW1A 1AA » ou « SW1A1AA »)
    const full = query.toUpperCase().match(/\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/);
    let text = head;
    let tailText = rest;
    if (full) {
      postcode = `${full[1]} ${full[2]}`;
      district = full[1];
      text = text.toUpperCase().includes(full[0]) ? text.slice(0, text.toUpperCase().indexOf(full[0])) + text.slice(text.toUpperCase().indexOf(full[0]) + full[0].length) : text;
      tailText = tailText.toUpperCase().replace(full[0], '');
    }
    let tokens = text.trim().split(/\s+/).filter(Boolean);
    const tailWords = tailText.trim().split(/\s+/).filter(Boolean);
    // District postal seul (« NW1 ») : dans la partie après la virgule, ou en dernier mot
    [...tailWords].forEach((w) => { if (DISTRICT.test(w) && /\d/.test(w)) district = district || w.toUpperCase(); });
    if (tokens.length > 1 && DISTRICT.test(tokens[tokens.length - 1]) && /^[A-Z]/i.test(tokens[tokens.length - 1])) district = district || tokens.pop().toUpperCase();
    let number = null;
    const isNumber = (w) => /^\d{1,4}[a-z]?$/i.test(w) || /^\d{1,4}-\d{1,4}$/.test(w);
    if (tokens.length > 1 && isNumber(tokens[0])) number = tokens.shift().toUpperCase();
    else if (tokens.length > 1 && isNumber(tokens[tokens.length - 1])) number = tokens.pop().toUpperCase();
    const town = tailWords.filter((w) => !DISTRICT.test(w) && !/^london$/i.test(w));
    return { street: split(tokens.join(' ')), number, postcode, district, town: plain(town.join(' ')).join(' ') };
  }

  const byPostcode = (code) => {
    const c = allCommunes.find((x) => x.properties.NISCODE === code.borough);
    return { lat: code.lat, lon: code.lon, number: null, street: null, pc: code.pc, borough: code.borough, postcodeOnly: true, label: `${code.pc}, ${c ? communeName(c.properties) : ''}` };
  };
  const wholeStreet = (entry, scale) => ({ ...resultFor(entry, scale, Math.floor(entry.list.length / 2)), label: `${entry.fr}, ${entry.pc ? `${entry.pc} ` : ''}${townOf(entry)}`, number: null });
  // Une lettre en trop, en moins, changée ou deux inversées
  function nearly(a, b) {
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0;
    while (i < a.length && a[i] === b[i]) i += 1;
    return a.slice(i + 1) === b.slice(i) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i + 1)
      || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  }
  // 4 : nom complet ; 3 : début du nom ; 2 : tous les mots, dans l'ordre ; 1 : tous les mots ; 0,5 : à une faute de frappe près (loose)
  function rank(entry, words, loose) {
    const { tokens } = entry;
    const last = words.length - 1;
    const begins = (w, x) => w.some((s) => x.startsWith(s));
    if (words.length <= tokens.length && words.every((w, i) => (i < last ? w.includes(tokens[i]) : begins(w, tokens[i])))) {
      return words.length === tokens.length && words[last].includes(tokens[last]) ? 4 : 3;
    }
    let from = 0;
    if (words.every((w) => { const i = tokens.findIndex((x, k) => k >= from && begins(w, x)); from = i + 1; return i >= 0; })) return 2;
    if (words.every((w) => tokens.some((x) => begins(w, x)))) return 1;
    return loose && words.every((w) => tokens.some((x) => begins(w, x) || (w[0].length > 3 && (nearly(w[0], x) || nearly(w[0], x.slice(0, w[0].length)))))) ? 0.5 : 0;
  }
  function findStreets(json, { street, district, town }, loose) {
    const match = (words, townText) => {
      const wanted = words.map(senses);
      const list = [];
      json.rues.forEach((entry) => {
        if (district && entry.pc && !entry.pc.startsWith(district)) return;
        if (townText && !entry.town.includes(townText)) return;
        const best = rank(entry, wanted, loose);
        if (best) list.push({ entry, best });
      });
      return list;
    };
    if (!street.length) return [];
    let scored = match(street, town);
    // « Baker Street Westminster », « Baker Street London » : à défaut de voie, les derniers mots sont le borough ou la ville
    for (let k = 1; !scored.length && !town && k <= 2 && street.length > k; k += 1) {
      const end = street.slice(-k).join(' ');
      scored = match(street.slice(0, -k), end === 'london' || end === 'londres' ? '' : end);
      if (!scored.length) scored = match(street.slice(k), street.slice(0, k).join(' ')); // « Croydon High Street »
    }
    // À rang égal : territoire affiché, puis nom le plus court, puis rue la plus longue
    const shown = new Set(communes.map((c) => c.properties.NISCODE));
    return scored.sort((a, b) => b.best - a.best || shown.has(b.entry.borough) - shown.has(a.entry.borough)
      || a.entry.tokens.length - b.entry.tokens.length || !!a.entry.outer - !!b.entry.outer || b.entry.list.length - a.entry.list.length);
  }
  const placeResult = ({ p }) => ({ lat: p.lat, lon: p.lon, number: null, street: null, borough: p.commune, place: p, label: placesApi.title(p) });
  // Code postal incomplet (« SW1A », « SW1A 1 ») : au moins le district
  const PARTIAL_POSTCODE = /^([a-z]{1,2}\d[a-z\d]?)(\s*)(\d[a-z]{0,2})?$/i;
  // Une même rue écrite de deux façons dans OpenStreetMap (« Upper St ») : la plus fournie en numéros
  function distinct(streets) {
    const best = new Map();
    streets.forEach((entry) => {
      const key = `${entry.name}|${entry.pc}|${entry.borough}`;
      if (!best.has(key) || best.get(key).list.length < entry.list.length) best.set(key, entry);
    });
    return [...best.values()];
  }
  function postcodesFrom(json, query, limit) {
    const m = query.match(PARTIAL_POSTCODE);
    if (!m) return [];
    const typed = (m[1] + (m[3] || '')).toUpperCase();
    const exact = [];
    const longer = [];
    json.codes.forEach((code, key) => {
      if (!key.startsWith(typed)) return;
      // « N1 » : d'abord N1 1AA, puis N10 et la suite ; une espace après le district l'arrête là
      const inDistrict = key.slice(0, -3) === m[1].toUpperCase();
      if (inDistrict) exact.push(code); else if (!m[2]) longer.push(code);
    });
    const sorted = (list) => list.sort((a, b) => a.pc.localeCompare(b.pc));
    return sorted(exact).concat(sorted(longer)).slice(0, limit).map(byPostcode);
  }

  // Pendant la frappe : lieux, rues et codes postaux dont le nom commence comme le texte, même incomplet
  const LIMIT = 8;
  async function suggest(query) {
    const [json] = await Promise.all([loadRegistry(), placesApi.ready.catch(console.error)]);
    const parsed = parse(query);
    const codes = postcodesFrom(json, query, LIMIT);
    if (codes.length) return { results: codes };
    if (parsed.postcode || parsed.number) return search(query);
    if (parsed.street.join('').length < 2) return { results: [] };
    for (const loose of [false, true]) {
      const places = placesApi.find(query, loose);
      const streets = findStreets(json, parsed, loose);
      const asked = placesApi.kindWord(query); // « hosp », « embassy », « consulat » : des lieux d'abord
      const kept = places.slice(0, streets.length ? (asked ? 6 : 3) : LIMIT);
      const whole = distinct(streets.filter((x) => x.best === 4).map((x) => x.entry));
      const others = distinct(streets.filter((x) => x.best < 4).map((x) => x.entry));
      const named = kept.filter((x) => x.exact);
      // Rue au nom complet, lieu au nom complet, puis débuts de noms ; les lieux gardent toujours leurs places
      const exactPlaces = named.map(placeResult);
      const otherPlaces = kept.filter((x) => !x.exact).map(placeResult);
      const room = LIMIT - kept.length;
      const first = whole.slice(0, room).map((x) => wholeStreet(x, json.echelle));
      const next = others.slice(0, room - first.length).map((x) => wholeStreet(x, json.echelle));
      const all = asked ? [...exactPlaces, ...otherPlaces, ...first, ...next] : [...first, ...exactPlaces, ...next, ...otherPlaces];
      if (all.length) return { closest: loose, results: all };
    }
    return { results: [] };
  }

  async function search(query) {
    const json = await loadRegistry();
    const parsed = parse(query);
    const { street, number, postcode } = parsed;
    // Code postal seul : son centre (Code-Point Open)
    if (postcode && !street.length) {
      const code = json.codes.get(postcode.replace(/\s/g, ''));
      return { results: code ? [byPostcode(code)] : [] };
    }
    if (!street.length) return { results: [] };
    let closest = false;
    let scored = findStreets(json, parsed);
    if (!scored.length) { scored = findStreets(json, parsed, true); closest = scored.length > 0; }
    // District tapé avec la rue mais faux : la rue ailleurs plutôt que rien
    if (!scored.length && parsed.district) { scored = findStreets(json, { ...parsed, district: null }, true); closest = scored.length > 0; }
    const top = scored[0]?.best;
    const streets = scored.filter((x) => x.best === top).map((x) => x.entry).slice(0, 30);
    if (!number) return { closest, results: distinct(streets).slice(0, LIMIT).map((entry) => wholeStreet(entry, json.echelle)) };
    const exact = streets.map((entry) => ({ entry, index: entry.list.findIndex((n) => n.toUpperCase() === number) })).filter((x) => x.index >= 0);
    if (exact.length) return { closest, results: exact.map((x) => resultFor(x.entry, json.echelle, x.index)) };
    // Numéro absent d'OpenStreetMap : position estimée entre les numéros voisins (signalée), puis numéros existants les plus proches
    const wanted = numeric(number);
    const near = [];
    const estimates = [];
    streets.forEach((entry) => {
      const numbers = entry.list.map((n, index) => ({ index, value: numeric(n) })).filter((x) => x.value > 0);
      const lower = numbers.filter((x) => x.value < wanted).sort((x, y) => y.value - x.value)[0];
      const upper = numbers.filter((x) => x.value > wanted).sort((x, y) => x.value - y.value)[0];
      if (lower && upper && upper.value - lower.value <= 10) {
        const a = pointOf(entry, json.echelle, lower.index);
        const c = pointOf(entry, json.echelle, upper.index);
        estimates.push({ lat: (a[0] + c[0]) / 2, lon: (a[1] + c[1]) / 2, estimated: true, number, street: entry.fr, pc: entry.pc, borough: entry.borough,
          label: `${number} ${entry.fr}, ${entry.pc ? `${entry.pc} ` : ''}${townOf(entry)}` });
      }
      entry.list.map((n, index) => ({ index, gap: n ? Math.abs(numeric(n) - wanted) + (numeric(n) % 2 === wanted % 2 ? 0 : 0.5) : 9999 }))
        .sort((x, y) => x.gap - y.gap).slice(0, 3).forEach(({ index, gap }) => near.push({ ...resultFor(entry, json.echelle, index), gap }));
    });
    near.sort((x, y) => x.gap - y.gap);
    return { missing: number, results: [...estimates, ...near.slice(0, 6 - Math.min(estimates.length, 3))] };
  }

  // Liste de résultats : clavier (flèches, Entrée, Échap) et souris
  const safe = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let active = -1;
  let turn = 0; // seule la dernière frappe affiche ses résultats
  let timer = null;
  const close = () => { results.hidden = true; results.innerHTML = ''; active = -1; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); };
  function list(items) {
    close();
    found = items.slice(0, LIMIT);
    if (!found.length) return;
    results.innerHTML = found.map((r, i) => `<li role="presentation"><button type="button" role="option" tabindex="-1" id="address-option-${i}" aria-selected="false" class="action" data-i="${i}">${safe(label(r))}`
      + `${r.estimated ? ` (${t('addressEstimate')})` : ''}${r.place ? `<small>${safe(r.place.adresse)}</small>` : ''}</button></li>`).join('');
    results.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }
  function pick(i) {
    const buttons = [...results.querySelectorAll('[data-i]')];
    active = (i + buttons.length) % buttons.length;
    buttons.forEach((b, k) => b.setAttribute('aria-selected', String(k === active)));
    buttons[active].scrollIntoView({ block: 'nearest' });
    input.setAttribute('aria-activedescendant', buttons[active].id);
  }
  const choose = (r) => { turn += 1; clearTimeout(timer); input.value = r.label; show(r).catch((error) => { console.error(error); say(t('addressError')); }); };

  input.addEventListener('input', () => {
    clearTimeout(timer);
    turn += 1;
    const mine = turn;
    const query = input.value.trim();
    if (!query) { say(''); close(); marker.clearLayers(); return; }
    if (query.length < 2) { say(''); close(); return; }
    timer = setTimeout(async () => {
      try {
        if (!registry) say(t('addressSearching'));
        const outcome = await suggest(query);
        if (mine !== turn) return;
        list(outcome.results);
        say(!found.length ? (query.length > 3 ? t('addressNone') : '') : outcome.missing ? t('addressMissing').replace('{n}', outcome.missing) : outcome.closest ? t('addressClosest') : '');
      } catch (error) {
        console.error(error);
        if (mine === turn) say(t('addressError'));
      }
    }, 150);
  });
  input.addEventListener('keydown', (e) => {
    if (results.hidden) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); pick(active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); pick(active < 0 ? -1 : active - 1); }
    else if (e.key === 'Escape') { e.preventDefault(); say(''); close(); }
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!results.hidden && active >= 0) { choose(found[active]); return; }
    const query = input.value.trim();
    if (!query) return;
    clearTimeout(timer);
    turn += 1;
    const mine = turn;
    close();
    say(t('addressSearching'));
    try {
      const outcome = await suggest(query);
      if (mine !== turn) return;
      const [first] = outcome.results;
      if (!first) { say(t('addressNone')); return; }
      // Une seule réponse, ou une seule qui porte exactement le nom tapé
      const same = (r) => split(r.label).join(' ') === split(query).join(' ');
      const only = outcome.results.length === 1 ? first : outcome.results.find(same);
      if (only && !outcome.missing && !outcome.closest) { choose(only); return; }
      list(outcome.results);
      say(outcome.missing ? t('addressMissing').replace('{n}', outcome.missing) : t(outcome.closest ? 'addressClosest' : outcome.results.every((r) => r.place) ? 'addressPlaces' : 'addressChoose'));
    } catch (error) {
      console.error(error);
      say(t('addressError'));
    }
  });
  // Menu : un seul type de fait, ou tous
  document.addEventListener('change', (e) => {
    if (!e.target.matches?.('.address-popup [data-crime-filter]')) return;
    crimeFilter = e.target.value;
    e.target.closest('.address-popup').querySelectorAll('tr[data-row]').forEach((row) => { row.hidden = crimeFilter !== 'all' && row.dataset.row !== crimeFilter; });
  });
  // Section ouverte : son territoire est mis en évidence sur la carte
  document.addEventListener('toggle', (e) => {
    const part = e.target.closest?.('.address-popup') && e.target.dataset?.part;
    if (part) outline(e.target.open ? part : 'quarter');
  }, true);
  // Un type de fait : couche de criminalité sur la carte (un second clic la retire)
  document.addEventListener('click', (e) => {
    const button = e.target.closest('.address-popup [data-indicator]');
    if (!button) return;
    const on = button.getAttribute('aria-pressed') === 'true';
    if (on) crimeLayer.hide();
    else {
      // Le tableau compare à la moyenne régionale : la carte montre le même écart
      const metric = document.getElementById('crime-metric');
      if (metric.value !== 'vs') { metric.value = 'vs'; metric.dispatchEvent(new Event('change')); }
      crimeLayer.show(button.dataset.indicator, regionFigures().crimeYear);
    }
    document.querySelectorAll('.address-popup [data-indicator]').forEach((b) => b.setAttribute('aria-pressed', String(!on && b === button)));
  });
  results.addEventListener('click', (e) => {
    const button = e.target.closest('[data-i]');
    if (button) choose(found[Number(button.dataset.i)]);
  });
  onLanguage(() => { if (!results.hidden) { close(); say(''); } });
})();
