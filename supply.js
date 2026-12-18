// Ravitaillement des véhicules : stations-service et bornes de recharge, à Londres et jusqu'à 120 km (OpenStreetMap, TfL), avec le grand axe
// qu'elles bordent ; nombre officiel de bornes par borough (Department for Transport). Données : scripts/build_ravitaillement.py.
const supply = { points: null, official: null, counts: { communes: {}, quartiers: {}, secteurs: {} } };
const supplyReady = Promise.all([getJson('ravitaillement.json'), getJson('bornes_officielles.json')]).then(([json, official]) => {
  const at = Object.fromEntries(json.champs.map((name, i) => [name, i]));
  supply.updated = json.maj;
  supply.official = official;
  supply.points = json.points.map((row) => ({ lon: row[at.lon], lat: row[at.lat], kind: row[at.genre], fast: row[at.rapide] === 1, axis: row[at.axe], get: (name) => row[at[name]],
    communes: json.boroughs[row[at.borough]], quartiers: json.wards[row[at.ward]], secteurs: json.lsoa[row[at.lsoa]] }));
  // [stations, emplacements de bornes sur la carte]
  supply.points.forEach((p) => Object.entries(supply.counts).forEach(([level, table]) => {
    if (!p[level]) return;
    table[p[level]] = table[p[level]] || [0, 0];
    table[p[level]][p.kind] += 1;
  }));
  document.dispatchEvent(new Event('supply-ready'));
});
supplyReady.catch(console.error);

// [stations, emplacements de bornes] d'une zone ; « ensembles » = territoire de référence
const supplyCounts = (level, code) => (!supply.points ? null : level !== 'ensembles' ? supply.counts[level][code] || [0, 0]
  : refCommunes().reduce((sum, c) => sum.map((n, i) => n + (supply.counts.communes[c.properties.NISCODE]?.[i] || 0)), [0, 0]));
// Nombre officiel : [toutes les bornes publiques, 50 kW et plus], par borough ou pour l'ensemble
const supplyOfficial = (level, code) => (!supply.official ? null : level === 'communes' ? supply.official.communes[code] || null
  : level === 'ensembles' ? refCommunes().reduce((sum, c) => sum.map((n, i) => n + supply.official.communes[c.properties.NISCODE][i]), [0, 0]) : null);
const supplyDate = () => new Date(supply.official.date).toLocaleDateString(LOCALES[lang], { year: 'numeric', month: 'long' });

function supplyLineHtml(code) {
  const c = supplyCounts('quartiers', code);
  return c ? `${t('fuelStations')} : ${number(c[0])} · ${t('evMapped').toLowerCase()} : ${number(c[1])}<br>` : '';
}

function supplySectionHtml(p) {
  if (!supply.points || !population) return `<p class="note">${t('loading')}</p>`;
  const year = population.annees[population.annees.length - 1];
  const residents = getPopulation(p.NISCODE, year);
  const everyone = refCommunes().reduce((sum, c) => sum + getPopulation(c.properties.NISCODE, year), 0);
  const [fuel, mapped] = supplyCounts('communes', p.NISCODE);
  const all = supplyOfficial('communes', p.NISCODE);
  const ref = supplyOfficial('ensembles');
  const near = supply.points.filter((s) => s.kind === 0 && s.communes === p.NISCODE && s.axis).length;
  const rate = (n, people) => (n / people) * 1e5;
  const line = (label, n, reference) => `<dt>${label}</dt><dd>${number(n)}<br><small>${number(rate(n, residents), 1)} ${t('per100k').toLowerCase()}</small><br>${vsRegion(rate(n, residents), rate(reference, everyone), 1)}</dd>`;
  return `<dl class="facts">${line(t('fuelStations'), fuel, supplyCounts('ensembles')[0])}<dt>${t('fuelNearAxis')}</dt><dd>${number(near)}</dd>`
    + `${line(`${t('evOfficial')} (${supplyDate()})`, all[0], ref[0])}${line(t('evOfficialFast'), all[1], ref[1])}<dt>${t('evMapped')}</dt><dd>${number(mapped)}</dd></dl>`
    + `<p class="note">${t('evGapNote')}</p>`;
}

