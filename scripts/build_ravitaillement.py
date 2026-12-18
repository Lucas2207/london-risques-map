#!/usr/bin/env python3
"""Ravitaillement des véhicules : stations-service et bornes de recharge, à Londres et jusqu'à 120 km, avec le grand axe qu'elles bordent.

Sources :
- OpenStreetMap (ODbL). Grand Londres : extrait quotidien de Geofabrik (celui de build_commerces.py). Autour : Overpass ; si les serveurs
  refusent, les points d'avant sont gardés ;
- Transport for London, API unifiée (« Powered by TfL Open Data ») : bornes rapides du réseau TfL absentes d'OpenStreetMap ;
- Department for Transport, tableau EVCI0102 (OGL v3, données Zapmap) : nombre officiel de bornes publiques par borough, chaque trimestre.
Le registre national des bornes est fermé depuis novembre 2024 et Fuel Finder (prix et horaires des stations) demande un compte GOV.UK.

Écartés : points privés, réservés aux résidents ou au personnel, bornes pour vélos seulement. Bornes voisines (moins de 40 m) d'un même
opérateur réunies. Axe : autoroute ou grande route (transport/axes_routes.geojson) à moins de 500 m ; proche ne veut pas dire accessible
directement. Rapide : 50 kW et plus, ou prise CCS, CHAdeMO ou Supercharger.

Sorties : data/processed/ravitaillement.json, data/processed/bornes_officielles.json
"""
import json
import re
import subprocess
import sys
import zipfile
from collections import Counter
from xml.etree import ElementTree

import numpy as np
import osmium
import shapely
from shapely.geometry import Point

from build_commerces import PBF, fetch_pbf, metres
from common import PROCESSED, RAW, UA, curl, get_json
from lieux import Zones, write_points

OUT = PROCESSED / 'ravitaillement.json'
OFFICIAL = PROCESSED / 'bornes_officielles.json'
AROUND = RAW / 'osm/ravitaillement.json'
BOX = '50.6,-1.9,52.5,1.8'
QUERY = f'[out:json][timeout:300];(nwr["amenity"="fuel"]({BOX});nwr["amenity"="charging_station"]({BOX});nwr["highway"="services"]({BOX}););out tags center;'
SERVERS = ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.private.coffee/api/interpreter']
TFL = 'https://api.tfl.gov.uk/Place/Type/{}'
DFT = 'https://www.gov.uk/government/statistical-data-sets/electric-vehicle-charging-infrastructure-statistics-data-tables-evci'
CLOSED = {'private', 'no', 'residents', 'staff', 'permit', 'military', 'employees'}
CHAMPS = ['lon', 'lat', 'genre', 'nom', 'operateur', 'horaires', 'kw', 'prises', 'rapide', 'gpl', 'poids_lourds', 'axe', 'aire', 'ref']


def kilowatts(tags):
    values = []
    for key, value in tags.items():
        if key == 'output' or key.endswith(':output'):
            for number, unit in re.findall(r'(\d+(?:[.,]\d+)?)\s*(kva|kw|w)?', value.lower()):
                power = float(number.replace(',', '.')) / (1000 if unit == 'w' else 1)
                if 2 <= power <= 1000:
                    values.append(power)
    return round(max(values)) if values else None


def record(tags, lon, lat, ref):
    """Point au format CHAMPS, ou None s'il n'est pas ouvert au public."""
    kind = {'fuel': 0, 'charging_station': 1}.get((tags.get('amenity') or '').split(',')[0])
    if kind is None or tags.get('access') in CLOSED or tags.get('disused') == 'yes':
        return None
    if lon > 1.4 and lat < 51.02:  # côte française
        return None
    brand = tags.get('brand') or ''
    operator = tags.get('operator') or tags.get('network') or ''
    name = tags.get('name') or brand
    hours = (tags.get('opening_hours') or '')[:80]
    if kind == 0:
        heavy = int(any(tags.get(k) in ('yes', 'designated', 'only') for k in ('hgv', 'fuel:HGV_diesel')))
        return [lon, lat, 0, name or operator, brand if brand != name else '', hours, None, None, 0, int(tags.get('fuel:lpg') == 'yes'), heavy, '', '', ref]
    if tags.get('motorcar') in ('no', 'private') or (tags.get('bicycle') == 'yes' and tags.get('motorcar') != 'yes'):
        return None
    power = kilowatts(tags)
    fast = any(re.search(r'type2_combo|chademo|supercharger|:ccs', k) and v != 'no' for k, v in tags.items())
    capacity = tags.get('capacity:motorcar') or tags.get('capacity') or ''
    return [lon, lat, 1, name or operator, operator if operator != name else '', hours, power, int(capacity) if capacity.isdigit() else None,
            int(power >= 50 if power else fast), 0, 0, '', '', ref]


