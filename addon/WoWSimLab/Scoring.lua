-- WoWSimLab: Scoring.lua
-- Deterministic 4-Set Item Scorer, Owned-Best Tracker, and Equip/Keep/DE/AH/Vendor Triage Engine
-- Mirrors calculateItemScore() and FOREVER_TABLES.modelWeights from index.html (via SimData.lua).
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
local ownedBestBySet = {} -- [setIdx][slotKey] = { score, itemID, link, source }
local ownedBestDirty = true
local bankIsOpen = false

function Scoring:SetBankOpen(isOpen)
    bankIsOpen = isOpen and true or false
    self:InvalidateCaches()
end

function Scoring:IsBankOpen()
    return bankIsOpen
end

function Scoring:InvalidateCaches()
    wipe(evalCache)
    ownedBestDirty = true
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
    return cfg
end

function Scoring:GetFourSets()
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
    if idx < 1 or idx > #sets then idx = 1 end
    return idx
end

function Scoring:SetActiveSetIndex(idx)
    WoWSimLabDB = WoWSimLabDB or {}
    WoWSimLabDB.activeSetByChar = WoWSimLabDB.activeSetByChar or {}
    WoWSimLabDB.activeSetByChar[GetCharKey()] = idx
    self:InvalidateCaches()
end

-- Convert FOREVER_TABLES bracket stats into canonical weight table (identical to convertForeverBracketToWeights in index.html)
local RAW_TO_CANON = {
    str = "Str", agi = "Agi", sta = "Sta", int = "Int", spi = "Spi",
    atkpwr = "AP", rgdatkpwr = "RAP", feratkpwr = "FeralAP",
    splpwr = "SP", spldmg = "SpellDmg", splheal = "Healing",
    arcsplpwr = "ArcaneSP", firsplpwr = "FireSP", frosplpwr = "FrostSP",
    holsplpwr = "HolySP", natsplpwr = "NatureSP", shasplpwr = "ShadowSP",
    defrtng = "Def", armor = "Armor", armorbonus = "BonusArmor",
    manargn = "MP5", healthrgn = "HP5", block = "BlockValue",
    dps = "dps", ohDps = "ohDps", rangedDps = "rangedDps",
    speed = "speed", ohSpeed = "ohSpeed", rangedSpeed = "rangedSpeed",
    critPct = "Crit", hitPct = "Hit", rhitPct = "RHit", expPct = "Exp",
    hastePct = "Haste", dodgePct = "Dodge", parryPct = "Parry", blockPct = "Block",
    splpen = "SpellPen"
}

