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

const ADDON = new URL('../addon/WoWSimLab/', import.meta.url);
const file = (name) => fs.readFileSync(new URL(name, ADDON), 'utf8');

function loadAddon() {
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
  let seed = 7 + part, sets = 0, scores = 0, turn = 0;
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
      local S, out = WoWSimLab.Scoring, {}; S:GetDB().tankPriority = "${priority}"; S:GetDB().noRaidBuffs = true; S:GetDB().zone = ${place ? (/^\d/.test(place[0]) ? place[0] : `"${place[0]}"`) : '"none"'}; S:GetDB().enemy = "${place ? place[1] : 'none'}"; S:InvalidateCaches(); WoWSimLab.Character:Reset()
      local def = WoWSimLab_Data.defaultFourSets["${cls}"][${n + 1}]
      for slot, c in pairs((S:PlanSet(def, S:GetAllOwnedGear(), ${level}))) do out[#out + 1] = slot .. "=" .. c.entry.parsed.id .. "=" .. c.score end
      return table.concat(out, " ")`);
    const addon = Object.fromEntries(out.split(' ').filter(Boolean).map(x => { const [slot, id, score] = x.split('='); return [slot, { id: Number(id), score: Number(score) }]; }));
    sets++;
    const same = (a, b) => ['ring', 'trinket'].every(k => [a[k + 1], a[k + 2]].sort().join() === [b[k + 1], b[k + 2]].sort().join()) && Object.keys(page).every(slot => /ring|trinket/.test(slot) || (a[slot] || 0) === (b[slot] || 0));
    const ids = Object.fromEntries(Object.entries(addon).map(([slot, c]) => [slot, c.id])), pageIds = Object.fromEntries(Object.keys(page).map(s => [s, page[s] || undefined]));
    if (!same(pageIds, ids)) problems.push(`${characterClass} ${def.name} level ${level} (${race}, ${priority}): ` + Object.keys(page).filter(s => (page[s] || 0) !== (ids[s] || 0)).map(s => `${s} ${items[page[s]]?.name || '-'} here, ${items[ids[s]]?.name || '-'} in the addon`).join('; '));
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
  return { problems, sets, scores, arrows };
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
  const problems = [], catalog = loadEngine().catalog, find = (name) => Object.values(catalog).flat().find(i => i.name === name), run = loadAddon();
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
  const specs = (t) => ['Enh DPS', 'Tank', 'Elem', 'Resto'].filter(n => new RegExp(`^ *${n}( +\\d+% of best)? \\|\\|`, 'm').test(t)).length;
  try {
    const legs = tip('Hydra Leather Legs'); needs('Hydra Leather Legs', legs, /Enh DPS +48% of best \|\| 40\.9/, /WoWSimLab +level 53/, /Hold Alt/);
    if (specs(legs) !== 1) problems.push(`${specs(legs)} specs shown without Alt`);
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
    // Every spec has one colour: its bar, its share, its arrow and gain. And a gap before the next one
    for (const name of names) {
      const raw = run(`return tip(${ids[name]}, true)`).split('\n'), blocks = raw.slice(raw.findIndex(l => l.includes('WoWSimLab|r')) + 1, raw.findIndex(l => l.startsWith('>>'))).join('\n').split(/\n \n/);
      if (blocks.filter(b => b.includes('WHITE8X8')).some(b => (b.match(/WHITE8X8:7:36|WHITE8X8/g) || []).length > 2)) problems.push(`${name}: two specs without a gap between them`);
      for (const b of blocks.filter(x => x.includes('WHITE8X8'))) {
        const used = new Set([(b.match(/WHITE8X8:7:\d+:0:0:8:8:0:8:0:8:(\d+:\d+:\d+)/) || [])[1], (b.match(/Arrow(?:Up|Down)[^|]*:(\d+:\d+:\d+)\|t/) || [])[1], ...[...b.matchAll(/\|cff([0-9a-f]{6})(?=[+-]|\d+% of best)/g)].map(m => m[1].match(/../g).map(h => parseInt(h, 16)).join(':'))].filter(Boolean));
        if (used.size !== 1) problems.push(`${name}: a spec shows ${used.size} colours: ${plain(b)}`);
      }
    }
    run(`WORN[7] = "item:${ids['Scarlet Leggings']}"; S:InvalidateCaches()`);
    const bar = (name) => (run(`return tip(${ids[name]}, false)`).match(/WHITE8X8:7:\d+:0:0:8:8:0:8:0:8:(\d+:\d+:\d+)/) || [])[1];
    for (const [name, want] of [['Scarlet Leggings', '46:204:113'], ['The Rockpounder', '56:150:255']]) if (bar(name) !== want) problems.push(`the bar of ${name} is ${bar(name)}, not ${want}`);
    if (run(`local fill = FILL; FILL = function(t) t.GetName = function() return "ShoppingTooltip1" end; fill(t, {}) end; local out = tip(${ids['Scarlet Leggings']}, false); FILL = fill; return out`)) problems.push('the tooltips of equipped items beside the first one are filled too');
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
    run(`for i, d in ipairs(S:GetFourSets()) do if d.name == "Sim: Resto" then S:SetActiveSetIndex(i) end end`); marks('the same reward for Resto', 'questButton[1]', /^on-icon arrow:\w{6} ?$/);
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
    C_EquipmentSet = { GetEquipmentSetIDs = function() return { 1, 2, 3 } end, GetEquipmentSetInfo = function(id) return SAVED[id][1], SAVED[id][2], id, SAVED[id][3] end, SaveEquipmentSet = function() end, UseEquipmentSet = function(id) USED[#USED + 1] = id end }
    EVENTS, MADE = {}, {}
    local function thing() local o = { shown = true, scripts = {} }
      o.Show = function() o.shown = true end; o.Hide = function() o.shown = false end; o.IsShown = function() return o.shown end; o.IsMouseOver = function() return o.over or false end
      o.SetScript = function(_, k, f) o.scripts[k] = f end; o.RegisterEvent = function(_, e) EVENTS[e] = EVENTS[e] or {}; table.insert(EVENTS[e], o) end
      o.SetTexture = function(_, x) o.texture = x end; o.SetSize = function(_, w, h) o.w, o.h = w, h end; o.SetPoint = function(_, ...) o.point = { ... } end; o.GetPoint = function() return "LEFT", nil, "LEFT", 40, 12 end
      o.GetCenter = function() return 500, o.y or 100 end; o.GetHeight = function() return 1000 end; o.SetAlpha = function(_, a) o.alpha = a end; o.StartMoving = function() o.moved = true end
      o.GetNormalTexture = function() o.n = o.n or thing(); return o.n end; o.GetPushedTexture, o.GetHighlightTexture = o.GetNormalTexture, o.GetNormalTexture
      o.CreateTexture = function() return thing() end; o.CreateFontString = o.CreateTexture
      return setmetatable(o, { __index = function(_, k) if k:find("^Set") or k:find("^Clear") or k:find("^Register") or k:find("^Enable") or k:find("^Stop") then return function() end end end }) end
    UIParent, GameTooltip = thing(), setmetatable({}, { __index = function() return function() end end })
    function CreateFrame(kind, name, parent) local o = thing(); o.kind, o.name, o.parent = kind, name, parent; MADE[#MADE + 1] = o; return o end
    OPTIONS = {}; local cat = { GetID = function() return 7 end }
    Settings = { RegisterVerticalLayoutCategory = function() return cat end, RegisterAddOnCategory = function() end, OpenToCategory = function(id) OPENED = id end, CreateCheckbox = function() end, CreateSlider = function() end,
      CreateSliderOptions = function() return {} end, CreateControlTextContainer = function() local d = {}; return { Add = function(_, a, b) d[#d + 1] = { a, b } end, GetData = function() return d end } end,
      CreateDropdown = function(_, _, options) CHOICES = #options() end,
      RegisterAddOnSetting = function(_, variable, key, tbl, kind, name, default) assert(type(default) == kind and type(tbl[key]) == kind, "wrong kind of value: " .. key); assert(not OPTIONS[variable], "twice: " .. variable)
        local s = { set = function(v) tbl[key] = v; OPTIONS[variable].changed() end, SetValueChangedCallback = function(_, f) OPTIONS[variable].changed = f end }; OPTIONS[variable] = s; return s end }`);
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
    must(names === 'Enh DPS,Tank,Elem,Resto,Spirit,PvP Fun,Save all sets,Options', 'the dropdown lists ' + names);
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

if (!isMainThread) parentPort.postMessage(compareAddon(workerData));
else {
  // node tests/check_addon.mjs [bags per set, level and class: more finds rarer differences]
  const began = Date.now(), parts = Math.max(2, Math.min(4, os.availableParallelism())), bags = Number(process.argv[2]) || 1;
  const stale = dataIsCurrent();
  const all = await Promise.all(Array.from({ length: parts }, (_, part) => new Promise((done, fail) => new Worker(new URL(import.meta.url), { workerData: { part, parts, bags } }).on('message', done).on('error', fail))));
  if (process.argv.includes('--tooltip')) { console.log(tooltipProblems(true)); process.exit(); }
  const problems = [...releaseProblems(), ...characterProblems(), ...placeProblems(), ...tooltipProblems(process.argv.includes('--show')), ...iconProblems(process.argv.includes('--show')), ...saveProblems(), ...setBarProblems(), ...bestProblems(), ...all.flatMap(r => r.problems)], sum = (key) => all.reduce((n, r) => n + r[key], 0);
  if (stale) problems.unshift(`SimData.lua is out of date (run: python sync_addon.py --no-deploy): ${stale}`);
  for (const p of problems.slice(0, 40)) console.log('        ' + p.slice(0, 420));
  console.log(`  ${problems.length ? 'FAIL' : 'ok  '}  the addon picks the same gear as the page and exports the whole character  (${sum('sets')} sets, ${sum('scores')} item scores, ${sum('arrows')} arrows, ${problems.length} differences)  ${((Date.now() - began) / 1000).toFixed(1)}s`);
  process.exit(problems.length ? 1 : 0);
}
