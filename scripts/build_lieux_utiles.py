#!/usr/bin/env python3
"""Ambassades, hauts-commissariats, consulats et hôpitaux du Grand Londres : couche de la carte et recherche par nom.

Sources officielles :
- Foreign, Commonwealth & Development Office (FCDO), London Diplomatic List (OGL v3, mensuelle) : siège et services consulaires de chaque pays.
  Ni noms de diplomates, ni bureaux de défense, de police ou de commerce. Consuls honoraires écartés : souvent l'adresse privée d'un particulier.
- Care Quality Commission (CQC), annuaire des lieux de soins (OGL v3, hebdomadaire) : hôpitaux inspectés, publics et privés.
Positions : OpenStreetMap (ODbL) quand le lieu y est à moins de 350 m du code postal officiel, sinon centre du code postal (Code-Point Open).
Services d'urgences (A&E) : aucune liste ouverte par site. Liste ci-dessous établie à la main le 1er janvier 2027 et recoupée (NHS North East
London, annuaire d'attente aux urgences, OpenStreetMap) ; à relire une fois par an.

Sortie : data/processed/lieux_utiles.json
"""
import csv
import io
import re
import socket
import sys
import unicodedata
import urllib.parse
import xml.etree.ElementTree as ET
import zipfile
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor

import osmium

from build_commerces import PBF, fetch_pbf
from common import PROCESSED, RAW, curl, get_json
from lieux import Zones, postcodes, write_points

FCDO_API = 'https://www.gov.uk/api/content/government/publications/foreign-embassies-in-the-uk'
CQC_PAGE = 'https://www.cqc.org.uk/about-us/transparency/using-cqc-data'
LIST, CQC = RAW / 'fcdo/londres.odt', RAW / 'cqc/annuaire.csv'
KINDS = ['ambassade', 'consulat', 'urgences', 'hopital', 'psychiatrie', 'prive']
PC = re.compile(r'\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b')

