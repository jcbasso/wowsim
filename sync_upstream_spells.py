"""Regenerate the spell ranks, talents, weapon imbues, creature stats, mana recovery and consumables from wowsims/forever.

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
                every=num(line, 'PeriodMs') / 1000, cp=num(line, 'PointsPerResource'), amp=num(line, 'ChainAmp'), chain=int(num(line, 'ChainTargets'))))
        powers = re.search(r'Powers:\s+\[\]Power\{(.*)\}\}', body)
        powers = powers[1] if powers else ''
        attr8 = re.search(r'Attr: \[17\]uint32\{[^}]*\b8: (0x[0-9a-f]+)', head)
        attr2 = re.search(r'Attr: \[17\]uint32\{[^}]*\b2: (0x[0-9a-f]+)', head)
        spells[int(m[1])] = dict(
            id=int(m[1]), lvl=int(num(head, 'SpellLevel')), cast=num(head, 'CastTimeMs') / 1000,
            dur=num(head, 'DurationMs') / 1000, gcd=num(head, 'GCDMs') / 1000,
            cd=max(num(head, 'CooldownMs'), num(head, 'CategoryCooldownMs')) / 1000,
            power=int(num(powers, 'Type')), cost=num(powers, 'Cost'), pct=num(powers, 'CostPct'),
            threat=num(head, 'FlatThreat'), school=int(num(head, 'School')), chance=num(head, 'ProcChance'), icd=num(head, 'ICDMs') / 1000,
            most=int(num(head, 'MaxTargets')), flags=int((re.search(r'ProcFlags: \[2\]uint32\{0: (0x[0-9a-f]+)', head) or ['', '0'])[1], 16), name=m[2],
            tick_crit=bool(attr8 and int(attr8[1], 16) & 0x200), cant_crit=bool(attr2 and int(attr2[1], 16) & 0x20000000), effects=effects,
            refs=[int(x) for x in (re.search(r'RefIDs: \[\]int32\{([^}]*)\}', head) or ['', ''])[1].split(',') if x.strip()])
    # Ranks that only a book teaches. The books are not in the game yet, and upstream's rotations do without them
    books = open(os.path.join(root, 'sim/core/spelldata/book_ranks.go'), encoding='utf8').read()
    books = {int(x) for x in re.findall(r'^\t(\d+): true', books, re.M)}
    ladders = {}
    for f in glob.glob(os.path.join(root, 'sim/*/spell_data_auto_gen.go')):
        cls = os.path.basename(os.path.dirname(f))
        for m in re.finditer(r'^\t(\w+):\s+spelldata\.Ranked\(([^)]*)\)', open(f, encoding='utf8').read(), re.M):
            ladders[cls + '.' + m[1]] = [int(x) for x in m[2].split(',') if x.strip() and int(x) not in books]
    return spells, ladders


# key in index.html -> (upstream ladder, shape)
# direct: one hit; dot: periodic damage; both: hit + periodic; weapon: weapon strike; util: cost and timing only
MAP = {
    'warrior': '''mortal_strike MortalStrike weapon|bloodthirst Bloodthirst direct|shield_slam ShieldSlam direct
        execute Execute execute|slam Slam weapon|charge Charge charge|intercept Intercept charge|overpower Overpower weapon|heroic_strike HeroicStrike weapon
        rend Rend dot|whirlwind Whirlwind weapon|revenge Revenge direct|sunder_armor SunderArmor armor
        spearing_strike SpearingStrike weapon|cleave Cleave weapon|thunder_clap ThunderClap direct''',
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
    'rogue': '''sinister_strike SinisterStrike weapon|shank Shank weapon|backstab Backstab weapon|hemorrhage Hemorrhage weapon
        rupture Rupture dot|blade_flurry BladeFlurry util|eviscerate Eviscerate direct|slice_and_dice SliceAndDice haste''',
    'mage': '''frostbolt Frostbolt direct|fireball Fireball both|fire_blast FireBlast direct|scorch Scorch direct
        cone_of_cold ConeOfCold direct|pyroblast Pyroblast both|arcane_missiles ArcaneMissiles missiles
        arcane_blast ArcaneBlast direct|arcane_wrath ArcaneWrath direct|ice_lance IceLance direct
        arcane_explosion ArcaneExplosion direct|blast_wave BlastWave direct|blizzard Blizzard ground|flamestrike Flamestrike bothground
        blink Blink util''',
    'hunter': '''aimed_shot AimedShot weapon|multi_shot MultiShot weapon|rapid_fire RapidFire haste
        arcane_shot ArcaneShot direct|serpent_sting SerpentSting dot|sniper_shot SniperShot weapon
        volley Volley ground|explosive_trap ExplosiveTrap trap|raptor_strike RaptorStrike weapon
        mongoose_bite MongooseBite weapon|strider_kick StriderKick weapon|wing_clip WingClip direct
        immolation_trap ImmolationTrap burntrap|summon_hawk SummonHawk direct|aspect_of_the_beast AspectOfTheBeast ap''',
    'warlock': '''shadow_bolt ShadowBolt direct|corruption Corruption dot|curse_of_agony BaneOfAgony dot
        immolate Immolate both|shadowburn Shadowburn direct|siphon_life SiphonLife dot|conflagrate Conflagrate direct
        incinerate Incinerate direct|bane_of_doom BaneOfDoom dot|wrack Wrack dot
        searing_pain SearingPain direct|soul_fire SoulFire direct|curse_of_the_elements CurseOfTheElements taken
        rain_of_fire RainOfFire ground|hellfire Hellfire ground''',
    'priest': '''shadow_word_pain ShadowWordPain dot|mind_blast MindBlast direct|mind_flay MindFlay dot
        devouring_plague DevouringPlague dot|smite Smite direct|shadow_word_death ShadowWordDeath direct
        holy_nova HolyNova direct''',
    'paladin': '''seal_of_command SealOfCommand util|consecration Consecration consecration|judgement Judgement judgement
        hammer_of_wrath HammerOfWrath direct|holy_shield HolyShield holyshield
        holy_strike HolyStrike weapon|seal_of_fury SealOfFury sealfury
        seal_of_the_crusader SealOfTheCrusader crusader|seal_of_righteousness SealOfRighteousness sealright''',
    'druid': '''maul Maul weapon|swipe Swipe direct|faerie_fire_feral FaerieFire armor|demoralizing_roar DemoralizingRoar util
        enrage Enrage util|claw Claw weapon|shred Shred weapon|rake Rake both|rip Rip dot
        ferocious_bite FerociousBite bite|moonfire Moonfire both|starfire Starfire direct|wrath Wrath direct
        insect_swarm InsectSwarm dot|lacerate Lacerate dot|primal_bite PrimalBite weapon
        hurricane Hurricane ground''',
}
# Talent abilities whose data row states no useful level
LEVEL = {'spearing_strike': 25, 'stormstrike': 25, 'blade_flurry': 30}
# Attack power shares that upstream keeps in code rather than in the spell data (per combo point for Eviscerate)
CODE_AP = {'arcane_shot': {'ap': 0.105}, 'serpent_sting': {'tickAp': 0.05}, 'eviscerate': {'ap': 0.0323}, 'explosive_trap': {'ap': 0.10}, 'immolation_trap': {'tickAp': 0.02}, 'summon_hawk': {'ap': 0.04}}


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
        extra = find(s, 'THREAT')
        if s['threat'] or extra:
            row['threat'] = r4(extra['bp'] if extra else s['threat'])
            if extra and extra['ap']:
                row['threatAp'] = r4(extra['ap'])
        hit, tick, weapon = find(s, *HIT), find(s, *TICK), find(s, *WEAPON)
        if shape in ('direct', 'both', 'bite'):
            add_direct(row, hit)
        if shape in ('dot', 'both'):
            add_dot(row, s, tick)
        if shape == 'bite':
            row['perEnergy'] = r4(s['effects'][1]['bp'] / 100)
        if key == 'bloodthirst':
            row['ap'] = r4(s['effects'][1]['bp'] / 100)
        if key in ('shield_slam', 'eviscerate', 'revenge', 'swipe', 'ferocious_bite', 'bloodthirst', 'wing_clip'):
            row.pop('sp', None)
        if shape == 'weapon':
            row['bonusDmg'] = r4(weapon['bp']) if weapon else 0
            grow(row, weapon, 'bonusDmg')
            pct = find(s, 'WEAPON_PERCENT_DAMAGE')
            if pct:
                row['wpnPct'] = r4(pct['bp'] / 100)
            if weapon and weapon['kind'] == 'NORMALIZED_WEAPON_DMG':
                row['normalized'] = True
            if key == 'holy_strike':
                row['sp'] = r4(weapon['sp'])
        elif shape == 'missiles':  # one missile a second, each a spell of its own
            add_direct(row, find(spells[ladders[cls + '.' + ladder + 'Triggered'][n - 1]], *HIT))
            row['dur'] = r4(s['dur'])
        elif shape == 'sealfury':  # adds a Holy hit to every swing, and has its own Judgement
            swing, judged = find(spells[s['refs'][0]], *HIT), find(spells[int(s['effects'][2]['bp'])], *HIT)
            add_direct(row, judged)
            row.update(swingDmg=r4(swing['bp']), swingSp=r4(swing['sp']))
        elif shape == 'sealright':  # Holy damage on every swing by weapon speed (EV-0059), and a Judgement of its own
            judge = spells[next(int(e['bp']) for e in s['effects'][1:] if int(e['bp']) in spells)]
            add_direct(row, find(judge, *HIT))
            swing = find(judge, 'DUMMY')
            row['swingPer'] = r4(swing['bp'] / 100)
            row.setdefault('grow', {})['swingPer'] = r4(swing['ppl'] / 100)
        elif shape == 'taken':  # the target takes this much more magic damage, in percent
            row['taken'] = r4(find(s, 'MOD_DAMAGE_PERCENT_TAKEN')['bp'])
        elif shape == 'crusader':  # its Judgement: flat Holy damage taken
            row['taken'] = r4(find(spells[ladders[cls + '.SealOfTheCrusaderTriggered'][n - 1]], 'MOD_DAMAGE_TAKEN')['bp'])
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
        elif shape in ('ground', 'bothground', 'trap'):  # an area whose every tick is a spell of its own
            if shape == 'bothground':
                add_direct(row, hit)
            if shape == 'trap':
                add_direct(row, find(spells[s['refs'][0]], *HIT))
                wave = spells[s['refs'][1]]
                every, dur = find(wave, *TICK)['every'], wave['dur']
            else:
                name = cls + '.' + ladder + 'Triggered'
                wave = spells[ladders[name][n - 1] if name in ladders else s['refs'][0]]
                every, dur = find(s, 'PERIODIC_DUMMY', 'PERIODIC_TRIGGER_SPELL')['every'], s['dur']
            t = find(wave, *HIT, *TICK)
            row.update(tick=r4(t['bp']), tickEvery=r4(every), dur=r4(dur))
            if t['sp']:
                row['tickSp'] = r4(t['sp'])
            if key == 'volley':
                row['tickAp'] = r4(s['effects'][0]['sp'])
            if not wave['cant_crit'] and (shape != 'trap' or wave['tick_crit']):
                row['tickCrit'] = True
            if t['ppl']:
                row.setdefault('grow', {})['tick'] = r4(t['ppl'])
                row['growFrom'], row['growTo'] = t['frm'], t['to']
        elif shape == 'burntrap':  # the burn is the triggered spell's
            burn = spells[s['refs'][0]]
            add_dot(row, burn, find(burn, *TICK))
        elif shape == 'ap':
            row['ap'] = r4(find(s, 'MOD_ATTACK_POWER')['bp'])
        elif shape == 'charge':  # rage it gives
            gain = find(s, 'ENERGIZE')
            if gain:
                row['rageGain'] = r4(gain['bp'] / 10)
        elif shape == 'consecration':
            t = linked('ConsecrationTriggered')[n - 1]
            a, b = t['effects'][:2]  # the second effect lands on marked targets, which includes the main target
            # Each tick is a direct damage spell of its own, so it crits without the "periodic can crit" flag
            row.update(tick=r4(a['bp'] + b['bp']), tickSp=r4(a['sp'] + b['sp']), tickEvery=1, dur=r4(s['dur']), tickCrit=True, tickFar=r4(a['bp']), tickFarSp=r4(a['sp']))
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


# Spell modifiers a talent puts on named abilities: (aura, SpellModOp) -> field in TALENT_EFFECTS
MODS = {
    ('ADD_FLAT_MODIFIER', 0): 'dmgPct', ('ADD_PCT_MODIFIER', 0): 'dmgPct', ('ADD_PCT_MODIFIER', 8): 'dmgPct', ('ADD_PCT_MODIFIER', 22): 'dotPct',
    ('ADD_FLAT_MODIFIER', 7): 'crit', ('ADD_PCT_MODIFIER', 15): 'critBonus', ('ADD_FLAT_MODIFIER', 16): 'hit',
    ('ADD_FLAT_MODIFIER', 10): 'castMs', ('ADD_FLAT_MODIFIER', 11): 'cdMs', ('ADD_PCT_MODIFIER', 11): 'cdPct',
    ('ADD_FLAT_MODIFIER', 14): 'cost', ('ADD_PCT_MODIFIER', 14): 'costPct', ('ADD_FLAT_MODIFIER', 1): 'durMs',
    ('ADD_PCT_MODIFIER', 1): 'durPct', ('ADD_FLAT_MODIFIER', 21): 'gcdMs',
}
# Passive auras the engine reads, with what their misc value selects
AURAS = {
    'MOD_TOTAL_STAT_PERCENTAGE': 'statPct', 'MOD_CRIT_PCT': 'crit', 'MOD_WEAPON_CRIT_PERCENT': 'meleeCrit',
    'MOD_HIT_CHANCE': 'meleeHit', 'MOD_SPELL_HIT_CHANCE': 'spellHit', 'MOD_DAMAGE_PERCENT_DONE': 'schoolPct',
    'MOD_PARRY_PERCENT': 'parry', 'MOD_DODGE_PERCENT': 'dodge', 'MOD_BLOCK_PERCENT': 'block', 'MOD_SKILL': 'skill',
    'MOD_SPELL_DAMAGE_OF_STAT_PERCENT': 'spFromStat', 'MOD_SPELL_HEALING_OF_STAT_PERCENT': 'healFromStat',
    'MOD_ATTACK_POWER_OF_STAT_PERCENT': 'apFromStat', 'MOD_RANGED_ATTACK_POWER_OF_STAT_PERCENT': 'rapFromStat',
    'MOD_ARMOR_PCT_FROM_STAT': 'armorFromStat', 'MOD_INCREASE_HEALTH_PERCENT': 'healthPct', 'MOD_MAX_POWER_PCT': 'manaPct',
    'MOD_MANA_REGEN_INTERRUPT': 'castingRegen', 'MOD_OFFHAND_DAMAGE_PCT': 'offhandPct', 'MOD_BASE_RESISTANCE_PCT': 'armorPct',
    'MOD_BLOCK_VALUE_PCT': 'blockValuePct', 'MOD_DAMAGE_PERCENT_TAKEN': 'takenPct', 'MOD_EXPERTISE': 'expertise',
    'MOD_INCREASE_ENERGY': 'energy', 'SPELL_AURA_MOD_ARMOR_PENETRATION_PCT': 'armorPen', 'MOD_THREAT': 'threatPct', 'MOD_HEALING_DONE_PERCENT': 'healPct',
}
# Healing spells: key, upstream ladder, name, icon
HEALS = {
    'priest': [('lesser_heal', 'LesserHeal', 'Lesser Heal', 'spell_holy_lesserheal'), ('heal', 'Heal', 'Heal', 'spell_holy_heal'),
               ('greater_heal', 'GreaterHeal', 'Greater Heal', 'spell_holy_greaterheal'), ('flash_heal', 'FlashHeal', 'Flash Heal', 'spell_holy_flashheal'),
               ('renew', 'Renew', 'Renew', 'spell_holy_renew'), ('prayer_of_mending', 'PrayerOfMending', 'Prayer of Mending', 'spell_holy_prayerofmendingtga'),
               ('prayer_of_healing', 'PrayerOfHealing', 'Prayer of Healing', 'spell_holy_prayerofhealing02'),
               ('power_word_shield', 'PowerWordShield', 'Power Word: Shield', 'spell_holy_powerwordshield'), ('penance', 'Penance', 'Penance', 'spell_holy_penance')],
    'paladin': [('holy_light', 'HolyLight', 'Holy Light', 'spell_holy_holybolt'), ('flash_of_light', 'FlashOfLight', 'Flash of Light', 'spell_holy_flashheal'),
                ('holy_shock', 'HolyShock', 'Holy Shock', 'spell_holy_searinglight'), ('lights_vigil', 'LightsVigil', "Light's Vigil", 'spell_holy_healingaura')],
    'shaman': [('healing_wave', 'HealingWave', 'Healing Wave', 'spell_nature_magicimmunity'),
               ('lesser_healing_wave', 'LesserHealingWave', 'Lesser Healing Wave', 'spell_nature_healingwavelesser'),
               ('chain_heal', 'ChainHeal', 'Chain Heal', 'spell_nature_healingwavegreater'), ('riptide', 'Riptide', 'Riptide', 'spell_nature_riptide')],
    'druid': [('healing_touch', 'HealingTouch', 'Healing Touch', 'spell_nature_healingtouch'), ('regrowth', 'Regrowth', 'Regrowth', 'spell_nature_resistnature'),
              ('rejuvenation', 'Rejuvenation', 'Rejuvenation', 'spell_nature_rejuvenation'), ('wild_growth', 'WildGrowth', 'Wild Growth', 'ability_druid_flourish'),
              ('swiftmend', 'Swiftmend', 'Swiftmend', 'inv_relics_idolofrejuvenation')],
}
# Threat a stance or form adds, in percent: spell holding it, school mask
STANCE_THREAT = {'defensive': (7376, 127), 'battle': (7381, 127), 'bear': (21178, 127), 'righteousFury': (25780, 127), 'righteousFuryHoly': (25780, 2)}
# Damage that comes from a triggered spell carries that spell's class flags, not the button's
TRIGGERED = {'searing_totem': 'SearingTotemTriggered', 'magma_totem': 'MagmaTotemTriggered', 'fire_nova_totem': 'FireNovaTriggered',
             'lightning_shield': 'LightningShieldTriggered', 'consecration': 'ConsecrationTriggered', 'blizzard': 'BlizzardTriggered', 'arcane_missiles': 'ArcaneMissilesTriggered',
             'explosive_trap': 'ExplosiveTrapTriggered', 'immolation_trap': 'ImmolationTrapTriggered'}


def talents(root, ladders):
    """Every talent's values per rank, and what they change, from the talent spells in upstream's game data."""
    src = open(os.path.join(root, 'sim/core/spelldata/spells_auto_gen.go'), encoding='utf8').read()
    curves = {int(m[1]): [[float(x) for x in r.split(',')] for r in re.findall(r'\{([-\d., e]+)\}', m[2])]
              for m in re.finditer(r'^\t(\d+):\s*\{(.*)\},?.*$', src[src.index('var generatedCurves'):], re.M)}
    raw = {int(m[1]): m[2] for m in re.finditer(
        r'^\t\{ID: (\d+), Name: "(?:[^"\\]|\\.)*"(.*?)(?=^\t\{ID: |\Z|^\})', src, re.S | re.M)}

    def flags(text):
        m = re.search(r'ClassFlags: core.ClassFlags\{Family: (\d+)(?:, Mask: \[4\]uint32\{([^}]*)\})?', text)
        words = [0] * 4
        for i, part in enumerate((m[2] or '').split(',') if m else []):
            if ':' in part:
                a, b = part.split(':')
                words[int(a)] = int(b, 0)
            elif part.strip():
                words[i] = int(part, 0)
        return (int(m[1]) if m else 0), words

    head = lambda sid: raw[sid].split('Effects:')[0]
    data = json.load(open(os.path.join(HERE, 'talents_data.json'), encoding='utf8'))
    out = {}
    for cls, trees in data.items():
        abilities = {}
        for item in re.split(r'[|\n]', MAP[cls]):
            key, ladder, _ = item.split()
            ids = [ladders[cls + '.' + ladder][-1]]
            if key in TRIGGERED:
                ids.append(ladders[cls + '.' + TRIGGERED[key]][-1])
            abilities[key] = [flags(head(i)) for i in ids]
        for key, ladder, _, _ in HEALS.get(cls, []):
            top = ladders[cls + '.' + ladder][-1]
            abilities[key] = [flags(head(top))]
            if key in ('penance', 'holy_shock'):  # the bolt has class flags of its own
                refs = re.search(r'RefIDs: \[\]int32\{([^}]*)\}', raw[top])
                abilities[key] += [flags(head(int(refs[1].split(',')[1])))] if refs else []
        out[cls] = {}
        for ti, tree in enumerate(trees):
            for idx, t in enumerate(tree['talents']):
                body = raw.get(t['spellId'])
                if body is None:
                    print('no upstream data for talent', cls, t['fieldName'])
                    continue
                h, n = head(t['spellId']), t['maxPoints']
                attr = re.search(r'Attr: \[17\]uint32\{0: (0x[0-9a-f]+)', h)
                row = dict(at=[ti, idx], v=[], mods=[], auras=[])
                passive = bool(attr and int(attr[1], 16) & 0x40) or t['fieldName'] == 'shadowform'
                if not passive:
                    row.update(cd=r4(max(num(h, 'CooldownMs'), num(h, 'CategoryCooldownMs')) / 1000), dur=r4(max(0, num(h, 'DurationMs')) / 1000))
                if num(h, 'EquipClass'):
                    row['equip'] = [int(num(h, 'EquipClass')), int(num(h, 'EquipSubclass')), int(num(h, 'EquipInvType'))]
                lines = [l for l in body.split('\n') if l.strip().startswith('{ID:')]
                for j, line in enumerate(lines):
                    curve = curves.get(t['spellId'], [])
                    vals = [r4(x) for x in (curve[j] if j < len(curve) else [num(line, 'BasePoints')] * n)]
                    vals += [vals[-1]] * (n - len(vals))
                    row['v'].append(vals)
                    if not passive and not any(vals) and num(line, 'PPL'):  # grows with the caster's level from nothing
                        row.setdefault('perLevel', [0] * len(lines))[j] = r4(num(line, 'PPL'))
                    aura = re.search(r'Aura: dbcenums\.A_(\w+)', line)
                    aura, misc, misc2 = aura[1] if aura else '', int(num(line, 'Misc')), int(num(line, 'Misc2'))
                    if not passive:
                        continue
                    if (aura, misc) in MODS:
                        fam, mask = flags(line)
                        hit = [k for k, fl in abilities.items() if any(fam == f and any(a & b for a, b in zip(mask, w)) for f, w in fl)]
                        if hit:
                            row['mods'].append([MODS[aura, misc], vals, hit])
                    elif aura in AURAS:
                        row['auras'].append([AURAS[aura], misc2 if aura in ('MOD_TOTAL_STAT_PERCENTAGE',) else misc, vals]
                                            + ([misc2] if aura == 'MOD_SPELL_DAMAGE_OF_STAT_PERCENT' else []))
                    elif aura == 'MOD_POWER_COST_SCHOOL_PCT':
                        row['mods'].append(['costPct', vals, [k for k in abilities if k.startswith(('shadow', 'mind', 'devouring'))]])
                out[cls][t['fieldName']] = {k: v for k, v in row.items() if v or k in ('at',)}
    return out


RAW = re.compile(r'^\t\{ID: (\d+), Name: "(?:[^"\\]|\\.)*"(.*?)(?=^\t\{ID: |\Z|^\})', re.S | re.M)


def class_flags(text):
    m = re.search(r'ClassFlags: core.ClassFlags\{Family: (\d+)(?:, Mask: \[4\]uint32\{([^}]*)\})?', text)
    words = [0] * 4
    for i, part in enumerate((m[2] or '').split(',') if m else []):
        if part.strip():
            at, value = part.split(':') if ':' in part else (i, part)
            words[int(at)] = int(value, 0)
    return (int(m[1]) if m else 0), words


CREATURES = {0: 'beast', 1: 'dragonkin', 2: 'demon', 3: 'elemental', 4: 'giant', 5: 'undead', 6: 'humanoid', 8: 'mechanical'}
SCHOOL_STATS = {2: 'HolySP', 4: 'FireSP', 8: 'NatureSP', 16: 'FrostSP', 32: 'ShadowSP', 64: 'ArcaneSP'}
RESISTANCES = {4: 'FireResist', 8: 'NatureResist', 16: 'FrostResist', 32: 'ShadowResist', 64: 'ArcaneResist'}


# Set bonuses that restore a resource: {set: (pieces, [(listens to, proc spell, restoring spell, key)])}. From items_sets.go.
SUDDEN_INSIGHT = [('s', 450527, 450554, 'mana')]
AUTO_INSIGHT = [('m', 450577, 450554, 'mana'), ('r', 450577, 450554, 'mana')]
WILDHEART = [('s', 450608, 27782, 'mana'), ('m', 450608, 27784, 'energy')]
SET_PROCS = {181: (5, SUDDEN_INSIGHT), 1671: (4, SUDDEN_INSIGHT), 182: (5, SUDDEN_INSIGHT), 1675: (4, SUDDEN_INSIGHT),
             186: (5, AUTO_INSIGHT), 1669: (4, AUTO_INSIGHT), 185: (5, WILDHEART), 1667: (4, WILDHEART)}


AREAS = {1: 'forest', 2: 'mountain', 3: 'snow', 4: 'desert', 5: 'swamp', 6: 'wasteland', 7: 'haunted', 8: 'cavern', 9: 'volcanic', 10: 'city'}


def zones(db):
    """{area id: [name, terrain, instance type, parent]}. A place inside a zone also counts as that zone's terrain (EV-0315)."""
    rows, out = {z['id']: z for z in db['zones']}, {}
    for id, z in sorted(rows.items(), key=lambda x: x[1]['name']):
        kinds, at = set(), z
        while at:
            kinds.update(AREAS[a] for a in at.get('areaTypes', []) if a in AREAS)
            at = rows.get(at.get('parentZoneId'))
        if kinds:
            out[id] = [z['name'], [a for a in AREAS.values() if a in kinds], z.get('instanceType', 0), z.get('parentZoneId', 0)]
    return out


