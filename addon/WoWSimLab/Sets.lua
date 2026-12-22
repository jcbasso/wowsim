-- WoWSimLab: Sets.lua
-- Bank + Bag 4-Set Auto-Builder, WoW Default Equipment Manager (C_EquipmentSet) Sync,
-- Macro Generator, Bank Frame 1-Click Button, and OneForAll 3rd-Party Plugin Panel.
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
    if bag and bag >= 5 then return "Bank Bag " .. tostring(bag - 4) .. ", Slot " .. tostring(slot) end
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
    local owned = WoWSimLab.Scoring:GetAllOwnedGear()

    local candidatesBySlot = {}
    local rawSkippedBoEs = {}

    for _, entry in ipairs(owned) do
        local p = entry.parsed
        if (p.reqLvl or 0) <= lvl then
            local sc, ok = WoWSimLab.Scoring:ScoreParsedForSet(p, setDef, lvl)
            if ok and sc > 0 then
                local skipBoE = (entry.location ~= "equipped") and cfg.skipUnboundBoEOnEquip and IsUnboundBoE(entry.bag, entry.slot, p)
                if skipBoE then
                    table.insert(rawSkippedBoEs, {
                        link = p.link,
                        name = p.name,
                        slotKey = p.slots[1] or "gear",
                        score = sc,
                        location = entry.location,
                        bag = entry.bag,
                        slot = entry.slot,
                    })
                else
                    for _, slotKey in ipairs(p.slots) do
                        candidatesBySlot[slotKey] = candidatesBySlot[slotKey] or {}
                        table.insert(candidatesBySlot[slotKey], { score = sc, entry = entry })
                    end
                end
            end
        end
    end

    for _, list in pairs(candidatesBySlot) do
        table.sort(list, function(a, b) return a.score > b.score end)
    end

    local plan = {} -- slotKey -> entry
    local usedLinks = {}

    local function pickUnique(slotKey, filterFn)
        local list = candidatesBySlot[slotKey] or {}
        for _, c in ipairs(list) do
            local uid = (c.entry.location or "") .. ":" .. tostring(c.entry.bag or c.entry.invSlot or 0) .. ":" .. tostring(c.entry.slot or 0)
            if not usedLinks[uid] and (not filterFn or filterFn(c.entry.parsed)) then
                usedLinks[uid] = true
                return c.entry, c.score
            end
        end
        return nil, 0
    end

    -- Armor & Jewelry slots
    for _, slotKey in ipairs({ "head", "neck", "shoulders", "back", "chest", "wrist", "hands", "waist", "legs", "feet", "ring1", "ring2", "trinket1", "trinket2", "relic" }) do
        local e = pickUnique(slotKey)
        if e then plan[slotKey] = e end
    end

    -- Weapons: compare 2H vs 1H + Offhand/Shield according to setDef.weaponSetup
    local ws = setDef.weaponSetup or "auto"
    local best2H, sc2H = nil, 0
    local best1H, sc1H = nil, 0
    local bestOH, scOH = nil, 0

    for _, c in ipairs(candidatesBySlot["mainhand"] or {}) do
        if c.entry.parsed.is2H and not best2H then
            best2H, sc2H = c.entry, c.score
        elseif (not c.entry.parsed.is2H) and not best1H then
            best1H, sc1H = c.entry, c.score
        end
    end
    for _, c in ipairs(candidatesBySlot["offhand"] or {}) do
        local p = c.entry.parsed
        local isSameAs1H = best1H and (c.entry.bag == best1H.bag and c.entry.slot == best1H.slot and c.entry.invSlot == best1H.invSlot)
        if not isSameAs1H then
            if ws == "shield" then
                if p.isShield and not bestOH then bestOH, scOH = c.entry, c.score end
            elseif ws == "dualwield" then
                if (not p.isShield) and (not p.is2H) and not bestOH then bestOH, scOH = c.entry, c.score end
            else
                if not bestOH then bestOH, scOH = c.entry, c.score end
            end
        end
    end

    if ws == "twohand" and best2H then
        plan["mainhand"] = best2H
    elseif ws == "shield" or ws == "dualwield" then
        if best1H then plan["mainhand"] = best1H end
        if bestOH then plan["offhand"] = bestOH end
    else
        if best2H and sc2H >= (sc1H + scOH) then
            plan["mainhand"] = best2H
        else
            if best1H then plan["mainhand"] = best1H end
            if bestOH then plan["offhand"] = bestOH end
        end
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
        for _, bag in ipairs({ -1, 5, 6, 7, 8, 9, 10 }) do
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