# Intitulés de la liste du FCDO -> code ISO (le nom affiché vient du navigateur, en français ou en anglais)
ISO = {name: code for code, name in (x.split('=') for x in '''AF=afghanistan|AL=albania|DZ=algeria|AD=andorra|AO=angola|AG=antigua and barbuda|AR=argentina|AM=armenia
AU=australia|AT=austria|AZ=azerbaijan|BS=bahamas|BH=bahrain|BD=bangladesh|BB=barbados|BY=belarus|BE=belgium|BZ=belize|BJ=benin|BO=bolivia
BA=bosnia and herzegovina|BW=botswana|BR=brazil|BN=brunei darussalam|BG=bulgaria|BF=burkina faso|BI=burundi|KH=cambodia|CM=cameroon|CA=canada
CV=cabo verde|CF=central african republic|TD=chad|CL=chile|CN=china|CO=colombia|CG=congo|CD=congo democratic republic|CR=costa rica|CI=cote divoire
HR=croatia|CU=cuba|CY=cyprus|CZ=czechia|DK=denmark|DJ=djibouti|DM=dominica commonwealth of|DO=dominican republic|EC=ecuador|EG=egypt|SV=el salvador
GQ=equatorial guinea|ER=eritrea|EE=estonia|SZ=eswatini|ET=ethiopia|EU=european union|FJ=fiji|FI=finland|FR=france|GA=gabon|GM=gambia|GE=georgia
DE=germany|GH=ghana|GR=greece|GD=grenada|GT=guatemala|GN=guinea|GW=guineabissau|GY=guyana|HT=haiti|VA=holy see|HN=honduras|HU=hungary|IS=iceland
IN=india|ID=indonesia|IR=iran|IQ=iraq|IE=ireland|IL=israel|IT=italy|JM=jamaica|JP=japan|JO=jordan|KZ=kazakhstan|KE=kenya|KI=kiribati|KP=korea north
KR=korea south|XK=kosovo republic of|KW=kuwait|KG=kyrgyzstan|LA=laos|LV=latvia|LI=liechtenstein|LB=lebanon|LS=lesotho|LR=liberia|LY=libya|LT=lithuania
LU=luxembourg|MG=madagascar|MW=malawi|MY=malaysia|MV=maldives|ML=mali|MT=malta|MR=mauritania|MU=mauritius|MX=mexico|MD=moldova|MC=monaco|MN=mongolia
ME=montenegro|MA=morocco|MZ=mozambique|MM=myanmar|NA=namibia|NP=nepal|NL=netherlands|NZ=new zealand|NI=nicaragua|NE=niger|NG=nigeria
MK=north macedonia|NO=norway|OM=oman|PK=pakistan|PS=palestine|PW=palau|PA=panama|PG=papua new guinea|PY=paraguay|PE=peru|PH=philippines|PL=poland
PT=portugal|QA=qatar|RO=romania|RU=russia|RW=rwanda|KN=saint christopher and nevis|LC=saint lucia|VC=saint vincent and the grenadines|WS=samoa
SM=san marino|ST=sao tome and principe|SA=saudi arabia|SN=senegal|RS=serbia|SC=seychelles|SL=sierra leone|SG=singapore|SK=slovakia|SI=slovenia
SB=solomon islands|SO=somalia|ZA=south africa|SS=south sudan|ES=spain|LK=sri lanka|SD=sudan|SR=suriname|SE=sweden|CH=switzerland|SY=syria
TJ=tajikistan|TZ=tanzania|TH=thailand|TL=timorleste|TG=togo|TO=tonga|TT=trinidad and tobago|TN=tunisia|TR=turkiye|TM=turkmenistan|TV=tuvalu
UG=uganda|UA=ukraine|AE=united arab emirates|US=united states of america|UY=uruguay|UZ=uzbekistan|VU=vanuatu|VE=venezuela|VN=vietnam|YE=yemen
ZM=zambia|ZW=zimbabwe'''.replace('\n', '|').split('|'))}
# Coquilles de la liste : « W1J OLE », « SWlX 8QT »
TYPO = re.compile(r'\b[A-Z]{1,2}[\dl][A-Zl\d]? [O\d][A-Z]{2}\b')
PERSON = re.compile(r'(h\.?e|his|her|mr|mrs|ms|miss|dr|prof|captain|colonel|commander|brig\w*)\b', re.I)
CONSULAR = re.compile(r'consul|visa|passport|immigration', re.I)
MAIN = re.compile(r'embassy|high commission|nunciature|delegation|mission|diplomatic office|chancery', re.I)
OTHER = re.compile(r'attach|defen[cs]e|military|naval|air section|cultur|commerc|trade|econom|education|student|press|information|touris|medical|financ|police|'
                   r'maritime|imo\b|representation|residence|labour|agricultur|scien|research|administration|customs|tax|nuclear|liaison|home affairs|transport|'
                   r'institute|islamic|academic|social|political|invest', re.I)

AE = {'The Royal London Hospital', 'Newham University Hospital', 'Whipps Cross University Hospital', 'Homerton University Hospital', "Queen's Hospital",
      'King George Hospital', 'North Middlesex University Hospital', 'Barnet General Hospital', 'The Royal Free Hospital', 'The Whittington Hospital',
      'University College Hospital & Elizabeth Garrett Anderson Wing', "St Mary's Hospital", 'Charing Cross Hospital', 'Northwick Park Hospital',
      'Ealing Hospital', 'The Hillingdon Hospital', 'West Middlesex University Hospital', 'Chelsea and Westminster Hospital', 'Kingston Hospital',
      'Croydon University Hospital', "St Helier Hospital and Queen Mary's Hospital for Children", "St George's Hospital (Tooting)", "King's College Hospital",
      'Princess Royal University Hospital', 'Queen Elizabeth Hospital', 'University Hospital Lewisham', "St Thomas' Hospital"}
# Lieux classés « Hospital » par la CQC qui n'en sont pas pour le public : cabinets, dialyse, prisons, sièges
HOSPITAL_NAME = re.compile(r'hospital|marsden|moorfields|cancer centre|london clinic|harley street clinic', re.I)
NOT_SITE = re.compile(r'headquarters|directorate|\bhmp\b|^children\'s services|^doctors |dental|@|^moorfields at|^cora health', re.I)


def ascii_key(text):
    return re.sub(r'\s+', ' ', re.sub(r'[^a-z ]', '', unicodedata.normalize('NFD', text).encode('ascii', 'ignore').decode().lower().replace('&', 'and'))).strip()


