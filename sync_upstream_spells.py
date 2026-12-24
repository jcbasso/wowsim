"""Regenerate the spell ranks, weapon imbues and base stats in index.html from wowsims/forever.

Usage:  python sync_upstream_spells.py <path to a wowsims/forever checkout>

Names, icons and schools stay as they are in index.html; every rank value comes from upstream's
generated game data (sim/core/spelldata/spells_auto_gen.go and sim/*/spell_data_auto_gen.go).
"""
import glob
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
INDEX = os.path.join(HERE, 'index.html')


def num(text, key, default=0.0):
    m = re.search(r'(?<![A-Za-z])' + key + r': (-?[\d.]+(?:e-?\d+)?)', text)
    return float(m[1]) if m else default


def load_upstream(root):
    src = open(os.path.join(root, 'sim/core/spelldata/spells_auto_gen.go'), encoding='utf8').read()
    spells = {}
    for m in re.finditer(r'^\t\{ID: (\d+), Name: "((?:[^"\\]|\\.)*)"(.*?)(?=^\t\{ID: |\Z|^\})', src, re.S | re.M):
        body = m[3]
        head = body.split('Effects: []Effect{')[0]
        effects = []
        for line in body[len(head):].split('\n'):
            line = line.strip()
            if not line.startswith('{ID:'):
                continue
            kind = re.search(r'Type: dbcenums\.E_(\w+)', line)
            aura = re.search(r'Aura: dbcenums\.A_(\w+)', line)
            effects.append(dict(
                kind=kind[1] if kind else '', aura=aura[1] if aura else '', bp=num(line, 'BasePoints'),
                ppl=num(line, 'PPL'), frm=int(num(line, 'BaseLevel')), to=int(num(line, 'MaxLevel')),
                var=num(line, 'Variance'), sp=num(line, 'SPCoef'), ap=num(line, 'APCoef'),
                every=num(line, 'PeriodMs') / 1000, cp=num(line, 'PointsPerResource'), amp=num(line, 'ChainAmp')))
        powers = re.search(r'Powers: \[\]Power\{(.*)\}\}', body)
        powers = powers[1] if powers else ''
        attr8 = re.search(r'Attr: \[17\]uint32\{[^}]*\b8: (0x[0-9a-f]+)', head)
        spells[int(m[1])] = dict(
            id=int(m[1]), lvl=int(num(head, 'SpellLevel')), cast=num(head, 'CastTimeMs') / 1000,
            dur=num(head, 'DurationMs') / 1000, gcd=num(head, 'GCDMs') / 1000,
            cd=max(num(head, 'CooldownMs'), num(head, 'CategoryCooldownMs')) / 1000,
            power=int(num(powers, 'Type')), cost=num(powers, 'Cost'), pct=num(powers, 'CostPct'),
            tick_crit=bool(attr8 and int(attr8[1], 16) & 0x200), effects=effects)
    ladders = {}
    for f in glob.glob(os.path.join(root, 'sim/*/spell_data_auto_gen.go')):
        cls = os.path.basename(os.path.dirname(f))
        for m in re.finditer(r'^\t(\w+):\s+spelldata\.Ranked\(([^)]*)\)', open(f, encoding='utf8').read(), re.M):
            ladders[cls + '.' + m[1]] = [int(x) for x in m[2].split(',') if x.strip()]
    return spells, ladders


