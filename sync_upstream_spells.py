"""Regenerate the spell ranks, weapon imbues, target armor, mana recovery and consumables from wowsims/forever.

Usage:  python sync_upstream_spells.py <path to a wowsims/forever checkout>

Names, icons and schools stay as they are in index.html; every rank value comes from upstream's
generated game data (sim/core/spelldata/spells_auto_gen.go and sim/*/spell_data_auto_gen.go).
Consumables in buffs_data.json keep their ids; their stats, levels and names come from upstream's
item database (assets/database/db.json), and missing ones are added.
"""
import glob
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
INDEX = os.path.join(HERE, 'index.html')
BUFFS = os.path.join(HERE, 'buffs_data.json')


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


def mana_recovery(spells, db):
    items = {c['id']: c for c in db['consumables']}
    icons = {c['id']: c['icon'] for c in db['itemIcons']}

    def restore(item_id, spell_id, name, lvl):
        e = find(spells[spell_id], 'ENERGIZE')
        return dict(minLvl=lvl, id=item_id, name=name, icon=icons.get(item_id, 'inv_misc_gem_emerald_01'),
                    min=r4(e['bp'] * (1 - e['var'] / 2)), max=r4(e['bp'] * (1 + e['var'] / 2)))

    from_item = lambda i: restore(i, items[i]['itemEffects'][0]['buffId'], items[i]['name'], items[i]['lvl'])
    evo, inn, armor = spells[12051], spells[29166], spells[6117]
    regen = lambda s: r4(find(s, 'MOD_POWER_REGEN_PERCENT')['bp'] / 100)
    return dict(
        potion=[from_item(i) for i in (2455, 3385, 3827, 6149, 13443, 13444)],
        rune=[from_item(12662)],
        gem=[restore(i, sp, name, spells[sp]['lvl']) for i, sp, name in (
            (5514, 5405, 'Mana Agate'), (5513, 10052, 'Mana Jade'), (8007, 10057, 'Mana Citrine'), (8008, 10058, 'Mana Ruby'))],
        lifeTap=[dict(rank=n, minLvl=spells[i]['lvl'], id=i, health=r4(spells[i]['effects'][0]['bp']),
                      grow=r4(spells[i]['effects'][0]['ppl']), growTo=spells[i]['effects'][0]['to'])
                 for n, i in enumerate((1454, 1455, 1456, 11687, 11688, 11689), 1)],
        evocation=dict(minLvl=evo['lvl'], id=12051, dur=r4(evo['dur']), cd=r4(evo['cd']), regen=regen(evo)),
        innervate=dict(minLvl=inn['lvl'], id=29166, dur=r4(inn['dur']), cd=r4(inn['cd']), regen=regen(inn), manaPct=r4(inn['pct'])),
        mageArmor=dict(minLvl=armor['lvl'], casting=r4(find(armor, 'MOD_MANA_REGEN_INTERRUPT')['bp'] / 100)))


STAT_KEYS = dict(Strength='Str', Agility='Agi', Stamina='Sta', Intellect='Int', Spirit='Spi', HealingPower='Healing',
                 SpellDamage='SP', ArcaneDamage='ArcaneSP', FireDamage='FireSP', FrostDamage='FrostSP', HolyDamage='HolySP',
                 NatureDamage='NatureSP', ShadowDamage='ShadowSP', AttackPower='AP', Armor='Armor', ArmorNoMods='Armor',
                 Health='HP', Mana='Mana', MP5='MP5', HP5='HP5', HitRating='Hit', CritRating='Crit')
STAT_NAMES = dict(Str='Strength', Agi='Agility', Sta='Stamina', Int='Intellect', Spi='Spirit', SP='Spell Damage', AP='Attack Power',
                  Crit='% Critical Strike', Hit='% Hit', MP5='Mana every 5 sec', HP5='Health every 5 sec', HP='Health',
                  Healing='Healing', ArcaneSP='Arcane Damage', FireSP='Fire Damage', FrostSP='Frost Damage', HolySP='Holy Damage',
                  NatureSP='Nature Damage', ShadowSP='Shadow Damage')
RATING = {'Hit': 10, 'Crit': 14}
CLASSES = {8: 'mage', 9: 'warlock'}


