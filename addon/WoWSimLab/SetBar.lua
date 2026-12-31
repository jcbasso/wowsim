-- WoWSimLab: SetBar.lua
-- The set button: one small icon in the look of the action bar, with the other sets in a dropdown of icons.
-- Left-click puts a set on, right-click picks the best gear again and saves it. Drag to move. Options: right-click the minimap button, or /simbar options
WoWSimLab = WoWSimLab or {}

local Bar = {}
WoWSimLab.SetBar = Bar

local DEFAULTS = { shown = true, style = "menu", direction = "auto", size = 32, gap = 3, perLine = 8, opacity = 100,
    locked = false, hideInCombat = false, mySets = true, tools = true }

function Bar:GetDB()
    WoWSimLabDB = WoWSimLabDB or {}
    local db = WoWSimLabDB.setBar
    if not db then
        db = { shown = not (WoWSimLabDB.triageConfig and WoWSimLabDB.triageConfig.showQuickBar == false) } -- what the older bar was set to
        WoWSimLabDB.setBar = db
    end
    for k, v in pairs(DEFAULTS) do if db[k] == nil then db[k] = v end end
    db.sets = db.sets or {} -- [set name] = false: left out
    return db
end

local GOAL_ICONS = { world = "INV_Misc_Map_01", dungeon = "INV_Misc_Key_03", raid = "INV_Misc_Head_Dragon_01", pvp = "INV_BannerPVP_01" }
local function ShortName(set) return ((set.name or "Set"):gsub("^Sim: ", "")) end

