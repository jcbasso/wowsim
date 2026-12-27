# The levelled characters in a copy of wowsims that plays any level (levels.patch). Used by sets.py
import json,re,glob,subprocess,os,sys,copy
HERE=os.path.dirname(os.path.abspath(__file__)); SITE=os.path.abspath(HERE+'/../../..'); B=os.environ['WOWSIM_REF'] # the folder setup.sh filled
src=open(B+'/flvl/sim/core/spelldata/spells_auto_gen.go').read()
SP={}
for a,n,rest in re.findall(r'\n\t\{ID: (\d+), Name: "([^"]*)"([^\n]*)',src):
    x=re.search(r'\bSpellLevel: (\d+)',rest); SP[int(a)]=(n,int(x[1]) if x else 0)
RK={int(a):int(b) for a,b in re.findall(r'\n\t\{ID: (\d+), Name: "[^"]*", Rank: "Rank (\d+)"',src)}
for _c,_t in json.load(open(SITE+'/talents_data.json')).items():
    for _x in [x for t in _t for x in t['talents']]:
        if _x['spellId'] in SP and SP[_x['spellId']][1]: SP[_x['spellId']]=(SP[_x['spellId']][0],min(SP[_x['spellId']][1],10+5*_x['location']['rowIdx']))
LAD={}
for f in glob.glob(B+'/flvl/sim/**/*auto_gen.go',recursive=True):
    for ids in re.findall(r'spelldata\.Ranked\(([\d, ]+)\)',open(f).read()):
        l=[int(i) for i in ids.split(',')]
        for i in l:
            if i not in LAD or len(l)>len(LAD[i]): LAD[i]=l
SLOT=['head','neck','shoulders','back','chest','wrist','hands','waist','legs','feet','ring1','ring2','trinket1','trinket2','mainhand','offhand','relic']
def rank(i,L):
    """the id to use at this level, None when it is not learned"""
    if SP.get(i,('',0))[1]<=L: return i
    l=[k for k in LAD.get(i,[i]) if SP.get(k,('',0))[1]<=L]
    if not l: return None
    return i if i in l and i not in LAD else max(l,key=lambda k:(SP[k][1],LAD[i].index(k))) if i in LAD else i
ACT=('castSpell','channelSpell','multidot','multishield','castFriendlySpell','strictSequence','sequence')
def unlearned(a,L):
    if isinstance(a,dict):
        for k,v in a.items():
            if k=='condition': continue
            if k=='spellId' and isinstance(v,dict) and 'spellId' in v and isinstance(v['spellId'],int) and rank(v['spellId'],L) is None: return True
            if k not in('variables','groups') and unlearned(v,L): return True
    if isinstance(a,list): return any(unlearned(x,L) for x in a)
    return False
def remap(o,L):
    if isinstance(o,dict) and isinstance(o.get('spellId'),int):
        n=rank(o['spellId'],L) or o['spellId']; o={**o,'spellId':n}
        if 'rank' in o and RK.get(n): o['rank']=RK[n]
        return o
    if isinstance(o,dict): return {k:(rank(v,L) or v) if k=='spellId' and isinstance(v,int) else remap(v,L) for k,v in o.items()}
    if isinstance(o,list): return [remap(x,L) for x in o]
    return o
MOBS={int(l):float(a) for l,a in re.findall(r'^\t(\d+):\s+\{Health: [\d.]+, Armor: ([\d.]+)',open(B+'/forever/sim/core/base_stats_auto_gen.go').read(),re.M)}
U={}
for i in json.load(open(SITE+'/catalog_full.json'))['relic']: U[i['id']]=dict(weaponRanged=i.get('subclass'))
def request(c,off=0,dur=60):
    L=c['level']; r=json.load(open(f"{SITE}/tools/reference/requests/{c['name'].lower().replace(' ','_')}.json")); p=r['raid']['parties'][0]['players'][0]
    p['equipment']={'items':[({'id':c['gear'][s]} if s in c['gear'] else {}) for s in SLOT]}; p['talentsString']=c['talents']; p.pop('itemSwap',None); p['enableItemSwap']=False; p.pop('consumables',None); p.pop('cooldowns',None)
    if 'hunter' in p: # vendor ammo of the level, arrows for bows and crossbows
        t=next((U[i]['weaponRanged'] for i in [c['gear'].get('relic')] if i in U),2)
        k=[a for a in((52,'ThoriumHeadedArrow','ThoriumShells'),(40,'JaggedArrow','AccurateSlugs'),(25,'RazorArrow','SolidShot'),(10,'SharpArrow','HeavyShot'),(1,'RoughArrow','LightShot')) if L>=a[0]][0]
        o=p['hunter']['options']['classOptions'] if 'classOptions' in p['hunter']['options'] else p['hunter']['options']; o['ammo']=k[1]
    if 'enhancementShaman' in p and L<30: p['enhancementShaman']['options']['classOptions']['imbueMh']='FlametongueWeapon' # Windfury Weapon is learned at 30
    rot=p['rotation']
    for k in('prepullActions','priorityList'): rot[k]=[a for a in rot.get(k,[]) if not unlearned(a.get('action',{}),L)]
    for g in rot.get('groups',[]): g['actions']=[a for a in g.get('actions',[]) if not unlearned(a.get('action',{}),L)]
    if 'rogue' in p: rot['priorityList'][:0]=[{'action':{'castSpell':{'spellId':{'itemId':t}}}} for t in [c['gear'].get('trinket1')]+[x[1] for x in c.get('swaps',[]) if x[0]=='trinket1'] if t] # its rotation leaves trinkets unused
    p['rotation']=remap(rot,L)
    if 'warlock' in p and L<40: p['warlock']['options']['classOptions'].pop('sacrificedDemon',None) # below 40, without Demonic Pact, the demon does 10 to 60% more than its sacrifice
    e=r['encounter']; e['duration']=dur; t=e['targets'][0]; t['level']=L+off; t['stats'][27]=MOBS[L+off]; t['stats'][14]=0
    return r
def run(chars,level,iters=1000,off=0,dur=60,extra=None,dir='lvreq',root='flvl',detail=True):
    os.makedirs(f'{B}/{dir}',exist_ok=True); jobs=[]; base={}
    for c in chars:
        if c['level']!=level: continue
        q=c['name'].lower().replace(' ','_')+f'_{level}'; json.dump(request(c,off,dur),open(f'{B}/{dir}/{q}.json','w')); jobs.append(dict(id=q,req=q,detail=detail))
        for x in (extra or {}).get(q,[]): jobs.append(dict(x,req=q))
        b=c['base']; base[c['characterClass']]=dict(Hp=b['hp'],Mana=b['mana'],Str=b['str'],Agi=b['agi'],Sta=b['sta'],Int=b['int'],Spi=b['spi'],Ap=b['ap'],Rap=b['rap'],CritAgi=1/b['agiPerCrit'],CritInt=1/b['intPerCrit'] if b['intPerCrit'] else 0)
    p=subprocess.run([f'{B}/{root}/bin/batchsim',f'{B}/{dir}',str(iters)],input='\n'.join(map(json.dumps,jobs)),text=True,capture_output=True,env={**os.environ,'WOWSIM_LEVEL':str(level),'WOWSIM_LEARNED':json.dumps({str(k):v[1] for k,v in SP.items()}),'WOWSIM_LEVEL_STATS':json.dumps(base)})
    if p.returncode: raise SystemExit(p.stderr[-3500:])
    return {d['id']:d for d in map(json.loads,p.stdout.splitlines())}