-- Equip a computed gear plan step-by-step safely out of combat, then run onDone()
function Sets:EquipPlanAsync(plan, onDone)
    if InCombatLockdown() then
        print("|cffff4444[WoWSimLab]|r Cannot equip gear in combat!")
        if onDone then onDone(false) end
        return
    end

    local queue = {}
    local includeBank = WoWSimLab.Scoring and WoWSimLab.Scoring:IsBankOpen()
    for _, slotKey in ipairs(EQUIP_SLOTS_ORDER) do
        local entry = plan[slotKey]
        local invSlot = WoWSimLab.Scoring.SLOT_TO_INVSLOT[slotKey]
        if entry and invSlot then
            local curLink = GetInventoryItemLink("player", invSlot)
            if curLink ~= entry.parsed.link then
                table.insert(queue, { invSlot = invSlot, link = entry.parsed.link, slotKey = slotKey })
            end
        end
    end

    local idx = 1
    local function step()
        if InCombatLockdown() then
            print("|cffff4444[WoWSimLab]|r Stopped equipping due to combat.")
            if onDone then onDone(false) end
            return
        end
        if idx > #queue then
            ClearCursor()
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
        end
        if C_Timer and C_Timer.After then
            C_Timer.After(0.18, step)
        else
            step()
        end
    end

    step()
end

-- Equip a single set by index (1..4) — uses C_EquipmentSet if saved, or computes & equips directly
function Sets:EquipSet(setIdx, forceRecompute)
    if InCombatLockdown() then
        print("|cffff4444[WoWSimLab]|r Cannot swap sets in combat!")
        return
    end
    local sets = WoWSimLab.Scoring:GetFourSets()
    local setDef = sets[setIdx]
    if not setDef then
        print("|cffff4444[WoWSimLab]|r Invalid set index: " .. tostring(setIdx))
        return
    end

    WoWSimLab.Scoring:SetActiveSetIndex(setIdx)

    if not forceRecompute and HasEquipmentManager() then
        local eqID = FindEquipmentSetByName(setDef.name)
        if eqID then
            C_EquipmentSet.UseEquipmentSet(eqID)
            print("|cff00e5ff[WoWSimLab]|r Equipped WoW Set: |cffffd100" .. setDef.name .. "|r")
            return
        end
    end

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
            Sets:RefreshQuickBar()
        end
    end)
end

-- Build & Save ALL 4 WoW Default Equipment Manager Sets (best run with Bank open!)
local isSyncingAll = false
function Sets:SyncAllFourWoWSets()
    if isSyncingAll then
        print("|cffffd100[WoWSimLab]|r Already syncing 4 sets...")
        return
    end
    if InCombatLockdown() then
        print("|cffff4444[WoWSimLab]|r Cannot sync sets in combat!")
        return
    end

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

    nextSet()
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
    print("|cff00e5ff[WoWSimLab]|r Updated 4 character macros (|cffffd100SimSet1..SimSet4|r). Drag them from /macro onto your bars!")
end

