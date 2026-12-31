// Loads the simulator out of index.html into Node, with just enough of a fake page for its script to start.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const json = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, name), 'utf8'));

function fakePage() {
  const node = new Proxy(function () {}, {
    get: (_, key) => {
      if (key === Symbol.toPrimitive) return () => '';
      if (key === Symbol.iterator) return function* () {};
      if (key === 'length') return 0;
      if (key === 'value' || key === 'textContent' || key === 'innerText' || key === 'innerHTML') return '';
      if (key === 'checked') return false;
      if (key === 'then') return undefined;
      return node;
    },
    set: () => true,
    apply: () => node,
    construct: () => node
  });
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  const document = { addEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], createElement: () => node, body: node, head: node, documentElement: node };
  const page = {
    document, localStorage: storage, sessionStorage: storage, console: { ...console, warn() {}, log() {} },
    location: { hostname: 'localhost', protocol: 'http:', search: '', hash: '', href: '' }, navigator: { userAgent: '' },
    addEventListener() {}, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, performance, URLSearchParams, URL,
    requestAnimationFrame: () => 0, matchMedia: () => ({ matches: false, addEventListener() {} }), fetch: () => new Promise(() => {}),
    MutationObserver: class { observe() {} disconnect() {} }, ResizeObserver: class { observe() {} disconnect() {} }
  };
  page.window = page.self = page;
  return page;
}

