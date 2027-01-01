#!/usr/bin/env python3
"""Ambassades, hauts-commissariats, consulats et hôpitaux du Grand Londres : couche de la carte et recherche par nom.

Sources officielles :
- Foreign, Commonwealth & Development Office (FCDO), London Diplomatic List (OGL v3, mensuelle) : siège et services consulaires de chaque pays.
  Ni noms de diplomates, ni bureaux de défense, de police ou de commerce. Consuls honoraires écartés : souvent l'adresse privée d'un particulier.
- Care Quality Commission (CQC), annuaire des lieux de soins (OGL v3, hebdomadaire) : hôpitaux inspectés, publics et privés.
Positions : OpenStreetMap (ODbL) quand le lieu y est à moins de 350 m du code postal officiel, sinon centre du code postal (Code-Point Open).
Services d'urgences (A&E) : NHS England, activité mensuelle par site (ECDS Supplementary Analysis, OGL v3). Un hôpital a des urgences générales s'il
déclare au moins 100 passages de type 1 ou 2 dans l'un des deux derniers mois définitifs. Tout changement est signalé (common.alert).

Sortie : data/processed/lieux_utiles.json
"""
import csv
import io
import json
import re
import socket
import subprocess
import sys
import time
import unicodedata
import urllib.parse
import xml.etree.ElementTree as ET
import zipfile
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime

import osmium
from openpyxl import load_workbook

from build_commerces import PBF, fetch_pbf
from common import PROCESSED, RAW, UA, alert, curl, get_json
from lieux import Zones, postcodes, write_points

FCDO_API = 'https://www.gov.uk/api/content/government/publications/foreign-embassies-in-the-uk'
CQC_PAGE = 'https://www.cqc.org.uk/about-us/transparency/using-cqc-data'
LIST, CQC = RAW / 'fcdo/londres.odt', RAW / 'cqc/annuaire.csv'
ECDS = [RAW / 'nhs/urgences_1.xlsx', RAW / 'nhs/urgences_2.xlsx']  # les deux derniers mois définitifs
OUT = PROCESSED / 'lieux_utiles.json'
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

# Services d'urgences : code NHS du site -> nom dans l'annuaire de la CQC. La liste vient du fichier mensuel de NHS England ;
# cette table ne sert qu'à relier les deux registres. Un site nouveau est relié par son nom et signalé.
AE_SITES = {'RF4DG': 'King George Hospital', 'RF4QH': "Queen's Hospital", 'R1HNH': 'Newham University Hospital', 'R1H12': 'The Royal London Hospital',
            'R1HKH': 'Whipps Cross University Hospital', 'RQM01': 'Chelsea and Westminster Hospital', 'RQM91': 'West Middlesex University Hospital',
            'RJ611': 'Croydon University Hospital', 'RVR05': "St Helier Hospital and Queen Mary's Hospital for Children", 'RJ122': "St Thomas' Hospital",
            'RQXM1': 'Homerton University Hospital', 'RYJ02': 'Charing Cross Hospital', 'RYJ01': "St Mary's Hospital", 'RJZ01': "King's College Hospital",
            'RJZ30': 'Princess Royal University Hospital', 'RAX01': 'Kingston Hospital', 'RJ231': 'Queen Elizabeth Hospital', 'RJ224': 'University Hospital Lewisham',
            'R1K04': 'Ealing Hospital', 'R1K01': 'Northwick Park Hospital', 'RAL26': 'Barnet General Hospital', 'RAL27': 'North Middlesex University Hospital',
            'RAL01': 'The Royal Free Hospital', 'RJ701': "St George's Hospital (Tooting)", 'RAS01': 'The Hillingdon Hospital',
            'RRV03': 'University College Hospital & Elizabeth Garrett Anderson Wing', 'RKEQ4': 'The Whittington Hospital'}
# Hors de Londres (organismes londoniens ou présents à Londres), et urgences d'une seule spécialité : les yeux
AE_OTHER = {'RN707': 'Darent Valley', 'RWH01': 'Lister, Stevenage', 'RVR50': 'Epsom', 'RYJ07': 'Western Eye', 'RP601': 'Moorfields', 'RP641': 'Moorfields, enfants'}
ECDS_PAGES = 'https://www.england.nhs.uk/statistics/wp-json/wp/v2/pages'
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
    for path in ECDS:
        path.unlink(missing_ok=True)
    try:
        for url, path in zip(ecds_links(), ECDS):
            curl(url, path)
    except Exception as error:  # signalé à la lecture
        print('NHS England :', repr(error))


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


