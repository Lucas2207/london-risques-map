"""Outils communs aux scripts : téléchargement (curl, car le Python de macOS n'a pas toujours les certificats racine),
projection British National Grid -> WGS84, écriture GeoJSON compacte."""
import json
import subprocess
import time
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / 'data/raw'
PROCESSED = ROOT / 'data/processed'
UA = 'london-risk-map/1.0 (personal research project)'


ALERTS = []


def alert(text):
    """Changement à relire par un humain : les données sont publiées, et maj_donnees.py finit en erreur pour que GitHub prévienne par e-mail."""
    ALERTS.append(text)
    print('À VÉRIFIER :', text)


def curl(url, out=None, params=None, data=None, timeout=900, retries=4):
    """Télécharge url (avec params) ; renvoie les octets, ou les écrit dans out."""
    if params:
        url = f'{url}?{urllib.parse.urlencode(params)}'
    cmd = ['curl', '-sSL', '-f', '-m', str(timeout), '-A', UA, '-g', url]
    if data is not None:
        cmd += ['--data-urlencode', data]
    if out:
        Path(out).parent.mkdir(parents=True, exist_ok=True)
        cmd += ['-o', str(out)]
    for attempt in range(retries):
        r = subprocess.run(cmd, capture_output=True)
        if r.returncode == 0:
            return r.stdout if not out else Path(out)
        print(f'  nouvel essai ({r.returncode}) : {r.stderr.decode()[:200]}')
        time.sleep(5 * (attempt + 1))
    raise RuntimeError(f'échec : {url[:200]}')


def get_json(url, params=None, **kw):
    return json.loads(curl(url, params=params, **kw))


def write_geojson(path, features, **extra):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({'type': 'FeatureCollection', **extra, 'features': features}, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    print(f'{path.relative_to(ROOT)} : {len(features)} entités, {path.stat().st_size / 1e6:.2f} Mo')


def round_coords(geometry, digits=5):
    def r(c):
        if isinstance(c[0], (int, float)):
            return [round(c[0], digits), round(c[1], digits)]
        return [r(x) for x in c]
    return {'type': geometry['type'], 'coordinates': r(geometry['coordinates'])}


_bng = None


def bng_to_wgs(e, n):
    """British National Grid (EPSG:27700) -> (lon, lat)."""
    global _bng
    if _bng is None:
        from pyproj import Transformer
        _bng = Transformer.from_crs(27700, 4326, always_xy=True)
    return _bng.transform(e, n)