// extraItems: catalogue rows to add for this run only
export function loadEngine(extraItems = []) {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n;\n');
  // An ordinary global object where Node has it (22.8 and later): the usual one makes every use of Number or Infinity slow
  const plain = vm.constants?.DONT_CONTEXTIFY, context = plain ? vm.createContext(plain) : vm.createContext(fakePage());
  if (plain) { const page = fakePage(); page.window = page.self = context; Object.assign(context, page); }
  vm.runInContext(code + `
;const goalFields = (goal = {}) => ({ 'ws-enc-goal': { value: goal.kind || '' }, 'ws-enc-fight': { value: goal.fight || 'boss' }, 'ws-enc-vs': { value: goal.vs || 'anyone' }, 'ws-enc-prio': { value: goal.prio || 'balanced' } });
;globalThis.__engine = { getSpellDisplayInfo, pvpOpponent, simulateCombatInBrowser, simulateSingleScenarioInBrowser, generateCandidateRotationsForLevel, ALL_CLASS_ROTATIONS, WOW_CLASSES, CLASS_RACES, TALENT_EFFECTS,
  classBaseStats: getClassBaseStats,
  isUniqueItem, haveSecondCopyOfItem, UNAVAILABLE_ITEM_IDS, applyDropRates, dropShort, dropLines, dropSourceName,
  getRandomSuffixes, isRaceAllowedByMask, canClassUseWeaponSubclass, getMinWeaponWieldLevel, resolveForeverModelSpecKey, WOW_RACES, WOW_CLASS_IDS, WOWHEAD_PLANNER, WOWHEAD_ENV, WOWHEAD_SLOTS, PLANNER_ALPHABET, writePlanner, readPlanner,
  // The item list of the page for one slot. sources: the ticked gear sources; any: all of them
  listItems: ({ characterClass, spec, race, level = 60, weapons = 'auto', priority = 'balanced', zone = 'none', mob = 'none', goal, talents = '', gear = {}, professions = [], otherProfs = false, sources, versions = {} }, slot, items, buffRows) => {
    activeCharacterClass = characterClass; currentCharacterSpec = spec; activeCharacterRace = race; activeWeightProfile = characterClass + '_' + spec; userCustomizedStatWeights = false;
    const was = [currentGear, talentPoints, activeSourceFilters, activeCharacterProfessions, itemSuffixes, activeBuffs, activeCharacterFaction], find = document.getElementById;
    activeCharacterFaction = WOW_RACES[race].faction;
    const fields = { ...goalFields(goal), 'cfg-level': { value: String(level) }, 'cfg-weapon-style': { value: weapons }, 'cfg-tank-priority': { value: priority }, 'ws-enc-zone': { value: zone }, 'ws-enc-mobtype': { value: mob }, 'src-filter-other-profs': { checked: otherProfs } };
    document.getElementById = (id) => fields[id] || null;
    try {
      catalog = items; buffsCatalog = buffRows; activeBuffs = {}; currentGear = { ...gear }; itemSuffixes = { ...versions }; talentPoints = [0, 1, 2].map(n => [...(talents.split('-')[n] || '')].map(Number));
      if (sources) activeSourceFilters = new Set(sources); activeCharacterProfessions = { prof1: professions[0] || '', prof2: professions[1] || '' };
      return listItemsForSlot(slot, level, { anySource: !sources });
    } finally { document.getElementById = find; [currentGear, talentPoints, activeSourceFilters, activeCharacterProfessions, itemSuffixes, activeBuffs, activeCharacterFaction] = was; } },
  // Everything the in-game addon needs to score gear the way the page does (sync_addon.py writes it to SimData.lua)
  addonData: (items) => {
    const all = Object.values(items).flat(), weights = {}, effects = {}, relics = {}, sets = {}, hitTalents = {};
    const rows = (brackets, cls, spec, shield) => brackets.map(b => ({ upTo: b.upTo, w: convertForeverBracketToWeights(b, cls, spec, shield) }));
    for (const [cls, specs] of Object.entries(FOREVER_TABLES.modelWeights)) for (const [spec, m] of Object.entries(specs)) {
      const out = (weights[cls] ||= {})[spec] = { auto: rows(m.brackets, cls, spec, false) };
      if (m.setups?.shield?.brackets) out.shield = rows(m.setups.shield.brackets, cls, spec, true);
      for (const p in m.priorities || {}) (out.priorities ||= {})[p] = rows(m.priorities[p].brackets, cls, spec, false);
    }
    const stats = (row) => { const out = {}; for (const [ek, ev] of Object.entries(row)) { const key = SUFFIX_STAT_KEY_MAP[ek]?.[0] || EFFECT_STAT_KEYS[ek]; if (key && typeof ev === 'number') out[key] = ev; } if (row.at60 !== undefined) { out.at60 = row.at60; out.from = row.from; } if (row.offHand) out.offHand = stats(row.offHand); return out; };
    const add = (id, table, scale) => { for (const [cls, specs] of Object.entries(table || {})) if (specs && typeof specs === 'object') for (const [spec, row] of Object.entries(specs)) {
      const to = (effects[id] ||= {})[cls] ||= {}; if (to[spec] || !row) continue; const st = stats(row); if (Object.keys(st).length) { to[spec] = st; if (scale) st.scale = scale; } } };
    for (const it of all) {
      add(it.id, ITEM_VALUES[it.id]); add(it.id, it.effects, it.effects?.levelScale); // the first one counts
      if (it.setId) sets[it.id] = it.setId;
      if (it.invType === 28) { const t = (it.summary || '').toLowerCase(), kinds = []; if (/heal|water shield|meditation|mana/.test(t)) kinds.push('heal'); if (/protection|armor|block|threat|stamina/.test(t)) kinds.push('tank'); if (/maelstrom|flame shock|lightning|stormstrike|damage|totem/.test(t)) kinds.push('damage'); if (kinds.length) relics[it.id] = kinds; }
    }
    for (const [cls, talents] of Object.entries(TALENT_EFFECTS)) for (const tal of Object.values(talents)) {
      const put = (kind, values) => (hitTalents[cls.toUpperCase()] ||= []).push({ tab: tal.at[0] + 1, index: tal.at[1] + 1, kind, values });
      for (const [kind, , values] of tal.auras || []) if ((kind === 'spellHit' || kind === 'meleeHit') && !(tal.equip && tal.equip[2] === 4194304)) put(kind, values);
      for (const [kind, values, abilities] of tal.mods || []) if (kind === 'hit' && abilities.length > 1) put('someSpells', values);
    }
    const bonuses = {}; for (const id of new Set(Object.values(sets))) for (const [pieces, b] of Object.entries(SET_BONUSES[id]?.bonuses || {})) if (Object.keys(b.stats || {}).length || b.versus?.length || SET_VALUES[id]?.[pieces]) (bonuses[id] ||= []).push({ ...(b.versus?.length ? { versus: b.versus } : {}), pieces: Number(pieces), stats: b.stats || {}, extra: SET_VALUES[id]?.[pieces] || {} });
    const weapons = {}, dualWield = {}; for (const [cls, id] of Object.entries(WOW_CLASS_IDS)) { weapons[cls.toUpperCase()] = FOREVER_TABLES.weaponProficiencies[id] || []; if (DUAL_WIELD_LEVEL_BY_CLASS[id]) dualWield[cls.toUpperCase()] = DUAL_WIELD_LEVEL_BY_CLASS[id]; }
    // Bonuses against some creatures or in some places; base: what the item gives of those stats everywhere
    const situational = {}; for (const it of all) if (it.situational) situational[it.id] = { base: Object.fromEntries(it.situational.flatMap(x => Object.keys(x.stats)).flatMap(k => ['SP', 'SpellDmg', 'Healing'].includes(k) ? ['SP', 'SpellDmg', 'Healing'] : [k]).map(k => [k, it.parsedStats[k] || 0])), when: it.situational };
    const zones = Object.fromEntries(Object.entries(ZONES).map(([id, [name, areas, kind, hidden]]) => [id, { name, areas, kind, ...(hidden ? { hidden: true } : {}), ...(ZONE_CREATURES[id] ? { mob: ZONE_CREATURES[id] } : {}) }]));
    return { situational, zones, areaNames: AREA_NAMES, creatureNames: CREATURE_NAMES, weights, effects, effectScales: FOREVER_TABLES.effectLevelScales, itemSets: sets, setBonuses: bonuses, relics, hitTalents, talents: ${JSON.stringify(Object.fromEntries(Object.entries(json('talents_data.json')).map(([cls, trees]) => [cls.toUpperCase(), trees.map(t => ({ name: t.name, talents: t.talents.map(x => ({ id: x.definitionId, name: x.fancyName })) }))])))}, weapons, dualWield, manaLimits: MANA_LIMITS, goals: { levels: GOAL_LEVELS, values: GOAL_VALUES, sameAs: GOAL_SAME_AS, life: PVP_LIFE, physical: PVP_PHYSICAL }, notForTanks: all.filter(i => i.notTank).map(i => i.id) };
  },
  // How the BiS lists score an item with the page's fixed stat weights
  scoreItem: (item, slot, { characterClass, spec, race, level = 60, weapons, priority, zone, mob, goal }) => { activeCharacterClass = characterClass; currentCharacterSpec = spec; activeCharacterRace = race; activeWeightProfile = characterClass + '_' + spec;
    const fields = { ...(goal ? goalFields(goal) : {}), 'cfg-weapon-style': { value: weapons }, 'cfg-tank-priority': { value: priority } }, find = document.getElementById;
    if (zone) fields['ws-enc-zone'] = { value: zone }; if (mob) fields['ws-enc-mobtype'] = { value: mob };
    if (weapons || priority || zone || mob || goal) document.getElementById = (id) => fields[id] || null;
    try { return calculateItemScore(item, level, { slotContext: slot, ignoreSourceFilters: true }).score; } finally { document.getElementById = find; } },
  // What an item adds to worn gear, as the item list shows it: hit above the cap adds nothing
  scoreWorn: (item, slot, { characterClass, spec, race, level = 60, talents = '', gear }, items) => { activeCharacterClass = characterClass; currentCharacterSpec = spec; activeCharacterRace = race; activeWeightProfile = characterClass + '_' + spec;
    const was = [currentGear, talentPoints]; catalog = items; currentGear = { ...gear }; talentPoints = [0, 1, 2].map(n => [...(talents.split('-')[n] || '')].map(Number));
    try { return getWornGearScorer(slot, level)(item, calculateItemScore(item, level, { slotContext: slot, ignoreSourceFilters: true })); } finally { [currentGear, talentPoints] = was; } },
  // The set Auto-Build equips. talents: '123-45-6', buffs: { id: 1 }, weapons: auto, twohand, onehand_shield or dual_wield
  buildSet: ({ characterClass, spec, race, level = 60, talents = '', buffs = {}, weapons = 'auto', priority = 'balanced', zone = 'none', mob = 'none', goal, professions }, items, buffRows) => {
    if (professions) { activeCharacterProfessions = professions; activeCharacterFaction = WOW_RACES[race].faction; }
    activeCharacterClass = characterClass; currentCharacterSpec = spec; activeCharacterRace = race; activeWeightProfile = characterClass + '_' + spec; userCustomizedStatWeights = false;
    talentPoints = [0, 1, 2].map(n => [...(talents.split('-')[n] || '')].map(Number)); activeBuffs = buffs; buffsCatalog = buffRows; catalog = items; activeSourceFilters.add('raid');
    const fields = { ...goalFields(goal), 'cfg-level': { value: String(level) }, 'cfg-weapon-style': { value: weapons }, 'cfg-tank-priority': { value: priority }, 'ws-enc-zone': { value: zone }, 'ws-enc-mobtype': { value: mob } }, find = document.getElementById;
    document.getElementById = (id) => fields[id] || null;
    try { currentGear = {}; autoEquipLevelingBiS(false, true); return { ...currentGear }; } finally { document.getElementById = find; } } };`, context, { filename: 'index.html' });
  const engine = context.__engine;
  const data = [json('catalog_full.json'), json('enchants_data.json'), json('buffs_data.json')];
  engine.applyDropRates(data[0], json('drop_rates.json'));
  for (const item of extraItems) data[0][item.slot].push(item);
  return {
    ...engine,
    catalog: data[0],
    scenarios: json('scenarios_data.json'),
    buffs: data[2],
    addonData: () => engine.addonData(data[0]),
    enchants: data[1],
    listItems: (who, slot) => engine.listItems(who, slot, data[0], data[2]),
    buildSet: (who, items = data[0]) => engine.buildSet(who, items, data[2]),
    simulate: (request) => engine.simulateCombatInBrowser(request, ...data),
    simulateScenario: (scenario, request) => engine.simulateSingleScenarioInBrowser(scenario, request, ...data)
  };
}