# Sites des représentations, relevés un par un le 1er janvier 2027 : la liste du FCDO n'en donne pas toujours, ou donne des adresses mortes ou reprises
# par des sites de jeux. Pays, ambassade, consulat (« = » : même site). « - » : pas de site sûr. Passe avant la liste du FCDO.
MISSION_SITES = {code: {'ambassade': main, 'consulat': main if other == ['='] else ''.join(other)} for code, main, *other in map(str.split, '''
AE https://www.mofa.gov.ae/en/missions/london =
AM https://uk.mfa.am/en
AO https://reinounido.mirex.gov.ao/ https://consuladogeralangola-uk.org/
AR https://eruni.cancilleria.gob.ar/ https://clond.cancilleria.gob.ar/
AZ https://london.mfa.gov.az/en =
BA http://www.bhembassy.co.uk
BB https://www.foreign.gov.bb/embassies-high-commissions-and-permanent-missions/
BE https://unitedkingdom.diplomatie.belgium.be/en
BG https://www.mfa.bg/en/embassies/uk
BH https://www.mofa.gov.bh/london/en/home/
BI https://burundiembassy.co.uk
BN https://www.mfa.gov.bn/uk-london/SitePages/Home.aspx
BO https://embajadas.cancilleria.gob.bo/londres/
CA https://www.international.gc.ca/country-pays/united_kingdom-royaume_uni/london-londres.aspx?lang=eng
CD https://www.ambardc.london =
CI https://royaumeuni.diplomatie.gouv.ci/
CL https://www.chile.gob.cl/reino-unido/en/
CN https://gb.china-embassy.gov.cn/eng/ =
CR https://www.costaricanembassy.co.uk
CU https://misiones.cubaminrex.cu/en/united-kingdom
DE https://uk.diplo.de/uk-en
DK https://um.dk/storbritannien/en
DZ https://emblondon.mfa.gov.dz/ https://cglondon.mfa.gov.dz/
EC https://www.cancilleria.gob.ec/reinounido/
EE https://london.mfa.ee/
EG - https://egyptconsulate.co.uk
ES https://www.exteriores.gob.es/Embajadas/londres/en https://www.exteriores.gob.es/Consulados/londres/en
ET https://ethioembassy.org.uk
FI https://finlandabroad.fi/web/gbr/mission
FJ http://www.fijihighcommission.org.uk
FR https://uk.diplomatie.gouv.fr/en =
GE https://uk.mfa.gov.ge
GM https://gambiahc.org.uk/
GN https://gb.ambaguinee.org
GT https://www.minex.gob.gt/detalle_sede/57
GY https://londonhc.mission.gov.gy
HN https://hondurasembassyuk.com
HT https://ambroyaumeuni.gouv.ht
HU https://london.mfa.gov.hu/
IL https://embassies.gov.il/uk/en
IQ https://mofa.gov.iq/london/ =
IR https://london.mfa.ir =
IT https://amblondra.esteri.it/en/ https://conslondra.esteri.it/en/
JM http://www.jhcuk.org
JO http://www.jordanembassy.org.uk
KG https://egov.kg/en/subordinate/embassy-uk
KH https://www.cambodiaembassyuk.org
KW https://kuwait-embassy.org.uk
KZ https://www.gov.kz/memleket/entities/mfa-london?lang=en
LB https://www.lebanon-embassy.org =
LC https://stluciahcuk.org
LK https://www.hc-london.gov.lk/en
LR http://embassyofliberia.org.uk
LU https://londres.mae.lu/en.html
LV https://www.uk.mfa.gov.lv/en =
LY https://embassies.foreign.gov.ly/embgb/ =
MA https://uk.diplomatie.ma/en https://www.consulat.ma/tfng/consulate-general-london
MD https://regatulunit.mfa.gov.md
ME https://www.gov.me/en/embassy-london
MG https://www.mdg-london.org/
MM https://londonmyanmarembassy.com
MU https://mauritius-london.govmu.org
MV https://mdvmission.gov.mv/uk
MX https://embamex.sre.gob.mx/reinounido/
MY https://www.kln.gov.my/web/gbr_london/home
NA https://www.namibiahc.org.uk
NG https://www.nigeriahc.org.uk =
NL https://www.netherlandsworldwide.nl/contact/embassies-consulates-general/united-kingdom/embassy-london
NO https://www.norway.no/en/uk/
NP https://uk.nepalembassy.gov.np
NZ https://www.mfat.govt.nz/uk
OM https://www.fm.gov.om/en/missions/om-gb-london-em/
PA https://mire.gob.pa/reino-unido/
PE https://www.gob.pe/embajada-del-peru-en-reino-unido https://www.gob.pe/consulado-del-peru-en-londres
PG https://www.dfa.gov.pg/kundu-london/
PL https://www.gov.pl/web/unitedkingdom =
PS https://uk.mfae.gov.ps/
PT https://londres.embaixadaportugal.mne.gov.pt/en/ https://londres.consuladoportugal.mne.gov.pt/en/
QA https://london.embassy.qa/en/
RO https://londra.mae.ro/en/node/397 https://cglondra.mae.ro/
RS https://london.mfa.gov.rs
RU https://london.mid.ru/en/ =
SA https://www.saudiembassy.org.uk/ =
SC https://mfa.gov.sc/seychelles-representation-abroad-diplomatic-missions-united-kingdom-northern-ireland/
SE https://www.swedenabroad.se/en/embassies/united-kingdom-london/
SI https://www.gov.si/en/representations/embassy-london/
SN https://www.senegal-embassy.uk =
SZ https://eswatinihighcommissionlondon.org.uk
TG https://togohclondon.org
TH https://london.thaiembassy.org/en/index
TM https://uk.tmembassy.gov.tm/en
TN https://consular.website/welcome
TO https://tongahighcom.co.uk
TR https://londra-be.mfa.gov.tr https://london-cg.mfa.gov.tr/Mission
UA https://uk.mfa.gov.ua/en =
UG https://london.mofa.go.ug
UY https://mapaconsular.mrree.gub.uy/index.php?option=com_zoo&task=item&item_id=250
VE https://reinounido.embajada.gob.ve https://www.consuladovenuk.com
XK https://ambasadat.net/mbreteria-e-bashkuar/
YE https://yemenembassy.co.uk/
ZA https://dirco.gov.za/uk/
ZM -
'''.strip().splitlines())}


