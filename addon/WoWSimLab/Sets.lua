-- WoWSimLab: Sets.lua
-- Bank + Bag 4-Set Auto-Builder, WoW Default Equipment Manager (C_EquipmentSet) Sync,
-- Macro Generator, Bank Frame 1-Click Button (the set button itself: SetBar.lua), and OneForAll 3rd-Party Plugin Panel.
WoWSimLab = WoWSimLab or {}

local Sets = {}
WoWSimLab.Sets = Sets

local PickupContainerItemCompat = (C_Container and C_Container.PickupContainerItem) or PickupContainerItem
local GetContainerItemInfoCompat = (C_Container and C_Container.GetContainerItemInfo) or nil
local GetItemLinkCompat = (C_Container and C_Container.GetContainerItemLink) or GetContainerItemLink
local GetNumSlotsCompat = (C_Container and C_Container.GetContainerNumSlots) or GetContainerNumSlots

local EQUIP_SLOTS_ORDER = {
    "head", "neck", "shoulders", "back", "chest", "wrist",
    "hands", "waist", "legs", "feet",
    "ring1", "ring2", "trinket1", "trinket2",
    "mainhand", "offhand", "relic"
}

local function HasEquipmentManager()
    return C_EquipmentSet
        and type(C_EquipmentSet.GetEquipmentSetIDs) == "function"
        and type(C_EquipmentSet.SaveEquipmentSet) == "function"
        and type(C_EquipmentSet.UseEquipmentSet) == "function"
end

local function FindEquipmentSetByName(targetName)
    if not HasEquipmentManager() then return nil end
    local ids = C_EquipmentSet.GetEquipmentSetIDs() or {}
    for _, id in ipairs(ids) do
        local name = C_EquipmentSet.GetEquipmentSetInfo(id)
        if name == targetName then return id end
    end
    return nil
end

local function CleanIconForEquipmentSet(iconPath)
    if not iconPath then return 134400 end
    if type(iconPath) == "number" then return iconPath end
    -- Classic C_EquipmentSet accepts texture path or fileID; strip path prefix if needed
    return iconPath
end

-- Check if a container item is an unbound BoE (to avoid accidentally binding valuable BoEs)
local function IsUnboundBoE(bag, slot, parsed)
    if not parsed or not parsed.isBoE or parsed.isBoP then return false end
    if GetContainerItemInfoCompat then
        local info = GetContainerItemInfoCompat(bag, slot)
        if info and info.isBound then return false end
    end
    return true
end

-- Format exact Bag / Bank location so the player can find any item immediately
local function FormatContainerLocation(location, bag, slot)
    if location == "equipped" then return "Equipped" end
    if bag == 0 then return "Backpack, Slot " .. tostring(slot) end
    if bag and bag >= 1 and bag <= 4 then return "Bag " .. tostring(bag) .. ", Slot " .. tostring(slot) end
    if bag == -1 then return "Main Bank, Slot " .. tostring(slot) end
    if bag and bag >= 5 then return "Bank Bag " .. tostring(bag - (Enum and Enum.BagIndex and Enum.BagIndex.CharacterBankTab_1 and 5 or 4)) .. ", Slot " .. tostring(slot) end
    return tostring(location or "Bag")
end

