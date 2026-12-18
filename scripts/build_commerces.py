#!/usr/bin/env python3
"""Commerces alimentaires du Grand Londres (supermarchés, supérettes, commerces spécialisés), stations-service et pressings.

Sources, toutes deux ouvertes et tenues à jour en continu :
- OpenStreetMap (ODbL), extrait Geofabrik du Grand Londres, refait chaque jour : type de commerce précis ;
- Food Standards Agency, Food Hygiene Rating Scheme (OGL v3) : tout commerce alimentaire doit s'y déclarer à sa commune. Complète
  OpenStreetMap : supermarchés, et « Retailers - other » dont le nom dit que c'est un commerce alimentaire (le type officiel mêle
  supérettes, pharmacies et salles de jeux).
Google Maps n'est pas utilisable : ses conditions interdisent de conserver les lieux plus de 30 jours et de les croiser avec des zones.

Doublons : un commerce de la FSA est écarté s'il y a déjà, dans OpenStreetMap, un commerce du même genre à moins de 80 m ou un commerce
de nom proche à moins de 150 m (la FSA place souvent au centre du code postal). Le compte est donc plutôt sous-estimé.
Supermarché ou supérette : les petits formats des enseignes (Express, Local, Little Waitrose…) comptent comme supérettes.

Sorties : data/processed/commerces.json, data/processed/risques/chimie_proximite.geojson (stations-service et pressings).
"""
import difflib
import json
import re
import subprocess
import sys
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import osmium
import shapely

from common import PROCESSED, RAW, UA, curl, write_geojson
from lieux import Zones, postcodes, write_points

PBF_URL = 'https://download.geofabrik.de/europe/united-kingdom/england/greater-london-latest.osm.pbf'
PBF = RAW / 'geofabrik/greater-london-latest.osm.pbf'
FSA = RAW / 'fsa/commerces.json'
API = 'https://api.ratings.food.gov.uk'
OUT = PROCESSED / 'commerces.json'
KINDS = ['supermarche', 'superette', 'boulangerie', 'boucherie', 'primeur', 'poissonnerie', 'epicerie']
OSM_KIND = {'supermarket': 'supermarche', 'frozen_food': 'supermarche', 'convenience': 'superette', 'grocery': 'superette', 'general': 'superette',
            'bakery': 'boulangerie', 'pastry': 'boulangerie', 'butcher': 'boucherie', 'greengrocer': 'primeur', 'seafood': 'poissonnerie',
            'deli': 'epicerie', 'cheese': 'epicerie', 'farm': 'epicerie', 'food': 'epicerie', 'dairy': 'epicerie', 'spices': 'epicerie', 'nuts': 'epicerie'}
SMALL = re.compile(r"\b(express|local|metro|daily|little waitrose|little m ?& ?s|simply food|central|foodhall)\b", re.I)
BIG = re.compile(r"\b(tesco|sainsbury'?s?|asda|morrisons?|waitrose|m ?& ?s|marks (and|&) spencer|aldi|lidl|iceland|co-?op)\b", re.I)
# Noms de la FSA (« Retailers - other ») retenus, dans l'ordre
FSA_NAMES = [
    ('boucherie', r'\b(butchers?|butchery|halal meats?|meat (shop|centre|market))\b'),
    ('poissonnerie', r'\b(fishmongers?|fish (market|shop)|fresh fish)\b'),
    ('boulangerie', r'\b(bakery|bakers?|bakehouse|patisserie|boulangerie)\b'),
    ('primeur', r'\b(greengrocers?|fruiterers?|fruits? (and|&|n) veg\w*|fruit shop)\b'),
    ('superette', r"\b(super ?markets?|mini ?-?markets?|mini ?-?mart|super ?store|food ?store|food (centre|center|hall|market|mart|shop|stores?|express)|"
                  r"foods? (and|&|n) wines?|wines? (and|&) foods?|convenience|londis|nisa|costcutter|premier (express|stores?|convenience)|spar|best ?-?one|budgens|"
                  r"grocer(y|ies|s)?|cash (and|&) carry|local shop|corner shop|co-?op(erative)?|tesco|sainsbury'?s?|mini ?store|express store|halal (food|store|market))\b"),
    ('epicerie', r'\b(deli|delicatessen|cheese(monger)?s?)\b'),
]
NOT_FOOD_SHOP = re.compile(r'\b(pharmacy|chemist|petrol|service station|restaurant|cafe|takeaway|catering|school|bank|wholesale|childminder|kitchen)\b', re.I)


