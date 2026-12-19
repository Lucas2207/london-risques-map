// Risques naturels et géologiques (crues de la Tamise et des rivières, anciennes décharges, séismes) et industriels (COMAH, canalisations, électricité, eau, nucléaire).
// Données : data/processed/risques/ (voir scripts/build_risques.py).
let riskLegend = () => '';
const riskApi = {};

(() => {
  // (nom FRANCE hérité de la carte de Paris : emprise du pays)
  const FRANCE = L.latLngBounds([49.8, -8.3], [59.0, 2.1]);
  const AROUND = L.latLngBounds([50.6, -1.9], [52.5, 1.8]); // emprise des couches OpenStreetMap (~120 km autour de Londres)
  // Classes de l'Environment Agency (emboîtées) : risque élevé (≥ 3,3 % par an), moyen et plus (≥ 1 %), faible et plus (≥ 0,1 %) ; mêmes clés que Paris
  const FLOOD = { 25: ['#08519c', 'T_freq'], 100: ['#3182bd', 'T_moy'], 1000: ['#9ecae1', 'T_ext'] };
  // Anciennes décharges : déchets biodégradables (ménagers, industriels…) ou inertes seulement (clés héritées de Paris)
  const UNDERGROUND = { carriere: ['#8c510a', 'quarries'], gypse: ['#bf812d', 'gypsum'] };
  const PIPES = { gaz: '#1b9e77', hydrocarbures: '#7570b3', chimie: '#d95f02' };
  // Décharges autorisées : couleur = nature des déchets, remplissage = état du permis
  const LANDFILL = { dangereux: '#b91c1c', non_inertes: '#9a3412', inertes: '#78716c' };
  // Sites industriels à risque (registres de l'Environment Agency), stations-service et pressings
  const CHEM = { chimie: '#7e22ce', dechets_dangereux: '#b91c1c', metaux: '#0f766e', incineration: '#c2410c', casse: '#65a30d', combustion: '#0369a1', sol: '#713f12' };
  const NEARBY = { station: '#ca8a04', pressing: '#db2777' };
  const LEVEL = { haut: '#c0392b', bas: '#f59e0b', inconnu: '#7f8c8d' };
  // Périmètre du plan particulier d'intervention (PPI) des centrales françaises de la Manche : rayon publié par Géorisques
  const NUC = { ppi: { color: '#c2410c', weight: 1.4, dashArray: '6 5', fillColor: '#f97316', fillOpacity: 0.15 } };
  const VOLT = (kv) => (kv >= 380 ? '#5b21b6' : kv >= 220 ? '#8b5cf6' : '#c4b5fd'); // 400, 275, 132 kV
  // Couches nationales (cadrage sur le Royaume-Uni) et régionales (cadrage sur ~120 km autour de Londres)
  const NATIONAL = ['chk-seveso', 'chk-seveso-zones', 'chk-nuclear', 'chk-nuclear-zones'];
  const REGIONAL = ['chk-power', 'chk-subs', 'chk-lines', 'chk-water', 'chk-pipelines'];
  const WIDE = [...NATIONAL, ...REGIONAL, 'chk-quake', 'show-air', 'chk-landfills', 'chk-chem', 'axes-road', 'axes-rail', 'axes-air', 'supply-fuel', 'supply-ev'];
  // [identifiant de case, groupe, clé du libellé]
  const DEFS = [
    ['chk-flood25', 'naturalRisks', 'flood25'], ['chk-flood100', 'naturalRisks', 'flood100'], ['chk-flood1000', 'naturalRisks', 'flood1000'],
    ['chk-quarries', 'naturalRisks', 'quarries'], ['chk-gypsum', 'naturalRisks', 'gypsum'],
    ['chk-quake', 'naturalRisks', 'quake'],
    ['chk-seveso', 'industrialRisks', 'seveso'], ['chk-chem', 'industrialRisks', 'chemSites'], ['chk-fuel', 'industrialRisks', 'fuelStations'], ['chk-dryclean', 'industrialRisks', 'dryCleaners'],
    ['chk-landfills', 'industrialRisks', 'activeLandfills'], ['chk-seveso-zones', 'industrialRisks', 'sevesoZones'], ['chk-pipelines', 'industrialRisks', 'pipelines'],
    ['chk-power', 'industrialRisks', 'power'], ['chk-subs', 'industrialRisks', 'subs'], ['chk-lines', 'industrialRisks', 'lines'], ['chk-water', 'industrialRisks', 'waterSites'],
    ['chk-nuclear', 'industrialRisks', 'nuclear'], ['chk-nuclear-zones', 'industrialRisks', 'nuclearZones'],
  ];
  DEFS.forEach(([id, group, label]) => riskLayers.push({ id, group, label }));

  map.createPane('riskAreas').style.zIndex = 360;
  map.createPane('riskMarkers').style.zIndex = 399;

  const files = {};
  const data = {};
  const load = (name) => {
    files[name] = files[name] || getJson(`risques/${name}.geojson`).then((d) => { data[name] = d.features; return d.features; });
    return files[name];
  };
  const layers = {};
  const row = (label, value) => (value || value === 0 ? `${label} : ${value}<br>` : '');
  const km = (p) => `<small>${number(p.km)} km ${t('kmFrom')}</small>`;
  const icon = (cls, html, size) => L.divIcon({ className: `risk-icon ${cls}`, html: `<span>${html}</span>`, iconSize: [size, size] });



  // Décharges dont la nature des déchets n'est pas renseignée (« mixte ») : montrées avec les deux cases
  const MIXED = '#7f6a4f';
  const landfillTip = (p) => `<b>${p.origine || t('quarries')}</b><br>${p.adresse ? `${p.adresse}<br>` : ''}`
    + `${p.debut || p.fin ? `${t('landfillYears')} : ${p.debut || '?'}–${p.fin || '?'}<br>` : ''}${t('landfillWaste')} : ${p.dechets.length ? p.dechets.map((w) => t(`waste_${w}`)).join(', ') : t('notShown')}`;
  const underground = async (kind) => L.geoJSON((await load('sous_sol')).filter((f) => inTerritory(f.properties) && [kind, 'mixte'].includes(f.properties.kind)), { pane: 'riskAreas',
    onEachFeature: ({ properties: p }, layer) => layer.bindTooltip(() => landfillTip(p), { sticky: true }),
    style: (f) => {
      const color = f.properties.kind === 'mixte' ? MIXED : UNDERGROUND[kind][0];
      return { color, weight: 1, fillColor: color, fillOpacity: 0.35, dashArray: f.properties.kind === 'gypse' ? '4 3' : f.properties.kind === 'mixte' ? '2 3' : null };
    } });

  // Stations-service et pressings du territoire choisi (OpenStreetMap)
  const nearby = async (kind) => L.layerGroup((await load('chimie_proximite')).filter(({ properties: p }) => p.kind === kind
    && communes.some((c) => c.properties.NISCODE === p.borough)).map(({ geometry, properties: p }) => L.circleMarker(
    [geometry.coordinates[1], geometry.coordinates[0]], { pane: 'riskMarkers', radius: 4.5, color: '#fff', weight: 1, fillColor: NEARBY[kind], fillOpacity: 0.95 },
  ).bindPopup(() => `<b>${p.nom || t(`near_${kind}`)}</b><br>${t(`near_${kind}`)}${p.gpl ? ` · ${t('lpg')}` : ''}<br><p class="note">${t(`near_${kind}_note`)}</p>`
    + `<small><a href="https://www.openstreetmap.org/${p.osm}" target="_blank" rel="noopener">OpenStreetMap</a></small>`, { maxWidth: 300 })));

  const builders = {
    async flood(level) {
      const features = (await load('inondations')).filter((f) => f.properties.class === FLOOD[level][1]);
      return L.geoJSON(features, { pane: 'riskAreas', interactive: false,
        style: { color: FLOOD[level][0], weight: 0.4, fillColor: FLOOD[level][0], fillOpacity: 0.55 } });
    },
    async quake() {
      const min = Number(document.getElementById('quake-min').value);
      return L.layerGroup((await load('seismes')).filter((f) => f.properties.mag >= min).map(({ geometry, properties: p }) => L.circleMarker(
        [geometry.coordinates[1], geometry.coordinates[0]], { pane: 'riskMarkers', radius: 3 + (p.mag - 2.5) * 3.2, color: '#0f4c5c', weight: 1,
          fillColor: '#2aa198', fillOpacity: 0.55 },
      ).bindPopup(() => `<b>${t('magnitude')} ${number(p.mag, 1)}</b> <small>(${p.mtype})</small> – ${new Date(p.date).toLocaleDateString(LOCALES[lang], { year: 'numeric', month: 'long', day: 'numeric' })}<br>${p.place}<br>`
        + `${row(t('maxIntensity'), p.intensite)}${km(p)}<br><small><a href="${p.url}" target="_blank" rel="noopener">${t('quakeSheet')}</a></small>`)));
    },
    async seveso() {
      return L.layerGroup((await load('seveso_sites')).map(({ geometry, properties: p }) => L.circleMarker(
        [geometry.coordinates[1], geometry.coordinates[0]], { pane: 'riskMarkers', radius: p.seuil === 'haut' ? 7 : 5, color: '#fff', weight: 1.2,
          fillColor: LEVEL[p.seuil], fillOpacity: 0.95 },
      ).bindPopup(() => `<b>${p.nom}</b><br>${t(`seuil_${p.seuil}`)}${p.departement ? ` – ${p.departement}` : ''}<br>${row(t('address'), p.adresse)}`
        + `${row(t('activity'), p.activite)}${km(p)}`)));
    },
    async 'seveso-zones'() {
      return L.geoJSON(await load('seveso_zones'), { pane: 'riskAreas',
        style: ({ properties: p }) => ({ color: LEVEL[p.seuil], weight: 1, fillColor: LEVEL[p.seuil], fillOpacity: 0.16 }),
        onEachFeature: ({ properties: p }, layer) => layer.bindTooltip(`${p.nom || 'PPRT'}${p.etat ? ` (${p.etat})` : ''}`, { sticky: true }) });
    },
    // Décharges autorisées (Environment Agency) : Grand Londres et abords, quel que soit le territoire choisi
    async landfills() {
      return L.geoJSON(await load('decharges_actives'), { pane: 'riskAreas',
        style: ({ properties: p }) => (p.etat === 'vigueur'
          ? { color: LANDFILL[p.dechets], weight: 1.6, fillColor: LANDFILL[p.dechets], fillOpacity: 0.5 }
          : { color: LANDFILL[p.dechets], weight: 1.2, dashArray: '3 3', fillColor: LANDFILL[p.dechets], fillOpacity: 0.12 }),
        onEachFeature: ({ properties: p }, layer) => layer.bindTooltip(() => p.nom, { sticky: true })
          .bindPopup(() => `<b>${p.nom}</b><br>${t(`lf_${p.dechets}`)}<br>${t(`lf_${p.etat}`)}${p.lieu ? ` – ${p.lieu}` : ''}<br>`
            + `${row(t('operator'), p.exploitant)}${row(t('lfPermit'), p.permis ? `${p.permis}${p.depuis ? ` (${p.depuis})` : ''}` : '')}${row(t('lfType'), p.type)}${km(p)}`, { maxWidth: 320 }) });
    },
    async chem() {
      return L.layerGroup((await load('chimie_sites')).map(({ geometry, properties: p }) => L.circleMarker(
        [geometry.coordinates[1], geometry.coordinates[0]], { pane: 'riskMarkers', radius: 6.5, color: '#fff', weight: 1.2, fillColor: CHEM[p.kind], fillOpacity: 0.95 },
      ).bindPopup(() => `<b>${p.nom || t(`chem_${p.kind}`)}</b><br>${t(`chem_${p.kind}`)}${p.lieu ? ` – ${p.lieu}` : ''}<br>`
        + `${p.activites.length ? `${t('activity')} : ${p.activites.map((a) => t(`act_${a}`)).join(', ')}<br>` : ''}${row(t('operator'), p.exploitant)}${row(t('lfPermit'), p.permis)}`, { maxWidth: 320 })));
    },
    async fuel() { return nearby('station'); },
    async dryclean() { return nearby('pressing'); },
    // Anciennes décharges (Environment Agency)
    async quarries() { return underground('carriere'); },
    async gypsum() { return underground('gypse'); },
    // Canalisations de transport de gaz et d'hydrocarbures (OpenStreetMap, incomplet)
    async pipelines() {
      return L.geoJSON(await load('canalisations'), { pane: 'riskAreas',
        style: ({ properties: p }) => ({ color: PIPES[p.fluide], weight: 2, opacity: 0.9 }),
        onEachFeature: ({ properties: p }, layer) => layer.bindTooltip(`${t(`pipe_${p.fluide}`)}${p.transporteur ? ` – ${t('transporteur')} : ${p.transporteur}` : ''}`, { sticky: true }) });
    },
    async power() {
      return L.layerGroup((await load('electricite')).filter((f) => f.properties.kind === 'centrale' && f.properties.source !== 'nucléaire').map(({ geometry, properties: p }) => L.marker(
        [geometry.coordinates[1], geometry.coordinates[0]], { pane: 'riskMarkers', icon: icon('power', '⚡︎', 20) },
      ).bindPopup(() => `<b>${p.nom || t('power')}</b><br>${row(t('fuel'), t(`src_${p.source}`))}${row(t('output'), p.puissance ? `${number(p.puissance)} MW` : '')}`
        + `${row(t('operator'), p.exploitant)}${km(p)}`)));
    },
    async subs() {
      return L.layerGroup((await load('electricite')).filter((f) => f.properties.kind === 'poste').map(({ geometry, properties: p }) => L.marker(
        [geometry.coordinates[1], geometry.coordinates[0]], { pane: 'riskMarkers', icon: icon('sub', '', 12) },
      ).on('add', (e) => { e.target.getElement().firstChild.style.background = VOLT(p.kv); })
        .bindPopup(() => `<b>${p.nom || t('subs')}</b><br>${row(t('voltage'), `${p.kv} kV`)}${row(t('operator'), p.exploitant)}${km(p)}`)));
    },
    // Lignes de 150 kV et plus : trait plus épais aux tensions élevées, pointillés pour les câbles souterrains
    async lines() {
      return L.geoJSON(await load('lignes_ht'), { pane: 'riskAreas', interactive: false,
        style: ({ properties: p }) => ({ color: VOLT(p.kv), weight: p.kv >= 380 ? 2.6 : p.kv >= 220 ? 1.9 : 1.3, opacity: 0.95, dashArray: p.souterrain ? '3 4' : null }) });
    },
    // Châteaux d'eau, réservoirs, cuves et stations d'eau (OpenStreetMap, incomplet)
    async water() {
      const size = { tour: 20, reservoir: 18, cuve: 14, station: 18 };
      return L.layerGroup((await load('reservoirs_eau')).map(({ geometry, properties: p }) => L.marker(
        [geometry.coordinates[1], geometry.coordinates[0]], { pane: 'riskMarkers', icon: icon(`water ${p.kind}`, p.kind === 'station' ? '⚙︎' : '≋', size[p.kind]) },
      ).bindPopup(() => `<b>${p.nom || t(`water_${p.kind}`)}</b>${p.nom ? `<br>${t(`water_${p.kind}`)}` : ''}<br>${row(t('operator'), p.exploitant)}`
        + `${row(t('capacity'), p.capacite ? `${number(p.capacite)} m³` : '')}${row(t('heightLabel'), p.hauteur ? `${p.hauteur} m` : '')}${row(t('since'), p.depuis)}${km(p)}`
        + `<small><a href="https://www.openstreetmap.org/${p.osm}" target="_blank" rel="noopener">OpenStreetMap</a></small>`)));
    },
    async nuclear() {
      return L.layerGroup((await load('nucleaire_sites')).map(({ geometry, properties: p }) => L.marker(
        [geometry.coordinates[1], geometry.coordinates[0]], { pane: 'riskMarkers', icon: icon('nuclear', '☢︎', p.kind === 'centrale' ? 28 : 20) },
      ).bindTooltip(() => p.site, { permanent: p.kind === 'centrale' || p.km < 90, direction: 'right', offset: [14, 0], className: 'risk-tip' })
        .bindPopup(() => `<b>${p.noms[lang]}</b><br>${t(`nk_${p.kind}`)}${p.exploitant ? ` – ${p.exploitant}` : ''}<br>`
          + `${p.ppi_km ? `${t('nz_ppi')} : ${number(p.ppi_km, 1)} km${p.iode ? ` · ${t('iodine')}` : ''}<br>` : ''}${km(p)}`
          + `${p.texte ? `<p class="note">${p.texte[lang] || p.texte.fr || p.texte}</p>` : ''}${p.installations.length > 1 ? `<small>${t('installations')} : ${p.installations.join(' ; ')}</small>` : ''}`, { maxWidth: 340 })));
    },
    async 'nuclear-zones'() {
      return L.geoJSON(await load('nucleaire_zones'), { pane: 'riskAreas', interactive: false, style: ({ properties: p }) => NUC[p.zone] });
    },
  };
  const builderOf = (id) => {
    const key = id.replace('chk-', '');
    return key.startsWith('flood') ? () => builders.flood(Number(key.slice(5))) : builders[key];
  };

  // Une seule construction par couche, même si plusieurs cases la demandent en même temps (« Tout cocher »)
  const building = {};
  const buildOnce = (id) => { building[id] = building[id] || builderOf(id)(); return building[id]; };

  riskApi.updateMask = () => { map.getPane('mask').style.opacity = WIDE.some((key) => checkbox(key).checked) ? 0 : 1; };
  const fitted = {};
  async function apply(id) {
    const on = checkbox(id).checked;
    if (on && !layers[id]) layers[id] = await buildOnce(id);
    if (layers[id]) toggle(layers[id], checkbox(id).checked);
    // Les zones partent des sites : le symbole de la centrale reste affiché tant qu'une zone l'est, même si la case des sites est décochée
    if (['chk-nuclear', 'chk-nuclear-zones'].includes(id)) {
      const zonesOn = checkbox('chk-nuclear-zones').checked;
      if (on && id !== 'chk-nuclear' && !checkbox('chk-nuclear').checked) checkbox('chk-nuclear').checked = true;
      const show = checkbox('chk-nuclear').checked || zonesOn;
      if (show && !layers['chk-nuclear']) layers['chk-nuclear'] = await buildOnce('chk-nuclear');
      toggle(layers['chk-nuclear'], show);
    }
    // Étendues dans l'ordre : les aléas faibles dessous, les élevés dessus
    [1000, 100, 25].forEach((level) => { const layer = layers[`chk-flood${level}`]; if (layer && map.hasLayer(layer)) layer.bringToFront(); });
    if (on && NATIONAL.includes(id) && !fitted.france && !selectedCommune) { fitted.france = true; map.fitBounds(FRANCE, { padding: [20, 20] }); }
    if (on && REGIONAL.includes(id) && !fitted.around && !selectedCommune) { fitted.around = true; map.fitBounds(AROUND, { padding: [20, 20] }); }
    // Hors de Londres, le voile qui grise l'extérieur de la ville serait gênant
    riskApi.updateMask();
    mapLegend.refresh();
    document.dispatchEvent(new Event('risks-changed'));
  }
  DEFS.forEach(([id]) => checkbox(id).addEventListener('change', () => apply(id).catch(console.error)));
  const quakeMin = document.getElementById('quake-min');
  quakeMin.addEventListener('change', async () => {
    if (!layers['chk-quake']) return;
    map.removeLayer(layers['chk-quake']);
    layers['chk-quake'] = null;
    delete building['chk-quake'];
    if (checkbox('chk-quake').checked) await apply('chk-quake');
  });
  checkbox('chk-quake').addEventListener('change', (e) => { quakeMin.hidden = !e.target.checked; });
  document.getElementById('see-belgium').addEventListener('click', () => map.fitBounds(FRANCE, { padding: [20, 20] }));

  // Légende : seulement les couches affichées
  riskLegend = () => {
    const on = (id) => checkbox(id).checked;
    const dot = (color, label, shape = 'dot') => `<div><i class="swatch ${shape}" style="background:${color}"></i><span>${label}</span></div>`;
    const sym = (cls, text, label) => `<div><i class="swatch sym ${cls}">${text}</i><span>${label}</span></div>`;
    return [
      ...[25, 100, 1000].filter((level) => on(`chk-flood${level}`)).map((level) => dot(FLOOD[level][0], t(`flood${level}`), 'fill')),
      on('chk-quake') ? `<div><i class="swatch dot" style="background:rgba(42,161,152,.55);border-color:#0f4c5c"></i><span>${t('quakeLegend')}</span></div>` : '',
      on('chk-seveso') ? dot(LEVEL.haut, t('seuil_haut')) + dot(LEVEL.bas, t('seuil_bas')) : '',
      ...Object.entries(UNDERGROUND).filter(([, [, key]]) => on(`chk-${key}`)).map(([, [color, key]]) => dot(color, t(key), 'fill')),
      on('chk-quarries') || on('chk-gypsum') ? dot(MIXED, t('undergroundMixed'), 'fill') : '',
      on('chk-chem') ? Object.entries(CHEM).map(([k, color]) => dot(color, t(`chem_${k}`))).join('') : '',
      on('chk-fuel') ? dot(NEARBY.station, t('near_station')) : '',
      on('chk-dryclean') ? dot(NEARBY.pressing, t('near_pressing')) : '',
      on('chk-landfills') ? Object.entries(LANDFILL).map(([k, color]) => dot(color, t(`lf_${k}`), 'fill')).join('')
        + `<div><i class="swatch fill" style="background:rgba(120,113,108,.5);border:1.6px solid #78716c"></i><span>${t('lf_vigueur')}</span></div>`
        + `<div><i class="swatch fill" style="background:rgba(120,113,108,.12);border:1.4px dashed #78716c"></i><span>${t('lf_fermeture')}</span></div>` : '',
      on('chk-seveso-zones') ? dot('rgba(192,57,43,.2)', t('sevesoZones'), 'fill') : '',
      on('chk-pipelines') ? Object.entries(PIPES).map(([k, color]) => `<div><i class="swatch line" style="background:${color}"></i><span>${t(`pipe_${k}`)}</span></div>`).join('') : '',
      on('chk-power') ? sym('power', '⚡︎', t('power')) : '',
      on('chk-subs') ? dot(VOLT(400), '400 kV', 'sq') + dot(VOLT(275), '275 kV', 'sq') + dot(VOLT(132), '132 kV', 'sq') : '',
      on('chk-lines') ? [400, 275, 132].map((kv) => `<div><i class="swatch line" style="background:${VOLT(kv)}"></i><span>${kv} kV</span></div>`).join('') : '',
      on('chk-water') ? sym('water', '≋', t('water_tour')) + sym('water', '≋', t('water_reservoir')) + sym('water', '≋', t('water_cuve')) + sym('water', '⚙︎', t('water_station')) : '',
      on('chk-nuclear') ? sym('nuclear', '☢︎', t('nuclear')) : '',
      on('chk-nuclear-zones') ? dot('rgba(249,115,22,.35)', t('nz_ppi'), 'fill zone') : '',
    ].join('');
  };

  // Fiche d'une commune : cases reliées à celles de l'encart, et nombre de sites situés sur son territoire
  // Une ancienne décharge touche-t-elle le borough ? (un sommet de l'un dans l'autre suffit à ces échelles)
  const intersects = (a, b) => {
    const pts = (g) => (g.type === 'MultiPolygon' ? g.coordinates.flat(2) : g.coordinates.flat(1));
    return pts(a).some((pt) => inGeometry(pt, b)) || pts(b).some((pt) => inGeometry(pt, a));
  };
  const count = (name, geometry, test) => (data[name] || []).filter((f) => inGeometry(f.geometry.coordinates, geometry) && test(f.properties)).length;
  riskApi.sectionHtml = (commune) => {
    const geometry = (commune.layer ? commune.layer.feature : commune).geometry;
    load('seveso_sites').then(() => load('electricite')).then(() => load('sous_sol')).then(() => load('decharges_actives')).then(() => load('chimie_sites')).then(() => load('chimie_proximite')).then(() => { if (!riskApi.counted) { riskApi.counted = true; document.dispatchEvent(new Event('risks-changed')); } });
    const box = ([id, , label]) => `<label><input type="checkbox" data-risk="${id}"${checkbox(id).checked ? ' checked' : ''}> ${t(label)}</label>`;
    const here = data.seveso_sites && data.electricite
      ? `<p class="note">${t('sevesoIn')} : ${count('seveso_sites', geometry, () => true)} · ${t('subs')} : ${count('electricite', geometry, (p) => p.kind === 'poste')}`
        + ` · ${t('power')} : ${count('electricite', geometry, (p) => p.kind === 'centrale')}`
        + ` · ${t('quarries')} / ${t('gypsum')} : ${(data.sous_sol || []).some((f) => intersects(f.geometry, geometry)) ? '✓' : '—'}`
        + `${data.decharges_actives ? ` · ${t('lfIn')} : ${data.decharges_actives.filter((f) => intersects(f.geometry, geometry)).length}` : ''}`
        + `${data.chimie_sites && data.chimie_proximite ? ` · ${t('chemShort')} : ${count('chimie_sites', geometry, () => true)} · ${t('fuelStations')} : ${count('chimie_proximite', geometry, (p) => p.kind === 'station')} · ${t('near_pressingPlural')} : ${count('chimie_proximite', geometry, (p) => p.kind === 'pressing')}` : ''}</p>` : '';
    return `<p class="note">${t('riskScope')}</p>${here}<h4>${t('naturalRisks')}</h4>${DEFS.filter((d) => d[1] === 'naturalRisks').map(box).join('')}`
      + `<h4>${t('industrialRisks')}</h4>${DEFS.filter((d) => d[1] === 'industrialRisks').map(box).join('')}`;
  };
  riskApi.set = (id, on) => { checkbox(id).checked = on; checkbox(id).dispatchEvent(new Event('change')); };
  onLanguage(() => mapLegend.refresh());
  // Anciennes décharges : dépendent du territoire, couches reconstruites
  onTerritory(() => {
    ['chk-quarries', 'chk-gypsum', 'chk-fuel', 'chk-dryclean'].forEach((id) => {
      if (layers[id]) map.removeLayer(layers[id]);
      delete layers[id];
      delete building[id];
      if (checkbox(id).checked) apply(id).catch(console.error);
    });
    mapLegend.refresh();
  });
})();