def fetch():
    urls = [a['url'] for a in get_json(FCDO_API)['details']['attachments'] if 'diplomatic list' in a['title'].lower()]
    page = curl(CQC_PAGE).decode('utf-8', 'replace')
    found = re.findall(r'href="([^"]+CQC_directory\.csv)"', page)
    if not urls or not found:
        raise SystemExit('FCDO ou CQC : lien du fichier introuvable')
    curl(urls[0], LIST)
    curl(urllib.parse.urljoin(CQC_PAGE, found[0]), CQC)


def odt_lines(path):
    text = '{urn:oasis:names:tc:opendocument:xmlns:text:1.0}'

    def read(e):
        s = e.text or ''
        for c in e:
            s += {text + 'line-break': '\n', text + 'tab': ' ', text + 's': ' '}.get(c.tag) or read(c)
            s += c.tail or ''
        return s
    root = ET.fromstring(zipfile.ZipFile(path).read('content.xml'))
    return [line.strip() for e in root.iter() if e.tag in (text + 'h', text + 'p') for line in read(e).split('\n')]


def format_phone(text):
    digits = re.sub(r'^44', '0', re.sub(r'\D', '', text.replace('(0)', '')))[:11]
    shape = (3, 7) if digits.startswith('02') else (4, 7) if digits.startswith(('08', '03')) else (5, 11)
    return ' '.join(x for x in (digits[:shape[0]], digits[shape[0]:shape[1]], digits[shape[1]:]) if x)


def reachable(urls):
    """Sites dont le nom de domaine existe (la CQC en publie de mal orthographiés)."""
    def ok(url):
        try:
            socket.getaddrinfo(urllib.parse.urlsplit(url if '//' in url else f'//{url}').hostname, 443)
            return True
        except (OSError, UnicodeError):
            return False
    with ThreadPoolExecutor(16) as pool:
        return {u for u, good in zip(urls, pool.map(ok, urls)) if good}


def country_of(line):
    if not line or line != line.upper() or re.search(r'\d', line):
        return None
    key = ascii_key(line)
    return ISO.get(key) or ISO.get(re.sub(r'^(the|republic of) ', '', key))


def office_of(title):
    """Intitulé exact du siège : le Commonwealth a des hauts-commissariats, le Saint-Siège une nonciature, l'Union européenne une délégation."""
    for name, pattern in (('haut_commissariat', r'high commission'), ('nonciature', r'nunciature'), ('delegation', r'delegation'), ('mission', r'mission')):
        if re.search(pattern, title, re.I):
            return name
    return 'ambassade'


def missions():
    """[code ISO, genre, intitulé, adresse, code postal, téléphone, site, fermée] : siège, puis services consulaires à une autre adresse."""
    lines, out, country, title, closed, main = odt_lines(LIST), [], None, '', 0, False
    stop = next(i for i, x in enumerate(lines) if x.startswith('LIST OF THE REPRESENTATIVES'))
    for i, line in enumerate(lines[:stop]):
        code = country_of(line)
        if code:
            country, title, closed, main = code, '', 0, False
            continue
        if not country or not line:
            continue
        if 'temporarily closed' in line.lower():
            closed = 1
        line = TYPO.sub(lambda m: m.group().replace('O', '0').replace('l', '1'), line)
        if line == 'SE1 5JH' and 'Durham Street' in ' '.join(lines[i - 2:i]):
            line = 'SE11 5JH'  # faute de la liste : Durham Street est en SE11
        postcode = PC.search(line.upper())
        if not postcode:
            # Intitulé du bloc : le dernier qui précède l'adresse (jamais une personne : « Mr X Counsellor (Consular) »)
            if not PERSON.match(line) and len(line) < 90 \
                    and '@' not in line and not re.search(r'\d{3}', line) and (CONSULAR.search(line) or MAIN.search(line) or OTHER.search(line)):
                title = line
            continue
        kind = None
        if CONSULAR.search(title) and not (MAIN.search(title) and not main):
            kind = 'consulat'
        elif not main and (MAIN.search(title) or not OTHER.search(title)):
            kind, main = 'ambassade', True
        if not kind:
            continue
        # Adresse parfois étalée sur plusieurs lignes : on remonte jusqu'à l'intitulé
        parts = [line]
        for x in reversed(lines[max(0, i - 8):i]):
            if re.search(r'\d', ' '.join([*parts[1:], line[:postcode.start()]])) and not re.search(r'house$', x, re.I) or len(parts) > 4 \
                    or x == title or '@' in x or PERSON.match(x) or country_of(x):
                break
            parts += [x] if x else []
        address = re.sub(r'\s*,[\s,]*', ', ', ', '.join(reversed(parts)))
        block = []
        for x in lines[i + 1:i + 9]:
            if not x and block:
                break
            block += [x] if x else []
        text = ' '.join(x for x in block if not x.lower().startswith('fax'))
        phone = re.search(r'(?:\+44 ?\(?0?\)? ?|0)20[ \d]{8,11}\d', text)
        site = re.search(r'(?:https?://|www\.)[^\s/]+\.[a-z]{2,}[^\s]*', text, re.I)
        out.append([country, kind, office_of(title) if kind == 'ambassade' else '', re.sub(r'\s+', ' ', address).strip(' ,'), ''.join(postcode.groups()),
                    format_phone(phone.group()) if phone else '', site.group().rstrip('.,;') if site else '', closed])
    # Plusieurs services d'un même pays à la même adresse : un seul point
    seen, unique = set(), []
    for m in out:
        if (m[0], m[4]) not in seen:
            seen.add((m[0], m[4]))
            unique.append(m)
    return unique


