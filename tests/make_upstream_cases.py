"""Rebuild tests/upstream_level60.json from a wowsims/forever checkout.

    python tests/make_upstream_cases.py <path to wowsims/forever>

Each case is one of upstream's own test characters (gear, enchants, talents) with the DPS its engine recorded:
one level 63 target, the 3 minute fight, no raid buffs and no consumables (upstream's "NoBuffs" leaves out both).
"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from sync_upstream_items import CATALOG, catalog_rows  # noqa: E402

SLOTS = ['head', 'neck', 'shoulders', 'back', 'chest', 'wrist', 'hands', 'waist', 'legs', 'feet', 'ring1', 'ring2', 'trinket1', 'trinket2', 'mainhand', 'offhand', 'relic']
SIML_SLOTS = ['head', 'neck', 'shoulder', 'back', 'chest', 'wrist', 'hands', 'waist', 'legs', 'feet', 'finger1', 'finger2', 'trinket1', 'trinket2', 'main_hand', 'off_hand', 'ranged']
# name, class, spec, race, setup file under ui/specs (its gear, and talents unless given), results file, key, talents
CASES = [
    ('Arms Warrior', 'warrior', 'arms', 'orc', 'warrior/dps/gear_sets/p1_arms.gear.json', 'warrior/dps/TestDpsWarrior', 'Orc-p1_arms-Arms-Fury-arms-', '30303213132215201-05050005012-1'),
    ('Fury Warrior', 'warrior', 'fury', 'orc', 'warrior/dps/gear_sets/p1_fury.gear.json', 'warrior/dps/TestDpsWarrior', 'Orc-p1_fury-DefaultTalents-Fury-fury-', '30303213102-050530035122100231'),
    ('Protection Warrior', 'warrior', 'protection', 'orc', 'warrior/protection/gear_sets/prebis_balanced.gear.json', 'warrior/protection/TestProtectionWarrior', 'Orc-prebis_balanced-DefaultTalents-Protection-default-', '04-05050005-050530120301021351'),
    ('Arcane Mage', 'mage', 'arcane', 'gnome', 'mage/dps/gear_sets/preraid.gear.json', 'mage/TestArcane', 'Gnome-preraid-Default-arcane-', '050205223101311531-5500003-003'),
    ('Fire Mage', 'mage', 'fire', 'gnome', 'mage/dps/gear_sets/preraid.gear.json', 'mage/TestFire', 'Gnome-preraid-Default-deepFire-', '0502052001001-55500001230133031-003'),
    ('Frost Mage', 'mage', 'frost', 'gnome', 'mage/dps/gear_sets/preraid.gear.json', 'mage/TestFrost', 'Gnome-preraid-Default-frost-', '203205-5-053500011121331251'),
    ('Destruction Warlock', 'warlock', 'destruction', 'orc', 'warlock/dps/builds/destro.build.json', 'warlock/TestDestruction', 'Orc-destro-', None),
    ('Affliction Warlock', 'warlock', 'affliction', 'orc', 'warlock/dps/builds/aff_wrack.build.json', 'warlock/TestAfflictionWrack', 'Orc-aff_wrack-', None),
    ('Demonology Warlock', 'warlock', 'demonology', 'orc', 'warlock/dps/builds/demo_shadow_brand.build.json', 'warlock/TestDemonologyShadowBrand', 'Orc-demo_shadow_brand-', None),
    ('Combat Rogue', 'rogue', 'combat', 'human', 'rogue/dps/gear_sets/muti/muti.gear.json', 'rogue/TestRogue', 'Human-muti-Combat SS-Rogue-default-', '00530320201-3200132202012321551'),
    ('Marksmanship Hunter', 'hunter', 'marksmanship', 'orc', 'hunter/dps/gear_sets/prebis_weave.gear.siml', 'hunter/TestHunter', 'Orc-prebis_weave-DefaultTalents-Default-default-', '-3053552511523051-5'),
    ('Beast Mastery Hunter', 'hunter', 'beastmastery', 'orc', 'hunter/dps/gear_sets/prebis_weave.gear.siml', 'hunter/TestHunterPets', 'Orc-prebis_weave-Cat-turret-', '5320001505101251-3050552'),
    ('Balance Druid', 'druid', 'balance', 'nightelf', 'druid/balance/defaults.siml', 'druid/balance/TestBalance', 'NightElf-default-Standard-default-', None),
    ('Feral Cat Druid', 'druid', 'feral', 'nightelf', 'druid/feralcat/gear_sets/cat.gear.siml', 'druid/feralcat/TestFeralCat', 'NightElf-cat-DefaultTalents-Standard-adaptive-', '050021-53200032123012125001-055'),
    ('Feral Bear Druid', 'druid', 'feral_tank', 'nightelf', 'druid/feralbear/gear_sets/bear.gear.siml', 'druid/feralbear/TestFeralBear', 'NightElf-bear-DefaultTalents-Standard-adaptive-', '-50230332123110125511-055'),
    ('Shadow Priest', 'priest', 'shadow', 'human', 'priest/dps/defaults.siml', 'priest/TestShadowPriest', 'Human-default-Shadow-default-', None),
    ('Elemental Shaman', 'shaman', 'elemental', 'orc', 'shaman/elemental/defaults.siml', 'shaman/elemental/TestElemental', 'Orc-default-Standard-default-', None),
    ('Enhancement Shaman', 'shaman', 'enhancement', 'orc', 'shaman/enhancement/defaults.siml', 'shaman/enhancement/TestEnhancement', 'Orc-default-Windfury-default-', None),
    ('Retribution Paladin', 'paladin', 'retribution', 'human', 'paladin/retribution/gear_sets/default.gear.siml', 'paladin/retribution/TestRetribution', 'Human-default-Default-default-', '050250002-501-05233011201301351'),
    ('Protection Paladin', 'paladin', 'protection', 'human', 'paladin/protection/gear_sets/default.gear.siml', 'paladin/protection/TestProtection', 'Human-default-Protection-default-', '050050002-05302102213301531-502'),
]


class Names:
    """Ids for the slugs upstream's text files use, from its own name table."""

    def __init__(self, table):
        self.table = table

    def find(self, name):
        got = self.table.get(name)
        return got['effectId'] if isinstance(got, dict) else got