function Scoring:GetWeightsForSet(setDef, levelOverride)
    if not setDef then return {} end
    if setDef.customWeights then return setDef.customWeights end

    local _, classFile = UnitClass("player")
    classFile = (classFile or "SHAMAN"):upper()
    local lvl = levelOverride or UnitLevel("player") or 1
    local specKey = setDef.specKey or ""

    if specKey == "SHAMAN_TANK_CUSTOM" and WoWSimLab_Data and WoWSimLab_Data.shamanTankCustomWeights then
        return WoWSimLab_Data.shamanTankCustomWeights
    end

    local mw = WoWSimLab_Data and WoWSimLab_Data.modelWeights
    local clsTbl = mw and mw[classFile]
    local specTbl = clsTbl and clsTbl[specKey]
    local out = {}

    if specTbl then
        local brackets = specTbl.brackets
        if setDef.weaponSetup == "shield" and specTbl.shieldBrackets and #specTbl.shieldBrackets > 0 then
            brackets = specTbl.shieldBrackets
        end
        if brackets and #brackets > 0 then
            local chosen = brackets[#brackets]
            for _, b in ipairs(brackets) do
                if lvl <= (b.upTo or 60) then
                    chosen = b
                    break
                end
            end
            if chosen and chosen.stats then
                for rawK, v in pairs(chosen.stats) do
                    local canon = RAW_TO_CANON[rawK]
                    if canon then out[canon] = v end
                end
            end
            if chosen and chosen.speedRef then
                out.speedRef = chosen.speedRef.speed or chosen.speedRef.rangedSpeed or 2.8
                out.ohSpeedRef = chosen.speedRef.ohSpeed or 2.0
            end
        end
    end

    -- Apply optional per-set weight overrides (e.g. PvP stamina boost)
    if setDef.weightOverrides then
        for k, v in pairs(setDef.weightOverrides) do
            out[k] = v
        end
    end
    return out
end

-- Check player's known professions (for Enchanting DE + profession-locked items)
function Scoring:GetPlayerProfessions()
    local profs = {}
    if GetNumSkillLines then
        for i = 1, GetNumSkillLines() do
            local name, isHeader, _, rank = GetSkillLineInfo(i)
            if not isHeader and name and rank and rank > 0 then
                profs[name:lower()] = rank
            end
        end
    end
    return profs
end

-- Parse live item stats from GetItemStats + hidden tooltip scan
function Scoring:ParseItem(itemLink)
    if not itemLink or type(itemLink) ~= "string" then return nil end
    if parsedItemCache[itemLink] then return parsedItemCache[itemLink] end

    local itemID = tonumber(itemLink:match("item:(%d+)"))
    if not itemID then return nil end

    local name, _, quality, ilvl, reqLvl, itemType, itemSubType, _, equipLoc, icon, sellPrice = GetItemInfoCompat(itemLink)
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
        stats.MP5 = (rawStats["ITEM_MOD_POWER_REGEN0_SHORT"] or 0)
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
    end

    -- Tooltip scan for exact DPS, Speed, school SP, % stats, BoP/BoE, and required profession
    local isBoP, isBoE, reqProf = false, false, nil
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
        if critPct then stats.Crit = math.max(stats.Crit or 0, tonumber(critPct) or 0) end
        local hitPct = ltxt:match("chance to hit.- by ([%d%.]+)%%") or ltxt:match("^%+([%d%.]+)%% Hit")
        if hitPct then stats.Hit = math.max(stats.Hit or 0, tonumber(hitPct) or 0) end
        local dodgePct = ltxt:match("chance to dodge.- by ([%d%.]+)%%") or ltxt:match("^%+([%d%.]+)%% Dodge")
        if dodgePct then stats.Dodge = math.max(stats.Dodge or 0, tonumber(dodgePct) or 0) end
        local parryPct = ltxt:match("chance to parry.- by ([%d%.]+)%%") or ltxt:match("^%+([%d%.]+)%% Parry")
        if parryPct then stats.Parry = math.max(stats.Parry or 0, tonumber(parryPct) or 0) end
        local blockPct = ltxt:match("chance to block.- by ([%d%.]+)%%") or ltxt:match("^%+([%d%.]+)%% Block")
        if blockPct then stats.Block = math.max(stats.Block or 0, tonumber(blockPct) or 0) end
        local mp5 = ltxt:match("Restores (%d+) mana per 5 sec") or ltxt:match("Restores %+ ?(%d+) mana per 5 sec")
        if mp5 then stats.MP5 = math.max(stats.MP5 or 0, tonumber(mp5) or 0) end
        local ap = ltxt:match("%+ ?(%d+) Attack Power")
        if ap then stats.AP = math.max(stats.AP or 0, tonumber(ap) or 0) end

        local rp = ltxt:match("^Requires ([A-Za-z ]+) %((%d+)%)")
        if rp then reqProf = rp:lower():gsub("%s+$", "") end
    end

    if dpsFromTip > 0 then stats.dps = dpsFromTip end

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

    -- Normalize legacy rating-encoded percentages (matches index.html)
    if (stats.Crit or 0) >= 5 then stats.Crit = stats.Crit / 14.0 end
    if (stats.Hit or 0) >= 3 then stats.Hit = stats.Hit / 10.0 end
    if (stats.Dodge or 0) >= 4 then stats.Dodge = stats.Dodge / 12.0 end
    if (stats.Parry or 0) >= 5 then stats.Parry = stats.Parry / 15.0 end
    if (stats.Block or 0) >= 4 then stats.Block = stats.Block / 5.0 end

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
        stats = stats,
    }
    parsedItemCache[itemLink] = parsed
    return parsed