def hospitals():
    """Un point par code postal : l'hôpital principal, avec les autres établissements du site."""
    rows = list(csv.reader(io.StringIO(CQC.read_text(encoding='utf-8-sig'))))
    start = next(i for i, r in enumerate(rows) if r and r[0] == 'Name')
    sites = defaultdict(list)
    for r in (dict(zip(rows[start], x)) for x in rows[start + 1:]):
        types, name = r['Service types'].split('|'), r['Name'].strip().replace('’', "'")
        mental = 'Hospitals - Mental health/capacity' in types
        if r['Region'] != 'London' or not ('Hospital' in types or mental) or NOT_SITE.search(name):
            continue
        nhs = bool(re.search(r'\bNHS\b', r['Provider name']))
        if 'Hospital' in types and HOSPITAL_NAME.search(name):
            kind = 'urgences' if nhs and name in AE else 'hopital' if nhs else 'prive'
            if nhs and 'Mental' in r['Provider name'] or r['Provider name'].startswith('West London NHS'):
                kind = 'hopital' if name == 'Clayponds Hospital' else 'psychiatrie'  # Clayponds : réadaptation
        elif mental and name != 'Clayponds Hospital':
            kind = 'psychiatrie'
        else:
            continue
        name = re.sub(r'^HCA Healthcare UK ', '', name)
        sites[r['Postcode'].replace(' ', '').upper()].append((KINDS.index(kind), name, kind, r))
    out = []
    for pc, group in sites.items():
        group.sort(key=lambda g: (g[0], -len(g[3]['Service types'])))
        _, name, kind, r = group[0]
        others = sorted({g[1] for g in group[1:]} - {name})
        out.append([kind, name, ', '.join(dict.fromkeys(x.strip() for x in r['Address'].split(','))) + f", {r['Postcode']}", pc,
                    format_phone(r['Phone number']), r["Service's website (if available)"], r['Provider name'], others, r['CQC Location ID (for office use only)']])
    missing = {re.sub('^HCA Healthcare UK ', '', a) for a in AE} - {h[1] for h in out if h[0] == 'urgences'}
    if missing:
        raise SystemExit(f'Urgences absentes de l’annuaire de la CQC (nom changé ?) : {sorted(missing)}')
    return out