def set_bonuses(root, ladders, db, spells):
    """Item sets: {id: {name, bonuses: {pieces: {stats, versus, mods}}}}. Bonuses that are procs are left out."""
    raw = {int(m[1]): m[2] for m in RAW.finditer(open(os.path.join(root, 'sim/core/spelldata/spells_auto_gen.go'), encoding='utf8').read())}
    abilities = {}
    for cls, text in MAP.items():
        for item in re.split(r'[|\n]', text):
            key, ladder, _ = item.split()
            abilities[key] = class_flags(raw[ladders[cls + '.' + ladder][-1]].split('Effects:')[0])
        for key, ladder, _, _ in HEALS.get(cls, []):
            abilities[key] = class_flags(raw[ladders[cls + '.' + ladder][-1]].split('Effects:')[0])
    abilities['shifting_power'] = class_flags(raw[1322605].split('Effects:')[0])
    procs = [0]

    def bonus_of(ids):
        bonus = dict(stats={}, versus=[], mods=[])
        add = lambda k, v, to=None: (bonus['stats'] if to is None else to).__setitem__(k, r4((bonus['stats'] if to is None else to).get(k, 0) + v))
        for i in dict.fromkeys(ids):
            for line in (raw.get(i) or '').split('\n'):
                aura = re.search(r'Aura: dbcenums\.A_(\w+)', line)
                if not line.strip().startswith('{ID:') or not aura:
                    continue
                aura, v, misc = aura[1], num(line, 'BasePoints'), int(num(line, 'Misc'))
                if aura == 'MOD_STAT':
                    for k in (['Str', 'Agi', 'Sta', 'Int', 'Spi'] if misc < 0 else [['Str', 'Agi', 'Sta', 'Int', 'Spi'][misc]]):
                        add(k, v)
                elif aura == 'MOD_DAMAGE_DONE':
                    if misc & 126 == 126:
                        add('SpellDmg', v)
                    elif misc in SCHOOL_STATS:
                        add(SCHOOL_STATS[misc], v)
                elif aura == 'MOD_HEALING_DONE':
                    add('Healing', v)
                elif aura == 'MOD_RATING':
                    for mask, key, per in ((224, 'Hit', 10), (1792, 'Crit', 14), (8388608, 'Exp', 10)):
                        if misc & mask:
                            add(key, v / per)
                elif aura in ('MOD_HIT_CHANCE', 'MOD_WEAPON_CRIT_PERCENT', 'MOD_SPELL_HIT_CHANCE', 'MOD_SPELL_CRIT_CHANCE', 'MOD_CRIT_PCT'):
                    # The catalogue has one crit and one hit, so a bonus to spells and weapons counts once
                    key = 'Hit' if 'HIT' in aura else 'Crit'
                    bonus['stats'][key] = max(bonus['stats'].get(key, 0), v)
                elif aura in ('MOD_MELEE_RANGED_HASTE_2', 'MOD_CASTING_SPEED_NOT_STACK'):
                    bonus['stats']['Haste'] = max(bonus['stats'].get('Haste', 0), v)
                elif aura == 'MOD_ATTACK_POWER':
                    add('AP', v)
                elif aura == 'MOD_POWER_REGEN' and misc == 0:
                    add('MP5', v)
                elif aura == 'MOD_SKILL' and misc == 95:
                    add('Def', v)
                elif aura in ('MOD_RESISTANCE', 'MOD_ARMOR_NO_MODS'):
                    if misc & 1:
                        add('Armor', v)
                    for bit, key in RESISTANCES.items():
                        if misc & bit:
                            add(key, v)
                elif aura in ('MOD_BLOCK_PERCENT', 'MOD_EXPERTISE'):
                    add('Block' if 'BLOCK' in aura else 'Exp', v)
                elif aura in ('MOD_MELEE_ATTACK_POWER_VERSUS', 'MOD_DAMAGE_DONE_CREATURE', 'MOD_FLAT_SPELL_DAMAGE_VERSUS'):
                    bonus['versus'].append(dict(mobs=[n for b, n in CREATURES.items() if misc >> b & 1], stats={'AP' if 'ATTACK' in aura else 'SpellDmg': r4(v)}))
                elif (aura, misc) in MODS:
                    fam, mask = class_flags(line)
                    hit = [k for k, (f, w) in abilities.items() if f == fam and any(a & b for a, b in zip(mask, w))]
                    if hit:
                        bonus['mods'].append([MODS[aura, misc], r4(v), hit])
                elif 'PROC' in aura:
                    procs[0] += 1
        st = bonus['stats']
        if st.get('SpellDmg') and st.get('SpellDmg') == st.get('Healing'):
            st['SP'] = st.pop('SpellDmg')
            st.pop('Healing')
        return bonus

    def proc_row(on, trigger, restores, key):
        text, rate = raw[restores], raw[trigger].split('Effects:')[0]
        ticks = num(text, 'DurationMs') / num(text, 'PeriodMs') if 'PeriodMs' in text else 1
        row = dict(on=on, name=spells[restores]['name'])
        row[key] = r4(num(text, 'BasePoints') * ticks)
        row.update(ppm=r4(num(rate, 'RPPM')) if 'RPPM' in rate else None, pct=None if 'RPPM' in rate else r4(num(rate, 'ProcChance')))
        return {k: v for k, v in row.items() if v is not None}

    used = {i['setId']: i['setName'] for i in db['items'] if i.get('setId')}
    out = {}
    for folder in {os.path.dirname(f) for f in glob.glob(os.path.join(root, 'sim/*/*.go')) + glob.glob(os.path.join(root, 'sim/common/*/*.go'))}:
        code = '\n'.join(re.sub(r'^\s*//.*$', '', open(f, encoding='utf8').read(), flags=re.M) for f in glob.glob(os.path.join(folder, '*.go')) if not f.endswith('_test.go'))
        named = {m[1]: int(m[2]) for m in re.finditer(r'\b(\w+)\s*=\s*spelldata\.MustFind\((\d+)\)', code)}
        blocks = [(int(m[1] or m[2]), m[3]) for m in re.finditer(
            r'(?:NewItemSet\(core\.ItemSet\{\s*(?:Name:[^\n]*\n\s*)?ID:\s*(\d+),|New\w*ItemSet\((\d+), )(.*?)(?=^\}\)|^\t\}\))', code, re.S | re.M)]
        for m in re.finditer(r'^func (\w+)\(id int32, name string\) \*core\.ItemSet \{(.*?)^\}', code, re.S | re.M):
            body = re.sub(r'^\t', '', m[2], flags=re.M)
            blocks += [(int(i), body) for i in re.findall(m[1] + r'\((\d+), "', code)]
        for sid, body in blocks:
            parts = re.split(r'^\t\t(\d+):', body, flags=re.M)
            for pieces, text in zip(parts[1::2], parts[2::2]):
                ids = [int(x) for x in re.findall(r'\b(\d{4,7})\b', text)] + [named[w] for w in re.findall(r'\b\w+\b', text) if w in named]
                bonus = bonus_of(ids)
                bonus = {k: v for k, v in bonus.items() if v}
                if bonus and sid in used:
                    out.setdefault(sid, dict(name=used[sid], bonuses={}))['bonuses'][int(pieces)] = bonus
    for sid, (pieces, rows) in SET_PROCS.items():
        if sid in used:
            out.setdefault(sid, dict(name=used[sid], bonuses={}))['bonuses'].setdefault(pieces, {})['procs'] = [proc_row(*r) for r in rows]
    # Manaflare Regalia, 5 pieces: +5% Fingers of Frost, Arcane Power 60 sec sooner, Combustion lasts one crit longer. Written by hand in mage/items.go
    if 2098 in used:
        out[2098]['bonuses'][5] = dict(talents=dict(fingersOfFrost=5, arcanePower=-60, combustion=1))
    # Rotmender's Raiment, 5 pieces: 40 health every 3 sec for 15 sec, 1.6 times a minute on the cast time of healing spells (EV-0341)
    if 2133 in out:
        out[2133]['bonuses'][5] = dict(healProc=dict(ppm=1.6, heal=200))
    print(f'{len(out)} of {len(used)} item sets have bonuses the simulator can apply, {procs[0]} set procs left out')
    # Equipment that changes named abilities: idols, librams, totems and a few others
    items = {}
    for i in db['items']:
        mods = bonus_of([e['buffId'] for e in i.get('itemEffects', []) if e.get('buffId') and 'onUse' not in e and 'proc' not in e])['mods']
        for e in i.get('itemEffects', []): # Totem of the Storm: flat damage on named spells
            for line in (raw.get(e.get('buffId')) or '').split('\n'):
                if 'A_OVERRIDE_CLASS_SCRIPTS' in line and 'Misc: 4554' in line:
                    mods.append(['dmgFlat', num(line, 'BasePoints'), ['lightning_bolt', 'chain_lightning']])
        if mods:
            items[i['id']] = mods
    return dict(sorted(out.items())), dict(sorted(items.items()))


