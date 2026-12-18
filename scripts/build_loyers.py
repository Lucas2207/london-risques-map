#!/usr/bin/env python3
"""Loyers privés par borough : Office for National Statistics, Price Index of Private Rents (PIPR), publié chaque mois (OGL v3).

Loyer mensuel moyen de toutes les locations privées en cours (pas seulement des nouvelles annonces), total, par nombre de chambres, et pour
les appartements. Le borough est le découpage le plus fin publié : aucune source ouverte ne donne les loyers par ward ou par LSOA.
Le loyer au m² (calculé par la carte) est une estimation : loyer moyen des appartements ÷ surface médiane des appartements loués dans le
privé d'après les certificats EPC (prix.json, champ surfaces). L'ONS ne publie pas de loyer pour la City of London.

Sortie : data/processed/loyers.json : {code: [moyen, 1 ch., 2 ch., 3 ch., 4 ch. et plus, appartements, évolution sur un an (%)]}
"""
import json
import re
import sys

import openpyxl

from common import PROCESSED, RAW, curl

PAGE = 'https://www.ons.gov.uk/economy/inflationandpriceindices/datasets/priceindexofprivaterentsukmonthlypricestatistics'
FILE = RAW / 'ons_loyers/pipr.xlsx'
OUT = PROCESSED / 'loyers.json'
COLUMNS = ['Rental price', 'Rental price one bed', 'Rental price two bed', 'Rental price three bed', 'Rental price four or more bed',
           'Rental price flat maisonette', 'Annual change']


def main(refresh=True):
    if refresh or not FILE.exists():
        link = re.search(r'href="(/file\?uri=[^"]+\.xlsx)"', curl(PAGE, timeout=120).decode())
        curl(f'https://www.ons.gov.uk{link.group(1)}', FILE, timeout=600)
    rows = list(openpyxl.load_workbook(FILE, read_only=True)['Table 1'].iter_rows(min_row=3, values_only=True))
    index = [rows[0].index(c) for c in COLUMNS]
    last = max(r[0] for r in rows[1:] if r[0])
    value = lambda v: round(v, 1) if isinstance(v, (int, float)) else None
    out = {('pc' if r[1] == 'E12000007' else r[1]): [value(r[i]) for i in index] for r in rows[1:]
           if r[0] == last and (r[1] == 'E12000007' or str(r[1]).startswith('E09'))}
    out = {k: v for k, v in out.items() if v[0]}
    if len(out) < 32:
        raise SystemExit(f'Loyers : {len(out)} zones seulement')
    OUT.write_text(json.dumps({'source': 'Office for National Statistics, Price Index of Private Rents (OGL v3)', 'mois': last.strftime('%Y-%m'),
                               'communes': out}, separators=(',', ':')))
    print('loyers', last.strftime('%Y-%m'), len(out) - 1, 'boroughs ; Londres', out.get('pc'))


if __name__ == '__main__':
    main(refresh='--cache' not in sys.argv)
