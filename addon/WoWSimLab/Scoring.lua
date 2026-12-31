-- WoWSimLab: Scoring.lua
-- Deterministic 4-Set Item Scorer, Owned-Best Tracker, and Equip/Keep/DE/AH/Vendor Triage Engine
-- Mirrors calculateItemScore() and refineGearSet() from index.html; all numbers come from the page (SimData.lua).
-- tests/check_addon.mjs runs this file and compares its picks with the page's.
WoWSimLab = WoWSimLab or {}

local Scoring = {}
WoWSimLab.Scoring = Scoring

-- Compatibility wrappers for Classic / WoW Forever (1.15 / 16001)
local GetItemInfoCompat = (C_Item and C_Item.GetItemInfo) or GetItemInfo
local GetItemInfoInstantCompat = (C_Item and C_Item.GetItemInfoInstant) or GetItemInfoInstant
local GetItemStatsCompat = (C_Item and C_Item.GetItemStats) or GetItemStats
local GetNumSlotsCompat = (C_Container and C_Container.GetContainerNumSlots) or GetContainerNumSlots
local GetItemLinkCompat = (C_Container and C_Container.GetContainerItemLink) or GetContainerItemLink
local GetContainerItemInfoCompat = (C_Container and C_Container.GetContainerItemInfo) or nil

-- Hidden tooltip for deterministic live stat & bind-type parsing
local scanTip = CreateFrame("GameTooltip", "WoWSimLabScanTooltip", nil, "GameTooltipTemplate")
scanTip:SetOwner(WorldFrame, "ANCHOR_NONE")

local ARMOR_RANK = { Cloth = 1, Leather = 2, Mail = 3, Plate = 4 }
local ARMOR_SLOTS = {
    INVTYPE_HEAD = true, INVTYPE_SHOULDER = true, INVTYPE_CHEST = true, INVTYPE_ROBE = true,
    INVTYPE_WRIST = true, INVTYPE_HAND = true, INVTYPE_WAIST = true, INVTYPE_LEGS = true, INVTYPE_FEET = true
}

-- Map WoW equipLoc -> canonical slot key(s)
local EQUIPLOC_TO_SLOTS = {
    INVTYPE_HEAD = { "head" },
    INVTYPE_NECK = { "neck" },
    INVTYPE_SHOULDER = { "shoulders" },
    INVTYPE_CLOAK = { "back" },
    INVTYPE_CHEST = { "chest" },
    INVTYPE_ROBE = { "chest" },
    INVTYPE_WRIST = { "wrist" },
    INVTYPE_HAND = { "hands" },
    INVTYPE_WAIST = { "waist" },
    INVTYPE_LEGS = { "legs" },
    INVTYPE_FEET = { "feet" },
    INVTYPE_FINGER = { "ring1", "ring2" },
    INVTYPE_TRINKET = { "trinket1", "trinket2" },
    INVTYPE_WEAPON = { "mainhand", "offhand" },
    INVTYPE_2HWEAPON = { "mainhand" },
    INVTYPE_WEAPONMAINHAND = { "mainhand" },
    INVTYPE_WEAPONOFFHAND = { "offhand" },
    INVTYPE_HOLDABLE = { "offhand" },
    INVTYPE_SHIELD = { "offhand" },
    INVTYPE_RANGED = { "relic" },
    INVTYPE_RANGEDRIGHT = { "relic" },
    INVTYPE_THROWN = { "relic" },
    INVTYPE_RELIC = { "relic" },
}

local SLOT_TO_INVSLOT = {
    head = 1, neck = 2, shoulders = 3, back = 15, chest = 5, wrist = 9,
    hands = 10, waist = 6, legs = 7, feet = 8,
    ring1 = 11, ring2 = 12, trinket1 = 13, trinket2 = 14,
    mainhand = 16, offhand = 17, relic = 18
}
Scoring.SLOT_TO_INVSLOT = SLOT_TO_INVSLOT
Scoring.EQUIPLOC_TO_SLOTS = EQUIPLOC_TO_SLOTS

-- Caches
local parsedItemCache = {}
local evalCache = {}
local weightCache = {}
local planCache = {}
local plansByPlace = {} -- a plan for each place and kind of creature: planCache is the one for now
local ownedBestBySet = {} -- [setIdx][slotKey] = { score, itemID, link, source }
local ownedBestDirty = true
local bankIsOpen = false

function Scoring:SetBankOpen(isOpen)
    if bankIsOpen and not isOpen then self:RememberBank(true) end
    bankIsOpen = isOpen and true or false
    self:InvalidateCaches()
end

function Scoring:IsBankOpen()
    return bankIsOpen
end

function Scoring:InvalidateCaches()
    wipe(evalCache)
    wipe(weightCache)
    wipe(plansByPlace)
    planCache = {}
    self:ReadConditions()
    ownedBestDirty = true
    if bankIsOpen then self:RememberBank() end
    if WoWSimLab.Overlays and WoWSimLab.Overlays.RequestRefresh then
        WoWSimLab.Overlays:RequestRefresh()
    end
end

-- Get character key for per-character SavedVariables
local function GetCharKey()
    local name = UnitName("player") or "Unknown"
    local realm = GetRealmName() or "Realm"
    return name .. "-" .. realm
end

function Scoring:GetDB()
    WoWSimLabDB = WoWSimLabDB or {}
    WoWSimLabDB.triageConfig = WoWSimLabDB.triageConfig or {}
    local cfg = WoWSimLabDB.triageConfig
    local defaults = (WoWSimLab_Data and WoWSimLab_Data.triageDefaults) or {}
    for k, v in pairs(defaults) do
        if cfg[k] == nil then cfg[k] = v end
    end
    if cfg.lookaheadLevels == nil then
        cfg.lookaheadLevels = (WoWSimLab_Data and WoWSimLab_Data.lookaheadLevels) or 5
    end
    if cfg.showBagIcons == nil then cfg.showBagIcons = true end
    if cfg.showTooltip == nil then cfg.showTooltip = true end
    if cfg.showQuestIcons == nil then cfg.showQuestIcons = true end
    if cfg.showLootIcons == nil then cfg.showLootIcons = true end
    cfg.goal, cfg.goalVs, cfg.goalPrio = cfg.goal or "auto", cfg.goalVs or "anyone", cfg.goalPrio or "balanced"
    return cfg
end

-- One more set for everybody: all the Spirit you own, for health and mana between fights. It never changes
-- what counts as an upgrade for your specs.
local SPIRIT = { id = "spirit", name = "Sim: Spirit", short = "Spirit", specKey = "spirit", weaponSetup = "auto", utility = true,
    icon = "Interface\\Icons\\Spell_Holy_DivineSpirit", weightOverrides = { Spi = 1 },
    note = "All your Spirit, for health and mana between fights" }