def mission_site(country, kind, listed):
    """Site relevé, sinon celui de la liste du FCDO."""
    site = MISSION_SITES.get(country, {}).get(kind) or listed
    return '' if site == '-' else site


GAMBLING = re.compile(r'casino|betting|bookmaker|gambl|gamstop|togel|\bslots?\b|nhà cái|poker', re.I)


def hijacked(url):
    """Nom de domaine abandonné puis repris par un site de jeux : titre explicite, ou renvoi vers un autre domaine dont la page en parle.
    Un site qui ne répond pas ou refuse les programmes n'est pas jugé."""
    run = subprocess.run(['curl', '-sL', '-m', '12', '--max-filesize', '3000000', '-A', UA, '-w', '\n%{url_effective}', url], capture_output=True)
    body, _, final = run.stdout.decode('utf-8', 'replace').rpartition('\n')
    title = re.search(r'<title[^>]*>(.*?)</title>', body, re.S | re.I)
    host = lambda u: (urllib.parse.urlsplit(u).hostname or '').removeprefix('www.')
    return bool(title and GAMBLING.search(title.group(1)) or host(final) != host(url) and len(GAMBLING.findall(body)) > 4)


def reachable(urls):
    """Sites dont le nom de domaine existe (la CQC en publie de mal orthographiés)."""
    def ok(url):
        for wait in (0, 2, 4):  # une panne passagère ne doit pas faire perdre un lien
            time.sleep(wait)
            try:
                socket.getaddrinfo(urllib.parse.urlsplit(url if '//' in url else f'//{url}').hostname, 443)
                return True
            except (OSError, UnicodeError):
                pass
        return False
    with ThreadPoolExecutor(16) as pool:
        urls = [u for u, good in zip(urls, pool.map(ok, urls)) if good]
        taken = {u for u, bad in zip(urls, pool.map(lambda u: hijacked(u if '//' in u else f'https://{u}'), urls)) if bad}
    if taken:
        alert(f'Liens retirés, domaine repris par un site de jeux : {sorted(taken)}')
    return set(urls) - taken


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


def ecds_links():
    """Fichiers d'activité définitifs, du plus récent au plus ancien : page de l'exercice en cours (avril à mars), puis du précédent."""
    today = date.today()
    first = today.year - (today.month < 4)
    links = []
    for year in (first, first - 1):
        pages = get_json(ECDS_PAGES, params={'slug': f'ae-attendances-and-emergency-admissions-{year}-{(year + 1) % 100:02d}', '_fields': 'content'})
        for page in pages:
            links += re.findall(r'href="([^"]+/ECDS_Activity_Final[^"]+\.xlsx)"', page['content']['rendered'])
    return list(dict.fromkeys(links))


def read_ecds(path):
    """(mois, {code du site: (organisme, nom)} avec passages de type 1 ou 2, organismes présents)."""
    rows = [r for r in load_workbook(path, read_only=True)['Summary'].iter_rows(values_only=True)]
    month = next(c for r in rows for c in r if str(c).startswith('Period:')).split(':')[1].strip()
    head = next(r for r in rows if 'Organisation Code' in r)
    parent, name, code, visits = (head.index(x) for x in ('Parent Organisation', 'Organisation', 'Organisation Code', 'Type 1 & 2 Attendances'))
    sites = {r[code]: (r[parent], r[name]) for r in rows if r[code] and r[name] != 'Total' and isinstance(r[visits], (int, float))}
    if len(sites) < 150:
        raise ValueError(f'{path.name} : {len(sites)} sites seulement, format changé ?')
    return datetime.strptime(month, '%B %Y').strftime('%Y-%m'), sites, {ascii_key(r[parent]) for r in rows if r[parent]}


