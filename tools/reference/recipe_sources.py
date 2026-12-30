"""Which crafted items can no player make? Compares our catalogue with AllTheThings' list for Forever.

    git clone --depth 1 https://github.com/ATTWoWAddon/AllTheThings <folder>
    python3 -I tools/reference/recipe_sources.py <wowsims checkout> [<AllTheThings folder>]

AllTheThings writes recipes without a known source inside a comment block (UNKNOWN / UNSURE / UNRELEASED).
KEEP: listed as unknown there, but players in Warcraft Logs wear them (or their sister items).
"""
import collections, glob, json, os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
KEEP = {250556, 250557, 250558, 250559, 250560}  # Officer's, Sentinel's, Warder's, Prefect's and Justicar's Belt
wowsims = sys.argv[1]
att = sys.argv[2] if len(sys.argv) > 2 else '/home/user/attwowaddon/allthethings'

page = open(os.path.join(ROOT, 'index.html'), encoding='utf8').read()
hidden = {int(x) for l in re.search(r'UNAVAILABLE_ITEM_IDS = new Set\(\[(.*?)\]\)', page, re.S)[1].split('\n') for x in re.findall(r'\d+', l.split('//')[0])}
items = {i['id']: i for v in json.load(open(os.path.join(ROOT, 'catalog_full.json'), encoding='utf8')).values() for i in v}
spells = collections.defaultdict(set)
for i in json.load(open(os.path.join(wowsims, 'assets/database/db.json'), encoding='utf8'))['items']:
    for s in i.get('sources', []):
        if 'crafted' in s: spells[i['id']].add(s['crafted']['spellId'])

known, unknown = set(), {}
files = glob.glob(att + '/.contrib/.db/forever/profession db/*.lua')
if not files: sys.exit(f'No AllTheThings data for Forever in {att}')
elsewhere = set()  # items with a place of their own, such as a world drop
for f in glob.glob(att + '/.contrib/.db/forever/**/*.lua', recursive=True):
    if f in files or 'crafted items' in f or '00 - ' in f: continue
    elsewhere |= {int(x) for x in re.findall(r'\bi\((\d+)', open(f, encoding='utf8', errors='replace').read())}
for f in files:
    comment, why = False, 'unknown'
    for line in open(f, encoding='utf8'):
        m = re.match(r'\s*-+\s*(UNKNOWN|UNSURE|UNRELEASED)', line, re.I)
        if m: why = m[1].lower()
        if '--[[' in line: comment = True
        m = re.match(r'\s*(?:i\(\d+\s*,\s*|r\((?:\d+\s*,\s*)?)(\d+)', line)
        if m and comment: unknown[int(m[1])] = why
        elif m: known.add(int(m[1]))
        if ']]' in line: comment = False

bad = {}
for id, i in items.items():
    if not spells[id] or not any(o['cat'] == 'crafted' for o in i.get('obtainSources') or []): continue
    if spells[id] & known or id in elsewhere or id in KEEP: continue
    bad[id] = next((unknown[s] for s in spells[id] if s in unknown), 'not listed')
for id in sorted(set(bad) - hidden): print('HIDE', id, items[id]['name'], '-', bad[id])
for id in sorted(h for h in hidden if h in items and spells[h] and h not in bad): print('BRING BACK', id, items[id]['name'])
print(f'{len(bad)} crafted items without a source, {len(set(bad) & hidden)} of them hidden')