-- =========================================================================
-- What the buttons stand for
-- =========================================================================
function Bar:Entries()
    local db, list, ours = self:GetDB(), {}, {}
    local eq = C_EquipmentSet
    local saved = {} -- name -> id, worn
    for _, id in ipairs(eq and eq.GetEquipmentSetIDs and eq.GetEquipmentSetIDs() or {}) do
        local name, icon, _, worn = eq.GetEquipmentSetInfo(id)
        if name then saved[#saved + 1] = { name = name, icon = icon, id = id, worn = worn }; saved[name] = saved[#saved] end
    end
    for i, set in ipairs(WoWSimLab.Scoring:GetFourSets()) do
        ours[set.name or ""] = true
        if db.sets[set.name or ""] ~= false then
            list[#list + 1] = { kind = "sim", index = i, name = ShortName(set), note = set.note, icon = set.icon, worn = saved[set.name] and saved[set.name].worn, utility = set.utility }
        end
    end
    if db.mySets then
        for _, s in ipairs(saved) do
            if not ours[s.name] then list[#list + 1] = { kind = "wow", id = s.id, name = s.name, icon = s.icon, worn = s.worn } end
        end
    end
    if db.tools then
        list[#list + 1] = { kind = "goal", name = "Gear for: " .. WoWSimLab.Scoring:GoalText(), icon = "Interface\\Icons\\" .. GOAL_ICONS[WoWSimLab.Scoring:GetGoal().kind] }
        list[#list + 1] = { kind = "sync", name = "Save all sets", icon = "Interface\\Icons\\INV_Misc_Bag_08" }
    end
    return list
end

-- The button itself: what is worn now, or else your main spec
function Bar:Current(entries)
    local main = WoWSimLab.Scoring:GetActiveSetIndex()
    local home = { kind = "sim", index = main, name = "", icon = "Interface\\Icons\\INV_Misc_Gear_01" }
    local set = WoWSimLab.Scoring:GetFourSets()[main]
    if set then home.name, home.icon = ShortName(set), set.icon end
    local worn
    for _, e in ipairs(entries) do
        if e.worn and (not worn or (e.kind == "sim" and e.index == main)) then worn = e end
    end
    return home, worn or home
end

-- What the gear is for: from the set button and the planner
function Bar:GoalMenu(owner)
    local S = WoWSimLab.Scoring
    if not (MenuUtil and MenuUtil.CreateContextMenu) then return S:ChooseConditions("zone", "") end
    local data = WoWSimLab_Data or {}
    MenuUtil.CreateContextMenu(owner, function(_, root)
        local function radios(menu, key, list)
            for _, v in ipairs(list) do
                menu:CreateRadio(v[2] .. (v[3] and (" (" .. v[3] .. ")") or ""), function() return (S:GetDB()[key] or "auto") == v[1] end, function() S:SetGoal(key, v[1]) end)
            end
        end
        root:CreateTitle("Gear for")
        radios(root, "goal", S.GOALS)
        root:CreateTitle("PvP: against")
        radios(root, "goalVs", S.GOAL_VS)
        root:CreateTitle("PvP: priority")
        radios(root, "goalPrio", S.GOAL_PRIO)
        root:CreateTitle("Extra bonuses")
        local goal, places, seen = S:GetDB().goal, {}, {}
        local wanted = ({ world = { [0] = true }, dungeon = { true }, packs = { true }, raid = { [2] = true }, pvp = { [0] = true, [3] = true } })[goal] or { [0] = true, true, true, true }
        for id, z in pairs(data.zones or {}) do
            if wanted[z.kind or 0] and not z.hidden and not seen[z.name] then seen[z.name] = true; places[#places + 1] = { id, z.name } end
        end
        table.sort(places, function(a, b) return a[2] < b[2] end)
        table.insert(places, 1, { "none", "No place" })
        table.insert(places, 1, { "auto", "Where I am" })
        local where = root:CreateButton("Place")
        if where.SetScrollMode then where:SetScrollMode(400) end
        radios(where, "zone", places)
        local kinds = {}
        for id, name in pairs(data.creatureNames or {}) do kinds[#kinds + 1] = { id, (name:gsub("^%l", string.upper)) } end
        table.sort(kinds, function(a, b) return a[2] < b[2] end)
        table.insert(kinds, 1, { "none", "Anything" })
        table.insert(kinds, 1, { "auto", "What lives in that place" })
        radios(root:CreateButton("Enemies"), "enemy", kinds)
    end)
end

local function Click(entry, mouse, btn)
    local Sets = WoWSimLab.Sets
    if entry.kind == "sim" then Sets:EquipSet(entry.index, mouse == "RightButton")
    elseif entry.kind == "wow" then if mouse ~= "RightButton" then Sets:UseWoWSet(entry.id, entry.name) end
    elseif entry.kind == "goal" then Bar:GoalMenu(btn)
    elseif entry.kind == "sync" then Sets:SyncAllFourWoWSets() end
    Bar:Refresh()
end

local function ShowTip(btn)
    local e = btn.entry
    if not e then return end
    GameTooltip:SetOwner(btn, btn.isMain and "ANCHOR_LEFT" or "ANCHOR_RIGHT") -- the dropdown opens on the right of the button
    GameTooltip:AddLine(e.name, 1, 1, 1)
    if e.note then GameTooltip:AddLine(e.note, 1, 0.82, 0, true) end
    if e.kind == "sim" then
        if e.index == WoWSimLab.Scoring:GetActiveSetIndex() then GameTooltip:AddLine("Items are compared for this set", 0.4, 0.75, 1) end
        GameTooltip:AddLine(e.utility and "Left-click: put it on" or "Left-click: put it on and compare items for it", 0.1, 1, 0.1)
        GameTooltip:AddLine("Right-click: pick your best gear again and save it", 0.1, 1, 0.1)
    elseif e.kind == "wow" then
        GameTooltip:AddLine("Your own set. Left-click: put it on", 0.1, 1, 0.1)
    elseif e.kind == "goal" then
        GameTooltip:AddLine("World, dungeon, raid or PvP: what items are scored and sets are picked for. Click to change it.", 1, 0.82, 0, true)
    elseif e.kind == "sync" then
        GameTooltip:AddLine("Picks your best gear for every set and saves it in the game's Equipment Manager. Open your bank first to include it.", 1, 0.82, 0, true)
    end
    if btn.isMain and not Bar:GetDB().locked then GameTooltip:AddLine("Drag to move", 0.6, 0.6, 0.6) end
    GameTooltip:Show()
end

-- =========================================================================
-- Buttons in the game's own art
-- =========================================================================
local ATLAS = "UI-HUD-ActionBar-IconFrame"
local function HasAtlas(name) return C_Texture and C_Texture.GetAtlasInfo and C_Texture.GetAtlasInfo(name) end

local function Dress(btn, size)
    btn:SetSize(size, size)
    if btn.mask then
        local info = HasAtlas(ATLAS .. "-Mask")
        btn.mask:SetSize((info.width or 64) * size / 45, (info.height or 64) * size / 45) -- the game's own buttons are 45 wide
        for _, t in ipairs({ btn:GetNormalTexture(), btn:GetPushedTexture(), btn:GetHighlightTexture(), btn.worn }) do
            t:ClearAllPoints()
            t:SetPoint("TOPLEFT")
            t:SetSize(size * 46 / 45, size)
        end
    else
        btn:GetNormalTexture():ClearAllPoints()
        btn:GetNormalTexture():SetPoint("CENTER")
        btn:GetNormalTexture():SetSize(size * 64 / 36, size * 64 / 36)
    end
    btn.queued:SetSize(size * 0.5, size * 0.5)
end

local function NewButton(parent)
    local btn = CreateFrame("Button", nil, parent)
    btn.icon = btn:CreateTexture(nil, "BACKGROUND")
    btn.icon:SetAllPoints(btn)
    btn.worn = btn:CreateTexture(nil, "OVERLAY")
    btn.worn:SetBlendMode("ADD")
    if HasAtlas(ATLAS) and HasAtlas(ATLAS .. "-Mask") and btn.CreateMaskTexture then
        btn.mask = btn:CreateMaskTexture()
        btn.mask:SetAtlas(ATLAS .. "-Mask")
        btn.mask:SetPoint("CENTER", btn.icon, "CENTER")
        btn.icon:AddMaskTexture(btn.mask)
        btn:SetNormalAtlas(ATLAS)
        btn:SetPushedAtlas(ATLAS .. "-Down")
        btn:SetHighlightAtlas(ATLAS .. "-Mouseover")
        btn.worn:SetAtlas(ATLAS .. "-Mouseover")
    else
        btn:SetNormalTexture("Interface\\Buttons\\UI-Quickslot2")
        btn:SetPushedTexture("Interface\\Buttons\\UI-Quickslot-Depress")
        btn:SetHighlightTexture("Interface\\Buttons\\ButtonHilight-Square", "ADD")
        btn.worn:SetTexture("Interface\\Buttons\\CheckButtonHilight")
        btn.worn:SetAllPoints(btn)
    end
    btn.queued = btn:CreateTexture(nil, "OVERLAY", nil, 2) -- the set that waits for the end of the fight
    btn.queued:SetPoint("BOTTOMRIGHT", btn, "BOTTOMRIGHT", 0, 0)
    btn.queued:Hide()
    btn:RegisterForClicks("LeftButtonUp", "RightButtonUp")
    btn:RegisterForDrag("LeftButton")
    btn:SetScript("OnClick", function(self, mouse) if self.entry then Click(self.entry, mouse, self) end end)
    btn:SetScript("OnEnter", function(self)
        if self.isMain then Bar:OpenMenu() end
        Bar:Fade()
        ShowTip(self)
    end)
    btn:SetScript("OnLeave", function() GameTooltip:Hide() end)
    return btn
end

local function Fill(btn, entry, size, glow)
    btn.entry = entry
    Dress(btn, size)
    btn.icon:SetTexture(entry.icon or "Interface\\Icons\\INV_Misc_Gear_01")
    if glow then btn.worn:Show() else btn.worn:Hide() end
    btn.queued:Hide()
    btn:Show()
end

-- Puts entries on buttons, in lines of perLine icons away from an edge of the parent
local function Lay(parent, pool, entries, direction, db, inset)
    local step, along, across = db.size + db.gap, 0, 0
    local vertical = direction == "UP" or direction == "DOWN"
    local corner = direction == "UP" and "BOTTOMLEFT" or direction == "LEFT" and "TOPRIGHT" or "TOPLEFT"
    for i, e in ipairs(entries) do
        local btn = pool[i] or NewButton(parent)
        pool[i] = btn
        local n, line = (i - 1) % db.perLine, math.floor((i - 1) / db.perLine)
        along, across = math.max(along, n + 1), line + 1
        local x, y = (vertical and line or n) * step + inset, (vertical and n or line) * step + inset
        btn:ClearAllPoints()
        btn:SetPoint(corner, parent, corner, direction == "LEFT" and -x or x, direction == "UP" and y or -y)
        Fill(btn, e, db.size, e.worn)
    end
    for i = #entries + 1, #pool do pool[i]:Hide(); pool[i].entry = nil end
    local long, wide = math.max(1, along) * step - db.gap + 2 * inset, math.max(1, across) * step - db.gap + 2 * inset
    parent:SetSize(vertical and wide or long, vertical and long or wide)
end

-- =========================================================================
-- The bar and its dropdown
-- =========================================================================
local bar, main, menu
local barButtons, menuButtons = {}, {}

local function Direction(db)
    if db.direction ~= "auto" then return db.direction end
    local _, y = bar:GetCenter()
    return y and y < (UIParent:GetHeight() or 0) / 2 and "UP" or "DOWN" -- towards the middle of the screen
end

local function Over(frame) return frame and frame:IsShown() and frame:IsMouseOver() end

function Bar:Fade()
    if bar then bar:SetAlpha((Over(bar) or Over(menu)) and 1 or self:GetDB().opacity / 100) end
end

function Bar:OpenMenu()
    if self:GetDB().style ~= "menu" or bar.moving then return end
    local db, dir = self:GetDB(), Direction(self:GetDB())
    Lay(menu, menuButtons, self:Entries(), dir, db, 4)
    menu:ClearAllPoints()
    if dir == "UP" then menu:SetPoint("BOTTOMLEFT", bar, "TOPLEFT", -4, 1)
    elseif dir == "DOWN" then menu:SetPoint("TOPLEFT", bar, "BOTTOMLEFT", -4, -1)
    elseif dir == "LEFT" then menu:SetPoint("TOPRIGHT", bar, "TOPLEFT", -1, 4)
    else menu:SetPoint("TOPLEFT", bar, "TOPRIGHT", 1, 4) end
    menu.away = 0
    menu:Show()
end

local function StartMove()
    if Bar:GetDB().locked then return end
    bar.moving = true
    menu:Hide()
    GameTooltip:Hide()
    bar:StartMoving()
end

local function StopMove()
    if not bar.moving then return end
    bar.moving = nil
    bar:StopMovingOrSizing()
    if bar.SetUserPlaced then bar:SetUserPlaced(false) end -- the place is kept below, not by the game
    local point, _, relative, x, y = bar:GetPoint(1)
    Bar:GetDB().place = { point = point, relative = relative, x = x, y = y }
end

local function MakeDraggable(btn)
    btn:SetScript("OnDragStart", StartMove)
    btn:SetScript("OnDragStop", StopMove)
end

function Bar:Create()
    if bar then return bar end
    bar = CreateFrame("Frame", "WoWSimLabSetBar", UIParent)
    bar:SetSize(32, 32)
    bar:SetMovable(true)
    bar:SetClampedToScreen(true)
    bar:SetFrameStrata("MEDIUM")
    self:Place()
    main = NewButton(bar)
    main.isMain = true
    main:SetPoint("CENTER", bar, "CENTER", 0, 0)
    MakeDraggable(main)

    menu = CreateFrame("Frame", nil, UIParent, "BackdropTemplate")
    menu:SetFrameStrata("DIALOG")
    menu:SetClampedToScreen(true)
    menu:EnableMouse(true)
    if menu.SetBackdrop then
        menu:SetBackdrop({ bgFile = "Interface\\Tooltips\\UI-Tooltip-Background", edgeFile = "Interface\\Tooltips\\UI-Tooltip-Border",
            tile = true, tileSize = 16, edgeSize = 12, insets = { left = 3, right = 3, top = 3, bottom = 3 } })
        menu:SetBackdropColor(0, 0, 0, 0.85)
        menu:SetBackdropBorderColor(0.6, 0.6, 0.6, 1)
    end
    menu:Hide()
    menu:SetScript("OnUpdate", function(self, passed) -- closes shortly after the mouse has left both
        self.away = (Over(self) or Over(bar)) and 0 or (self.away or 0) + passed
        if self.away > 0.25 then self:Hide(); Bar:Fade() end
    end)

    local ev = CreateFrame("Frame")
    WoWSimLab.Character.RegisterEvents(ev, { "EQUIPMENT_SETS_CHANGED", "EQUIPMENT_SWAP_FINISHED", "PLAYER_EQUIPMENT_CHANGED", "PLAYER_REGEN_ENABLED", "PLAYER_REGEN_DISABLED" })
    ev:SetScript("OnEvent", function(_, event, done, setID)
        if event == "EQUIPMENT_SWAP_FINISHED" and done and setID and not WoWSimLab.Sets.queued then -- put on from the game's own window
            local name = C_EquipmentSet.GetEquipmentSetInfo(setID)
            for i, set in ipairs(WoWSimLab.Scoring:GetFourSets()) do if set.name == name then WoWSimLab.Scoring:SetActiveSetIndex(i) end end
        end
        if event == "PLAYER_REGEN_ENABLED" and WoWSimLab.Sets then WoWSimLab.Sets:RunQueued() end
        Bar:Refresh(event == "PLAYER_REGEN_DISABLED")
    end)
    self:Refresh()
    return bar
end

function Bar:Place()
    local p = self:GetDB().place
    bar:ClearAllPoints()
    if p then bar:SetPoint(p.point, UIParent, p.relative, p.x, p.y) else bar:SetPoint("CENTER", UIParent, "CENTER", 0, -160) end
end

function Bar:Refresh(fighting)
    if not bar then return end
    local db, entries = self:GetDB(), self:Entries()
    fighting = fighting or (InCombatLockdown() and true or false)
    if not db.shown or (db.hideInCombat and fighting) then bar:Hide(); menu:Hide(); return end
    bar:Show()
    local waiting = WoWSimLab.Sets and WoWSimLab.Sets.queued
    if db.style == "menu" then
        for _, b in ipairs(barButtons) do b:Hide() end
        local home, shown = self:Current(entries)
        bar:SetSize(db.size, db.size)
        Fill(main, home, db.size, false)
        main.icon:SetTexture(shown.icon)
        if waiting then main.queued:SetTexture(waiting.icon); main.queued:Show() end
        if menu:IsShown() then self:OpenMenu() end
    else
        main:Hide()
        menu:Hide()
        Lay(bar, barButtons, entries, db.style == "column" and "DOWN" or "RIGHT", db, 0)
        for _, b in ipairs(barButtons) do
            MakeDraggable(b)
            local e = b.entry
            if waiting and e and ((e.kind == "sim" and e.index == waiting.index) or (e.kind == "wow" and e.id == waiting.id)) then
                b.queued:SetTexture("Interface\\Icons\\INV_Misc_PocketWatch_01")
                b.queued:Show()
            end
        end
    end
    self:Fade()
end

-- A row of the same buttons inside another window
function Bar:BuildRow(parent, x, y)
    local holder, pool = CreateFrame("Frame", nil, parent), {}
    holder:SetPoint("TOPLEFT", parent, "TOPLEFT", x, y)
    Lay(holder, pool, self:Entries(), "RIGHT", { size = 28, gap = 4, perLine = 20 }, 0)
    return pool
end

-- =========================================================================
-- Options, in the game's own window (Options > AddOns > WoWSimLab)
-- =========================================================================
local category
function Bar:RegisterOptions()
    if category or not (Settings and Settings.RegisterVerticalLayoutCategory and Settings.RegisterAddOnSetting) then return end
    local db = self:GetDB()
    local cat = Settings.RegisterVerticalLayoutCategory("WoWSimLab")
    local function add(key, name, default, tbl)
        local s = Settings.RegisterAddOnSetting(cat, "WoWSimLab_SetBar_" .. key:gsub("%W", "_"), key, tbl or db, type(default), name, default)
        s:SetValueChangedCallback(function() Bar:Refresh() end)
        return s
    end
    local function check(key, name, tip, tbl) Settings.CreateCheckbox(cat, add(key, name, tbl and true or DEFAULTS[key], tbl), tip) end
    local function slider(key, name, tip, from, to, step)
        local o = Settings.CreateSliderOptions(from, to, step)
        if MinimalSliderWithSteppersMixin and o.SetLabelFormatter then o:SetLabelFormatter(MinimalSliderWithSteppersMixin.Label.Right) end
        Settings.CreateSlider(cat, add(key, name, DEFAULTS[key]), o, tip)
    end
    local function choice(key, name, tip, list)
        Settings.CreateDropdown(cat, add(key, name, DEFAULTS[key]), function()
            local c = Settings.CreateControlTextContainer()
            for _, v in ipairs(list) do c:Add(v[1], v[2]) end
            return c:GetData()
        end, tip)
    end
    local scoring = WoWSimLab.Scoring:GetDB()
    local function goal(key, name, default, tip, list)
        local s = Settings.RegisterAddOnSetting(cat, "WoWSimLab_" .. key, key, scoring, "string", name, default)
        s:SetValueChangedCallback(function() WoWSimLab.Scoring:GoalChanged() end)
        Settings.CreateDropdown(cat, s, function()
            local c = Settings.CreateControlTextContainer()
            for _, v in ipairs(list) do c:Add(v[1], v[2]) end
            return c:GetData()
        end, tip)
    end
    local S = WoWSimLab.Scoring
    goal("goal", "Gear for", "auto", "What items are scored and sets are picked for. Automatic: raids at level 60, the open world below. Also: /simgoal pvp", S.GOALS)
    goal("goalVs", "PvP: against", "anyone", "Armor counts against melee and hunters, not against casters.", S.GOAL_VS)
    goal("goalPrio", "PvP: priority", "balanced", "How much health and armor count next to damage or healing.", S.GOAL_PRIO)
    check("shown", "Show the set button", "Also: /simbar")
    choice("style", "Style", "One button that opens a dropdown, or every set as its own button.", { { "menu", "One button with a dropdown" }, { "row", "All sets in a row" }, { "column", "All sets in a column" } })
    choice("direction", "Dropdown opens", "Automatic: towards the middle of the screen.", { { "auto", "Automatic" }, { "UP", "Up" }, { "DOWN", "Down" }, { "LEFT", "Left" }, { "RIGHT", "Right" } })
    slider("size", "Button size", "The action bar's own buttons are 45.", 18, 60, 1)
    slider("gap", "Space between buttons", nil, 0, 12, 1)
    slider("perLine", "Buttons per line", "More sets than this start another line.", 1, 12, 1)
    slider("opacity", "Opacity without the mouse (%)", "How visible the button is while the mouse is somewhere else.", 0, 100, 5)
    check("locked", "Lock the position", "Unlocked, drag the button to move it.")
    check("hideInCombat", "Hide in combat", nil)
    check("mySets", "Show my own equipment sets", "Sets you saved yourself in the game's Equipment Manager.")
    check("tools", "Show the goal and save icons", "Without them: /simgoal and /simsets sync")
    if WoWSimLab.Planner then
        local planner = WoWSimLab.Planner
        local iconShown = setmetatable({}, { __index = function(_, k) if k == "minimap" then return not planner:DB().hideIcon end end,
            __newindex = function(_, k, v) if k == "minimap" then planner:DB().hideIcon = not v or nil end end })
        local icon = Settings.RegisterAddOnSetting(cat, "WoWSimLab_MinimapButton", "minimap", iconShown, "boolean", "Show the minimap button", true)
        icon:SetValueChangedCallback(function() planner:PlaceIcon() end)
        Settings.CreateCheckbox(cat, icon, "Left-click: gear planner. Right-click: these settings. Without it: /simgear and /simbar options.")
    end
    for _, set in ipairs(WoWSimLab.Scoring:GetFourSets()) do
        if db.sets[set.name] == nil then db.sets[set.name] = true end
        check(set.name, "Show set: " .. ShortName(set), nil, db.sets)
    end
    Settings.RegisterAddOnCategory(cat)
    category = cat
end

function Bar:OpenOptions()
    if InCombatLockdown() then print("|cffff4444[WoWSimLab]|r The options open after the fight.") return end
    if category then Settings.OpenToCategory(category:GetID())
    else print("|cff00e5ff[WoWSimLab]|r /simbar lock, unlock, reset, menu, row, column, size 32") end
end

function Bar:Command(msg)
    local db = self:GetDB()
    local cmd, value = (msg or ""):lower():match("^%s*(%S*)%s*(%S*)")
    if cmd == "" then db.shown = not db.shown
    elseif cmd == "lock" or cmd == "unlock" then db.locked = cmd == "lock"
    elseif cmd == "menu" or cmd == "row" or cmd == "column" then db.style = cmd
    elseif cmd == "size" and tonumber(value) then db.size = math.max(18, math.min(60, tonumber(value)))
    elseif cmd == "reset" then
        for k, v in pairs(DEFAULTS) do db[k] = v end
        db.place = nil
        self:Place()
    else return self:OpenOptions() end
    self:Refresh()
end
