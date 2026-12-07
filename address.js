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
    return `<div class="address-popup"><b>${label(r)}</b>${r.estimated ? `<p class="note">${t('addressEstimated')}</p>` : ''}${summaryHtml(commune, quarter, air, noise)}${rows}${buttons}<small>${t('regionAvgNote')}<br>${t('addressSource')}</small></div>`;
  }

  async function show(r) {
    const latlng = L.latLng(r.lat, r.lon);
    results.hidden = true;
    say('');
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
  // codes = [code postal, rang du borough, écarts de latitude et de longitude] ; Inner London toujours, Outer London (adresses_pc.json) si coché
  let innerRegistry;
  let outerRegistry;
  const ABBREVIATIONS = { rd: 'road', ave: 'avenue', av: 'avenue', ln: 'lane', pl: 'place', sq: 'square', cres: 'crescent', cr: 'crescent', gdns: 'gardens',
    gdn: 'garden', ter: 'terrace', terr: 'terrace', ct: 'court', dr: 'drive', gr: 'grove', gro: 'grove', pk: 'park', hl: 'hill', cl: 'close', mkt: 'market',
    bdwy: 'broadway', pde: 'parade', wk: 'walk', yd: 'yard', mt: 'mount', n: 'north', s: 'south', e: 'east', w: 'west', upr: 'upper', lwr: 'lower', gt: 'great' };
  // « St » : « Street » en fin de nom, « Saint » ailleurs (même règle pour le registre et la recherche)
  const plain = (text) => {
    const words = text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9 ]+/g, ' ')
      .trim().split(/\s+/).filter(Boolean);
    return words.map((w, i) => (w === 'st' ? (i === words.length - 1 ? 'street' : 'saint') : ABBREVIATIONS[w] || w));
  };
  const prepare = (json) => {
    const names = json.boroughs.map((code) => allCommunes.find((c) => c.properties.NISCODE === code));
    json.rues = json.rues.map(([voie, district, b, numeros, points]) => ({
      fr: voie, pc: district, borough: json.boroughs[b], p: points, list: numeros.split(' '), tokens: plain(voie),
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
    innerRegistry = innerRegistry || getJson('adresses.json').then(prepare);
    if (!petiteCouronne) return innerRegistry;
    outerRegistry = outerRegistry || getJson('adresses_pc.json').then(prepare);
    const [inner, outer] = await Promise.all([innerRegistry, outerRegistry]);
    return { echelle: inner.echelle, rues: inner.rues.concat(outer.rues), codes: new Map([...inner.codes, ...outer.codes]) };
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
    return { street: plain(tokens.join(' ')), number, postcode, district, town: plain(town.join(' ')).join(' ') };
  }

  async function search(query) {
    const json = await loadRegistry();
    const { street, number, postcode, district, town } = parse(query);
    // Code postal seul : son centre (Code-Point Open)
    if (postcode && !street.length) {
      const code = json.codes.get(postcode.replace(/\s/g, ''));
      if (!code) return { results: [] };
      const c = allCommunes.find((x) => x.properties.NISCODE === code.borough);
      return { results: [{ lat: code.lat, lon: code.lon, number: null, street: null, pc: code.pc, borough: code.borough, postcodeOnly: true,
        label: `${code.pc}, ${c ? communeName(c.properties) : ''}` }] };
    }
    if (!street.length) return { results: [] };
    const match = (words, townText) => {
      const list = [];
      const text = words.join(' ');
      json.rues.forEach((entry) => {
        if (district && entry.pc && entry.pc !== district) return;
        if (townText && !entry.town.includes(townText)) return;
        const name = entry.tokens.join(' ');
        const best = name === text ? 3 : name.startsWith(text) ? 2 : words.every((w) => entry.tokens.some((x) => x.startsWith(w))) ? 1 : 0;
        if (best) list.push({ entry, best });
      });
      return list;
    };
    let scored = match(street, town);
    // « Baker Street Westminster » : à défaut de voie, les derniers mots sont le borough
    for (let k = 1; !scored.length && !town && k <= 2 && street.length > k; k += 1) {
      scored = match(street.slice(0, -k), street.slice(-k).join(' '));
    }
    const top = Math.max(0, ...scored.map((x) => x.best));
    const streets = scored.filter((x) => x.best === top).map((x) => x.entry).slice(0, 30);
    if (!number) {
      return { results: streets.slice(0, 8).map((entry) => ({ ...resultFor(entry, json.echelle, Math.floor(entry.list.length / 2)),
        label: `${entry.fr}, ${entry.pc ? `${entry.pc} ` : ''}${townOf(entry)}`, number: null })) };
    }
    const exact = streets.map((entry) => ({ entry, index: entry.list.findIndex((n) => n.toUpperCase() === number) })).filter((x) => x.index >= 0);
    if (exact.length) return { results: exact.map((x) => resultFor(x.entry, json.echelle, x.index)) };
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

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const query = input.value.trim();
    if (!query) return;
    say(t('addressSearching'));
    results.hidden = true;
    results.innerHTML = '';
    try {
      const outcome = await search(query);
      found = outcome.results;
      if (!found.length) { say(t('addressNone')); return; }
      if (!outcome.missing && found.length === 1) { show(found[0]); return; }
      say(outcome.missing ? t('addressMissing').replace('{n}', outcome.missing) : t('addressChoose'));
      results.innerHTML = found.slice(0, 8).map((r, i) => `<li><button type="button" class="action" data-i="${i}">${label(r)}${r.estimated ? ` (${t('addressEstimate')})` : ''}</button></li>`).join('');
      results.hidden = false;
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
    if (button) show(found[Number(button.dataset.i)]);
  });
  input.addEventListener('input', () => { if (!input.value) { say(''); results.hidden = true; marker.clearLayers(); } });
  onLanguage(() => { if (!results.hidden) { results.hidden = true; say(''); } });
})();
