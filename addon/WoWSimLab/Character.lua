-- WoWSimLab: Character.lua
-- Reads talents, professions, reputations and buffs. WoW Forever runs on the modern client, which no longer has the
-- Classic functions (GetTalentInfo, GetSkillLineInfo, GetFactionInfo, UnitBuff); older clients have only those.
-- The Forever calls are the ones the WowSims exporter addon uses. tests/check_addon.mjs runs this file with both.
WoWSimLab = WoWSimLab or {}

local Character = {}
WoWSimLab.Character = Character

local cachedPoints -- talents are asked for with every item score, so keep them until they change

function Character:Reset() cachedPoints = nil end

-- RegisterEvent stops the whole file with an error when the client does not know the event
function Character.RegisterEvents(frame, events)
    for _, event in ipairs(events) do pcall(frame.RegisterEvent, frame, event) end
end

local function ActiveTalentConfig()
    local id
    if C_ClassTalents and C_ClassTalents.GetActiveConfigID then id = C_ClassTalents.GetActiveConfigID() end
    if not id and C_SpecializationInfo and C_SpecializationInfo.GetCombatConfigIDForSpecGroup then
        local group = C_SpecializationInfo.GetActiveSpecGroup and C_SpecializationInfo.GetActiveSpecGroup() or 1
        id = C_SpecializationInfo.GetCombatConfigIDForSpecGroup(group)
    end
    return id
end

-- { [talent definition id] = rank }, or nil when the client cannot say
local function ModernRanks()
    if not C_Traits or not C_Traits.GetConfigInfo then return nil end
    local config = ActiveTalentConfig()
    local info = config and C_Traits.GetConfigInfo(config)
    if not info or not info.treeIDs then return nil end
    local ranks = {}
    for _, tree in ipairs(info.treeIDs) do
        for _, nodeID in ipairs(C_Traits.GetTreeNodes(tree) or {}) do
            local node = C_Traits.GetNodeInfo(config, nodeID)
            local rank = node and (node.currentRank or node.ranksPurchased) or 0
            if rank > 0 and node.activeEntry then
                local entry = C_Traits.GetEntryInfo(config, node.activeEntry.entryID)
                if entry and entry.definitionID then ranks[entry.definitionID] = rank end
            end
        end
    end
    return ranks
end

-- Points per tree in the order of the site's talent trees: points[tree][talent]. nil when unknown.
function Character:TalentPoints()
    if cachedPoints then return cachedPoints end
    local _, class = UnitClass("player")
    local trees = WoWSimLab_Data and WoWSimLab_Data.talents and WoWSimLab_Data.talents[class]
    if not trees then return nil end
    local ok, ranks = pcall(ModernRanks)
    if not ok then ranks = nil end
    if not ranks and not GetTalentInfo then return nil end
    local points, sum = {}, 0
    for t, tree in ipairs(trees) do
        points[t] = {}
        for i, talent in ipairs(tree.talents) do
            local rank
            if ranks then rank = ranks[talent.id] else rank = select(5, GetTalentInfo(t, i)) end
            points[t][i] = tonumber(rank) or 0
            sum = sum + points[t][i]
        end
    end
    if sum > 0 then cachedPoints = points end -- while logging in the client still answers 0 for everything
    return points
end

function Character:TalentRank(tree, index)
    local points = self:TalentPoints()
    return points and points[tree] and points[tree][index] or 0
end

-- The talents taken ({ tree, name, rank, id }), the points per tree ("0-21-0") and every point ("0000-5050-0000")
function Character:Talents()
    local list, totals, full = {}, {}, {}
    local points = self:TalentPoints()
    if not points then return list, "", "" end
    local _, class = UnitClass("player")
    for t, tree in ipairs(WoWSimLab_Data.talents[class]) do
        local sum = 0
        for i, talent in ipairs(tree.talents) do
            local rank = points[t][i]
            sum = sum + rank
            if rank > 0 then table.insert(list, { tree = tree.name, name = talent.name, rank = rank, id = talent.id }) end
        end
        totals[t], full[t] = tostring(sum), table.concat(points[t])
    end
    return list, table.concat(totals, "-"), table.concat(full, "-")
end

local PROFESSION_LINES = {
    [164] = "blacksmithing", [165] = "leatherworking", [171] = "alchemy", [182] = "herbalism", [186] = "mining", [197] = "tailoring",
    [202] = "engineering", [333] = "enchanting", [393] = "skinning", [129] = "first aid", [185] = "cooking", [356] = "fishing"
}
local IS_PROFESSION = {}
for _, id in pairs(PROFESSION_LINES) do IS_PROFESSION[id] = true end

