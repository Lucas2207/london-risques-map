#!/usr/bin/env python3
"""Écoles de tous niveaux du Grand Londres, de la maternelle publique à l'université.

Source : Get Information about Schools (GIAS, Department for Education), Open Government Licence v3 ; export complet refait chaque jour.
Établissements ouverts seulement. Écartés : écoles en ligne, écoles des forces armées à l'étranger, « Miscellaneous » et projets d'ouverture.
Les crèches et garderies privées ne sont pas dans GIAS (registre de l'Ofsted) : non reprises. Les noms des directeurs ne sont pas repris.

Niveau : phase officielle ; si elle n'est pas renseignée (écoles privées), d'après les âges d'accueil.
Sortie : data/processed/ecoles.json (voir lieux.write_points).
"""
import csv
import io
import re
import subprocess
from collections import Counter
from datetime import date, timedelta

from common import PROCESSED, RAW, UA, bng_to_wgs
from lieux import Zones, postcodes, write_points

URL = 'https://ea-edubase-api-prod.azurewebsites.net/edubase/downloads/public/edubasealldata{}.csv'
CACHE = RAW / 'gias/ecoles.csv'
OUT = PROCESSED / 'ecoles.json'
LEVELS = ['maternelle', 'primaire', 'secondaire', 'tous_niveaux', 'apres16', 'specialisee', 'superieur']
SKIP_TYPES = {'Online provider', "Service children's education", 'Miscellaneous', 'British schools overseas', 'Offshore schools'}


def fetch():
    """Export du jour, ou des jours précédents (le fichier du jour paraît dans la matinée)."""
    CACHE.parent.mkdir(parents=True, exist_ok=True)
    for back in range(6):
        day = (date.today() - timedelta(days=back)).strftime('%Y%m%d')
        for _ in range(3):
            r = subprocess.run(['curl', '-sSf', '-m', '900', '-A', UA, '-o', str(CACHE), URL.format(day)], capture_output=True)
            if r.returncode == 0 and complete():
                return print('GIAS', day)
            print('GIAS', day, 'échec', r.returncode, r.stderr.decode()[:200], CACHE.stat().st_size if CACHE.exists() else 0, 'octets')
    raise SystemExit('GIAS : aucun export complet téléchargé')


def rows():
    return list(csv.DictReader(io.StringIO(CACHE.read_bytes().decode('cp1252', errors='replace'), newline='')))


def complete():
    """Fichier entier : assez de lignes, et dernière ligne avec toutes ses colonnes (un téléchargement coupé s'arrête en milieu de ligne)."""
    data = rows()
    return len(data) >= 45000 and all(v is not None for v in data[-1].values())


def level(r):
    group, kind, phase = r['EstablishmentTypeGroup (name)'], r['TypeOfEstablishment (name)'], r['PhaseOfEducation (name)']
    if group == 'Universities':
        return 'superieur'
    if group == 'Special schools' or re.search(r'special|alternative provision|pupil referral|secure', kind, re.I):
        return 'specialisee'
    if phase in ('Nursery',):
        return 'maternelle'
    if phase in ('Primary', 'Middle deemed primary'):
        return 'primaire'
    if phase in ('Secondary', 'Middle deemed secondary'):
        return 'secondaire'
    if phase == 'All-through':
        return 'tous_niveaux'
    if phase == '16 plus' or group == 'Colleges':
        return 'apres16'
    low, high = (int(r[k]) if (r[k] or '').isdigit() else None for k in ('StatutoryLowAge', 'StatutoryHighAge'))
    if low is None or high is None:
        return None
    if low >= 16:
        return 'apres16'
    if high <= 5:
        return 'maternelle'
    if high <= 13:
        return 'primaire'
    return 'secondaire' if low >= 10 else 'tous_niveaux'


def main(refresh=True):
    if refresh or not CACHE.exists():
        fetch()
    if not complete():
        raise SystemExit('GIAS : fichier incomplet')
    codes = postcodes()
    kept, skipped = [], Counter()
    for r in rows():
        if not (r['DistrictAdministrative (code)'] or '').startswith('E09') or not r['EstablishmentStatus (name)'].startswith('Open'):
            continue
        if r['TypeOfEstablishment (name)'] in SKIP_TYPES:
            skipped[r['TypeOfEstablishment (name)']] += 1
            continue
        lev = level(r)
        if (r['Easting'] or '0') not in ('', '0'):
            lon, lat = bng_to_wgs(int(r['Easting']), int(r['Northing']))
        else:
            lon, lat = codes.get(r['Postcode'].replace(' ', ''), (None, None))
        if lev is None or lon is None:
            skipped['sans niveau ni âges' if lev is None else 'sans position'] += 1
            continue
        site = (r['SchoolWebsite'] or '').strip()
        site = site if not site or site.startswith('http') else f'https://{site}'
        site = site if re.match(r'https?://[^\s"<>]+$', site) else ''
        ages = f"{r['StatutoryLowAge']}-{r['StatutoryHighAge']}" if r['StatutoryLowAge'] and r['StatutoryHighAge'] else ''
        kept.append([round(lon, 5), round(lat, 5), LEVELS.index(lev), r['EstablishmentName'], r['TypeOfEstablishment (name)'],
                     int(r['EstablishmentTypeGroup (name)'] == 'Independent schools' or r['TypeOfEstablishment (name)'] == 'Other independent special school'),
                     int(r['NumberOfPupils']) if (r['NumberOfPupils'] or '').isdigit() else None, ages, r['Postcode'], site, int(r['URN'])])
    zones = Zones().locate([k[0] for k in kept], [k[1] for k in kept])
    points = [[*k, *z] for k, z in zip(kept, zones) if z[0]]
    print(Counter(LEVELS[p[2]] for p in points), 'écartés', dict(skipped), 'hors de Londres', len(kept) - len(points))
    write_points(OUT, points, ['lon', 'lat', 'niveau', 'nom', 'type', 'prive', 'eleves', 'ages', 'code_postal', 'site', 'urn'],
                 'Department for Education, Get Information about Schools (OGL v3)', niveaux=LEVELS)


if __name__ == '__main__':
    import sys
    main(refresh='--cache' not in sys.argv)