-- Bank Frame 1-Click "Sync 4 WoW Sets" Button
local bankBtn = nil
function Sets:OnBankOpened()
    if BankFrame and not bankBtn then
        bankBtn = CreateFrame("Button", "WoWSimLabBankSyncBtn", BankFrame, "UIPanelButtonTemplate")
        bankBtn:SetSize(136, 22)
        bankBtn:SetPoint("TOPRIGHT", BankFrame, "TOPRIGHT", -34, -12)
        bankBtn:SetText("Sync 4 WoW Sets")
        bankBtn:SetScript("OnClick", function()
            Sets:SyncAllFourWoWSets()
        end)
        bankBtn:SetScript("OnEnter", function(self)
            GameTooltip:SetOwner(self, "ANCHOR_TOP")
            GameTooltip:AddLine("|cff00e5ffWoWSimLab — Sync 4 Sets|r")
            GameTooltip:AddLine("Scans Equipped + Bags + Bank, equips each of your 4 sets, and saves them into WoW's default Equipment Manager.", 1, 1, 1, true)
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
-- FLOATING DRAGGABLE 4-SET QUICK-SWAP BAR (/simbar)
-- =========================================================================
local quickBar = nil
local quickBarButtons = {}

function Sets:RefreshQuickBar()
    if not quickBar then return end
    local activeIdx = WoWSimLab.Scoring and WoWSimLab.Scoring:GetActiveSetIndex() or 1
    for i, btn in ipairs(quickBarButtons) do
        if btn.activeGlow then
            if i == activeIdx then btn.activeGlow:Show() else btn.activeGlow:Hide() end
        end
    end
end

function Sets:BuildSetButtonsRow(parent, startX, startY, btnW, btnH)
    local sets = WoWSimLab.Scoring:GetFourSets()
    local buttons = {}
    local activeIdx = WoWSimLab.Scoring:GetActiveSetIndex()
    for i, sDef in ipairs(sets) do
        local btn = CreateFrame("Button", nil, parent, "BackdropTemplate")
        btn:SetSize(btnW or 86, btnH or 28)
        btn:SetPoint("TOPLEFT", parent, "TOPLEFT", (startX or 4) + (i - 1) * ((btnW or 86) + 5), startY or -4)
        btn:SetBackdrop({
            bgFile = "Interface\\ChatFrame\\ChatFrameBackground",
            edgeFile = "Interface\\Tooltips\\UI-Tooltip-Border",
            tile = false, edgeSize = 10,
            insets = { left = 2, right = 2, top = 2, bottom = 2 }
        })
        btn:SetBackdropColor(0.08, 0.11, 0.17, 0.94)
        btn:SetBackdropBorderColor(0.3, 0.42, 0.58, 0.9)

        local glow = btn:CreateTexture(nil, "OVERLAY")
        glow:SetAllPoints(btn)
        glow:SetColorTexture(1.0, 0.82, 0.15, 0.18)
        if i == activeIdx then glow:Show() else glow:Hide() end
        btn.activeGlow = glow

        local ico = btn:CreateTexture(nil, "ARTWORK")
        ico:SetSize(18, 18)
        ico:SetPoint("LEFT", btn, "LEFT", 5, 0)
        ico:SetTexture(sDef.icon or "Interface\\Icons\\INV_Misc_Gear_01")
        ico:SetTexCoord(0.08, 0.92, 0.08, 0.92)

        local lbl = btn:CreateFontString(nil, "OVERLAY", "GameFontHighlightSmall")
        lbl:SetPoint("LEFT", ico, "RIGHT", 4, 0)
        lbl:SetPoint("RIGHT", btn, "RIGHT", -4, 0)
        lbl:SetJustifyH("LEFT")
        lbl:SetText(sDef.short or ("Set " .. i))

        btn:RegisterForClicks("LeftButtonUp", "RightButtonUp")
        btn:SetScript("OnClick", function(_, mouseBtn)
            local forceRecompute = (mouseBtn == "RightButton")
            Sets:EquipSet(i, forceRecompute)
            for j, b in ipairs(buttons) do
                if b.activeGlow then
                    if j == i then b.activeGlow:Show() else b.activeGlow:Hide() end
                end
            end
        end)
        btn:SetScript("OnEnter", function(self)
            self:SetBackdropBorderColor(1.0, 0.82, 0.15, 1)
            GameTooltip:SetOwner(self, "ANCHOR_TOP")
            GameTooltip:AddLine("|cff00e5ff" .. (sDef.name or ("Set " .. i)) .. "|r")
            GameTooltip:AddLine("Left-click: Equip Set (/simset " .. i .. ")", 1, 1, 1)
            GameTooltip:AddLine("Right-click: Recompute best gear & re-save WoW Set", 0.7, 0.85, 1)
            GameTooltip:Show()
        end)
        btn:SetScript("OnLeave", function(self)
            self:SetBackdropBorderColor(0.3, 0.42, 0.58, 0.9)
            GameTooltip:Hide()
        end)

        table.insert(buttons, btn)
    end
    return buttons
end

function Sets:CreateQuickBar()
    if quickBar then return quickBar end
    local sets = WoWSimLab.Scoring:GetFourSets()
    local count = math.max(1, #sets)
    local barW = count * 74 + 54

    quickBar = CreateFrame("Frame", "WoWSimLabQuickBar", UIParent, "BackdropTemplate")
    quickBar:SetSize(barW, 38)
    quickBar:SetPoint("TOP", UIParent, "TOP", 0, -90)
    quickBar:SetMovable(true)
    quickBar:EnableMouse(true)
    quickBar:RegisterForDrag("LeftButton")
    quickBar:SetScript("OnDragStart", quickBar.StartMoving)
    quickBar:SetScript("OnDragStop", quickBar.StopMovingOrSizing)
    quickBar:SetBackdrop({
        bgFile = "Interface\\DialogFrame\\UI-DialogBox-Background-Dark",
        edgeFile = "Interface\\Tooltips\\UI-Tooltip-Border",
        tile = true, tileSize = 12, edgeSize = 12,
        insets = { left = 3, right = 3, top = 3, bottom = 3 }
    })

    quickBarButtons = self:BuildSetButtonsRow(quickBar, 6, -5, 69, 28)

    local syncBtn = CreateFrame("Button", nil, quickBar, "UIPanelButtonTemplate")
    syncBtn:SetSize(42, 24)
    syncBtn:SetPoint("RIGHT", quickBar, "RIGHT", -5, 0)
    syncBtn:SetText("Sync")
    syncBtn:SetScript("OnClick", function() Sets:SyncAllFourWoWSets() end)
    syncBtn:SetScript("OnEnter", function(self)
        GameTooltip:SetOwner(self, "ANCHOR_TOP")
        GameTooltip:AddLine("|cff00e5ffSync All 4 WoW Sets|r")
        GameTooltip:AddLine("Rebuilds & saves all 4 sets into WoW Equipment Manager (best with Bank open).", 1, 1, 1, true)
        GameTooltip:Show()
    end)
    syncBtn:SetScript("OnLeave", function() GameTooltip:Hide() end)

    local cfg = WoWSimLab.Scoring:GetDB()
    if cfg.showQuickBar == false then
        quickBar:Hide()
    else
        quickBar:Show()
    end
    return quickBar
end

function Sets:ToggleQuickBar()
    if not quickBar then self:CreateQuickBar() end
    local cfg = WoWSimLab.Scoring:GetDB()
    if quickBar:IsShown() then
        quickBar:Hide()
        cfg.showQuickBar = false
    else
        quickBar:Show()
        cfg.showQuickBar = true
        self:RefreshQuickBar()
    end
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
        table.insert(setChoices, { i, s.name or ("Set " .. i) })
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
                    Sets:BuildSetButtonsRow(frame, 4, -6, 98, 28)
                end
            },
            {
                type = "toggle", label = "Show Floating 4-Set Quick Bar (/simbar)",
                desc = "Draggable 4-button bar on screen to swap sets in 1 click (Right-click a set to recompute & save).",
                get = function() return WoWSimLab.Scoring:GetDB().showQuickBar ~= false end,
                set = function(v)
                    WoWSimLab.Scoring:GetDB().showQuickBar = v
                    if not quickBar then Sets:CreateQuickBar() end
                    if v then quickBar:Show(); Sets:RefreshQuickBar() else quickBar:Hide() end
                end,
            },
            {
                type = "dropdown", label = "Active Primary Set",
                desc = "Green arrows & default equip target use this set; other 3 sets show blue off-set arrows.",
                values = setChoices,
                get = function() return WoWSimLab.Scoring:GetActiveSetIndex() end,
                set = function(v) WoWSimLab.Scoring:SetActiveSetIndex(v) end,
            },
            {
                type = "button", label = "Sync All 4 WoW Sets", text = "Sync 4 Sets Now",
                desc = "Best run with Bank open: equips & saves all 4 sets into WoW's default Equipment Manager.",
                onClick = function() Sets:SyncAllFourWoWSets() end,
            },
            {
                type = "button", label = "Generate Set Macros", text = "Create SimSet1-4",
                desc = "Creates/updates character macros SimSet1..SimSet4 for your action bars.",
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
                type = "toggle", label = "Skip Unbound BoEs on Auto-Equip",
                desc = "Never automatically bind BoE items when syncing 4 sets.",
                get = function() return WoWSimLab.Scoring:GetDB().skipUnboundBoEOnEquip end,
                set = function(v) WoWSimLab.Scoring:GetDB().skipUnboundBoEOnEquip = v end,
            },
            {
                type = "toggle", label = "Auto-Sync 4 Sets When Opening Bank",
                desc = "Automatically rebuild & save all 4 WoW Equipment Manager sets whenever you open your Bank.",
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
                table.insert(m, { text = "Sync All 4 WoW Sets", onClick = function() Sets:SyncAllFourWoWSets() end })
                return m
            end
        })
    end
