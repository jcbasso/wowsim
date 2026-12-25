# Are the levelling sets Auto-Build recommends any good? wowsims plays each against the reference gear, and tries the next best
# items in every slot. A long 60 second fight punishes sets that run out of mana, so look at short ones (20, 30) as well.
#   WOWSIM_REF=<setup.sh folder> node tools/reference/levels/sets.mjs sets.json [32,42,52]
#   WOWSIM_REF=<setup.sh folder> python3 tools/reference/levels/sets.py sets.json <fights, 300> [seconds, 60]
import json,sys,copy
from lvrun import *
D=json.load(open(sys.argv[1])); C,base,it,dur=D['sets'],D['base'],int(sys.argv[2]),int((sys.argv[3:] or [60])[0])
R={}
for L in sorted({c['level'] for c in C}):
    ch=[];ex={}
    for c in C:
        if c['level']!=L: continue
        c=dict(c,base=base[f"{c['characterClass']}|{c['race']}|{L}"],swaps=[['trinket1',c['ref'].get('trinket1')]]); ch.append(c); q=c['name'].lower().replace(' ','_')+f'_{L}'
        ex[q]=[dict(id=f'{q}|ref',iters=it*3,items={str(SLOT.index(s)):[c['ref'].get(s) or 0,0] for s in SLOT}),dict(id=f'{q}|set',iters=it*3)]+[dict(id=f'{q}|{s}|{i}',iters=it,items={str(SLOT.index(s)):[i,0]}) for s,i,_ in c['alts']]
    R.update(run(ch,L,iters=60,extra=ex,dir='rgreq',detail=False,dur=dur))
by={i['id']:i for r in json.load(open(SITE+'/catalog_full.json')).values() for i in r}
for c in C:
    q=c['name'].lower().replace(' ','_')+f"_{c['level']}"; b=R[q+'|set'].get('dps')
    if not b: print(q,R[q+'|set']); continue
    best={}
    for s,i,d in c['alts']:
        v=R[f'{q}|{s}|{i}'].get('dps')
        if v and (s not in best or v>best[s][0]): best[s]=(v,i,d)
    reg=sorted(((100*(v/b-1),s,i,d) for s,(v,i,d) in best.items()),reverse=True)
    print(q.ljust(26),f"set vs reference {100*(b/R[q+'|ref']['dps']-1):+.1f}%  noise {141*R[q+'|set']['sd']/b/it**.5:.2f}%  sum of missed gains {sum(max(0,r[0]) for r in reg):.1f}%")
    for g,s,i,d in reg[:4]:
        if g>1: print(f"      +{g:.1f}% {s}: {by[i]['name']} [{(by[i].get('summary') or '')[:90]}] over {by[c['gear'][s]]['name']} [{(by[c['gear'][s]].get('summary') or '')[:90]}] score {d}")
