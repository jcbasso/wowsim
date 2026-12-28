// Runs the in-game addon's own Lua files (with fengari, a Lua in JavaScript) against a stand-in for the game, and checks that
// the addon scores items and picks sets exactly like the page does, for the same character with the same gear in the bags.
import fs from 'node:fs';
import os from 'node:os';
import vm from 'node:vm';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { loadEngine } from './engine.mjs';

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
    function GetContainerNumSlots(bag) return bag == 0 and #BAG or 0 end
    function GetContainerItemLink(_, slot) return BAG[slot] end`);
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
  const problems = [...characterProblems(), ...placeProblems(), ...all.flatMap(r => r.problems)], sum = (key) => all.reduce((n, r) => n + r[key], 0);
  if (stale) problems.unshift(`SimData.lua is out of date (run: python sync_addon.py --no-deploy): ${stale}`);
  for (const p of problems.slice(0, 40)) console.log('        ' + p.slice(0, 420));
  console.log(`  ${problems.length ? 'FAIL' : 'ok  '}  the addon picks the same gear as the page and exports the whole character  (${sum('sets')} sets, ${sum('scores')} item scores, ${sum('arrows')} arrows, ${problems.length} differences)  ${((Date.now() - began) / 1000).toFixed(1)}s`);
  process.exit(problems.length ? 1 : 0);
}
