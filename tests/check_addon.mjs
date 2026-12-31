// Runs the in-game addon's own Lua files (with fengari, a Lua in JavaScript) against a stand-in for the game, and checks that
// the addon scores items and picks sets exactly like the page does, for the same character with the same gear in the bags.
import fs from 'node:fs';
import os from 'node:os';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { loadEngine } from './engine.mjs';
import { SPECS, bestScores } from '../tools/addon_best.mjs';
import { itemsLua, dropsLua } from '../tools/addon_items.mjs';

const ADDON = new URL('../addon/WoWSimLab/', import.meta.url);
const file = (name) => fs.readFileSync(new URL(name, ADDON), 'utf8');

function loadAddon(items) {
  const box = { console, setTimeout, clearTimeout }; box.window = box.self = box;
  vm.runInNewContext(fs.readFileSync(new URL('./vendor/fengari-web.js', import.meta.url), 'utf8'), box);
  const { lua, lauxlib, lualib, to_luastring, to_jsstring } = box.fengari || box.window.fengari;
  const L = lauxlib.luaL_newstate(); lualib.luaL_openlibs(L);
  const run = (code, name = 'check') => {
    lua.lua_settop(L, 0);
    if (lauxlib.luaL_loadbuffer(L, to_luastring(code), null, to_luastring('@' + name)) || lua.lua_pcall(L, 0, 1, 0)) throw new Error(to_jsstring(lua.lua_tostring(L, -1)));
    return lua.lua_isnil(L, -1) || lua.lua_gettop(L) === 0 ? null : to_jsstring(lauxlib.luaL_tolstring(L, -1));
  };
  // The parts of the game the scoring uses. ME, BAG and ITEMS are filled in by the checks
  run(`
    loadstring = load; function wipe(t) for k in pairs(t) do t[k] = nil end end
    ITEM_BIND_ON_PICKUP, ITEM_SOULBOUND, ITEM_BIND_ON_EQUIP = "Binds when picked up", "Soulbound", "Binds when equipped"
    ME, BAG, ITEMS, WorldFrame, SlashCmdList, WORN = { talents = {} }, {}, {}, {}, {}, {}
    local lines = 0
    function CreateFrame() return setmetatable({
      SetHyperlink = function(_, link) local it = ITEMS[tonumber(link:match("item:(%d+)"))]; lines = #it.tip
        for i, text in ipairs(it.tip) do _G["WoWSimLabScanTooltipTextLeft" .. i] = { GetText = function() return text end } end end,
      NumLines = function() return lines end, CreateFontString = function() return CreateFrame() end, CreateTexture = function() return CreateFrame() end }, { __index = function() return function() end end }) end
    function UnitClass() return ME.className, ME.class end
    function UnitRace() return ME.race, ME.race end
    function UnitLevel() return ME.level end
    function UnitName() return "Tester" end
    function GetRealmName() return "Realm" end
    function GetNumSkillLines() return 0 end
    function GetTalentInfo(tab, i) return "t", 0, 0, 0, tonumber(((ME.talents[tab] or ""):sub(i, i))) or 0 end
    function GetItemInfo(link) local it = ITEMS[tonumber(link:match("item:(%d+)"))]
      return it.name, link, 3, it.ilvl, it.reqLvl, "", it.subType, 1, it.loc, 0, 1, it.classID, it.subclassID end
    function GetItemStats(link) return ITEMS[tonumber(link:match("item:(%d+)"))].stats end
    function GetInventoryItemLink(_, slot) return WORN[slot] end
    BANK = {}; function ClearCursor() end
    function GetContainerNumSlots(bag) return bag == 0 and #BAG or BANK[bag] and #BANK[bag] or 0 end
    function GetContainerItemLink(bag, slot) if BANK[bag] then return BANK[bag][slot] end return BAG[slot] end`);
  for (const name of ['SimData.lua', 'SimProfile.lua', 'Character.lua', 'Export.lua', 'Scoring.lua', 'Sets.lua']) run(file(name), name);
  if (items) for (const name of ['Items.lua', 'Drops.lua', 'Catalog.lua']) run(file(name), name);
  return run;
}

const toLua = (v) => v === null || v === undefined ? 'nil' : typeof v === 'object'
  ? '{' + (Array.isArray(v) ? v.map(toLua) : Object.entries(v).map(([k, x]) => `[${/^\d+$/.test(k) ? k : JSON.stringify(k)}]=${toLua(x)}`)).join(',') + '}'
  : JSON.stringify(v);

const LOC = { 1: 'HEAD', 2: 'NECK', 3: 'SHOULDER', 5: 'CHEST', 6: 'WAIST', 7: 'LEGS', 8: 'FEET', 9: 'WRIST', 10: 'HAND', 11: 'FINGER', 12: 'TRINKET', 13: 'WEAPON', 14: 'SHIELD', 15: 'RANGED', 16: 'CLOAK', 17: '2HWEAPON', 20: 'ROBE', 21: 'WEAPONMAINHAND', 22: 'WEAPONOFFHAND', 23: 'HOLDABLE', 25: 'THROWN', 26: 'RANGEDRIGHT', 28: 'RELIC' };
const STAT = { Str: 'STRENGTH', Agi: 'AGILITY', Sta: 'STAMINA', Int: 'INTELLECT', Spi: 'SPIRIT', AP: 'ATTACK_POWER', RAP: 'RANGED_ATTACK_POWER', SP: 'SPELL_POWER', SpellDmg: 'SPELL_DAMAGE_DONE', Healing: 'SPELL_HEALING_DONE', MP5: 'POWER_REGEN0', HP5: 'HEALTH_REGEN', Def: 'DEFENSE_SKILL_RATING', Dodge: 'DODGE_RATING', Parry: 'PARRY_RATING', Block: 'BLOCK_RATING', BlockValue: 'BLOCK_VALUE', Crit: 'CRIT_RATING', Hit: 'HIT_RATING', Haste: 'HASTE_RATING', Exp: 'EXPERTISE_RATING', SpellPen: 'SPELL_PENETRATION', RangedHit: 'HIT_RANGED_RATING' };

// A catalogue item as the game would describe it
function gameItem(it, unique) {
  const stats = { RESISTANCE0_NAME: (it.armor || 0) + (it.parsedStats?.BonusArmor || 0), ITEM_MOD_DAMAGE_PER_SECOND_SHORT: it.dps || 0 }, tip = [it.name];
  for (const [k, v] of Object.entries(it.parsedStats || {})) {
    if (STAT[k]) stats[`ITEM_MOD_${STAT[k]}_SHORT`] = k === 'Haste' ? v * 10 : v; // the game gives haste as a rating, 10 for each percent
    const school = k.match(/^(Shadow|Fire|Frost|Nature|Arcane|Holy)SP$/); if (school) tip.push(`Equip: Increases damage done by ${school[1]} spells and effects by up to ${v}.`);
    const chance = { Crit: 'get a critical strike', Hit: 'hit', Dodge: 'dodge an attack', Parry: 'parry an attack', Block: 'block attacks with a shield' }[k]; if (chance && v > 0) tip.push(`Equip: ${k === 'Crit' ? 'Improves your chance to get a critical strike' : `Increases your chance to ${chance}`} by ${v}%.`);
    if (k === 'WeaponDmg') tip.push(`+${v} Weapon Damage`);
  }
  const kinds = { humanoid: 'Humanoids', beast: 'Beasts', undead: 'Undead', demon: 'Demons', dragonkin: 'Dragonkin', elemental: 'Elementals', mechanical: 'Mechanical units', giant: 'Giants' };
  for (const x of it.situational || []) if (x.mobs && x.stats.AP) tip.push(`Equip: +${x.stats.AP} Attack Power against ${x.mobs.map(m => kinds[m]).join(' and ')}.`);
  if (it.limitCategory) tip.push(`Unique-Equipped: Group ${it.limitCategory} (1)`); else if (unique) tip.push('Unique-Equipped');
  if (it.speed) tip.push(`Speed ${it.speed.toFixed(2)}`);
  return { name: it.name, ilvl: it.ilvl || 0, reqLvl: it.itemReqLvl ?? it.reqLvl ?? 0, subType: it.armorType || '', loc: 'INVTYPE_' + LOC[it.invType], classID: it.itemClass ?? 4, subclassID: it.subclass ?? 0, stats, tip };
}

const SETUP = { auto: 'auto', twohand: 'twohand', shield: 'onehand_shield', dualwield: 'dual_wield' };
const HIT = { warrior: ['', '', ''], druid: ['0000020000', '', ''], hunter: ['', '', '0000000300'], mage: ['', '', '0030000000'], paladin: ['', '0030000000', ''], priest: ['', '', '5000000000'], rogue: ['', '0000030000', ''], shaman: ['', '', '0300000000'], warlock: ['0300000000', '', ''] };

function compareAddon({ bags = 1, levels = [24, 43, 60], part = 0, parts = 1 } = {}) {
  const engine = loadEngine(), run = loadAddon(), problems = [], config = JSON.parse(fs.readFileSync(new URL('../scoring_config.json', import.meta.url), 'utf8'));
  const goals = {}; let seed = 7 + part, sets = 0, scores = 0, turn = 0;
  const random = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * n); };
  // What the player owns: where it came from no longer matters, and its random enchantment is already on it
  const owned = {};
  for (const [slot, list] of Object.entries(engine.catalog)) owned[slot] = list.filter(i => LOC[i.invType] && !i.rand && !engine.UNAVAILABLE_ITEM_IDS.has(i.id) && !i.classAllowlist && !i.requiredProfessionName).map(i => ({ ...i, obtainSources: null, craftedProfession: null, sourceLabel: '', raceMask: null, factionRestriction: null, isBoP: false, sourceCategory: i.sourceCategory === 'quest' ? 'quest' : 'world' }));
  for (const [cls, defs] of Object.entries(config.defaultFourSets)) for (const [n, def] of defs.entries()) for (const level of levels) for (let bag = 0; bag < bags; bag++) {
    if (def.weightOverrides || turn++ % parts !== part) continue; // the page has no sets with changed weights
    const characterClass = cls.toLowerCase(), tank = def.specKey === 'SHAMAN_TANK_CUSTOM', spec = tank ? 'tank' : def.specKey;
    const races = engine.CLASS_RACES[characterClass].map(r => r.id || r.key || r), race = races[random(races.length)], priority = ['balanced', 'threat', 'survival'][(bag + turn + n) % 3];
    const who = { characterClass, spec, race, level, weapons: SETUP[def.weaponSetup], priority, talents: HIT[characterClass].join('-') };
    // Every other set is for a place and its creatures: some items and sets are better there
    const place = turn % 2 ? null : [['forest', 'beast'], ['2017', 'undead'], ['2717', 'elemental'], ['618', 'humanoid'], ['haunted', 'demon'], ['mountain', 'dragonkin']][random(6)];
    if (place) [who.zone, who.mob] = place;
    // Two of three sets are for a chosen goal, and the PvP sets always for PvP
    const vs = ['anyone', 'melee', 'casters'][turn % 3], prio = ['balanced', 'survive', 'damage'][(turn >> 1) % 3], kind = def.goal || [null, 'pvp', ['world', 'dungeon', 'packs', 'raid'][(turn >> 2) % 4]][turn % 5 % 3];
    if (kind) { who.goal = { kind: kind === 'packs' ? 'dungeon' : kind, fight: kind === 'packs' ? 'packs' : 'boss', vs, prio }; goals[kind] = (goals[kind] || 0) + 1; }
    if (kind === 'pvp') who.mob = 'none'; // players are no beasts, whatever lives there
    // A bag of useful things: per slot a few of the 40 best items at this level, some from the same item set
    const bagItems = {}, all = new Map();
    for (const [slot, list] of Object.entries(owned)) {
      const good = list.filter(i => (i.itemReqLvl ?? i.reqLvl ?? 0) <= level).map(i => [engine.scoreItem(i, slot, who), i]).filter(x => x[0] > 0).sort((a, b) => b[0] - a[0]).slice(0, 40).map(x => x[1]);
      bagItems[slot] = []; for (let k = 0; k < 3 && good.length; k++) bagItems[slot].push(good.splice(random(good.length), 1)[0]);
    }
    const setId = Object.values(owned).flat().filter(i => i.setId && engine.scoreItem(i, i.slot, who) > 0 && (i.itemReqLvl ?? i.reqLvl ?? 0) <= level).map(i => i.setId);
    if (setId.length) { const id = setId[random(setId.length)]; for (const [slot, list] of Object.entries(owned)) for (const i of list) if (i.setId === id && !bagItems[slot].some(b => b.id === i.id)) bagItems[slot].push(i); }
    // A weapon that fits both hands is one item in the bag
    for (const i of [...bagItems.mainhand, ...bagItems.offhand]) for (const slot of ['mainhand', 'offhand']) { const twin = owned[slot].find(x => x.id === i.id); if (twin && !bagItems[slot].some(x => x.id === i.id)) bagItems[slot].push(twin); }
    for (const list of Object.values(bagItems)) for (const i of list) all.set(i.id, i);
    const page = engine.buildSet(who, bagItems);
    const items = {}, links = [];
    for (const i of all.values()) { items[i.id] = gameItem(i, engine.isUniqueItem(i)); links.push(`item:${i.id}`); if (engine.haveSecondCopyOfItem(i)) links.push(`item:${i.id}`); }
    const raceName = race === 'undead' ? 'Scourge' : race[0].toUpperCase() + race.slice(1);
    const out = run(`
      ME = { class = "${cls}", className = "${cls}", race = "${raceName}", level = ${level}, talents = ${toLua(who.talents.split('-'))} }; ITEMS = ${toLua(items)}; BAG = ${toLua(links)}; WoWSimLabDB = {}
      local S, out = WoWSimLab.Scoring, {}; S:GetDB().tankPriority = "${priority}"; S:GetDB().noRaidBuffs = true; S:GetDB().zone = ${place ? (/^\d/.test(place[0]) ? place[0] : `"${place[0]}"`) : '"none"'}; S:GetDB().enemy = "${place ? place[1] : 'none'}"; S:GetDB().goal = "${def.goal ? 'raid' : kind || 'auto'}"; S:GetDB().goalVs = "${vs}"; S:GetDB().goalPrio = "${prio}"; S:InvalidateCaches(); WoWSimLab.Character:Reset()
      local def = WoWSimLab_Data.defaultFourSets["${cls}"][${n + 1}]
      for slot, c in pairs((S:PlanSet(def, S:GetAllOwnedGear(), ${level}))) do out[#out + 1] = slot .. "=" .. c.entry.parsed.id .. "=" .. c.score end
      return table.concat(out, " ")`);
    const addon = Object.fromEntries(out.split(' ').filter(Boolean).map(x => { const [slot, id, score] = x.split('='); return [slot, { id: Number(id), score: Number(score) }]; }));
    sets++;
    const same = (a, b) => ['ring', 'trinket'].every(k => [a[k + 1], a[k + 2]].sort().join() === [b[k + 1], b[k + 2]].sort().join()) && Object.keys(page).every(slot => /ring|trinket/.test(slot) || (a[slot] || 0) === (b[slot] || 0));
    const ids = Object.fromEntries(Object.entries(addon).map(([slot, c]) => [slot, c.id])), pageIds = Object.fromEntries(Object.keys(page).map(s => [s, page[s] || undefined]));
    if (!same(pageIds, ids)) problems.push(`${characterClass} ${def.name} level ${level} (${race}, ${priority}, for ${kind || 'the usual goal'} ${vs} ${prio}): ` + Object.keys(page).filter(s => (page[s] || 0) !== (ids[s] || 0)).map(s => `${s} ${items[page[s]]?.name || '-'} here, ${items[ids[s]]?.name || '-'} in the addon`).join('; '));
    for (const [slot, c] of Object.entries(addon)) if (!/hand/.test(slot)) { scores++; const want = engine.scoreItem(all.get(c.id), slot, who); if (Math.abs(want - c.score) > 0.11) problems.push(`${characterClass} ${def.name} level ${level}: ${items[c.id].name} scores ${want} here, ${c.score} in the addon`); }
  }
  // The arrows on items: worth in the set as a whole, from a quicker calculation than building the whole set again
  let arrows = 0;
  for (const [cls, specKey] of [['WARRIOR', 'fury'], ['MAGE', 'frost'], ['SHAMAN', 'enhancement'], ['WARRIOR', 'protection']]) {
    if (turn++ % parts !== part) continue;
    const characterClass = cls.toLowerCase(), who = { characterClass, spec: specKey, race: characterClass === 'mage' ? 'gnome' : 'orc', level: 60 }, items = {}, bag = [], fresh = [];
    for (const [slot, list] of Object.entries(owned)) {
      const good = list.map(i => [engine.scoreItem(i, slot, who), i]).filter(x => x[0] > 0).sort((a, b) => b[0] - a[0]).slice(0, 30).map(x => x[1]);
      for (let k = 0; k < 4 && good.length; k++) { const i = good.splice(random(good.length), 1)[0]; if (items[i.id]) continue; items[i.id] = gameItem(i, engine.isUniqueItem(i)); (k < 3 ? bag : fresh).push(`item:${i.id}`); }
    }
    const out = run(`ME = { class = "${cls}", className = "${cls}", race = "${who.race === 'gnome' ? 'Gnome' : 'Orc'}", level = 60, talents = {} }; ITEMS = ${toLua(items)}; BAG = ${toLua(bag)}; WoWSimLabDB = {}
      local S, out, index = WoWSimLab.Scoring, {}, 1; S:InvalidateCaches(); WoWSimLab.Character:Reset()
      local def; for i, d in ipairs(S:GetFourSets()) do if d.specKey == "${specKey}" and not d.weightOverrides then def, index = d, i end end
      local entries = S:GetAllOwnedGear(); local before, total = S:PlanSet(def, entries, 60)
      for _, c in pairs(before) do local r = S:EvaluateItem(c.entry.parsed.link, true).setResults[index]; if r.ok and (not r.isBestOwned or r.isUpgrade) then out[#out + 1] = "worn|0|0|" .. c.entry.parsed.name end end
      local plan = WoWSimLab.Sets:ComputeBestOwnedPlan(def) -- what the addon equips
      for slot, c in pairs(before) do if not plan[slot] or plan[slot].parsed.id ~= c.entry.parsed.id then out[#out + 1] = "equip|0|0|" .. slot .. " " .. c.entry.parsed.name end end
      for _, link in ipairs(${toLua(fresh)}) do
        local p = S:ParseItem(link); local r = S:EvaluateItem(link, false).setResults[index]
        if r.ok then local with = { { parsed = p, location = "new" } }; for _, e in ipairs(entries) do with[#with + 1] = e end
          local _, better = S:PlanSet(def, with, 60); out[#out + 1] = table.concat({ "new", better - total, r.delta, p.name }, "|") end
      end
      return table.concat(out, "\\n")`);
    for (const [kind, gain, shown, name] of out.split('\n').filter(Boolean).map(l => l.split('|'))) {
      arrows++;
      if (kind === 'equip') problems.push(`${characterClass} ${specKey}: ${name} is in the best set, but the addon would not equip it`);
      else if (kind === 'worn') problems.push(`${characterClass} ${specKey}: ${name} is in the best set, but not marked as such`);
      else if (Math.abs(Math.max(0, Number(shown)) - Math.max(0, gain)) > Math.max(1, gain * 0.1)) problems.push(`${characterClass} ${specKey}: ${name} adds ${Number(gain).toFixed(1)} to the set, the arrow says ${Number(shown).toFixed(1)}`);
    }
  }
  return { problems, sets, scores, arrows, goals };
}