# key in index.html -> (upstream ladder, shape)
# direct: one hit; dot: periodic damage; both: hit + periodic; weapon: weapon strike; util: cost and timing only
MAP = {
    'warrior': '''mortal_strike MortalStrike weapon|bloodthirst Bloodthirst direct|shield_slam ShieldSlam direct
        execute Execute execute|slam Slam weapon|overpower Overpower weapon|heroic_strike HeroicStrike weapon
        rend Rend dot|whirlwind Whirlwind weapon|revenge Revenge direct|sunder_armor SunderArmor armor''',
    'shaman': '''earth_shock EarthShock direct|flame_shock FlameShock both|frost_shock FrostShock direct
        chain_lightning ChainLightning direct|lightning_bolt LightningBolt direct|stormstrike Stormstrike weapon
        searing_totem SearingTotem searing|fire_nova_totem FireNova firenova|magma_totem MagmaTotem magma
        windfury_totem WindfuryTotem wftotem|grace_of_air_totem GraceOfAirTotem agi
        strength_of_earth_totem StrengthOfEarthTotem str|mana_spring_totem ManaSpringTotem manaspring
        flametongue_totem FlametongueTotem fttotem|stoneskin_totem StoneskinTotem util
        frost_resist_totem FrostResistanceTotem util|fire_resist_totem FireResistanceTotem util
        nature_resist_totem NatureResistanceTotem util|healing_stream_totem HealingStreamTotem util
        poison_cleansing_totem PoisonCleansingTotem util|disease_cleansing_totem DiseaseCleansingTotem util
        tremor_totem TremorTotem util|earthbind_totem EarthbindTotem util|stoneclaw_totem StoneclawTotem util
        grounding_totem GroundingTotem util|windwall_totem WindwallTotem util
        lightning_shield LightningShield lshield|healing_wave HealingWave util''',
    'rogue': '''sinister_strike SinisterStrike weapon|backstab Backstab weapon|hemorrhage Hemorrhage weapon
        rupture Rupture dot|blade_flurry BladeFlurry util|eviscerate Eviscerate direct|slice_and_dice SliceAndDice haste''',
    'mage': '''frostbolt Frostbolt direct|fireball Fireball both|fire_blast FireBlast direct|scorch Scorch direct
        cone_of_cold ConeOfCold direct|pyroblast Pyroblast both''',
    'hunter': '''aimed_shot AimedShot weapon|multi_shot MultiShot weapon|rapid_fire RapidFire haste
        arcane_shot ArcaneShot direct|serpent_sting SerpentSting dot''',
    'warlock': '''shadow_bolt ShadowBolt direct|corruption Corruption dot|curse_of_agony BaneOfAgony dot
        immolate Immolate both|shadowburn Shadowburn direct|siphon_life SiphonLife dot|conflagrate Conflagrate direct''',
    'priest': '''shadow_word_pain ShadowWordPain dot|mind_blast MindBlast direct|mind_flay MindFlay dot
        devouring_plague DevouringPlague dot|smite Smite direct''',
    'paladin': '''seal_of_command SealOfCommand util|consecration Consecration consecration|judgement Judgement judgement
        hammer_of_wrath HammerOfWrath direct|holy_shield HolyShield holyshield''',
    'druid': '''maul Maul weapon|swipe Swipe direct|faerie_fire_feral FaerieFire armor|demoralizing_roar DemoralizingRoar util
        enrage Enrage util|claw Claw weapon|shred Shred weapon|rake Rake both|rip Rip dot
        ferocious_bite FerociousBite bite|moonfire Moonfire both|starfire Starfire direct|wrath Wrath direct''',
}
# Talent abilities whose data row states no useful level
LEVEL = {'stormstrike': 25, 'blade_flurry': 30}
# Attack power shares that upstream keeps in code rather than in the spell data (per combo point for Eviscerate)
CODE_AP = {'arcane_shot': {'ap': 0.105}, 'serpent_sting': {'tickAp': 0.05}, 'eviscerate': {'ap': 0.0323}}


def r4(x):
    x = round(x, 4)
    return int(x) if x == int(x) else x


def find(spell, *names):
    for e in spell['effects']:
        if e['kind'] in names or e['aura'] in names:
            return e
    return None


def grow(row, effect, *fields):
    if effect and effect['ppl']:
        row.setdefault('grow', {}).update({f: r4(effect['ppl']) for f in fields})
        row['growFrom'], row['growTo'] = effect['frm'], effect['to']


def add_direct(row, e, names=('minD', 'maxD')):
    row[names[0]], row[names[1]] = r4(e['bp'] * (1 - e['var'] / 2)), r4(e['bp'] * (1 + e['var'] / 2))
    if e['sp']:
        row['sp'] = r4(e['sp'])
    if e['ap']:
        row['ap'] = r4(e['ap'])
    if e['cp']:
        row['perCp'] = r4(e['cp'])
    grow(row, e, *names)


def add_dot(row, spell, e, dur=None):
    row.update(tick=r4(e['bp']), tickEvery=r4(e['every']), dur=r4(dur or spell['dur']))
    if e['sp']:
        row['tickSp'] = r4(e['sp'])
    if e['ap']:
        row['tickAp'] = r4(e['ap'])
    if e['cp']:
        row['tickPerCp'] = r4(e['cp'])
    if spell['tick_crit']:
        row['tickCrit'] = True
    grow(row, e, 'tick')


HIT = ('SCHOOL_DAMAGE', 'HEALTH_LEECH')
TICK = ('PERIODIC_DAMAGE', 'PERIODIC_LEECH')
WEAPON = ('NORMALIZED_WEAPON_DMG', 'WEAPON_DAMAGE_NOSCHOOL', 'WEAPON_DAMAGE')


