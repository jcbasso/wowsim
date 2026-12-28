#!/usr/bin/env python3
"""Has wowsims changed anything this site's reference numbers rest on?

  tools/reference/compare_versions.py <setup.sh folder> [--old <commit>] [--new <commit>]

Plays every saved request, item swap and levelling character in the pinned version (setup.sh) and the newest one with the
same random numbers, plays again whatever is not identical with ten times the fights, and lists what differs beyond the
noise. Also lists changed items of the site's catalogue and changed evidence notes. About 3 minutes.
Exit code: 0 nothing differs, 3 something does, anything else: the check itself failed."""
import argparse, collections, glob, json, os, re, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__)); SITE = os.path.abspath(HERE + '/../..')
ap = argparse.ArgumentParser(); ap.add_argument('folder'); ap.add_argument('--old'); ap.add_argument('--new'); ap.add_argument('--fights', type=int, default=300)
A = ap.parse_args(); ROOT = os.path.abspath(A.folder); git = lambda *a: subprocess.run(['git', '-C', ROOT + '/forever', *a], check=True, text=True, capture_output=True).stdout.strip()
load = lambda f: json.load(open(f, encoding='utf8'))

git('fetch', '-q', 'origin', 'HEAD')
new = git('rev-parse', A.new or 'FETCH_HEAD'); old = git('rev-parse', A.old or re.search(r'^PINNED=(\w+)', open(HERE + '/setup.sh').read(), re.M)[1])
print(f'pinned {old[:9]} ({git("log", "-1", "--format=%cs", old)}), newest {new[:9]} ({git("log", "-1", "--format=%cs", new)})')
if old == new: print('NOTHING NEW'); sys.exit(0)
V = {}
for sha in (old, new):
    r = subprocess.run([HERE + '/build_version.sh', ROOT, sha], text=True, capture_output=True)
    if r.returncode: sys.exit(f'{sha[:9]} does not build:\n{r.stderr[-3000:]}')
    V[sha] = r.stdout.strip().splitlines()[-1]

SLOT = ['head', 'neck', 'shoulders', 'back', 'chest', 'wrist', 'hands', 'waist', 'legs', 'feet', 'ring1', 'ring2', 'trinket1', 'trinket2', 'mainhand', 'offhand', 'relic']
reqs = sorted(os.path.basename(f)[:-5] for f in glob.glob(HERE + '/requests/*.json')); jobs = [dict(id=q, req=q, detail=True) for q in reqs]
for name, g in load(SITE + '/tests/upstream_gear.json').items():
    q = name.lower().replace(' ', '_')
    for s, i, _ in g['swaps']: jobs.append(dict(id=f'{q} {s} {i}', req=q + '_buffed', items={str(SLOT.index(s)): [i, 0]}, detail=True))

def play(sha, jobs, fights):
    p = subprocess.run([V[sha] + '/bin/batchsim', HERE + '/requests', str(fights)], input='\n'.join(json.dumps(dict(j, iters=fights)) for j in jobs) + '\n', text=True, capture_output=True, cwd=V[sha])
    if p.returncode: sys.exit(f'{sha[:9]} cannot play the requests:\n{p.stderr[-3000:]}')
    return {d['id']: d for d in map(json.loads, p.stdout.splitlines())}
KEYS = ('dps', 'tps', 'dtps', 'hps')
def values(d): # what a saved number can rest on: totals, and healing per heal
    v = {k: d[k] for k in KEYS if d.get(k)}
    v.update({f'{" ".join(a.split())} heal': x['heal'] for a, x in (d.get('actions') or {}).items() if x.get('heal')}); return v
def differing(a, b, limit):
    out = {}
    for i in a:
        if i not in b or bool(a[i].get('error')) != bool(b[i].get('error')): out[i] = 'error: ' + str((b.get(i) or {}).get('error', 'missing'))[:200]; continue
        x, y = values(a[i]), values(b[i]); d = [f'{k} {x.get(k, 0):.1f} -> {y.get(k, 0):.1f}' for k in sorted(set(x) | set(y)) if abs(y.get(k, 0) - x.get(k, 0)) > limit(a[i], x.get(k, 0))]
        if d: out[i] = ', '.join(d[:6])
    return out