-- { id, name, skill, max }, main professions first
function Character:Professions()
    local out = {}
    if GetProfessions and GetProfessionInfo then
        local found = { GetProfessions() } -- has gaps: a missing profession is nil
        for n = 1, 10 do
            if found[n] then
                local name, _, skill, max, _, _, line = GetProfessionInfo(found[n])
                local id = PROFESSION_LINES[line] or (name and IS_PROFESSION[name:lower()] and name:lower())
                if id then table.insert(out, { id = id, name = name, skill = tonumber(skill) or 0, max = tonumber(max) or 300 }) end
            end
        end
    elseif GetNumSkillLines and GetSkillLineInfo then
        for i = 1, GetNumSkillLines() or 0 do
            local name, isHeader, _, skill, _, _, max = GetSkillLineInfo(i)
            if name and not isHeader and IS_PROFESSION[name:lower()] then
                table.insert(out, { id = name:lower(), name = name, skill = tonumber(skill) or 0, max = tonumber(max) or 300 })
            end
        end
    end
    return out
end

local STANDINGS = { "Hated", "Hostile", "Unfriendly", "Neutral", "Friendly", "Honored", "Revered", "Exalted" }
-- The factions the site asks about, by id: they count even when their group is folded in the reputation window
local SITE_FACTIONS = {
    [510] = "The Defilers", [509] = "The League of Arathor", [889] = "Warsong Outriders", [890] = "Silverwing Sentinels",
    [729] = "Frostwolf Clan", [730] = "Stormpike Guard", [529] = "Argent Dawn", [576] = "Timbermaw Hold",
    [270] = "Zandalar Tribe", [609] = "Cenarion Circle", [59] = "Thorium Brotherhood"
}

-- { [faction] = "Honored" }
function Character:Reputations()
    local out = {}
    if C_Reputation and C_Reputation.GetNumFactions and C_Reputation.GetFactionDataByIndex then
        for i = 1, C_Reputation.GetNumFactions() or 0 do
            local f = C_Reputation.GetFactionDataByIndex(i)
            if f and f.name and f.reaction and (not f.isHeader or f.isHeaderWithRep) then out[f.name] = STANDINGS[f.reaction] or "Neutral" end
        end
    elseif GetNumFactions and GetFactionInfo then
        for i = 1, GetNumFactions() or 0 do
            local name, _, standing, _, _, _, _, _, isHeader = GetFactionInfo(i)
            if name and not isHeader and standing then out[name] = STANDINGS[standing] or "Neutral" end
        end
    end
    if C_Reputation and C_Reputation.GetFactionDataByID then
        for id, name in pairs(SITE_FACTIONS) do
            local f = C_Reputation.GetFactionDataByID(id)
            if f and f.reaction then out[name] = STANDINGS[f.reaction] or "Neutral" end
        end
    end
    return out
end

-- { { name, spellId } }
function Character:Buffs()
    local out = {}
    for i = 1, 40 do
        local name, spellId, _
        if C_UnitAuras and C_UnitAuras.GetBuffDataByIndex then
            local aura = C_UnitAuras.GetBuffDataByIndex("player", i)
            if aura then name, spellId = aura.name, aura.spellId end
        elseif UnitBuff then
            name, _, _, _, _, _, _, _, _, spellId = UnitBuff("player", i)
        end
        if not name then break end
        table.insert(out, { name = name, spellId = spellId })
    end
    return out
end

-- Which game functions this client has. Exported, so an empty field can be explained without guessing.
function Character:ClientInfo()
    local out = {}
    local function has(label, value) out[label] = value ~= nil end
    has("C_Traits", C_Traits)
    has("C_ClassTalents.GetActiveConfigID", C_ClassTalents and C_ClassTalents.GetActiveConfigID)
    has("C_SpecializationInfo.GetCombatConfigIDForSpecGroup", C_SpecializationInfo and C_SpecializationInfo.GetCombatConfigIDForSpecGroup)
    has("GetTalentInfo", GetTalentInfo)
    has("GetProfessions", GetProfessions)
    has("GetSkillLineInfo", GetSkillLineInfo)
    has("C_Reputation.GetFactionDataByIndex", C_Reputation and C_Reputation.GetFactionDataByIndex)
    has("GetFactionInfo", GetFactionInfo)
    has("UnitPVPRank", UnitPVPRank)
    has("C_UnitAuras.GetBuffDataByIndex", C_UnitAuras and C_UnitAuras.GetBuffDataByIndex)
    local _, build, _, interface = GetBuildInfo and GetBuildInfo()
    out.build, out.interface = build, interface
    return out
end
