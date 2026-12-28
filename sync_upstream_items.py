"""Add items missing from catalog_full.json, from a wowsims/forever checkout.

    python sync_upstream_items.py <path to wowsims/forever>

Adds only items of the current phase that have a known source. Existing items are never changed, since the
catalogue was checked against Wowhead. PvP rank gear is left out: the catalogue has its "Premier" versions.
"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
CATALOG = os.path.join(HERE, 'catalog_full.json')
QUALITY = {0: 'poor', 1: 'common', 2: 'uncommon', 3: 'rare', 4: 'epic', 5: 'legendary'}
CLASS_SIDE = {1: 1, 2: 2}
STATS = {0: 'Str', 1: 'Agi', 2: 'Sta', 3: 'Int', 6: 'ArcaneSP', 7: 'FireSP', 8: 'FrostSP', 9: 'HolySP', 10: 'NatureSP',
         11: 'ShadowSP', 12: 'SpellPen', 13: 'Spi', 14: 'AP', 16: 'FeralAP', 17: 'Hit', 18: 'Crit', 19: 'Haste', 21: 'Exp', 22: 'Def', 23: 'Block',
         24: 'BlockValue', 25: 'Dodge', 26: 'Parry', 28: 'BonusArmor', 29: 'HP', 31: 'MP5', 32: 'ArcaneResist', 33: 'FireResist',
         34: 'FrostResist', 35: 'NatureResist', 36: 'ShadowResist', 39: 'HP5'}
PER_PERCENT = {'Hit': 10, 'Crit': 14, 'Haste': 10, 'Exp': 10, 'Dodge': 12, 'Parry': 15, 'Block': 5}
# upstream item type -> slot, display name, item subclass (None = armor type), inventory type
ARMOR = {1: ('head', 'Head', None, 1), 2: ('neck', 'Neck', -3, 2), 3: ('shoulders', 'Shoulders', None, 3), 4: ('back', 'Back', -6, 16),
         5: ('chest', 'Chest', None, 5), 6: ('wrist', 'Wrist', None, 9), 7: ('hands', 'Hands', None, 10), 8: ('waist', 'Waist', None, 6),
         9: ('legs', 'Legs', None, 7), 10: ('feet', 'Feet', None, 8), 11: ('finger', 'Finger', -2, 11), 12: ('trinket', 'Trinket', -4, 12)}
ONE_HAND = {1: (0, 'One-Handed Axe'), 2: (15, 'Dagger'), 3: (13, 'Fist Weapon'), 4: (4, 'One-Handed Mace'), 9: (7, 'One-Handed Sword')}
TWO_HAND = {1: (1, 'Two-Handed Axe'), 4: (5, 'Two-Handed Mace'), 6: (6, 'Polearm'), 8: (10, 'Staff'), 9: (8, 'Two-Handed Sword')}
RANGED = {1: (2, 'Bow', 15), 2: (18, 'Crossbow', 26), 3: (3, 'Gun', 26), 4: (16, 'Thrown', 25), 5: (19, 'Wand', 26),
          6: (8, 'Idol', 28), 7: (7, 'Libram', 28), 8: (9, 'Totem', 28)}
ARMOR_TYPES = {1: 'Cloth', 2: 'Leather', 3: 'Mail', 4: 'Plate'}


def placement(it):
    """(slots, itemClass, subclass, invType, slotName, weaponTypeName) or None."""
    kind, hand, weapon = it.get('type'), it.get('handType'), it.get('weaponType')
    if kind in ARMOR:
        slot, label, sub, inv = ARMOR[kind]
        return [slot], 4, sub if sub is not None else it.get('armorType', 5), inv, label, None
    if kind == 13:
        if weapon == 5:
            return ['offhand'], 4, -5, 23, 'Held In Off-Hand', None
        if weapon == 7:
            return ['offhand'], 4, 6, 14, 'Shield', None
        if hand == 4:
            return (['mainhand'], 2, TWO_HAND[weapon][0], 17, 'Two-Hand', TWO_HAND[weapon][1]) if weapon in TWO_HAND else None
        if weapon in ONE_HAND:
            slots, inv, label = {1: (['mainhand'], 21, 'Main Hand'), 2: (['mainhand', 'offhand'], 13, 'One-Hand'),
                                 3: (['offhand'], 22, 'Off Hand')}.get(hand, (['mainhand'], 21, 'Main Hand'))
            return slots, 2, ONE_HAND[weapon][0], inv, label, ONE_HAND[weapon][1]
    if kind == 14 and it.get('rangedWeaponType') in RANGED:
        sub, label, inv = RANGED[it['rangedWeaponType']]
        return ['relic'], 2 if inv != 28 else 4, sub, inv, label, label if inv != 28 else None
    return None


def stats_of(scaling):
    raw = {int(k): v for k, v in scaling.get('stats', {}).items() if v}
    out = {}
    heal, dmg = raw.get(4, 0), raw.get(5, 0)
    if heal == dmg and heal:  # SP raises both; the catalogue keeps uneven amounts apart
        out['SP'] = heal
    else:
        out.update({k: v for k, v in (('SpellDmg', dmg), ('Healing', heal)) if v})
    for i, v in sorted(raw.items()):
        if i in STATS:
            v = v / PER_PERCENT.get(STATS[i], 1)
            out[STATS[i]] = int(v) if v == int(v) else round(v, 2)
    return out


MOBS = {1: 'beast', 2: 'demon', 3: 'dragonkin', 4: 'elemental', 5: 'giant', 6: 'humanoid', 7: 'mechanical', 8: 'undead'}
AREAS = {1: 'forest', 2: 'mountain', 3: 'snow', 4: 'desert', 5: 'swamp', 6: 'wasteland', 7: 'haunted', 8: 'cavern', 9: 'volcanic', 10: 'city',
         11: 'day', 12: 'night', 13: 'water'}


def situational_of(scaling):
    """Bonuses that only count against some creatures or in some places."""
    lists = lambda unit: {'stats': dict(enumerate(unit.get('stats', [])))}
    out = [dict(mobs=[MOBS[m] for m in x['mobTypes']], stats=stats_of(lists(x['unitStats']))) for x in scaling.get('mobTypeStats', [])]
    out += [dict(area=AREAS[x['areaType']], stats=stats_of(lists(x['unitStats']))) for x in scaling.get('areaStats', []) if x['areaType'] in AREAS]
    return [x for x in out if x['stats']]


# Stats upstream models as effects of their own, so their absence there does not mean the item lost them
KEPT = ('RangedHit', 'MP5', 'HP5', 'BonusArmor', 'SpellPen', 'WeaponDmg', 'RAP', 'BlockValue')


def refresh(mine, theirs):
    """Bring a catalogue row's stats up to date. Classic items keep what upstream does not list."""
    old, new = mine['parsedStats'], theirs['parsedStats']
    kept = {k: v for k, v in old.items() if k not in new and (k in KEPT or mine['id'] < 200000)}
    # An amount of armor can be part of the armor, or a bonus beside it
    if 'BonusArmor' in kept and theirs['armor'] >= mine['armor'] + kept['BonusArmor']:
        del kept['BonusArmor']
    if 'BonusArmor' in new and 'BonusArmor' not in old and theirs['armor'] + new['BonusArmor'] == mine['armor']:
        return False
    stats = {**new, **kept}
    same = lambda a, b: all(abs(a.get(k, 0) - b.get(k, 0)) <= 0.06 for k in {*a, *b})
    if same(old, stats) and mine['armor'] == theirs['armor'] and abs(mine['dps'] - theirs['dps']) <= 0.3:
        return False
    parts = [f"{theirs['speed']:.2f}s ({theirs['dmgMin']}-{theirs['dmgMax']}) [{theirs['dps']:.1f} DPS]"] if theirs['speed'] else []
    parts += [f"{theirs['armor']} Armor"] if theirs['armor'] else []
    label = lambda k: re.sub(r'(?<=[a-z])(?=[A-Z])', ' ', k).replace('Resist', 'Res')
    parts += [f"+{v}{'%' if k in PER_PERCENT else ''} {label(k)}" for k, v in stats.items()]
    parts += [mine['summary'][mine['summary'].index('Equip:'):]] if 'Equip:' in mine['summary'] else []
    mine.update(parsedStats=stats, summary=', '.join(parts), **{k: theirs[k] for k in ('armor', 'speed', 'dmgMin', 'dmgMax', 'dps')})
    return True


