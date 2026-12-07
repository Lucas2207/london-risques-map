// Noms des lieux, avec les règles de la carte des téichopolitiques : une langue, ville en capitale,
// puis communes, puis quartiers ; en cas de chevauchement le plus important l'emporte, les autres
// apparaissent en zoomant. Espaces naturels : police à empattements.
const labelLayer = L.layerGroup().addTo(map);
let quartersData;
const quartersReady = getJson('quartiers.geojson').then((data) => { quartersData = data; return data; });

(() => {
  // Les wards sont tous habités
  const isNatural = () => false;
  const COUNTRY_LABEL = L.latLng(52.9, -1.6); // centre de l'Angleterre, loin de l'étiquette de Londres
  // [largeur moyenne d'un caractère, hauteur] en pixels, pour éviter les chevauchements (voir style.css)
  const SIZE = { capital: [11.5, 25], place: [9.4, 21], quarter: [6.6, 15], natural: [6.6, 15], airport: [7.6, 17], station: [6.4, 15], port: [7, 16], country: [15, 30] };
  // Quartiers à partir de l'échelle « 500 m » : 100 pixels représentent alors moins d'un kilomètre
  const quarterScale = () => {
    const y = map.getSize().y / 2;
    return map.distance(map.containerPointToLatLng([0, y]), map.containerPointToLatLng([100, y])) < 1000;
  };
  const labelPoint = (p) => L.latLng(p.label_lat, p.label_lon);

  function candidates() {
    const zoom = map.getZoom();
    const list = [];
    // Aéroports et grandes gares nommés de loin ; les autres gares à partir de l'échelle « 1 km »
    const major = /^(Paddington|Marylebone|Euston|King's Cross|St Pancras International|Liverpool Street|Fenchurch Street|Cannon Street|London Bridge|Charing Cross|Waterloo|Victoria|Stratford|Clapham Junction)$/;
    const hubNames = [];
    if (checkbox('show-hubs')?.checked && typeof hubs !== 'undefined') {
      const push = (f, kind) => {
        const [lon, lat] = f.geometry.coordinates;
        hubNames.push({ name: (f.properties.short || f.properties.names)[lang], at: L.latLng(lat, lon), kind, below: 22 });
      };
      // Aéroports civils nommés de loin ; bases militaires à l'échelle d'une province ; aérodromes légers à l'échelle régionale
      hubs.airports.filter((f) => ({ civil: 0, militaire: 9, 'aérodrome': 11.5 }[f.properties.type] <= zoom)).forEach((f) => push(f, 'airport'));
      hubs.ports.filter((f) => zoom >= (f.properties.type === 'maritime' ? 7.5 : 9)).forEach((f) => push(f, 'port'));
      hubs.stations.filter((f) => (zoom >= 13.5 ? true : f.properties.kind === 'rail' && major.test(f.properties.names.fr) && zoom >= 11.5)).forEach((f) => push(f, 'station'));
    }
    if (zoom < 10.75) {
      if (regionBounds) list.push({ name: t('city'), at: regionBounds.getCenter(), kind: 'capital' });
      if (zoom < 9.75) list.unshift({ name: t('countryName'), at: COUNTRY_LABEL, kind: 'country', country: true });
      return list.concat(hubNames);
    }
    const capital = () => 0; // aucun borough ne prime : tri par superficie
    [...communes].sort((a, b) => capital(b.properties) - capital(a.properties) || b.properties.AREA - a.properties.AREA).forEach(({ properties: p }) => {
      list.push({ name: communeShort(p), at: labelPoint(p), kind: capital(p) ? 'capital' : 'place', code: p.NISCODE });
    });
    if (quarterScale() && quartersData) {
      [...quartersData.features].filter((f) => !selectedCommune || communeOfQuarter(f.properties) === selectedCommune).sort((a, b) => b.properties.population - a.properties.population).forEach(({ properties: p }) => {
        list.push({ name: quarterName(p), at: L.latLng(p.label_lat, p.label_lon), kind: isNatural(p) ? 'natural' : 'quarter', quarter: p });
      });
    }
    // Communes d'abord, puis aéroports, puis tous les quartiers, puis gares (qui cèdent la place aux quartiers)
    const firstQuarter = list.findIndex((item) => item.kind === 'quarter' || item.kind === 'natural');
    const at = firstQuarter < 0 ? list.length : firstQuarter;
    list.splice(at, 0, ...hubNames.filter((h) => h.kind === 'airport'));
    return list.concat(hubNames.filter((h) => h.kind !== 'airport'));
  }

  // Fenêtre du quartier + contour du quartier tant qu'elle est ouverte
  let quarterOutline = null;
  function openQuarter(quarter, position) {
    if (quarterOutline) { map.removeLayer(quarterOutline); quarterOutline = null; }
    const feature = (quartersData?.features || []).find((f) => f.properties.code === quarter.code);
    if (feature) quarterOutline = L.geoJSON(feature, { pane: 'highlight', interactive: false, style: { color: '#f59e0b', weight: 3.5, fillColor: '#f59e0b', fillOpacity: 0.15 } }).addTo(map);
    const popup = L.popup().setLatLng(position).setContent(quarterPopup(quarter)).openOn(map);
    popup.once('remove', () => { if (quarterOutline) { map.removeLayer(quarterOutline); quarterOutline = null; } });
  }

  function render() {
    labelLayer.clearLayers();
    const bounds = map.getBounds();
    const placed = [];
    const hits = (b) => placed.some((a) => b.x < a.x + a.w && b.x + b.w > a.x && b.y < a.y + a.h && b.y + b.h > a.y);
    candidates().forEach(({ name, at, kind, code, quarter, country, below = 0 }) => {
      if (!bounds.contains(at)) return;
      const point = map.latLngToContainerPoint(at).add([0, below]);
      const [charWidth, h] = SIZE[kind];
      const w = name.length * charWidth + 6;
      const offsets = code || quarter || country
        ? [[0, 0], [0, h], [0, -h], [w / 3, 0], [-w / 3, 0], [0, 2 * h], [0, -2 * h], [w / 2, h], [-w / 2, h], [w / 2, -h], [-w / 2, -h], [0, 3 * h], [0, -3 * h]]
        : [[0, 0], [0, h], [0, -h]];
      const box = ([dx, dy]) => ({ x: point.x + dx - w / 2, y: point.y + dy - h / 2, w, h });
      let offset = offsets.find((o) => !hits(box(o)));
      // Tous les quartiers doivent apparaître à l'échelle 500 m : à défaut de place libre, on garde le placement le moins gênant
      if (!offset && quarter) {
        const overlap = (b) => placed.reduce((sum, a) => sum + Math.max(0, Math.min(b.x + b.w, a.x + a.w) - Math.max(b.x, a.x)) * Math.max(0, Math.min(b.y + b.h, a.y + a.h) - Math.max(b.y, a.y)), 0);
        offset = offsets.reduce((best, o) => (overlap(box(o)) < overlap(box(best)) ? o : best), offsets[0]);
      }
      if (!offset) return;
      placed.push(box(offset));
      const position = offset[0] || offset[1] || below ? map.containerPointToLatLng(point.add(offset)) : at;
      const clickable = Boolean(code || quarter || country);
      const marker = L.marker(position, {
        interactive: clickable, keyboard: clickable,
        icon: L.divIcon({ className: `map-label ${kind}${code === selectedCommune && code ? ' selected' : ''}`, iconSize: null,
          html: `<span class="label-inner">${name}</span>` }),
      }).addTo(labelLayer);
      // Commune : zoom et mise en évidence ; quartier : fenêtre avec ses chiffres (le territoire lui-même ne réagit pas au clic)
      if (code) marker.on('click keypress', () => { if (!pickTerritory(`c:${code}`)) selectCommune(code); });
      if (country) marker.on('click keypress', () => showCountry());
      if (quarter) marker.on('click keypress', () => { if (!pickTerritory(`q:${quarter.code}`)) openQuarter(quarter, position); });
    });
  }

  // En s'approchant (échelle 100 m, puis 50 m) les noms deviennent transparents pour ne pas cacher les couches
  function fadeLabels() {
    const zoom = map.getZoom();
    const container = map.getContainer();
    container.classList.toggle('label-fade-1', zoom >= 16 && zoom < 17);
    container.classList.toggle('label-fade-2', zoom >= 17);
  }
  map.on('zoomend', fadeLabels);
  fadeLabels();
  map.on('moveend zoomend', render);
  checkbox('show-hubs').addEventListener('change', render);
  onLanguage(render);
  onTerritory(render);
  onSelection(render);
  // Les communes sont chargées par app.js : premier affichage dès qu'elles sont là
  const wait = setInterval(() => { if (communes.length) { clearInterval(wait); render(); } }, 100);
  quartersReady.then(render).catch(console.error);
  // Gares et aéroports sont chargés par transport.js
  window.addEventListener('load', () => hubsReady.then(render).catch(console.error));
})();