def talent_ranks(spells, ladders):
    """Level-ranked spells that only exist through a talent, an aspect or a pet."""
    def rows(name, fn):
        return [dict(minLvl=max(1, s['lvl']), **fn(s)) for s in sorted((spells[i] for i in ladders[name]), key=lambda s: s['lvl'])]

    def hit(s):
        e, row = find(s, *HIT), {}
        add_direct(row, e)
        row['cast'] = r4(s['cast'])
        row['cost'] = r4(s['cost'])
        return row
    rap = lambda s: dict(rap=r4(find(s, 'MOD_RANGED_ATTACK_POWER')['bp']))
    return dict(
        aspectOfTheHawk=rows('hunter.AspectOfTheHawk', rap), trueshotAura=rows('hunter.TrueshotAura', rap),
        firebolt=rows('warlock.Firebolt', hit), lashOfPain=rows('warlock.LashOfPain', hit),
        instantPoison=rows('rogue.InstantPoison', hit),
        battleShoutBook=(lambda e: dict(ap=r4(e['bp'])))(find(spells[25289], 'MOD_ATTACK_POWER')), # rank 7, from a book
        battleShout=[r for r in rows('warrior.BattleShout', lambda s: dict(ap=r4(find(s, 'MOD_ATTACK_POWER')['bp']), grow=r4(find(s, 'MOD_ATTACK_POWER')['ppl'])))],
        iceBarrier=rows('mage.IceBarrier', lambda s: dict(mana=r4(s['cost']), manaPct=r4(s['pct']))))