def london():
    out = []
    for o in osmium.FileProcessor(str(PBF)).with_areas().with_filter(osmium.filter.KeyFilter('amenity')):
        if o.tags.get('amenity') not in ('fuel', 'charging_station'):
            continue
        if o.is_node():
            lon, lat, ref = o.lon, o.lat, f'node/{o.id}'
        elif o.is_area():
            ring = [(n.lon, n.lat) for n in next(iter(o.outer_rings()))]
            lon, lat = ((min(v) + max(v)) / 2 for v in zip(*ring))
            ref = f"{'way' if o.from_way() else 'relation'}/{o.orig_id()}"
        else:
            continue
        r = record(dict(o.tags), lon, lat, ref)
        if r:
            out.append(r)
    return out


def fetch_around():
    for server in SERVERS:
        r = subprocess.run(['curl', '-sS', '-m', '400', '-A', UA, '--data-urlencode', f'data={QUERY}', server], capture_output=True)
        try:
            if len(json.loads(r.stdout)['elements']) > 5000:
                AROUND.parent.mkdir(parents=True, exist_ok=True)
                AROUND.write_bytes(r.stdout)
                return True
        except (ValueError, KeyError):
            pass
        print('Overpass : échec', server)
    return False


def around():
    points, services = [], []
    for e in json.loads(AROUND.read_text())['elements']:
        at = e if e['type'] == 'node' else e.get('center')
        if not at:
            continue
        if e['tags'].get('highway') == 'services':
            if e['tags'].get('name'):
                services.append((at['lon'], at['lat'], e['tags']['name']))
            continue
        r = record(e['tags'], at['lon'], at['lat'], f"{e['type']}/{e['id']}")
        if r:
            points.append(r)
    return points, services


def tfl():
    """Bornes rapides du réseau TfL : puissance la plus forte et nombre de prises par station."""
    prop = lambda x: {a['key']: a['value'] for a in x['additionalProperties']}
    power, count = {}, Counter()
    for c in get_json(TFL.format('ChargeConnector'), timeout=120):
        p = prop(c)
        kw = re.match(r'\d+', p.get('Power') or '')
        power[p['ParentStation']] = max(power.get(p['ParentStation'], 0), int(kw.group(0)) if kw else 0)
        count[p['ParentStation']] += 1
    out = []
    for s in get_json(TFL.format('ChargeStation'), timeout=120):
        p = prop(s)
        ref = p['Reference']
        out.append([s['lon'], s['lat'], 1, re.sub(r'\s*Station\s+\S+$', '', s['commonName']).strip(), p.get('Operator') or '', '', power.get(ref) or None,
                    count[ref] or None, int(power.get(ref, 0) >= 50), 0, 0, '', '', 'tfl'])
    return out


def grouped(points):
    """Réunit les bornes voisines d'un même opérateur : prises additionnées, puissance la plus forte."""
    chargers = [p for p in points if p[2] == 1]
    tree = shapely.STRtree(shapely.points([metres(p[0], p[1]) for p in chargers])) if chargers else None
    done, out = set(), [p for p in points if p[2] == 0]
    same = lambda p: (p[4] or p[3]).lower()
    for i, p in enumerate(chargers):
        if i in done:
            continue
        near = [j for j in sorted(tree.query(Point(metres(p[0], p[1])), predicate='dwithin', distance=40)) if j not in done and (j == i or same(chargers[j]) == same(p))]
        done.update(near)
        group = [chargers[j] for j in near]
        merged = list(p)
        merged[6] = max((g[6] for g in group if g[6]), default=None)
        sockets = [g[7] for g in group if g[7]]
        merged[7] = sum(sockets) or None
        merged[8] = max(g[8] for g in group)
        out.append(merged)
    return out


def add_tfl(points, extra):
    tree = shapely.STRtree([Point(metres(p[0], p[1])) for p in points if p[2] == 1])
    new = [e for e in extra if not len(tree.query(Point(metres(e[0], e[1])), predicate='dwithin', distance=80))]
    print('bornes TfL :', len(extra), 'dont absentes d’OpenStreetMap :', len(new))
    return points + new


def along_axes(points):
    """Axe à moins de 500 m : une autoroute d'abord, sinon la grande route la plus proche. Routes découpées en segments pour l'index."""
    segments, refs = [], []
    for f in json.loads((PROCESSED / 'transport/axes_routes.geojson').read_text())['features']:
        g, p = f['geometry'], f['properties']
        for line in [g['coordinates']] if g['type'] == 'LineString' else g['coordinates']:
            xy = [metres(*c) for c in line]
            segments += zip(xy, xy[1:])
            refs += [(p['kind'] != 'autoroute', p['ref'])] * (len(xy) - 1)
    lines = shapely.linestrings(np.array(segments))
    at = shapely.points([metres(p[0], p[1]) for p in points])
    which, near = shapely.STRtree(lines).query(at, predicate='dwithin', distance=500)
    best = {}
    for i, d, k in zip(which, shapely.distance(at[which], lines[near]), near):
        rank = (refs[k][0], d, refs[k][1])
        if i not in best or rank < best[i]:
            best[i] = rank
    for i, p in enumerate(points):
        p[11] = best[i][2] if i in best else ''


