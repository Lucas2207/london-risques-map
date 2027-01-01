// Commune sélectionnée : surbrillance et fiche (informations, puis couches à activer pour cette zone).
(() => {
  const card = document.getElementById('commune-card');
  const highlight = L.layerGroup().addTo(map);
  let year = 2025;
  let metric = 'rate';
  const open = { stats: false, housing: false, amenities: false, hospitals: false, embassies: false, supply: false, crime: false, transport: false, air: false, water: false, risks: false };
  let factFilter = 'all';

  const current = () => communes.find((c) => c.properties.NISCODE === selectedCommune);
  const show = (v) => number(v, v < 1 ? 2 : v < 10 ? 1 : 0);

  function drawHighlight() {
    highlight.clearLayers();
    const commune = current();
    if (!commune) return;
    const geometry = commune.layer.feature.geometry;
    L.polygon([WORLD, ...outerRings(geometry)],
      { pane: 'highlight', stroke: false, fillColor: '#111827', fillOpacity: 0.22, interactive: false }).addTo(highlight);
    L.geoJSON(commune.layer.feature,
      { pane: 'highlight', interactive: false, style: { color: '#f59e0b', weight: 4, fill: false } }).addTo(highlight);
  }

  // City of London : catégories nationales de la City of London Police qui regroupent plusieurs indicateurs de la Met
  function cityGroups(p, index, valueOf) {
    const groups = crimeData.city?.groupes;
    if (p.NISCODE !== 'E09000001' || !groups) return '';
    const convert = (count) => {
      if (metric === 'count') return count;
      if (metric === 'km2') return count / (p.AREA / 1e6);
      return (count / getPopulation(p.NISCODE, crimeData.annees[index])) * 1000;
    };
    const rows = Object.values(groups).map((g) => `<li><span>${g[lang] || g.fr}</span> <b>${show(convert(g.valeurs[index]))}</b></li>`).join('');
    return `<p class="note"><b>${t('cityCrimeTitle')}</b></p><ul class="indicators city-groups">${rows}</ul><p class="note">${t('cityCrimeNote')}</p>`;
  }

  function crimeSection(p) {
    if (!crimeData) return '';
    const index = crimeData.annees.indexOf(year);
    const valueOf = (key, i) => {
      const count = crimeData.communes[p.NISCODE][key][i];
      if (count === null || metric === 'count') return count;
      if (metric === 'km2') return count / (p.AREA / 1e6);
      return (count / getPopulation(p.NISCODE, crimeData.annees[i])) * 1000;
    };
    const active = crimeLayer?.active();
    const options = (list, value) => list.map(([v, text]) => `<option value="${v}"${String(v) === String(value) ? ' selected' : ''}>${text}</option>`).join('');
    // Écart à la moyenne régionale (taux pour 1 000 habitants, année choisie)
    const region = regionFigures();
    const vsLine = (key) => {
      if (metric !== 'rate' || !region || year !== region.crimeYear || valueOf(key, index) === null) return '';
      return `<div class="vs-line">${vsRegion(valueOf(key, index), region.rate[key], region.rate[key] < 1 ? 2 : region.rate[key] < 10 ? 1 : 0)}</div>`;
    };
    const rows = Object.keys(crimeData.indicateurs).map((key) => {
      const on = active?.indicator === key;
      const series = on
        ? `<table class="series"><tr>${crimeData.annees.map((y) => `<th>${y}</th>`).join('')}</tr>`
          + `<tr>${crimeData.annees.map((_, i) => `<td>${show(valueOf(key, i))}</td>`).join('')}</tr></table>`
        : '';
      return `<li data-fact="${key}"${factFilter !== 'all' && factFilter !== key ? ' hidden' : ''}><button type="button" data-indicator="${key}" aria-pressed="${on}"><span>${t(`ind_${key}`)}</span>`
        + `<b>${show(valueOf(key, index))}</b></button>${vsLine(key)}${series}</li>`;
    }).join('');
    const factSelect = `<select data-setting="fact" aria-label="${t('addressFactChoice')}"><option value="all">${t('addressAllFacts')}</option>${Object.keys(crimeData.indicateurs).map((key) => `<option value="${key}"${key === factFilter ? ' selected' : ''}>${t(`ind_${key}`)}</option>`).join('')}</select>`;
    return `<div class="row"><select data-setting="year">${options([...crimeData.annees].reverse().map((y) => [y, y]), year)}</select>`
      + `<select data-setting="metric">${options([['rate', t('rate')], ['count', t('count')], ['km2', t('km2')]], metric)}</select></div>`
      + `${factSelect}<p class="note">${t('crimeHelp')}</p><ul class="indicators">${rows}</ul>${cityGroups(p, index, valueOf)}<p class="note">${t('crimeNote')}</p>`;
  }

  function statsSection(p) {
    if (!population) return '';
    const rows = population.annees.map((y) => `<tr><td>${y}</td><td>${number(getPopulation(p.NISCODE, y))}</td>`
      + `<td>${number(Math.round(getPopulation(p.NISCODE, y) / (p.AREA / 1e6)))}</td></tr>`).join('');
    return `<table class="series"><tr><th>${t('jan1')}</th><th>${t('inhabitants')}</th><th>${t('densityUnit')}</th></tr>${rows}</table>`
      + `<label><input type="checkbox" data-setting="quarters"${popLayer?.quartersShown() ? ' checked' : ''}> ${t('showQuarters')}</label>`
      + `<p class="note">${t('srcPop')}</p>`;
  }

  const risksSection = (commune) => (typeof riskApi === 'undefined' || !riskApi.sectionHtml ? '' : riskApi.sectionHtml(commune));

  // Qualité de l'air : mêmes réglages que dans le panneau des couches (les deux restent synchronisés)
  function airSection() {
    const on = checkbox('show-air').checked;
    const select = (id) => {
      const el = document.getElementById(id);
      return `<select data-air="${id}" aria-label="${el.getAttribute('aria-label') || ''}">${[...el.options].map((o) => `<option value="${o.value}"${o.value === el.value ? ' selected' : ''}>${o.textContent}</option>`).join('')}</select>`;
    };
    return `<label><input type="checkbox" data-air-toggle${on ? ' checked' : ''}> ${t('airLayer')}</label>`
      + (on ? `${select('air-pollutant')}<p class="note">${t(`airInfo_${document.getElementById('air-pollutant').value}`)}</p>${select('air-year')}${select('air-detail')}${select('air-threshold')}` : '');
  }

  const waterSection = (p) => waterTextHtml(p.DEP, postcodesOf(p), p.NISCODE)
    + waterLinksHtml(p.DEP, p.NISCODE)
    + pfasHtml();

  function render() {
    const commune = current();
    card.hidden = !commune;
    if (!commune) return;
    const p = commune.properties;
    const latest = population ? population.annees[population.annees.length - 1] : null;
    const residents = latest ? getPopulation(p.NISCODE, latest) : null;
    const section = (id, title, html) => `<details data-section="${id}"${open[id] ? ' open' : ''}><summary>${title}</summary>${html}</details>`;
    const scroll = card.scrollTop;
    card.innerHTML = `<header class="box-head"><h2>${communeName(p)}</h2>`
      + `<button type="button" class="fold" data-close aria-label="${t('close')}">×</button></header>`
      + averageSelectHtml()
      + '<dl class="facts">'
      + (residents ? `<dt>${t('inhabitants')} (${latest})</dt><dd>${number(residents)}</dd>`
        + `<dt>${t('density')}</dt><dd>${number(Math.round(residents / (p.AREA / 1e6)))}<br>${vsRegion(residents / (p.AREA / 1e6), regionFigures()?.density)}</dd>` : '')
      + `<dt>${t('area')}</dt><dd>${number(p.AREA / 1e6, 2)} km²</dd></dl>`
      + `<p class="police">${policeHtml(p.POLICEZONE)}</p>`
      + `<div class="row">${compareButton(`c:${p.NISCODE}`)}<button type="button" class="action" data-compare-years="c:${p.NISCODE}">${t('crimeOverYears')}</button><button type="button" class="action" data-close>${t('back')}</button></div>`
      + section('stats', t('statistics'), statsSection(p))
      + section('housing', t('housing'), housingSectionHtml(housingOf('communes', p.NISCODE), 'communes'))
      + section('amenities', t('amenitiesTitle'), amenitySectionHtml(p))
      + section('hospitals', t('placeHospitals'), ownSectionHtml('hospitals', p))
      + section('embassies', t('placeEmbassies'), ownSectionHtml('embassies', p))
      + section('supply', t('supply'), typeof supplySectionHtml === 'function' ? supplySectionHtml(p) : '')
      + section('crime', t('crime'), crimeSection(p))
      + section('transport', t('transportStops'), stopsHtml(stopsOf('communes', p.NISCODE), p.AREA / 1e6, 'arrets_par_borough.csv'))
      + section('air', t('air'), airSection())
      + section('water', t('addressWater'), waterSection(p))
      + section('risks', t('risks'), risksSection(commune));
    card.scrollTop = scroll;
    card.querySelectorAll('details').forEach((el) => el.addEventListener('toggle', () => { open[el.dataset.section] = el.open; }));
  }

  card.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) { selectCommune(null); return; }
    const button = e.target.closest('[data-indicator]');
    if (!button) return;
    // Un second clic sur le même type de fait retire la couche
    if (button.getAttribute('aria-pressed') === 'true') crimeLayer.hide();
    else crimeLayer.show(button.dataset.indicator, year);
    render();
  });
  card.addEventListener('change', (e) => {
    if (e.target.matches('[data-air-toggle]')) {
      checkbox('show-air').checked = e.target.checked;
      checkbox('show-air').dispatchEvent(new Event('change'));
      return;
    }
    if (e.target.dataset.air) {
      const source = document.getElementById(e.target.dataset.air);
      source.value = e.target.value;
      source.dispatchEvent(new Event('change'));
      return;
    }
    if (e.target.dataset.risk) { riskApi.set(e.target.dataset.risk, e.target.checked); return; }
    const { setting } = e.target.dataset;
    if (!setting) return;
    if (setting === 'year') {
      year = Number(e.target.value);
      const active = crimeLayer.active();
      if (active) crimeLayer.show(active.indicator, year);
    } else if (setting === 'metric') {
      metric = e.target.value;
      const select = document.getElementById('crime-metric');
      select.value = metric;
      select.dispatchEvent(new Event('change'));
    } else if (setting === 'fact') {
      factFilter = e.target.value;
    } else if (setting === 'quarters') popLayer.showQuarters(e.target.checked, 'quartiers');
    render();
  });
  // La fiche suit les réglages faits dans l'encart des couches
  ['show-crime', 'crime-indicator', 'crime-year', 'show-pop', 'pop-level', 'show-air', 'air-pollutant', 'air-year', 'air-detail', 'air-threshold'].forEach((id) => {
    document.getElementById(id).addEventListener('change', render);
  });

  document.addEventListener('risks-changed', render);
  document.addEventListener('air-ready', render);
  document.addEventListener('housing-ready', render);
  ['amenities-ready', 'supply-ready'].forEach((name) => document.addEventListener(name, render));
  // Nouveau borough : fiche ouverte avec toutes les sections repliées
  let shown = null;
  onSelection(() => {
    if (selectedCommune !== shown) { Object.keys(open).forEach((id) => { open[id] = false; }); card.scrollTop = 0; }
    shown = selectedCommune;
    drawHighlight();
    render();
  });
  onLanguage(render);
  // Moyenne du territoire (densité d'arrêts) : change avec la case Petite couronne
  onTerritory(render);
  onAverage(render);
  Promise.all([crimeReady, populationReady, contactsReady]).then(render).catch(console.error);
  stopsReady.then(render);
})();