def pet_families(root, spells, ladders):
    """What each hunter pet family adds to its damage, and the abilities it uses. The ones left out change no damage."""
    src = open(os.path.join(root, 'sim/hunter/pet_families_auto_gen.go'), encoding='utf8').read()
    families, moves = {}, {}
    for key, name, passive, abilities in re.findall(r'"(\w+)":\s+\{Name: "([^"]+)", Passive: spelldata\.Ranked\((\d+)\), Abilities: \[\]spelldata\.Ladder\{([^}]*)\}', src):
        damage = find(spells[int(passive)], 'MOD_DAMAGE_PERCENT_DONE')
        families[key] = dict(name=name, dmgPct=r4(damage['bp']) if damage else 0, moves=[])
        for ladder in re.findall(r'spellData\.(\w+)Triggered', abilities):
            if ladder not in moves:
                rows = []
                for sp in sorted((spells[i] for i in ladders[f'hunter.{ladder}Triggered']), key=lambda x: x['lvl']):
                    row = dict(minLvl=max(1, sp['lvl']), cost=r4(sp['cost']), cd=r4(sp['cd']))
                    hit, tick, armor, ap, haste = find(sp, *HIT), find(sp, 'PERIODIC_DAMAGE'), find(sp, 'MOD_ARMOR_NO_MODS'), find(sp, 'MOD_ATTACK_POWER'), find(sp, 'MOD_MELEE_HASTE_3')
                    if hit:
                        add_direct(row, {**hit, 'sp': 0})
                        if hit['chain'] > 1:
                            row['targets'] = hit['chain']
                    elif tick:
                        row.update(tick=r4(tick['bp']), every=r4(tick['every']), dur=r4(sp['dur']))
                    elif armor:
                        row.update(armor=-r4(armor['bp']), dur=r4(sp['dur']))
                    elif ladder == 'FuriousHowl':
                        row.update(ap=r4(ap['bp']), dur=r4(sp['dur']))
                        grow(row, ap, 'ap')
                    elif haste:
                        row.update(haste=r4(haste['bp']), dur=r4(sp['dur']))
                    else: # Growl, Cower, Prowl, Dash, Dive, Charge, Shell Shield
                        break
                    if sp['most'] > 1: # held while only one enemy is up (EV-0187)
                        row['many'] = 1
                    rows.append(row)
                school = {1: 'Physical', 4: 'Fire', 8: 'Nature'}[sp['school']]
                moves[ladder] = dict(name=sp['name'], school=school, ranks=rows) if rows else None
            if moves[ladder]:
                families[key]['moves'].append(ladder)
    return families, {k: v for k, v in moves.items() if v}