def official(refresh):
    """Nombre officiel de bornes publiques par borough : [toutes, 50 kW et plus]."""
    path = RAW / 'dft_bornes/evci0102.ods'
    if refresh or not path.exists():
        link = re.search(r'https://assets\.publishing\.service\.gov\.uk/media/\w+/evci0102[^"]*\.ods', curl(DFT, timeout=120).decode())
        curl(link.group(0), path, timeout=300)
    ns = '{urn:oasis:names:tc:opendocument:xmlns:table:1.0}'
    tables = {}
    for table in ElementTree.fromstring(zipfile.ZipFile(path).read('content.xml')).iter(ns + 'table'):
        tables[table.get(ns + 'name')] = [[' '.join(''.join(p.itertext()) for p in c) for c in row if c.tag == ns + 'table-cell'] for row in table.iter(ns + 'table-row')]
    number = lambda text: int(re.sub(r'\D', '', text))
    def latest(name):
        rows = tables[name]
        head = next(r for r in rows if r and r[0] == 'Local authority code')
        last = max(i for i, c in enumerate(head) if re.search(r'20\d\d', c))
        return re.sub(r'\s*\[.*', '', head[last]), {r[0]: number(r[last]) for r in rows if r and r[0].startswith('E09')}
    when, every = latest('EVCI0102a')
    when_fast, fast = latest('EVCI0102b')
    if when != when_fast or len(every) != 33 or len(fast) != 33:
        raise SystemExit(f'DfT : tableau inattendu ({when}, {when_fast}, {len(every)}, {len(fast)} boroughs)')
    OFFICIAL.write_text(json.dumps({'source': 'Department for Transport, EVCI0102 (OGL v3, données Zapmap)', 'date': when,
                                    'communes': {k: [every[k], fast[k]] for k in sorted(every)}}, separators=(',', ':')))
    print('bornes officielles,', when, ':', sum(every.values()), 'dont 50 kW et plus :', sum(fast.values()))


def main(refresh=True):
    if not PBF.exists():
        fetch_pbf()
    official(refresh)
    fresh = fetch_around() if refresh else AROUND.exists()
    zones = Zones()
    inside = london()
    if fresh:
        outside, services = around()
        place = zones.locate([p[0] for p in outside], [p[1] for p in outside])
        outside = [p for p, z in zip(outside, place) if not z[0]]
        tree = shapely.STRtree([Point(metres(s[0], s[1])) for s in services])
        mark = lambda p: next((services[i][2] for i in tree.query(Point(metres(p[0], p[1])), predicate='dwithin', distance=450)), '')
        for p in inside + outside:
            p[12] = mark(p)
        outside = grouped(outside)
        along_axes(outside)
    else:  # serveurs d'OpenStreetMap indisponibles : alentours d'avant gardés, aires de service de Londres aussi
        old = json.loads(OUT.read_text())
        outside = [r[:len(CHAMPS)] for r in old['points'] if r[-3] == -1]
        areas = {r[13]: r[12] for r in old['points'] if r[12]}
        for p in inside:
            p[12] = areas.get(p[13], '')
        print('alentours : points d’avant gardés', len(outside))
    place = zones.locate([p[0] for p in inside], [p[1] for p in inside])
    inside = [p for p, z in zip(inside, place) if z[0]]
    inside = add_tfl(grouped(inside), tfl())
    along_axes(inside)
    points = inside + outside
    place = zones.locate([p[0] for p in points], [p[1] for p in points])
    rows = [[round(p[0], 5), round(p[1], 5), *p[2:], *z] for p, z in zip(points, place)]
    for label, test in (('Londres', lambda r: r[-3]), ('alentours', lambda r: not r[-3])):
        part = [r for r in rows if test(r)]
        print(label, '· stations', sum(r[2] == 0 for r in part), 'dont près d’un axe', sum(r[2] == 0 and bool(r[11]) for r in part),
              '· bornes', sum(r[2] == 1 for r in part), 'dont rapides', sum(r[8] for r in part), ', près d’un axe', sum(r[2] == 1 and bool(r[11]) for r in part))
    write_points(OUT, rows, CHAMPS, 'OpenStreetMap (ODbL) ; Powered by TfL Open Data')


if __name__ == '__main__':
    main(refresh='--cache' not in sys.argv)