let supplyLegend = () => '';
(() => {
  const COLORS = { fuel: '#ca8a04', fast: '#047857', slow: '#34d399' };
  const boxes = { 'supply-fuel': 0, 'supply-ev': 1 };
  const scope = document.getElementById('supply-scope');
  const power = document.getElementById('supply-power');
  const draw = pointLayer({ limit: 2900, far: 3.5 });
  const on = (id) => checkbox(id).checked;
  const escape = (text) => String(text ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const colorOf = (p) => (p.kind === 0 ? COLORS.fuel : p.fast ? COLORS.fast : COLORS.slow);

  function popup(p) {
    const title = t(p.kind === 0 ? 'near_station' : 'evPoint');
    const name = escape(p.get('nom'));
    const facts = [
      p.get('operateur') && `${t('operator')} : ${escape(p.get('operateur'))}`,
      p.axis && `${t('nearAxis')} : <b>${p.axis}</b>`,
      p.get('aire') && `${t('serviceArea')} : ${escape(p.get('aire'))}`,
      p.get('horaires') && `${t('shopHours')} : ${p.get('horaires') === '24/7' ? t('open24') : escape(p.get('horaires'))}`,
      p.kind === 1 && `${t('evPower')} : ${p.get('kw') ? `${number(p.get('kw'))} kW` : p.fast ? t('evFastUnknown') : t('notShown')}`,
      p.kind === 1 && p.get('prises') && `${t('evSockets')} : ${number(p.get('prises'))}`,
      p.get('gpl') && t('lpg'), p.get('poids_lourds') && t('fuelHgv'),
    ].filter(Boolean).join('<br>');
    const ref = p.get('ref');
    return `<b>${name || title}</b><br>${name ? `${title}<br>` : ''}${facts}<p class="note">${t(p.kind === 0 ? 'fuelPowerNote' : 'evPowerNote')}</p><small>${ref === 'tfl' ? 'Transport for London'
      : `<a href="https://www.openstreetmap.org/${ref}" target="_blank" rel="noopener">OpenStreetMap</a>`}</small>`;
  }

  async function render() {
    document.getElementById('supply-options').hidden = !on('supply-fuel') && !on('supply-ev');
    power.hidden = !on('supply-ev');
    riskApi.updateMask?.();
    if (!on('supply-fuel') && !on('supply-ev')) { draw(null); return; }
    await supplyReady;
    const bounds = map.getBounds().pad(0.05);
    draw(supply.points.filter((p) => on(p.kind === 0 ? 'supply-fuel' : 'supply-ev') && (scope.value === 'all' || p.axis)
      && (p.kind === 0 || power.value === 'all' || p.fast) && bounds.contains([p.lat, p.lon])), colorOf, popup);
  }
  const update = () => render().catch(console.error);
  let fitted = false;
  Object.keys(boxes).forEach((id) => checkbox(id).addEventListener('change', () => {
    if (on(id) && !fitted && !selectedCommune && map.getZoom() < 11) { fitted = true; map.fitBounds([[51.05, -1.0], [51.95, 0.75]], framing()); }
    update();
    mapLegend.refresh();
  }));
  [scope, power].forEach((el) => el.addEventListener('change', update));
  map.on('moveend', () => { if (on('supply-fuel') || on('supply-ev')) update(); });
  const stamp = () => { if (supply.updated) document.getElementById('supply-updated').textContent = `${t('updatedOn')} ${new Date(supply.updated).toLocaleDateString(LOCALES[lang], { year: 'numeric', month: 'long', day: 'numeric' })}. ${t('updatedWeekly')}`; };
  onLanguage(stamp);
  supplyReady.then(stamp);

  supplyLegend = () => {
    const dot = (color, key) => `<div><i class="swatch dot" style="background:${color}"></i><span>${t(key)}</span></div>`;
    return (checkbox('supply-fuel')?.checked ? dot(COLORS.fuel, 'near_station') : '')
      + (checkbox('supply-ev')?.checked ? dot(COLORS.fast, 'evFast') + (power.value === 'all' ? dot(COLORS.slow, 'evSlow') : '') : '');
  };
  power.addEventListener('change', () => mapLegend.refresh());
})();
