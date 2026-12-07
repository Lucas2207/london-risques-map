// Zones tarifaires de TfL (1 à 6) : limites tracées à partir de la zone de chaque gare (scripts/build_zones.py), approximatives entre les gares
(() => {
  const box = checkbox('show-zones');
  const group = L.layerGroup();
  let data;
  // Teintes alternées pour distinguer les anneaux voisins, limites violettes en tirets
  const FILL = ['#7c3aed', '#c4b5fd'];
  function draw() {
    group.clearLayers();
    if (!box.checked || !data) { group.remove(); return; }
    L.geoJSON(data, {
      interactive: false,
      style: (f) => ({ color: '#6d28d9', weight: 2, dashArray: '6 4', fillColor: FILL[f.properties.zone % 2], fillOpacity: 0.08 }),
    }).addTo(group);
    data.features.forEach((f) => {
      const [lon, lat] = f.properties.label;
      L.marker([lat, lon], { interactive: false, keyboard: false,
        icon: L.divIcon({ className: 'zone-label', iconSize: null, html: `<span>${t('zone')} ${f.properties.zone}</span>` }) }).addTo(group);
    });
    group.addTo(map);
  }
  getJson('transport/zones.geojson').then((json) => { data = json; draw(); }).catch(console.error);
  box.addEventListener('change', draw);
  onLanguage(draw);
})();
