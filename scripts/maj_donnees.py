#!/usr/bin/env python3
"""Met à jour les données qui changent souvent : écoles (GIAS), commerces, stations-service et pressings (OpenStreetMap, Food Standards
Agency), stations et bornes jusqu'à 120 km (OpenStreetMap, TfL, DfT), hôpitaux (CQC), ambassades (FCDO), loyers (ONS). Lancé chaque lundi par GitHub Actions dans le dépôt du site (automatisation/maj-donnees.yml).

Chaque source est indépendante : si l'une échoue ou perd plus de 10 % de ses éléments, son ancien fichier est remis en place, les autres
sont mises à jour, et le script sort en erreur pour que GitHub prévienne. Un fichier dont seul le jour du relevé change est aussi publié :
la carte affiche alors la date de la dernière vérification. Un changement à relire (common.alert), comme un service d'urgences ouvert ou fermé,
est publié et fait aussi sortir le script en erreur, pour l'e-mail.

À la main : python3 scripts/maj_donnees.py
"""
import json
import os
import sys
import traceback

import build_commerces
import build_ecoles
import build_lieux_utiles
import build_loyers
import build_ravitaillement
from common import ALERTS, PROCESSED

MIN_RATIO = 0.9
STEPS = [('écoles', build_ecoles.main, ['ecoles.json']), ('commerces', build_commerces.main, ['commerces.json', 'risques/chimie_proximite.geojson']),
         # après les commerces : même extrait d'OpenStreetMap
         ('ravitaillement', build_ravitaillement.main, ['ravitaillement.json', 'bornes_officielles.json']),
         ('hôpitaux et ambassades', build_lieux_utiles.main, ['lieux_utiles.json']),
         ('loyers', build_loyers.main, ['loyers.json'])]


def size(text):
    data = json.loads(text)
    return len(data.get('points') or data.get('features') or data.get('communes'))


def main():
    changed, failed = [], []
    for name, run, files in STEPS:
        paths = [PROCESSED / f for f in files]
        before = [p.read_text(encoding='utf-8') for p in paths]
        try:
            run(refresh=True)
            after = [p.read_text(encoding='utf-8') for p in paths]
            for path, a, b in zip(paths, before, after):
                print(f'{path.name} : {size(a)} -> {size(b)}')
                if size(b) < size(a) * MIN_RATIO:
                    raise RuntimeError(f'{path.name} : trop d’éléments en moins')
            if after != before:
                changed.append(name)
        except (Exception, SystemExit):
            traceback.print_exc()
            for path, text in zip(paths, before):
                path.write_text(text, encoding='utf-8')
            failed.append(name)
    print('Mis à jour :', changed or 'rien', '· en échec :', failed or 'aucun')
    if os.environ.get('GITHUB_OUTPUT'):
        with open(os.environ['GITHUB_OUTPUT'], 'a') as f:
            f.write(f"change={'oui' if changed else 'non'}\n")
    for text in ALERTS:
        print(f'::warning title=À vérifier::{text}')
    if failed or ALERTS:
        sys.exit(1)


if __name__ == '__main__':
    main()