def items_missing(root, cases):
    """Catalogue rows for worn items the catalogue leaves out (later phases), so that nobody fights unarmed."""
    have = {i['id'] for rows in json.load(open(CATALOG, encoding='utf8')).values() for i in rows}
    worn = {i for c in cases for i in c['gear'].values()} - have
    rows = [{**row, 'slot': slots[0]} for slots, row in catalog_rows(root, lambda it: it['id'] in worn)]
    assert {r['id'] for r in rows} == worn, worn
    return rows


def main():
    root = sys.argv[1]
    specs = os.path.join(root, 'ui/specs')
    names = json.load(open(os.path.join(root, 'sim/siml/names.json'), encoding='utf8'))
    items, enchants = Names(names['items']), Names(names['enchants'])

    def siml(path):
        text = open(path, encoding='utf8').read()
        for used in re.findall(r'^use "([^"]+)"', text, re.M):
            text += '\n' + siml(os.path.join(os.path.dirname(path), used))
        return text

    def setup(rel):
        path = os.path.join(specs, rel)
        out = dict(gear={}, enchants={}, talents=None)
        if path.endswith('.json'):
            data = json.load(open(path, encoding='utf8'))
            player = data.get('player', {})
            out['talents'] = player.get('talentsString')
            for slot, it in zip(SLOTS, (player.get('equipment') or data)['items']):
                if it.get('id'):
                    out['gear'][slot] = it['id']
                    if it.get('enchant'):
                        out['enchants'][slot] = it['enchant']
            return out
        text = siml(path).split('\nitem_swap:')[0]
        talents = re.search(r'^talents "([^"]+)"', text, re.M)
        out['talents'] = talents and talents[1]
        for slot, name in zip(SLOTS, SIML_SLOTS):
            m = re.search(rf'^\s*{name}\s+(\w+)(?: \+ (\w+))?', text, re.M)
            if not m:
                continue
            out['gear'][slot] = items.find(m[1])
            if not out['gear'][slot]:
                print('unknown item', rel, m[1])
            if m[2]:
                out['enchants'][slot] = enchants.find(m[2])
                if not out['enchants'][slot]:
                    print('unknown enchant', rel, m[2])
        return out

    cases = []
    for name, cls, spec, race, rel, results, key, talents in CASES:
        s = setup(rel)
        text = open(os.path.join(root, 'sim', results + '.results'), encoding='utf8').read()
        m = re.search(r'key: "[^"]*-Settings-' + re.escape(key) + r'[^"]*NoBuffs[^"]*LongSingleTarget"\s*value: \{\s*dps: ([\d.]+)', text)
        assert m, (name, key)
        cases.append(dict(name=name, characterClass=cls, spec=spec, race=race, talents=talents or s['talents'], gear=s['gear'], enchants=s['enchants'], upstreamDps=round(float(m[1]), 1)))
    with open(os.path.join(HERE, 'upstream_level60.json'), 'w', encoding='utf8', newline='\n') as f:
        f.write('{\n"items": ' + json.dumps(items_missing(root, cases)) + ',\n"cases": [\n' + ',\n'.join('  ' + json.dumps(c) for c in cases) + '\n]}\n')
    print(len(cases), 'cases written')


if __name__ == '__main__':
    main()
