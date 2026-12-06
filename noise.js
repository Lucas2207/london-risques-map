// Bruit : cartes stratégiques de bruit de l'Angleterre, 4e échéance (2022, situation de 2021), Defra (services WMS environment.data.gov.uk).
// Valeur à l'adresse : lue dans la couleur d'un pixel de la carte (tranche de 5 dB de la légende).
(() => {
  // Un service par source (routes, voies ferrées, aéroports), mêmes couleurs ; pas de carte « tous bruits cumulés » en Angleterre
  const SERVICE = {
    road: 'https://environment.data.gov.uk/spatialdata/road-noise-all-metrics-england-round-4/wms',
    rail: 'https://environment.data.gov.uk/spatialdata/noise-data/wms',
    air: 'https://environment.data.gov.uk/spatialdata/airport-noise-all-metrics-england-round-4/wms',
  };
  const YEARS = { road: [2022], rail: [2022], air: [2022] };
  const layerName = (source, indicator) => {
    const metric = indicator === 'ln' ? 'Lnight' : 'Lden';
    return source === 'air' ? `Airport_Noise_ALL_${metric}` : `${source === 'road' ? 'Road' : 'Rail'}_Noise_${metric}_England_Round_4_All`;
  };
  // Couleurs des cartes du Defra (sans la transparence), de la tranche la plus basse à la plus haute
  const BANDS = [
    [[184, 214, 209], 40, 45], [[206, 228, 204], 45, 50], [[226, 242, 191], 50, 55], [[243, 198, 131], 55, 60],
    [[232, 126, 77], 60, 65], [[205, 70, 62], 65, 70], [[161, 26, 77], 70, 75], [[117, 8, 92], 75, 80], [[67, 10, 74], 80, 99],
  ];
  const toggleBox = checkbox('show-noise');
  const options = document.getElementById('noise-options');
  const sourceSelect = document.getElementById('noise-source');
  const indicatorSelect = document.getElementById('noise-indicator');
  const yearSelect = document.getElementById('noise-year');
  const info = document.getElementById('noise-info');
  map.createPane('noise').style.zIndex = 362;
  let layer = null;

  const legendUrl = (source, name) => `${SERVICE[source]}?service=WMS&version=1.3.0&request=GetLegendGraphic&format=image%2Fpng&width=20&height=20&layer=${name}`;
  function fillYears() {
    const years = YEARS[sourceSelect.value];
    const current = Number(yearSelect.value);
    yearSelect.innerHTML = years.map((y) => `<option value="${y}">${y}</option>`).join('');
    yearSelect.value = String(years.includes(current) ? current : years[0]);
  }
  function refreshTexts() {
    info.textContent = t('noiseInfo');
    [...sourceSelect.options].forEach((o) => { o.textContent = t(`noiseSource_${o.value}`); });
    [...indicatorSelect.options].forEach((o) => { o.textContent = t(`noiseInd_${o.value}`); });
  }
  function remove() {
    if (layer) { map.removeLayer(layer); layer = null; }
    mapLegend.setTheme();
  }
  function render() {
    remove();
    options.hidden = !toggleBox.checked;
    if (!toggleBox.checked) return;
    const source = sourceSelect.value;
    const name = layerName(source, indicatorSelect.value);
    layer = L.tileLayer.wms(SERVICE[source], { layers: name, format: 'image/png', transparent: true, version: '1.1.1', pane: 'noise', opacity: 0.85, attribution: 'Defra' }).addTo(map);
    mapLegend.setTheme(`${t('noiseSource_' + source)} · ${t('noiseInd_' + indicatorSelect.value)}, ${yearSelect.value}<br><img class="noise-legend" alt="${t('noise')}" src="${legendUrl(source, name)}">`, []);
    if (map.getZoom() < 10 && !selectedCommune) map.setView([51.5074, -0.1278], 11);
  }

  // Une seule couche de couleur à la fois : population, criminalité et air se retirent quand le bruit s'active, et inversement
  const OTHERS = ['show-pop', 'show-crime', 'show-air'];
  toggleBox.addEventListener('change', () => {
    if (toggleBox.checked) OTHERS.forEach((id) => { const box = checkbox(id); if (box.checked) { box.checked = false; box.dispatchEvent(new Event('change', { bubbles: true })); } });
    render();
  });
  OTHERS.forEach((id) => checkbox(id).addEventListener('change', (e) => { if (e.target.checked && toggleBox.checked) { toggleBox.checked = false; render(); } }));
  sourceSelect.addEventListener('change', () => { fillYears(); render(); });
  [indicatorSelect, yearSelect].forEach((el) => el.addEventListener('change', render));
  fillYears();
  refreshTexts();
  onLanguage(() => { refreshTexts(); if (toggleBox.checked) render(); });

  // Valeur à une adresse : un pixel de la carte (environ 2 m) autour du point, couleur rapportée à la tranche la plus proche
  async function band(source, latlng) {
    const year = YEARS[source][0];
    const name = layerName(source, 'lden');
    const p = L.CRS.EPSG3857.project(latlng);
    const d = 1;
    const url = `${SERVICE[source]}?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=${name}&STYLES=&SRS=EPSG:3857&BBOX=${p.x - d},${p.y - d},${p.x + d},${p.y + d}&WIDTH=1&HEIGHT=1&FORMAT=image/png&TRANSPARENT=true`;
    const blob = await fetch(url).then((r) => r.blob());
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = 1; canvas.height = 1;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    if (a < 64) return { lo: null, hi: null, year };
    const dist = ([c0, c1, c2]) => (c0 - r) ** 2 + (c1 - g) ** 2 + (c2 - b) ** 2;
    const best = BANDS.reduce((x, y) => (dist(y[0]) < dist(x[0]) ? y : x));
    // Couleur sans rapport avec la légende (autre symbole) : pas de valeur
    if (dist(best[0]) > 3000) return { lo: null, hi: null, year };
    return { lo: best[1], hi: best[2], year };
  }
  window.noiseApi = {
    at: async (latlng) => {
      const sources = ['road', 'rail', 'air'];
      const values = await Promise.all(sources.map((s) => band(s, latlng).catch(() => null)));
      return Object.fromEntries(sources.map((s, i) => [s, values[i]]));
    },
  };
})();