def source_of(it, zones, npcs, factions, professions, standings, min_lvl):
    src = (it.get('sources') or [{'none': {}}])[0]
    kind = next(iter(src))
    s = src[kind]
    bop = it.get('bindType') == 1
    row = dict(cat='world', minLvl=min_lvl, side=CLASS_SIDE.get(it.get('factionRestriction')), bop=bop)
    zone = zones.get(s.get('zoneId'), '')
    who = npcs.get(s.get('npcId'), '') or s.get('npcName', '') or s.get('otherName', '')
    where = f'{zone} ({who})' if zone and who else zone or who or 'Unknown'
    if kind == 'drop':
        cat, label, word = {2: ('raid', 'Raid Drop', 'Raid'), 1: ('dungeon', 'Dungeon Drop', 'Dungeon')}.get(s.get('difficulty'), ('world', 'World Drop', 'World'))
        row.update(cat=cat, label=label, detail=f'{word}: {where}')
    elif kind == 'quest':
        raid = min_lvl >= 60 and it.get('quality', 0) >= 4
        row.update(cat='raid' if raid else 'quest', questId=s.get('id'), qReqLvl=min_lvl, qLvl=min_lvl, reqClass=None, reqRace=None, bop=True,
                   label='Raid Quest' if raid else 'Quest', detail=f"Quest: {s.get('name', 'Unknown')} (Lvl {min_lvl})")
        if s.get('faction') in (1, 2) and len(it['sources']) == 1:
            row['side'] = s['faction']
    elif kind == 'crafted':
        prof = professions.get(s.get('profession'), 'Unknown')
        skill = min(300, max(1, min_lvl * 5))  # not in the data; good enough for the profession filter
        row.update(cat='crafted', prof=prof.lower(), skill=skill, label=f'Crafted ({prof})', detail=f'Crafted: {prof}')
    elif kind == 'rep':
        fac = factions.get(s.get('repFactionId'), 'Unknown')
        standing = standings.get(s.get('repLevel'), 'Unknown')
        row.update(cat='rep', bop=True, repFaction=fac, repStanding=standing, label='Reputation', detail=f'{fac} ({standing})')
    else:
        row.update(cat='vendor', repFaction=None, repStanding=None, label='Vendor', detail=f'Vendor: {where}')
    return row