def consumables(root, db):
    """Correct the consumables in buffs_data.json and add the missing food, elixirs, flasks, scrolls, oils and imbues."""
    proto = open(os.path.join(root, 'proto/common.proto'), encoding='utf8').read()
    stat = {int(b): a for a, b in re.findall(r'Stat(\w+) = (\d+);', re.search(r'enum Stat \{(.*?)\n\}', proto, re.S)[1])}
    icons = {c['id']: c['icon'] for c in db['itemIcons']}
    raw = open(BUFFS, encoding='utf8', newline='').read()
    mine = json.loads(raw)
    by_item = {b['itemId']: b for b in mine.values() if b.get('itemId')}
    seen = set()
    added = updated = 0

    def stats_of(item):
        out = {}
        for src in (item.get('unitStats') or {}, (item.get('temporaryEnchant') or {}).get('unitStats') or {}):
            for i, v in enumerate(src.get('stats', [])):
                if v and stat.get(i) in STAT_KEYS:
                    k = STAT_KEYS[stat[i]]
                    out[k] = r4(v / RATING.get(k, 1))
            pseudo = src.get('pseudoStats', [])
            for k, ids in (('Hit', (12, 13, 24)), ('Crit', (14, 15, 25))):
                v = max([pseudo[i] for i in ids if i < len(pseudo)] or [0])
                if v:
                    out[k] = r4(v)
        return out

    for item in sorted(db['consumables'], key=lambda c: (c.get('type', 0), c.get('lvl', 0), c['id'])):
        kind, old, stats = item.get('type', 0), by_item.get(item['id']), stats_of(item)
        if not stats or (not old and kind not in (2, 3, 4, 6, 7, 11, 13)):
            continue
        damage_only = 'SP' in stats and 'Healing' not in stats
        if stats.get('SP') and stats.get('SP') == stats.get('Healing'):
            del stats['Healing']  # SP already counts for healing here
        group = item.get('groupKey') or {2: 'flask', 3: 'food', 6: 'oil', 13: 'weapon_imbue'}.get(kind, '')
        # Holiday treats, seasonal copies and same-stat twins would only bury the useful tiles
        same = (kind, group, item.get('lvl', 1), tuple(sorted(stats.items())))
        if not old and (same in seen or (kind == 7 and group != 'Zanza') or (kind == 3 and item.get('lvl', 1) < 5)):
            continue
        seen.add(same)
        classes = [CLASSES[c] for c in item.get('classAllowlist', []) if c in CLASSES]
        row = old or dict(id=f"item_{item['id']}", category={3: 'food', 4: 'scroll', 6: 'oil', 13: 'oil'}.get(kind, 'potion'),
                          icon=icons.get(item['id'], 'inv_misc_questionmark'), itemId=item['id'])
        row.update(name=item['name'], stats=stats, level=max(1, item.get('lvl', 1)),
                   desc=', '.join(f"{v:+g}{'' if STAT_NAMES.get(k, k).startswith('%') else ' '}{STAT_NAMES.get(k, k)}" for k, v in stats.items()))
        for key, value in (('group', group), ('damageOnly', damage_only), ('classes', classes)):
            if value:
                row[key] = value
            else:
                row.pop(key, None)
        if old:
            updated += 1
        else:
            mine[row['id']] = row
            added += 1
    known = {c['id'] for c in db['consumables']}
    for b in mine.values():
        if b.get('group') == 'Zanza':
            b['level'] = 45  # no level on the item, but the quests are in the Blasted Lands
        if b['category'] == 'oil':
            b.setdefault('group', 'oil')  # sharpening stones share the weapon with oils
        if b.get('itemId') and b['itemId'] not in known:
            b['notUpstream'] = True  # not in Forever's item data: still selectable, never picked automatically
    with open(BUFFS, 'w', encoding='utf8', newline='') as f:
        text = json.dumps(mine, indent=2, ensure_ascii=False) + ('\n' if raw.endswith('\n') else '')
        f.write(text.replace('\n', '\r\n') if '\r\n' in raw else text)
    return updated, added


def main():
    root = sys.argv[1]
    spells, ladders = load_upstream(root)
    db = json.load(open(os.path.join(root, 'assets/database/db.json'), encoding='utf8'))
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
    data += '    const CREATURE_ARMOR_BY_LEVEL = ' + json.dumps(creature_armor(root)) + ';\n'
    data += '    const MANA_RECOVERY = {\n' + ',\n'.join(
        f'      {k}: ' + ('[\n' + ',\n'.join('        ' + js(x) for x in v) + '\n      ]' if isinstance(v, list) else js(v))
        for k, v in mana_recovery(spells, db).items()) + '\n    };\n    // </upstream-stats>\n'
    old = re.compile(r'    // <upstream-stats>.*?// </upstream-stats>\n', re.S)
    html = old.sub(lambda m: data, html) if old.search(html) else html.replace('    const SPELL_ID_TO_KEY = {', data + '\n    const SPELL_ID_TO_KEY = {', 1)
    open(INDEX, 'wb').write((html.replace('\n', '\r\n') if crlf else html).encode('utf8'))
    updated, added = consumables(root, db)
    print(f'{done} abilities and {updated} consumables updated, {added} consumables added, from {root}')


if __name__ == '__main__':
    main()