// Items.lua is what the page's items make today
const itemsFileProblems = () => {
  const engine = loadEngine(), problems = [['Items.lua', itemsLua(engine)], ['Drops.lua', dropsLua(engine)]].filter(([name, text]) => file(name) !== text).map(([name]) => `${name} is out of date (run: node tools/addon_items.mjs --write)`);
  // Every drop chance reads as on the page
  const run = loadAddon(true), items = [...new Map(Object.values(engine.catalog).flat().filter(i => i.id && !engine.UNAVAILABLE_ITEM_IDS.has(i.id)).map(i => [i.id, i])).values()];
  const page = items.map(i => `${i.id} ${engine.dropLines(i).map(l => `${l.who}: ${l.text}`).join('; ')} / ${i.obtainSources.map(s => engine.dropShort(s)).join('; ')}`);
  const addon = run(`local C, out = WoWSimLab.Catalog, {}; for _, i in ipairs(${toLua(items.map(i => [i.id, i.obtainSources.map(s => ({ detail: s.detail }))]))}) do local a, b = {}, {}
    for _, l in ipairs(C:DropLines(i[1])) do a[#a + 1] = l[1] .. ": " .. l[2] end; for _, s in ipairs(i[2]) do b[#b + 1] = C:DropShort(i[1], s) end
    out[#out + 1] = i[1] .. " " .. table.concat(a, "; ") .. " / " .. table.concat(b, "; ") end; return table.concat(out, "\\n")`).split('\n');
  const wrong = page.filter((l, i) => l !== addon[i]); if (wrong.length) problems.push(`${wrong.length} drop chances differ, such as "${wrong[0]}" here and "${addon[page.indexOf(wrong[0])]}" in the addon`);
  if (page.filter(l => l.includes('%')).length < 900) problems.push('the drop chances are missing');
  return problems;
};

// The gear planner of the addon: the same items as on the page, in the same order, with the same scores and levels
export function catalogProblems({ part = 0, parts = 1 } = {}) {
  const engine = loadEngine(), run = loadAddon(true), problems = [], config = JSON.parse(fs.readFileSync(new URL('../scoring_config.json', import.meta.url), 'utf8'));
  let turn = 0, seed = 11, lists = 0, items = 0;
  const random = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * n); };
  const SLOTS = ['head', 'neck', 'shoulders', 'back', 'chest', 'wrist', 'hands', 'waist', 'legs', 'feet', 'ring1', 'ring2', 'trinket1', 'trinket2', 'mainhand', 'offhand', 'relic'], SOURCES = ['world', 'quest', 'dungeon', 'crafted', 'pvp', 'rep', 'vendor'];
  for (const [cls, defs] of Object.entries(config.defaultFourSets)) for (const [n, def] of defs.entries()) {
    if (def.weightOverrides || def.specKey === 'survivalmelee') continue; // the page has no such specs
    const characterClass = cls.toLowerCase(), races = engine.CLASS_RACES[characterClass].map(r => r.id || r.key || r), race = races[random(races.length)], level = [19, 34, 47, 53, 60][random(5)];
    const professions = [['tailoring', 'enchanting'], ['blacksmithing', 'engineering'], ['leatherworking', 'mining'], []][random(4)], otherProfs = random(2) === 1, any = random(2) === 1;
    const spec = Object.keys(Object.fromEntries(engine.WOW_CLASSES[characterClass].specs.map(s => [s.id, 0]))).find(id => engine.resolveForeverModelSpecKey(characterClass, id, `${characterClass}_${id}`) === def.specKey);
    const goal = def.goal || ['auto', 'pvp', 'auto', 'dungeon'][turn % 4];
    const who = { characterClass, spec, race, level, weapons: SETUP[def.weaponSetup], talents: HIT[characterClass].join('-'), professions, otherProfs, sources: any ? undefined : SOURCES, gear: {}, ...(goal === 'auto' ? {} : { goal: { kind: goal } }) };
    const picks = [random(17), random(17), ...(n ? [] : [14, 15])], rolls = SLOTS.map(() => random(12));
    if (turn++ % parts !== part) continue;
    // Something is worn already, so that hit and set bonuses play a part
    for (const [k, slot] of SLOTS.entries()) if (k % 2) { const e = engine.listItems({ ...who, gear: {} }, slot).filter(x => x.rank)[rolls[k]]; if (e && !(slot === 'offhand')) who.gear[slot] = e.item.id; }
    run(`ME = { class = "${cls}", className = "${cls}", race = "${race === 'undead' ? 'Scourge' : race[0].toUpperCase() + race.slice(1)}", level = ${level}, talents = ${toLua(who.talents.split('-'))} }; WoWSimLabDB = {}
      S, C = WoWSimLab.Scoring, WoWSimLab.Catalog; S:GetDB().noRaidBuffs = true; S:GetDB().zone = "none"; S:GetDB().enemy = "none"; S:GetDB().goal = "${goal}"; S:InvalidateCaches(); WoWSimLab.Character:Reset()
      function S:GetPlayerProfessions() return ${toLua(Object.fromEntries(professions.map(p => [p, 300])))} end; DEF = WoWSimLab_Data.defaultFourSets["${cls}"][${n + 1}]`);
    for (const slot of new Set(picks.map(k => SLOTS[k]))) {
      const page = engine.listItems(who, slot), out = run(`local out = {}; for _, e in ipairs(C:List("${slot}", ${level}, DEF, { gear = ${toLua(who.gear)}, versions = {}, anySource = ${any}, otherProfs = ${otherProfs} })) do
        out[#out + 1] = ("%d|%.1f|%d|%d|%d|%s|%s"):format(e.item.id, e.score, e.rank, e.pct, e.reqLvl, e.version and e.version.name or "", e.source and e.source.detail or "") end; return table.concat(out, "\\n")`);
      const addon = out.split('\n').filter(Boolean).map(l => l.split('|')), at = `${characterClass} ${def.name} level ${level} ${race}, ${slot}`;
      lists++; items += page.length;
      const mine = new Map(addon.map((r, i) => [Number(r[0]), { r, i }])), wrong = [];
      if (page.length !== addon.length) wrong.push(`${page.length} items here, ${addon.length} in the addon`);
      for (const [i, e] of page.entries()) {
        const found = mine.get(e.item.id), name = e.item.name;
        if (!found) { wrong.push(`${name} is missing in the addon`); continue; }
        const [, score, rank, , req, version, source] = found.r;
        if (Math.abs(score - e.score) > 0.11) wrong.push(`${name} scores ${e.score} here, ${score} in the addon`);
        // Two items within the rounding of each other may change places
        else if (found.i !== i && Math.abs((page[found.i]?.score ?? -1) - e.score) > 0.21) wrong.push(`${name} is number ${i + 1} here, ${found.i + 1} in the addon`);
        else if (Number(req) !== e.reqLvl) wrong.push(`${name} needs level ${e.reqLvl} here, ${req} in the addon`);
        else if (Boolean(Number(rank)) !== Boolean(e.rank)) wrong.push(`${name} can be used in only one of the two`);
        else if (!e.isProfessionIneligible && (e.suffixName || '') !== version) wrong.push(`${name} is ${e.suffixName} here, ${version} in the addon`);
        else if (e.activeSource && (e.activeSource.detail || e.activeSource.label).replace(/\s+/g, ' ').trim() !== source) wrong.push(`${name} comes from ${e.activeSource.detail} here, ${source} in the addon`);
      }
      if (wrong.length) problems.push(`${at}: ${wrong.length} differences, such as ${wrong.slice(0, 3).join('; ')}`);
    }
  }
  return { problems, lists, items };
}