local function PrintSkippedBoEs(setName, skipped)
    if not skipped or #skipped == 0 then return end
    print(string.format("|cffffd100[WoWSimLab]|r Skipped %d unbound BoE upgrade(s) for |cffffd100%s|r (equip manually or disable 'Skip Unbound BoEs'):", #skipped, tostring(setName)))
    for _, s in ipairs(skipped) do
        local locStr = FormatContainerLocation(s.location, s.bag, s.slot)
        local slotLbl = (s.slotKey or "gear"):gsub("^%l", string.upper)
        print(string.format("  |cffff9900•|r %s |cff94a3b8(%s, score %.1f vs %.1f)|r — |cff38bdf8%s|r", s.link or s.name, slotLbl, s.score or 0, s.chosenScore or 0, locStr))
    end
end

-- Compute the optimal owned gear plan for a given setDef (uses Equipped + Bags + Bank when open)
function Sets:ComputeBestOwnedPlan(setDef)
    if not WoWSimLab.Scoring then return {}, {} end
    local cfg = WoWSimLab.Scoring:GetDB()
    local lvl = UnitLevel("player") or 1
    local owned = WoWSimLab.Scoring:GetAllOwnedGear(true)

    local entries = {}
    local rawSkippedBoEs = {}

    for _, entry in ipairs(owned) do
        local p = entry.parsed
        if (p.reqLvl or 0) <= lvl then
            local skipBoE = (entry.location ~= "equipped") and cfg.skipUnboundBoEOnEquip and IsUnboundBoE(entry.bag, entry.slot, p)
            if skipBoE then
                local sc, ok = WoWSimLab.Scoring:ScoreParsedForSet(p, setDef, lvl)
                if ok and sc > 0 then
                    table.insert(rawSkippedBoEs, {
                        link = p.link,
                        name = p.name,
                        slotKey = p.slots[1] or "gear",
                        score = sc,
                        location = entry.location,
                        bag = entry.bag,
                        slot = entry.slot,
                    })
                end
            else
                table.insert(entries, entry)
            end
        end
    end

    -- The set as a whole, as on the site: set bonuses count, unusable hit and mana do not
    local plan = {} -- slotKey -> entry
    for slotKey, chosen in pairs((WoWSimLab.Scoring:PlanSet(setDef, entries, lvl))) do
        plan[slotKey] = chosen.entry
    end

    -- Keep only skipped unbound BoEs that actually beat the chosen bound item for their slot
    -- Skip offhand BoEs when the chosen mainhand is a 2-Hander!
    local using2H = plan["mainhand"] and plan["mainhand"].parsed and plan["mainhand"].parsed.is2H
    local skippedBoEs = {}
    for _, sb in ipairs(rawSkippedBoEs) do
        if not (using2H and sb.slotKey == "offhand") then
            local chosenEntry = plan[sb.slotKey]
            local chosenSc = chosenEntry and select(1, WoWSimLab.Scoring:ScoreParsedForSet(chosenEntry.parsed, setDef, lvl)) or 0
            if sb.score > chosenSc + 0.05 then
                sb.chosenScore = chosenSc
                table.insert(skippedBoEs, sb)
            end
        end
    end

    return plan, skippedBoEs
end

-- Find current container location of an item link (in case previous swaps shifted slots)
local function LocateItemByLink(targetLink, includeBank)
    for bag = 0, 4 do
        local num = GetNumSlotsCompat and GetNumSlotsCompat(bag) or 0
        for slot = 1, num do
            if GetItemLinkCompat and GetItemLinkCompat(bag, slot) == targetLink then
                return bag, slot
            end
        end
    end
    if includeBank then
        for _, bag in ipairs(WoWSimLab.Scoring:BankBags()) do
            local num = GetNumSlotsCompat and GetNumSlotsCompat(bag) or 0
            for slot = 1, num do
                if GetItemLinkCompat and GetItemLinkCompat(bag, slot) == targetLink then
                    return bag, slot
                end
            end
        end
    end
    return nil, nil
end

-- Runs fn once the game has loaded every item: one that is not loaded yet would be left out of the set
local function WhenLoaded(fn, tries)
    local _, missing = WoWSimLab.Scoring:GetAllOwnedGear(true)
    if missing == 0 or (tries or 0) >= 24 or not (C_Timer and C_Timer.After) then
        if missing > 0 then print("|cffffd100[WoWSimLab]|r The game has not loaded " .. missing .. " item(s) yet, so they were left out. Try again in a moment.") end
        return fn()
    end
    C_Timer.After(0.25, function() WhenLoaded(fn, (tries or 0) + 1) end)
end

local TWIN = { ring1 = "ring2", trinket1 = "trinket2", mainhand = "offhand" }
for a, b in pairs({ ring1 = "ring2", trinket1 = "trinket2", mainhand = "offhand" }) do TWIN[b] = a end

-- Equip a computed gear plan step-by-step safely out of combat, then run onDone(). Every piece is checked afterwards and
-- tried again: a single try can fail while the game still moves another item.
function Sets:EquipPlanAsync(plan, onDone)
    if InCombatLockdown() then
        print("|cffff4444[WoWSimLab]|r Cannot equip gear in combat!")
        if onDone then onDone(false) end
        return
    end

    local SLOTS = WoWSimLab.Scoring.SLOT_TO_INVSLOT
    local function wornIn(slotKey, entry)
        return entry and WoWSimLab.Scoring.ItemKey(GetInventoryItemLink("player", SLOTS[slotKey])) == entry.parsed.key
    end
    -- A ring or trinket that is worn already stays in its slot
    for _, a in ipairs({ "ring1", "trinket1" }) do
        local b = TWIN[a]
        if (wornIn(b, plan[a]) and not wornIn(a, plan[a])) or (wornIn(a, plan[b]) and not wornIn(b, plan[b])) then plan[a], plan[b] = plan[b], plan[a] end
    end

    local queue, passes = {}, 1
    local includeBank = WoWSimLab.Scoring and WoWSimLab.Scoring:IsBankOpen()
    local function fillQueue()
        queue = {}
        for _, slotKey in ipairs(EQUIP_SLOTS_ORDER) do
            local entry = plan[slotKey]
            if entry and SLOTS[slotKey] and not wornIn(slotKey, entry) then
                table.insert(queue, { invSlot = SLOTS[slotKey], link = entry.parsed.link, slotKey = slotKey, entry = entry })
            end
        end
    end
    fillQueue()

    local idx = 1
    local step
    step = function()
        if InCombatLockdown() then
            print("|cffff4444[WoWSimLab]|r Stopped equipping due to combat.")
            if onDone then onDone(false) end
            return
        end
        if idx > #queue then
            ClearCursor()
            fillQueue()
            if #queue > 0 and passes < 4 and C_Timer and C_Timer.After then
                passes, idx = passes + 1, 1
                C_Timer.After(0.4, step)
                return
            end
            for _, job in ipairs(queue) do print("|cffff9900[WoWSimLab]|r Could not put on " .. job.link .. " (" .. job.slotKey .. ").") end
            if onDone then onDone(true) end
            return
        end
        local job = queue[idx]
        idx = idx + 1
        local bag, slot = LocateItemByLink(job.link, includeBank)
        if bag and slot and PickupContainerItemCompat then
            ClearCursor()
            PickupContainerItemCompat(bag, slot)
            if CursorHasItem() then
                EquipCursorItem(job.invSlot)
                ClearCursor()
            end
        elseif TWIN[job.slotKey] and wornIn(TWIN[job.slotKey], job.entry) and PickupInventoryItem then -- worn in the other hand
            ClearCursor()
            PickupInventoryItem(SLOTS[TWIN[job.slotKey]])
            if CursorHasItem() then
                EquipCursorItem(job.invSlot)
                ClearCursor()
            end
        end
        if C_Timer and C_Timer.After then
            C_Timer.After(0.18, step)
        else
            step()
        end
    end

    step()
end

-- A set clicked in a fight is put on when the fight ends; clicking it again takes that back
function Sets:Queue(job)
    if self.queued and self.queued.name == job.name and self.queued.again == job.again then
        self.queued = nil
        print("|cff00e5ff[WoWSimLab]|r " .. job.name .. " stays off after the fight.")
    else
        self.queued = job
        print("|cff00e5ff[WoWSimLab]|r |cffffd100" .. job.name .. "|r goes on after the fight.")
    end
end

function Sets:RunQueued()
    local job = self.queued
    self.queued = nil
    if not job then return end
    if job.index then self:EquipSet(job.index, job.again) else self:UseWoWSet(job.id, job.name) end
end

-- One of the player's own sets from the Equipment Manager
function Sets:UseWoWSet(id, name)
    if InCombatLockdown() then
        local _, icon = C_EquipmentSet.GetEquipmentSetInfo(id)
        return self:Queue({ id = id, name = name, icon = icon })
    end
    C_EquipmentSet.UseEquipmentSet(id)
end

-- Equip a single set by index — uses C_EquipmentSet if saved, or computes & equips directly
function Sets:EquipSet(setIdx, forceRecompute)
    local sets = WoWSimLab.Scoring:GetFourSets()
    local setDef = sets[setIdx]
    if not setDef then
        print("|cffff4444[WoWSimLab]|r Invalid set index: " .. tostring(setIdx))
        return
    end

    WoWSimLab.Scoring:SetActiveSetIndex(setIdx) -- items are compared for the set clicked last, also while it waits for the end of a fight
    if InCombatLockdown() then
        return self:Queue({ index = setIdx, again = forceRecompute, name = setDef.name, icon = setDef.icon })
    end

    if not forceRecompute and HasEquipmentManager() then
        local eqID = FindEquipmentSetByName(setDef.name)
        if eqID then
            C_EquipmentSet.UseEquipmentSet(eqID)
            print("|cff00e5ff[WoWSimLab]|r Equipped WoW Set: |cffffd100" .. setDef.name .. "|r")
            return
        end
    end

    WhenLoaded(function()
    local plan, skipped = self:ComputeBestOwnedPlan(setDef)
    self:EquipPlanAsync(plan, function(ok)
        if ok then
            if HasEquipmentManager() then
                local eqID = FindEquipmentSetByName(setDef.name)
                if not eqID and C_EquipmentSet.CreateEquipmentSet then
                    pcall(C_EquipmentSet.CreateEquipmentSet, setDef.name, CleanIconForEquipmentSet(setDef.icon))
                    eqID = FindEquipmentSetByName(setDef.name)
                end
                if eqID then
                    pcall(C_EquipmentSet.SaveEquipmentSet, eqID, CleanIconForEquipmentSet(setDef.icon))
                end
            end
            print("|cff00e5ff[WoWSimLab]|r Equipped & saved |cffffd100" .. setDef.name .. "|r")
            PrintSkippedBoEs(setDef.name, skipped)
            if WoWSimLab.SetBar then WoWSimLab.SetBar:Refresh() end
        end
    end)
    end)
end

-- Build & Save ALL 4 WoW Default Equipment Manager Sets (best run with Bank open!)
local isSyncingAll = false
function Sets:SyncAllFourWoWSets()
    if isSyncingAll then
        print("|cffffd100[WoWSimLab]|r Already saving your sets...")
        return
    end
    if InCombatLockdown() then
        print("|cffff4444[WoWSimLab]|r Cannot sync sets in combat!")
        return
    end

    WoWSimLab.Scoring:ChooseConditions("zone", "") -- says which place the sets are for
    local sets = WoWSimLab.Scoring:GetFourSets()
    local origActiveIdx = WoWSimLab.Scoring:GetActiveSetIndex()
    local bankOpen = WoWSimLab.Scoring:IsBankOpen()

    isSyncingAll = true
    print(string.format("|cff00e5ff[WoWSimLab]|r Syncing %d sets into WoW Equipment Manager (%s)...", #sets, bankOpen and "|cff2ecc71Bags + Bank|r" or "|cffffd100Bags only — open Bank for full gear!|r"))

    local cur = 1
    local function nextSet()
        if cur > #sets then
            isSyncingAll = false
            -- Restore original active set
            local restoreDef = sets[origActiveIdx]
            if restoreDef and HasEquipmentManager() then
                local eqID = FindEquipmentSetByName(restoreDef.name)
                if eqID then
                    C_EquipmentSet.UseEquipmentSet(eqID)
                end
            end
            WoWSimLab.Scoring:InvalidateCaches()
            print("|cff2ecc71[WoWSimLab]|r All " .. #sets .. " WoW Equipment Manager sets synced & active set restored!")
            return
        end

        local setDef = sets[cur]
        cur = cur + 1
        local plan, skipped = self:ComputeBestOwnedPlan(setDef)
        self:EquipPlanAsync(plan, function(ok)
            if ok and HasEquipmentManager() then
                local eqID = FindEquipmentSetByName(setDef.name)
                if not eqID and C_EquipmentSet.CreateEquipmentSet then
                    pcall(C_EquipmentSet.CreateEquipmentSet, setDef.name, CleanIconForEquipmentSet(setDef.icon))
                    eqID = FindEquipmentSetByName(setDef.name)
                end
                if eqID then
                    pcall(C_EquipmentSet.SaveEquipmentSet, eqID, CleanIconForEquipmentSet(setDef.icon))
                end
                print("  |cff2ecc71✓|r Saved |cffffd100" .. setDef.name .. "|r")
                PrintSkippedBoEs(setDef.name, skipped)
            end
            if C_Timer and C_Timer.After then
                C_Timer.After(0.25, nextSet)
            else
                nextSet()
            end
        end)
    end

    WhenLoaded(nextSet)
end

-- Auto-create / update 4 WoW Macros (SimSet1..SimSet4)
function Sets:CreateOrUpdateSetMacros()
    if InCombatLockdown() then
        print("|cffff4444[WoWSimLab]|r Cannot edit macros in combat!")
        return
    end
    local sets = WoWSimLab.Scoring:GetFourSets()
    local created = 0
    for i, setDef in ipairs(sets) do
        local mName = "SimSet" .. i
        local body = "/simset " .. i
        local icon = setDef.icon or "INV_MISC_QUESTIONMARK"
        local existing = GetMacroIndexByName(mName)
        if existing and existing > 0 then
            EditMacro(existing, mName, icon, body)
        else
            local ok = pcall(CreateMacro, mName, icon, body, true)
            if ok then created = created + 1 end
        end
    end
    print("|cff00e5ff[WoWSimLab]|r Updated your set macros (|cffffd100SimSet1, SimSet2, ...|r). Drag them from /macro onto your bars!")
end

-- Bank Frame 1-Click "Sync 4 WoW Sets" Button
local bankBtn = nil
function Sets:OnBankOpened()
    if BankFrame and not bankBtn then
        bankBtn = CreateFrame("Button", "WoWSimLabBankSyncBtn", BankFrame, "UIPanelButtonTemplate")
        bankBtn:SetSize(136, 22)
        bankBtn:SetPoint("TOPRIGHT", BankFrame, "TOPRIGHT", -34, -12)
        bankBtn:SetText("Save My Sets")
        bankBtn:SetScript("OnClick", function()
            Sets:SyncAllFourWoWSets()
        end)
        bankBtn:SetScript("OnEnter", function(self)
            GameTooltip:SetOwner(self, "ANCHOR_TOP")
            GameTooltip:AddLine("|cff00e5ffWoWSimLab: Save My Sets|r")
            GameTooltip:AddLine("Scans Equipped + Bags + Bank, equips each of your sets, and saves them into WoW's default Equipment Manager.", 1, 1, 1, true)
            GameTooltip:Show()
        end)
        bankBtn:SetScript("OnLeave", function() GameTooltip:Hide() end)
    end
    local cfg = WoWSimLab.Scoring and WoWSimLab.Scoring:GetDB()
    if cfg and cfg.autoSyncAtBank and not InCombatLockdown() then
        if C_Timer and C_Timer.After then
            C_Timer.After(0.6, function() Sets:SyncAllFourWoWSets() end)
        end
    end
end

-- Import Site Profile String (/simimport <lua_table_string>)
function Sets:ImportProfileFromString(str)
    if not str or str == "" then
        print("|cffff4444[WoWSimLab]|r Usage: /simimport <profile string from website>")
        return
    end
    local fn, err = loadstring("return " .. str)
    if not fn then
        print("|cffff4444[WoWSimLab]|r Invalid import string: " .. tostring(err))
        return
    end
    local ok, data = pcall(fn)
    if not ok or type(data) ~= "table" or type(data.sets) ~= "table" then
        print("|cffff4444[WoWSimLab]|r Import failed: expected a profile table with .sets")
        return
    end
    WoWSimLabDB = WoWSimLabDB or {}
    WoWSimLabDB.importedProfiles = WoWSimLabDB.importedProfiles or {}
    local key = (UnitName("player") or "Unknown") .. "-" .. (GetRealmName() or "Realm")
    WoWSimLabDB.importedProfiles[key] = data
    if data.triageConfig then
        local cfg = WoWSimLab.Scoring:GetDB()
        for k, v in pairs(data.triageConfig) do cfg[k] = v end
    end
    WoWSimLab.Scoring:InvalidateCaches()
    print("|cff2ecc71[WoWSimLab]|r Imported " .. #data.sets .. " sets from website (SyncHash: " .. tostring(data.syncHash or "custom") .. ")!")
end

-- =========================================================================
-- ONEFORALL 3RD-PARTY PLUGIN INTEGRATION (OptionalDep)
-- =========================================================================
function Sets:RegisterOneForAllPlugin()
    local api = OneForAll_API
    if not (api and (api.version or 0) >= 1) then return end
    if self._ofaRegistered then return end
    self._ofaRegistered = true

    local sets, syncHash = WoWSimLab.Scoring:GetFourSets()
    local setChoices = {}
    for i, s in ipairs(sets) do
        if not s.utility then table.insert(setChoices, { i, s.name or ("Set " .. i) }) end
    end

    api.RegisterPanel({
        addon = "WoWSimLab",
        key = "wowsimlab_4set_triage",
        label = "4-Set BiS & Triage",
        desc = "Deterministic 4-set upgrades, WoW Equipment Manager sync, and DE/AH/Vendor triage (Sync: " .. tostring(syncHash) .. ").",
        icon = "Interface\\Icons\\INV_Misc_Gear_01",
        settings = {
            { type = "heading", text = "Active Set & WoW Equipment Manager Sync (Hash: " .. tostring(syncHash) .. ")" },
            {
                type = "custom", height = 40,
                create = function(frame)
                    WoWSimLab.SetBar:BuildRow(frame, 4, -6)
                end
            },
            {
                type = "toggle", label = "Show the Set Button (/simbar)",
                desc = "A small button with your sets in a dropdown. Drag it to move it; /simbar options for its size, style and more.",
                get = function() return WoWSimLab.SetBar:GetDB().shown end,
                set = function(v) WoWSimLab.SetBar:GetDB().shown = v; WoWSimLab.SetBar:Refresh() end,
            },
            {
                type = "button", label = "Set Button Options", text = "Open Options",
                desc = "Size, style, direction, opacity, lock and which sets it shows.",
                onClick = function() WoWSimLab.SetBar:OpenOptions() end,
            },
            {
                type = "dropdown", label = "Active Primary Set",
                desc = "Green arrows & default equip target use this set; other 3 sets show blue off-set arrows.",
                values = setChoices,
                get = function() return WoWSimLab.Scoring:GetActiveSetIndex() end,
                set = function(v) WoWSimLab.Scoring:SetActiveSetIndex(v) end,
            },
            {
                type = "button", label = "Save All Sets", text = "Save Now",
                desc = "Best run with Bank open: equips & saves all sets into WoW's default Equipment Manager.",
                onClick = function() Sets:SyncAllFourWoWSets() end,
            },
            {
                type = "button", label = "Generate Set Macros", text = "Create Macros",
                desc = "Creates/updates character macros SimSet1, SimSet2 and so on for your action bars.",
                onClick = function() Sets:CreateOrUpdateSetMacros() end,
            },
            { type = "heading", text = "Scoring & Triage Rules (Synced with Website)" },
            {
                type = "toggle", label = "Block Cloth / Strict Armor",
                desc = "Blocks Cloth on Leather/Mail/Plate classes (allows Mail+Leather for 40+ Shaman/Hunter, Plate+Mail for 40+ Warrior/Paladin).",
                get = function() return WoWSimLab.Scoring:GetDB().primaryArmorOnly end,
                set = function(v) WoWSimLab.Scoring:GetDB().primaryArmorOnly = v; WoWSimLab.Scoring:InvalidateCaches() end,
            },
            {
                type = "toggle", label = "Count on Raid Buffs (Level 60 Casters)",
                desc = "On: mana beyond what a buffed raid fight needs is worth nothing. Off: gear with more mana, for playing without raid buffs.",
                get = function() return not WoWSimLab.Scoring:GetDB().noRaidBuffs end,
                set = function(v) WoWSimLab.Scoring:GetDB().noRaidBuffs = not v; WoWSimLab.Scoring:InvalidateCaches() end,
            },
            {
                type = "toggle", label = "Count Bonuses for the Zone You Are In",
                desc = "Some items and sets are better in some places or against some creatures. For another place: /simsets zone Stratholme, /simsets enemy undead. Back: /simsets zone auto",
                get = function() return (WoWSimLab.Scoring:GetDB().zone or "auto") ~= "none" end,
                set = function(v)
                    local db = WoWSimLab.Scoring:GetDB()
                    db.zone, db.enemy = v and "auto" or "none", v and "auto" or "none"
                    WoWSimLab.Scoring:InvalidateCaches()
                end,
            },
            {
                type = "button", label = "Tank Priority", text = "Balanced / Threat / Survival",
                desc = "Switches what Protection and Bear sets are picked for. Also: /simsets tank threat",
                onClick = function() Sets:SetTankPriority() end,
            },
            {
                type = "toggle", label = "Skip Unbound BoEs on Auto-Equip",
                desc = "Never automatically bind BoE items when saving your sets.",
                get = function() return WoWSimLab.Scoring:GetDB().skipUnboundBoEOnEquip end,
                set = function(v) WoWSimLab.Scoring:GetDB().skipUnboundBoEOnEquip = v end,
            },
            {
                type = "toggle", label = "Save Sets When Opening Bank",
                desc = "Automatically rebuild & save all WoW Equipment Manager sets whenever you open your Bank.",
                get = function() return WoWSimLab.Scoring:GetDB().autoSyncAtBank end,
                set = function(v) WoWSimLab.Scoring:GetDB().autoSyncAtBank = v end,
            },
            {
                type = "slider", label = "Future Level Lookahead", min = 0, max = 15, step = 1, format = "+%d lvls",
                desc = "Keep over-level upgrades within this many levels above you.",
                get = function() return WoWSimLab.Scoring:GetDB().lookaheadLevels end,
                set = function(v) WoWSimLab.Scoring:GetDB().lookaheadLevels = v; WoWSimLab.Scoring:InvalidateCaches() end,
            },
            { type = "heading", text = "Overlays & Tooltips" },
            {
                type = "toggle", label = "Show Bag & Bank Arrows + Set Icons",
                get = function() return WoWSimLab.Scoring:GetDB().showBagIcons end,
                set = function(v) WoWSimLab.Scoring:GetDB().showBagIcons = v; WoWSimLab.Overlays:RequestRefresh() end,
            },
            {
                type = "toggle", label = "Show 4-Set Breakdown on Tooltips",
                get = function() return WoWSimLab.Scoring:GetDB().showTooltip end,
                set = function(v) WoWSimLab.Scoring:GetDB().showTooltip = v end,
            },
            {
                type = "toggle", label = "Show Arrows on Quest Rewards & Loot Rolls",
                get = function() return WoWSimLab.Scoring:GetDB().showQuestIcons end,
                set = function(v)
                    local db = WoWSimLab.Scoring:GetDB()
                    db.showQuestIcons = v
                    db.showLootIcons = v
                    WoWSimLab.Overlays:RequestRefresh()
                end,
            },
        }
    })

    if api.RegisterInfoBarElement then
        api.RegisterInfoBarElement({
            addon = "WoWSimLab",
            key = "wowsimlab_active_set",
            label = "WoWSimLab Active Set",
            icon = "Interface\\Icons\\INV_Misc_Gear_01",
            text = function()
                local sList = WoWSimLab.Scoring:GetFourSets()
                local idx = WoWSimLab.Scoring:GetActiveSetIndex()
                return (sList[idx] and sList[idx].short) or ("Set " .. idx)
            end,
            tooltip = function(tip)
                local sList, h = WoWSimLab.Scoring:GetFourSets()
                local idx = WoWSimLab.Scoring:GetActiveSetIndex()
                tip:AddLine("|cff00e5ffWoWSimLab|r (Sync: " .. tostring(h) .. ")")
                tip:AddLine("Active: |cffffd100" .. ((sList[idx] and sList[idx].name) or "Set 1") .. "|r", 1, 1, 1)
                tip:AddLine("Left-click: Open Settings | Right-click: Quick Swap Set", 0.7, 0.7, 0.7)
            end,
            onClick = function()
                api.OpenPanel("wowsimlab_4set_triage")
            end,
            menu = function()
                local sList = WoWSimLab.Scoring:GetFourSets()
                local curIdx = WoWSimLab.Scoring:GetActiveSetIndex()
                local m = { { text = "WoWSimLab — Swap Set", header = true } }
                for i, s in ipairs(sList) do
                    table.insert(m, {
                        text = s.name or ("Set " .. i),
                        checked = (i == curIdx),
                        onClick = function() Sets:EquipSet(i) end,
                    })
                end
                table.insert(m, { text = "Save All Sets", onClick = function() Sets:SyncAllFourWoWSets() end })
                return m
            end
        })
    end
end

-- Balanced, threat or survival for Protection and Bear sets, as "Tank Priority" on the site. Without a choice: the next one
function Sets:SetTankPriority(choice)
    local cfg = WoWSimLab.Scoring:GetDB()
    local following = { balanced = "threat", threat = "survival", survival = "balanced" }
    if not following[choice or ""] then choice = following[cfg.tankPriority or "balanced"] or "balanced" end
    cfg.tankPriority = choice
    WoWSimLab.Scoring:InvalidateCaches()
    print("|cff2ecc71[WoWSimLab]|r Tank sets are now picked for: |cffffd100" .. choice .. "|r")
end

-- Slash Commands: /simset, /simsets, /simimport
SLASH_SIMSET1 = "/simset"
SlashCmdList["SIMSET"] = function(msg)
    local arg = (msg or ""):match("^%s*(%S+)")
    local n = tonumber(arg)
    if n then
        Sets:EquipSet(n)
    else
        print("|cff00e5ff[WoWSimLab]|r Usage: |cffffd100/simset 1..5|r | |cffffd100/simsets sync|r | |cffffd100/simsets macros|r")
    end
end

SLASH_SIMSETS1 = "/simsets"
SlashCmdList["SIMSETS"] = function(msg)
    local cmd = (msg or ""):lower():match("^%s*(%S+)")
    if cmd == "sync" then
        Sets:SyncAllFourWoWSets()
    elseif cmd == "macros" then
        Sets:CreateOrUpdateSetMacros()
    elseif cmd == "tank" then
        Sets:SetTankPriority((msg or ""):lower():match("^%s*%S+%s+(%S+)"))
    elseif cmd == "zone" or cmd == "enemy" then
        WoWSimLab.Scoring:ChooseConditions(cmd, (msg or ""):match("^%s*%S+%s+(.+)"))
    elseif OneForAll_API and OneForAll_API.OpenPanel then
        OneForAll_API.OpenPanel("wowsimlab_4set_triage")
    else
        print("|cff00e5ff[WoWSimLab]|r Commands: |cffffd100/simsets sync|r (build & save your sets), |cffffd100/simbar options|r, |cffffd100/simsets macros|r, |cffffd100/simgoal pvp|r, |cffffd100/simsets zone Stratholme|r, |cffffd100/simsets enemy undead|r, |cffffd100/simsets tank threat|r (or survival, balanced), |cffffd100/simset 1..5|r")
    end
end

SLASH_SIMGOAL1 = "/simgoal"
SlashCmdList["SIMGOAL"] = function(msg) WoWSimLab.Scoring:GoalCommand(msg) end

SLASH_SIMIMPORT1 = "/simimport"
SlashCmdList["SIMIMPORT"] = function(msg)
    Sets:ImportProfileFromString(msg)
end

SLASH_SIMBAR1 = "/simbar"
SlashCmdList["SIMBAR"] = function(msg)
    WoWSimLab.SetBar:Command(msg)
end

-- Boot hook on PLAYER_LOGIN
local bootFrame = CreateFrame("Frame")
bootFrame:RegisterEvent("PLAYER_LOGIN")
bootFrame:SetScript("OnEvent", function()
    if WoWSimLab.Overlays and WoWSimLab.Overlays.Init then
        WoWSimLab.Overlays:Init()
    end
    WoWSimLab.SetBar:Create()
    WoWSimLab.SetBar:RegisterOptions()
    Sets:RegisterOneForAllPlugin()
end)