def emergency_names(directory):
    """Noms CQC des hôpitaux londoniens avec urgences générales, et mois du dernier fichier."""
    months = [read_ecds(path) for path in ECDS]
    active = {code: site for _, sites, _ in reversed(months) for code, site in sites.items()}
    names = {name for code, name in AE_SITES.items() if code in active}
    providers = defaultdict(set)
    for r in directory:
        if r['Region'] == 'London' and 'Hospital' in r['Service types'].split('|'):
            providers[ascii_key(r['Provider name'])].add(r['Name'].strip().replace('’', "'"))
    for code, name in AE_SITES.items():
        # Organisme absent d'un des fichiers : lacune de la source, pas une fermeture
        owner = next((p for p, known in providers.items() if name in known), None)
        if code not in active and not all(owner in present for _, _, present in months):
            names.add(name)
            alert(f'Urgences de {name} : organisme absent du fichier de NHS England, ancien statut gardé')
    for code, (owner, name) in active.items():
        if code in AE_SITES or code in AE_OTHER or ascii_key(owner) not in providers:
            continue
        close = sorted((-len(words(name) & words(x)) / len(words(name) | words(x)), x) for x in providers[ascii_key(owner)] if words(name) & words(x))
        if close:
            names.add(close[0][1])
        alert(f'Nouveau site d’urgences {code} ({name}, {owner}) : ' + (f'relié à « {close[0][1]} », à vérifier puis à ajouter à AE_SITES' if close else 'non relié, à ajouter à AE_SITES ou AE_OTHER'))
    return names, months[0][0]


def published():
    """Noms des hôpitaux avec urgences et mois de la source dans le fichier déjà publié."""
    if not OUT.exists():
        return set(), ''
    data = json.loads(OUT.read_text(encoding='utf-8'))
    name = data['champs'].index('nom')
    return {p[name] for p in data['points'] if data['genres'][p[2]] == 'urgences'}, data.get('urgences', '')


def hospitals():
    """Un point par code postal : l'hôpital principal, avec les autres établissements du site."""
    rows = list(csv.reader(io.StringIO(CQC.read_text(encoding='utf-8-sig'))))
    start = next(i for i, r in enumerate(rows) if r and r[0] == 'Name')
    directory = [dict(zip(rows[start], x)) for x in rows[start + 1:]]
    before, month = published()
    try:
        emergencies, month = emergency_names(directory)
    except Exception as error:  # source illisible : statuts déjà publiés gardés, le reste du fichier est mis à jour
        if not before:
            raise
        emergencies = before
        alert(f'Urgences : fichier de NHS England illisible, anciens statuts gardés ({error!r})')
    sites = defaultdict(list)
    for r in directory:
        types, name = r['Service types'].split('|'), r['Name'].strip().replace('’', "'")
        mental = 'Hospitals - Mental health/capacity' in types
        if r['Region'] != 'London' or not ('Hospital' in types or mental) or NOT_SITE.search(name):
            continue
        nhs = bool(re.search(r'\bNHS\b', r['Provider name']))
        if 'Hospital' in types and HOSPITAL_NAME.search(name):
            kind = 'urgences' if nhs and name in emergencies else 'hopital' if nhs else 'prive'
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
    after = {h[1] for h in out if h[0] == 'urgences'}
    if emergencies - after:
        alert(f'Urgences sans hôpital de ce nom dans l’annuaire de la CQC : {sorted(emergencies - after)}')
    if len(after) < 20:
        raise SystemExit(f'{len(after)} hôpitaux avec urgences seulement')
    if before and before != after:
        alert(f'Liste des urgences modifiée · ajoutés : {sorted(after - before)} · retirés : {sorted(before - after)}')
    return out, month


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
        site = mission_site(country, kind, site)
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
    rows, month = hospitals()
    for kind, name, address, pc, phone, site, provider, others, ref in rows:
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
    write_points(OUT, [[round(p[0], 5), round(p[1], 5), *p[2:], *z] for p, z in zip(points, located) if z[0]],
                 ['lon', 'lat', 'genre', 'nom', 'adresse', 'telephone', 'site', 'ferme', 'exploitant', 'autres', 'ref', 'intitule'],
                 'FCDO London Diplomatic List, CQC et NHS England (OGL v3), OpenStreetMap (ODbL)', genres=KINDS, urgences=month)


if __name__ == '__main__':
    main(refresh='--cache' not in sys.argv)