def fetch_pbf():
    PBF.parent.mkdir(parents=True, exist_ok=True)
    part = PBF.with_suffix('.part')
    for _ in range(12):
        r = subprocess.run(['curl', '-sSfL', '-C', '-', '-m', '1500', '-A', UA, '-o', str(part), PBF_URL])
        if r.returncode == 0:
            part.replace(PBF)
            return
        time.sleep(10)
    raise SystemExit('Geofabrik : téléchargement impossible')


def fsa_get(path):
    for attempt in range(8):
        r = subprocess.run(['curl', '-sSf', '-m', '150', '-A', UA, '-H', 'x-api-version: 2', '-H', 'accept: application/json', API + path], capture_output=True)
        if r.returncode == 0:
            return json.loads(r.stdout)
        time.sleep(5 * (attempt + 1))
    raise SystemExit(f'FSA : échec {path} {r.stderr[:200]}')


def fetch_fsa():
    """Supermarchés (type 7840) et autres détaillants (4613) des 33 communes (codes 501 à 533)."""
    towns = [a for a in fsa_get('/Authorities/basic')['authorities'] if a['LocalAuthorityIdCode'].isdigit() and 501 <= int(a['LocalAuthorityIdCode']) <= 533]
    if len(towns) != 33:
        raise SystemExit(f'FSA : {len(towns)} communes au lieu de 33')

    def job(args):
        town, kind = args
        out, page = [], 1
        while True:
            d = fsa_get(f"/Establishments?localAuthorityId={town['LocalAuthorityId']}&businessTypeId={kind}&pageSize=5000&pageNumber={page}")
            out += d['establishments']
            if page >= d['meta']['totalPages']:
                return out
            page += 1
    with ThreadPoolExecutor(2) as pool:
        rows = sum(pool.map(job, [(town, kind) for town in towns for kind in (7840, 4613)]), [])
    FSA.parent.mkdir(parents=True, exist_ok=True)
    FSA.write_text(json.dumps(rows))


def plain(name):
    return re.sub(r'[^a-z0-9 ]', '', re.sub(r"\b(ltd|limited|the|store|stores|london)\b", '', name.lower().replace('&', ' and '))).strip()


def size(kind, name):
    if kind == 'supermarche' and SMALL.search(name) and BIG.search(name):
        return 'superette'
    return kind


