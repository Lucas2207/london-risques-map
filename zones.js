// Zones tarifaires de TfL (1 à 6) : limites tracées à partir de la zone de chaque gare (scripts/build_zones.py), approximatives entre les gares
(() => {
  const box = checkbox('show-zones');
  const group = L.layerGroup();
  let data;
  // Comme le plan du métro de TfL : anneaux alternés gris clair (zones impaires) et blancs (zones paires), limites grises fines
  const FILL = ['#ffffff', '#8a8d91'];
  function draw() {
    group.clearLayers();
    if (!box.checked || !data) { group.remove(); return; }
    L.geoJSON(data, {
      interactive: false,
      // Thème sombre : limites claires et teintes plus légères, pour ne pas voiler le fond de carte
      style: (f) => (document.documentElement.dataset.theme === 'dark'
        ? { color: '#c3c6ca', weight: 2, opacity: 0.9, fillColor: FILL[f.properties.zone % 2], fillOpacity: f.properties.zone % 2 ? 0.2 : 0.04 }
        : { color: '#5f6368', weight: 2.5, opacity: 0.95, fillColor: FILL[f.properties.zone % 2], fillOpacity: f.properties.zone % 2 ? 0.32 : 0.25 }),
    }).addTo(group);
    // Numéro de zone au nord et au sud de la Tamise (labels), ou une seule fois (label, ancien fichier)
    data.features.forEach((f) => (f.properties.labels || [f.properties.label]).forEach(([lon, lat]) => {
      L.marker([lat, lon], { interactive: false, keyboard: false,
        icon: L.divIcon({ className: 'zone-label', iconSize: null, html: `<span>${t('zone')} ${f.properties.zone}</span>` }) }).addTo(group);
    }));
    group.addTo(map);
  }
  getJson('transport/zones.geojson').then((json) => { data = json; draw(); }).catch(console.error);
  box.addEventListener('change', draw);
  onLanguage(draw);
  new MutationObserver(draw).observe(document.documentElement, { attributeFilter: ['data-theme'] });
})();