// The gear planner: opened from the minimap, used with clicks, and its links read by the page
const BY_CLASS = [['WARRIOR', 'Orc', 'fury', 42], ['PALADIN', 'Human', 'retribution', 60], ['HUNTER', 'Troll', 'marksmanship', 47], ['ROGUE', 'Scourge', 'combat', 34], ['PRIEST', 'Scourge', 'shadow', 60], ['MAGE', 'Gnome', 'frost', 42], ['WARLOCK', 'Orc', 'affliction', 52], ['DRUID', 'Tauren', 'bear', 28]];
export function plannerProblems(look, classes) {
  const problems = [], engine = loadEngine(), byId = (id) => Object.values(engine.catalog).flat().find(i => i.id === id), must = (ok, what) => { if (!ok) problems.push('gear planner: ' + what); };
  const start = (cls, race, level, gear, talents = []) => {
    const run = loadAddon(true), all = Object.entries(gear).map(([slot, id]) => [slot, byId(id)]);
    run(`ME = { class = "${cls}", className = "${cls}", race = "${race}", level = ${level}, talents = ${toLua(talents)} }; ITEMS = ${toLua(Object.fromEntries(all.map(([, i]) => [i.id, gameItem(i, false)])))}; WoWSimLabDB = {}
      function UnitFactionGroup() return "Horde" end; function S_PROFS() return { tailoring = 300 } end; math.atan2 = math.atan2 or math.atan
      FIGHT = false; function InCombatLockdown() return FIGHT end; function print() end; MENUS = nil
      MenuUtil = { CreateContextMenu = function(_, build) MENUS = {}; local function add(_, text, get, set) MENUS[#MENUS + 1] = { text = text, get = get, set = set } end
        local root = { CreateTitle = function() end, CreateRadio = add, CreateCheckbox = add, SetScrollMode = function() end }; root.CreateButton = function() return root end; build(nil, root) end }
      function choose(text) for _, m in ipairs(MENUS) do if m.text:find(text, 1, true) then m.set(); return end end; error("no menu entry " .. text) end` + FRAMES);
    run(`Minimap = CreateFrame("Frame"); Minimap.w = 140; UISpecialFrames = {}`);
    for (const name of ['SetBar.lua', 'Planner.lua']) run(file(name), name);
    run(`S, C, P = WoWSimLab.Scoring, WoWSimLab.Catalog, WoWSimLab.Planner; function S:GetPlayerProfessions() return S_PROFS() end
      for slot, id in pairs(${toLua(gear)}) do WORN[S.SLOT_TO_INVSLOT[slot]] = "item:" .. id .. ":0" end; S:InvalidateCaches()
      WoWSimLab.SetBar:RegisterOptions(); for _, f in ipairs(EVENTS.PLAYER_LOGIN) do f.scripts.OnEvent(f, "PLAYER_LOGIN") end
      function click(b, mouse) b.scripts.OnClick(b, mouse or "LeftButton") end
      function row(name) for _, r in ipairs(P.rows) do if r.shown and r.entry.item.name == name then return r end end; error("not in the list: " .. name) end
      function names() local l = {}; for _, r in ipairs(P.rows) do if r.shown then l[#l + 1] = r.entry.item.id end end; return table.concat(l, ",") end
      function gear() local l = {}; for slot, id in pairs((P:Plan()).gear) do l[#l + 1] = slot .. "=" .. id end; table.sort(l); return table.concat(l, " ") end`);
    return { run, say: (lua) => run(`return tostring(${lua})`) };
  };
  try {
    if (classes) {
      // Every class can open it, fill it and make a link the page reads
      for (const [cls, race, spec, level] of classes) {
        const { run, say } = start(cls, race, level, {}, HIT[cls.toLowerCase()]), characterClass = cls.toLowerCase(), own = race === 'Scourge' ? 'undead' : race.toLowerCase();
        run(`function UnitFactionGroup() return "${engine.WOW_RACES[own].faction}" end; S:GetDB().noRaidBuffs = true; S:GetDB().zone = "none"; S:GetDB().enemy = "none"; WoWSimLab.Character:Reset(); C:Sources().raid = true; S:InvalidateCaches()
          for i, d in ipairs(S:GetFourSets()) do if d.specKey == "${spec}" then P.setIndex = P.setIndex or i end end; click(P.icon); click(P.frame["Best in game"])`);
        const setup = SETUP[say('P:Set().weaponSetup')], plan = say('gear()'), link = say(`C:Link(P:Plan(), P:Set(), ${level})`).match(/#gear=(\w+)\/(\w+)\/(\w+)\/([\w-]+)$/), read = link && engine.readPlanner(link[4]);
        const page = engine.buildSet({ characterClass, spec: link?.[2], race: own, level, weapons: setup, talents: HIT[characterClass].join('-'), professions: { prof1: 'tailoring', prof2: '' } });
        const wants = Object.entries(page).filter(([, id]) => id).map(([k, v]) => `${k}=${v}`).sort().join(' '); must(plan === wants, `${cls} ${spec} level ${level}: Auto-Build on the page takes ${wants.split(' ').filter(x => !plan.includes(x)).join(' ')}, "Best in game" ${plan.split(' ').filter(x => !wants.includes(x)).join(' ')}`);
        must(read && read.items.length === plan.split(' ').length, `${cls}: the page reads ${read?.items.length} items`);
        must(link && engine.WOW_CLASSES[link[1]].specs.some(s => s.id === link[2]) && link[3] === own, `${cls}: spec or race in ${link?.[0]}`);
      }
      return problems;
    }
    const top = (slot, n, fine = () => true) => engine.listItems({ characterClass: 'shaman', spec: 'enhancement', race: 'tauren', level: 53, weapons: 'twohand', professions: ['tailoring'], sources: ['world', 'quest', 'dungeon', 'crafted', 'pvp', 'rep', 'vendor'], gear: {} }, slot).filter(e => e.rank && !e.item.rand && fine(e.item))[n].item;
    const worn = { head: top('head', 4).id, chest: top('chest', 9).id, ring1: top('ring1', 3).id, ring2: top('ring1', 8).id, trinket1: top('trinket1', 2).id, mainhand: top('mainhand', 5, i => i.invType !== 17).id, offhand: top('offhand', 2, i => i.invType === 14).id };
    const { run, say } = start('SHAMAN', 'Tauren', 53, worn, ['0505001000000000', '055030310151212251']);
    must(say('P.icon.shown') === 'true' && say('P.icon.parent == Minimap') === 'true', 'no button on the minimap');
    run('click(P.icon, "RightButton")'); must(say('OPENED') === '7' && say('P.frame == nil') === 'true', 'right-click on the minimap does not open the settings');
    run('click(P.icon)'); must(say('P.frame.shown') === 'true', 'left-click on the minimap does not open it');
    const listed = Object.entries(worn).map(([k, v]) => `${k}=${v}`).sort().join(' '); must(say('gear()') === listed, `it does not start with the worn gear: ${say('gear()')}, not ${listed}`);
    // The list is the page's list
    const who = { characterClass: 'shaman', spec: 'enhancement', race: 'tauren', level: 53, weapons: 'twohand', professions: ['tailoring'], otherProfs: false, talents: '0505001-055030310151212251', sources: ['world', 'quest', 'dungeon', 'crafted', 'pvp', 'rep', 'vendor'] };
    const page = (slot, extra = {}, fine = () => true) => engine.listItems({ ...who, gear: worn, ...extra }, slot).filter(e => !e.isOverlevel && !e.isProfessionIneligible && fine(e)).slice(0, 9).map(e => e.item.id).join(',');
    run('S:GetDB().noRaidBuffs = true; S:GetDB().zone = "none"; S:GetDB().enemy = "none"; S:InvalidateCaches(); P:Refresh()');
    must(say('names()') === page('head'), `it lists ${say('names()')} for the head, the page ${page('head')}`);
    run('click(P.frame.sources); choose("Raids")'); const raids = [...who.sources, 'raid']; must(say('names()') === page('head', { sources: raids }), 'with raids it lists other items than the page'); run('choose("Raids")');
    run('click(P.slots.legs)'); must(say('names()') === page('legs'), 'a click on a slot does not list its items');
    run('BEFORE = P.frame.count.text; P.frame.higher.checked = true; click(P.frame.higher)'); must(say('BEFORE ~= P.frame.count.text') === 'true', '"Higher levels" lists nothing more'); run('P.frame.higher.checked = nil; click(P.frame.higher)');
    { // Rank and percentage have the colour of the share of the best, as in the tooltips
      const colors = new Set(), from = [['90', 'be5aff'], ['75', '3896ff'], ['50', '2ecc71'], ['25', 'e2e8f0'], ['0', '94a3b8']];
      for (let k = 0; k < 40; k++) { // the whole list, a piece at a time
        for (const l of run(`P:Scroll(${k * 8}); local l = {}; for _, r in ipairs(P.rows) do if r.shown and not r.entry.bad then l[#l + 1] = r.entry.share * 100 .. " " .. r.rank.text end end; return table.concat(l, "\\n")`).split('\n').filter(Boolean)) {
          const [, share, color, rank, pct] = l.match(/^([\d.e-]+) \|cff(\w{6})#(\d+)  (\d+)%\|r$/) || [], want = rank === '1' ? 'ff8c1a' : from.find(([x]) => Number(share) >= Number(x))?.[1];
          if (!rank || color !== want || (rank !== '1' && Number(pct) > 99)) { must(false, `the rank in the list is "${l}", its colour should be ${want}`); k = 99; break; }
          colors.add(color);
        }
      }
      must(colors.size >= 5, `only ${colors.size} rank colours were seen`); run('P:Scroll(0)');
    }
    run('P.frame.wheel.scripts.OnMouseWheel(P.frame.wheel, -1)'); must(say('P.rows[1].entry.rank') === '4', 'the mouse wheel does not scroll'); run('P:Scroll(0)');
    { // Where it drops, with the chance per kill
      const e = engine.listItems({ characterClass: 'shaman', spec: 'enhancement', race: 'tauren', level: 53, weapons: 'twohand', professions: ['tailoring'], gear: {} }, 'legs').find(x => x.rank && x.activeSource?.drop?.kills && x.activeSource.drop.pct && x.activeSource.cat === 'dungeon');
      run(`P.frame.search:SetText("${e.item.name}")`); const said = say(`row("${e.item.name}").source.text`).replace(/\|c[0-9a-f]{8}|\|r/g, ''); must(said.includes(`${engine.dropShort(e.activeSource)}  ${e.activeSource.detail}`), `the row of ${e.item.name} says "${said}" without its drop chance`); run('P.frame.search:SetText("")');
    }
    const leg = top('legs', 0); run(`P.frame.search:SetText("${leg.name.toUpperCase()}")`); must(say('P.rows[1].entry.item.id') === String(leg.id), 'the search does not find an item by name');
    run('click(P.rows[1]); P.frame.search:SetText("")'); must(say('(P:Plan()).gear.legs') === String(leg.id), 'a click does not plan the item'); must(/\+\d/.test(say('P.frame.total.text')), `the total does not show the gain: ${say('P.frame.total.text')}`);
    run('click(P.slots.legs, "RightButton")'); must(say('(P:Plan()).gear.legs') === 'nil', 'right-click does not empty a slot');
    // What cannot be worn together
    const two = top('mainhand', 0, i => i.invType === 17); run(`click(P.slots.mainhand); P.frame.search:SetText("${two.name}"); click(row("${two.name}")); P.frame.search:SetText("")`);
    must(say('(P:Plan()).gear.offhand') === 'nil' && say('P.frame.note.text:find("Off hand") ~= nil') === 'true', 'a two-hander leaves the off hand, or does not say so');
    const ring = byId(worn.ring1); run(`click(P.slots.ring2); P.frame.search:SetText("${ring.name}"); click(row("${ring.name}")); P.frame.search:SetText("")`);
    must(say('(P:Plan()).gear.ring1') === String(worn.ring2) && say('(P:Plan()).gear.ring2') === String(worn.ring1), 'the ring of the other finger is there twice or gone');
    // Random stats
    const random = engine.listItems({ ...who, gear: {} }, 'waist').find(e => e.rank && e.item.rand); run(`click(P.slots.waist); P.frame.search:SetText("${random.item.name}"); R = row("${random.item.name}"); click(R); click(R, "RightButton"); choose("of Stamina")`);
    must(say('P.slots.waist.name.text:find("of Stamina", 1, true) ~= nil') === 'true', 'the chosen random stats are not used'); run('P.frame.search:SetText("")');
    // Level and set
    run('click(P.frame.up); click(P.frame.up)'); must(say('P:Level()') === '55', 'the level buttons do nothing'); run('click(P.frame.level)'); must(say('P:Level()') === '53', 'a click on the level does not go back');
    run('HERE = gear(); click(P.frame.spec); choose("Elem")'); must(say('P:Set().specKey') === 'elemental' && say('gear()') === listed, 'another set does not have its own plan'); run('choose("Enh")'); must(say('gear() == HERE') === 'true', 'the plan of the first set is lost');
    run('P.frame.mine.checked = true; click(P.frame.mine); click(P.slots.head)'); must(say('names()') === String(worn.head), 'only owned items: ' + say('names()')); run('P.frame.mine.checked = nil; click(P.frame.mine)');
    { // The goal: chosen in the planner, it changes the list as on the page, the link carries it, and the options and /simgoal know it
      const pvp = { goal: { kind: 'pvp', vs: 'anyone', prio: 'survive' } };
      run('click(P.slots.head); click(P.frame.goal); choose("PvP"); choose("Stay alive")'); must(say('P.frame.goal.text') === 'For: PvP, stay alive', `the planner is ${say('P.frame.goal.text')}`);
      const now = say('gear()').split(' ').map(x => x.split('=')).reduce((o, [k, v]) => ({ ...o, [k]: Number(v) }), {}); must(say('names()') === page('head', { ...pvp, gear: now }) && say('names()') !== page('head', { gear: now }), 'for PvP it lists other items than the page');
      const link = say('C:Link(P:Plan(), P:Set(), 53)'); must(link.endsWith('&goal=pvp.boss.anyone.survive'), `the link does not carry the goal: ${link}`);
      run('click(P.frame.goal); choose("Casters")'); { const armor = say('S:GetWeightsForSet(P:Set(), 53).Armor'); must(Number(armor) === 0, `armor counts ${armor} against casters`); };
      run('S:GetDB().zone = 2017; SlashCmdList.SIMGOAL("raid")'); must(say('S:GetDB().zone') === 'auto', 'a dungeon stays chosen for raids'); run('S:GetDB().zone = "none"');
      const hit = () => Number(say('S:GetHitLimit(60, "enhancement")')), most = hit(); run('SlashCmdList.SIMGOAL("dungeon packs")'); must(say('S:GoalText()') === 'Dungeon groups' && hit() === most - 3, `/simgoal gives ${say('S:GoalText()')} and ${hit()} hit, raids ${most}`);
      run('OPTIONS.WoWSimLab_goal.set("dungeon")'); must(say('P.frame.goal.text') === 'For: Dungeon bosses' && hit() === most - 1, `the option gives ${say('P.frame.goal.text')} and ${hit()} hit, raids ${most}`);
      run('S:GetDB().goalVs, S:GetDB().goalPrio = "anyone", "balanced"; click(P.frame.goal); choose("Automatic")'); must(say('P.frame.goal.text') === 'For: World', 'automatic below 60 is not the open world');
      run('P:Select("waist")');
    }
    // Out to the page and back
    run('P:Plan().enchants.head = 1503; click(P.frame.export)'); const link = say('P.box.edit.text'), m = link.match(/^https:\/\/jcbasso\.github\.io\/wowsim\/#gear=shaman\/enhancement\/tauren\/([\w-]+)$/);
    must(m, 'the link looks wrong: ' + link);
    if (m) {
      const read = engine.readPlanner(m[1]), mine = say('gear()'), back = read.items.map(i => `${Object.keys(engine.WOWHEAD_SLOTS).find(k => engine.WOWHEAD_SLOTS[k] === i.slot)}=${i.id}`).sort().join(' ');
      must(back === mine, `the page reads ${back}, the plan is ${mine}`); must(read.level === 53 && read.talents === '0505001-055030310151212251', `the page reads level ${read.level} and talents ${read.talents}`);
      must(engine.writePlanner({ ...read, items: read.items }) === m[1], 'the page would write another link for the same gear');
      const suffix = read.items.find(i => i.id === random.item.id)?.suffix; must(engine.getRandomSuffixes(random.item).find(x => x.id === suffix)?.name === 'of Stamina', 'the random stats are not in the link');
      run('P.box.edit:SetText("x")'); must(say('P.box.edit.text') === link, 'the link can be changed by mistake');
      const gave = { head: 'x' }; for (const slot of ['neck', 'legs', 'mainhand']) gave[slot] = top(slot, 6).id; delete gave.head;
      const made = engine.writePlanner({ level: 47, talents: '05-0550303', items: Object.entries(gave).map(([slot, id]) => ({ slot: engine.WOWHEAD_SLOTS[slot], id, enchant: 0, suffix: 0 })) });
      run(`click(P.frame.import); P.box.edit:SetText("https://jcbasso.github.io/wowsim/#gear=mage/fire/orc/${made}"); click(P.box.go)`); must(say('P.box.shown') === 'true' && say('P.box.status.text:find("another class") ~= nil') === 'true', 'gear of another class is taken');
      run(`P.box.edit:SetText("https://jcbasso.github.io/wowsim/#gear=shaman/elemental/tauren/${made}"); click(P.box.go)`);
      must(say('P.box.shown') === 'false' && say('P:Level()') === '47' && say('P:Set().specKey') === 'elemental', 'an imported link does not set level and spec'); must(say('gear()') === Object.entries(gave).map(([k, v]) => `${k}=${v}`).sort().join(' '), `imported ${say('gear()')}`);
      run('click(P.frame.import); P.box.edit:SetText("hello"); click(P.box.go)'); must(say('P.box.shown') === 'true', 'any text is taken as gear'); run('P.box:Hide()');
    }
    run('P.level = nil; P.setIndex = 1; click(P.frame["Best in game"])'); const total = Number(say('(C:Total(P:Plan().gear, {}, P:Set(), 53))')), before = Number(say(`(C:Total(${toLua(worn)}, {}, P:Set(), 53))`)); must(total > before * 1.2, `the best set of the game is worth ${total}, the worn one ${before}`);
    run('OPTIONS.WoWSimLab_MinimapButton.set(false)'); must(say('P.icon.shown') === 'false', 'the minimap button cannot be hidden'); run('OPTIONS.WoWSimLab_MinimapButton.set(true)'); must(say('P.icon.shown') === 'true', 'the minimap button does not come back');
    run('WoWSimLab_OnAddonCompartmentClick("WoWSimLab", "LeftButton")'); must(say('P.frame.shown') === 'false', 'the game\'s addon menu does not open or close it');
    if (look) { run('SlashCmdList.SIMGEAR(""); click(P.slots.chest)'); return JSON.parse(run(`local ids, out = {}, {}; for i, o in ipairs(MADE) do ids[o] = i end
      local function q(x) return '"' .. tostring(x):gsub('\\\\', '/'):gsub('"', "'") .. '"' end
      for i, o in ipairs(MADE) do local p = o.point or {}; local pts = {}; for k = 1, 5 do pts[k] = type(p[k]) == "table" and tostring(ids[p[k]] or 0) or p[k] ~= nil and q(p[k]) or "null" end
        local c = {}; for k, v in ipairs(o.color or {}) do c[k] = v end
        out[i] = ('{"id":%d,"kind":%s,"parent":%d,"w":%s,"h":%s,"shown":%s,"text":%s,"texture":%s,"font":%s,"justify":%s,"all":%s,"template":%s,"name":%s,"checked":%s,"color":[%s],"point":[%s]}'):format(i, q(o.kind), ids[o.parent] or 0, o.w or 0, o.h or 0, tostring(o.shown), q(o.text or ""), q(o.texture or ""), q(o.font or ""), q(o.justify or ""), tostring(o.all or false), q(o.template or ""), q(o.name or ""), tostring(o.checked and true or false), table.concat(c, ","), table.concat(pts, ",")) end
      return "[" .. table.concat(out, ",") .. "]"`)); }
  } catch (e) { problems.push('gear planner: ' + (e.stack || e.message).slice(0, 300)); }
  return problems;
}

// The addon's copy of the page's data (SimData.lua) is up to date
function dataIsCurrent() {
  return loadAddon()(`
    local function differ(a, b, at)
      if type(a) ~= "table" or type(b) ~= "table" then return a ~= b and at .. ": " .. tostring(a) .. " on the page, " .. tostring(b) .. " in the addon" or nil end
      for k, v in pairs(a) do local d = differ(v, b[k], at .. "." .. tostring(k)); if d then return d end end
      for k in pairs(b) do if a[k] == nil then return at .. "." .. tostring(k) .. " is not on the page" end end
    end
    local page = ${toLua(loadEngine().addonData())}
    for key, v in pairs(page) do local d = differ(v, WoWSimLab_Data[key], key); if d then return d end end`);
}

// The addon knows the zone by the game's own names, follows the player's choice, and keeps what is good elsewhere
function placeProblems() {
  const problems = [], catalog = loadEngine().catalog, item = (id) => Object.values(catalog).flat().find(i => i.id === id), run = loadAddon();
  const is = (what, got, want) => { if (String(got) !== String(want)) problems.push(`${what}: ${got}, expected ${want}`); };
  const ids = [19120, 11907, 9413], items = Object.fromEntries(ids.map(id => [id, gameItem(item(id), true)]));
  run(`ME = { class = "SHAMAN", className = "Shaman", race = "Tauren", level = 53, talents = {} }; ITEMS = ${toLua(items)}; BAG = ${toLua(ids.map(id => `item:${id}`))}; WoWSimLabDB = {}; PRINTED = {}
    ZONE, SUB, INSIDE = "Orgrimmar", "", false; function print(t) PRINTED[#PRINTED + 1] = t end
    function GetRealZoneText() return ZONE end; function GetSubZoneText() return SUB end; function IsInInstance() return INSIDE end
    C_Map = { GetAreaInfo = function(id) return id == 331 and "Eschental" or nil end } -- another language
    S = WoWSimLab.Scoring; S:InvalidateCaches(); INDEX = 1; for i, d in ipairs(S:GetFourSets()) do if d.specKey == "enhancement" then INDEX = i end end
    function go(zone, sub, inside) ZONE, SUB, INSIDE = zone, sub or "", inside or false; S:PlaceChanged() end
    function here() local c, l = S:GetConditions(), {}; for a in pairs(c.areas) do l[#l + 1] = a end; table.sort(l); return c.mob .. ":" .. table.concat(l, ",") end
    function score(id) return S:ScoreParsedForSet(S:ParseItem("item:" .. id), S:GetFourSets()[INDEX], 53) end`);
  try {
    is('Orgrimmar', run('return here()'), 'none:city,desert,wasteland');
    const away = Number(run('return score(19120)'));
    is('a zone in another language', run('go("Eschental"); return here()'), 'none:forest');
    is('Rune of the Guard Captain in a forest', (Number(run('return score(19120)')) - away).toFixed(1), '28.0');
    is("Zul'Farrak, the dungeon", run(`go("Zul'Farrak", "", true); return here()`), 'humanoid:city,desert,haunted,wasteland');
    is("Zul'Farrak, the land in front of it", run(`go("Tanaris", "Zul'Farrak"); return here()`), 'none:desert,wasteland');
    is('an unknown place', run('go("Nowhere"); return here()'), 'none:');
    const plain = Number(run('return score(11907)'));
    is('a chosen enemy', run('S:ChooseConditions("enemy", "Beast"); return here()'), 'beast:');
    is('Beastslayer against beasts', (Number(run('return score(11907)')) - plain).toFixed(1), '36.0');
    is('a chosen zone', run('S:ChooseConditions("enemy", "auto"); S:ChooseConditions("zone", "stratholme"); return here()'), 'undead:city,haunted,wasteland');
    is('a kind of place', run('S:ChooseConditions("zone", "forest"); return here()'), 'none:forest');
    is('a name that does not exist', run('S:ChooseConditions("zone", "xyz"); return here()'), 'none:forest');
    is('nothing', run('S:ChooseConditions("zone", "none"); return here()'), 'none:');
    // A trinket worse than both others everywhere but in a forest
    const verdict = run(`WoWSimLab_Data.situational[1] = { base = { AP = 1 }, when = { { area = "forest", stats = { AP = 400 } } } }
      ITEMS[1] = { name = "Leaf", ilvl = 1, reqLvl = 1, subType = "", loc = "INVTYPE_TRINKET", classID = 4, subclassID = 0, stats = { ITEM_MOD_ATTACK_POWER_SHORT = 1 }, tip = { "Leaf" } }
      for i = 2, 3 do ITEMS[i] = { name = "Stone " .. i, ilvl = 1, reqLvl = 1, subType = "", loc = "INVTYPE_TRINKET", classID = 4, subclassID = 0, stats = { ITEM_MOD_ATTACK_POWER_SHORT = 50, ITEM_MOD_SPELL_POWER_SHORT = 50, ITEM_MOD_STAMINA_SHORT = 50 }, tip = { "Stone" .. i } } end
      BAG = { "item:1", "item:2", "item:3" }; S:InvalidateCaches(); local a = S:EvaluateItem("item:1", true).verdictLabel
      S:ChooseConditions("zone", "forest"); local b = S:EvaluateItem("item:1", true).verdict; return a .. "|" .. b`);
    is('a trinket for forests, elsewhere', verdict.split('|')[0], 'Keep: Good in forests and grassland');
    if (/VENDOR|DE|AH|PLACE/.test(verdict.split('|')[1])) problems.push('in a forest the addon would sell the trinket for forests');
  } catch (e) { problems.push(e.message); }
  return problems;
}

// The best score per slot in SimData.lua is what the page gives, at a few levels of every spec
function bestProblems() {
  const engine = loadEngine(), run = loadAddon(), problems = [];
  SPECS.forEach((s, n) => { for (const level of [[13, 53], [27, 60], [38, 47]][n % 3]) for (const [slot, want] of Object.entries(bestScores(engine, s, level))) {
    const got = Number(run(`local b = WoWSimLab_Data.best; local n, i = 0, 0; for v in ((b and b["${s.cls}"]["${s.spec}"]["${slot}"]) or ""):gmatch("[^,]+") do i = i + 1; if i == ${level} then n = tonumber(v) end end; return n`));
    if (Math.abs(got - want) > 0.06) problems.push(`best ${slot} for ${s.cls} ${s.spec} at ${level}: ${want} on the page, ${got} in the addon (run: python sync_addon.py --no-deploy)`);
  } });
  return problems.slice(0, 5);
}

// The tooltip: the main spec with an arrow, the gain and the item it is compared with; every spec while Alt is held
export function tooltipProblems(show) {
  const problems = [], catalog = loadEngine().catalog, find = (name) => Object.values(catalog).flat().find(i => i.name === name), run = loadAddon(true);
  const names = ['Scarlet Leggings', 'Hydra Leather Legs', 'Silksand Boots', 'Priestess Cloak', 'Stargazer Cloak', 'Savage Gladiator Chain', 'Legplates of The Five Thunders', 'The Rockpounder'], ids = Object.fromEntries(names.map(n => [n, find(n)?.id]));
  for (const n of names) if (!ids[n]) return [`${n} is not in the catalogue`];
  const items = Object.fromEntries(names.map(n => [ids[n], gameItem(find(n), false)]));
  run(`ME = { class = "SHAMAN", className = "Shaman", race = "Tauren", level = 53, talents = {} }; ITEMS = ${toLua(items)}; WoWSimLabDB = {}
    BAG = { "item:${ids['Hydra Leather Legs']}", "item:${ids['Stargazer Cloak']}" }; WORN = { [7] = "item:${ids['Scarlet Leggings']}", [15] = "item:${ids['Priestess Cloak']}", [16] = "item:${ids['The Rockpounder']}" }
    Enum = { TooltipDataType = { Item = 1 } }; TooltipDataProcessor = { AddTooltipPostCall = function(_, f) FILL = f end }; ALT = false; function IsAltKeyDown() return ALT end
    FRAMES = {}; local make = CreateFrame; function CreateFrame(...) local f = make(...); f = setmetatable({ SetScript = function(_, k, g) FRAMES[#FRAMES + 1] = g end }, { __index = f }); return f end`);
  run(file('Overlays.lua'), 'Overlays.lua');
  run(`WoWSimLab.Overlays:Init(); S = WoWSimLab.Scoring; S:InvalidateCaches()
    for i, d in ipairs(S:GetFourSets()) do if d.specKey == "enhancement" then S:SetActiveSetIndex(i) end end
    function tip(id, alt) ALT = alt; local lines, t = {}, { REFRESHED = 0 }; TIP = t
      t.AddLine = function(_, a) lines[#lines + 1] = a end; t.AddDoubleLine = function(_, a, b) lines[#lines + 1] = a .. " || " .. b end
      t.NumLines = function() return #lines end; t.Show = function() end; t.IsShown = function() return true end; t.RefreshData = function() t.REFRESHED = t.REFRESHED + 1 end; t.GetItem = function() return "x", "item:" .. id end
      FILL(t, {}); return table.concat(lines, "\\n") end`);
  const plain = (s) => s.replace(/\|T[^|]*ArrowUp[^|]*\|t/g, '▲').replace(/\|T[^|]*ArrowDown[^|]*\|t/g, '▼').replace(/\|T[^|]*\|t/g, '').replace(/\|c[0-9a-f]{8}|\|r/g, '');
  const tip = (name, alt = false) => plain(run(`return tip(${ids[name]}, ${alt})`)), needs = (what, text, ...all) => { if (show) console.log(`--- ${what}\n${text}`); for (const r of all) if (!r.test(text)) problems.push(`tooltip of ${what}: no ${r} in "${text.replace(/\n/g, ' / ')}"`); };
  const specs = (t) => ['Enh DPS', 'Tank', 'Elem', 'Resto'].filter(n => new RegExp(`^ *${n}( +#\\d+)?( +\\d+% of best)? \\|\\|`, 'm').test(t)).length;
  try {
    const legs = tip('Hydra Leather Legs'); needs('Hydra Leather Legs', legs, /Enh DPS +#\d+ +48% of best \|\| 40\.9/, /WoWSimLab +level 53/, /Hold Alt/);
    if (specs(legs) !== 1) problems.push(`${specs(legs)} specs shown without Alt`);
    // A chosen goal is named, and it changes the scores; the automatic one is not
    if (/PvP|World/.test(legs)) problems.push(`the tooltip names a goal nobody chose: ${legs}`);
    run('WoWSimLab.Scoring:SetGoal("goal", "pvp")'); needs('Hydra Leather Legs for PvP', tip('Hydra Leather Legs'), /WoWSimLab +level 53 +PvP, balanced/, /Enh DPS +#\d+ +\d+% of best \|\| (?!40\.9)/); run('WoWSimLab.Scoring:SetGoal("goal", "auto")');
    const alt = tip('Hydra Leather Legs', true); needs('Hydra Leather Legs with Alt', alt, /Best you own/); if (specs(alt) !== 4) problems.push(`${specs(alt)} specs shown with Alt, not 4`);
    if (alt.indexOf('Enh DPS') > alt.indexOf('Resto')) problems.push('the main spec is not first');
    // A copy that is already soulbound cannot go to the Auction House, whatever it is worth there
    run(`ITEMS[99] = { name = 'Plain Cloak', tip = { 'Plain Cloak' }, ilvl = 1, reqLvl = 1, subType = 'Cloth', loc = 'INVTYPE_CLOAK', classID = 4, subclassID = 1, stats = { RESISTANCE0_NAME = 1 } }; TSM_API = { GetCustomPriceValue = function(kind) return kind == "DBMarket" and 990000 or 0 end }; S:InvalidateCaches()`);
    needs('a cloak worth selling', plain(run('return tip(99)')), />> Auction House/);
    needs('the same cloak, soulbound', plain(run(`local fill = FILL; FILL = function(t) fill(t, { lines = { { leftText = "Plain Cloak" }, { leftText = ITEM_SOULBOUND } } }) end; local out = tip(99); FILL = fill; return out`)), />> Vendor/);
    run('TSM_API = nil; S:InvalidateCaches()');
    needs('a worse cloak', tip('Stargazer Cloak'), /▼ -[\d.]+ \(-\d+%\) \|\| vs Priestess Cloak/);
    needs('an upgrade', tip('Savage Gladiator Chain'), /At level 5[4-9]|At level 60|Requires|vs /);
    needs('a worn item', tip('Scarlet Leggings'), /Equipped, your best/);
    needs('an upgrade that waits in the bags', (run(`WORN[7] = nil; S:InvalidateCaches()`), tip('Hydra Leather Legs')), /▲ \+40\.9 .*vs empty slot/, /Best you own/);
    if (run(`return S:EvaluateItem("item:${ids['Hydra Leather Legs']}", true).arrowType`) !== 'green') problems.push('no arrow on the icon of the best item you own while something worse is worn');
    needs('boots of the wrong armor', tip('Silksand Boots'), /Enh DPS \|\| .*Cloth/);
    { // Each spec has a panel of its own behind exactly its lines, and they go with the item
      const drawn = run(`local fill, made, hide = FILL, {}, nil
        for i = 1, 60 do _G["PanelTipTextLeft" .. i] = { line = i } end
        FILL = function(t) t.GetName = function() return "PanelTip" end; t.HasScript = function() return true end; t.HookScript = function(_, _, f) hide = f end
          t.CreateTexture = function() local p = { on = false, at = {} }; made[#made + 1] = p
            p.ClearAllPoints = function() p.at = {} end; p.SetPoint = function(_, k, to) p.at[k] = to.line end; p.SetWidth = function() end; p.SetColorTexture = function() end; p.Show = function() p.on = true end; p.Hide = function() p.on = false end; return p end
          fill(t, {}) end
        local text = tip(${ids['Hydra Leather Legs']}, true); FILL = fill
        local out = {}; for i = 1, #made, 3 do out[#out + 1] = (made[i].on and "" or "hidden") .. made[i].at.TOPLEFT .. "-" .. made[i].at.BOTTOMLEFT end
        hide(TIP); for _, p in ipairs(made) do if p.on then out[#out + 1] = "left behind" end end
        return table.concat(out, " ") .. "#" .. text`).split('#'), lines = plain(drawn.slice(1).join('#')).split('\n');
      const want = lines.flatMap((l, i) => /^ *(Enh DPS|Tank|Elem|Resto|Spirit)\b.*\|\| [\d.]+$/.test(l) ? [`${i + 1}-${i + lines.slice(i).findIndex(x => x === ' ')}`] : []).join(' ');
      if (!want || drawn[0] !== want) problems.push(`panels behind lines ${drawn[0]}, the specs are at ${want}`);
    }
    // Every spec has one colour for its bar and rank and one for its arrow and gain. And a gap before the next one
    for (const name of names) {
      const raw = run(`return tip(${ids[name]}, true)`).split('\n'), blocks = raw.slice(raw.findIndex(l => l.includes('WoWSimLab|r')) + 1, raw.findIndex(l => l.startsWith('>>'))).join('\n').split(/\n \n/);
      if (blocks.filter(b => b.includes('WHITE8X8')).some(b => (b.match(/WHITE8X8:7:36|WHITE8X8/g) || []).length > 2)) problems.push(`${name}: two specs without a gap between them`);
      for (const b of blocks.filter(x => x.includes('WHITE8X8'))) {
        const rgb = (re) => [...b.matchAll(re)].map(m => m[1].match(/../g).map(h => parseInt(h, 16)).join(':'));
        for (const [what, list] of [['rank', [(b.match(/WHITE8X8:7:\d+:0:0:8:8:0:8:0:8:(\d+:\d+:\d+)/) || [])[1], ...rgb(/\|cff([0-9a-f]{6})(?=#\d+|\d+% of best)/g)]], ['gain', [(b.match(/Arrow(?:Up|Down)[^|]*:(\d+:\d+:\d+)\|t/) || [])[1], ...rgb(/\|cff([0-9a-f]{6})(?=[+-])/g)]]]) {
          const used = new Set(list.filter(c => c && c !== '51:60:77')); if (used.size > 1 || (what === 'rank' && !used.size && !/ [01]% of best/.test(plain(b)))) problems.push(`${name}: the ${what} shows ${used.size} colours: ${plain(b)}`);
        }
      }
    }
    run(`WORN[7] = "item:${ids['Scarlet Leggings']}"; S:InvalidateCaches()`);
    const bar = (name) => (run(`return tip(${ids[name]}, false)`).match(/WHITE8X8:7:\d+:0:0:8:8:0:8:0:8:(\d+:\d+:\d+)/) || [])[1];
    for (const [name, want] of [['Scarlet Leggings', '46:204:113'], ['The Rockpounder', '56:150:255']]) if (bar(name) !== want) problems.push(`the bar of ${name} is ${bar(name)}, not ${want}`);
    if (run(`local fill = FILL; FILL = function(t) t.GetName = function() return "ShoppingTooltip1" end; fill(t, {}) end; local out = tip(${ids['Scarlet Leggings']}, false); FILL = fill; return out`)) problems.push('the tooltips of equipped items beside the first one are filled too');
    { // The gain has the colour of its percentage: green, blue, violet and orange only for something better. The rank has the colour of its share of the best
      const NAME = { '46:204:113': 'green', '56:150:255': 'blue', '190:90:255': 'violet', '255:140:26': 'orange', '226:232:240': 'white', '250:214:90': 'yellow', '239:68:68': 'red', '148:163:184': 'grey' }, seen = {}, ranks = {};
      const legs = catalog.legs.filter(i => i.reqLvl >= 30 && i.reqLvl <= 53 && !i.rand && LOC[i.invType]).filter((_, n) => n % 4 === 0), weapons = catalog.mainhand.filter(i => i.reqLvl >= 38 && i.reqLvl <= 53 && !i.rand && LOC[i.invType]).filter((_, n) => n % 12 === 0), all = [...legs, ...weapons];
      run(`for id, it in pairs(${toLua(Object.fromEntries(all.map(i => [i.id, gameItem(i, false)])))}) do ITEMS[id] = it end; S:InvalidateCaches()`);
      for (const i of all) {
        const raw = run(`return tip(${i.id}, true)`), at = raw.split('\n');
        for (const [n, l] of at.entries()) {
          const main = (l.match(/\|cff([0-9a-f]{6})(?=#\d|\d+% of best)/) || [])[1]?.match(/../g).map(h => parseInt(h, 16)).join(':'); if (!main || !l.includes('WHITE8X8')) continue;
          const next = plain(at[n + 1] || ''), pct = Number((next.match(/\(([+-]\d+)%\)/) || [])[1]), best = Number((plain(l).match(/(\d+)% of best/) || [])[1]), grade = NAME[main], raw2 = ((at[n + 1] || '').match(/\|cff([0-9a-f]{6})(?=[+-])/) || [])[1], color = raw2 ? NAME[raw2.match(/../g).map(h => parseInt(h, 16)).join(':')] : 'white', up = /^▲/.test(next), down = /^▼/.test(next);
          const want = down ? (Number.isNaN(pct) || pct <= -51 ? ['grey'] : pct === -50 ? ['grey', 'red'] : pct <= -11 ? ['red'] : pct === -10 ? ['red', 'yellow'] : ['yellow']) : !up ? ['white', 'grey']
            : best === 100 ? ['orange', 'violet', 'blue', 'green'] : Number.isNaN(pct) || pct > 40 ? ['violet'] : pct === 40 ? ['violet', 'blue'] : pct > 15 ? ['blue'] : pct === 15 ? ['blue', 'green'] : ['green'];
          seen[color] = (seen[color] || 0) + 1; ranks[grade] = (ranks[grade] || 0) + 1;
          const isFirst = /#1 /.test(plain(l)), near = (x) => Math.abs(best - x) <= 1, fits = isFirst ? ['orange'] : [[90, 'violet'], [75, 'blue'], [50, 'green'], [25, 'white'], [0, 'grey']].filter(([x], k, a) => (best >= x || near(x)) && (k === 0 || best < a[k - 1][0] || near(a[k - 1][0]))).map(x => x[1]);
          if (!fits.includes(grade)) problems.push(`${i.name}: ${plain(l)} is ${grade}, not ${fits.join(' or ')}`);
          if (!want.includes(color)) problems.push(`${i.name}: ${plain(l)} / ${next} is ${color}, not ${want.join(' or ')}`);
        }
        const verdict = at.find(l => l.startsWith('>>')); if (!verdict) problems.push(`${i.name}: no last line`);
      }
      if (show) console.log('colours seen:', seen, 'ranks:', ranks);
      for (const c of ['green', 'blue', 'violet', 'white', 'grey']) if (!ranks[c]) problems.push(`no rank was ${c}, so that colour was not checked`);
      for (const c of ['green', 'blue', 'violet', 'yellow', 'red', 'grey']) if (!seen[c]) problems.push(`no item was ${c}, so that colour was not checked`);
      // Which upgrade colours the last lines use: only for the main spec's own upgrade
      const odd = run(`local out = {}; for id in pairs(ITEMS) do local e = S:EvaluateItem("item:" .. id, true); local up = e and e.setResults[S:GetActiveSetIndex()].isUpgrade
        if e and not up then for _, c in pairs(S.TIER_COLOR) do if c == e.verdictColor then out[#out + 1] = ITEMS[id].name end end end end; return table.concat(out, ", ")`);
      if (odd) problems.push(`no upgrade, but the last line has the colour of one: ${odd}`);
    }
    { // Everything compares with the best owned, also when that is in the bags and something worse is worn; the best itself with what is worn
      const legs = catalog.legs.filter(i => i.reqLvl >= 30 && i.reqLvl <= 53 && !i.rand && !i.setId && LOC[i.invType] && ['Mail', 'Leather'].includes(i.armorType)).map(i => [run(`return (S:ScoreParsedForSet(S:ParseItem("item:${i.id}") or {}, S:GetFourSets()[S:GetActiveSetIndex()], 53))`.replace('S:ParseItem', `(function() ITEMS[${i.id}] = ${toLua(gameItem(i, false))} end)() or S:ParseItem`)), i]).map(([s, i]) => [Number(s), i]).filter(x => x[0] > 5).sort((a, b) => a[0] - b[0]);
      const [low, mid, high] = [0.1, 0.5, 0.95].map(q => legs[Math.floor(legs.length * q)]);
      run(`KEEP = { WORN[7], BAG }; WORN[7] = "item:${low[1].id}"; BAG = { "item:${high[1].id}", "item:${mid[1].id}" }; S:InvalidateCaches()`);
      const text = plain(run(`return tip(${mid[1].id}, false)`)), pct = Math.round((mid[0] / high[0] - 1) * 100), said = Number((text.match(/▼ -[\d.]+ \((-\d+)%\)/) || [])[1]);
      needs('a middling item, with a better one in the bags', text, new RegExp(`vs ${high[1].name} \\(bags\\)`));
      if (!(Math.abs(said - pct) <= 1)) problems.push(`${mid[1].name} is ${pct}% against ${high[1].name} in the bags, the tooltip says ${said}%`);
      if (/▲|You own better/.test(text.split('Also good for')[0])) problems.push(`${mid[1].name} looks like an upgrade although a better one is in the bags: ${text}`);
      needs('the best one, in the bags', plain(run(`return tip(${high[1].id}, false)`)), /▲ \+[\d.]+/, new RegExp(`vs ${low[1].name} \\(worn\\)`), /Best you own/);
      { // A quest reward: against the best owned as well, whatever is worn
        run(`BAG = { "item:${mid[1].id}" }; S:InvalidateCaches()`); const reward = plain(run(`return tip(${high[1].id}, false)`)), up = (high[0] / mid[0] - 1) * 100, shows = Number((reward.match(/▲ \+[\d.]+ \(\+(\d+)%\)/) || [])[1]);
        needs('a better reward, with the best owned in the bags', reward, new RegExp(`vs ${mid[1].name} \\(bags\\)`)); if (!(Math.abs(shows - up) <= 1)) problems.push(`the reward ${high[1].name} is ${up.toFixed(0)}% better than the best owned, the tooltip says ${shows}%`);
        const icon = Number(run(`return S:EvaluateItem("item:${high[1].id}", true).arrow.pct`)); if (Math.abs(icon - up) > 1) problems.push(`the icon of the reward says ${icon.toFixed(0)}%, not ${up.toFixed(0)}%`);
        run(`BAG = { "item:${high[1].id}", "item:${mid[1].id}" }; S:InvalidateCaches()`);
      }
      if (run(`local e = S:EvaluateItem("item:${mid[1].id}", true); return e.arrow and e.arrow.main and "arrow" or ""`)) problems.push('an upgrade arrow on the icon of an item although a better one is in the bags');
      const top = Number(run(`return S:EvaluateItem("item:${high[1].id}", true).arrow.pct`)), over = (high[0] / low[0] - 1) * 100;
      if (Math.abs(top - over) > 1) problems.push(`the icon of ${high[1].name} says +${top.toFixed(0)}%, it is ${over.toFixed(0)}% better than what is worn`);
      run('WORN[7], BAG = KEEP[1], KEEP[2]; S:InvalidateCaches()');
    }
    { // The tooltip and the gear planner give an item the same score, also when the game words a stat in a way nobody knows
      const [cloak, drape] = [find('Priestess Cloak'), find('Raincaster Drape')], bare = gameItem({ ...cloak, parsedStats: { ...cloak.parsedStats, MP5: 0 } }, false);
      const gloves = find("Revelosh's Gloves"), whale = { ...gameItem({ ...gloves, parsedStats: {} }, false), name: "Revelosh's Gloves of the Whale" };
      run(`ITEMS[${cloak.id}] = ${toLua(bare)}; ITEMS[${drape.id}] = ${toLua(gameItem(drape, false))}; ITEMS[${gloves.id}] = ${toLua(whale)}
        KEEP = { WORN[15], BAG, ME.level }; ME.level = 55; WORN[15] = "item:${drape.id}::"; BAG = { "item:${cloak.id}::" }; S:InvalidateCaches()
        RESTO = nil; for n, d in ipairs(S:GetFourSets()) do if d.specKey == "restoration" then RESTO = n end end`);
      const at = (id) => run(`-- "::": a link of its own, so that nothing is remembered from the checks before
        local r = S:EvaluateItem("item:${id}::", true).setResults[RESTO]; return r.score .. "," .. tostring(r.isBestOwned) .. "," .. (r.rivalName or "")`).split(',');
      const planned = (id) => Number(run(`for _, e in ipairs(WoWSimLab.Catalog:List("back", 55, S:GetFourSets()[RESTO], { gear = {}, versions = {}, anySource = true, twins = true })) do if e.item.id == ${id} then return e.score end end`));
      const [a, b] = [at(cloak.id), at(drape.id)];
      if (a[1] !== 'true' || b[1] !== 'false' || b[2] !== 'Priestess Cloak') problems.push(`Priestess Cloak against the worn Raincaster Drape: ${a} and ${b}`);
      for (const [i, r] of [[cloak, a], [drape, b]]) if (!(Math.abs(planned(i.id) - r[0]) <= 0.11)) problems.push(`${i.name} scores ${r[0]} in the tooltip and ${planned(i.id)} in the gear planner`);
      const st = run(`local p = S:ParseItem("item:${gloves.id}::"); return (p.stats.Spi or 0) .. "/" .. (p.stats.Sta or 0)`); if (!/^[1-9]\d*\/[1-9]/.test(st)) problems.push(`Revelosh's Gloves of the Whale has ${st} Spirit and Stamina`);
      run('WORN[15], BAG, ME.level = KEEP[1], KEEP[2], KEEP[3]; S:InvalidateCaches()');
      // Ranks have no gaps
      const ranks = run(`local o = {}; for _, e in ipairs(WoWSimLab.Catalog:List("back", 55, S:GetFourSets()[RESTO], { gear = {}, versions = {}, anySource = true })) do if not e.bad then o[#o + 1] = e.rank end end; return table.concat(o, ",")`).split(',').map(Number);
      const gap = ranks.findIndex((r, i) => r !== i + 1); if (gap >= 0) problems.push(`the cloaks in the gear planner go from #${ranks[gap - 1]} to #${ranks[gap]}`);
      const site = loadEngine().listItems({ characterClass: 'shaman', spec: 'restoration', race: 'tauren', level: 55, weapons: 'auto', professions: [], gear: {} }, 'back').filter(e => e.rank), twice = new Set(site.map(e => e.rank));
      if (Math.max(...twice) !== twice.size) problems.push('the ranks on the site have gaps');
    }
    { // The drop chance, by the creature that has it
      const text = plain(run('return tip(10330, false)')), l = loadEngine().dropLines(find('Scarlet Leggings'))[0];
      if (!l || !text.includes(`Drop chance: ${l.who} || ${l.text}`)) problems.push(`the tooltip of Scarlet Leggings has no drop chance: ${text}`);
    }
    { // The rank is the item's place in the site's own list: every source, without what needs a profession the character lacks
      const engine = loadEngine(), professions = ['tailoring', 'leatherworking'], talents = HIT.shaman.join('-');
      run(`ME.talents = ${toLua(HIT.shaman)}; WoWSimLab.Character:Reset(); function S:GetPlayerProfessions() return ${toLua(Object.fromEntries(professions.map(p => [p, 300])))} end; S:GetDB().noRaidBuffs = true; S:GetDB().zone = "none"; S:GetDB().enemy = "none"; S:InvalidateCaches()`);
      let compared = 0;
      for (const [spec, key] of [['enhancement', 'enhancement'], ['elemental', 'elemental'], ['resto', 'restoration']]) for (const slot of ['legs', 'back', 'head', 'feet', 'trinket1', 'ring1']) {
        const page = engine.listItems({ characterClass: 'shaman', spec, race: 'tauren', level: 53, weapons: 'auto', talents, professions, otherProfs: true, gear: {} }, slot).filter(e => e.rank);
        const picks = [0, 2, 11, 40, 101].map(n => page[n]).filter(e => e && e.score > 0 && !e.item.rand);
        for (const e of picks) {
          const got = run(`for _, d in ipairs(WoWSimLab_Data.defaultFourSets.SHAMAN) do if d.specKey == "${spec}" or d.specKey == "${key}" or (d.specKey or ""):find("^${spec}") then local item = WoWSimLab.Catalog:Find("${slot}", ${e.item.id})
            local w = S:GetWeightsForSet(d, 53); local en = WoWSimLab.Catalog:Entry(item, "${slot}", w); return (WoWSimLab.Catalog:Rank(en.parsed, d, 53, S:NewPlanner(d, 53).candidate(en, "${slot}").score)) end end`);
          const better = page.filter(x => x.score > e.score + 0.15 && x.item.id !== e.item.id).length + 1, close = page.filter(x => x.score >= e.score - 0.15).length;
          compared++;
          if (!(Number(got) >= better && Number(got) <= Math.max(close, e.rank))) problems.push(`${e.item.name} is #${e.rank} for ${spec} on the site, #${got} in the addon`);
        }
      }
      if (compared < 30) problems.push(`only ${compared} ranks were compared`);
    }
    run('WORN[7] = nil; S:InvalidateCaches()'); tip('Hydra Leather Legs');
    // Alt writes an open tooltip again
    run(`GameTooltip = TIP; for _, f in ipairs(FRAMES) do pcall(f, nil, "MODIFIER_STATE_CHANGED", "LALT", 1) end`); if (Number(run('return TIP.REFRESHED')) !== 1) problems.push('pressing Alt does not write the tooltip again');
    for (const f of ['ArrowUp.tga', 'ArrowDown.tga']) { const b = fs.readFileSync(new URL(f, ADDON)); if (b[2] !== 2 || b[16] !== 32 || b.readUInt16LE(12) !== 32) problems.push(`${f} is not a picture the game can read`); }
  } catch (e) { problems.push('tooltip: ' + e.message); }
  return problems;
}

// The marks on item icons, on frames built like Forever's own (1.60.1): bag and bank buttons come from pools and have no
// global names, a quest reward is a wide button with its icon at the left, loot rolls open through GroupLootContainer
export function iconProblems(show) {
  const problems = [], catalog = loadEngine().catalog, find = (name) => Object.values(catalog).flat().find(i => i.name === name), run = loadAddon();
  const names = ['Scarlet Leggings', 'Hydra Leather Legs', 'Priestess Cloak', 'Stargazer Cloak', 'Savage Gladiator Chain', 'The Rockpounder'], ids = Object.fromEntries(names.map(n => [n, find(n)?.id]));
  for (const n of names) if (!ids[n]) return [`${n} is not in the catalogue`];
  run(`ME = { class = "SHAMAN", className = "Shaman", race = "Tauren", level = 53, talents = {} }; ITEMS = ${toLua(Object.fromEntries(names.map(n => [ids[n], gameItem(find(n), false)])))}; WoWSimLabDB = {}
    WORN = { [7] = "item:${ids['Hydra Leather Legs']}", [15] = "item:${ids['Stargazer Cloak']}", [16] = "item:${ids['The Rockpounder']}" }
    CREATED, HOOKS, EVENTS = {}, {}, {}
    local function part(kind) return setmetatable({ kind = kind, shown = true, Show = function(p) p.shown = true end, Hide = function(p) p.shown = false end, SetTexture = function(p, x) p.texture = x end,
      SetVertexColor = function(p, r, g, b) p.color = { r, g, b } end, SetText = function(p, x) p.text = x end, SetTextColor = function(p, r, g, b) p.color = { r, g, b } end, GetWidth = function() return 39 end }, { __index = function(_, k) if k:find("^Set") or k:find("^Clear") then return function() end end end }) end
    local make = CreateFrame
    function CreateFrame(kind, name, parent) local f, real = part("frame"), make(); f.parent, f.parts = parent, {}
      f.CreateTexture = function() local p = part("texture"); f.parts[#f.parts + 1] = p; return p end; f.CreateFontString = function() local p = part("text"); f.parts[#f.parts + 1] = p; return p end
      f.SetAllPoints = function(_, to) f.on = to end; f.SetScript = function(_, _, fn) f.script = fn end; f.RegisterEvent = function(_, e) EVENTS[e] = EVENTS[e] or {}; table.insert(EVENTS[e], f) end
      f.SetHyperlink, f.NumLines = real.SetHyperlink, real.NumLines; CREATED[#CREATED + 1] = f; return f end
    function hooksecurefunc(a, b, c) local t, k, fn = a, b, c; if type(a) == "string" then t, k, fn = _G, a, b end; local old = t[k]; assert(old, "hook on nothing: " .. tostring(k)); t[k] = function(...) old(...); fn(...) end end
    C_Timer = { After = function(_, fn) fn() end }
    local function button(more) local b = part("button"); b.IsShown = function() return true end; b.GetFrameLevel = function() return 1 end; for k, v in pairs(more) do b[k] = v end; return b end
    local function frame(more) more.IsShown = function() return true end; return more end
    local LINKS = { [0] = { "item:${ids['Scarlet Leggings']}", "item:${ids['Stargazer Cloak']}" }, [6] = { "item:${ids['Priestess Cloak']}" } }
    C_Container = { GetContainerItemLink = function(bag, slot) if MOVED and bag == 0 then return slot == 3 and LINKS[0][1] or nil end if PLAIN and bag == 0 and slot == 2 then return "item:99" end return LINKS[bag] and LINKS[bag][slot] end, GetContainerNumSlots = function(b) return LINKS[b] and #LINKS[b] or 0 end }
    BAG = {}
    bagButton = {}; for i = 1, 3 do bagButton[i] = button({ icon = part("texture"), GetBagID = function() return 0 end, GetID = function() return i end }) end
    ContainerFrame1 = frame({ UpdateItems = function() end, EnumerateValidItems = function() return ipairs(bagButton) end })
    bankButton = button({ icon = part("texture"), GetBankTabID = function() return 6 end, GetContainerSlotID = function() return 1 end })
    BankPanel = frame({ GenerateItemSlotsForSelectedTab = function() end, EnumerateValidItems = function() return pairs({ [bankButton] = true }) end })
    questButton = {}; for i = 1, 2 do questButton[i] = button({ Icon = part("texture"), type = "choice", objectType = "item", GetID = function() return i end }) end
    QuestInfoFrame = { questLog = false }; QuestInfoRewardsFrame = frame({ RewardButtons = questButton }); MapQuestInfoRewardsFrame = { IsShown = function() return false end }
    function QuestInfo_Display() end
    REWARDS = { "item:${ids['Scarlet Leggings']}", "item:${ids['Savage Gladiator Chain']}" }
    function GetQuestItemLink(_, i) return not QuestInfoFrame.questLog and REWARDS[i] or nil end; function GetQuestLogItemLink(_, i) return QuestInfoFrame.questLog and REWARDS[i] or nil end
    rollIcon = button({ Icon = part("texture") }); GroupLootFrame1 = frame({ IconFrame = rollIcon }); function GroupLootContainer_OpenNewFrame(id) GroupLootFrame1.rollID = id end; function GetLootRollItemLink() return "item:${ids['Scarlet Leggings']}" end`);
  run(file('Overlays.lua'), 'Overlays.lua');
  run(`S = WoWSimLab.Scoring; WoWSimLab.Overlays:Init(); S:InvalidateCaches()
    for i, d in ipairs(S:GetFourSets()) do if d.specKey == "enhancement" then S:SetActiveSetIndex(i) end end
    function hex(c) return c and string.format("%02x%02x%02x", math.floor(c[1] * 255 + .5), math.floor(c[2] * 255 + .5), math.floor(c[3] * 255 + .5)) or "" end
    function marks(btn) local out = {}
      for _, f in ipairs(CREATED) do if f.parent == btn then
        if btn.Icon or btn.icon then out[#out + 1] = f.on == (btn.Icon or btn.icon) and "on-icon" or "beside-icon" end
        for _, p in ipairs(f.parts) do if p.shown and p.texture and p.texture:find("ArrowUp") and p.color and hex(p.color) ~= "000000" then out[#out + 1] = "arrow:" .. hex(p.color) elseif p.shown and p.kind == "text" and p.text then out[#out + 1] = p.text end end end end
      return table.concat(out, " ") end`);
  const marks = (what, lua, re) => { const got = run(`return marks(${lua})`); if (show) console.log(`${what}: ${got || '-'}`); if (!re.test(got)) problems.push(`marks on ${what}: "${got}", expected ${re}`); };
  try {
    run('ContainerFrame1:UpdateItems()'); marks('an upgrade in the bags', 'bagButton[1]', /on-icon arrow:\w{6} \+\d+%/); run(`ITEMS[99] = { name = 'Plain Cloak', tip = { 'Plain Cloak' }, ilvl = 1, reqLvl = 1, subType = 'Cloth', loc = 'INVTYPE_CLOAK', classID = 4, subclassID = 1, stats = { RESISTANCE0_NAME = 1 } }; TSM_API = { GetCustomPriceValue = function(kind) return kind == "DBMarket" and 990000 or 0 end }
      PLAIN = true; S:InvalidateCaches(); ContainerFrame1:UpdateItems()`); marks('a cloak worth selling', 'bagButton[2]', /AH/);
    run(`C_Container.GetContainerItemInfo = function() return { isBound = true } end; ContainerFrame1:UpdateItems()`); marks('the same cloak, soulbound', 'bagButton[2]', /^(?!.*AH).*[$]/);
    run(`TSM_API, C_Container.GetContainerItemInfo, PLAIN = nil, nil, nil; S:InvalidateCaches(); ContainerFrame1:UpdateItems()`); marks('an empty bag slot', 'bagButton[3]', /^$/);
    // Moved or sorted: the marks go with the item and nothing stays on the slot it left, whichever of the game's updates comes
    for (const [how, lua] of [['moved', 'ContainerFrame1:UpdateItems()'], ['sorted', 'for _, f in ipairs(EVENTS.BAG_UPDATE_DELAYED) do f.script(f, "BAG_UPDATE_DELAYED") end']]) {
      run(`MOVED = true; ${lua}`); marks(`the slot an item was ${how} from`, 'bagButton[1]', /^on-icon$/); marks(`the slot it was ${how} to`, 'bagButton[3]', /arrow:\w{6} \+\d+%/);
      run('MOVED = nil; ContainerFrame1:UpdateItems()'); marks(`a slot emptied again after items were ${how}`, 'bagButton[3]', /^on-icon$/);
    }
    run('BankPanel:GenerateItemSlotsForSelectedTab()'); marks('an upgrade in the bank', 'bankButton', /on-icon arrow:be5aff \+\d+%/);
    run('QuestInfo_Display()'); marks('a quest reward', 'questButton[1]', /on-icon.*(arrow|$)/); marks('a quest reward over an empty slot', 'questButton[2]', /on-icon arrow:\w{6} new/);
    run('GroupLootContainer_OpenNewFrame(7)');
    // The same reward while the better legs are not owned: the gain over what is worn
    run(`C_Container.GetContainerItemLink = function() end; S:InvalidateCaches(); QuestInfo_Display()`);
    marks('a quest reward better than worn', 'questButton[1]', /on-icon arrow:3896ff \+2\d%/); marks('a loot roll', 'rollIcon', /on-icon/);
    run('GroupLootContainer_OpenNewFrame(8)'); marks('a loot roll better than worn', 'rollIcon', /on-icon arrow:3896ff \+2\d%/);
    run(`QuestInfoFrame.questLog = true; QuestInfo_Display()`); marks('a reward in the quest log', 'questButton[1]', /on-icon arrow:3896ff \+2\d%/);
    // A reward the game has not loaded yet is marked once it arrives
    run(`local all = REWARDS; REWARDS = {}; QuestInfo_Display()`); marks('a reward without data', 'questButton[1]', /^(on-icon)?$/);
    run(`REWARDS = { "item:${ids['Scarlet Leggings']}" }; for _, f in ipairs(EVENTS.GET_ITEM_INFO_RECEIVED or {}) do f.script(f, "GET_ITEM_INFO_RECEIVED") end`); marks('a reward that arrives late', 'questButton[1]', /arrow:3896ff/);
    // Another main spec redraws the marks at once; what only another spec wants has an arrow but no percentage
    run(`for i, d in ipairs(S:GetFourSets()) do if d.name == "Sim: Resto" then S:SetActiveSetIndex(i) end end`); marks('the same reward for Resto', 'questButton[1]', /^on-icon arrow:e2e8f0 ?$/);
    run('S:SetActiveSetIndex(1)'); marks('the same reward for Enhancement again', 'questButton[1]', /arrow:3896ff \+2\d%/);
    const tiers = [[5, 0.4, 'normal'], [15, 0.4, 'good'], [40, 0.4, 'huge'], ['nil', 0.4, 'huge'], [3, 1, 'bis']];
    for (const [pct, share, want] of tiers) { const got = run(`return S:GetTier(${pct}, ${share})`); if (got !== want) problems.push(`a gain of ${pct}% at ${share} of best is ${got}, not ${want}`); }
  } catch (e) { problems.push('icons: ' + e.message); }
  return problems;
}

// What WowUp installs: the zip .github/workflows/addon-release.yml makes of this folder, and a new version for every change
export function releaseProblems() {
  const problems = [], toc = file('WoWSimLab.toc'), version = (toc.match(/^## Version: *(\S+)/m) || [])[1], inExport = (file('Export.lua').match(/addon_version = "([^"]+)"/) || [])[1];
  if (!/^\d+\.\d+\.\d+$/.test(version || '') || version !== inExport) problems.push(`the addon calls itself ${version} in WoWSimLab.toc and ${inExport} in Export.lua`);
  const listed = toc.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#')), used = fs.readdirSync(ADDON).filter(f => f.endsWith('.lua'));
  for (const f of listed) if (!used.includes(f)) problems.push(`WoWSimLab.toc loads ${f}, which does not exist`);
  for (const f of used) if (!listed.includes(f)) problems.push(`${f} is in the addon but WoWSimLab.toc does not load it`);
  const root = fileURLToPath(new URL('..', import.meta.url)), flow = new URL('../.github/workflows/addon-release.yml', import.meta.url), yml = fs.existsSync(flow) ? fs.readFileSync(flow, 'utf8') : '';
  if (!yml.includes('zip="WoWSimLab-$version-forever.zip"')) problems.push('the release has no zip ending in -forever.zip, so WowUp would not find it');
  const pack = (yml.match(/git archive --format=zip (--prefix=\S+) -o "\$zip" (\S+)/) || []).slice(1);
  if (pack.length !== 2) problems.push('cannot tell how the release packs the addon');
  if (pack.length !== 2 || !fs.existsSync(root + '.git')) return problems; // a copy of the last commit has no history to ask
  const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
  const tar = git('archive', '--format=tar', ...pack), inside = [];
  for (let at = 0; at + 512 <= tar.length && tar[at];) { // the names in the archive
    const size = parseInt(tar.toString('latin1', at + 124, at + 136), 8) || 0, type = String.fromCharCode(tar[at + 156]);
    if (type !== 'g') inside.push(tar.toString('utf8', at, at + 100).replace(/\0.*$/s, ''));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  for (const f of ['WoWSimLab.toc', ...listed, 'ArrowUp.tga', 'ArrowDown.tga']) if (!inside.includes('WoWSimLab/' + f)) problems.push(`the zip misses WoWSimLab/${f} (committed?)`);
  for (const f of inside) if (!f.startsWith('WoWSimLab/')) problems.push(`the zip holds ${f}, outside the addon's folder`);
  let out = ''; try { out = git('rev-parse', '-q', '--verify', `refs/tags/addon-v${version}`).toString(); } catch { /* not released yet */ }
  if (out && git('diff', '--stat', `addon-v${version}`, '--', 'addon/WoWSimLab').length) problems.push(`the addon changed since ${version} was released: raise the version in WoWSimLab.toc and Export.lua, or WowUp offers no update`);
  return problems;
}

// The Spirit set and the set button: dropdown, both clicks, moving, options, and clicks during a fight
export function saveProblems() {
  // The rings of a real shaman: the better pair is worn and in the bank, one item loads late, and the first try to equip fails
  const problems = [], all = Object.values(loadEngine().catalog).flat(), run = loadAddon(), names = ['Woodseed Hoop', 'Purified Ring', 'Blackstone Ring', 'The Rockpounder', 'Fatebound Buckler'], ids = Object.fromEntries(names.map(n => [n, all.find(i => i.name === n)?.id]));
  for (const n of names) if (!ids[n]) return [`${n} is not in the catalogue`];
  const must = (ok, what) => { if (!ok) problems.push('saving a set: ' + what); }, say = (lua) => run(`return tostring(${lua})`), L = (n, more = '') => `"item:${ids[n]}${more}"`;
  try {
    run(`ME = { class = "SHAMAN", className = "Shaman", race = "Tauren", level = 54, talents = {} }; ITEMS = ${toLua(Object.fromEntries(names.map(n => [ids[n], gameItem(all.find(i => i.name === n), n === 'Blackstone Ring')])))}; WoWSimLabDB = {}
      WORN = { [11] = ${L('Purified Ring')}, [12] = ${L('Woodseed Hoop')}, [16] = ${L('The Rockpounder')} }; BAG = {}; BANK = { [5] = { ${L('Blackstone Ring')}, ${L('Fatebound Buckler')} } }
      LATE = true; local info = GetItemInfo; GetItemInfo = function(l) if LATE and l == ${L('Purified Ring')} then return nil end return info(l) end
      LATER, PRINTED = {}, {}; C_Timer = { After = function(_, f) LATER[#LATER + 1] = f end }; function print(x) PRINTED[#PRINTED + 1] = x end; function InCombatLockdown() return false end
      local hand, tries; TRIES = 0; function ClearCursor() hand = nil end; function CursorHasItem() return hand ~= nil end
      function PickupContainerItem(bag, slot) hand = { t = bag == 0 and BAG or BANK[bag], i = slot } end; function PickupInventoryItem(i) hand = { t = WORN, i = i } end
      function EquipCursorItem(i) TRIES = TRIES + 1; if TRIES > 1 then WORN[i], hand.t[hand.i] = hand.t[hand.i], WORN[i] end; hand = nil end
      SAVED = {}; C_EquipmentSet = { GetEquipmentSetIDs = function() return { 1 } end, GetEquipmentSetInfo = function() return "Sim: Enh DPS", 1, 1, false end, UseEquipmentSet = function() end, SaveEquipmentSet = function() SAVED = { WORN[11], WORN[12] } end }
      function tick(n) for _ = 1, n do local f = table.remove(LATER, 1); if f then f() end end end`);
    run(file('Scoring.lua').replace(/^local GetItemInfoCompat = .*$/m, 'local GetItemInfoCompat = function(...) return GetItemInfo(...) end'), 'Scoring.lua'); run(file('Sets.lua').replace(/^local PickupContainerItemCompat = .*$/m, 'local PickupContainerItemCompat = PickupContainerItem'), 'Sets.lua');
    run(`S = WoWSimLab.Scoring; S:SetBankOpen(true); S:InvalidateCaches(); E = S:EvaluateItem(${L('Blackstone Ring')}, true)`); must(say('S.gearNotLoaded') === 'true', 'nothing notes that worn gear is not loaded yet');
    run('WoWSimLab.Sets:EquipSet(1, true); tick(3)'); must(say('TRIES') === '0', 'it equips before all items are loaded'); run('LATE = false; tick(60)');
    must([ids['Purified Ring'], ids['Blackstone Ring']].every(i => say('SAVED[1] .. " " .. SAVED[2]').includes(i)), `the best rings are not in the saved set: ${say('tostring(SAVED[1]) .. " " .. tostring(SAVED[2])')}`);
    // A link with another level in it is still the same item, and a shield says that the set uses a two-hander
    run(`S:InvalidateCaches(); E = S:EvaluateItem(${L('Purified Ring', '::::::::53:263')}, true).setResults[1]; F = S:EvaluateItem(${L('Fatebound Buckler')}, true).setResults[1]`);
    must(say('E.isBestOwned') === 'true' && say('E.isUpgrade') === 'false', 'a worn ring counts as an upgrade'); must(say('F.apart') === 'true', 'a shield is compared with nothing while the set uses a two-hander');
  } catch (e) { problems.push('saving a set: ' + e.message); }
  return problems;
}

// Windows, buttons and the game's own options, as far as the addon uses them
const FRAMES = `
    EVENTS, MADE = {}, {}
    local function thing() local o = { shown = true, scripts = {} }
      o.Show = function() o.shown = true end; o.Hide = function() o.shown = false end; o.IsShown = function() return o.shown end; o.IsMouseOver = function() return o.over or false end
      o.SetScript = function(_, k, f) o.scripts[k] = f end; o.RegisterEvent = function(_, e) EVENTS[e] = EVENTS[e] or {}; table.insert(EVENTS[e], o) end
      o.SetTexture = function(_, x) o.texture = x end; o.SetSize = function(_, w, h) o.w, o.h = w, h end; o.SetPoint = function(_, ...) o.point = { ... } end; o.SetAllPoints = function() o.all = true end; o.SetText = function(_, x) o.text = x; if o.scripts.OnTextChanged then o.scripts.OnTextChanged(o) end end; o.GetText = function() return o.text or "" end
      o.SetWidth = function(_, w) o.w = w end; o.GetWidth = function() return o.w or 0 end; o.SetChecked = function(_, x) o.checked = x end; o.GetChecked = function() return o.checked end; o.SetJustifyH = function(_, x) o.justify = x end; o.SetColorTexture = function(_, ...) o.color = { ... } end
      o.GetEffectiveScale = function() return 1 end; o.GetPoint = function() return "LEFT", nil, "LEFT", 40, 12 end
      o.GetCenter = function() return 500, o.y or 100 end; o.GetHeight = function() return 1000 end; o.SetAlpha = function(_, a) o.alpha = a end; o.StartMoving = function() o.moved = true end
      o.GetNormalTexture = function() o.n = o.n or thing(); return o.n end; o.GetPushedTexture, o.GetHighlightTexture = o.GetNormalTexture, o.GetNormalTexture
      o.CreateTexture = function(_, _, layer) local t = thing(); t.kind, t.parent, t.layer = "Texture", o, layer; MADE[#MADE + 1] = t; return t end; o.CreateFontString = function(_, _, _, font) local t = o.CreateTexture(); t.kind, t.font = "Text", font; return t end
      return setmetatable(o, { __index = function(_, k) if k:find("^Set") or k:find("^Clear") or k:find("^Register") or k:find("^Enable") or k:find("^Stop") or k:find("^Highlight") then return function() end end end }) end
    UIParent, GameTooltip = thing(), setmetatable({}, { __index = function() return function() end end })
    function CreateFrame(kind, name, parent, template) local o = thing(); o.kind, o.name, o.parent, o.template = kind, name, parent, template; MADE[#MADE + 1] = o; return o end
    OPTIONS = {}; local cat = { GetID = function() return 7 end }
    Settings = { RegisterVerticalLayoutCategory = function() return cat end, RegisterAddOnCategory = function() end, OpenToCategory = function(id) OPENED = id end, CreateCheckbox = function() end, CreateSlider = function() end,
      CreateSliderOptions = function() return {} end, CreateControlTextContainer = function() local d = {}; return { Add = function(_, a, b) d[#d + 1] = { a, b } end, GetData = function() return d end } end,
      CreateDropdown = function(_, _, options) CHOICES = #options() end,
      RegisterAddOnSetting = function(_, variable, key, tbl, kind, name, default) assert(type(default) == kind and type(tbl[key]) == kind, "wrong kind of value: " .. key); assert(not OPTIONS[variable], "twice: " .. variable)
        local s = { set = function(v) tbl[key] = v; OPTIONS[variable].changed() end, SetValueChangedCallback = function(_, f) OPTIONS[variable].changed = f end }; OPTIONS[variable] = s; return s end }`;

export function setBarProblems() {
  const problems = [], catalog = loadEngine().catalog, run = loadAddon(), must = (ok, what) => { if (!ok) problems.push('set button: ' + what); };
  // For two slots: the cloth with the most Spirit and the mail Enhancement would take
  const pick = (slot, fine) => catalog[slot].filter(i => (i.itemReqLvl ?? i.reqLvl ?? 0) <= 53 && !i.rand && fine(i));
  const spirit = ['chest', 'legs'].map(s => pick(s, i => i.armorType === 'Cloth' && !i.setId).sort((a, b) => (b.parsedStats?.Spi || 0) - (a.parsedStats?.Spi || 0))[0]);
  const strong = ['chest', 'legs'].map(s => pick(s, i => i.armorType === 'Mail' && !i.parsedStats?.Spi && !i.setId).sort((a, b) => (b.parsedStats?.Str || 0) - (a.parsedStats?.Str || 0))[0]);
  const all = [...spirit, ...strong];
  run(`ME = { class = "SHAMAN", className = "Shaman", race = "Tauren", level = 53, talents = {} }; ITEMS = ${toLua(Object.fromEntries(all.map(i => [i.id, gameItem(i, false)])))}; WoWSimLabDB = {}
    WORN = { [5] = "item:${strong[0].id}", [7] = "item:${strong[1].id}" }; BAG = { "item:${spirit[0].id}" }
    Enum = { BagIndex = {} }; for i = 1, 9 do Enum.BagIndex["CharacterBankTab_" .. i] = 5 + i end
    BANK = { [13] = { "item:${spirit[1].id}" } } -- the eighth bag of the bank
    FIGHT, USED, PRINTED = false, {}, {}; function InCombatLockdown() return FIGHT end; function print(x) PRINTED[#PRINTED + 1] = x end
    SAVED = { { "Sim: Enh DPS", 1, true }, { "Sim: Spirit", 2, false }, { "PvP Fun", 3, false } }
    C_EquipmentSet = { GetEquipmentSetIDs = function() return { 1, 2, 3 } end, GetEquipmentSetInfo = function(id) return SAVED[id][1], SAVED[id][2], id, SAVED[id][3] end, SaveEquipmentSet = function() end, UseEquipmentSet = function(id) USED[#USED + 1] = id end }` + FRAMES);
  const say = (lua) => run(`return tostring(${lua})`);
  try {
    run(file('SetBar.lua'), 'SetBar.lua');
    run(`S, B = WoWSimLab.Scoring, WoWSimLab.SetBar; S:SetBankOpen(true); S:InvalidateCaches(); SETS = S:GetFourSets(); N = #SETS
      function plan(i, slot) local p = WoWSimLab.Sets:ComputeBestOwnedPlan(SETS[i]); return p[slot] and p[slot].parsed.id end`);
    must(say('SETS[N].name') === 'Sim: Spirit', 'no Spirit set');
    must(say('plan(N, "chest")') === String(spirit[0].id) && say('plan(N, "legs")') === String(spirit[1].id), `the Spirit set does not take the most Spirit (chest ${say('plan(N, "chest")')}, legs from the bank ${say('plan(N, "legs")')})`);
    must(say('plan(1, "chest")') === String(strong[0].id), 'the first set changed');
    run(`E = S:EvaluateItem("item:${spirit[0].id}", true)`); must(say('E.badgeSets[#E.badgeSets].name') === 'Sim: Spirit' && say('E.verdict') === 'KEEP_SET', `gear of the Spirit set is not kept: ${say('E.verdict')}`);
    // A closed bank is remembered: less Spirit in the bags is junk while the better piece lies in the bank, but no set tries to put that on
    run(`ITEMS[98] = { name = "Weak Pants", tip = { "Weak Pants" }, ilvl = 1, reqLvl = 1, subType = "Cloth", loc = "INVTYPE_LEGS", classID = 4, subclassID = 1, stats = { ITEM_MOD_SPIRIT_SHORT = 1 } }; BAG[2] = "item:98"
      KEEP = BANK; S:InvalidateCaches(); OPEN = S:EvaluateItem("item:98", true).verdict; S:SetBankOpen(false); BANK = {}; S:InvalidateCaches(); E = S:EvaluateItem("item:98", true)`);
    must(say('OPEN') === 'VENDOR' && say('E.verdict') === 'VENDOR', `with better gear in the bank, a weak item is ${say('OPEN')} while it is open and ${say('E.verdict')} once it is closed`);
    must(say('E.setResults[N].rivalPlace') === 'bank', 'the tooltip does not say that the better item is in the bank'); must(say('plan(N, "legs")') === '98', `a set wants gear from the closed bank: ${say('plan(N, "legs")')}`);
    run('BANK = KEEP; BAG[2] = nil; S:SetBankOpen(true); S:InvalidateCaches()');
    run(`B:Create(); B:RegisterOptions()
      for _, o in ipairs(MADE) do if o.name == "WoWSimLabSetBar" then BAR = o end end
      function buttons(parent) local l = {}; for _, o in ipairs(MADE) do if o.kind == "Button" and o.parent == parent and o.shown and o.entry then l[#l + 1] = o end end; return l end
      MAIN = buttons(BAR)[1]; for _, o in ipairs(MADE) do if o.scripts.OnUpdate then MENU = o end end`);
    must(say('#buttons(BAR)') === '1' && say('MAIN.w') === '32', 'it is not one small button'); must(say('MENU.shown') === 'false', 'the dropdown is open from the start');
    run('MAIN.scripts.OnEnter(MAIN)'); must(say('MENU.shown') === 'true', 'the mouse does not open the dropdown'); must(say('MENU.point[1]') === 'BOTTOMLEFT', 'low on the screen it does not open upwards');
    run('NAMES = {}; for i, b in ipairs(buttons(MENU)) do NAMES[i] = b.entry.name end'); const names = say('table.concat(NAMES, ",")');
    must(names === 'Enh DPS,Tank,Elem,Resto,Spirit,PvP Fun,Gear for: World,Save all sets', 'the dropdown lists ' + names);
    run('for _, b in ipairs(buttons(MENU)) do if b.entry.name == "Spirit" then SPIRIT = b elseif b.entry.name == "PvP Fun" then OWN = b end end; SPIRIT.scripts.OnClick(SPIRIT, "LeftButton")');
    must(say('USED[#USED]') === '2', 'left-click does not put the saved set on'); must(say('S:GetActiveSetIndex()') === '1', 'the Spirit set became the main spec');
    run('AGAIN = nil; local old = WoWSimLab.Sets.ComputeBestOwnedPlan; WoWSimLab.Sets.ComputeBestOwnedPlan = function(self, d) AGAIN = d.name; return {}, {} end; SPIRIT.scripts.OnClick(SPIRIT, "RightButton"); WoWSimLab.Sets.ComputeBestOwnedPlan = old'); must(say('AGAIN') === 'Sim: Spirit', 'right-click does not pick the gear again');
    run('OWN.scripts.OnClick(OWN, "RightButton")'); must(say('USED[#USED]') === '2', 'right-click changed a set of the player'); run('OWN.scripts.OnClick(OWN, "LeftButton")'); must(say('USED[#USED]') === '3', 'an own set is not put on');
    run('FIGHT = true; COUNT = #USED; SPIRIT.scripts.OnClick(SPIRIT, "LeftButton")'); must(say('#USED == COUNT') === 'true' && say('MAIN.queued.shown') === 'true', 'a click in a fight does not wait');
    run('FIGHT = false; for _, f in ipairs(EVENTS.PLAYER_REGEN_ENABLED) do f.scripts.OnEvent(f, "PLAYER_REGEN_ENABLED") end'); must(say('USED[#USED]') === '2' && say('MAIN.queued.shown') === 'false', 'the waiting set does not go on after the fight');
    // The set clicked last is the one items are compared for: at once in a fight, and also from the game's own window
    run('FIGHT = true; WoWSimLab.Sets:EquipSet(2, false)'); must(say('S:GetActiveSetIndex()') === '2', 'a click in a fight does not change what items are compared for'); run('FIGHT = false; WoWSimLab.Sets.queued = nil');
    run('for _, f in ipairs(EVENTS.EQUIPMENT_SWAP_FINISHED) do f.scripts.OnEvent(f, "EQUIPMENT_SWAP_FINISHED", true, 1) end'); must(say('S:GetActiveSetIndex()') === '1', 'a set put on from the game\'s window does not count');
    run('SAVED[1][3], SAVED[2][3] = false, true; B:Refresh()'); must(say('MAIN.icon.texture == SETS[N].icon') === 'true', 'the button does not show the worn set'); run('MAIN.scripts.OnClick(MAIN, "LeftButton")'); must(say('USED[#USED]') === '1', 'a click on the button does not go back to the main spec');
    run('MENU.scripts.OnUpdate(MENU, 0.2)'); must(say('MENU.shown') === 'true', 'the dropdown closes at once'); run('MENU.scripts.OnUpdate(MENU, 0.2)'); must(say('MENU.shown') === 'false', 'the dropdown stays open');
    run('MAIN.scripts.OnDragStart(MAIN); MAIN.scripts.OnDragStop(MAIN)'); must(say('BAR.moved') === 'true' && say('B:GetDB().place.x') === '40', 'its new place is not kept');
    run('B:Command("lock"); BAR.moved = false; MAIN.scripts.OnDragStart(MAIN)'); must(say('BAR.moved') === 'false', 'locked, it still moves');
    run('OPTIONS.WoWSimLab_SetBar_size.set(24)'); must(say('MAIN.w') === '24', 'the size option does nothing'); run('OPTIONS.WoWSimLab_SetBar_Sim__Spirit.set(false); OPTIONS.WoWSimLab_SetBar_style.set("row")');
    must(say('#buttons(BAR)') === '7', `${say('#buttons(BAR)')} buttons in a row without Spirit, not 7`); run('OPTIONS.WoWSimLab_SetBar_style.set("menu"); OPTIONS.WoWSimLab_SetBar_shown.set(false)'); must(say('BAR.shown') === 'false', 'it cannot be hidden');
    run('B:Command("options")'); must(say('OPENED') === '7', '/simbar options does not open the options');
  } catch (e) { problems.push('set button: ' + e.message); }
  return problems;
}

// The character export and the hit talents, with only the functions WoW Forever's modern client has, and with only the Classic ones
function characterProblems() {
  const problems = [], trees = JSON.parse(fs.readFileSync(new URL('../talents_data.json', import.meta.url), 'utf8')).shaman;
  const wear = { 'Elemental/Concussion': 5, 'Enhancement/Flurry': 5, 'Enhancement/Stormstrike': 1, 'Restoration/Tidal Focus': 3 };
  const hit = loadEngine().addonData().hitTalents.SHAMAN.find(t => t.kind === 'meleeHit' || t.kind === 'spellHit'), hitName = `${trees[hit.tab - 1].name}/${trees[hit.tab - 1].talents[hit.index - 1].fancyName}`;
  wear[hitName] = 2;
  const nodes = [], digits = trees.map(t => t.talents.map(x => { const rank = wear[`${t.name}/${x.fancyName}`] || 0; nodes.push({ id: x.definitionId, rank }); return rank; }));
  const profs = [['Tailoring', 240, 197], ['Leatherworking', 252, 165], ['Cooking', 150, 185]];
  const common = `ME = { class = "SHAMAN", className = "Shaman", race = "Tauren", level = 53, talents = {} }; WoWSimLabDB = {}; BAG = {}
    GetNumSkillLines, GetSkillLineInfo, GetTalentInfo, GetNumFactions, GetFactionInfo, UnitBuff = nil, nil, nil, nil, nil, nil
    function UnitFactionGroup() return "Horde" end; function UnitStat() return 50, 50 end; time = os.time; date = os.date; GetTime = os.clock
    WoWSimLab.Character:Reset()`;
  const clients = {
    'WoW Forever': `NODES = ${toLua(nodes)}
      C_SpecializationInfo = { GetCombatConfigIDForSpecGroup = function() return 7 end }
      C_Traits = { GetConfigInfo = function() return { treeIDs = { 1 } } end, GetTreeNodes = function() local ids = {}; for i = 1, #NODES do ids[i] = i end; return ids end,
        GetNodeInfo = function(_, n) return { currentRank = NODES[n].rank, activeEntry = { entryID = n } } end, GetEntryInfo = function(_, n) return { definitionID = NODES[n].id } end }
      PROFS = ${toLua(profs)}; function GetProfessions() return 1, 2, nil, nil, 3 end
      function GetProfessionInfo(i) return PROFS[i][1], 0, PROFS[i][2], 300, 0, 0, PROFS[i][3] end
      C_Reputation = { GetNumFactions = function() return 2 end, GetFactionDataByIndex = function(i) return ({ { name = "Horde", reaction = 4, isHeader = true }, { name = "Orgrimmar", reaction = 6 } })[i] end,
        GetFactionDataByID = function(id) return id == 529 and { name = "Argent Dawn", reaction = 5 } or nil end }
      C_UnitAuras = { GetBuffDataByIndex = function(_, i) return i == 1 and { name = "Lightning Shield", spellId = 324 } or nil end }`,
    'WoW Classic': `C_Traits, C_SpecializationInfo, GetProfessions, GetProfessionInfo, C_Reputation, C_UnitAuras = nil, nil, nil, nil, nil, nil
      TAL = ${toLua(digits)}; function GetTalentInfo(tab, i) return "t", 0, 0, 0, TAL[tab][i] end
      PROFS = ${toLua([['Professions', 0, 0], ...profs])}; function GetNumSkillLines() return #PROFS end
      function GetSkillLineInfo(i) return PROFS[i][1], i == 1, nil, PROFS[i][2], 0, 0, 300 end
      function GetNumFactions() return 2 end
      function GetFactionInfo(i) if i == 1 then return "Orgrimmar", "", 6 end return "Argent Dawn", "", 5 end
      function UnitBuff(_, i) if i == 1 then return "Lightning Shield", 0, 0, 0, 0, 0, 0, 0, 0, 324 end end`,
  };
  for (const [client, api] of Object.entries(clients)) {
    try {
      const run = loadAddon(); run(common); run(api);
      const got = JSON.parse(run('WoWSimLab:CaptureCharacterSnapshot(); return WoWSimLabDB.lastSyncJson')), wants = (what, a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) problems.push(`${client}: exported ${what} ${JSON.stringify(a)}, not ${JSON.stringify(b)}`); };
      wants('talents', Object.fromEntries([].concat(got.talents).filter(t => t?.name).map(t => [`${t.tree}/${t.name}`, t.rank]).sort()), Object.fromEntries(Object.entries(wear).sort()));
      wants('talent points', got.talentFull, digits.map(d => d.join('')).join('-'));
      wants('professions', [].concat(got.professions).map(p => [p.id, p.skill]), profs.map(([name, skill]) => [name.toLowerCase(), skill]));
      wants('reputations', Object.entries(got.reputations).sort(), [['Argent Dawn', 'Friendly'], ['Orgrimmar', 'Honored']]);
      wants('buffs', [].concat(got.buffs).map(b => b.spellId), [324]);
      const spec = hit.kind === 'spellHit' ? 'elemental' : 'enhancement';
      const limits = run(`local S = WoWSimLab.Scoring; local with = S:GetHitLimit(53, "${spec}"); WoWSimLab_Data.hitTalents.SHAMAN = {}; return with .. " " .. S:GetHitLimit(53, "${spec}")`).split(' ').map(Number);
      if (!(limits[0] < limits[1])) problems.push(`${client}: ${hitName} does not lower the hit limit (${limits.join(' and ')})`);
    } catch (e) { problems.push(`${client}: ${e.message}`); }
  }
  return problems;
}

if (!isMainThread) { const gear = compareAddon(workerData), list = catalogProblems(workerData), planner = plannerProblems(false, BY_CLASS.filter((_, i) => i % workerData.parts === workerData.part)); parentPort.postMessage({ ...gear, problems: [...gear.problems, ...list.problems, ...planner], lists: list.lists, items: list.items }); }
else if (process.argv.includes('--planner')) { const only = process.argv[process.argv.indexOf('--planner') + 1], p = plannerProblems(false, only && BY_CLASS.filter(c => c[0] === only)); console.log(p.join('\n') || 'ok'); process.exit(p.length ? 1 : 0); }
else if (process.argv.includes('--planner-layout')) { console.log(JSON.stringify(plannerProblems(true))); process.exit(); }
else if (process.argv.includes('--catalog')) { // node tests/check_addon.mjs --catalog [part of 4]: only the item lists
  const part = process.argv[process.argv.indexOf('--catalog') + 1], { problems, lists, items } = catalogProblems(part ? { part: Number(part), parts: 4 } : {});
  console.log(problems.join('\n')); console.log(`${lists} lists, ${items} items, ${problems.length} lists differ`); process.exit(problems.length ? 1 : 0);
} else {
  // node tests/check_addon.mjs [bags per set, level and class: more finds rarer differences]
  const began = Date.now(), parts = Math.max(2, Math.min(4, os.availableParallelism())), bags = Number(process.argv[2]) || 1;
  const stale = dataIsCurrent();
  const working = Promise.all(Array.from({ length: parts }, (_, part) => new Promise((done, fail) => new Worker(new URL(import.meta.url), { workerData: { part, parts, bags } }).on('message', done).on('error', fail))));
  if (process.argv.includes('--tooltip')) { console.log(tooltipProblems(true)); process.exit(); }
  const mine = [...releaseProblems(), ...characterProblems(), ...placeProblems(), ...tooltipProblems(process.argv.includes('--show')), ...iconProblems(process.argv.includes('--show')), ...saveProblems(), ...setBarProblems(), ...plannerProblems(), ...itemsFileProblems(), ...bestProblems()]; // while the workers are busy
  const all = await working, problems = [...mine, ...all.flatMap(r => r.problems)], sum = (key) => all.reduce((n, r) => n + r[key], 0);
  for (const k of ['world', 'dungeon', 'packs', 'raid', 'pvp']) if (!all.some(r => r.goals[k])) problems.push(`no set was compared for the goal ${k}`);
  if (stale) problems.unshift(`SimData.lua is out of date (run: python sync_addon.py --no-deploy): ${stale}`);
  for (const p of problems.slice(0, 40)) console.log('        ' + p.slice(0, 420));
  console.log(`  ${problems.length ? 'FAIL' : 'ok  '}  the addon picks the same gear as the page and exports the whole character  (${sum('sets')} sets, ${sum('scores')} item scores, ${sum('arrows')} arrows, ${sum('lists')} item lists, ${problems.length} differences)  ${((Date.now() - began) / 1000).toFixed(1)}s`);
  process.exit(problems.length ? 1 : 0);
}