def read_osm():
    shops, nearby = [], []
    for o in osmium.FileProcessor(str(PBF)).with_areas().with_filter(osmium.filter.KeyFilter('shop', 'amenity')):
        t = o.tags
        shop, fuel = t.get('shop'), t.get('amenity') == 'fuel'
        if shop not in OSM_KIND and shop != 'dry_cleaning' and not fuel:
            continue
        if fuel and (t.get('access') in ('private', 'no', 'residents', 'staff', 'permit', 'military', 'employees') or t.get('disused') == 'yes'):
            continue  # mêmes stations que build_ravitaillement.py
        if o.is_node():
            lon, lat = o.lon, o.lat
        elif o.is_area():
            ring = next(iter(o.outer_rings()), None)
            if ring is None:
                continue
            xs, ys = [n.lon for n in ring], [n.lat for n in ring]
            lon, lat = (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2
        else:
            continue
        name = t.get('name') or t.get('brand') or ''
        osm = f'node/{o.id}' if o.is_node() else f"{'way' if o.from_way() else 'relation'}/{o.orig_id()}"
        if shop in OSM_KIND:
            shops.append([lon, lat, size(OSM_KIND[shop], name), name, t.get('opening_hours') or '', osm])
        if fuel:
            nearby.append([lon, lat, 'station', name, int(t.get('fuel:lpg') == 'yes'), osm])
        elif shop == 'dry_cleaning':
            nearby.append([lon, lat, 'pressing', name, 0, osm])
    return shops, nearby


def read_fsa():
    codes, out, seen = postcodes(), [], set()
    for r in json.loads(FSA.read_text()):
        name = ' '.join((r['BusinessName'] or '').split())
        if r['BusinessTypeID'] == 7840:
            kind = size('supermarche', name)
            if not BIG.search(name):
                kind = 'superette'  # la FSA classe « supermarket » beaucoup d'épiceries de quartier
        else:
            kind = None if NOT_FOOD_SHOP.search(name) else next((k for k, pattern in FSA_NAMES if re.search(pattern, name, re.I)), None)
        if not kind:
            continue
        g = r['geocode'] or {}
        pc = (r['PostCode'] or '').replace(' ', '').upper()
        at = (float(g['longitude']), float(g['latitude'])) if g.get('latitude') else codes.get(pc)
        key = (plain(name), pc)
        if at is None or key in seen:
            continue
        seen.add(key)
        out.append([*at, kind, name, '', f"fsa/{r['FHRSID']}"])
    return out


def metres(lon, lat):
    return lon * 69400, lat * 111200


def merge(osm, fsa):
    tree = shapely.STRtree(shapely.points([metres(s[0], s[1]) for s in osm]))
    added = []
    for s in fsa:
        p = shapely.Point(metres(s[0], s[1]))
        double = False
        for i in tree.query(p, predicate='dwithin', distance=150):
            o = osm[i]
            near = p.distance(shapely.Point(metres(o[0], o[1])))
            alike = plain(o[3]) and difflib.SequenceMatcher(None, plain(o[3]), plain(s[3])).ratio() >= 0.7
            group = {'supermarche': 'superette'}.get(o[2], o[2]) == {'supermarche': 'superette'}.get(s[2], s[2])
            if alike or (near <= 80 and group):
                double = True
                break
        if not double:
            added.append(s)
    return osm + added, len(added)


def main(refresh=True):
    if refresh or not PBF.exists():
        fetch_pbf()
    if refresh or not FSA.exists():
        fetch_fsa()
    osm, nearby = read_osm()
    zones = Zones()
    inside = zones.locate([s[0] for s in osm], [s[1] for s in osm])
    osm = [s for s, z in zip(osm, inside) if z[0]]
    fsa = read_fsa()
    shops, added = merge(osm, fsa)
    print(len(osm), 'commerces OpenStreetMap ;', len(fsa), 'commerces alimentaires de la FSA, dont', added, 'absents d’OpenStreetMap')
    located = zones.locate([s[0] for s in shops], [s[1] for s in shops])
    points = [[round(s[0], 5), round(s[1], 5), KINDS.index(s[2]), s[3], s[4][:80], s[5], *z] for s, z in zip(shops, located) if z[0]]
    print(Counter(KINDS[p[2]] for p in points))
    write_points(OUT, points, ['lon', 'lat', 'genre', 'nom', 'horaires', 'ref'],
                 'OpenStreetMap (ODbL), Food Standards Agency (OGL v3)', genres=KINDS)
    at = zones.locate([s[0] for s in nearby], [s[1] for s in nearby])
    write_geojson(PROCESSED / 'risques/chimie_proximite.geojson', [
        {'type': 'Feature', 'geometry': {'type': 'Point', 'coordinates': [round(s[0], 5), round(s[1], 5)]},
         'properties': {'kind': s[2], 'nom': s[3], 'gpl': s[4], 'osm': s[5], 'borough': z[0], 'ward': z[1]}} for s, z in zip(nearby, at) if z[0]],
        source='OpenStreetMap (ODbL)')


if __name__ == '__main__':
    main(refresh='--cache' not in sys.argv)