def build(key, cls, ladder, shape, spells, ladders):
    linked = lambda name: sorted((spells[i] for i in ladders[cls + '.' + name]), key=lambda s: s['lvl'])
    by_level = lambda name, lvl, *kinds: [s for s in linked(name) if s['lvl'] == lvl and find(s, *kinds)][0]
    rows = []
    for n, sid in enumerate(ladders[cls + '.' + ladder], 1):
        s = spells[sid]
        lvl = LEVEL.get(key, s['lvl'])
        row = dict(rank=n, minLvl=lvl, id=sid)
        if s['pct']:
            row['manaPct'] = r4(s['pct'])
        elif s['cost']:
            row.update({['mana', 'rageCost', 'x', 'energy'][s['power']]: r4(s['cost'] / (10 if s['power'] == 1 else 1))})
        for f in ('cast', 'cd'):
            if s[f] > 0:
                row[f] = r4(s[f])
        hit, tick, weapon = find(s, *HIT), find(s, *TICK), find(s, *WEAPON)
        if shape in ('direct', 'both', 'bite'):
            add_direct(row, hit)
        if shape in ('dot', 'both'):
            add_dot(row, s, tick)
        if shape == 'bite':
            row['perEnergy'] = r4(s['effects'][1]['bp'] / 100)
        if key == 'bloodthirst':
            row['ap'] = r4(s['effects'][1]['bp'] / 100)
        if key in ('shield_slam', 'eviscerate', 'revenge', 'swipe', 'ferocious_bite', 'bloodthirst'):
            row.pop('sp', None)
        if shape == 'weapon':
            row['bonusDmg'] = r4(weapon['bp']) if weapon else 0
            grow(row, weapon, 'bonusDmg')
            pct = find(s, 'WEAPON_PERCENT_DAMAGE')
            if pct:
                row['wpnPct'] = r4(pct['bp'] / 100)
            if weapon and weapon['kind'] == 'NORMALIZED_WEAPON_DMG':
                row['normalized'] = True
        elif shape == 'execute':
            e = s['effects'][0]
            row.update(baseDmg=r4(e['bp']), perRage=r4(e['amp'] * 10))
        elif shape == 'armor':
            e = [x for x in s['effects'] if 'RESISTANCE' in x['aura'] or 'ARMOR' in x['aura']]
            row['armorRed'] = r4(abs((e or s['effects'])[0]['bp']))
        elif shape == 'haste':
            e = [x for x in s['effects'] if 'ATTACKSPEED' in x['aura'] or 'HASTE' in x['aura']]
            row.update(haste=r4(e[0]['bp'] / 100), dur=r4(s['dur']))
        elif shape == 'searing':
            bolt = by_level('SearingTotemTriggered', s['lvl'], *HIT)
            add_direct(row, find(bolt, *HIT))
            row.update(dur=r4(s['dur']), tickEvery=r4(bolt['cast'] + 0.225))
        elif shape == 'firenova':
            add_direct(row, find(by_level('FireNovaTriggered', s['lvl'], *HIT), *HIT))
        elif shape == 'magma':
            add_direct(row, find(by_level('MagmaTotemTriggered', s['lvl'], *HIT), *HIT))
            row.update(dur=r4(s['dur']), tickEvery=2)
        elif shape == 'lshield':
            add_direct(row, find(by_level('LightningShieldTriggered', s['lvl'], *HIT), *HIT))
        elif shape == 'wftotem':
            row['apBonus'] = r4(find(by_level('WindfuryTotemTriggered', s['lvl'], 'DUMMY'), 'DUMMY')['bp'])
        elif shape in ('agi', 'str'):
            row['agiBonus' if shape == 'agi' else 'strBonus'] = r4(find(by_level(ladder + 'Triggered', s['lvl'], 'MOD_STAT'), 'MOD_STAT')['bp'])
        elif shape == 'manaspring':
            row['mp2Gain'] = r4(find(by_level('ManaSpringTotemTriggered', s['lvl'], 'PERIODIC_ENERGIZE'), 'PERIODIC_ENERGIZE')['bp'])
        elif shape == 'fttotem':
            row['perSpeed'] = r4(find(by_level('FlametongueTotemTriggered', s['lvl'], 'DUMMY'), 'DUMMY')['bp'] / 100)
        elif shape == 'consecration':
            t = linked('ConsecrationTriggered')[n - 1]
            a, b = t['effects'][:2]  # the second effect lands on marked targets, which includes the main target
            row.update(tick=r4(a['bp'] + b['bp']), tickSp=r4(a['sp'] + b['sp']), tickEvery=1, dur=r4(s['dur']))
            if t['tick_crit'] or s['tick_crit']:
                row['tickCrit'] = True
        elif shape == 'holyshield':
            e = max((x for x in s['effects'] if x['sp'] or x['bp'] > 40), key=lambda x: x['bp'])
            row.update(blockDmg=r4(e['bp']), sp=r4(e['sp']), dur=r4(s['dur']))
        row.update(CODE_AP.get(key, {}))
        rows.append(row)
    if shape == 'judgement':  # Judgement has no damage of its own: Righteousness before 20, Command after
        base = rows[0]
        jor = [x for x in linked('JudgementOfRighteousness') if find(x, *HIT) and x['lvl'] < 20]
        joc = [x for x in linked('SealOfCommandTriggered') if find(x, *HIT)]
        rows = []
        for x in jor + joc:
            row = dict(base, rank=len(rows) + 1, minLvl=max(4, x['lvl']), id=x['id'])
            e = dict(find(x, *HIT))
            if x in joc:  # half damage on targets that are not stunned
                e['bp'], e['ppl'] = e['bp'] / 2, e['ppl'] / 2
            add_direct(row, e)
            rows.append(row)
    rows.sort(key=lambda r: r['minLvl'])
    for n, row in enumerate(rows, 1):
        row['rank'] = n
    return rows


