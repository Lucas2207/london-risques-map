// Comparaison côte à côte : 2 à 4 cartes synchronisées, une année (et au besoin un indicateur) par carte.
// Les boroughs ont plusieurs années (population 2018–2025, criminalité 2021–2025) ; les wards n'ont que mi-2025.
(() => {
  const BLUES = ['#eff3ff', '#bdd7e7', '#6baed6', '#3182bd', '#08519c'];
  const BLUES_QUARTERS = ['#f1f6fc', '#d3e3f3', '#a9cce5', '#7fb2d8', '#4f93c8', '#2b6cae', '#0b3d7a'];
  const REDS = ['#fee5d9', '#fcae91', '#fb6a4a', '#de2d26', '#a50f15'];
  const NO_DATA = '#d1d5db';
  const POP_THEMES = ['density', 'residents'];
  const root = document.getElementById('split');
  const state = { count: 4, panes: [], sync: true, metric: 'rate', level: 'communes' };
  let maps = [];
  let ready;
  let outline;
  let lock = false;

  const isPop = (theme) => POP_THEMES.includes(theme);
  const dark = () => document.documentElement.dataset.theme === 'dark';
  const format = (v) => number(v, v < 1 ? 2 : v < 10 ? 1 : 0);
  const themes = () => [...POP_THEMES, ...Object.keys(crimeData.indicateurs)];
  const themeLabel = (theme) => (isPop(theme) ? t(theme) : t(`ind_${theme}`));
  const levelOf = (theme) => (isPop(theme) ? state.level : 'communes');
  const yearsOf = (theme) => (levelOf(theme) === 'quartiers' ? [QUARTER_YEAR] : isPop(theme) ? population.annees : crimeData.annees);
  const unitOf = (theme) => {
    if (isPop(theme)) return t(theme === 'density' ? 'densityUnit' : 'inhabitants');
    return t({ rate: 'unitRate', count: 'unitCount', km2: 'unitKm2' }[state.metric]);
  };

  // Valeur d'un territoire (arrondissement : communes.geojson ; quartier : quartiers.geojson)
  function valueOf(theme, year, p) {
    if (levelOf(theme) === 'quartiers') return p[theme === 'density' ? 'densite' : 'population'];
    if (theme === 'density') return getPopulation(p.NISCODE, year) / (p.AREA / 1e6);
    if (theme === 'residents') return getPopulation(p.NISCODE, year);
    const count = crimeData.communes[p.NISCODE][theme][crimeData.annees.indexOf(year)];
    if (count === null) return null;
    if (state.metric === 'rate') return (count / getPopulation(p.NISCODE, year)) * 1000;
    return state.metric === 'km2' ? count / (p.AREA / 1e6) : count;
  }
  const territories = (theme) => (levelOf(theme) === 'quartiers' ? quartersData.features : communes.map((c) => c.layer.feature));

  // Mêmes seuils (quintiles sur toutes les années) pour toutes les cartes d'un même indicateur : couleurs comparables
  function limitsFor(theme) {
    const all = territories(theme).flatMap((f) => yearsOf(theme).map((y) => valueOf(theme, y, f.properties))).filter((v) => v !== null).sort((a, b) => a - b);
    const n = colors(theme).length;
    const quantiles = Array.from({ length: n - 1 }, (_, i) => all[Math.floor(((i + 1) / n) * (all.length - 1))]);
    return isPop(theme) ? quantiles : [...new Set(quantiles)].filter((limit) => limit > 0 && limit < all[all.length - 1]);
  }
  const colors = (theme) => (isPop(theme) ? (levelOf(theme) === 'quartiers' ? BLUES_QUARTERS : BLUES) : REDS);

  function legendHtml(pane) {
    const limits = limitsFor(pane.theme);
    const palette = colors(pane.theme).slice(0, limits.length + 1);
    const bounds = [0, ...limits];
    const rows = palette.map((color, i) => `<div><i class="swatch fill" style="background:${color}"></i><span>${i === palette.length - 1
      ? `${t('moreThan')} ${format(bounds[i])}` : `${isPop(pane.theme) && i ? number(Math.round(bounds[i]) + 1) : format(bounds[i])} – ${format(bounds[i + 1])}`}</span></div>`).join('');
    const level = levelOf(pane.theme) === 'quartiers' ? ` ${t('perQuarter')}` : '';
    return `<p class="legend-title">${themeLabel(pane.theme)}${level}<br>${unitOf(pane.theme)}</p>${rows}`;
  }

  function fillSelect(select, values, labelOf, selected) {
    select.innerHTML = '';
    values.forEach((v) => select.add(new Option(labelOf(v), v)));
    select.value = String(selected);
  }

  function paint(index) {
    const pane = state.panes[index];
    const map = maps[index];
    const el = root.children[index + 1];
    if (pane.layer) map.removeLayer(pane.layer);
    const quarters = levelOf(pane.theme) === 'quartiers';
    const limits = limitsFor(pane.theme);
    const palette = colors(pane.theme);
    const showLabels = !quarters && state.count <= 2;  // à 3 ou 4 cartes les noms se chevauchent : info au survol
    pane.layer = L.geoJSON(quarters ? quartersData : { type: 'FeatureCollection', features: communes.map((c) => c.layer.feature) }, {
      style: (f) => {
        const v = valueOf(pane.theme, pane.year, f.properties);
        return { color: dark() ? '#17171c' : '#fff', weight: quarters ? 0.7 : 1.4, fillOpacity: 0.9, fillColor: v === null ? NO_DATA : palette[limits.filter((limit) => v > limit).length] };
      },
      onEachFeature: (f, layer) => {
        const p = f.properties;
        const name = quarters ? quarterName(p) : communeName(p);
        const v = valueOf(pane.theme, pane.year, p);
        const text = v === null ? t('notShown') : format(v);
        layer.bindPopup(() => `<b>${name}</b><br>${themeLabel(pane.theme)}, ${pane.year}<br>${text} <small>${unitOf(pane.theme)}</small>`);
        layer.on('mouseover', () => layer.setStyle({ weight: 3, color: '#111827' }));
        layer.on('mouseout', () => pane.layer.resetStyle(layer));
        layer.bindTooltip(`<b>${name}</b><br>${text}`, showLabels
          ? { permanent: true, direction: 'center', className: 'split-label' } : { sticky: true });
      },
    }).addTo(map);
    // Contour de la Région par-dessus
    if (pane.outline) map.removeLayer(pane.outline);
    pane.outline = L.geoJSON(outline, { interactive: false, style: { color: dark() ? '#ececf1' : '#1f2a37', weight: 2.4, fill: false } }).addTo(map);
    el.querySelector('.split-legend').innerHTML = legendHtml(pane);
    el.querySelector('.split-year').textContent = pane.year;
    const years = yearsOf(pane.theme);
    fillSelect(el.querySelector('.pane-year'), [...years].reverse(), (y) => y, pane.year);
    fillSelect(el.querySelector('.pane-theme'), themes(), themeLabel, pane.theme);
  }

  function clamp(pane) {
    const years = yearsOf(pane.theme);
    if (!years.includes(pane.year)) pane.year = years[years.length - 1];
  }

  function build() {
    maps.forEach((m) => m.remove());
    maps = [];
    root.querySelectorAll('.split-pane').forEach((el) => el.remove());
    root.dataset.count = state.count;
    state.panes.forEach((pane, i) => {
      const el = document.createElement('div');
      el.className = 'split-pane';
      el.innerHTML = '<div class="split-map"></div>'
        + '<div class="split-head card"><select class="pane-theme"></select><select class="pane-year"></select></div>'
        + '<div class="split-year" aria-hidden="true"></div><div class="split-legend card"></div>';
      root.appendChild(el);
      el.querySelector('.pane-theme').addEventListener('change', (e) => { pane.theme = e.target.value; clamp(pane); paint(i); });
      el.querySelector('.pane-year').addEventListener('change', (e) => { pane.year = Number(e.target.value); paint(i); });
      const map = L.map(el.querySelector('.split-map'), { zoomControl: false, attributionControl: false, zoomSnap: 0.25, zoomDelta: 0.5, minZoom: 9 });
      map.on('move', () => {
        if (lock || !state.sync) return;
        lock = true;
        maps.forEach((other) => { if (other !== map) other.setView(map.getCenter(), map.getZoom(), { animate: false }); });
        lock = false;
      });
      maps.push(map);
    });
    maps.forEach((map) => map.invalidateSize());
    const bounds = L.geoJSON(outline).getBounds();
    maps.forEach((map) => map.fitBounds(bounds, { padding: [8, 8] }));
    state.panes.forEach((_, i) => paint(i));
    maps.forEach((map) => map.invalidateSize());
  }

  // Années successives : les N dernières années disponibles, de la plus ancienne à la plus récente
  function successive() {
    const theme = state.panes[0].theme;
    const years = yearsOf(theme);
    const last = years.slice(-state.count);
    state.panes.forEach((pane, i) => { pane.theme = theme; pane.year = last[Math.min(i, last.length - 1)]; });
    state.panes.forEach((_, i) => paint(i));
    note();
  }

  function note() {
    const quarters = state.panes.some((pane) => levelOf(pane.theme) === 'quartiers');
    document.getElementById('split-note').textContent = quarters ? t('quarterOneYear') : t('sameScale');
  }

  function setCount(count) {
    state.count = count;
    while (state.panes.length < count) {
      const last = state.panes[state.panes.length - 1] || { theme: 'density', year: population.annees[population.annees.length - 1] };
      state.panes.push({ theme: last.theme, year: last.year });
    }
    state.panes.length = count;
    root.querySelectorAll('[data-count]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.count) === count)));
    build();
    note();
  }

  function bar() {
    const themeSelect = document.getElementById('split-theme');
    fillSelect(themeSelect, themes(), themeLabel, state.panes[0].theme);
    fillSelect(document.getElementById('split-metric'), ['rate', 'count', 'km2'], (m) => t(m), state.metric);
    fillSelect(document.getElementById('split-level'), ['communes', 'quartiers'], (l) => t(l === 'communes' ? 'byCommune' : 'byQuarter'), state.level);
    root.querySelector('[data-i18n="splitTitle"]').textContent = t('splitTitle');
    root.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    root.querySelectorAll('[data-lang]').forEach((el) => el.setAttribute('aria-pressed', String(el.dataset.lang === lang)));
    const toggle = document.getElementById('split-theme-toggle');
    toggle.setAttribute('aria-checked', String(dark()));
    toggle.querySelector('.thumb').textContent = dark() ? '☾' : '☀︎';
  }

  function refreshAll() {
    if (root.hidden || !ready) return;
    bar();
    state.panes.forEach((pane) => clamp(pane));
    state.panes.forEach((_, i) => paint(i));
    note();
  }

  async function open() {
    await Promise.all([populationReady, crimeReady, quartersReady, regionReady]).then(([, , , region]) => { outline = regionFeature(region); });
    ready = true;
    // Départ : l'indicateur affiché sur la grande carte, sinon la densité
    const active = crimeLayer.active();
    const theme = active ? active.indicator : 'density';
    const metric = document.getElementById('crime-metric').value;
    state.metric = metric;
    const latest = yearsOf(theme).slice(-state.count);
    state.panes = Array.from({ length: state.count }, (_, i) => ({ theme, year: latest[Math.min(i, latest.length - 1)] }));
    document.body.classList.add('split-mode');
    map.closePopup();
    root.hidden = false;
    bar();
    setCount(state.count);
  }

  function close() {
    root.hidden = true;
    document.body.classList.remove('split-mode');
    maps.forEach((m) => m.remove());
    maps = [];
    map.invalidateSize();
  }

  document.getElementById('split-open').addEventListener('click', () => open().catch(console.error));
  document.getElementById('split-close').addEventListener('click', close);
  document.getElementById('split-successive').addEventListener('click', successive);
  root.querySelectorAll('[data-count]').forEach((b) => b.addEventListener('click', () => setCount(Number(b.dataset.count))));
  document.getElementById('split-sync').addEventListener('change', (e) => { state.sync = e.target.checked; });
  document.getElementById('split-theme').addEventListener('change', (e) => {
    state.panes.forEach((pane) => { pane.theme = e.target.value; clamp(pane); });
    state.panes.forEach((_, i) => paint(i));
    note();
  });
  document.getElementById('split-metric').addEventListener('change', (e) => { state.metric = e.target.value; state.panes.forEach((_, i) => paint(i)); });
  document.getElementById('split-level').addEventListener('change', (e) => {
    state.level = e.target.value;
    state.panes.forEach((pane) => clamp(pane));
    state.panes.forEach((_, i) => paint(i));
    note();
  });
  root.querySelectorAll('[data-lang]').forEach((el) => el.addEventListener('click', () => setLanguage(el.dataset.lang)));
  document.getElementById('split-theme-toggle').addEventListener('click', () => document.getElementById('theme-toggle').click());
  new MutationObserver(() => refreshAll()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  onLanguage(refreshAll);
  window.addEventListener('resize', () => { if (!root.hidden) { maps.forEach((m) => m.invalidateSize()); state.panes.forEach((_, i) => paint(i)); } });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !root.hidden) close(); });
})();