end

-- Check class armor / shield / profession eligibility (matches index.html)
function Scoring:CheckEligibility(parsed, levelOverride, setDef)
    if not parsed then return false, "Not gear" end
    local _, classFile = UnitClass("player")
    classFile = (classFile or "SHAMAN"):upper()
    local lvl = levelOverride or UnitLevel("player") or 1
    local cfg = self:GetDB()

    local specStr = ""
    if setDef then
        specStr = ((setDef.specKey or "") .. " " .. (setDef.role or "") .. " " .. (setDef.label or "") .. " " .. (setDef.name or "")):lower()
    end
    local isCasterOrHealer = (
        specStr:find("elem") or specStr:find("resto") or specStr:find("heal") or
        specStr:find("balance") or specStr:find("holy") or specStr:find("caster") or
        specStr:find("disc") or specStr:find("shadow") or specStr:find("arcane") or
        specStr:find("fire") or specStr:find("frost")
    ) and true or false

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
            if cfg.primaryArmorOnly and not isCasterOrHealer then
                -- Allow 1 armor tier down for Mail/Plate melee/tanks, while Caster & Healer sets allow Cloth freely
                local minRank = (maxRank >= 3) and (maxRank - 1) or maxRank
                if itemRank < minRank then
                    return false, "Lower armor (" .. parsed.itemSubType .. ")"
                end
            end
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