end

-- Slash Commands: /simset, /simsets, /simimport
SLASH_SIMSET1 = "/simset"
SlashCmdList["SIMSET"] = function(msg)
    local arg = (msg or ""):match("^%s*(%S+)")
    local n = tonumber(arg)
    if n then
        Sets:EquipSet(n)
    else
        print("|cff00e5ff[WoWSimLab]|r Usage: |cffffd100/simset 1..4|r | |cffffd100/simsets sync|r | |cffffd100/simsets macros|r")
    end
end

SLASH_SIMSETS1 = "/simsets"
SlashCmdList["SIMSETS"] = function(msg)
    local cmd = (msg or ""):lower():match("^%s*(%S+)")
    if cmd == "sync" then
        Sets:SyncAllFourWoWSets()
    elseif cmd == "macros" then
        Sets:CreateOrUpdateSetMacros()
    elseif OneForAll_API and OneForAll_API.OpenPanel then
        OneForAll_API.OpenPanel("wowsimlab_4set_triage")
    else
        print("|cff00e5ff[WoWSimLab]|r Commands: |cffffd100/simsets sync|r (build & save 4 WoW sets), |cffffd100/simsets macros|r, |cffffd100/simset 1..4|r")
    end
end

SLASH_SIMIMPORT1 = "/simimport"
SlashCmdList["SIMIMPORT"] = function(msg)
    Sets:ImportProfileFromString(msg)
end

SLASH_SIMBAR1 = "/simbar"
SlashCmdList["SIMBAR"] = function()
    Sets:ToggleQuickBar()
end

-- Boot hook on PLAYER_LOGIN
local bootFrame = CreateFrame("Frame")
bootFrame:RegisterEvent("PLAYER_LOGIN")
bootFrame:SetScript("OnEvent", function()
    if WoWSimLab.Overlays and WoWSimLab.Overlays.Init then
        WoWSimLab.Overlays:Init()
    end
    Sets:CreateQuickBar()
    Sets:RegisterOneForAllPlugin()
end)
