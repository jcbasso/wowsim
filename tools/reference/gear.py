#!/usr/bin/env python3
"""Measures the item swaps of tests/upstream_gear.json in wowsims again, over five fight lengths.

  tools/reference/gear.py <built wowsims copy> [--lengths 180] [--fights 700] [--only 'Fire Mage'] [--save]

At one fixed length a swap is worth more or less depending on whether one more cast fits (a Shadow Priest's belt: 0.6% at
195 s, 2.3% at 180 s), so the average over several lengths is what counts. Without --save it only lists the changes."""
import argparse, json, os, re, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__)); FILE = os.path.abspath(HERE + '/../../tests/upstream_gear.json')
ap = argparse.ArgumentParser(); ap.add_argument('folder'); ap.add_argument('--lengths', default='150,165,180,195,210'); ap.add_argument('--fights', type=int, default=700); ap.add_argument('--only', action='append'); ap.add_argument('--save', action='store_true')
A = ap.parse_args(); lengths = [int(x) for x in A.lengths.split(',')]
SLOT = ['head', 'neck', 'shoulders', 'back', 'chest', 'wrist', 'hands', 'waist', 'legs', 'feet', 'ring1', 'ring2', 'trinket1', 'trinket2', 'mainhand', 'offhand', 'relic']
import tempfile
with tempfile.TemporaryDirectory() as tmp:
    ref, jobs = json.load(open(FILE)), []
    for name, g in ref.items():
        if A.only and name not in A.only: continue
        q = name.lower().replace(' ', '_'); r = json.load(open(f'{HERE}/requests/{q}.json')); worn = r['raid']['parties'][0]['players'][0]['equipment']['items']
        for d in lengths:
            r['encounter']['duration'] = d; json.dump(r, open(f'{tmp}/{q}_{d}.json', 'w')); jobs.append(dict(id=f'{q}|{d}|base', req=f'{q}_{d}', iters=A.fights * 3))
            for s, i, _ in g['swaps']:
                n = SLOT.index(s); jobs.append(dict(id=f'{q}|{d}|{s}|{i}', req=f'{q}_{d}', items={str(n): [i, (worn[n] if n < len(worn) else {}).get('enchant', 0)]}))
    p = subprocess.run([os.path.abspath(A.folder) + '/bin/batchsim', tmp, str(A.fights)], input='\n'.join(map(json.dumps, jobs)) + '\n', text=True, capture_output=True, cwd=A.folder)
if p.returncode: sys.exit(p.stderr[-3000:])
got = {d['id']: d['dps'] for d in map(json.loads, p.stdout.splitlines())}
for name, g in ref.items():
    if A.only and name not in A.only: continue
    q = name.lower().replace(' ', '_'); moved = []
    for w in g['swaps']:
        change = sum(got[f'{q}|{d}|{w[0]}|{w[1]}'] / got[f'{q}|{d}|base'] - 1 for d in lengths) / len(lengths) * 100
        moved.append(abs(change - w[2])); w[2] = round(change, 2)
    print(f'{name:24} moved {sum(moved) / len(moved):.2f}% on average, at most {max(moved):.2f}%')
if A.save:
    text = open(FILE).read()
    for name, g in ref.items(): # only the swaps are written, so that the file keeps its layout
        text, n = re.subn(r'("%s": \{.*?"swaps":)\[\[.*?\]\]' % re.escape(name), lambda m: m[1] + json.dumps(g['swaps'], separators=(',', ':')), text, count=1, flags=re.S); assert n == 1, name
    assert json.loads(text) == ref; open(FILE, 'w').write(text); print('Saved')