def catalog_rows(root, wanted):
    """Yield (slots, catalogue row) for every upstream item that `wanted` accepts."""
    db = json.load(open(os.path.join(root, 'assets/database/db.json'), encoding='utf8'))
    proto = open(os.path.join(root, 'proto/common.proto'), encoding='utf8').read()
    proto += open(os.path.join(root, 'proto/ui.proto'), encoding='utf8').read()
    enum = lambda name, prefix: {int(b): a for a, b in re.findall(prefix + r'(\w+)\s*= (\d+);', re.search(r'enum ' + name + r' \{(.*?)\n\}', proto, re.S)[1])}
    professions, standings = enum('Profession', ''), enum('RepLevel', 'RepLevel')
    zones, npcs, factions = ({x['id']: x['name'] for x in db[k]} for k in ('zones', 'npcs', 'factions'))
    for it in db['items']:
        if not wanted(it):
            continue
        place = placement(it)
        if not place:
            continue
        slots, item_class, sub, inv, slot_name, weapon_name = place
        sc = it['scalingOptions']['0']
        ilvl, req = sc.get('ilvl', 1), it.get('reqLvl', 0)
        min_lvl = req if req > 1 else max(1, min(60, ilvl - 5))
        stats, armor = stats_of(sc), sc.get('stats', {}).get('27', 0)
        pseudo = it.get('pseudoStats') or []
        if len(pseudo) > 25 and pseudo[14] and pseudo[14] == pseudo[15] == pseudo[25]:  # melee, spell and ranged crit alike
            stats['Crit'] = stats.get('Crit', 0) + pseudo[14]
        speed, lo, hi = it.get('weaponSpeed', 0), sc.get('weaponDamageMin', 0), sc.get('weaponDamageMax', 0)
        dps = round((lo + hi) / 2 / speed, 2) if speed else 0
        src = source_of(it, zones, npcs, factions, professions, standings, min_lvl)
        parts = [f'{speed:.2f}s ({lo}-{hi}) [{dps:.1f} DPS]'] if speed else []
        parts += [f'{armor} Armor'] if armor else []
        parts += [f"+{v}{'%' if k in PER_PERCENT else ''} {k}" for k, v in stats.items()]
        row = dict(id=it['id'], name=it['name'], quality=QUALITY[it.get('quality', 1)], icon=it.get('icon', 'inv_misc_questionmark'), ilvl=ilvl,
                   reqLvl=min_lvl, itemReqLvl=req, summary=', '.join(parts), armor=armor, speed=speed, dmgMin=lo, dmgMax=hi, dps=dps,
                   parsedStats=stats, itemClass=item_class, subclass=sub, invType=inv, armorType=ARMOR_TYPES.get(it.get('armorType'), ''),
                   slotName=slot_name, weaponTypeName=weapon_name, source=src['label'], sourceCategory=src['cat'], sourceLabel=src['label'],
                   sourceDetail=src['detail'], obtainSources=[src], isCustom=it['id'] > 200000, is2H=inv == 17, isShield=inv == 14,
                   isUnique=bool(it.get('unique')), limitCategory=it.get('limitCategory'), notTank=False, isBoP=it.get('bindType') == 1,
                   isBoE=it.get('bindType') == 2, classAllowlist=it.get('classAllowlist'), raceMask=None, factionRestriction=it.get('factionRestriction'),
                   requiredProfessionName=None, requiredProfessionSkill=None, craftedProfession=src.get('prof'), craftedSkill=src.get('skill'))
        if it.get('setId'):
            row['setId'] = it['setId']
        if situational_of(sc):
            row['situational'] = situational_of(sc)
        yield slots, row


def main():
    catalog = json.load(open(CATALOG, encoding='utf8'))
    have = {i['id'] for rows in catalog.values() for i in rows}
    wanted = lambda it: it['id'] not in have and it.get('phase') == 1 and it.get('sources') and not any('pvp' in s for s in it['sources'])
    added = 0
    for slots, row in catalog_rows(sys.argv[1], wanted):
        for slot in slots:
            catalog[slot].append({**row, 'slot': slot})
        added += 1
    current = {row['id']: row for _, row in catalog_rows(sys.argv[1], lambda it: it['id'] in have)}
    changed = set()
    for rows in catalog.values():
        for mine in rows:
            theirs = current.get(mine['id'])
            if not theirs:
                continue
            if refresh(mine, theirs):
                changed.add(mine['id'])
            for key in ('situational', 'setId'):
                mine.pop(key, None)
                if key in theirs:
                    mine[key] = theirs[key]
    print(f'{len(changed)} items updated, {sum("situational" in r for r in current.values())} with situational bonuses')
    with open(CATALOG, 'w', encoding='utf8', newline='') as f:
        f.write(json.dumps(catalog, ensure_ascii=False))
    print(f'{added} items added')


if __name__ == '__main__':
    main()