-- Deterministic item score for a given set definition (mirrors index.html calculateItemScore)
function Scoring:ScoreParsedForSet(parsed, setDef, levelOverride)
    if not parsed or not setDef then return 0, false, "Invalid" end
    local ok, reason = self:CheckEligibility(parsed, levelOverride, setDef)
    if not ok then return 0, false, reason end

    -- Weapon setup filtering per set
    if setDef.weaponSetup == "twohand" and parsed.equipLoc == "INVTYPE_SHIELD" then
        return 0, false, "2H setup"
    end
    if setDef.weaponSetup == "shield" and parsed.is2H then
        return 0, false, "Shield setup"
    end

    local w = self:GetWeightsForSet(setDef, levelOverride)
    local s = 0
    local st = parsed.stats or {}
    for k, val in pairs(st) do
        if val and val ~= 0 and k ~= "dps" then
            if k == "SpellDmg" then
                local sw = w.SpellDmg or w.SP or 0
                s = s + val * sw
            elseif w[k] then
                s = s + val * w[k]
            end
        end
    end

    -- Weapon DPS & Speed scoring
    if (st.dps or 0) > 0 then
        local isRanged = (parsed.equipLoc == "INVTYPE_RANGED" or parsed.equipLoc == "INVTYPE_RANGEDRIGHT" or parsed.equipLoc == "INVTYPE_THROWN")
        local dpsW = isRanged and (w.rangedDps or 0) or (w.dps or 0)
        s = s + (st.dps * dpsW)
        if (parsed.speed or 0) > 0 and not isRanged and (w.speed or 0) ~= 0 then
            local ref = w.speedRef or 2.8
            s = s + ((parsed.speed - ref) * w.speed)
        end
    end

    -- Simulated Proc / On-Use / Equip Effects (100% synced with index.html calculateItemScore)
    local effTbl = WoWSimLab_Data and WoWSimLab_Data.itemEffects and WoWSimLab_Data.itemEffects[parsed.id]
    if effTbl then
        local _, classFile = UnitClass("player")
        local clsUpper = (classFile or "SHAMAN"):upper()
        local effSpecKey = (setDef.specKey == "SHAMAN_TANK_CUSTOM") and "enhancement" or (setDef.specKey or "")
        local byCls = effTbl[clsUpper]
        local effRow = byCls and byCls[effSpecKey]
        if effRow then
            local lvlScale = 1.0
            local scKey = effTbl.levelScale
            local scales = scKey and WoWSimLab_Data.effectLevelScales and WoWSimLab_Data.effectLevelScales[scKey]
            if scales and #scales > 0 then
                local lvl = levelOverride or UnitLevel("player") or 1
                local idx = math.max(1, math.min(#scales, lvl))
                lvlScale = scales[idx] or 1.0
            end
            local effPts = 0
            for rawK, ev in pairs(effRow) do
                if type(ev) == "number" then
                    local canon = RAW_TO_CANON[rawK]
                    if canon and w[canon] then
                        effPts = effPts + (ev * w[canon])
                    end
                end
            end
            if effPts > 0 then
                s = s + (effPts * lvlScale)
            end
        end
    end

    return math.floor(s * 10 + 0.5) / 10, true, nil
end

-- Collect all owned gear across Equipped + Bags (+ Bank if open or cached)
function Scoring:GetAllOwnedGear()
    local owned = {}
    -- 1. Equipped
    for slotKey, invSlot in pairs(SLOT_TO_INVSLOT) do
        local link = GetInventoryItemLink("player", invSlot)
        if link then
            local p = self:ParseItem(link)
            if p then
                table.insert(owned, { parsed = p, location = "equipped", invSlot = invSlot, slotKey = slotKey })
            end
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
                end
            end
        end
    end
    -- 3. Bank (-1 and 5..10) when open
    if bankIsOpen then
        local bankBags = { -1, 5, 6, 7, 8, 9, 10 }
        for _, bag in ipairs(bankBags) do
            local num = GetNumSlotsCompat and GetNumSlotsCompat(bag) or 0
            for slot = 1, num do
                local link = GetItemLinkCompat and GetItemLinkCompat(bag, slot)
                if link then
                    local p = self:ParseItem(link)
                    if p then
                        table.insert(owned, { parsed = p, location = "bank", bag = bag, slot = slot })
                    end
                end
            end
        end
    end
    return owned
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

-- Full deterministic evaluation of an item across all 4 sets + Equip/Keep/DE/AH/Vendor verdict
function Scoring:EvaluateItem(itemLink, isOwnedInBagOrBank)
    if not itemLink then return nil end
    if ownedBestDirty then self:RebuildOwnedBest() end

    local cacheKey = itemLink .. (isOwnedInBagOrBank and "|1" or "|0")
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

    for setIdx, setDef in ipairs(sets) do
        local evalLvl = isWithinLookahead and parsed.reqLvl or lvl
        local score, ok, reason = self:ScoreParsedForSet(parsed, setDef, evalLvl)
        local primarySlot = parsed.slots[1]

        -- Compare against currently worn (for active set) and best owned (for all 4 sets)
        local wornLink = SLOT_TO_INVSLOT[primarySlot] and GetInventoryItemLink("player", SLOT_TO_INVSLOT[primarySlot])
        local wornParsed = wornLink and self:ParseItem(wornLink)
        local wornScore = wornParsed and select(1, self:ScoreParsedForSet(wornParsed, setDef, lvl)) or 0

        local bestList = ownedBestBySet[setIdx] and ownedBestBySet[setIdx][primarySlot] or {}
        -- For rings/trinkets, compare against the 2nd-best owned item
        local cmpIdx = (primarySlot == "ring1" or primarySlot == "trinket1") and 2 or 1
        local bestEntry = bestList[cmpIdx] or bestList[1]
        local bestOwnedScore = bestEntry and bestEntry.score or 0

        -- Check if THIS exact item IS one of the top-N owned items for this set (match by link OR itemID)
        local isBestOwnedForSet = false
        for i = 1, cmpIdx do
            if bestList[i] and (bestList[i].entry.parsed.link == itemLink or bestList[i].entry.parsed.id == parsed.id) then
                isBestOwnedForSet = true
                break
            end
        end
        -- Also treat currently equipped item as Best Owned if it ties/beats baseline
        local isWornNow = wornLink and (wornLink == itemLink or (wornParsed and wornParsed.id == parsed.id))
        if isWornNow and ok and score > 0 and score >= (bestOwnedScore - 0.05) then
            isBestOwnedForSet = true
        end

        -- Always compare against the Best Owned item for this set (Equipped + Bags + Cached Bank)
        local baseline = bestOwnedScore
        local delta = score - baseline
        local deltaPct = (baseline > 0) and ((delta / baseline) * 100) or (score > 0 and 100 or 0)
        local isUpgrade = ok and score > 0 and (delta > 0.05) and (deltaPct >= (WoWSimLab_Data.upgradeThresholdPct or 0.5))

        if ok and score > 0 then
            if isUpgrade and not isOverlevel then
                table.insert(upgradeSetsNow, { idx = setIdx, set = setDef, delta = delta, deltaPct = deltaPct, score = score })
                if deltaPct > bestDeltaPct then bestDeltaPct = deltaPct end
            elseif isUpgrade and isWithinLookahead then
                table.insert(upgradeSetsLater, { idx = setIdx, set = setDef, delta = delta, deltaPct = deltaPct, score = score })
            elseif isBestOwnedForSet and not isOverlevel then
                table.insert(keepSetsOwned, { idx = setIdx, set = setDef, score = score })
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
        })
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
            verdictColor = { 0.2, 1.0, 0.5 }
            arrowType = "green"
        else
            verdict = "KEEP_SET"
            verdictLabel = "Upgrade for Off-Set"
            verdictColor = { 0.3, 0.8, 1.0 }
            arrowType = "blue"
        end
    elseif #upgradeSetsLater > 0 then
        for _, u in ipairs(upgradeSetsLater) do table.insert(badgeSets, u.set) end
        verdict = "KEEP_LATER"
        verdictLabel = "Keep for Lvl " .. tostring(parsed.reqLvl)
        verdictColor = { 0.4, 0.7, 1.0 }
        arrowType = "blue"
    elseif #keepSetsOwned > 0 then
        for _, u in ipairs(keepSetsOwned) do table.insert(badgeSets, u.set) end
        verdict = "KEEP_SET"
        verdictLabel = "In Best Owned Set"
        verdictColor = { 0.25, 0.9, 0.75 }
        arrowType = nil
    else
        -- Not needed by any of the 4 sets -> Decide DE vs AH vs Vendor
        local vendorPrice = parsed.sellPrice or 0
        local ahVal, deVal = self:GetTSMPrices(itemLink, parsed.id)
        local profs = self:GetPlayerProfessions()
        local canDE = (profs["enchanting"] ~= nil) and (parsed.quality >= 2)
        local ahMin = cfg.ahMinGoldCopper or 5000
        local ahMult = cfg.ahVendorMultiplier or 2.0
        local deMult = cfg.deVendorMultiplier or 1.15

        if canDE and cfg.preferDEOverVendor and deVal > (vendorPrice * deMult) and (parsed.isBoP or deVal >= ahVal) then
            verdict = "DE"
            verdictLabel = "Disenchant"
            verdictColor = { 0.78, 0.45, 1.0 }
        elseif (not parsed.isBoP) and ahVal >= ahMin and ahVal >= (vendorPrice * ahMult) then
            verdict = "AH"
            verdictLabel = "Auction House"
            verdictColor = { 1.0, 0.82, 0.15 }
        elseif canDE and parsed.isBoP and deVal > 0 and vendorPrice == 0 then
            verdict = "DE"
            verdictLabel = "Disenchant"
            verdictColor = { 0.78, 0.45, 1.0 }
        else
            verdict = "VENDOR"
            verdictLabel = "Vendor / Trash"
            verdictColor = { 0.55, 0.6, 0.68 }
        end
    end

    local result = {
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
