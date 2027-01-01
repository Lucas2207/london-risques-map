// Mode sombre (même interrupteur que la carte des téichopolitiques), repli de l'encart des couches, légende.
(() => {
  const themeToggle = document.getElementById('theme-toggle');
  function applyTheme(mode) {
    document.documentElement.dataset.theme = mode;
    themeToggle.setAttribute('aria-checked', String(mode === 'dark'));
    themeToggle.querySelector('.thumb').textContent = mode === 'dark' ? '☾' : '☀︎';
  }
  const saved = window.localStorage.getItem('theme');
  applyTheme(saved || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  themeToggle.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    window.localStorage.setItem('theme', next);
    applyTheme(next);
  });

  const fold = document.getElementById('layers-fold');
  const body = document.getElementById('layers-body');
  const quick = document.getElementById('layers-quick');
  function setFolded(folded) {
    body.hidden = folded;
    quick.hidden = folded;
    fold.textContent = folded ? '▸' : '▾';
    fold.setAttribute('aria-expanded', String(!folded));
  }
  fold.addEventListener('click', () => setFolded(!body.hidden));
  setFolded(window.innerWidth <= 700);
})();

// Légende : ce que montre la carte, puis l'échelle de la couche colorée en cours
const mapLegend = (() => {
  const control = L.control({ position: 'bottomleft' });
  let box;
  let theme = '';
  let folded = window.innerWidth <= 700;

  function render() {
    if (!box) return;
    const row = (swatch, key) => `<div><i class="swatch ${swatch}"></i><span>${t(key)}</span></div>`;
    const quarters = checkbox('show-pop').checked && document.getElementById('pop-level').value === 'quartiers';
    box.innerHTML = `<button type="button" class="legend-toggle" aria-expanded="${!folded}">${t('legend')} <span>${folded ? '▸' : '▾'}</span></button>`
      + (folded ? '' : row('line-region', 'legendRegion')
        + (petiteCouronne ? row('line-region', 'legendParis') : '')
        + (checkbox('show-communes').checked ? row('line-commune', 'legendCommune') : '')
        + (quarters ? row('line-quarter', 'legendQuarter') : '')
        // Les couleurs se répètent (zones non voisines) : une ligne suffit, chaque zone porte le nom de son commissariat au survol
        + (checkbox('show-police').checked ? `<div><i class="swatch" style="height:10px;background:${policeColor('centre')}55;border:2px solid ${policeColor('centre')}"></i><span>${t('police')}</span></div>` : '')
        + (selectedCommune ? row('line-selected', 'legendSelected') : '')
        + row('fill-outside', 'legendOutside')
        + (typeof transportLegend === 'function' ? transportLegend() : []).map(([color, label, kind = '']) => `<div><i class="swatch transport ${kind}" style="border-color:${color}"></i><span>${label}</span></div>`).join('')
        + (typeof riskLegend === 'function' ? riskLegend() : '')
        + (typeof axesLegend === 'function' ? axesLegend() : '')
        + (typeof supplyLegend === 'function' ? supplyLegend() : '')
        + (typeof amenityLegend === 'function' ? amenityLegend() : '')
        + (typeof placeLegend === 'function' ? placeLegend() : '')
        + (checkbox('show-zones')?.checked ? `<div><i class="swatch" style="height:10px;background:linear-gradient(90deg,#8a8d9140 50%,#fff 50%);border:1.5px solid #6e7175"></i><span>${t('fareZones')}</span></div>` : '')
        + (checkbox('show-hubs').checked ? `<div><i class="swatch hub-key">🚆︎</i><span>${t('station')}</span></div><div><i class="swatch hub-key">🚇︎</i><span>${t('metroStation')}</span></div><div><i class="swatch hub-key">🚈︎</i><span>${t('dlrStation')}</span></div><div><i class="swatch hub-key">✈︎</i><span>${t('airport')}</span></div><div><i class="swatch hub-key">⚓︎</i><span>${t('portLegend')}</span></div>` : '')
        + theme);
  }

  control.onAdd = () => {
    box = L.DomUtil.create('div', 'card legend');
    L.DomEvent.disableClickPropagation(box);
    box.addEventListener('click', (e) => {
      if (!e.target.closest('.legend-toggle')) return;
      folded = !folded;
      render();
    });
    return box;
  };
  control.addTo(map);
  render();
  ['show-communes', 'show-police', 'show-pop', 'show-crime', 'pop-level', 'show-hubs', 'show-zones'].forEach((id) => {
    document.getElementById(id).addEventListener('change', render);
  });
  onLanguage(render);
  onSelection(render);

  return {
    refresh: render,
    // title : texte ; classes : [[couleur, libellé]] ; sans argument : retire l'échelle
    setTheme(title, classes) {
      theme = title
        ? `<p class="legend-title">${title}</p>${classes.map(([color, label]) => `<div><i class="swatch fill" style="background:${color}"></i><span>${label}</span></div>`).join('')}`
        : '';
      render();
    },
  };
})();

// Chaque section de la barre latérale qui a plusieurs cases propose « Tout cocher » / « Tout décocher »
(() => {
  document.querySelectorAll('#layers details').forEach((section) => {
    const boxes = () => [...section.querySelectorAll('input[type="checkbox"]')].filter((box) => !box.disabled);
    if (section.querySelectorAll('input[type="checkbox"]').length < 2) return;
    const bar = document.createElement('div');
    bar.className = 'bulk';
    bar.innerHTML = '<button type="button" data-all="1" data-i18n="checkAll"></button> · <button type="button" data-all="0" data-i18n="uncheckAll"></button>';
    section.querySelector('summary').after(bar);
    const label = () => bar.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    label();
    onLanguage(label);
    bar.addEventListener('click', (e) => {
      const button = e.target.closest('button');
      if (!button) return;
      const on = button.dataset.all === '1';
      boxes().forEach((box) => { if (box.checked !== on) box.click(); });
    });
  });
})();

// Petite couronne cochée ou décochée : lignes de la légende de base
onTerritory(() => mapLegend.refresh());
