-- WoWSimLab: Catalog.lua
-- Every item of the site (Items.lua, written from the page's own data), who can use it, and the best ones for a slot.
-- Mirrors calculateItemScore() and listItemsForSlot() from index.html; tests/check_addon.mjs compares the lists with the page's.
-- Also the gear links that the site and this addon both read and write.
WoWSimLab = WoWSimLab or {}

local Catalog = {}
WoWSimLab.Catalog = Catalog

local EQUIP = { "HEAD", "NECK", "SHOULDER", "BODY", "CHEST", "WAIST", "LEGS", "FEET", "WRIST", "HAND", "FINGER", "TRINKET", "WEAPON", "SHIELD",
    "RANGED", "CLOAK", "2HWEAPON", "BAG", "TABARD", "ROBE", "WEAPONMAINHAND", "WEAPONOFFHAND", "HOLDABLE", "AMMO", "THROWN", "RANGEDRIGHT", "QUIVER", "RELIC" }
local ARMOR_RANK = { Cloth = 1, Leather = 2, Mail = 3, Plate = 4 }
local BODY = { [1] = true, [3] = true, [5] = true, [20] = true, [6] = true, [7] = true, [8] = true, [9] = true, [10] = true }
local LISTS = { ring1 = "finger", ring2 = "finger", trinket1 = "trinket", trinket2 = "trinket" }
local PARTNER = { ring1 = "ring2", ring2 = "ring1", trinket1 = "trinket2", trinket2 = "trinket1", mainhand = "offhand", offhand = "mainhand" }
Catalog.PARTNER = PARTNER

local function Split(text, sep)
    local out, at = {}, 1
    while true do
        local to = text:find(sep, at, true)
        out[#out + 1] = text:sub(at, to and to - 1)
        if not to then return out end
        at = to + #sep
    end
end

local function Lines(block)
    local out = {}
    for line in (block or ""):gmatch("[^\r\n]+") do out[#out + 1] = line end
    return out
end

local function Stats(text)
    local out = {}
    for k, v in text:gmatch("(%a%w*)=([%-%d%.]+)") do out[k] = tonumber(v) end
    return out
end

local function Words(text)
    if text == "" then return nil end
    local out = {}
    for w in text:gmatch("%S+") do out[tonumber(w) or w] = true end
    return out
end

-- =========================================================================
-- Reading Items.lua: a slot when it is first needed
-- =========================================================================
local icons, sourceLines, versionLines
local sources, versions, lists, byId = {}, {}, {}, {}

local function Source(n)
    if not sources[n] then
        sourceLines = sourceLines or Lines(WoWSimLab_Items.sources)
        local f = Split(sourceLines[n], "|")
        sources[n] = { cat = f[1], minLvl = tonumber(f[2]), side = tonumber(f[3]), bop = f[4] == "1", class = tonumber(f[5]), races = tonumber(f[6]),
            prof = f[7] ~= "" and f[7] or nil, quest = tonumber(f[8]) or 0, detail = f[9] }
    end
    return sources[n]
end

local function Versions(n)
    if not versions[n] then
        versionLines = versionLines or Lines(WoWSimLab_Items.versions)
        local out = {}
        for _, part in ipairs(Split(versionLines[n], ";")) do
            local f = Split(part, ",")
            out[#out + 1] = { id = tonumber(f[1]), name = f[2], stats = Stats(f[3]), caster = f[4] == "1" }
        end
        versions[n] = out
    end
    return versions[n]
end

local function ReadItem(line, n)
    local f = Split(line, "|")
    icons = icons or Lines(WoWSimLab_Items.icons)
    local item = {
        id = tonumber(f[1]), name = f[2], icon = icons[tonumber(f[3])], quality = tonumber(f[4]), ilvl = tonumber(f[5]), reqLvl = tonumber(f[6]),
        classID = tonumber(f[7]), subclassID = tonumber(f[8]), inv = tonumber(f[9]), armorType = f[10] ~= "" and f[10] or nil,
        unique = f[11]:find("U", 1, true) ~= nil, twice = f[11]:find("2", 1, true) ~= nil, isBoP = f[11]:find("P", 1, true) ~= nil, isBoE = f[11]:find("E", 1, true) ~= nil,
        group = f[12] ~= "" and f[12] or nil, speed = tonumber(f[15]) or 0, stats = Stats(f[16]), versions = f[17] ~= "" and Versions(tonumber(f[17])) or nil,
        casterDps = tonumber(f[18]), setId = tonumber(f[19]), classes = Words(f[20]), races = tonumber(f[21]), faction = tonumber(f[22]),
        reqProf = f[23] ~= "" and f[23] or nil, craft = f[24] ~= "" and f[24] or nil, sources = {}, summary = f[26], n = n,
    }
    item.stats.Armor, item.stats.dps = tonumber(f[13]) or 0, tonumber(f[14]) or 0
    for w in f[25]:gmatch("%d+") do item.sources[#item.sources + 1] = Source(tonumber(w)) end
    item.is2H, item.isShield, item.equipLoc = item.inv == 17, item.inv == 14, "INVTYPE_" .. (EQUIP[item.inv] or "")
    return item
end

-- All items that go into a slot, in the order of the site
function Catalog:Items(slot)
    local name = LISTS[slot] or slot
    if not lists[name] then
        local out = {}
        if name == "offhand" then self:Items("mainhand") end -- weapons for either hand are written there
        for n, line in ipairs(Lines(WoWSimLab_Items and WoWSimLab_Items.slots[name])) do
            local item = byId[tonumber(line)] or ReadItem(line, n)
            byId[item.id] = item
            out[n] = item
            if name == "offhand" then item.offN = n end
        end
        lists[name] = out
    end
    return lists[name]
end

function Catalog:Find(slot, id)
    if not id or id == 0 then return nil end
    self:Items(slot)
    local item = byId[id]
    if not item then return nil end
    for _, s in ipairs(WoWSimLab.Scoring.EQUIPLOC_TO_SLOTS[item.equipLoc] or {}) do if s == slot then return item end end
end

function Catalog:GetIcon(item)
    local byGame = C_Item and C_Item.GetItemIconByID or GetItemIcon
    return byGame and byGame(item.id) or ("Interface\\Icons\\" .. (item.icon or "INV_Misc_QuestionMark"))
end

-- =========================================================================
-- Who is asking
-- =========================================================================
local function Plain(text) return (tostring(text or ""):lower():gsub("[^a-z]", "")) end

function Catalog:RaceKey(name, faction)
    local plain = Plain(name)
    if plain == "scourge" or plain == "forsaken" then return "undead" end
    for key, r in pairs(WoWSimLab_Items.races) do if Plain(key) == plain or Plain(r.name) == plain then return key end end
    if plain:find("skyborne", 1, true) then return faction == "Alliance" and "high_order_skyborne" or "windshaper_skyborne" end
end

function Catalog:Me()
    local _, class = UnitClass("player")
    local raceName, raceFile = UnitRace("player")
    local side = UnitFactionGroup and UnitFactionGroup("player")
    class = (class or "SHAMAN"):upper()
    local race = self:RaceKey(raceFile, side) or self:RaceKey(raceName, side) or "orc"
    local faction = WoWSimLab_Items.races[race].faction or side
    return { class = class, classID = WoWSimLab_Items.classIds[class], race = race, side = faction == "Alliance" and 1 or 2, profs = WoWSimLab.Scoring:GetPlayerProfessions() }
end

-- Drop chances (Drops.lua), as on the site: { name, pct, kills, from }
local drops
local function Drops(id)
    if not drops then
        drops = {}
        for line in (WoWSimLab_Drops or ""):gmatch("[^\n]+") do
            local f, list = Split(line, "|"), {}
            for i = 2, #f, 4 do list[#list + 1] = { name = f[i], pct = tonumber(f[i + 1]), kills = tonumber(f[i + 2]), from = f[i + 3] or "" } end
            drops[tonumber(f[1])] = list
        end
    end
    return drops[id]
end

local function Pct(pct) return ("%g%%"):format(pct >= 10 and math.floor(pct + 0.5) or math.floor(pct * 10 + 0.5) / 10) end

-- Behind the source in the planner
function Catalog:DropShort(id, source)
    local list = source and Drops(id)
    if not list then return "" end
    local detail = source.detail
    local name = (detail:find("^Raid: ") or detail:find("^Dungeon: ") or detail:find("^Dungeon BoE: ")) and detail:match(".* %(([^()]*)%)$") or detail:match("^World BoE: (.-) %(")
    for _, d in ipairs(list) do
        if d.name == name then
            if d.pct == 0 then return "not seen in " .. d.kills .. " kills" end
            return (d.kills > 0 and "" or "about ") .. Pct(d.pct) .. (d.from ~= "" and " from " .. d.from or " drop")
        end
    end
    return ""
end

-- In the tooltip: every creature once, the best first: { who, text }
function Catalog:DropLines(id)
    local seen, order, out = {}, {}, {}
    for _, d in ipairs(Drops(id) or {}) do
        local who = d.from ~= "" and d.from or d.name
        if not seen[who] then seen[who] = true; order[#order + 1] = { who, d } end
    end
    table.sort(order, function(a, b) if a[2].pct ~= b[2].pct then return a[2].pct > b[2].pct end return a[1] < b[1] end)
    for i = 1, math.min(3, #order) do
        local d = order[i][2]
        out[i] = { order[i][1], d.pct == 0 and "not seen in " .. d.kills .. " kills" or d.kills > 0 and Pct(d.pct) .. " (" .. d.kills .. " kills)" or "about " .. Pct(d.pct) .. " (not measured)" }
    end
    return out
end

-- The gear sources that are ticked, as on the site: everything but raids to start with
function Catalog:Sources()
    WoWSimLabDB = WoWSimLabDB or {}
    if not WoWSimLabDB.gearSources then WoWSimLabDB.gearSources = { world = true, quest = true, dungeon = true, crafted = true, pvp = true, rep = true, vendor = true } end
    return WoWSimLabDB.gearSources
end

-- =========================================================================
-- Can this character use it, and from which level
-- =========================================================================
-- Returns nil when the item is of no use at all, else { reqLvl, later = higher level, prof = profession missing, source }
function Catalog:Check(item, slot, level, setDef, me, opts)
    local rules = WoWSimLab_Data.classArmorRules[me.class]
    local spec = setDef.specKey
    local tank = spec == "protection" or spec == "bear" or spec == "SHAMAN_TANK_CUSTOM"
    if tank then for _, id in ipairs(WoWSimLab_Data.notForTanks or {}) do if id == item.id then return nil end end end
    local function raceFits(mask) return not mask or (" " .. WoWSimLab_Items.raceMasks[mask] .. " "):find(" " .. me.race .. " ", 1, true) ~= nil end
    if item.classes and not item.classes[me.classID] then return nil end
    if not raceFits(item.races) then return nil end

    local need = item.reqLvl
    if item.classID == 2 then
        local from = WoWSimLab_Items.wield[me.class][me.race] and WoWSimLab_Items.wield[me.class][me.race][item.subclassID]
        if not from then return nil end
        need = math.max(need, from)
        if slot == "offhand" or item.inv == 22 then
            local dual = WoWSimLab_Data.dualWield[me.class]
            if not dual then return nil end
            need = math.max(need, dual)
        end
    end
    if item.isShield and not rules.canShield then return nil end
    if item.inv == 15 or item.inv == 25 or item.inv == 26 then
        if me.class == "PALADIN" or me.class == "SHAMAN" or me.class == "DRUID" then return nil end
        if (me.class == "PRIEST" or me.class == "MAGE" or me.class == "WARLOCK") and item.subclassID ~= 19 then return nil end
        if me.class == "HUNTER" and item.subclassID == 16 and not (spec or ""):find("melee") then return nil end
    end

    local rank = item.armorType and ARMOR_RANK[item.armorType]
    if rank then
        local now = ARMOR_RANK[level >= 40 and rules.over40 or rules.under40]
        if rank > ARMOR_RANK[rules.over40] then return nil end
        if rank > now then need = math.max(need, 40)
        elseif BODY[item.inv] and not setDef.utility and WoWSimLab.Scoring:GetDB().primaryArmorOnly and not WoWSimLab.Scoring:IsCasterOrHealer(setDef)
            and rank < (now >= 3 and now - 1 or now) then return nil end
    end
    if item.faction and item.faction ~= me.side then return nil end
    if item.reqProf and not me.profs[item.reqProf] then return { reqLvl = need, prof = item.reqProf } end

    -- Where it comes from: a quest for this class, side and race, a recipe this character can use, a ticked source
    local open, quest, sameQuest = {}, nil, true
    for _, s in ipairs(item.sources) do
        if (s.side == 0 or s.side == 3 or s.side == me.side) and (s.class == 0 or math.floor(s.class / 2 ^ (me.classID - 1)) % 2 == 1) and raceFits(s.races) then
            open[#open + 1] = s
            if math.max(item.reqLvl, s.minLvl) <= level then
                quest = quest or s.quest
                sameQuest = sameQuest and s.quest == quest
            end
        end
    end
    if #open == 0 then return nil end
    item.quest = sameQuest and quest ~= 0 and quest or nil -- of the rewards of one quest you can have only one
    local lowest, missing, able = nil, nil, {}
    for _, s in ipairs(open) do
        if s.prof and (s.bop or not opts.otherProfs) and not me.profs[s.prof] then missing = s.prof else able[#able + 1] = s end
        lowest = math.min(lowest or s.minLvl, s.minLvl)
    end
    if #able == 0 then return { reqLvl = math.max(need, lowest), later = math.max(need, lowest) > level, prof = missing, source = open[1] } end
    local first, now
    for _, s in ipairs(able) do
        if opts.anySource or self:Sources()[s.cat] then
            if not first or s.minLvl < first.minLvl then first = s end
            if not now and math.max(need, s.minLvl) <= level then now = s end
        end
    end
    if not first then return nil end
    need = math.max(need, first.minLvl)
    return { reqLvl = need, later = need > level, source = now or first }
end

-- =========================================================================
-- Scores
-- =========================================================================
local function Parsed(item, version)
    item.parsed = item.parsed or {}
    local key = version and version.id or 0
    if not item.parsed[key] then
        local stats = item.stats
        if version then
            stats = {}
            for _, from in ipairs({ item.stats, version.stats }) do for k, v in pairs(from) do stats[k] = (stats[k] or 0) + v end end
            if version.caster and item.casterDps then stats.dps = item.casterDps end
        end
        item.parsed[key] = { id = item.id, name = item.name, quality = item.quality, ilvl = item.ilvl, reqLvl = item.reqLvl, itemSubType = item.armorType or "", equipLoc = item.equipLoc,
            slots = WoWSimLab.Scoring.EQUIPLOC_TO_SLOTS[item.equipLoc], is2H = item.is2H, isShield = item.isShield, speed = item.speed, classID = item.classID, subclassID = item.subclassID,
            isUnique = item.unique, uniqueGroup = item.group, setId = item.setId, stats = stats, item = item, version = version }
    end
    item.parsed[key].quest = item.quest
    return item.parsed[key]
end

-- The version of a random-stats item that counts: the chosen one, else the best for these weights
function Catalog:Version(item, w, slot, chosen)
    local best, top
    local dpsW = (slot == "offhand" and item.classID == 2) and (w.ohDps or (w.dps or 0) * 0.5) or ((item.inv == 15 or item.inv == 25 or item.inv == 26) and (w.rangedDps or 0) or (w.dps or 0))
    for _, v in ipairs(item.versions or {}) do
        if v.id == chosen then return v end
        local score = WoWSimLab.Scoring.ScoreStats(v.stats, w, true)
        if v.caster and item.casterDps and item.stats.dps > 0 then score = score - (item.stats.dps - item.casterDps) * dpsW end
        if not top or score > top then best, top = v, score end
    end
    return top and top > 0 and best or nil
end

-- An item as the scoring wants it. copy: a second one of the same item
function Catalog:Entry(item, slot, w, chosen, copy)
    return { parsed = Parsed(item, self:Version(item, w, slot, chosen)), location = "catalog", bag = item.id, slot = copy or 1 }
end

-- An item of the player as the planner sees it, so that both always give it the same score: { stats, speed, setId }. Without
-- reading a whole slot for it. Nothing for an item the site does not list, or a random enchantment it does not know
local known = {}
function Catalog:Known(id, name, slots)
    if known[id] == nil then
        known[id] = byId[id] or false
        local block = not known[id] and WoWSimLab_Items and slots[1] and WoWSimLab_Items.slots
        for _, slot in ipairs(block and { slots[1], "mainhand", "offhand" } or {}) do
            local text = block[LISTS[slot] or slot] or ""
            local from = text:sub(1, #tostring(id) + 1) == id .. "|" and 1 or select(2, text:find("\n" .. id .. "|", 1, true))
            if from then
                if from > 1 then from = from - #tostring(id) end
                known[id] = ReadItem(text:sub(from, (text:find("[\r\n]", from) or 0) - 1), 0)
                break
            end
        end
    end
    local item = known[id]
    if not item then return nil end
    if not item.versions then return Parsed(item) end
    local version = self:VersionByName(item, name)
    for _, v in ipairs(version and item.versions or {}) do if v.id == version then return Parsed(item, v) end end
end

-- A planned set as a whole: total score, and the planner and the pieces it was made of. gear: { slot = item id }
function Catalog:Total(gear, picked, setDef, level, without)
    local planner, set = WoWSimLab.Scoring:NewPlanner(setDef, level), {}
    local w = WoWSimLab.Scoring:GetWeightsForSet(setDef, level)
    for _, slot in ipairs(WoWSimLab.Scoring.SLOT_ORDER) do
        local item = slot ~= without and self:Find(slot, gear[slot])
        if item then set[slot] = planner.candidate(self:Entry(item, slot, w, picked[item.id]), slot) end
    end
    return planner.total(set), planner, set
end

local function Round(x) return math.max(0, math.floor(x * 10 + 0.5) / 10) end

-- The place of a score among all items of the game this character could wear there at a level: 1 is the best in slot.
-- As on the site: every source counts, but not what needs a profession you do not have. Two-handers are ranked apart.
-- Returns the place, and how close the score comes to the best (0 to 1).
local ranked = {}
function Catalog:Rank(parsed, setDef, level, score)
    local slot = parsed.slots[1]
    local w, S = WoWSimLab.Scoring:GetWeightsForSet(setDef, level), WoWSimLab.Scoring
    local me, key = self:Me(), {}
    for p in pairs(me.profs) do key[#key + 1] = p end
    for k, v in pairs(w) do key[#key + 1] = k .. "=" .. tostring(v) end
    table.sort(key)
    key = table.concat({ slot, tostring(parsed.is2H and true or false), level, setDef.specKey or "", setDef.weaponSetup or "", S:GetHitLimit(level, setDef.specKey or "", setDef), S:GetConditionKey(), tostring(S:GetDB().primaryArmorOnly), table.concat(key, ",") }, "|")
    local list = ranked[key]
    if not list then
        list = { top = 0 }
        local planner, unique = S:NewPlanner(setDef, level), {}
        for _, item in ipairs(self:Items(slot)) do
            if (item.is2H and true or false) == (parsed.is2H and true or false) and item.reqLvl <= level then
                local can = self:Check(item, slot, level, setDef, me, { anySource = true, otherProfs = true })
                if can and not can.prof and can.reqLvl <= level then
                    local points = planner.candidate(self:Entry(item, slot, w), slot).score
                    local twin = item.unique and unique[item.name:lower()] -- unique items with one name share a place: the best one's
                    if twin then
                        if points > twin[1] then twin[1], twin[2] = points, item.id end
                    elseif points > 0 then
                        list[#list + 1] = { points, item.id }
                        if item.unique then unique[item.name:lower()] = list[#list] end
                    end
                    list.top = math.max(list.top, points)
                end
            end
        end
        ranked[key] = list
    end
    local rank = 1
    for _, e in ipairs(list) do if e[1] > score + 0.05 and e[2] ~= parsed.id then rank = rank + 1 end end
    return rank, rank == 1 and 1 or math.min(1, score / list.top)
end

-- Every item for a slot, best first: { item, version, score, rank, pct, reqLvl, later, prof, source }
-- opts: gear, versions, anySource, otherProfs, twins (also weaker unique items with the same name)
function Catalog:List(slot, level, setDef, opts)
    local me = self:Me()
    local w = WoWSimLab.Scoring:GetWeightsForSet(setDef, level)
    local without, planner, set = self:Total(opts.gear or {}, opts.versions or {}, setDef, level, slot)
    local out, best = {}, 0
    for n, item in ipairs(self:Items(slot)) do
        local can = self:Check(item, slot, level, setDef, me, opts)
        if can then
            local entry = self:Entry(item, slot, w, (opts.versions or {})[item.id])
            can.item, can.n, can.version, can.score = item, n, entry.parsed.version, 0
            if not can.prof then
                set[slot] = planner.candidate(entry, slot)
                if set[slot].score > 0 then can.score = Round(planner.total(set) - without) end
            end
            can.bad = can.later or can.prof ~= nil
            if not can.bad and can.score > best then best = can.score end
            out[#out + 1] = can
        end
    end
    table.sort(out, function(a, b)
        if a.bad ~= b.bad then return b.bad end
        if a.score ~= b.score then return a.score > b.score end
        if a.item.ilvl ~= b.item.ilvl then return a.item.ilvl > b.item.ilvl end
        return a.n < b.n
    end)
    local seen, shown, rank = {}, {}, 0
    for _, e in ipairs(out) do
        local name = e.item.name:lower()
        local again = e.item.unique and seen[name] -- a weaker one with the name of a unique item takes no place of its own
        if e.bad then e.rank, e.pct = 0, 0
        else
            if not again then rank = rank + 1 end
            e.share = best > 0 and e.score / best or 1
            e.rank, e.pct = again and rank + 1 or rank, best > 0 and math.floor(e.score / best * 100 + 0.5) or 100
        end
        if opts.twins or not again then shown[#shown + 1] = e end
        seen[name] = true
    end
    return shown
end

-- The best set of all items that are open to this character: { slot = item id }
function Catalog:BestSet(setDef, level, opts)
    local Scoring, me, entries, added = WoWSimLab.Scoring, self:Me(), {}, {}
    local done = {}
    for _, slot in ipairs(Scoring.SLOT_ORDER) do
        local name = LISTS[slot] or slot
        if not done[name] then
            done[name] = true
            local groups = { {}, {} } -- two-handers apart: they are chosen against a pair
            for _, item in ipairs(self:Items(slot)) do
                local can = self:Check(item, slot, level, setDef, me, opts)
                if can and not can.later and not can.prof then
                    local setup = slot == "mainhand" and (item.is2H and "twohand" or not Scoring:CanDualWield(level) and "shield") or nil
                    local w = Scoring:GetWeightsForSet(setDef, level, setup)
                    local entry = self:Entry(item, slot, w, (opts.versions or {})[item.id])
                    local group = groups[item.is2H and 2 or 1]
                    group[#group + 1] = { entry = entry, item = item, score = Scoring.ScoreInSlot(entry.parsed, setDef, level, slot, w), n = #group }
                end
            end
            for _, list in ipairs(groups) do
                table.sort(list, function(a, b)
                    if a.score ~= b.score then return a.score > b.score end
                    if a.item.ilvl ~= b.item.ilvl then return a.item.ilvl > b.item.ilvl end
                    return a.n < b.n
                end)
                for n, c in ipairs(list) do
                    if c.score > 0 and (n <= 12 or (c.item.setId and c.score > list[1].score * 0.5)) and not added[c.item.id] then
                        added[c.item.id] = true
                        entries[#entries + 1] = c.entry
                        if c.item.twice then entries[#entries + 1] = { parsed = c.entry.parsed, location = "catalog", bag = c.item.id, slot = 2 } end
                    end
                end
            end
        end
    end
    local gear = {}
    for slot, c in pairs((Scoring:PlanSet(setDef, entries, level))) do gear[slot] = c.entry.parsed.id end
    return gear
end

-- What cannot be worn together with an item in this slot: { slot, ... }
function Catalog:Clashes(gear, slot, item)
    local out = {}
    for _, other in ipairs(WoWSimLab.Scoring.SLOT_ORDER) do
        local b = other ~= slot and self:Find(other, gear[other])
        if b and ((b.id == item.id and not item.twice) or (b.unique and item.unique and b.name == item.name) or (b.group and b.group == item.group) or (b.quest and b.quest == item.quest)
            or (slot == "mainhand" and other == "offhand" and item.is2H) or (slot == "offhand" and other == "mainhand" and b.is2H)) then out[#out + 1] = other end
    end
    return out
end

-- The version in a full item name: "Captain's Breastplate of Healing"
function Catalog:VersionByName(item, fullName)
    local full = (fullName or ""):lower()
    for _, v in ipairs(item.versions or {}) do if full == (item.name .. " " .. v.name):lower() then return v.id end end
end

-- =========================================================================
-- Gear links: https://jcbasso.github.io/wowsim/#gear=class/spec/race/code. The code is that of Wowhead's gear planner:
-- six bits per character, the leading bits of a number say how many characters follow
-- =========================================================================
local function Has(flags, bit) return math.floor(flags / bit) % 2 == 1 end

function Catalog:Encode(level, talents, items)
    local L, out = WoWSimLab_Items.link, { 5 }
    local function num(value)
        local lead = 0
        for length = 1, 5 do
            if value < 2 ^ (5 * length) then
                for k = length - 1, 0, -1 do out[#out + 1] = math.floor(value / 64 ^ k) % 64 + (k == length - 1 and lead or 0) end
                return
            end
            value = value - 2 ^ (5 * length)
            lead = math.floor((64 + lead) / 2)
        end
    end
    num(L.env); num(0); num(level)
    local trees = Split(talents or "", "-")
    for t = 1, 3 do
        local digits = (trees[t] or ""):gsub("0+$", "")
        num(#digits)
        for at = 1, #digits, 7 do
            local n = 0
            for d in digits:sub(at, at + 6):gmatch("%d") do n = n * 8 + tonumber(d) end
            num(n)
        end
    end
    num(0); num(0); num(#items)
    table.sort(items, function(a, b) return a.slot < b.slot end)
    for _, i in ipairs(items) do
        num((i.suffix and 128 or 0) + (i.enchant and 1 or 0)); num(i.slot); num(i.id)
        if i.suffix then num(math.abs(i.suffix) * 2 + (i.suffix < 0 and 1 or 0)) end
        if i.enchant then num(i.enchant) end
    end
    local text = {}
    for n, c in ipairs(out) do text[n] = L.alphabet:sub(c + 1, c + 1) end
    text = table.concat(text)
    return text:sub(-1) == "_" and text .. "A" or text
end

function Catalog:Decode(code)
    local L, at = WoWSimLab_Items.link, 1
    if code:sub(1, 1) ~= "F" then return nil end
    local function char()
        at = at + 1
        local c = code:sub(at, at)
        return c ~= "" and (L.alphabet:find(c, 1, true) or 1) - 1 or 0
    end
    local function num()
        local c, more = char(), 0
        while more < 5 and Has(c, 2 ^ (5 - more)) do more = more + 1 end
        local value, offset = more < 5 and c % 2 ^ (5 - more) or 0, 0
        for n = 1, more do offset = offset + 2 ^ (5 * n); value = value * 64 + char() end
        return math.floor(value + offset)
    end
    local env = num(); num()
    local level, trees, items = num(), {}, {}
    for t = 1, 3 do
        local digits, count = "", math.min(60, num())
        while count > 0 do
            local group, packed = "", num()
            while count > 0 and #group < 7 do group = ("%d"):format(packed % 8) .. group; packed = math.floor(packed / 8); count = count - 1 end
            digits = digits .. group
        end
        trees[t] = digits
    end
    for _ = 1, 2 do at = at + num() end
    for _ = 1, math.min(40, num()) do
        if at > #code then break end
        local flags = num()
        local i = { slot = num(), id = num() }
        if Has(flags, 128) then local n = num(); i.suffix = Has(n, 1) and -math.floor(n / 2) or math.floor(n / 2) end
        if Has(flags, 64) then num() end
        if Has(flags, 32) then num() end
        for _ = 1, math.floor(flags / 4) % 8 do num() end
        for _ = 1, flags % 4 do local e = num(); i.enchant = i.enchant or e end
        items[#items + 1] = i
    end
    return { level = level, talents = env == L.env and table.concat(trees, "-") or "", items = items }
end

-- The spec of the site a set stands for ("tank" for a Shaman's Warden set)
function Catalog:SiteSpec(setDef)
    local class, any = self:Me().class, nil
    local key = (setDef.specKey or ""):gsub("melee$", "")
    for id, own in pairs(WoWSimLab_Items.specs[class]) do
        if own == key or id == key then return id end
        any = any or id
    end
    return any
end

-- plan: { gear, versions, enchants = { slot = enchant id }, talents }
function Catalog:Link(plan, setDef, level)
    local me, items, w = self:Me(), {}, WoWSimLab.Scoring:GetWeightsForSet(setDef, level)
    for slot, number in pairs(WoWSimLab_Items.link.slots) do
        local item = self:Find(slot, plan.gear[slot])
        if item then
            local version = self:Version(item, w, slot, plan.versions[item.id])
            items[#items + 1] = { slot = number, id = item.id, suffix = version and version.id, enchant = WoWSimLab_Items.enchants[plan.enchants[slot] or 0] }
        end
    end
    local _, _, talents = WoWSimLab.Character:Talents()
    talents = plan.talents or talents or ""
    if not talents:find("[1-9]") then talents = "" end
    local goal = WoWSimLab.Scoring:GetGoal(setDef, level)
    return ("%s#gear=%s/%s/%s/%s"):format(WoWSimLab_Items.link.site, me.class:lower(), self:SiteSpec(setDef), me.race, self:Encode(level, talents, items))
        .. (goal.own and ("&goal=%s.%s.%s.%s"):format(goal.kind, goal.fight, goal.vs, goal.prio) or "")
end

-- Reads a gear link of the site or a Wowhead gear planner link: plan, or nil and why not
function Catalog:Read(text)
    local class, spec, race, code = (text or ""):match("#gear=([%w_]+)/([%w_]+)/([%w_]+)/([%w_%-]+)")
    if not class then class, race, code = (text or ""):match("gear%-planner/([%a%-]+)/([%a%-]+)/([%w_%-]+)") end
    if not class then return nil, "This is not a gear link. On the site: Share, then \"Gear for the addon\"." end
    if Plain(class) ~= Plain(self:Me().class) then return nil, "This gear is for another class: " .. class .. "." end
    local data = self:Decode(code)
    if not data then return nil, "This link has another format. Copy it again." end
    local plan, slots, spells, unknown = { gear = {}, versions = {}, enchants = {}, spec = spec, level = math.max(1, math.min(60, data.level)) }, {}, {}, 0
    if data.talents:find("[1-9]") then plan.talents = data.talents end
    for slot, number in pairs(WoWSimLab_Items.link.slots) do slots[number] = slot end
    for id, spell in pairs(WoWSimLab_Items.enchants) do spells[spell] = id end
    for _, i in ipairs(data.items) do
        local slot = slots[i.slot]
        local item = slot and self:Find(slot, i.id)
        if item then
            plan.gear[slot] = item.id
            for _, v in ipairs(item.versions or {}) do if v.id == i.suffix then plan.versions[item.id] = v.id end end
            plan.enchants[slot] = i.enchant and spells[i.enchant]
        else unknown = unknown + 1 end
    end
    if #data.items == 0 or unknown == #data.items then return nil, "There is no gear in this link, or it is cut off." end
    return plan, unknown > 0 and (unknown .. " items of the link are not in the list.") or nil
end