def heal_effect(key, s, spells):
    """What a heal's cast lands: its own effect, or the one on the spell it triggers."""
    if key == 'swiftmend':  # takes the size of the HoT on the target (EV-0274)
        return None
    if key == 'prayer_of_mending':  # each jump heals for the first dummy effect
        return s['effects'][0]
    if key == 'power_word_shield':
        return find(s, 'SCHOOL_ABSORB')
    if key == 'lights_vigil':  # the heal when a Holy Shock ends the vigil
        return next(find(spells[i], 'HEAL') for i in s['refs'] if find(spells[i], 'HEAL'))
    if key in ('penance', 'holy_shock'):  # one bolt; the damage half is named first
        return find(spells[s['refs'][1]], 'HEAL')
    return find(s, 'HEAL')


def heals(spells, ladders):
    out = {}
    for cls, rows in HEALS.items():
        out[cls] = {}
        for key, ladder, name, icon in rows:
            ranks = []
            for s in sorted((spells[i] for i in ladders[cls + '.' + ladder]), key=lambda s: s['lvl']):
                row = dict(rank=len(ranks) + 1, minLvl=max(1, s['lvl']), cast=r4(s['cast']), mana=r4(s['cost']))
                if s['pct']:
                    row['manaPct'] = r4(s['pct'])
                if s['cd']:
                    row['cd'] = r4(s['cd'])
                direct = heal_effect(key, s, spells)
                if direct:
                    add_direct(row, direct)
                    if key == 'chain_heal':
                        row['amp'] = r4(direct['amp'])
                hot = find(s, 'PERIODIC_HEAL')
                if hot:
                    row['hotDur'] = r4(s['dur'])
                    row['maxLvl'] = int(hot['to'])
                    row['hot'], row['hotSp'] = r4(hot['bp'] * s['dur'] / hot['every']), r4(hot['sp'] * s['dur'] / hot['every'])
                ranks.append(row)
            out[cls][key] = dict(name=name, icon=icon, ranks=ranks)
    return out


def stance_threat(root):
    src = open(os.path.join(root, 'sim/core/spelldata/spells_auto_gen.go'), encoding='utf8').read()
    out = {}
    for key, (sid, mask) in STANCE_THREAT.items():
        body = re.search(r'^\t\{ID: %d, .*?(?=^\t\{ID: )' % sid, src, re.S | re.M)[0]
        out[key] = next(num(l, 'BasePoints') for l in body.split('\n') if 'A_MOD_THREAT,' in l and int(num(l, 'Misc')) == mask)
    return out


def creature_dps(root):
    src = open(os.path.join(root, 'sim/core/base_stats_auto_gen.go'), encoding='utf8').read()
    block = src[src.index('CreatureStatsByLevel = '):]
    return [0] + [r4(float(d)) for l, d in re.findall(r'^\t(\d+):\s+\{Health: [\d.]+, Armor: [\d.]+, AutoAttackDps: ([\d.]+)', block, re.M) if int(l) <= 60]


def mana_recovery(spells, db, ladders):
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
        manaTide=[dict(minLvl=max(40, spells[a]['lvl']), id=a, mana=r4(spells[a]['cost']), restored=r4(int(spells[a]['dur'] / find(spells[b], 'PERIODIC_ENERGIZE')['every']) * find(spells[b], 'PERIODIC_ENERGIZE')['bp']),
                       cd=r4(spells[a]['cd'])) for a, b in zip(ladders['shaman.ManaTideTotem'], ladders['shaman.ManaTideTotemTriggered'])],
        shieldSpecPct=r4(spells[1310925]['effects'][0]['bp']),
        mageArmor=dict(minLvl=armor['lvl'], casting=r4(find(armor, 'MOD_MANA_REGEN_INTERRUPT')['bp'] / 100)))


STAT_KEYS = dict(Strength='Str', Agility='Agi', Stamina='Sta', Intellect='Int', Spirit='Spi', HealingPower='Healing',
                 SpellDamage='SP', ArcaneDamage='ArcaneSP', FireDamage='FireSP', FrostDamage='FrostSP', HolyDamage='HolySP',
                 NatureDamage='NatureSP', ShadowDamage='ShadowSP', SpellPiercing='SpellPen', AttackPower='AP', Armor='Armor', ArmorNoMods='Armor', BonusArmor='Armor',
                 DefenseRating='Def', BlockValue='BlockValue',
                 Health='HP', Mana='Mana', MP5='MP5', HP5='HP5', HitRating='Hit', CritRating='Crit')
STAT_NAMES = dict(Str='Strength', Agi='Agility', Sta='Stamina', Int='Intellect', Spi='Spirit', SP='Spell Damage', AP='Attack Power',
                  Crit='% Critical Strike', Hit='% Hit', MP5='Mana every 5 sec', HP5='Health every 5 sec', HP='Health',
                  Healing='Healing', RAP='Ranged Attack Power', Armor='Armor', ArcaneSP='Arcane Damage', FireSP='Fire Damage', FrostSP='Frost Damage', HolySP='Holy Damage',
                  NatureSP='Nature Damage', ShadowSP='Shadow Damage', SpellPen='Spell Piercing')
RATING = {'Hit': 10, 'Crit': 14}
CLASSES = {1: 'warrior', 2: 'paladin', 3: 'hunter', 4: 'rogue', 5: 'priest', 7: 'shaman', 8: 'mage', 9: 'warlock', 11: 'druid'}


def stats_of(item, stat):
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