local withSpirit = setmetatable({}, { __mode = "k" })
function Scoring:GetFourSets()
    local sets, hash = self:GetSpecSets()
    if not withSpirit[sets] or #withSpirit[sets] ~= #sets + 1 then
        local list = {}
        for i, set in ipairs(sets) do list[i] = set end
        list[#list + 1] = SPIRIT
        withSpirit[sets] = list
    end
    return withSpirit[sets], hash
end

function Scoring:GetSpecSets()
    local _, classFile = UnitClass("player")
    classFile = (classFile or "SHAMAN"):upper()

    -- 1. Check live site-synced profile (SimProfile.lua or /simimport in WoWSimLabDB)
    WoWSimLabDB = WoWSimLabDB or {}
    local charKey = GetCharKey()
    local imported = WoWSimLabDB.importedProfiles and WoWSimLabDB.importedProfiles[charKey]
    if imported and imported.sets and #imported.sets > 0 then
        return imported.sets, imported.syncHash or (WoWSimLab_Data and WoWSimLab_Data.syncHash) or "custom"
    end
    if WoWSimLab_SyncedProfile and WoWSimLab_SyncedProfile.sets and #WoWSimLab_SyncedProfile.sets > 0 then
        if not WoWSimLab_SyncedProfile.class or WoWSimLab_SyncedProfile.class:upper() == classFile then
            return WoWSimLab_SyncedProfile.sets, WoWSimLab_SyncedProfile.syncHash or (WoWSimLab_Data and WoWSimLab_Data.syncHash) or "synced"
        end
    end

    -- 2. Default 4 sets from SimData.lua (identical to scoring_config.json)
    local byClass = WoWSimLab_Data and WoWSimLab_Data.defaultFourSets
    local sets = (byClass and byClass[classFile]) or (byClass and byClass["SHAMAN"]) or {}
    return sets, (WoWSimLab_Data and WoWSimLab_Data.syncHash) or "local"
end

function Scoring:GetActiveSetIndex()
    WoWSimLabDB = WoWSimLabDB or {}
    WoWSimLabDB.activeSetByChar = WoWSimLabDB.activeSetByChar or {}
    local idx = WoWSimLabDB.activeSetByChar[GetCharKey()] or 1
    local sets = self:GetFourSets()
    if idx < 1 or idx > #sets or sets[idx].utility then idx = 1 end
    return idx
end

function Scoring:SetActiveSetIndex(idx)
    local set = self:GetFourSets()[idx]
    if set and set.utility then return end -- your main spec stays what it was
    WoWSimLabDB = WoWSimLabDB or {}
    WoWSimLabDB.activeSetByChar = WoWSimLabDB.activeSetByChar or {}
    if WoWSimLabDB.activeSetByChar[GetCharKey()] == idx then return end
    WoWSimLabDB.activeSetByChar[GetCharKey()] = idx
    self:InvalidateCaches()
    if WoWSimLab.Overlays then WoWSimLab.Overlays:SpecChanged() end
end

local function PlayerClass()
    local _, classFile = UnitClass("player")
    return (classFile or "SHAMAN"):upper()
end

-- =========================================================================
-- What the gear is for, as "Gear for" on the site (gearGoal and goalWeights in index.html)
-- =========================================================================
Scoring.GOALS = { { "auto", "Automatic", "raids at level 60, the open world below" }, { "world", "World" }, { "dungeon", "Dungeon bosses" }, { "packs", "Dungeon groups" }, { "raid", "Raid" }, { "pvp", "PvP" } }
Scoring.GOAL_VS = { { "anyone", "Anyone" }, { "melee", "Melee and hunters" }, { "casters", "Casters" } }
Scoring.GOAL_PRIO = { { "damage", "Kill fast" }, { "balanced", "Balanced" }, { "survive", "Stay alive, carry the flag" } }

-- { kind = "world" | "dungeon" | "raid" | "pvp", fight, vs, prio, own = chosen }. A set can have its own kind, such as "Sim: PvP"
function Scoring:GetGoal(setDef, level)
    local cfg = self:GetDB()
    local kind = setDef and setDef.goal or cfg.goal
    local own = kind ~= "auto"
    if not own then kind = (level or UnitLevel("player") or 1) >= 60 and "raid" or "world" end
    local packs = kind == "packs"
    return { kind = packs and "dungeon" or kind, fight = packs and "packs" or "boss", vs = cfg.goalVs, prio = cfg.goalPrio, own = own }
end

-- "PvP, balanced"
function Scoring:GoalText(setDef, level)
    local g = self:GetGoal(setDef, level)
    if g.kind == "pvp" then
        return "PvP, " .. ({ damage = "kill fast", balanced = "balanced", survive = "stay alive" })[g.prio] .. (({ melee = ", against melee", casters = ", against casters" })[g.vs] or "")
    end
    return ({ world = "World", raid = "Raid" })[g.kind] or (g.fight == "packs" and "Dungeon groups" or "Dungeon bosses")
end

function Scoring:GoalChanged()
    local cfg = self:GetDB()
    -- A dungeon that was chosen as the place does not fit raids, PvP or the open world
    local z = WoWSimLab_Data and WoWSimLab_Data.zones and WoWSimLab_Data.zones[cfg.zone]
    local kinds = { dungeon = 1, packs = 1, raid = 2 }
    if z and cfg.goal ~= "auto" and ((z.kind or 0) == 1 or z.kind == 2 or kinds[cfg.goal]) and z.kind ~= kinds[cfg.goal] then cfg.zone = "auto" end
    self:InvalidateCaches()
    if WoWSimLab.Planner and WoWSimLab.Planner.Refresh then WoWSimLab.Planner:Refresh() end
    if WoWSimLab.SetBar then WoWSimLab.SetBar:Refresh() end
end

-- key: goal, goalVs, goalPrio, zone or enemy
function Scoring:SetGoal(key, value)
    self:GetDB()[key] = value
    self:GoalChanged()
end

-- /simgoal pvp casters survive, /simgoal dungeon packs, /simgoal auto
function Scoring:GoalCommand(text)
    local cfg, unknown, words = self:GetDB(), nil, { bosses = "dungeon", boss = "dungeon", groups = "packs", alive = "survive", kill = "damage" }
    local changed
    for word in (text or ""):lower():gmatch("%a+") do
        word = words[word] or word
        local key
        for k, list in pairs({ goal = self.GOALS, goalVs = self.GOAL_VS, goalPrio = self.GOAL_PRIO }) do
            for _, v in ipairs(list) do if v[1] == word then key = k end end
        end
        if key then cfg[key] = word; changed = true else unknown = word end
    end
    if changed then self:GoalChanged() end
    if unknown then print("|cffe74c3c[WoWSimLab]|r Unknown: " .. unknown .. ". Use auto, world, dungeon, packs, raid or pvp; for PvP also anyone, melee, casters and damage, balanced, survive.") end
    self:ChooseConditions("zone", "") -- says what counts now
end

local function GoalWeights(out, spec, level, goal)
    local G = WoWSimLab_Data and WoWSimLab_Data.goals
    local row = G and G.values[PlayerClass():lower() .. "_" .. (G.sameAs[spec] or spec)]
    if not row or goal.kind == "raid" or (goal.kind ~= "pvp" and level < 60) then return end
    local function at(list)
        if level <= G.levels[1] then return list[1] end
        local k = 1
        for i = 2, #G.levels - 1 do if G.levels[i] <= level then k = i end end
        return list[k] + (list[k + 1] - list[k]) * math.min(1, (level - G.levels[k]) / (G.levels[k + 1] - G.levels[k]))
    end
    if goal.kind == "dungeon" then out.Int, out.Spi, out.MP5 = row.dungeon[1], row.dungeon[2], row.dungeon[3]
    else out.Int, out.Spi, out.MP5 = at(row.int), row.short[1], row.short[2] end
    if goal.kind == "pvp" then
        local life, physical = at(row.power) * G.life[goal.prio], G.physical[goal.vs]
        out.Sta = life * 10 / at(row.hp)
        out.HP = life / at(row.hp)
        out.Armor = life * physical / (at(row.armor) + 400 + 85 * level)
        out.BonusArmor = out.Armor
        out.Dodge = life * physical * 0.01
        out.Parry = out.Dodge
        out.Def = life * physical * 0.0014
    end
end

-- =========================================================================
-- Bonuses that only count in some places or against some creatures
-- =========================================================================
local conditions = { mob = "none", areas = {} }
local namedZones

-- The zones by the names the game shows, in its own language. A dungeon and the land around it can share a name.
local function ZoneByName(name, inside)
    if not name or name == "" then return nil end
    if not namedZones then
        namedZones = {}
        for id, z in pairs(WoWSimLab_Data and WoWSimLab_Data.zones or {}) do
            local own = C_Map and C_Map.GetAreaInfo and C_Map.GetAreaInfo(id) or z.name
            for _, n in ipairs({ own, z.name }) do
                namedZones[n] = namedZones[n] or {}
                namedZones[n][(z.kind or 0) > 0 and "inside" or "outside"] = z
            end
        end
    end
    local found = namedZones[name]
    return found and (found[inside and "inside" or "outside"] or found.inside or found.outside)
end

-- Where the character is and what lives there, or what the player chose: /simsets zone, /simsets enemy
function Scoring:ReadConditions()
    local cfg, data = self:GetDB(), WoWSimLab_Data or {}
    local areas, mob, names = {}, "none", {}
    local function use(z)
        if not z then return end
        for _, a in ipairs(z.areas) do areas[a] = true end
        mob = z.mob or mob
        table.insert(names, z.name)
    end
    local zone = cfg.zone or "auto"
    if zone == "auto" then
        local inside = IsInInstance and IsInInstance() and true or false
        use(ZoneByName(GetRealZoneText and GetRealZoneText(), inside))
        -- A place inside a zone counts as its own kind of terrain too
        local sub = ZoneByName(GetSubZoneText and GetSubZoneText(), inside)
        if sub and sub.name ~= names[1] then use(sub) end
    elseif data.areaNames and data.areaNames[zone] then
        areas[zone] = true
        table.insert(names, data.areaNames[zone])
    elseif data.zones then
        use(data.zones[zone])
    end
    if (cfg.enemy or "auto") ~= "auto" then mob = cfg.enemy end
    conditions = { mob = mob, areas = areas, name = table.concat(names, ", ") }
    return conditions
end

local function ConditionKey(c)
    local list = {}
    for a in pairs(c.areas) do table.insert(list, a) end
    table.sort(list)
    return c.mob .. ":" .. table.concat(list, ",")
end

-- After entering another zone: only score again when it makes a difference
function Scoring:PlaceChanged()
    local before = ConditionKey(conditions)
    if ConditionKey(self:ReadConditions()) ~= before then self:InvalidateCaches() end
end

function Scoring:GetConditions() return conditions end
function Scoring:GetConditionKey() return ConditionKey(conditions) end

local function Holds(x, w)
    if x.mobs then
        if w and w._pvp then return false end -- players are no beasts
        for _, m in ipairs(x.mobs) do if m == conditions.mob then return true end end
        return false
    end
    return conditions.areas[x.area] or false
end

local function AddSituational(parsed, all, w)
    local row = WoWSimLab_Data and WoWSimLab_Data.situational and WoWSimLab_Data.situational[parsed.id]
    for _, x in ipairs(row and row.when or {}) do
        if Holds(x, w) then
            all = all or {}
            for k, v in pairs(x.stats) do all[k] = (all[k] or 0) + v end
        end
    end
    return all
end

local STAT_NAMES = { AP = "Attack Power", SP = "Spell Power", SpellDmg = "Spell Damage", SpellPen = "Spell Piercing", Str = "Strength", Agi = "Agility", Sta = "Stamina", Int = "Intellect", Spi = "Spirit" }
local PERCENT = { Crit = true, Hit = true, Haste = true, Dodge = true, Parry = true, Block = true }

-- { text = "+36 Attack Power against beasts", on = true } for each such bonus of an item
function Scoring:GetSituationalLines(itemID)
    local data, lines = WoWSimLab_Data or {}, {}
    for _, x in ipairs(data.situational and data.situational[itemID] and data.situational[itemID].when or {}) do
        local parts, where = {}, {}
        for k, v in pairs(x.stats) do table.insert(parts, "+" .. v .. (PERCENT[k] and "% " or " ") .. (STAT_NAMES[k] or k)) end
        table.sort(parts)
        for _, m in ipairs(x.mobs or {}) do table.insert(where, data.creatureNames[m] or m) end
        local place = x.mobs and ("against " .. table.concat(where, " and "))
            or (((x.area == "day" or x.area == "night") and "during " or "in ") .. (data.areaNames[x.area] or x.area))
        table.insert(lines, { text = table.concat(parts, ", ") .. " " .. place, place = place, on = Holds(x), bonus = x })
    end
    return lines
end

-- For an item that is of no use here: the first place or creature it is wanted for, as text
function Scoring:WantedElsewhere(parsed, sets, level, isOwned)
    local now, plans, wanted = conditions, planCache, nil
    for _, line in ipairs(self:GetSituationalLines(parsed.id)) do
        if not wanted and not line.on then
            local x = line.bonus
            conditions = { mob = x.mobs and x.mobs[1] or "none", areas = x.area and { [x.area] = true } or {} }
            local key = ConditionKey(conditions)
            plansByPlace[key] = plansByPlace[key] or {}
            planCache = plansByPlace[key]
            for setIdx, setDef in ipairs(sets) do
                local score, ok = self:ScoreParsedForSet(parsed, setDef, level)
                if not wanted and ok and score > 0 then
                    local delta, baseline, inPlan = self:GetSetGain(parsed, setIdx, setDef, level, isOwned)
                    if inPlan or (delta > 0.05 and (baseline <= 0 or delta / baseline * 100 >= (WoWSimLab_Data.upgradeThresholdPct or 0.5))) then
                        wanted = { place = line.place, set = setDef }
                    end
                end
            end
        end
    end
    conditions, planCache = now, plans
    return wanted
end

-- /simsets zone <name|auto|none> and /simsets enemy <kind|auto|none>
function Scoring:ChooseConditions(what, choice)
    local cfg, data = self:GetDB(), WoWSimLab_Data or {}
    choice = (choice or ""):lower():match("^%s*(.-)%s*$")
    local found
    if choice == "auto" or choice == "none" then
        found = choice
    elseif choice ~= "" and what == "zone" then
        if data.areaNames[choice] and choice ~= "day" and choice ~= "night" then found = choice end
        local best
        for id, z in pairs(data.zones or {}) do
            local at = not found and z.name:lower():find(choice, 1, true)
            -- The closest name wins, and a dungeon before the land around it
            local rank = at and (#z.name * 10 - ((z.kind or 0) > 0 and 5 or 0))
            if rank and (not best or rank < best.rank or (rank == best.rank and id < best.id)) then best = { id = id, rank = rank } end
        end
        found = found or (best and best.id)
    elseif choice ~= "" then
        for m, plural in pairs(data.creatureNames or {}) do if choice == m or choice == plural then found = m end end
    end
    if found then
        cfg[what] = found
        self:InvalidateCaches()
    elseif choice ~= "" then
        print("|cffe74c3c[WoWSimLab]|r Unknown " .. what .. ": " .. choice)
    end
    local list = {}
    for a in pairs(conditions.areas) do table.insert(list, data.areaNames[a] or a) end
    table.sort(list)
    print("|cff2ecc71[WoWSimLab]|r Gear is scored for: |cffffd100" .. self:GoalText() .. "|r. Place: |cffffd100" .. ((conditions.name or "") ~= "" and conditions.name or "no zone") .. "|r"
        .. (#list > 0 and (" (" .. table.concat(list, ", ") .. ")") or "")
        .. (conditions.mob ~= "none" and (", fighting |cffffd100" .. data.creatureNames[conditions.mob] .. "|r") or ""))
end

-- "balanced", "threat" or "survival": what Protection and Bear sets are weighed for
function Scoring:GetTankPriority(setDef)
    local goal = self:GetGoal(setDef)
    if goal.kind == "pvp" then return goal.prio == "damage" and "threat" or "survival" end
    return (setDef and setDef.tankPriority) or self:GetDB().tankPriority or "balanced"
end

-- Stat weights of a set at a level. setup: "twohand" or "shield" to score weapons for that setup, else the set's own
function Scoring:GetWeightsForSet(setDef, levelOverride, setup)
    if not setDef then return {} end
    if setDef.customWeights then return setDef.customWeights end
    local lvl = levelOverride or UnitLevel("player") or 1
    setup = setup or setDef.weaponSetup or "auto"
    local priority = self:GetTankPriority(setDef)
    local goal = self:GetGoal(setDef, lvl)
    local key = table.concat({ tostring(setDef), lvl, setup, priority, goal.kind, goal.vs, goal.prio }, "|")
    if weightCache[key] then return weightCache[key] end

    local data = WoWSimLab_Data or {}
    local base
    local specKey = (setDef.specKey == "SHAMAN_TANK_CUSTOM") and "tank" or (setDef.specKey or "")
    local spec = data.weights and data.weights[PlayerClass()] and data.weights[PlayerClass()][specKey]
    local brackets = spec and ((spec.priorities and spec.priorities[priority]) or (setup == "shield" and spec.shield) or spec.auto)
    for _, b in ipairs(brackets or {}) do
        base = b.w
        if lvl <= (b.upTo or 60) then break end
    end
    local out = {}
    for k, v in pairs(base or {}) do out[k] = v end
    if base then GoalWeights(out, specKey, lvl, goal) end
    out._pvp = goal.kind == "pvp" or nil
    -- Per-set changes
    for k, v in pairs(setDef.weightOverrides or {}) do out[k] = v end
    weightCache[key] = out
    return out
end

-- Check player's known professions (for Enchanting DE + profession-locked items)
function Scoring:GetPlayerProfessions()
    local profs = {}
    for _, p in ipairs(WoWSimLab.Character:Professions()) do
        if p.skill > 0 then profs[p.id] = p.skill end
    end
    return profs
end

-- Parse live item stats from GetItemStats + hidden tooltip scan
-- One item whatever the link says besides: item, enchant, gems and random stats. The level in a link changes with yours.
function Scoring.ItemKey(link)
    local fields, n = {}, 0
    for v in ((link or ""):match("item:([%-%d:]+)") or ""):gmatch("([^:]*):?") do
        n = n + 1
        if n > 7 then break end
        fields[n] = (v == "" or v == "0") and "" or v
    end
    return (table.concat(fields, ":"):gsub(":+$", ""))
end

function Scoring:ParseItem(itemLink)
    if not itemLink or type(itemLink) ~= "string" then return nil end
    if parsedItemCache[itemLink] then return parsedItemCache[itemLink] end

    local itemID = tonumber(itemLink:match("item:(%d+)"))
    if not itemID then return nil end

    local name, _, quality, ilvl, reqLvl, itemType, itemSubType, _, equipLoc, icon, sellPrice, classID, subclassID, bindType = GetItemInfoCompat(itemLink)
    if not name or not equipLoc or equipLoc == "" or equipLoc == "INVTYPE_NON_EQUIP_IGNORE" then
        return nil
    end

    local slots = EQUIPLOC_TO_SLOTS[equipLoc]
    if not slots then return nil end

    local stats = {}
    local rawStats = GetItemStatsCompat and GetItemStatsCompat(itemLink)
    if rawStats then
        stats.Str = (rawStats["ITEM_MOD_STRENGTH_SHORT"] or 0)
        stats.Agi = (rawStats["ITEM_MOD_AGILITY_SHORT"] or 0)
        stats.Sta = (rawStats["ITEM_MOD_STAMINA_SHORT"] or 0)
        stats.Int = (rawStats["ITEM_MOD_INTELLECT_SHORT"] or 0)
        stats.Spi = (rawStats["ITEM_MOD_SPIRIT_SHORT"] or 0)
        stats.Armor = (rawStats["RESISTANCE0_NAME"] or 0)
        stats.AP = (rawStats["ITEM_MOD_ATTACK_POWER_SHORT"] or 0)
        stats.RAP = (rawStats["ITEM_MOD_RANGED_ATTACK_POWER_SHORT"] or 0)
        stats.FeralAP = (rawStats["ITEM_MOD_FERAL_ATTACK_POWER_SHORT"] or 0)
        stats.SP = (rawStats["ITEM_MOD_SPELL_POWER_SHORT"] or 0)
        stats.SpellDmg = (rawStats["ITEM_MOD_SPELL_DAMAGE_DONE_SHORT"] or 0)
        stats.Healing = (rawStats["ITEM_MOD_SPELL_HEALING_DONE_SHORT"] or 0)
        stats.MP5 = (rawStats["ITEM_MOD_POWER_REGEN0_SHORT"] or rawStats["ITEM_MOD_MANA_REGENERATION_SHORT"] or 0)
        stats.HP5 = (rawStats["ITEM_MOD_HEALTH_REGEN_SHORT"] or 0)
        stats.Def = (rawStats["ITEM_MOD_DEFENSE_SKILL_RATING_SHORT"] or 0)
        stats.Dodge = (rawStats["ITEM_MOD_DODGE_RATING_SHORT"] or 0)
        stats.Parry = (rawStats["ITEM_MOD_PARRY_RATING_SHORT"] or 0)
        stats.Block = (rawStats["ITEM_MOD_BLOCK_RATING_SHORT"] or 0)
        stats.BlockValue = (rawStats["ITEM_MOD_BLOCK_VALUE_SHORT"] or 0)
        stats.Crit = (rawStats["ITEM_MOD_CRIT_RATING_SHORT"] or 0) + (rawStats["ITEM_MOD_CRIT_SPELL_RATING_SHORT"] or 0) + (rawStats["ITEM_MOD_CRIT_MELEE_RATING_SHORT"] or 0)
        stats.Hit = (rawStats["ITEM_MOD_HIT_RATING_SHORT"] or 0) + (rawStats["ITEM_MOD_HIT_SPELL_RATING_SHORT"] or 0) + (rawStats["ITEM_MOD_HIT_MELEE_RATING_SHORT"] or 0)
        stats.Haste = (rawStats["ITEM_MOD_HASTE_RATING_SHORT"] or 0)
        stats.Exp = (rawStats["ITEM_MOD_EXPERTISE_RATING_SHORT"] or 0)
        stats.dps = (rawStats["ITEM_MOD_DAMAGE_PER_SECOND_SHORT"] or 0)
        stats.SpellPen = (rawStats["ITEM_MOD_SPELL_PENETRATION_SHORT"] or 0)
        stats.RangedHit = (rawStats["ITEM_MOD_HIT_RANGED_RATING_SHORT"] or 0)
    end

    -- Tooltip scan for exact DPS, Speed, school SP, % stats, BoP/BoE, and required profession
    -- The kinds of binding that never allow a sale: picked up, quest, and the ones to an account
    local isBoP, isBoE, reqProf = bindType == 1 or bindType == 4 or bindType == 7 or bindType == 8 or bindType == 9, bindType == 2, nil
    local isUnique, uniqueGroup, onlyClasses = false, nil, nil
    local percent = {}
    local speed = 0
    local dpsFromTip = 0
    scanTip:ClearLines()
    scanTip:SetHyperlink(itemLink)
    local numLines = scanTip:NumLines() or 0
    for i = 1, numLines do
        local left = _G["WoWSimLabScanTooltipTextLeft" .. i]
        local right = _G["WoWSimLabScanTooltipTextRight" .. i]
        local ltxt = left and left:GetText() or ""
        local rtxt = right and right:GetText() or ""

        if ltxt == ITEM_BIND_ON_PICKUP or ltxt == ITEM_SOULBOUND then isBoP = true end
        if ltxt == ITEM_BIND_ON_EQUIP then isBoE = true end
        if ltxt:match("^Unique%-Equipped") then
            isUnique = true
            uniqueGroup = ltxt:match("^Unique%-Equipped: (.-) %(%d+%)") or uniqueGroup
        end
        onlyClasses = ltxt:match("^Classes: (.+)$") or onlyClasses
        local pen = ltxt:match("pierce (%d+) Magical Resistance") or ltxt:match("magical resistances of your spell targets by (%d+)")
        if pen then stats.SpellPen = math.max(stats.SpellPen or 0, tonumber(pen) or 0) end
        local weaponDamage = ltxt:match("^%+(%d+) Weapon Damage$")
        if weaponDamage then stats.WeaponDmg = tonumber(weaponDamage) end

        local sp = rtxt:match("Speed%s+([%d%.]+)") or ltxt:match("Speed%s+([%d%.]+)")
        if sp then speed = tonumber(sp) or speed end

        local d = ltxt:match("%(([%d%.]+)%s+damage per second%)")
        if d then dpsFromTip = tonumber(d) or dpsFromTip end

        local armorTxt = ltxt:match("^(%d+)%s+Armor$")
        if armorTxt and (stats.Armor or 0) == 0 then stats.Armor = tonumber(armorTxt) or 0 end

        -- School-specific SP & combined SP/Healing lines (Classic/Forever tooltip wording)
        -- IMPORTANT: Never double-count SP and SpellDmg!
        -- Combined "+X damage and healing" -> SP = X (SpellDmg = 0, Healing = 0)
        -- Split "+H healing and +D damage" -> SpellDmg = D, Healing = H (SP = 0)
        local allSp = ltxt:match("damage and healing done by magical spells and effects by up to (%d+)")
        if allSp then
            local v = tonumber(allSp) or 0
            stats.SP = math.max(stats.SP or 0, v)
            stats.SpellDmg = 0
            stats.Healing = 0
        end
        local healOnly, dmgPart = ltxt:match("healing done by up to (%d+) and damage done by up to (%d+)")
        if healOnly and dmgPart then
            stats.SP = 0
            stats.Healing = math.max(stats.Healing or 0, tonumber(healOnly) or 0)
            stats.SpellDmg = math.max(stats.SpellDmg or 0, tonumber(dmgPart) or 0)
        end
        local pureHeal = ltxt:match("^%+(%d+) Spell Healing$")
        if pureHeal then
            stats.SP = 0
            stats.Healing = math.max(stats.Healing or 0, tonumber(pureHeal) or 0)
        end
        local pureDmg = ltxt:match("^%+(%d+) Spell Damage$")
        if pureDmg then
            stats.SP = 0
            stats.SpellDmg = math.max(stats.SpellDmg or 0, tonumber(pureDmg) or 0)
        end
        local shad = ltxt:match("Shadow spells and effects by up to (%d+)")
        if shad then stats.ShadowSP = math.max(stats.ShadowSP or 0, tonumber(shad) or 0) end
        local fir = ltxt:match("Fire spells and effects by up to (%d+)")
        if fir then stats.FireSP = math.max(stats.FireSP or 0, tonumber(fir) or 0) end
        local fro = ltxt:match("Frost spells and effects by up to (%d+)")
        if fro then stats.FrostSP = math.max(stats.FrostSP or 0, tonumber(fro) or 0) end
        local nat = ltxt:match("Nature spells and effects by up to (%d+)")
        if nat then stats.NatureSP = math.max(stats.NatureSP or 0, tonumber(nat) or 0) end
        local arc = ltxt:match("Arcane spells and effects by up to (%d+)")
        if arc then stats.ArcaneSP = math.max(stats.ArcaneSP or 0, tonumber(arc) or 0) end
        local hol = ltxt:match("Holy spells and effects by up to (%d+)")
        if hol then stats.HolySP = math.max(stats.HolySP or 0, tonumber(hol) or 0) end

        local critPct = ltxt:match("critical strike.- by ([%d%.]+)%%") or ltxt:match("^%+([%d%.]+)%% Critical Strike")
        if critPct then percent.Crit = math.max(percent.Crit or 0, tonumber(critPct) or 0) end
        local hitPct = ltxt:match("chance to hit.- by ([%d%.]+)%%") or ltxt:match("^%+([%d%.]+)%% Hit")
        if hitPct then percent.Hit = math.max(percent.Hit or 0, tonumber(hitPct) or 0) end
        local hastePct = ltxt:match("attack speed and casting speed by ([%d%.]+)%%") or ltxt:match("^%+([%d%.]+)%% Haste")
        if hastePct then percent.Haste = math.max(percent.Haste or 0, tonumber(hastePct) or 0) end
        local dodgePct = ltxt:match("chance to dodge.- by ([%d%.]+)%%") or ltxt:match("^%+([%d%.]+)%% Dodge")
        if dodgePct then percent.Dodge = math.max(percent.Dodge or 0, tonumber(dodgePct) or 0) end
        local parryPct = ltxt:match("chance to parry.- by ([%d%.]+)%%") or ltxt:match("^%+([%d%.]+)%% Parry")
        if parryPct then percent.Parry = math.max(percent.Parry or 0, tonumber(parryPct) or 0) end
        local blockPct = ltxt:match("chance to block.- by ([%d%.]+)%%") or ltxt:match("^%+([%d%.]+)%% Block")
        if blockPct then percent.Block = math.max(percent.Block or 0, tonumber(blockPct) or 0) end
        local mp5 = ltxt:match("Restores (%d+) mana per 5 sec") or ltxt:match("Restores %+ ?(%d+) mana per 5 sec")
            or ltxt:match("^%+(%d+) [Mm]ana .-5 [Ss]ec") or ltxt:match("^%+(%d+) Mana Regen")
        if mp5 then stats.MP5 = math.max(stats.MP5 or 0, tonumber(mp5) or 0) end
        local ap = ltxt:match("%+ ?(%d+) Attack Power")
        if ap then stats.AP = math.max(stats.AP or 0, tonumber(ap) or 0) end

        local rp = ltxt:match("^Requires ([A-Za-z ]+) %((%d+)%)")
        if rp then reqProf = rp:lower():gsub("%s+$", "") end
    end

    if dpsFromTip > 0 then stats.dps = dpsFromTip end

    -- "+36 Attack Power against Beasts" is not attack power everywhere: AddSituational counts it where it applies
    local special = WoWSimLab_Data and WoWSimLab_Data.situational and WoWSimLab_Data.situational[itemID]
    if special then
        for k, v in pairs(special.base) do
            stats[k] = v
            if percent[k] then percent[k] = v end
        end
    end

    -- Prevent GetItemStats from double-counting SP alongside SpellDmg/Healing
    if (stats.Healing or 0) > 0 or (stats.SpellDmg or 0) > 0 then
        if (stats.Healing or 0) == (stats.SpellDmg or 0) and (stats.Healing or 0) > 0 then
            stats.SP = math.max(stats.SP or 0, stats.SpellDmg)
            stats.SpellDmg = 0
            stats.Healing = 0
        else
            stats.SP = 0
        end
    end

    -- Ratings instead of percentages
    if (stats.Crit or 0) >= 5 then stats.Crit = stats.Crit / 14.0 end
    if (stats.Hit or 0) >= 3 then stats.Hit = stats.Hit / 10.0 end
    if (stats.Haste or 0) >= 5 then stats.Haste = stats.Haste / 10.0 end
    if (stats.Dodge or 0) >= 4 then stats.Dodge = stats.Dodge / 12.0 end
    if (stats.Parry or 0) >= 5 then stats.Parry = stats.Parry / 15.0 end
    if (stats.Block or 0) >= 4 then stats.Block = stats.Block / 5.0 end
    for k, v in pairs(percent) do stats[k] = v end -- a percentage in the tooltip needs no conversion

    local setId = WoWSimLab_Data and WoWSimLab_Data.itemSets and WoWSimLab_Data.itemSets[itemID]
    -- The game writes some stats in words that are not known here, and the item would score too low. What the site lists
    -- counts, as in the gear planner; the reading above is for items it does not have
    local known = WoWSimLab.Catalog and WoWSimLab.Catalog:Known(itemID, name, slots)
    if known then
        stats, speed = {}, known.speed
        for k, v in pairs(known.stats) do stats[k] = v end
        setId = known.setId or setId
    end

    local parsed = {
        id = itemID,
        link = itemLink,
        name = name,
        quality = quality or 1,
        ilvl = ilvl or 0,
        reqLvl = reqLvl or 0,
        itemType = itemType or "",
        itemSubType = itemSubType or "",
        equipLoc = equipLoc,
        slots = slots,
        icon = icon,
        sellPrice = sellPrice or 0,
        isBoP = isBoP,
        isBoE = isBoE,
        is2H = (equipLoc == "INVTYPE_2HWEAPON"),
        isShield = (equipLoc == "INVTYPE_SHIELD"),
        speed = speed,
        reqProf = reqProf,
        classID = classID,
        subclassID = subclassID,
        key = Scoring.ItemKey(itemLink),
        isUnique = isUnique,
        uniqueGroup = uniqueGroup,
        onlyClasses = onlyClasses,
        setId = setId,
        stats = stats,
    }
    parsedItemCache[itemLink] = parsed
    return parsed
end

-- Casters and healers may wear any lighter armor, the others only one kind below their own
function Scoring:IsCasterOrHealer(setDef)
    local specStr = ""
    if setDef then
        specStr = ((setDef.specKey or "") .. " " .. (setDef.role or "") .. " " .. (setDef.label or "") .. " " .. (setDef.name or "")):lower()
    end
    return (
        specStr:find("elem") or specStr:find("resto") or specStr:find("heal") or
        specStr:find("balance") or specStr:find("holy") or specStr:find("caster") or
        specStr:find("disc") or specStr:find("shadow") or specStr:find("arcane") or
        specStr:find("fire") or specStr:find("frost") or specStr:find("affliction") or
        specStr:find("demonology") or specStr:find("destruction")
    ) and true or false
end

-- Check class armor / shield / profession eligibility (matches index.html)
function Scoring:CheckEligibility(parsed, levelOverride, setDef)
    if not parsed then return false, "Not gear" end
    local _, classFile = UnitClass("player")
    classFile = (classFile or "SHAMAN"):upper()
    local lvl = levelOverride or UnitLevel("player") or 1
    local cfg = self:GetDB()

    local isCasterOrHealer = self:IsCasterOrHealer(setDef)

    local rules = WoWSimLab_Data and WoWSimLab_Data.classArmorRules and WoWSimLab_Data.classArmorRules[classFile]
    if rules then
        if parsed.isShield and not rules.canShield then
            return false, "Cannot use Shields"
        end
        if ARMOR_SLOTS[parsed.equipLoc] and ARMOR_RANK[parsed.itemSubType] then
            local maxArmor = (lvl >= 40) and rules.over40 or rules.under40
            local maxRank = ARMOR_RANK[maxArmor] or 1
            local itemRank = ARMOR_RANK[parsed.itemSubType] or 1
            if itemRank > maxRank then
                return false, "Cannot wear " .. parsed.itemSubType
            end
            if cfg.primaryArmorOnly and not isCasterOrHealer and not (setDef and setDef.utility) then
                -- Allow 1 armor tier down for Mail/Plate melee/tanks, while Caster & Healer sets allow Cloth freely
                local minRank = (maxRank >= 3) and (maxRank - 1) or maxRank
                if itemRank < minRank then
                    return false, "Lower armor (" .. parsed.itemSubType .. ")"
                end
            end
        end
    end

    -- Weapon types the class can use at all, and weapons in the off hand
    local usable = WoWSimLab_Data and WoWSimLab_Data.weapons and WoWSimLab_Data.weapons[classFile]
    if parsed.classID == 2 and usable and parsed.subclassID and parsed.subclassID ~= 14 then
        local found = false
        for _, sub in ipairs(usable) do if sub == parsed.subclassID and sub ~= 20 then found = true end end
        if not found then return false, "Cannot use " .. (parsed.itemSubType or "this weapon") end
    end
    if parsed.equipLoc == "INVTYPE_WEAPONOFFHAND" and not self:CanDualWield(lvl) then
        return false, "Cannot dual wield"
    end
    if parsed.onlyClasses then
        local localClass = UnitClass("player") or classFile
        if not parsed.onlyClasses:lower():find(localClass:lower(), 1, true) then return false, "Other class only" end
    end
    if setDef and (setDef.specKey == "protection" or setDef.specKey == "bear" or setDef.specKey == "SHAMAN_TANK_CUSTOM") then
        for _, id in ipairs(WoWSimLab_Data and WoWSimLab_Data.notForTanks or {}) do
            if id == parsed.id then return false, "Drops tank threat" end
        end
    end

    if parsed.reqProf then
        local profs = self:GetPlayerProfessions()
        if not profs[parsed.reqProf] then
            return false, "Requires " .. parsed.reqProf
        end
    end

    return true, nil
end

function Scoring:CanDualWield(level)
    local from = WoWSimLab_Data and WoWSimLab_Data.dualWield and WoWSimLab_Data.dualWield[PlayerClass()]
    return from ~= nil and (level or UnitLevel("player") or 1) >= from
end

-- Points for a table of stats. onItem: stats of an item, which Humans get a little more Spirit from
local function ScoreStats(stats, w, onItem)
    local _, race = UnitRace("player")
    local s = 0
    for k, val in pairs(stats) do
        local mult = (onItem and race == "Human" and k == "Spi" and 1.10) or 1
        if k == "WeaponDmg" then
            s = s + val * (w.dps or 0) / (w.speedRef or 2.8)
        elseif k == "SpellDmg" then
            local weight = w.SpellDmg
            if not weight then
                local healer = w.Healing and not (w.NatureSP or w.FireSP or w.FrostSP or w.ShadowSP or w.ArcaneSP or w.HolySP)
                weight = healer and 0 or (w.SP or 0)
            end
            s = s + val * weight * mult
        elseif k ~= "dps" and w[k] then
            s = s + val * w[k] * mult
        end
    end
    return s
end

local function EffectSpec(setDef)
    return (setDef.specKey == "SHAMAN_TANK_CUSTOM") and "enhancement" or (setDef.specKey or "")
end

-- What procs and on-use effects are worth, as stats at this level, or nil
local function EffectStats(parsed, setDef, level, inOffhand, w)
    local data = WoWSimLab_Data or {}
    local row = data.effects and data.effects[parsed.id]
    row = row and row[PlayerClass()] and row[PlayerClass()][EffectSpec(setDef)]
    if not row then return AddSituational(parsed, nil, w) end
    local scales = row.scale and data.effectScales and data.effectScales[row.scale]
    local scale = scales and (scales[math.max(1, math.min(#scales, level))] or 1) or 1
    if inOffhand and row.offHand then row = row.offHand end
    -- Fixed damage is worth less as the character grows: evenly down to the share left at 60
    if row.at60 then scale = scale * (1 + (row.at60 - 1) * math.max(0, math.min(1, (level - row.from) / (60 - row.from)))) end
    local out = {}
    for k, v in pairs(row) do
        if type(v) == "number" and k ~= "at60" and k ~= "from" then out[k] = v * scale end
    end
    return AddSituational(parsed, out, w)
end

-- Score of an item in one slot, before any check whether the character can wear it. Returns the score and all its stats
local function ScoreInSlot(parsed, setDef, level, slotKey, w)
    local st = parsed.stats or {}
    local s = ScoreStats(st, w, true)
    local offhandWeapon = slotKey == "offhand" and not parsed.isShield and parsed.equipLoc ~= "INVTYPE_HOLDABLE"
    local dps, sub = st.dps or 0, parsed.classID == 2 and parsed.subclassID or nil
    if dps > 0 then
        local dpsW, speedW, ref, bonus = 0, 0, 2.4, 0
        if parsed.slots[1] == "relic" then
            dpsW, speedW, ref = w.rangedDps or 0, w.rangedSpeed or 0, w.rangedSpeedRef or 2.8
        elseif offhandWeapon then
            dpsW, speedW, ref = w.ohDps or (w.dps or 0) * 0.5, w.ohSpeed or 0, w.ohSpeedRef or 2.0
            bonus = (sub == 15 and w.ohDagger) or (sub == 4 and w.ohMace) or 0
        else
            dpsW, speedW, ref = w.dps or 0, w.speed or 0, w.speedRef or (parsed.is2H and 3.3 or 2.4)
            bonus = (sub == 15 and w.dagger) or ((sub == 4 or sub == 5) and w.mace)
                or (sub == 13 and w.fist) or ((sub == 0 or sub == 1 or sub == 6) and w.axe) or 0
        end
        local speedPts = (parsed.speed or 0) > 0 and (parsed.speed - ref) * 10 * speedW or 0
        s = s + math.max(0, dps * dpsW + speedPts + bonus)
    end

    local all, hasEffect = {}, false
    for k, v in pairs(st) do all[k] = v end
    local effect = EffectStats(parsed, setDef, level, offhandWeapon, w)
    if effect then
        local pts = ScoreStats(effect, w, false)
        if pts ~= 0 then s = s + pts; hasEffect = pts > 0 end
        for k, v in pairs(effect) do all[k] = (all[k] or 0) + v end
    end
    -- Totems, Librams and Idols without a measured effect: a small score, so that a better one still wins
    if parsed.equipLoc == "INVTYPE_RELIC" and not hasEffect and not setDef.utility then
        s = s + 2 + (parsed.ilvl > 0 and parsed.ilvl or 10) * 0.08
        local kinds = {}
        for _, k in ipairs(WoWSimLab_Data and WoWSimLab_Data.relics and WoWSimLab_Data.relics[parsed.id] or {}) do kinds[k] = true end
        local spec = setDef.specKey
        local healer = spec == "restoration" or spec == "holy" or spec == "discipline"
        local tank = spec == "protection" or spec == "bear" or spec == "SHAMAN_TANK_CUSTOM"
        if healer and kinds.heal then s = s + 6
        elseif tank and kinds.tank then s = s + 8
        elseif not healer and kinds.damage then s = s + 5 end
    end
    return math.max(0, math.floor(s * 10 + 0.5) / 10), all
end

Scoring.ScoreStats, Scoring.ScoreInSlot = ScoreStats, ScoreInSlot

-- Score of one item for a set (mirrors calculateItemScore in index.html)
function Scoring:ScoreParsedForSet(parsed, setDef, levelOverride, slotKey)
    if not parsed or not setDef then return 0, false, "Invalid" end
    local ok, reason = self:CheckEligibility(parsed, levelOverride, setDef)
    if not ok then return 0, false, reason end
    if setDef.weaponSetup == "twohand" and parsed.equipLoc == "INVTYPE_SHIELD" then
        return 0, false, "2H setup"
    end
    if setDef.weaponSetup == "shield" and parsed.is2H then
        return 0, false, "Shield setup"
    end
    local lvl = levelOverride or UnitLevel("player") or 1
    local score = ScoreInSlot(parsed, setDef, lvl, slotKey or parsed.slots[1], self:GetWeightsForSet(setDef, lvl))
    return score, true, nil
end

-- =========================================================================
-- THE SET AS A WHOLE (mirrors autoEquipLevelingBiS and refineGearSet in index.html)
-- Set bonuses count, hit and mana beyond what the character can use do not.
-- =========================================================================
local SLOT_ORDER = { "mainhand", "offhand", "head", "neck", "shoulders", "back", "chest", "wrist", "hands", "waist", "legs", "feet",
    "ring1", "ring2", "trinket1", "trinket2", "relic" }
Scoring.SLOT_ORDER = SLOT_ORDER
local CASTER = { balance = true, elemental = true, shadow = true, arcane = true, fire = true, frost = true, affliction = true, demonology = true, destruction = true }
local WHITE_HIT = { fury = 0.5, assassination = 0.9, combat = 0.9, subtlety = 0.9 } -- what hit above the cap is still worth to auto attacks

-- The most hit (%) gear can add before it does nothing, after talents
function Scoring:GetHitLimit(level, specKey, setDef)
    local goal, caster = self:GetGoal(setDef, level), CASTER[specKey]
    local above = goal.kind == "raid" and 3 or goal.kind == "dungeon" and goal.fight == "boss" and 2 or 0 -- levels of the enemies above yours
    local _, race = UnitRace("player")
    local hit, someSpells = race == "Dwarf" and 1 or 0, 0
    for _, t in ipairs(WoWSimLab_Data and WoWSimLab_Data.hitTalents and WoWSimLab_Data.hitTalents[PlayerClass()] or {}) do
        local rank = WoWSimLab.Character:TalentRank(t.tab, t.index)
        if rank > 0 then
            local v = t.values[math.min(rank, #t.values)] or 0
            if t.kind == (caster and "spellHit" or "meleeHit") then hit = hit + v
            elseif caster and t.kind == "someSpells" then someSpells = math.max(someSpells, v) end
        end
    end
    return math.max(0, (caster and (above == 3 and 17 or 4 + above) or 5 + above) - hit - someSpells)
end

local function Clash(a, b)
    if a.key == b.key then return true end -- one item cannot be in two slots
    local p, q = a.entry.parsed, b.entry.parsed
    return (p.isUnique and q.isUnique and (p.id == q.id or p.name == q.name)) or (p.uniqueGroup ~= nil and p.uniqueGroup == q.uniqueGroup)
        or (p.quest ~= nil and p.quest == q.quest) -- two rewards of one quest (items from the item list only)
end

local function EntryKey(entry)
    return table.concat({ entry.location or "", tostring(entry.bag or entry.invSlot or 0), tostring(entry.slot or 0) }, ":")
end

-- Everything needed to value whole sets for one set definition at one level
function Scoring:NewPlanner(setDef, level)
    local planner = { setDef = setDef, level = level }
    local specKey = setDef.specKey or ""
    local w = self:GetWeightsForSet(setDef, level)
    local hitCap, white = self:GetHitLimit(level, specKey, setDef), WHITE_HIT[specKey] or 0
    local mana = level >= 60 and self:GetGoal(setDef, level).kind == "raid" and WoWSimLab_Data and WoWSimLab_Data.manaLimits and WoWSimLab_Data.manaLimits[specKey] or nil
    local function manaOf(st)
        return mana and ((st.MP5 or 0) + (st.Int or 0) * mana.int + (st.Spi or 0) * mana.spi) or 0
    end
    -- The limits include Blessing of Wisdom, Arcane Intellect, Divine Spirit and Mark of the Wild
    local need = mana and (mana.need + (self:GetDB().noRaidBuffs and manaOf({ MP5 = 36, Int = 47, Spi = 56 }) or 0))

    local bonusCache = {}
    local function bonusesOf(id)
        if not bonusCache[id] then
            local list = {}
            for _, b in ipairs(WoWSimLab_Data and WoWSimLab_Data.setBonuses and WoWSimLab_Data.setBonuses[id] or {}) do
                local st = {}
                for k, v in pairs(b.stats) do st[k] = v end
                for _, x in ipairs(b.versus or {}) do
                    if Holds(x, w) then for k, v in pairs(x.stats) do st[k] = (st[k] or 0) + v end end
                end
                table.insert(list, { pieces = b.pieces, score = ScoreStats(st, w, false) + (b.extra[specKey] or 0), hit = st.Hit or 0, mana = manaOf(st) })
            end
            bonusCache[id] = list
        end
        return bonusCache[id]
    end
    planner.bonusesOf = bonusesOf

    function planner.candidate(entry, slotKey, setup)
        local p = entry.parsed
        local weights = setup and Scoring:GetWeightsForSet(setDef, level, setup) or w
        local score, st = ScoreInSlot(p, setDef, level, slotKey, weights)
        return { entry = entry, key = EntryKey(entry), score = score, setId = p.setId,
            hit = (st.Hit or 0) + (specKey == "frost" and (st.SpellPen or 0) / 6 or 0), mana = manaOf(st) }
    end

    function planner.total(set)
        local score, hit, mp, worn, ids = 0, 0, 0, nil, nil
        for _, slot in ipairs(SLOT_ORDER) do
            local c = set[slot]
            if c then
                score = score + c.score; hit = hit + c.hit; mp = mp + c.mana
                if c.setId then
                    worn = worn or {}; ids = ids or {}
                    if not ids[c.entry.parsed.id] then
                        ids[c.entry.parsed.id] = true
                        worn[c.setId] = (worn[c.setId] or 0) + 1
                    end
                end
            end
        end
        for id, n in pairs(worn or {}) do
            if n > 1 then
                for _, b in ipairs(bonusesOf(id)) do
                    if n >= b.pieces then score = score + b.score; hit = hit + b.hit; mp = mp + b.mana end
                end
            end
        end
        -- A mace in each hand ignores armor only once (Hack and Slash)
        local mh, oh = set.mainhand and set.mainhand.entry.parsed, set.offhand and set.offhand.entry.parsed
        if w.maceTwice and mh and oh and mh.classID == 2 and oh.classID == 2 and mh.subclassID == 4 and oh.subclassID == 4 then score = score - w.maceTwice end
        if hit > hitCap then score = score - (hit - hitCap) * (w.Hit or 0) * (1 - white) end
        if need and mp > need then score = score - (mp - need) * (w.MP5 or 0) end
        return score
    end

    function planner.fits(set, slot, c)
        for _, other in ipairs(SLOT_ORDER) do
            if other ~= slot and set[other] and Clash(set[other], c) then return false end
        end
        return true
    end

    -- Swap items as long as the set as a whole scores better. locked: a slot to leave alone
    function planner.climb(set, pools, pairsToo, locked)
        local best = planner.total(set)
        for _ = 1, 40 do
            local gainA, slotA, gainB, slotB
            local function consider(a, sa, b, sb)
                local v = planner.total(set)
                if v > best + 0.05 then best, gainA, slotA, gainB, slotB = v, a, sa, b, sb end
            end
            for _, slot in ipairs(SLOT_ORDER) do
                if set[slot] and pools[slot] and slot ~= locked then
                    local now = set[slot]
                    for _, c in ipairs(pools[slot]) do
                        if c ~= now and planner.fits(set, slot, c) then
                            set[slot] = c; consider(c, slot); set[slot] = now
                        end
                    end
                end
            end
            if not gainA and pairsToo then
                for i, s1 in ipairs(SLOT_ORDER) do
                    local now1 = set[s1]
                    for n = 1, (now1 and pools[s1]) and math.min(10, #pools[s1]) or 0 do
                        local a = pools[s1][n]
                        if a ~= now1 and planner.fits(set, s1, a) then
                            set[s1] = a
                            for j = i + 1, #SLOT_ORDER do
                                local s2 = SLOT_ORDER[j]
                                local now2 = set[s2]
                                for m = 1, (now2 and pools[s2]) and math.min(10, #pools[s2]) or 0 do
                                    local b = pools[s2][m]
                                    if b ~= now2 and planner.fits(set, s2, b) then
                                        set[s2] = b; consider(a, s1, b, s2); set[s2] = now2
                                    end
                                end
                            end
                            set[s1] = now1
                        end
                    end
                end
            end
            if not gainA then break end
            set[slotA] = gainA
            if gainB then set[slotB] = gainB end
        end
        return best, set
    end
    return planner
end

local function CopySet(set)
    local out = {}
    for k, v in pairs(set) do out[k] = v end
    return out
end

-- The best set from the given gear: { slot = candidate }, its total score, the choices per slot and the planner
function Scoring:PlanSet(setDef, entries, level)
    local planner = self:NewPlanner(setDef, level)
    local isWarriorLike = PlayerClass() == "WARRIOR" or PlayerClass() == "PALADIN" or PlayerClass() == "SHAMAN"
    local shieldTank = isWarriorLike and (setDef.specKey == "protection" or setDef.specKey == "SHAMAN_TANK_CUSTOM")
    local canDual = self:CanDualWield(level)
    local ws = setDef.weaponSetup or "auto"
    if ws == "dualwield" and not canDual then ws = "auto" end
    local oneHandSetup = not (canDual and ws ~= "shield") and "shield" or nil

    local pools, twoHand, oneHand, offHand = {}, {}, {}, {}
    local function add(list, entry, slotKey, setup)
        local c = planner.candidate(entry, slotKey, setup)
        if c.score > 0 then table.insert(list, c) end
    end
    for _, entry in ipairs(entries) do
        local p = entry.parsed
        if (p.reqLvl or 0) <= level and self:CheckEligibility(p, level, setDef) then
            for _, slotKey in ipairs(p.slots) do
                if slotKey == "mainhand" then
                    if p.is2H then add(twoHand, entry, slotKey, "twohand") else add(oneHand, entry, slotKey, oneHandSetup) end
                elseif slotKey == "offhand" then
                    local weapon = not p.isShield and p.equipLoc ~= "INVTYPE_HOLDABLE"
                    local fine = canDual or not weapon
                    if ws == "shield" then fine = p.isShield or (not shieldTank and p.equipLoc == "INVTYPE_HOLDABLE")
                    elseif ws == "dualwield" then fine = weapon
                    elseif shieldTank then fine = p.isShield end
                    if fine then add(offHand, entry, slotKey, oneHandSetup) end
                else
                    pools[slotKey] = pools[slotKey] or {}
                    add(pools[slotKey], entry, slotKey)
                end
            end
        end
    end
    local function order(list)
        for i, c in ipairs(list) do c.n = i end
        table.sort(list, function(a, b)
            if a.score ~= b.score then return a.score > b.score end
            if a.entry.parsed.ilvl ~= b.entry.parsed.ilvl then return a.entry.parsed.ilvl > b.entry.parsed.ilvl end
            return a.n < b.n
        end)
    end
    for _, list in pairs(pools) do order(list) end
    order(twoHand); order(oneHand); order(offHand)

    -- Weapons: one two-hander, or a one-hander with something in the off hand
    local mh, oh = oneHand[1], nil
    for _, c in ipairs(mh and offHand or {}) do
        if not Clash(mh, c) then oh = c; break end
    end
    local best2 = twoHand[1]
    local use2 = ws == "twohand"
    if ws == "auto" and not (shieldTank and mh and oh) then
        local s2, s1 = best2 and best2.score or 0, (mh and mh.score or 0) + (oh and oh.score or 0)
        if setDef.specKey == "enhancement" then
            s2 = s2 * (self:GetWeightsForSet(setDef, level, "twohand")._modelScale or 1)
            s1 = s1 * (self:GetWeightsForSet(setDef, level, "shield")._modelScale or 1)
        end
        use2 = s2 >= s1
    end
    local start = {}
    if best2 and (use2 or not mh) then
        start.mainhand = best2; pools.mainhand = twoHand
    elseif mh then
        start.mainhand = mh; pools.mainhand = oneHand
        start.offhand = oh; pools.offhand = oh and offHand or nil
    end
    for _, slot in ipairs(SLOT_ORDER) do
        if slot ~= "mainhand" and slot ~= "offhand" then
            for _, c in ipairs(pools[slot] or {}) do
                if planner.fits(start, slot, c) then start[slot] = c; break end
            end
        end
    end

    local best, set = planner.climb(start, pools, true)
    -- A set bonus needs several pieces at once: also start from each set's pieces
    local pieces, setIds = {}, {}
    for _, slot in ipairs(SLOT_ORDER) do
        for _, c in ipairs(set[slot] and pools[slot] or {}) do
            if c.setId and slot ~= "ring2" and slot ~= "trinket2" then
                if not pieces[c.setId] then pieces[c.setId] = {}; table.insert(setIds, c.setId) end
                if not pieces[c.setId][slot] then pieces[c.setId][slot] = c end
            end
        end
    end
    table.sort(setIds)
    for _, id in ipairs(setIds) do
        for _, bonus in ipairs(planner.bonusesOf(id)) do
            local own = {}
            for n, slot in ipairs(SLOT_ORDER) do
                local c = pieces[id][slot]
                if c then table.insert(own, { slot = slot, c = c, n = n, gain = c.score - set[slot].score }) end
            end
            table.sort(own, function(a, b) if a.gain ~= b.gain then return a.gain > b.gain end return a.n < b.n end)
            if bonus.score > 0 and #own >= bonus.pieces then
                local try = CopySet(set)
                for i = 1, bonus.pieces do
                    if planner.fits(try, own[i].slot, own[i].c) then try[own[i].slot] = own[i].c end
                end
                local v, found = planner.climb(try, pools, false)
                if v > best + 0.05 then best, set = v, found end
            end
        end
    end
    best, set = planner.climb(set, pools, true)
    return set, best, pools, planner
end

-- The best set from owned gear at a level, remembered until the gear changes
function Scoring:GetOwnedPlan(setIdx, setDef, level)
    local key = setIdx .. "|" .. level
    if not planCache[key] then
        if ownedBestDirty then self:RebuildOwnedBest() end
        local entries = self:GetAllOwnedGear()
        local set, total, pools, planner = self:PlanSet(setDef, entries, level)
        planCache[key] = { set = set, total = total, pools = pools, planner = planner, entries = entries }
    end
    return planCache[key]
end

-- What wearing an item does to the best owned set: gain in score, and the score of what it replaces
function Scoring:GetSetGain(parsed, setIdx, setDef, level, isOwned)
    local plan = self:GetOwnedPlan(setIdx, setDef, level)
    local entry
    for _, c in ipairs(isOwned and plan.entries or {}) do
        if c.parsed.key == parsed.key then entry = c; break end
    end
    for _, slot in ipairs(SLOT_ORDER) do
        local c = plan.set[slot]
        if c and entry and c.key == EntryKey(entry) then return 0, c.score, true, c.entry end
    end
    local isNew = not entry
    entry = entry or { parsed = parsed, location = "new" }

    local offhandWeapon = plan.set.offhand and plan.set.offhand.entry.parsed
    local switchesWeapons = (parsed.is2H and plan.set.offhand ~= nil) or (not plan.set.mainhand)
        or (plan.set.mainhand.entry.parsed.is2H and not parsed.is2H and (parsed.slots[1] == "mainhand" or parsed.slots[1] == "offhand"))
        or (not offhandWeapon and parsed.slots[1] == "offhand")
    switchesWeapons = switchesWeapons and (parsed.slots[1] == "mainhand" or parsed.slots[1] == "offhand")
    if switchesWeapons and parsed.is2H and plan.set.offhand and plan.set.mainhand then
        -- Far behind the worn pair: no need to work it out exactly
        local pair = plan.set.mainhand.score + plan.set.offhand.score
        local score = plan.planner.candidate(entry, "mainhand", "twohand").score
        if score < pair * 0.7 then return score - pair, pair, false, plan.set.mainhand.entry end
    end
    -- Does this piece complete a set bonus?
    local completes = false
    if isNew and parsed.setId then
        local own, count = { [parsed.id] = true }, 1
        for _, e in ipairs(plan.entries) do
            if e.parsed.setId == parsed.setId and not own[e.parsed.id] then own[e.parsed.id] = true; count = count + 1 end
        end
        for _, b in ipairs(plan.planner.bonusesOf(parsed.setId)) do completes = completes or b.pieces == count end
    end
    if isNew and (completes or switchesWeapons) then
        -- Set pieces and a change between two-handers and pairs: build the whole set again
        local entries = { entry }
        for _, e in ipairs(plan.entries) do table.insert(entries, e) end
        local set, total = self:PlanSet(setDef, entries, level)
        for _, slot in ipairs(SLOT_ORDER) do
            if set[slot] and set[slot].key == EntryKey(entry) then
                local before = plan.set[slot] and plan.set[slot].score or 0
                if parsed.is2H and plan.set.offhand then before = before + plan.set.offhand.score end
                return total - plan.total, before, false, plan.set[slot] and plan.set[slot].entry
            end
        end
    end
    local bestGain, replaced, rival -- rival: the owned item it is compared with
    for _, slot in ipairs(parsed.slots) do
        local setup = (slot == "mainhand" or slot == "offhand") and (parsed.is2H and "twohand" or (plan.set.offhand and not self:CanDualWield(level) and "shield")) or nil
        local c = plan.planner.candidate(entry, slot, setup)
        local try = CopySet(plan.set)
        local old = try[slot]
        local allowed = slot ~= "offhand" or parsed.isShield or parsed.equipLoc == "INVTYPE_HOLDABLE" or self:CanDualWield(level)
        if slot == "offhand" and setDef.weaponSetup == "shield" and not parsed.isShield and offhandWeapon and offhandWeapon.isShield then allowed = false end
        local before, against = old and old.score or 0, old and old.entry
        if slot == "mainhand" and parsed.is2H and try.offhand then before = before + try.offhand.score; try.offhand = nil end
        if slot == "offhand" and try.mainhand and try.mainhand.entry.parsed.is2H then allowed = false end
        if allowed then
            try[slot] = c
            for _, other in ipairs(SLOT_ORDER) do
                if other ~= slot and try[other] and Clash(try[other], c) then try[other] = nil end
            end
            local v = plan.planner.climb(try, plan.pools, false, slot) - plan.total
            if not bestGain or v > bestGain then bestGain, replaced, rival = v, before, against end
        end
    end
    if not bestGain then -- the set uses a two-hander: compare one-handers and off hands with their own kind
        local other = plan.pools[parsed.slots[1]] and plan.pools[parsed.slots[1]][1]
        local before = other and other.score or 0
        return -math.max(before, 0.1), before, false, other and other.entry, plan.set.mainhand and plan.set.mainhand.entry.parsed.is2H or nil
    end
    return bestGain, replaced, false, rival
end

-- An item against what is worn in its slot now: gain, score of the worn, its name. Nothing when they cannot be compared
-- (a one-hander while a two-hander is worn) or when the item itself is worn.
function Scoring:CompareWithWorn(parsed, setDef, level)
    local function worn(slot)
        local link = GetInventoryItemLink("player", SLOT_TO_INVSLOT[slot])
        local p = link and self:ParseItem(link)
        if not p then return 0, nil end
        return (self:ScoreParsedForSet(p, setDef, level, slot)), p
    end
    local gain, before, name
    for _, slot in ipairs(parsed.slots) do
        local was, p = worn(slot)
        if p and p.id == parsed.id then return nil end
        local wornName, usable = p and p.name, true
        if slot == "mainhand" and parsed.is2H then
            local other, off = worn("offhand")
            was = was + other
            if off then wornName = wornName and (wornName .. " + " .. off.name) or off.name end
        elseif slot == "mainhand" or slot == "offhand" then
            local _, main = worn("mainhand")
            usable = not (main and main.is2H) and (slot == "mainhand" or parsed.isShield or parsed.equipLoc == "INVTYPE_HOLDABLE" or self:CanDualWield(level))
        end
        if usable then
            local v = self:ScoreParsedForSet(parsed, setDef, level, slot) - was
            if not gain or v > gain then gain, before, name = v, was, wornName end
        end
    end
    return gain, before, name
end

-- How close a score comes to the best item in the game for this level (0 to 1), or nil when that is not known
local bestCache = {}
function Scoring:ShareOfBest(parsed, setDef, level, score)
    local slot = parsed.slots[1]
    slot = slot == "mainhand" and parsed.is2H and "twohand" or slot:match("^ring") and "finger" or slot:match("^trinket") and "trinket" or slot
    local bySpec = not setDef.weightOverrides and WoWSimLab_Data and WoWSimLab_Data.best and WoWSimLab_Data.best[PlayerClass()]
    local text = bySpec and bySpec[setDef.specKey] and bySpec[setDef.specKey][slot]
    if not text then return nil end
    if not bestCache[text] then
        local list = {}
        for v in text:gmatch("[^,]+") do list[#list + 1] = tonumber(v) end
        bestCache[text] = list
    end
    local best = bestCache[text][math.max(1, math.min(60, level))] or 0
    local share = best > 0 and math.min(1, score / best) or nil
    -- Near the top the exact list decides: the best item may need a profession this character does not have
    if share and share >= 0.8 and WoWSimLab.Catalog then share = select(2, WoWSimLab.Catalog:Rank(parsed, setDef, level, score)) end
    return share
end

-- The bags of the character's bank: Forever numbers them 6 to 14, older clients -1 and 5 to 10
function Scoring:BankBags()
    local list = {}
    for i = 1, 9 do list[#list + 1] = Enum and Enum.BagIndex and Enum.BagIndex["CharacterBankTab_" .. i] or nil end
    return #list > 0 and list or { -1, 5, 6, 7, 8, 9, 10 }
end

-- The gear in the open bank, kept for each character: the game shows a bank only while it is open.
-- closing: the game may have taken the contents away already, so an empty bank says nothing then
function Scoring:RememberBank(closing)
    local list, slots, any = {}, 0, false
    for _, bag in ipairs(self:BankBags()) do
        local num = GetNumSlotsCompat and GetNumSlotsCompat(bag) or 0
        slots = slots + num
        for slot = 1, num do
            local link = GetItemLinkCompat and GetItemLinkCompat(bag, slot)
            any = any or link ~= nil
            if link and self:ParseItem(link) then list[#list + 1] = { link = link, bag = bag, slot = slot }
            elseif link and not GetItemInfoCompat(link) then self.gearNotLoaded = true end
        end
    end
    if slots == 0 or (closing and not any) then return end
    WoWSimLabDB = WoWSimLabDB or {}
    WoWSimLabDB.bankByChar = WoWSimLabDB.bankByChar or {}
    WoWSimLabDB.bankByChar[GetCharKey()] = list
end

-- Collect all owned gear: equipped, bags, and the bank as it is or as it was when last open.
-- reachable: only what can be put on right now
-- Also gives how many items the game has not loaded yet: those are missing from the list, and compared again once they are there
function Scoring:GetAllOwnedGear(reachable)
    local owned, missing = {}, 0
    local function absent(link)
        if not GetItemInfoCompat(link) then missing = missing + 1; self.gearNotLoaded = true end
    end
    -- 1. Equipped
    for slotKey, invSlot in pairs(SLOT_TO_INVSLOT) do
        local link = GetInventoryItemLink("player", invSlot)
        if link then
            local p = self:ParseItem(link)
            if p then
                table.insert(owned, { parsed = p, location = "equipped", invSlot = invSlot, slotKey = slotKey })
            else absent(link) end
        end
    end
    -- 2. Bags (0..4)
    for bag = 0, 4 do
        local num = GetNumSlotsCompat and GetNumSlotsCompat(bag) or 0
        for slot = 1, num do
            local link = GetItemLinkCompat and GetItemLinkCompat(bag, slot)
            if link then
                local p = self:ParseItem(link)
                if p then
                    table.insert(owned, { parsed = p, location = "bag", bag = bag, slot = slot })
                else absent(link) end
            end
        end
    end
    -- 3. Bank
    if bankIsOpen then
        for _, bag in ipairs(self:BankBags()) do
            local num = GetNumSlotsCompat and GetNumSlotsCompat(bag) or 0
            for slot = 1, num do
                local link = GetItemLinkCompat and GetItemLinkCompat(bag, slot)
                if link then
                    local p = self:ParseItem(link)
                    if p then
                        table.insert(owned, { parsed = p, location = "bank", bag = bag, slot = slot })
                    else absent(link) end
                end
            end
        end
    elseif not reachable then
        for _, item in ipairs(WoWSimLabDB and WoWSimLabDB.bankByChar and WoWSimLabDB.bankByChar[GetCharKey()] or {}) do
            local p = self:ParseItem(item.link)
            if p then table.insert(owned, { parsed = p, location = "bank", bag = item.bag, slot = item.slot })
            else absent(item.link) end
        end
    end
    return owned, missing
end

-- Rebuild best owned item per set & per slot (for deterministic 4-set comparison & triage)
function Scoring:RebuildOwnedBest()
    wipe(ownedBestBySet)
    local sets = self:GetFourSets()
    local lvl = UnitLevel("player") or 1
    local owned = self:GetAllOwnedGear()

    for setIdx, setDef in ipairs(sets) do
        ownedBestBySet[setIdx] = {}
        local slotPools = {}
        for _, entry in ipairs(owned) do
            local p = entry.parsed
            if (p.reqLvl or 0) <= lvl then
                local sc, ok = self:ScoreParsedForSet(p, setDef, lvl)
                if ok and sc > 0 then
                    for _, slotKey in ipairs(p.slots) do
                        slotPools[slotKey] = slotPools[slotKey] or {}
                        table.insert(slotPools[slotKey], { score = sc, entry = entry })
                    end
                end
            end
        end
        for slotKey, list in pairs(slotPools) do
            table.sort(list, function(a, b) return a.score > b.score end)
            ownedBestBySet[setIdx][slotKey] = list
        end
    end
    ownedBestDirty = false
end

-- Get TSM market & disenchant value safely (returns copper or 0)
function Scoring:GetTSMPrices(itemLink, itemID)
    local ahVal, deVal = 0, 0
    if TSM_API and TSM_API.GetCustomPriceValue and itemID then
        local itemStr = "i:" .. tostring(itemID)
        local ok1, v1 = pcall(TSM_API.GetCustomPriceValue, "DBMarket", itemStr)
        if ok1 and type(v1) == "number" then ahVal = v1 end
        local ok2, v2 = pcall(TSM_API.GetCustomPriceValue, "Destroy", itemStr)
        if ok2 and type(v2) == "number" then deVal = v2 end
    end
    return ahVal, deVal
end

-- The colour of an item's place in the whole game, in the tooltips and in the gear planner. share: of the best, 0 to 1
function Scoring.Grade(rank, share)
    share = share or 0
    return (rank == 1 or not rank and share >= 0.995) and { 255, 140, 26 } or share >= 0.9 and { 190, 90, 255 } or share >= 0.75 and { 56, 150, 255 }
        or share >= 0.5 and { 46, 204, 113 } or share >= 0.25 and { 226, 232, 240 } or { 148, 163, 184 }
end

-- Full deterministic evaluation of an item across all 4 sets + Equip/Keep/DE/AH/Vendor verdict
-- How big an upgrade is: "bis" = nothing in the game is better at this level, then by the gain in percent
-- (nil = nothing to compare with)
function Scoring:GetTier(pct, share)
    if share and share >= 0.995 then return "bis" end
    if not pct or pct >= 40 then return "huge" end
    return pct >= 15 and "good" or "normal"
end

-- The colours of an upgrade. Nothing else in the addon's marks and tooltips may use them: green never means "worse" or "the same"
Scoring.TIER_COLOR = { bis = { 1, 0.55, 0.1 }, huge = { 0.745, 0.353, 1 }, good = { 0.22, 0.588, 1 }, normal = { 0.18, 0.8, 0.443 } }
local NEUTRAL = { 0.886, 0.91, 0.941 } -- worth keeping, but no upgrade for the main spec

-- isBound: this very copy is soulbound. The link cannot tell: it says "Binds when equipped" for a worn one too
function Scoring:EvaluateItem(itemLink, isOwnedInBagOrBank, isBound)
    if not itemLink then return nil end
    if ownedBestDirty then self:RebuildOwnedBest() end

    local cacheKey = itemLink .. (isOwnedInBagOrBank and "|1" or "|0") .. (isBound and "b" or "")
    if evalCache[cacheKey] then return evalCache[cacheKey] end

    local parsed = self:ParseItem(itemLink)
    if not parsed then return nil end

    local sets = self:GetFourSets()
    local activeIdx = self:GetActiveSetIndex()
    local lvl = UnitLevel("player") or 1
    local cfg = self:GetDB()
    local lookahead = cfg.lookaheadLevels or 5
    local isOverlevel = (parsed.reqLvl or 0) > lvl
    local isWithinLookahead = isOverlevel and ((parsed.reqLvl or 0) <= (lvl + lookahead))

    local setResults = {}
    local upgradeSetsNow = {}
    local upgradeSetsLater = {}
    local keepSetsOwned = {}
    local bestDeltaPct = -999
    local activeResult, moreSpirit

    for setIdx, setDef in ipairs(sets) do
        local evalLvl = isWithinLookahead and parsed.reqLvl or lvl
        local score, ok, reason = self:ScoreParsedForSet(parsed, setDef, evalLvl)
        local primarySlot = parsed.slots[1]

        local wornLink = SLOT_TO_INVSLOT[primarySlot] and GetInventoryItemLink("player", SLOT_TO_INVSLOT[primarySlot])
        local wornParsed = wornLink and self:ParseItem(wornLink)

        local bestList = ownedBestBySet[setIdx] and ownedBestBySet[setIdx][primarySlot] or {}
        local cmpIdx = (primarySlot == "ring1" or primarySlot == "trinket1") and 2 or 1
        -- What the item does to the whole set, compared with the best set from owned gear (Equipped + Bags + Cached Bank)
        local delta, baseline, inPlan, rival, apart = 0, 0, false, nil, nil
        if ok and score > 0 then
            delta, baseline, inPlan, rival, apart = self:GetSetGain(parsed, setIdx, setDef, evalLvl, isOwnedInBagOrBank)
        end

        -- Check if THIS exact item IS one of the top-N owned items for this set (match by link OR itemID)
        local isBestOwnedForSet = false
        for i = 1, cmpIdx do
            if bestList[i] and (bestList[i].entry.parsed.link == itemLink or bestList[i].entry.parsed.id == parsed.id) then
                isBestOwnedForSet = true
                break
            end
        end
        if inPlan then isBestOwnedForSet = true end
        if rival and rival.parsed.id == parsed.id and math.abs(delta) < 0.05 then isBestOwnedForSet = true end -- another copy of it
        -- Also treat currently equipped item as Best Owned if it ties with the best set
        local isWornNow = wornLink and (wornLink == itemLink or (wornParsed and wornParsed.id == parsed.id)) or false
        for i = 2, #parsed.slots do -- the second ring, trinket or hand
            local link = GetInventoryItemLink("player", SLOT_TO_INVSLOT[parsed.slots[i]])
            local other = link and self:ParseItem(link)
            if other and other.id == parsed.id then isWornNow = true end
        end
        if isWornNow and ok and score > 0 and delta >= -0.05 then
            isBestOwnedForSet = true
        end
        -- The highest score in its slot, but the set as a whole is better with something else
        if not inPlan and not apart and delta < -0.05 then isBestOwnedForSet = false end

        local deltaPct = (baseline > 0) and ((delta / baseline) * 100) or (delta > 0 and 100 or 0)
        local isUpgrade = ok and score > 0 and (delta > 0.05) and (deltaPct >= (WoWSimLab_Data.upgradeThresholdPct or 0.5))

        if ok and score > 0 then
            if setDef.utility and isUpgrade then
                if not isOverlevel then moreSpirit = setDef end -- worth keeping, but no upgrade arrow
            elseif isUpgrade and not isOverlevel then
                table.insert(upgradeSetsNow, { idx = setIdx, set = setDef, delta = delta, deltaPct = deltaPct, score = score })
                if deltaPct > bestDeltaPct then bestDeltaPct = deltaPct end
            elseif isUpgrade and isWithinLookahead then
                table.insert(upgradeSetsLater, { idx = setIdx, set = setDef, delta = delta, deltaPct = deltaPct, score = score })
            elseif isBestOwnedForSet and not isOverlevel then
                table.insert(keepSetsOwned, { idx = setIdx, set = setDef, score = score, apart = apart })
            end
        end

        table.insert(setResults, {
            idx = setIdx,
            set = setDef,
            score = score,
            baseline = baseline,
            delta = delta,
            deltaPct = deltaPct,
            ok = ok,
            reason = reason,
            isUpgrade = isUpgrade,
            isBestOwned = isBestOwnedForSet,
            isWorn = isWornNow,
            apart = apart, -- the set uses another kind of weapon: not comparable
            level = evalLvl,
            rivalName = rival and rival.parsed.name,
            rivalPlace = rival and rival.location,
        })
        local r = setResults[#setResults]
        if ok and score > 0 then
            r.rankOf = parsed -- the tooltip looks up its place among all items (Catalog:Rank)
            r.share = self:ShareOfBest(parsed, setDef, evalLvl, score)
            -- What the marks and the tooltip say: the gain over the best owned for this spec, worn or not. Only when the item is
            -- that best itself, and something else is worn, it is the gain from putting it on
            r.gain, r.over, r.overName, r.overPlace = delta, baseline, r.rivalName, r.rivalPlace
            if isBestOwnedForSet and not isUpgrade and not isWornNow and not apart then
                local gain, over, name = self:CompareWithWorn(parsed, setDef, evalLvl)
                if gain and gain > 0.05 and not isOverlevel then
                    r.isWornUpgrade = true
                    r.gain, r.over, r.overName, r.overPlace = gain, over, name, "worn"
                end
            end
        end
        if r.isUpgrade or r.isWornUpgrade then r.pct = r.over > 0 and r.gain / r.over * 100 or nil end
        if r.isUpgrade or r.isWornUpgrade then r.tier = self:GetTier(r.pct, r.share) end
        if setIdx == activeIdx then activeResult = r end
    end

    -- Deterministic Triage Verdict
    local verdict = "VENDOR"
    local verdictLabel = "Vendor / Trash"
    local verdictColor = { 0.6, 0.65, 0.7 }
    local arrowType = nil -- "green", "blue", nil
    local badgeSets = {}

    if #upgradeSetsNow > 0 then
        local isActiveUp = false
        for _, u in ipairs(upgradeSetsNow) do
            table.insert(badgeSets, u.set)
            if u.idx == activeIdx then isActiveUp = true end
        end
        if isActiveUp then
            verdict = "EQUIP"
            verdictLabel = "Equip Upgrade"
            verdictColor = self.TIER_COLOR[activeResult.tier]
            arrowType = "green"
        else
            verdict = "KEEP_SET"
            verdictLabel = "Upgrade for Off-Set"
            verdictColor = NEUTRAL
            arrowType = "blue"
        end
    elseif #upgradeSetsLater > 0 then
        for _, u in ipairs(upgradeSetsLater) do table.insert(badgeSets, u.set) end
        verdict = "KEEP_LATER"
        verdictLabel = "Keep for Lvl " .. tostring(parsed.reqLvl)
        verdictColor = NEUTRAL
        arrowType = "blue"
    elseif #keepSetsOwned > 0 then
        local used = false
        for _, u in ipairs(keepSetsOwned) do used = used or not u.apart end
        for _, u in ipairs(keepSetsOwned) do if not (used and u.apart) then table.insert(badgeSets, u.set) end end
        verdict = "KEEP_SET"
        verdictLabel = #keepSetsOwned == 1 and keepSetsOwned[1].set.utility and "In Your Spirit Set" or "In Best Owned Set"
        local forMain, names = false, {}
        for _, u in ipairs(keepSetsOwned) do
            forMain = forMain or u.idx == activeIdx
            if not (used and u.apart) then names[#names + 1] = ((u.set.name or ""):gsub("^Sim: ", "")) end
        end
        if not forMain and #keepSetsOwned > 0 and verdictLabel == "In Best Owned Set" then verdictLabel = "Keep for " .. table.concat(names, ", ") end
        verdictColor = NEUTRAL
        arrowType = activeResult and activeResult.isWornUpgrade and isOwnedInBagOrBank and "green" or nil -- waiting in the bags
    elseif moreSpirit then
        table.insert(badgeSets, moreSpirit)
        verdict = "KEEP_SET"
        verdictLabel = "More Spirit for Your Spirit Set"
        verdictColor = NEUTRAL
    else
        local elsewhere = (not isOverlevel or isWithinLookahead) and self:WantedElsewhere(parsed, sets, isWithinLookahead and parsed.reqLvl or lvl, isOwnedInBagOrBank)
        if elsewhere then table.insert(badgeSets, elsewhere.set) end
        -- Not needed by any of the 4 sets -> Decide DE vs AH vs Vendor
        local vendorPrice = parsed.sellPrice or 0
        local ahVal, deVal = self:GetTSMPrices(itemLink, parsed.id)
        local profs = self:GetPlayerProfessions()
        local noSale = parsed.isBoP or isBound
        local canDE = (profs["enchanting"] ~= nil) and (parsed.quality >= 2)
        local ahMin = cfg.ahMinGoldCopper or 5000
        local ahMult = cfg.ahVendorMultiplier or 2.0
        local deMult = cfg.deVendorMultiplier or 1.15

        if elsewhere then
            verdict = "KEEP_PLACE"
            verdictLabel = "Keep: Good " .. elsewhere.place
            verdictColor = NEUTRAL
        elseif canDE and cfg.preferDEOverVendor and deVal > (vendorPrice * deMult) and (noSale or deVal >= ahVal) then
            verdict = "DE"
            verdictLabel = "Disenchant"
            verdictColor = { 0.78, 0.45, 1.0 }
        elseif (not noSale) and ahVal >= ahMin and ahVal >= (vendorPrice * ahMult) then
            verdict = "AH"
            verdictLabel = "Auction House"
            verdictColor = { 1.0, 0.82, 0.15 }
        elseif canDE and noSale and deVal > 0 and vendorPrice == 0 then
            verdict = "DE"
            verdictLabel = "Disenchant"
            verdictColor = { 0.78, 0.45, 1.0 }
        else
            verdict = "VENDOR"
            verdictLabel = "Vendor / Trash"
            verdictColor = { 0.55, 0.6, 0.68 }
        end
    end

    -- What the icon shows: the gain of the main spec, or else an arrow without a number for the spec that gains most
    local arrow
    if arrowType then
        local from = activeResult and activeResult.tier and not activeResult.set.utility and activeResult
        if not from then
            for _, r in ipairs(setResults) do
                if r.isUpgrade and not r.set.utility and (not from or (r.pct or 1e6) > (from.pct or 1e6)) then from = r end
            end
        end
        if from then arrow = { tier = from.tier, pct = from.pct, set = from.set, main = from == activeResult, level = isOverlevel and parsed.reqLvl or nil } end
    end

    local result = {
        arrow = arrow,
        parsed = parsed,
        setResults = setResults,
        verdict = verdict,
        verdictLabel = verdictLabel,
        verdictColor = verdictColor,
        arrowType = arrowType,
        badgeSets = badgeSets,
        upgradeSetsNow = upgradeSetsNow,
        upgradeSetsLater = upgradeSetsLater,
    }
    evalCache[cacheKey] = result
    return result
end