def read_osm():
    """Positions d'OpenStreetMap : représentations par code pays, hôpitaux par nom."""
    dip, hosp = defaultdict(list), []
    for o in osmium.FileProcessor(str(PBF)).with_areas().with_filter(osmium.filter.KeyFilter('office', 'amenity', 'healthcare')):
        t = o.tags
        embassy, hospital = t.get('office') == 'diplomatic' or t.get('amenity') == 'embassy', t.get('amenity') == 'hospital'
        if not embassy and not hospital:
            continue
        if o.is_node():
            at = (o.lon, o.lat)
        elif o.is_area():
            ring = next(iter(o.outer_rings()), None)
            if ring is None:
                continue
            xs, ys = [n.lon for n in ring], [n.lat for n in ring]
            at = ((min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2)
        else:
            continue
        if embassy and t.get('country') and t.get('embassy') not in ('residence', 'branch_embassy'):
            dip[t['country']].append((at, 'consulat' if t.get('diplomatic') == 'consulate' else 'ambassade'))
        elif hospital and t.get('name'):
            hosp.append((at, words(t['name'])))
    return dip, hosp


def words(name):
    return set(ascii_key(name).split()) - {'the', 'hospital', 'hospitals', 'and', 'of', 'university', 'general', 'centre', 'clinic', 'for', 'london', 'nhs', 'street'}


def metres(a, b):
    return (((a[0] - b[0]) * 69_400) ** 2 + ((a[1] - b[1]) * 111_200) ** 2) ** 0.5


def main(refresh=True):
    if refresh or not LIST.exists() or not CQC.exists():
        fetch()
    if not PBF.exists():
        fetch_pbf()
    codes = postcodes()
    dip, hosp = read_osm()
    points, source, lost, taken = [], Counter(), [], set()
    for country, kind, office, address, pc, phone, site, closed in missions():
        centre = codes.get(pc)
        if not centre:  # code postal trop récent : centre de son secteur (« W1J 5 »)
            sector = [c for code, c in codes.items() if code.startswith(pc[:-2]) and len(code) == len(pc)]
            if not sector:
                lost.append((country, address))
                continue
            centre = (sum(c[0] for c in sector) / len(sector), sum(c[1] for c in sector) / len(sector))
        near = sorted((k != kind, metres(centre, at), at) for at, k in dip[country] if metres(centre, at) < 350 and at not in taken)
        at = near[0][2] if near else centre
        while at in taken:  # deux pays au même code postal : points côte à côte
            at = (at[0] + 0.0002, at[1])
        taken.add(at)
        source['osm' if near else 'code postal'] += 1
        points.append([*at, KINDS.index(kind), country, address, phone, site, closed, '', '', '', office])
    for kind, name, address, pc, phone, site, provider, others, ref in hospitals():
        # Même nom à moins de 3 km (code postal parfois mal situé), sinon nom proche à moins de 350 m
        centre, w = codes.get(pc), words(name)
        same = [at for at, x in hosp if x == w and at not in taken and (not centre or metres(centre, at) < 3000)]
        close = sorted((-len(w & x) / len(w | x), at) for at, x in hosp if centre and w & x and at not in taken and metres(centre, at) < 350)
        if same and (centre or len(same) == 1):
            at, found = min(same, key=lambda q: metres(centre or q, q)), True
        elif close and close[0][0] <= -0.4:
            at, found = close[0][1], True
        elif centre:
            at, found = centre, False
        else:
            lost.append((name, address))
            continue
        taken.add(at)
        source['osm' if found else 'code postal'] += 1
        points.append([*at, KINDS.index(kind), name, address, phone, site, 0, provider, ' ; '.join(others), ref, ''])
    sites = reachable(sorted({p[6] for p in points if p[6]}))
    print('sites introuvables :', sorted({p[6] for p in points if p[6]} - sites))
    for p in points:
        p[6] = '' if p[6] not in sites else p[6] if '//' in p[6] else f'https://{p[6]}'
    located = Zones().locate([p[0] for p in points], [p[1] for p in points])
    print(Counter(KINDS[p[2]] for p in points), dict(source), 'hors de Londres ou code postal inconnu :', lost)
    write_points(PROCESSED / 'lieux_utiles.json', [[round(p[0], 5), round(p[1], 5), *p[2:], *z] for p, z in zip(points, located) if z[0]],
                 ['lon', 'lat', 'genre', 'nom', 'adresse', 'telephone', 'site', 'ferme', 'exploitant', 'autres', 'ref', 'intitule'],
                 'FCDO London Diplomatic List et CQC (OGL v3), OpenStreetMap (ODbL)', genres=KINDS)


if __name__ == '__main__':
    main(refresh='--cache' not in sys.argv)
