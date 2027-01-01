// Hôpitaux, ambassades et consulats (scripts/build_lieux_utiles.py) : points sur la carte, et recherche par nom dans la barre d'adresse.
const PLACE_COLORS = { urgences: '#dc2626', hopital: '#f97316', prive: '#a16207', psychiatrie: '#9333ea' };
// Ambassades et consulats : couche dessinée par amenities.js (points et nombre par zone), fiche et recherche ici
const PLACE_LAYERS = { hospitals: ['urgences', 'hopital', 'prive', 'psychiatrie'] };
let placeLegend = () => '';
const placesApi = (() => {
  let data = null;
  const ready = lieuxUtilesReady.then((json) => {
    const toPoint = (row) => {
      const p = Object.fromEntries(json.champs.map((name, i) => [name, row[i]]));
      return { ...p, kind: json.genres[p.genre], commune: json.boroughs[p.borough] };
    };
    data = { points: json.points.map(toPoint), toPoint, updated: json.maj, emergencies: json.urgences };
    return data;
  });
  const escape = (text) => String(text ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const names = Object.fromEntries(['fr', 'en'].map((l) => [l, new Intl.DisplayNames([LOCALES[l]], { type: 'region' })]));
  const diplomatic = (p) => ['ambassade', 'consulat'].includes(p.kind);
  const title = (p) => (diplomatic(p) ? `${names[lang].of(p.nom)} – ${t(p.intitule ? `office_${p.intitule}` : 'place_consulat').toLowerCase()}` : p.nom);

  // Haut de fiche, commun à la couche et à la recherche
  function head(p) {
    return `<b>${escape(title(p))}</b><br>${diplomatic(p) ? '' : `${t(`place_${p.kind}`)}<br>`}${p.ferme ? `<b>${t('placeClosed')}</b><br>` : ''}${escape(p.adresse)}<br>`
      + `${p.telephone ? `${t('placePhone')} : <a href="tel:${p.telephone.replace(/ /g, '')}">${escape(p.telephone)}</a><br>` : ''}`
      + `${p.exploitant ? `<small>${t('placeProvider')} : ${escape(p.exploitant)}${p.autres ? `<br>${t('placeAlso')} : ${escape(p.autres)}` : ''}</small><br>` : ''}`
      + [p.site && `<a href="${escape(p.site)}" target="_blank" rel="noopener">${t('placeSite')}</a>`,
        p.ref && `<a href="https://www.cqc.org.uk/location/${escape(p.ref)}" target="_blank" rel="noopener">${t('placeCqc')}</a>`].filter(Boolean).join(' · ')
      + `${p.kind === 'urgences' ? `<p class="note">${t('placeEmergency')}</p>` : ''}`;
  }

  const draws = Object.fromEntries(Object.keys(PLACE_LAYERS).map((id) => [id, pointLayer()]));
  const on = (id) => checkbox(`show-${id}`).checked;
  async function draw(id) {
    if (!on(id)) { draws[id](null); return; }
    const { points } = await ready;
    if (!on(id)) return;
    const inside = new Set(communes.map((c) => c.properties.NISCODE));
    draws[id](points.filter((p) => PLACE_LAYERS[id].includes(p.kind) && inside.has(p.commune)), (p) => PLACE_COLORS[p.kind], head);
  }
  const dated = () => {
    if (!data) return;
    const [year, month] = data.emergencies.split('-').map(Number);
    document.getElementById('hospitals-note').textContent = t('hospitalsNote').replace('{month}', new Date(year, month - 1, 15).toLocaleDateString(LOCALES[lang], { year: 'numeric', month: 'long' }));
    const updated = `${t('updatedOn')} ${new Date(data.updated).toLocaleDateString(LOCALES[lang], { year: 'numeric', month: 'long', day: 'numeric' })}. ${t('updatedWeekly')}`;
    document.querySelectorAll('.places-updated').forEach((note) => { note.textContent = updated; });
  };
  Object.keys(PLACE_LAYERS).forEach((id) => {
    const redraw = () => draw(id).catch(console.error);
    checkbox(`show-${id}`).addEventListener('change', () => { mapLegend.refresh(); redraw(); });
    map.on('zoomend', () => { if (on(id)) redraw(); });
    onTerritory(redraw);
  });
  onLanguage(() => { dated(); mapLegend.refresh(); });
  ready.then(dated).catch(console.error);
  placeLegend = () => Object.entries(PLACE_LAYERS).filter(([id]) => on(id)).flatMap(([, kinds]) => kinds)
    .map((kind) => `<div><i class="swatch dot" style="background:${PLACE_COLORS[kind]}"></i><span>${t(`place_${kind}`)}</span></div>`).join('');

  // --- Recherche par nom ---
  const fold = (text) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  const KIND_WORDS = { ambassade: 'embassy embassies ambassade ambassades', haut_commissariat: 'high commission haut commissariat', consulat: 'consulate consulates consular consulat consulats visa',
    hospital: 'hospital hospitals hopital hopitaux clinic clinique nhs', urgences: 'emergency urgences ae a&e accident casualty', psychiatrie: 'mental health psychiatric psychiatrique psychiatrie' };
  // Adjectifs et autres noms que le début du nom du pays ne donne pas (anglais, puis français)
  const ALIASES = { AE: 'uae emirati dubai emirats', AF: 'afghan', BE: 'belgian belge', CD: 'drc rdc zaire', CH: 'swiss helvetique', CI: 'ivory coast ivorian ivoirien', CN: 'prc', CV: 'cape verde', CY: 'cypriot',
    CZ: 'czech republic republique tcheque', DE: 'deutsch allemand', DK: 'danish danois', ES: 'spanish espagnol', FI: 'finnish finlandais', FR: 'french francais francaise', GB: '', GR: 'greek grecque hellenic', IE: 'irish eire',
    IN: 'indien indienne', JP: 'nippon', KP: 'north korean dprk nord coreen', KR: 'south korean republic sud coreen', LA: 'lao', MG: 'malagasy malgache', MM: 'burma burmese birmanie birman', NL: 'dutch holland hollandais neerlandais',
    PT: 'portuguese portugais portugaise',
    PH: 'filipino philippin', PL: 'polish polonais', RU: 'russe', SE: 'swedish suedois', SZ: 'swaziland', TH: 'thai', TR: 'turkey turkish turc', US: 'usa us america american americain amerique', VA: 'vatican holy see nunciature saint siege',
    WS: 'samoa', MC: 'monegasque', NO: 'norwegian norvegien', PE: 'peruvian peruvien', SK: 'slovak slovaque', CO: 'colombian', BG: 'bulgarian bulgare', EU: 'eu ue european' };
  const HOSPITAL_ALIASES = [['University College Hospital', 'uch uclh'], ['Great Ormond', 'gosh'], ['Bartholomew', 'barts'], ['Princess Royal', 'pruh'], ['Orthopaedic', 'rnoh'], ['Chelsea and Westminster', 'c&w chelwest']];
  const IGNORED = new Set('the of de du des d l la le les et and for a to in at embassys republic'.split(' '));
  const OPTIONAL = new Set(['london', 'londres']); // compte s'il est dans le nom (Royal London Hospital), ignoré sinon
  let index = null;
  const build = () => data.points.map((p) => {
    const kinds = diplomatic(p) ? `${KIND_WORDS[p.kind]} ${KIND_WORDS[p.intitule] || ''}` : `${KIND_WORDS.hospital} ${KIND_WORDS[p.kind] || ''}`;
    const name = diplomatic(p) ? `${names.fr.of(p.nom)} ${names.en.of(p.nom)} ${ALIASES[p.nom] || ''}` : `${p.nom} ${p.autres} ${HOSPITAL_ALIASES.filter(([n]) => p.nom.includes(n)).map(([, a]) => a).join(' ')}`;
    return { p, name: fold(name), where: diplomatic(p) ? [] : fold(p.adresse), kinds: fold(kinds).concat(kinds.includes('a&e') ? ['ae'] : []) };
  });
  // « Italian », « brésilienne » : nom du pays (sans sa voyelle finale) suivi d'une terminaison d'adjectif
  const ENDING = /^(n|an|ian|ean|nian|i|ese|ish|ien|ienne|ain|aine|ais|aise|ois|oise|en|enne|ne|e|er)$/;
  const adjective = (w, x) => { const stem = x.replace(/[aeiouy]$/, ''); return stem.length > 2 && x.length > 3 && w.startsWith(stem) && ENDING.test(w.slice(stem.length)); };
  // Tous les mots doivent commencer un mot du nom ou du genre ; les noms l'emportent. loose : début commun de 4 lettres (« australien »)
  function find(query, loose = false) {
    if (!data) return [];
    index = index || build();
    const text = query.replace(/\b[dl][’'](?=\p{L})/giu, ' ').replace(/a\s*&\s*e\b/i, 'ae').replace(/\bst\.?\s/gi, 'st ').replace(/\bsaint\b/gi, 'st').replace(/\bhosp\b\.?/i, 'hospital').replace(/\bemb\b\.?/i, 'embassy').replace(/\bu\.?s\.?a?\.?(?=\s|$)/i, 'usa');
    const words = fold(text).filter((w) => !IGNORED.has(w));
    if (!words.some((w) => !OPTIONAL.has(w)) || (words.join('').length < 3 && !words.includes('ae'))) return [];
    const inside = new Set(communes.map((c) => c.properties.NISCODE));
    return index.map((entry) => {
      let score = 0;
      let direct = false; // un mot au moins vient du nom ou du genre, pas seulement de l'adresse
      let exact = true;
      for (const w of words) {
        const near = (x) => x.startsWith(w) || (loose && w.length > 4 && x.length > 3 && x.slice(0, 4) === w.slice(0, 4));
        if (entry.name.some((x) => x === w || (diplomatic(entry.p) && adjective(w, x)))) { score += 3; direct = true; }
        else if (entry.name.some(near)) { score += 2; direct = true; exact = false; }
        else if (entry.kinds.some((x) => x.startsWith(w))) { score += 1; direct = true; }
        else if (entry.where.some((x) => x.startsWith(w))) score += 1;
        else if (!OPTIONAL.has(w)) return null;
      }
      if (!direct) return null;
      return { p: entry.p, exact: exact && score > words.length, score: score / words.length + (inside.has(entry.p.commune) ? 0.1 : 0) };
    }).filter(Boolean).sort((a, b) => b.score - a.score || a.p.genre - b.p.genre || title(a.p).localeCompare(title(b.p), lang));
  }
  const kindWord = (query) => fold(query.replace(/a\s*&\s*e\b/i, 'urgences')).some((w) => w.length > 2 && /^(hosp|hopi|hop$|emb|ambas|amb$|consu|cons$|clini|urgen|commission)/.test(w));
  return { ready, find, title, head, kindWord, sheet: (row) => head(data.toPoint(row)) };
})();