def stat_names(root):
    proto = open(os.path.join(root, 'proto/common.proto'), encoding='utf8').read()
    return {int(b): a for a, b in re.findall(r'Stat(\w+) = (\d+);', re.search(r'enum Stat \{(.*?)\n\}', proto, re.S)[1])}


def consumables(root, db, spells, ladders):
    """Correct the consumables in buffs_data.json and add the missing food, elixirs, flasks, scrolls, oils and imbues."""
    stat = stat_names(root)
    icons = {c['id']: c['icon'] for c in db['itemIcons']}
    raw = open(BUFFS, encoding='utf8', newline='').read()
    mine = json.loads(raw)
    by_item = {b['itemId']: b for b in mine.values() if b.get('itemId')}
    seen = set()
    added = updated = 0

    for item in sorted(db['consumables'], key=lambda c: (c.get('type', 0), c.get('lvl', 0), c['id'])):
        kind, old, stats = item.get('type', 0), by_item.get(item['id']), stats_of(item, stat)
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
    class_buffs(mine, spells, ladders)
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


# Class buffs by rank: buff id -> (spell ladder, stats its amount raises)
CLASS_BUFFS = {
    'buff_fortitude': ('priest.PowerWordFortitude', ('Sta',)), 'buff_intellect': ('mage.ArcaneIntellect', ('Int',)),
    'buff_motw': ('druid.MarkOfTheWild', ('Str', 'Agi', 'Sta', 'Int', 'Spi')), 'buff_battle_shout': ('warrior.BattleShout', ('AP',)),
    'buff_might': ('paladin.BlessingOfMight', ('AP',)), 'buff_wisdom': ('paladin.BlessingOfWisdom', ('MP5',)),
    'buff_divine_spirit': ('priest.DivineSpirit', ('Spi',)), 'buff_blood_pact': ('warlock.BloodPact', ('Sta',)),
    'buff_trueshot': ('hunter.TrueshotAura', ('RAP',)),
}


def describe(stats):
    return ', '.join(f"{v:+g}{'' if STAT_NAMES.get(k, k).startswith('%') else ' '}{STAT_NAMES.get(k, k)}" for k, v in stats.items())


def class_buffs(mine, spells, ladders):
    """Give each class buff the stats of every rank; the page uses the best one for the player's level."""
    for key, (ladder, keys) in CLASS_BUFFS.items():
        ranks = []
        for s in sorted((spells[i] for i in ladders[ladder]), key=lambda s: s['lvl']):
            e = find(s, 'MOD_STAT', 'MOD_ATTACK_POWER', 'MOD_RANGED_ATTACK_POWER', 'PERIODIC_ENERGIZE')
            stats = {k: r4(e['bp']) for k in keys} if e else {}
            armor = find(s, 'MOD_ARMOR_NO_MODS')
            if armor:
                stats['Armor'] = r4(armor['bp'])
            ranks.append(dict(level=max(1, s['lvl']), stats=stats))
        mine[key].update(level=ranks[0]['level'], stats=ranks[0]['stats'], ranks=ranks,
                         desc=mine[key]['desc'].split(':')[0].split(' (')[0] + ': raises ' + ', '.join(STAT_NAMES.get(k, k) for k in ranks[-1]['stats']) + ' (rank follows your level)')
    for a, b in (('buff_lotp', 'buff_moonkin'), ('buff_moonkin', 'buff_lotp')):
        mine[a]['conflictsWith'] = sorted(set(mine[a].get('conflictsWith', [])) | {b})
        mine[a]['desc'] = 'Druid Aura: +3% critical strike chance with attacks and spells. Does not stack with the other Druid crit aura.'


SLOTS = {1: 'head', 2: 'neck', 3: 'shoulders', 4: 'back', 5: 'chest', 6: 'wrist', 7: 'hands', 8: 'waist', 9: 'legs', 10: 'feet', 14: 'relic'}


def enchants(root, db):
    """Rebuild enchants_data.json. Procs (Crusader, Fiery Weapon...) carry no stats: the simulator rolls them."""
    path = os.path.join(HERE, 'enchants_data.json')
    raw = open(path, encoding='utf8', newline='').read()
    stat = stat_names(root)
    old = {}
    for e in json.loads(raw):
        old[e['effectId'], tuple(e['slots']), e.get('enchantType', 0)] = e
    rows = []
    for e in db['enchants']:
        types = [e.get('type', 0)] + e.get('extraTypes', [])
        slots = ['mainhand', 'offhand'] if types[0] == 13 else [SLOTS[t] for t in types if t in SLOTS]
        kind = e.get('enchantType', 0)
        was = old.get((e['effectId'], tuple(slots), kind), {})
        stats = stats_of(e, stat)
        if stats.get('SP') and stats.get('Healing'):  # SP raises both; Healing holds only what is left over
            stats['Healing'] = r4(max(0, stats['Healing'] - stats['SP']))
            if not stats['Healing']:
                del stats['Healing']
        if e.get('weaponDamage'):
            stats['WeaponDmg'] = e['weaponDamage']
        pseudo = e.get('unitStats', {}).get('pseudoStats', [])
        for key, i in (('Dodge', 4), ('Parry', 5), ('BlockPct', 16), ('Haste', 20)):
            if i < len(pseudo) and pseudo[i]:
                stats[key] = r4(pseudo[i])
        keep = {k: v for k, v in was.get('stats', {}).items() if k == 'Speed'}  # run speed is not in the stat list
        row = dict(effectId=e['effectId'], name=e['name'], shortName=was.get('shortName', e['name'].split(' - ')[-1]),
                   icon=e.get('icon') or was.get('icon', ''), slots=slots, stats={**stats, **keep},
                   summary=', '.join(f'{v:+g} {k}' for k, v in stats.items()) or was.get('summary', '') or e['name'],
                   quality=e.get('quality', 1), reqLvl=min(60, e.get('lvl') or (60 if e.get('quality', 1) >= 3 else 0)), enchantType=kind,
                   spell=(e.get('applySpellIds') or [e.get('spellId', 0)])[0])  # how Wowhead's gear planner names it
        if not e.get('sources') and not e.get('lvl') and not e.get('itemId') and e['effectId'] >= 7000:
            row['noSource'] = True  # nobody teaches or drops it: still selectable, never picked automatically
        classes = [CLASSES[c] for c in e.get('classAllowlist', []) if c in CLASSES]
        if classes:
            row['classes'] = classes
        rows.append(row)
    text = json.dumps(rows, ensure_ascii=False, indent=2 if raw.lstrip()[1:2] == '\n' or '\n  ' in raw[:20] else None) + ('\n' if raw.endswith('\n') else '')
    with open(path, 'w', encoding='utf8', newline='') as f:
        f.write(text.replace('\n', '\r\n') if '\r\n' in raw else text)
    return len(rows)


PROC_SCHOOL = {1: 'Physical', 2: 'Holy', 4: 'Fire', 8: 'Nature', 16: 'Frost', 32: 'Shadow', 64: 'Arcane'}


# Chance-on-hit effects the database leaves out or gives no rate: item -> (spell, procs per minute). Rates from tools/database/overrides/weapon_procs.go
# where it has one. "assumed": nobody has measured it. 172 measured rates in that file cluster at 1, 2 and 3: small effects 2, those of more than
# 4.5 damage a level 1
UNLISTED_PROCS = {
    279876: (1309315, 2), 2000: (18091, 1), 6738: (16403, 1), 8224: (16403, 1), # Plaguefang and Archeus measured (EV-0153); Bleeding Crescent observed, Silithid Ripper shares its spell
    5182: (18092, 0.5), 17704: (16407, 1.2), # Shiver Blade, Edge of Winter: vanilla rates
    3854: (13439, 3), # Frost Tiger Blade, assumed: Winter's Bite has the same spell and 3 (EV-0186)
    1387: (1312438, 1), 11603: (1320808, 1), 284667: (1316865, 1), # assumed, large: Ghoulfang, Vilerend Slicer, Flame Seared Sword
    286537: (1320498, 2), 2263: (14119, 2), 5815: (20869, 2), 282551: (1314011, 2), 1986: (18090, 2), 9511: (13486, 2), 260186: (16784, 2), # assumed: Thunderstomp's Horn, Phytoblade, Glacial Stone, Golem Fist, Gutrender, Bloodletter Scalpel, Darkblade
    18671: (13442, 2), 282632: (1314069, 2), 9423: (13533, 1), 9465: (1293005, 2), 11607: (15280, 2), # assumed: Baron Charr's Sceptre, Scalding Staff, The Jackhammer, Digmaster 5000, Dark Iron Sunderer
}


