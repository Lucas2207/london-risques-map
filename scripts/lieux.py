"""Rattachement de points (écoles, commerces, ventes) aux boroughs, wards et LSOA de la carte, à partir des fichiers de data/processed :
fonctionne aussi dans le dépôt du site, où tourne la mise à jour automatique (sans data/raw)."""
import json
from datetime import date

import numpy as np
import shapely
from shapely.geometry import shape

from common import PROCESSED


def features(name):
    return json.loads((PROCESSED / name).read_text())['features']


class Zones:
    def __init__(self, with_lsoa=True):
        self.layers = [(features('communes.geojson'), 'NISCODE'), (features('quartiers.geojson'), 'code')]
        if with_lsoa:
            self.layers.append((features('secteurs.geojson'), 'code'))
        self.trees = [shapely.STRtree([shape(f['geometry']) for f in fs]) for fs, _ in self.layers]

    def locate(self, lons, lats):
        """Pour chaque point : [borough, ward, LSOA]. Hors limite de quelques mètres (contours simplifiés) : zone la plus proche à moins de 60 m."""
        pts = shapely.points(np.asarray(lons, float), np.asarray(lats, float))
        out = [[None] * len(self.layers) for _ in pts]
        for k, ((fs, key), tree) in enumerate(zip(self.layers, self.trees)):
            for p, g in zip(*tree.query(pts, predicate='within')):
                out[p][k] = out[p][k] or fs[g]['properties'][key]
            missing = [i for i, o in enumerate(out) if o[k] is None]
            if missing:
                for p, g in zip(*tree.query_nearest(pts[missing], max_distance=0.0007, all_matches=False)):
                    out[missing[p]][k] = fs[g]['properties'][key]
        return out


def postcodes():
    """Code postal sans espace -> (lon, lat), depuis l'index d'adresses de la carte (Code-Point Open, Grand Londres)."""
    out = {}
    for name in ('adresses.json', 'adresses_pc.json'):
        data = json.loads((PROCESSED / name).read_text())
        lat = lon = 0
        for pc, _, dlat, dlon in data['codes']:
            lat, lon = lat + dlat, lon + dlon
            out[pc.replace(' ', '')] = (lon / data['echelle'], lat / data['echelle'])
    return out


def write_points(path, points, champs, source, **extra):
    """Fichier compact : tables de codes (boroughs, wards, LSOA) et un tableau par point ; champs donne l'ordre des colonnes.
    Chaque point finit par les rangs de son borough, de son ward et de sa LSOA."""
    tables = [sorted({p[k] for p in points if p[k]}) for k in (-3, -2, -1)]
    rank = [{c: i for i, c in enumerate(t)} for t in tables]
    rows = [[*p[:-3], *(rank[k].get(p[k - 3], -1) for k in range(3))] for p in points]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({'source': source, 'maj': date.today().isoformat(), **extra, 'champs': [*champs, 'borough', 'ward', 'lsoa'],
                                'boroughs': tables[0], 'wards': tables[1], 'lsoa': tables[2], 'points': rows},
                               ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    print(path.name, len(rows), 'points', f'{path.stat().st_size / 1e3:.0f} ko')