def imbues(spells, ladders):
    out = {}
    def ranked(name, *kinds):
        rows = [spells[i] for i in ladders['shaman.' + name] if find(spells[i], *kinds)]
        return sorted((x for x in rows if x['lvl'] > 1 or name.startswith('Rock')), key=lambda s: s['lvl'])
    for key, name, kind, field, div in (
            ('WindfuryWeapon', 'WindfuryWeaponTriggered', 'MOD_ATTACK_POWER', 'ap', 1),
            ('RockbiterWeapon', 'RockbiterWeaponTriggered', 'MOD_ATTACK_POWER', 'ap', 1),
            ('FlametongueWeapon', 'FlametongueWeaponTriggered', 'DUMMY', 'perSpeed', 100),
            ('FrostbrandWeapon', 'FrostbrandWeaponTriggered', 'SCHOOL_DAMAGE', 'dmg', 1)):
        out[key] = []
        for n, s in enumerate(ranked(name, kind), 1):
            e = find(s, kind)
            row = {'rank': n, 'minLvl': s['lvl'], field: r4(e['bp'] / div)}
            if e['ppl']:
                row.update(grow={field: r4(e['ppl'] / div)}, growFrom=e['frm'], growTo=e['to'])
            if key == 'FrostbrandWeapon':
                row['sp'] = r4(e['sp'])
            out[key].append(row)
    return out


def js(value):
    if isinstance(value, dict):
        return '{ ' + ', '.join(f'{k}: {js(v)}' for k, v in value.items()) + ' }'
    return json.dumps(value)


def creature_armor(root):
    src = open(os.path.join(root, 'sim/core/base_stats_auto_gen.go'), encoding='utf8').read()
    block = src[src.index('CreatureStatsByLevel = '):]
    pairs = re.findall(r'^\t(\d+):\s+\{Health: [\d.]+, Armor: ([\d.]+)', block, re.M)
    return [0] + [r4(float(a)) for _, a in sorted(((int(l), a) for l, a in pairs)) if int(_) <= 63]


def main():
    root = sys.argv[1]
    spells, ladders = load_upstream(root)
    raw = open(INDEX, 'rb').read()
    crlf = b'\r\n' in raw
    html = raw.decode('utf8').replace('\r\n', '\n')
    start = html.index('    const SPELL_RANK_TABLE = {')
    end = html.index('    const SPELL_ID_TO_KEY = {')
    block = html[start:end]
    done = 0
    for cls, text in MAP.items():
        for item in re.split(r'[|\n]', text):
            key, ladder, shape = item.split()
            rows = build(key, cls, ladder, shape, spells, ladders)
            pattern = re.compile(r'(^      ' + key + r': \{.*?minLvl: )\d+(.*?ranks: \[)(.*?)(\n\s*\]|\])', re.S | re.M)
            body = '\n' + ',\n'.join('          ' + js(r) for r in rows) + '\n        ]'
            block, count = pattern.subn(lambda m: f"{m[1]}{rows[0]['minLvl']}{m[2]}{body}", block, count=1)
            assert count == 1, key
            done += 1
    html = html[:start] + block + html[end:]
    data = '    // <upstream-stats> generated by sync_upstream_spells.py, do not edit by hand\n'
    data += '    const IMBUE_RANK_TABLE = {\n' + ',\n'.join(
        f'      {k}: [\n' + ',\n'.join('        ' + js(r) for r in v) + '\n      ]' for k, v in imbues(spells, ladders).items()) + '\n    };\n'
    data += '    const CREATURE_ARMOR_BY_LEVEL = ' + json.dumps(creature_armor(root)) + ';\n    // </upstream-stats>\n'
    old = re.compile(r'    // <upstream-stats>.*?// </upstream-stats>\n', re.S)
    html = old.sub(lambda m: data, html) if old.search(html) else html.replace('    const SPELL_ID_TO_KEY = {', data + '\n    const SPELL_ID_TO_KEY = {', 1)
    open(INDEX, 'wb').write((html.replace('\n', '\r\n') if crlf else html).encode('utf8'))
    print(f'{done} abilities updated from {root}')


if __name__ == '__main__':
    main()
