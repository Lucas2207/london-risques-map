// Eau du robinet : compagnies d'eau de Londres, outil de qualité par code postal, inspection de l'eau potable (DWI), note PFAS
(() => {
  const box = document.getElementById('water-panel');
  const draw = () => {
    box.innerHTML = `<p class="note">${t('addressWaterText')}</p>` + waterLinksHtml() + pfasHtml();
  };
  draw();
  onLanguage(draw);
})();