exact = lambda d, v: 1e-6 * max(1, abs(v))
o, n = play(old, jobs, A.fights), play(new, jobs, A.fights); first = differing(o, n, exact); found = {}
if first:
    again = [j for j in jobs if j['id'] in first]; f = A.fights * 10
    found = differing(play(old, again, f), play(new, again, f), lambda d, v: max(0.004 * abs(v), 4.5 * d.get('sd', 0) / f ** .5 if v == d.get('dps') else 0.01 * abs(v)))
print(f'level 60: {len(jobs)} cases, {len(jobs) - len(first)} identical, {len(found)} differ beyond the noise')
for i, d in found.items(): print(f'  {i}: {d}')

# Levelling characters
C = load(SITE + '/tests/upstream_levels.json')
js = "import('%s/tests/engine.mjs').then(m => { const e = m.loadEngine(), o = {}; for (const c of %s) o[c.join('|')] = e.classBaseStats(...c); console.log(JSON.stringify(o)); process.exit(0) })" % (SITE, json.dumps(sorted({(c['characterClass'], c['race'], c['level']) for c in C})))
base = json.loads(subprocess.run(['node', '--input-type=module', '-e', js], check=True, text=True, capture_output=True).stdout)
for c in C: c['base'] = base[f"{c['characterClass']}|{c['race']}|{c['level']}"]
os.environ['WOWSIM_REF'] = ROOT; sys.path.insert(0, HERE + '/levels'); sys.dont_write_bytecode = True
from lvrun import run
total, same, low = 0, 0, {}
for L in sorted({c['level'] for c in C}):
    extra = {}
    for c in C:
        if c['level'] == L: q = c['name'].lower().replace(' ', '_') + f'_{L}'; extra[q] = [dict(id=f'{q} {s} {i}', items={str(SLOT.index(s)): [i, 0]}) for s, i, _ in c['swaps']]
    a, b = [run(C, L, 200, extra=extra, dir='compare_' + os.path.basename(V[s]), root=os.path.basename(V[s]) + '-levels', detail=False) for s in (old, new)]
    d = differing(a, b, exact); total += len(a); same += len(a) - len(d)
    for i, t in d.items():
        noise = 4.5 * a[i].get('sd', 0) / 200 ** .5
        if t.startswith('error') or abs(a[i]['dps'] - b[i]['dps']) > max(noise, .01 * a[i]['dps']): low[i] = t
print(f'levels 22-52: {total} cases, {same} identical, {len(low)} differ beyond the noise')
for i, d in low.items(): print(f'  {i}: {d}')

# Items of the catalogue, and what else the site reads from wowsims
db = lambda s: {i['id']: i for i in json.loads(git('show', f'{s}:assets/database/db.json'))['items']}
ours = {i['id'] for r in load(SITE + '/catalog_full.json').values() for i in r}; x, y = db(old), db(new); skip = {'sources', 'icon', 'expansion', 'phase'}
items = {i: {k: (x[i].get(k), y[i].get(k)) for k in set(x[i]) | set(y[i]) if k not in skip and x[i].get(k) != y[i].get(k)} for i in ours & set(x) & set(y)}; items = {i: d for i, d in items.items() if d}
gone = sorted((ours & set(x)) - set(y)); added = sorted(set(y) - set(x) - ours)
print(f'items: {len(items)} of the catalogue changed, {len(gone)} gone, {len(added)} new in wowsims')
for i, d in list(items.items())[:60]: print(f'  {i} {y[i]["name"]}: {str(d)[:200]}')
for i in gone[:40]: print(f'  gone: {i} {x[i]["name"]}')
for i in added[:40]: print(f'  new: {i} {y[i]["name"]}')
notes = [l for l in git('diff', '--name-status', old, new, '--', 'docs/evidence').splitlines() if l]
print(f'evidence notes: {len(notes)} changed'); [print('  ' + l.replace('\t', ' ').replace('docs/evidence/', '')) for l in notes[:60]]
rules = collections.Counter('/'.join(f.split('/')[:3]) for f in git('diff', '--name-only', old, new, '--', 'sim').splitlines() if f.endswith('.go') and not f.endswith('_test.go'))
print('simulator code changed in: ' + (', '.join(f'{k} ({v})' for k, v in rules.most_common(20)) or 'nothing'))
differs = bool(found or low or items or gone or added)
print('SOMETHING DIFFERS' if differs else 'SAME RESULTS'); sys.exit(3 if differs else 0)