def item_effects(root, db, spells):
    """Equipment effects: damage procs, buff procs and on-use buffs. on: w = hits with that weapon, a = melee and ranged
    hits, m = melee hits, r = ranged hits, s = harmful spells, d = any attack or harmful spell, t = being hit. Rates: ppm or pct. What a row does: dmg = a hit,
    tick = damage every `every` sec for dur sec, armor = armor taken off the target (stacks), extra = extra main-hand attacks,
    stats = a buff, mana or energy = given back."""
    src = open(os.path.join(root, 'sim/common/forever/stat_bonus_procs_auto_gen.go'), encoding='utf8').read()
    names, out = stat_names(root), {}
    listed = {}
    for call, args, body in re.findall(r'^\tshared\.NewSpellData(DamageProc|Proc)\(shared\.SpellDataProc\{([^\n]*)\},\n(.*?)^\t\t\}\)', src, re.S | re.M):
        trigger = re.search(r'TriggerSpellID: (\d+)', args)
        buff = re.search(r'BuffSpellID: (\d+)', args)
        for item in re.findall(r'ItemID: (\d+)', body):
            listed.setdefault(int(item), []).append((call, int(trigger[1]), int((buff or trigger)[1])))

    def listener(flags):
        if flags & 0x222A8:
            return 't'
        if flags & 0x10000 and not flags & 0x154:
            return 's'
        if flags & 0x10000 and flags & 0x14:
            return 'd'
        return 'a' if flags & 0x140 and flags & 0x14 else 'r' if flags & 0x140 else 'm' if flags & 0x14 else ''

    def stats(raw):
        res = {}
        for k, v in raw.items():
            name = names.get(int(k))
            key = 'Haste' if name == 'HasteRating' else 'RAP' if name == 'RangedAttackPower' else STAT_KEYS.get(name)
            if key in ('Str', 'Agi', 'Int', 'Spi', 'SP', 'AP', 'RAP', 'Hit', 'Crit', 'Haste') or (key or '').endswith('SP'):
                res[key] = r4(v / {'Hit': 10, 'Crit': 14, 'Haste': 10}.get(key, 1))
        return res

    def does(buff):
        """What a spell does to the fight, for the effects the lists above do not name."""
        row, hit, tick, extra, armor = {}, find(buff, *HIT), find(buff, *TICK), find(buff, 'ADD_EXTRA_ATTACKS'), find(buff, 'MOD_ARMOR_NO_MODS')
        if extra:
            return dict(extra=int(extra['bp']))
        if hit and hit['bp'] > 0:
            row.update(dmg=r4(hit['bp']), vary=r4(hit['var']))
            if hit['sp'] > 0:
                row['sp'] = r4(hit['sp'])
        if tick and tick['bp'] > 0 and tick['every'] > 0:
            row.update(tick=r4(tick['bp']), every=r4(tick['every']), dur=r4(buff['dur']))
        if armor and armor['bp'] < 0 and buff['dur'] > 0:
            row.update(armor=r4(-armor['bp']), dur=r4(buff['dur']))
        st = {}
        for key, *auras in (('Crit', 'MOD_CRIT_PCT', 'MOD_SPELL_CRIT_CHANCE', 'MOD_CRIT_CHANCE_FOR_CASTER'), ('Hit', 'MOD_HIT_CHANCE', 'MOD_SPELL_HIT_CHANCE'),
                            ('MeleeHaste', 'MOD_MELEE_HASTE_3', 'MOD_RANGED_HASTE'), ('CastHaste', 'MOD_CASTING_SPEED_NOT_STACK')):
            e = find(buff, *auras)
            if e and 0 < e['bp'] <= 100:
                st[key] = r4(e['bp'])
        if st and not row and buff['dur'] > 0:
            row.update(stats=st, dur=r4(buff['dur']))
        if row:
            row.update(name=buff['name'], school=PROC_SCHOOL.get(buff['school'], 'Physical'))
        return row

    for item in db['items']:
        rows, rate = [], item.get('procRate') or {}
        for e in item.get('itemEffects', []):
            buff = spells.get(e.get('buffId'))
            raw = (e.get('scalingOptions') or {}).get('0', {}).get('stats', {})
            st = stats(raw)
            # The entry leaves out the speed its spell gives as well (Ragehammer's Enrage)
            for key, *auras in (('MeleeHaste', 'MOD_MELEE_HASTE_3', 'MOD_RANGED_HASTE'), ('CastHaste', 'MOD_CASTING_SPEED_NOT_STACK')) if st and buff else ():
                speed = find(buff, *auras)
                if speed and 0 < speed['bp'] <= 100 and 'Haste' not in st and key not in st:
                    st[key] = r4(speed['bp'])
            if 'onUse' in e and e.get('effectDurationMs', 0) > 0:
                if not raw and buff:
                    crit = find(buff, 'MOD_CRIT_PCT', 'MOD_SPELL_CRIT_CHANCE')
                    st = {'Crit': r4(crit['bp'])} if crit and crit['bp'] > 0 else {}
                if st and e['onUse'].get('cooldownMs'):
                    rows.append(dict(use=1, stats=st, dur=e['effectDurationMs'] / 1000, cd=e['onUse']['cooldownMs'] / 1000))
            elif 'onUse' in e and buff and find(buff, 'ENERGIZE') and e['onUse'].get('cooldownMs') and find(buff, 'ENERGIZE').get('misc', 0) == 0:
                rows.append(dict(use=1, mana=r4(find(buff, 'ENERGIZE')['bp']), cd=e['onUse']['cooldownMs'] / 1000))
            elif 'proc' in e and st:
                trig = re.search(r'\((\d+)\)$', e.get('buffName', ''))
                spell = spells.get(int(trig[1])) if trig else None
                on = listener(spell['flags']) if spell else ''
                weapon = item.get('type') in (13, 14)
                row = dict(on=on or ('w' if weapon else ''), stats=st, dur=e.get('effectDurationMs', 0) / 1000)
                if rate.get('rate'):
                    row['ppm' if rate['kind'] == 1 else 'pct'] = r4(rate['rate'])
                elif e['proc'].get('ppm'):
                    row['ppm'] = r4(e['proc']['ppm'])
                elif e['proc'].get('procChance'):
                    row['pct'] = r4(e['proc']['procChance'] * 100)
                if e['proc'].get('icdMs'):
                    row['icd'] = e['proc']['icdMs'] / 1000
                if row['on'] and row['dur'] > 0 and ('ppm' in row or 'pct' in row):
                    rows.append(row)
        for call, trig, buff in listed.get(item['id'], []):
            hit = find(spells[buff], *HIT) if buff in spells else None
            if call != 'DamageProc' or not hit or not hit['bp']:
                continue
            spell = spells[trig]
            row = dict(on=listener(spell['flags']) or 'w', name=spells[buff]['name'], school=PROC_SCHOOL.get(spells[buff]['school'], 'Physical'),
                       dmg=r4(hit['bp']), vary=r4(hit['var']))
            if rate.get('rate'):
                row['ppm' if rate['kind'] == 1 else 'pct'] = r4(rate['rate'])
            elif row['on'] != 'w' and spell['chance']:
                row['pct'] = r4(min(100, spell['chance']))
            else:
                continue
            if spell['icd']:
                row['icd'] = spell['icd']
            rows.append(row)
        # Effects the lists above leave out: extra attacks, bleeds and poisons, armor debuffs, speed and damage on use
        for e in item.get('itemEffects', []) if not rows else []:
            buff = spells.get(e.get('buffId'))
            row = does(buff) if buff else {}
            if not row:
                continue
            if 'onUse' in e:
                target = item['id'] not in (4984, 11808) # Skull of Impending Doom and Circle of Flame burn their wearer
                if target and e['onUse'].get('cooldownMs') and 'extra' not in row and 'armor' not in row:
                    rows.append(dict(use=1, **row, cd=e['onUse']['cooldownMs'] / 1000))
            elif 'proc' in e:
                trig = re.search(r'\((\d+)\)$', e.get('buffName', ''))
                spell = spells.get(int(trig[1])) if trig else None
                row = dict(on=(listener(spell['flags']) if spell else '') or ('w' if item.get('type') in (13, 14) else ''), **row)
                if rate.get('rate'):
                    row['ppm' if rate['kind'] == 1 else 'pct'] = r4(rate['rate'])
                elif e['proc'].get('ppm'):
                    row['ppm'] = r4(e['proc']['ppm'])
                elif e['proc'].get('procChance'):
                    row['pct'] = r4(e['proc']['procChance'] * 100)
                if e['proc'].get('icdMs'):
                    row['icd'] = e['proc']['icdMs'] / 1000
                if 'armor' in row:
                    row['stacks'] = max(1, e.get('maxCumulativeStacks', 1))
                if row['on'] and ('ppm' in row or 'pct' in row):
                    rows.append(row)
        if item['id'] in (13353, 17067): # Summon Skeleton 17490 (EV-0217): 2 sec of level 60 creature damage a swing, before armor. 103 on average counts misses and glancing blows
            rows.append(dict(use=1, pet=1, name='Summoned Skeleton', school='Physical', tick=103, every=2, dur=60, cd=900))
        # Summons fight on their own: pet = 1 leaves out the owner's stats and misses. Average damage of a summon in wowsims, misses and glancing blows counted
        if item['id'] == 10455: # Chained Essence of Eranikus: the cloud's tenth tick never comes (EV-0191)
            rows.append(dict(use=1, pet=1, name=spells[12766]['name'], school='Nature', tick=140, every=2, dur=18, cd=600))
        if item['id'] == 10847: # Dragon's Call, a 45 sec cooldown behind its proc (EV-0021): three spits of 300 in 15 sec and a few bites
            rows.append(dict(on='w', pet=1, name='Emerald Dragon Whelp', school='Nature', tick=350, every=5, dur=15, ppm=4.5, icd=45))
        if item['id'] == 16022: # Arcanite Dragonling (EV-0270): 115 a swing before armor, Flame Buffet and Flame Breath. What Flame Buffet adds to other fire damage is not simulated
            rows.append(dict(use=1, pet=1, name='Arcanite Dragonling', school='Physical', tick=69, every=2, dur=60, cd=3600))
            rows.append(dict(use=1, pet=1, name='Arcanite Dragonling (fire)', school='Fire', tick=20, every=2, dur=60, cd=3600))
        if item['id'] == 13382: # Cannonball Runner (EV-0288): six shots that always hit
            rows.append(dict(use=1, pet=1, name='Scarlet Cannon', school='Holy', tick=112, every=1.6, dur=9.6, cd=300))
        if item['id'] == 10725: # Gnomish Battle Chicken (EV-0241): hits for 101 at twice the speed for 10 sec of every 22, and gives its owner 5% attack speed
            rows.append(dict(use=1, pet=1, name='Battle Chicken', school='Physical', tick=76, every=2, dur=90, cd=1800))
            rows.append(dict(use=1, pet=1, name='Battle Squawk', school='Physical', stats=dict(MeleeHaste=5), dur=240, cd=1800))
        if item['id'] == 6909: # Strike of the Hydra: each proc also deals 42 Fire and 14 Frost damage (EV-0136)
            rows[0].update(dmg=56, vary=0)
        if item['id'] == 18371: # Mindtap: 125 mana a second for 10 sec, and 60 less Intellect for 2 min
            rows.append(dict(use=1, mana=1250, cd=420, stats=dict(Int=-60), dur=120))
        if item['id'] == 280573: # Right Tusk of Umbrinoth: Shadowflame, only against Demons (EV-0337)
            for r in rows:
                r.update(school='Shadow', mobs=['demon'])
        for e in item.get('itemEffects', []): # Equip: more or less threat from everything
            m = re.match(r'(Increase|Decrease) Threat All 0(\d)', e.get('buffName', ''))
            if m:
                rows.append(dict(always=1, threat=int(m[2]) * (1 if m[1] == 'Increase' else -1)))
        if item['id'] == 278970: # Legwraps of Gathering Flame: the bonus counts twice after standing still for 5 sec
            rows.append(dict(always=1, stats=dict(SpellDmg=15, Healing=44)))
        if item['id'] == 278501: # Blackthorne Boots: more crit once the target's health is below a mark
            e = find(spells[1306900], 'MOD_CRIT_CHANCE_VERSUS_TARGET_HEALTH')
            rows.append(dict(below=25, stats=dict(Crit=r4(e['bp']))))
        if item['id'] == 280032: # Bolt's Charged Eyeball: a quarter of the shocks hit the wearer (EV-0202), written by hand in items_trinkets.go
            rows.append(dict(on='d', name=spells[1315996]['name'], school='Nature', dmg=r4(find(spells[1315996], *HIT)['bp'] * 0.75), vary=0, pct=r4(spells[1311505]['chance']), icd=spells[1311505]['icd']))
        if item['id'] == 278304: # Prism of Duality: one arcane and one nature hit at the same rate, written by hand in items_trinkets.go
            for e in (1308131, 1308132):
                hit = find(spells[e], *HIT)
                rows.append(dict(on='s', name=spells[e]['name'], school=PROC_SCHOOL.get(spells[e]['school'], 'Arcane'), dmg=r4(hit['bp']), vary=r4(hit['var']), ppm=1.3))
        if rows:
            out[item['id']] = rows
    for item, (spell, ppm) in UNLISTED_PROCS.items():
        assert not any(r.get('on') for r in out.get(item, [])), f'{item} has a rate now: drop it from UNLISTED_PROCS'
        row = dict(on='w', **does(spells[spell]), ppm=ppm)
        if 'armor' in row:
            row['stacks'] = 1
        out.setdefault(item, []).append(row)
    # Summons, from Warcraft Logs (December 2026), damage per use. Physical is before armor, misses and glancing blows are in the average
    for barov in (14022, 14023): # three peasants: 10 full uses in 6 reports, 560 to 710 after armor
        out[barov] = [dict(use=1, pet=1, name='Barov Peasants', school='Physical', tick=48, every=1, dur=20, cd=360)]
    out[276744] = [dict(use=1, pet=1, name='Black Dragon Whelp', school='Fire', tick=140, every=3.75, dur=15, cd=900)] # 78 full uses in 40 reports, 559 each
    out[268873] = [dict(use=1, pet=1, name='Defender of the Barkskin', school='Physical', tick=44, every=1, dur=20, cd=300)] # assumed: no log has it. As hard as the skeleton of Blade of Necromancy, 30 a second after armor
    out[10577] = [dict(use=1, dmg=r4(find(spells[13237], *HIT)['bp']), vary=0.3, name='Goblin Mortar', school='Fire', cd=600)]
    return dict(sorted(out.items()))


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
    data += '    const CREATURE_DPS_BY_LEVEL = ' + json.dumps(creature_dps(root)) + ';\n'
    data += '    const HEAL_RANKS = {\n' + ',\n'.join(f'      {c}: {{\n' + ',\n'.join('        ' + k + ': ' + json.dumps(v) for k, v in rows.items()) + '\n      }'
                                               for c, rows in heals(spells, ladders).items()) + '\n    };\n'
    data += '    const STANCE_THREAT = ' + json.dumps(stance_threat(root)) + ';\n'
    data += '    const TALENT_RANKS = {\n' + ',\n'.join(f'      {k}: ' + json.dumps(v) for k, v in talent_ranks(spells, ladders).items()) + '\n    };\n'
    families, moves = pet_families(root, spells, ladders)
    data += '    // Hunter pets. many = only used with several enemies up; targets = enemies it hits\n'
    data += '    const PET_FAMILIES = {\n' + ',\n'.join(f'      {k}: ' + json.dumps(v) for k, v in families.items()) + '\n    };\n'
    data += '    const PET_MOVES = {\n' + ',\n'.join(f'      {k}: ' + json.dumps(v) for k, v in moves.items()) + '\n    };\n'
    data += '    // Per talent: at = [tree, index]; v = value of each effect at rank 1, 2, 3...; mods = [field, values, abilities];\n'
    data += '    // auras = [stat, misc, values]; equip = [item class, subclass mask, slot mask] it needs; cd / dur = activated ability\n'
    data += '    const TALENT_EFFECTS = {\n' + ',\n'.join(
        f'      {c}: {{\n' + ',\n'.join('        ' + n + ': ' + json.dumps(r) for n, r in rows.items()) + '\n      }' for c, rows in talents(root, ladders).items()) + '\n    };\n'
    data += '    // Item sets: bonuses = { pieces: { stats, versus: [creature types and stats], mods: [field, value, abilities] } }\n'
    sets, item_mods = set_bonuses(root, ladders, db, spells)
    data += '    const SET_BONUSES = {\n' + ',\n'.join(f'      {k}: ' + json.dumps(v) for k, v in sets.items()) + '\n    };\n'
    data += '    // Zones: [name, kinds of terrain, kind of place (1 dungeon, 2 raid, 3 battleground), the zone it lies in]\n'
    data += '    const ZONES = {\n' + ',\n'.join(f'      {k}: ' + json.dumps(v) for k, v in zones(db).items()) + '\n    };\n'
    data += '    // Equipment that changes named abilities, in the same form\n'
    data += '    const ITEM_SPELL_MODS = {\n' + ',\n'.join(f'      {k}: ' + json.dumps(v) for k, v in item_mods.items()) + '\n    };\n'
    procs = item_effects(root, db, spells)
    print(f'{len(procs)} items with procs or on-use effects')
    data += '    // Equipment procs and on-use buffs, see item_effects() in the sync script\n'
    data += '    const ITEM_EFFECTS = {\n' + ',\n'.join(f'      {k}: ' + json.dumps(v) for k, v in procs.items()) + '\n    };\n'
    data += '    const MANA_RECOVERY = {\n' + ',\n'.join(
        f'      {k}: ' + ('[\n' + ',\n'.join('        ' + js(x) for x in v) + '\n      ]' if isinstance(v, list) else js(v))
        for k, v in mana_recovery(spells, db, ladders).items()) + '\n    };\n    // </upstream-stats>\n'
    old = re.compile(r'    // <upstream-stats>.*?// </upstream-stats>\n', re.S)
    html = old.sub(lambda m: data, html) if old.search(html) else html.replace('    const SPELL_ID_TO_KEY = {', data + '\n    const SPELL_ID_TO_KEY = {', 1)
    open(INDEX, 'wb').write((html.replace('\n', '\r\n') if crlf else html).encode('utf8'))
    updated, added = consumables(root, db, spells, ladders)
    print(f'{done} abilities and {updated} consumables updated, {added} consumables added, {enchants(root, db)} enchants written, from {root}')


if __name__ == '__main__':
    main()
