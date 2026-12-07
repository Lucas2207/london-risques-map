// Fonds de carte. Le plan est vectoriel (OpenFreeMap, données OpenStreetMap) pour n'afficher les noms que dans une langue.
// Règles reprises de la carte des téichopolitiques : pays en capitales espacées, eau en italique bleu, une langue à la fois.
(() => {
  const esri = (service) => `https://server.arcgisonline.com/ArcGIS/rest/services/${service}/MapServer/tile/{z}/{y}/{x}`;
  // Noms OpenStreetMap : langue choisie, sinon repli
  const nameExpression = () => {
    const keys = { fr: ['name:fr'], en: ['name:en', 'name_en', 'name:fr'] }[lang];
    return ['coalesce', ...keys.map((k) => ['get', k]), ['get', 'name:latin'], ['get', 'name']];
  };
  let namedLayers = []; // couches du style portant un nom
  let vector;
  // Noms de lieux du fond : retirés dans Inner London (labels.js nomme boroughs et wards) et, Outer London coché,
  // retirés pour les boroughs d'Outer London (labels.js les nomme, cliquables) ; les autres lieux restent
  const placeFilters = {};
  let pcGeometry = null;
  let pcNames = [];
  const placeFilter = (id) => ['all', placeFilters[id], ...(petiteCouronne && pcGeometry
    ? [['!', ['all', ['within', pcGeometry], ['in', ['coalesce', ['get', 'name:fr'], ['get', 'name']], ['literal', pcNames]]]]] : [])];

  async function loadStyle() {
    const [style, region, communesData] = await Promise.all([
      fetch('https://tiles.openfreemap.org/styles/liberty').then((r) => r.json()), regionReady, getJson('communes.geojson')]);
    pcGeometry = region.features.find((f) => f.properties.TERR === 'pc')?.geometry;
    pcNames = communesData.features.filter((f) => f.properties.TERR === 'pc').map((f) => f.properties.NAMEFRE);
    // Gares, arrêts et aéroports du fond retirés : la couche « Gares et stations, aéroports, ports » les montre, à leur position exacte
    style.layers = style.layers.filter((layer) => !['poi_transit', 'airport'].includes(layer.id));
    style.layers.filter((layer) => /^poi_r/.test(layer.id)).forEach((layer) => {
      layer.filter = ['all', layer.filter, ['!', ['match', ['get', 'class'], ['airport', 'bus', 'rail', 'railway', 'aerialway', 'ferry_terminal'], true, false]]];
    });
    style.layers.forEach((layer) => {
      const field = JSON.stringify(layer.layout?.['text-field'] || '');
      if (layer.type !== 'symbol' || !field.includes('name')) return;
      namedLayers.push(layer.id);
      layer.layout['text-field'] = nameExpression();
      if (layer.id.startsWith('label_')) {
        // Dans Inner London, les noms de lieux sont ceux de labels.js (boroughs et wards)
        placeFilters[layer.id] = ['all', layer.filter, ['!', ['within', region.features[0].geometry]]];
        layer.filter = placeFilter(layer.id);
      }
      if (layer.id.startsWith('label_country')) {
        // Le nom du Royaume-Uni est celui de labels.js, cliquable
        placeFilters[layer.id] = ['all', placeFilters[layer.id], ['!=', ['get', 'iso_a2'], 'GB']];
        layer.filter = placeFilter(layer.id);
        Object.assign(layer.layout, { 'text-transform': 'uppercase', 'text-letter-spacing': 0.08 });
      }
      if (layer.id.startsWith('water')) layer.paint = { ...layer.paint, 'text-color': '#2f5f7a' };
    });
    return style;
  }

  const plan = L.layerGroup();
  // Plan terrain : le même plan (noms dans la langue choisie) avec un ombrage du relief sans aucun texte
  map.createPane('relief').style.zIndex = 300;
  const relief = L.tileLayer(esri('Elevation/World_Hillshade'),
    { pane: 'relief', maxZoom: 19, maxNativeZoom: 16, opacity: 0.75, attribution: 'Relief &copy; Esri' });
  const terrain = L.layerGroup([relief]);
  const bases = {
    basePlan: plan,
    baseTerrain: terrain,
    baseSatellite: L.tileLayer(esri('World_Imagery'),
      { maxZoom: 19, attribution: 'Tiles &copy; Esri, Maxar, Earthstar Geographics', className: 'satellite-tiles' }),
  };
  let current = 'basePlan';
  const controls = document.getElementById('base-controls');
  controls.innerHTML = Object.keys(bases).map((key) => `<label><input type="radio" name="base" value="${key}" `
    + `${key === current ? 'checked' : ''}> <span data-i18n="${key}"></span></label>`).join('');
  translatePage();
  plan.addTo(map);

  controls.addEventListener('change', (e) => {
    map.removeLayer(bases[current]);
    current = e.target.value;
    bases[current].addTo(map);
    // Le plan vectoriel sert aussi de fond au plan terrain
    if (vector) (current === 'baseSatellite' ? map.removeLayer(vector) : vector.addTo(map));
    // Sur l'image satellite, les limites passent en blanc pour rester visibles
    const satellite = current === 'baseSatellite';
    mapElement.classList.toggle('satellite', satellite);
    COMMUNE_STYLE.color = satellite ? '#fff' : '#34495e';
    refreshCommunes();
    if (regionOutline) regionOutline.setStyle({ color: satellite ? '#ffd54a' : '#1f2a37' });
  });

  loadStyle().then((style) => {
    vector = L.maplibreGL({
      style,
      attribution: '<a href="https://openfreemap.org">OpenFreeMap</a> &copy; <a href="https://openmaptiles.org">OpenMapTiles</a> &copy; OpenStreetMap',
    });
    if (current !== 'baseSatellite') vector.addTo(map);
  }).catch(console.error);

  onTerritory(() => {
    const gl = vector?.getMaplibreMap?.();
    if (!gl) return;
    Object.keys(placeFilters).forEach((id) => { if (gl.getLayer(id)) gl.setFilter(id, placeFilter(id)); });
  });

  onLanguage(() => {
    const gl = vector?.getMaplibreMap?.();
    if (!gl) return;
    namedLayers.forEach((id) => { if (gl.getLayer(id)) gl.setLayoutProperty(id, 'text-field', nameExpression()); });
  });
})();
