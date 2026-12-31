-- WoWSimLab: Planner.lua
-- The gear planner: all items of the site for every slot, ranked as on the site, and links to and from it.
-- The button on the minimap: left-click opens the planner, right-click the settings. Also /simgear
WoWSimLab = WoWSimLab or {}

local Planner = {}
WoWSimLab.Planner = Planner

local LEFT = { "head", "neck", "shoulders", "back", "chest", "wrist", "hands", "waist", "legs", "feet", "ring1", "ring2", "trinket1", "trinket2", "mainhand", "offhand", "relic" }
local NAMES = { head = "Head", neck = "Neck", shoulders = "Shoulders", back = "Back", chest = "Chest", wrist = "Wrist", hands = "Hands", waist = "Waist", legs = "Legs", feet = "Feet",
    ring1 = "Ring 1", ring2 = "Ring 2", trinket1 = "Trinket 1", trinket2 = "Trinket 2", mainhand = "Main hand", offhand = "Off hand", relic = "Ranged" }
local QUALITY = { [0] = "9d9d9d", "ffffff", "1eff00", "0070dd", "a335ee", "ff8000" }
local STATS = { { "all", "Any stat" }, { "heal", "Healing, spell power" }, { "agi", "Agility" }, { "ap", "Attack power" }, { "str", "Strength" }, { "sta", "Stamina" }, { "int", "Intellect" }, { "spi", "Spirit" } }
local SOURCES = { { "Dungeons", "dungeon" }, { "Raids", "raid" }, { "Quests", "quest" }, { "World drops", "world" }, { "Crafted", "crafted" }, { "PvP and reputation", "pvp", "rep" }, { "Vendors", "vendor" } }
local ROWS, ROW_HEIGHT, SLOT_HEIGHT = 9, 46, 25

local frame, slotButtons, rows, list, offset = nil, {}, {}, {}, 0
local slotNow, search, stat, owned = "head", "", "all", {}

local function Scoring() return WoWSimLab.Scoring end
local function Catalog() return WoWSimLab.Catalog end
local function Say(text) if frame then frame.note:SetText(text or "") end end
local function SlotName(slot)
    if slot == "relic" then
        local class = Catalog():Me().class
        return class == "SHAMAN" and "Totem" or class == "PALADIN" and "Libram" or class == "DRUID" and "Idol" or "Ranged"
    end
    return NAMES[slot]
end

-- =========================================================================
-- The plan: one for each set of a character
-- =========================================================================
function Planner:DB()
    WoWSimLabDB = WoWSimLabDB or {}
    WoWSimLabDB.planner = WoWSimLabDB.planner or { plans = {} }
    return WoWSimLabDB.planner
end

function Planner:Set()
    local sets = Scoring():GetFourSets()
    local index = self.setIndex
    if not index or not sets[index] then index = Scoring():GetActiveSetIndex() end
    return sets[index], index
end

function Planner:Level() return self.level or UnitLevel("player") or 1 end

local function Empty() return { gear = {}, versions = {}, enchants = {} } end

-- Items that are worn or owned, as a plan. picks: { slot = parsed item }
local function PlanOf(picks)
    local plan, missing = Empty(), 0
    for slot, p in pairs(picks) do
        local item = Catalog():Find(slot, p.id)
        if item then
            plan.gear[slot] = item.id
            plan.versions[item.id] = Catalog():VersionByName(item, p.name) or Catalog():VersionByName(item, (p.link or ""):match("%[(.-)%]"))
            local enchant = tonumber((p.link or ""):match("item:%d+:(%d+)"))
            plan.enchants[slot] = enchant and enchant > 0 and enchant or nil
        else missing = missing + 1 end
    end
    return plan, missing
end

function Planner:Worn()
    local picks = {}
    for slot, inv in pairs(Scoring().SLOT_TO_INVSLOT) do
        local link = GetInventoryItemLink("player", inv)
        picks[slot] = link and Scoring():ParseItem(link) or nil
    end
    return PlanOf(picks)
end

function Planner:Plan()
    local key = (UnitName("player") or "Unknown") .. "-" .. (GetRealmName() or "Realm")
    local plans = self:DB().plans
    plans[key] = plans[key] or {}
    local name = (self:Set().name or "Set")
    if not plans[key][name] then plans[key][name] = (self:Worn()) end
    return plans[key][name], plans[key], name
end

function Planner:Replace(plan, note)
    local _, plans, name = self:Plan()
    plans[name] = plan
    self:Refresh()
    Say(note)
end

local function Options()
    local db = Planner:DB()
    return { otherProfs = db.otherProfs, twins = search ~= "" }
end

function Planner:LoadWorn()
    local plan, missing = self:Worn()
    self:Replace(plan, missing > 0 and (missing .. " worn items are not in the item list.") or "This is the gear you wear.")
end

function Planner:LoadOwned()
    local set, index = self:Set()
    local picks = {}
    for slot, c in pairs(Scoring():GetOwnedPlan(index, set, self:Level()).set) do picks[slot] = c.entry.parsed end
    self:Replace(PlanOf(picks), "The best set of the gear you own.")
end

function Planner:LoadBest()
    local plan, opts = Empty(), Options()
    plan.enchants = self:Plan().enchants
    plan.enchants.mainhand, plan.enchants.offhand = nil, nil
    plan.talents = self:Plan().talents
    plan.gear = Catalog():BestSet(self:Set(), self:Level(), opts)
    self:Replace(plan, "The best set from the ticked sources at level " .. self:Level() .. ".")
end

function Planner:Pick(slot, item)
    local plan, removed = self:Plan(), {}
    if item then
        local moved
        for _, other in ipairs(Catalog():Clashes(plan.gear, slot, item)) do
            -- The same ring or trinket on the other side: they change places
            if other == Catalog().PARTNER[slot] and plan.gear[other] == item.id then plan.gear[other] = plan.gear[slot]; moved = true
            else plan.gear[other] = nil; removed[#removed + 1] = SlotName(other) end
        end
        if moved and not plan.gear[Catalog().PARTNER[slot]] then removed = {} end
    end
    if plan.gear[slot] ~= (item and item.id) and (slot == "mainhand" or slot == "offhand") then plan.enchants[slot] = nil end
    plan.gear[slot] = item and item.id or nil
    self:Refresh()
    Say(#removed > 0 and ("Taken off, because it cannot be worn together with this: " .. table.concat(removed, ", ")) or nil)
end

-- =========================================================================
-- The item list
-- =========================================================================
local function Matches(e)
    local item, db = e.item, Planner:DB()
    if e.later and not db.higher then return false end
    if e.prof or (item.isBoP and item.craft and not Planner.me.profs[item.craft]) then return false end
    if db.mine and not owned[item.id] then return false end
    local text = item.summary:lower()
    if stat ~= "all" and not (text:find(stat, 1, true) or (stat == "heal" and text:find("sp", 1, true))) then return false end
    if search == "" then return true end
    return item.name:lower():find(search, 1, true) or text:find(search, 1, true) or (e.source and e.source.detail:lower():find(search, 1, true)) or false
end

function Planner:Refresh()
    if not frame or not frame:IsShown() then return end
    local C, set, level = Catalog(), self:Set(), self:Level()
    local plan = self:Plan()
    self.me = C:Me()
    wipe(owned)
    for _, e in ipairs((Scoring():GetAllOwnedGear())) do if owned[e.parsed.id] ~= "equipped" then owned[e.parsed.id] = e.location end end

    local total, _, pieces = C:Total(plan.gear, plan.versions, set, level)
    local worn = self:Worn()
    local wornTotal = C:Total(worn.gear, worn.versions, set, level)
    local change = wornTotal > 0 and (total / wornTotal - 1) * 100 or 0
    frame.total:SetText(("Planned |cffffffff%.0f|r points, worn |cffffffff%.0f|r  %s"):format(total, wornTotal,
        math.abs(change) < 0.05 and "|cff9d9d9dsame|r" or ("|cff%s%+.1f%%|r"):format(change > 0 and "1eff00" or "9d9d9d", change)))
    frame.spec:SetText((set.name or "Set"):gsub("^Sim: ", ""))
    frame.level:SetText("Level " .. level)
    frame.goal:SetText("For: " .. Scoring():GoalText(set, level))
    for _, slot in ipairs(LEFT) do
        local b, item = slotButtons[slot], C:Find(slot, plan.gear[slot])
        b.item, b.piece = item, pieces[slot]
        b.label:SetText(SlotName(slot))
        if item then
            local version = pieces[slot] and pieces[slot].entry.parsed.version
            b.icon:SetTexture(C:GetIcon(item))
            b.name:SetText("|cff" .. QUALITY[item.quality] .. item.name .. (version and (" " .. version.name) or "") .. "|r")
            b.score:SetText(pieces[slot] and ("%.1f"):format(pieces[slot].score) or "")
        else
            b.icon:SetTexture("Interface\\PaperDoll\\UI-Backpack-EmptySlot")
            b.name:SetText("|cff808080Empty|r")
            b.score:SetText("")
        end
        if slot == slotNow then b.chosen:Show() else b.chosen:Hide() end
    end

    -- What each item changes compared with the planned one. A two-hander also takes the place of the off hand
    local opts = Options()
    opts.gear, opts.versions = plan.gear, plan.versions
    self.now = total - (C:Total(plan.gear, plan.versions, set, level, slotNow))
    local partner = slotNow == "mainhand" and "offhand" or slotNow == "offhand" and "mainhand"
    if partner then
        local rest = {}
        for k, v in pairs(plan.gear) do if k ~= partner then rest[k] = v end end
        self.nowBoth = total - (C:Total(rest, plan.versions, set, level, slotNow))
    end
    local main = C:Find("mainhand", plan.gear.mainhand)
    self.overTwoHander = slotNow == "offhand" and main and main.is2H
    self.hasOffhand = plan.gear.offhand ~= nil
    list = {}
    for _, e in ipairs(C:List(slotNow, level, set, opts)) do if Matches(e) then list[#list + 1] = e end end
    offset = math.max(0, math.min(offset, #list - ROWS))
    self:Draw()
end

function Planner:Draw()
    frame.count:SetText(("%s: %d items"):format(SlotName(slotNow), #list))
    if #list == 0 then frame.empty:Show() else frame.empty:Hide() end
    local plan = self:Plan()
    for i, row in ipairs(rows) do
        local e = list[offset + i]
        row.entry = e
        if e then
            local item, here = e.item, plan.gear[slotNow] == e.item.id
            row.icon:SetTexture(Catalog():GetIcon(item))
            row.name:SetText("|cff" .. QUALITY[item.quality] .. item.name .. (e.version and (" " .. e.version.name) or "") .. "|r"
                .. (item.unique and " |cffffd100Unique|r" or ""))
            local text = item.summary
            if e.version then
                local parts = {}
                for k, v in pairs(e.version.stats) do parts[#parts + 1] = "+" .. v .. " " .. k end
                table.sort(parts)
                text = text:gsub(",? ?Random Enchantment", "")
                text = text .. (text ~= "" and ", " or "") .. table.concat(parts, ", ")
            end
            row.stats:SetText(text)
            local where, drop = owned[item.id], Catalog():DropShort(item.id, e.source) -- the chance first: a long source is cut off at its end
            row.source:SetText((where and ("|cff40c0ff" .. (where == "equipped" and "Worn" or where == "bank" and "In your bank" or "In your bags") .. "|r  ") or "")
                .. (drop ~= "" and "|cffe2e8f0" .. drop .. "|r  " or "") .. (e.source and e.source.detail or ""))
            if e.bad then
                row.rank:SetText("|cffff6060Level " .. e.reqLvl .. "|r")
                row.gain:SetText("")
            else
                local c = Scoring().Grade(e.rank, e.share) -- as in the tooltips; only the first one is "100%"
                row.rank:SetText(("|cff%02x%02x%02x#%d  %d%%|r"):format(c[1], c[2], c[3], e.rank, e.rank > 1 and math.min(99, e.pct) or e.pct))
                local both = self.overTwoHander or (item.is2H and self.hasOffhand and slotNow == "mainhand")
                local gain = e.score - (both and self.nowBoth or self.now)
                row.gain:SetText(here and "|cff40c0ffPlanned|r" or ("|cff%s%+.1f|r"):format(gain > 0.05 and "1eff00" or "9d9d9d", gain))
            end
            row.level:SetText(("%.1f pts  |cff9d9d9dilvl %d|r"):format(e.score, item.ilvl))
            if here then row.chosen:Show() else row.chosen:Hide() end
            row:Show()
        else row:Hide() end
    end
    local most = math.max(0, #list - ROWS)
    frame.slider.setting = true
    frame.slider:SetMinMaxValues(0, most)
    frame.slider:SetValue(offset)
    frame.slider.setting = nil
    if most > 0 then frame.slider:Show() else frame.slider:Hide() end
end

function Planner:Scroll(to)
    offset = math.max(0, math.min(math.floor(to + 0.5), #list - ROWS, #list))
    if offset < 0 then offset = 0 end
    self:Draw()
end

function Planner:Select(slot)
    slotNow, offset = slot, 0
    self:Refresh()
    Say()
end

-- =========================================================================
-- Building the window
-- =========================================================================
local function Text(parent, font, width, justify)
    local t = parent:CreateFontString(nil, "OVERLAY", font or "GameFontHighlightSmall")
    if width then t:SetWidth(width) end
    t:SetJustifyH(justify or "LEFT")
    t:SetWordWrap(false)
    return t
end

local function Button(parent, text, width, onClick, tip)
    local b = CreateFrame("Button", nil, parent, "UIPanelButtonTemplate")
    b:SetSize(width, 22)
    b:SetText(text)
    b:SetScript("OnClick", onClick)
    if tip then
        b:SetScript("OnEnter", function(self) GameTooltip:SetOwner(self, "ANCHOR_TOP"); GameTooltip:AddLine(tip, 1, 0.82, 0, true); GameTooltip:Show() end)
        b:SetScript("OnLeave", function() GameTooltip:Hide() end)
    end
    return b
end

local function Check(parent, text, key, tip)
    local c = CreateFrame("CheckButton", nil, parent, "UICheckButtonTemplate")
    c:SetSize(22, 22)
    c.label = Text(c, "GameFontNormalSmall")
    c.label:SetPoint("LEFT", c, "RIGHT", 1, 0)
    c.label:SetText(text)
    c:SetChecked(Planner:DB()[key] and true or false)
    c:SetScript("OnClick", function(self) Planner:DB()[key] = self:GetChecked() and true or nil; offset = 0; Planner:Refresh() end)
    c:SetScript("OnEnter", function(self) GameTooltip:SetOwner(self, "ANCHOR_TOP"); GameTooltip:AddLine(tip, 1, 0.82, 0, true); GameTooltip:Show() end)
    c:SetScript("OnLeave", function() GameTooltip:Hide() end)
    return c
end

local function Menu(owner, build) if MenuUtil and MenuUtil.CreateContextMenu then MenuUtil.CreateContextMenu(owner, build) end end

-- The versions of a random-stats item
local function VersionMenu(owner, item, slot)
    local plan, set, level = Planner:Plan(), Planner:Set(), Planner:Level()
    Menu(owner, function(_, root)
        if root.SetScrollMode then root:SetScrollMode(400) end
        root:CreateTitle(item.name)
        local best = Catalog():Version(item, Scoring():GetWeightsForSet(set, level), slot)
        local function add(text, id)
            root:CreateRadio(text, function() return plan.versions[item.id] == id end, function() plan.versions[item.id] = id; Planner:Refresh() end)
        end
        add("Best for this set" .. (best and (" (" .. best.name .. ")") or ""), nil)
        for _, v in ipairs(item.versions) do
            local parts = {}
            for k, n in pairs(v.stats) do parts[#parts + 1] = "+" .. n .. " " .. k end
            table.sort(parts)
            add(v.name .. ": " .. table.concat(parts, ", "), v.id)
        end
    end)
end

local function ItemTip(self, item, version, hints)
    GameTooltip:SetOwner(self, "ANCHOR_RIGHT")
    GameTooltip:SetHyperlink("item:" .. item.id)
    if version then
        local parts = {}
        for k, v in pairs(version.stats) do parts[#parts + 1] = "+" .. v .. " " .. k end
        table.sort(parts)
        GameTooltip:AddLine(version.name .. ": " .. table.concat(parts, ", "), 0.1, 1, 0.1)
    end
    for _, h in ipairs(hints) do GameTooltip:AddLine(h, 0.6, 0.6, 0.6) end
    GameTooltip:Show()
end

local function LinkClick(item) -- Shift: into the chat, Ctrl: try it on
    if not (IsModifiedClick and IsModifiedClick() and HandleModifiedItemClick) then return false end
    local get = C_Item and C_Item.GetItemInfo or GetItemInfo
    local _, link = get(item.id)
    return link and HandleModifiedItemClick(link) or false
end

local function NewSlot(slot, n)
    local b = CreateFrame("Button", nil, frame)
    b:SetSize(318, SLOT_HEIGHT)
    b:SetPoint("TOPLEFT", frame, "TOPLEFT", 16, -70 - (n - 1) * SLOT_HEIGHT)
    b:SetHighlightTexture("Interface\\QuestFrame\\UI-QuestTitleHighlight", "ADD")
    b.chosen = b:CreateTexture(nil, "BACKGROUND")
    b.chosen:SetAllPoints(b)
    b.chosen:SetColorTexture(1, 0.82, 0, 0.18)
    b.label = Text(b, "GameFontNormalSmall", 62)
    b.label:SetPoint("LEFT", b, "LEFT", 4, 0)
    b.icon = b:CreateTexture(nil, "ARTWORK")
    b.icon:SetSize(21, 21)
    b.icon:SetPoint("LEFT", b, "LEFT", 68, 0)
    b.name = Text(b, "GameFontHighlightSmall", 176)
    b.name:SetPoint("LEFT", b, "LEFT", 95, 0)
    b.score = Text(b, "GameFontHighlightSmall", 42, "RIGHT")
    b.score:SetPoint("RIGHT", b, "RIGHT", -4, 0)
    b:RegisterForClicks("LeftButtonUp", "RightButtonUp")
    b:SetScript("OnClick", function(self, mouse)
        if mouse == "RightButton" then Planner:Pick(slot, nil)
        elseif not (self.item and LinkClick(self.item)) then Planner:Select(slot) end
    end)
    b:SetScript("OnEnter", function(self)
        if self.item then ItemTip(self, self.item, self.piece and self.piece.entry.parsed.version, { "Click: show the items for this slot", "Right-click: empty this slot" }) end
    end)
    b:SetScript("OnLeave", function() GameTooltip:Hide() end)
    return b
end

local function NewRow(n)
    local b = CreateFrame("Button", nil, frame)
    b:SetSize(498, ROW_HEIGHT - 2)
    b:SetPoint("TOPLEFT", frame, "TOPLEFT", 346, -120 - (n - 1) * ROW_HEIGHT)
    b:SetHighlightTexture("Interface\\QuestFrame\\UI-QuestTitleHighlight", "ADD")
    b.back = b:CreateTexture(nil, "BACKGROUND")
    b.back:SetAllPoints(b)
    b.back:SetColorTexture(1, 1, 1, n % 2 == 1 and 0.05 or 0.02)
    b.chosen = b:CreateTexture(nil, "BORDER")
    b.chosen:SetAllPoints(b)
    b.chosen:SetColorTexture(1, 0.82, 0, 0.14)
    b.icon = b:CreateTexture(nil, "ARTWORK")
    b.icon:SetSize(36, 36)
    b.icon:SetPoint("LEFT", b, "LEFT", 4, 0)
    b.name = Text(b, "GameFontHighlight", 328)
    b.name:SetPoint("TOPLEFT", b, "TOPLEFT", 46, -3)
    b.stats = Text(b, "GameFontHighlightSmall", 328)
    b.stats:SetPoint("TOPLEFT", b, "TOPLEFT", 46, -18)
    b.stats:SetTextColor(0.75, 0.75, 0.75)
    b.source = Text(b, "GameFontDisableSmall", 328)
    b.source:SetPoint("TOPLEFT", b, "TOPLEFT", 46, -31)
    b.rank = Text(b, "GameFontHighlight", 112, "RIGHT")
    b.rank:SetPoint("TOPRIGHT", b, "TOPRIGHT", -5, -3)
    b.gain = Text(b, "GameFontHighlightSmall", 112, "RIGHT")
    b.gain:SetPoint("TOPRIGHT", b, "TOPRIGHT", -5, -18)
    b.level = Text(b, "GameFontHighlightSmall", 112, "RIGHT")
    b.level:SetPoint("TOPRIGHT", b, "TOPRIGHT", -5, -31)
    b:RegisterForClicks("LeftButtonUp", "RightButtonUp")
    b:SetScript("OnClick", function(self, mouse)
        local e = self.entry
        if not e then return end
        if mouse == "RightButton" then if e.item.versions then VersionMenu(self, e.item, slotNow) end
        elseif not LinkClick(e.item) then
            if e.later then Say(("%s needs level %d. Raise the level at the top to plan with it."):format(e.item.name, e.reqLvl)) else Planner:Pick(slotNow, e.item) end
        end
    end)
    b:SetScript("OnEnter", function(self)
        if self.entry then ItemTip(self, self.entry.item, self.entry.version, { "Click: plan this item", self.entry.item.versions and "Right-click: choose its random stats" or nil }) end
    end)
    b:SetScript("OnLeave", function() GameTooltip:Hide() end)
    return b
end

local function Window(name, width, height, title)
    local f = CreateFrame("Frame", name, UIParent, "BackdropTemplate")
    f:SetSize(width, height)
    f:SetPoint("CENTER")
    f:SetFrameStrata("HIGH")
    f:SetToplevel(true)
    f:SetClampedToScreen(true)
    f:SetMovable(true)
    f:EnableMouse(true)
    f:RegisterForDrag("LeftButton")
    f:SetScript("OnDragStart", f.StartMoving)
    f:SetScript("OnDragStop", f.StopMovingOrSizing)
    f:SetBackdrop({ bgFile = "Interface\\DialogFrame\\UI-DialogBox-Background-Dark", edgeFile = "Interface\\DialogFrame\\UI-DialogBox-Border", tile = true, tileSize = 32, edgeSize = 24,
        insets = { left = 6, right = 6, top = 6, bottom = 6 } })
    f.title = Text(f, "GameFontNormalLarge")
    f.title:SetPoint("TOPLEFT", f, "TOPLEFT", 18, -15)
    f.title:SetText(title)
    f.close = CreateFrame("Button", nil, f, "UIPanelCloseButton")
    f.close:SetPoint("TOPRIGHT", f, "TOPRIGHT", -5, -5)
    f.close:SetScript("OnClick", function() f:Hide() end)
    if UISpecialFrames then table.insert(UISpecialFrames, name) end -- Escape closes it
    f:Hide()
    return f
end

function Planner:Build()
    frame = Window("WoWSimLabPlanner", 880, 594, "Gear Planner")
    frame.total = Text(frame, "GameFontNormal", 440, "RIGHT")
    frame.total:SetPoint("TOPRIGHT", frame, "TOPRIGHT", -42, -16)

    frame.spec = Button(frame, "", 130, function(b)
        Menu(b, function(_, root)
            root:CreateTitle("Plan gear for")
            for i, set in ipairs(Scoring():GetFourSets()) do
                root:CreateRadio(((set.name or "Set"):gsub("^Sim: ", "")), function() return select(2, Planner:Set()) == i end, function() Planner.setIndex = i; offset = 0; Planner:Refresh(); Say() end)
            end
        end)
    end, "The set this plan is for. Each set has its own plan.")
    frame.spec:SetPoint("TOPLEFT", frame, "TOPLEFT", 16, -41)
    frame.goal = Button(frame, "", 232, function(b) WoWSimLab.SetBar:GoalMenu(b) end, "What the gear is for: world, dungeon, raid or PvP. It also counts for tooltips and saved sets.")
    frame.goal:SetPoint("TOPLEFT", frame, "TOPLEFT", 150, -12)
    local function level(by) return function() Planner.level = math.max(1, math.min(60, Planner:Level() + by * (IsShiftKeyDown and IsShiftKeyDown() and 5 or 1))); offset = 0; Planner:Refresh() end end
    frame.down = Button(frame, "-", 24, level(-1), "One level lower (Shift: five)")
    frame.down:SetPoint("LEFT", frame.spec, "RIGHT", 10, 0)
    frame.level = Button(frame, "", 78, function() Planner.level = nil; offset = 0; Planner:Refresh() end, "The level to plan for. Click: back to your own level.")
    frame.level:SetPoint("LEFT", frame.down, "RIGHT", 1, 0)
    frame.up = Button(frame, "+", 24, level(1), "One level higher (Shift: five)")
    frame.up:SetPoint("LEFT", frame.level, "RIGHT", 1, 0)

    for n, slot in ipairs(LEFT) do slotButtons[slot] = NewSlot(slot, n) end

    -- Search and filters
    frame.search = CreateFrame("EditBox", nil, frame, "InputBoxTemplate")
    frame.search:SetSize(196, 20)
    frame.search:SetPoint("TOPLEFT", frame, "TOPLEFT", 354, -42)
    frame.search:SetAutoFocus(false)
    frame.search.hint = Text(frame.search, "GameFontDisableSmall")
    frame.search.hint:SetPoint("LEFT", frame.search, "LEFT", 2, 0)
    frame.search.hint:SetText("Search: name, stat, place")
    frame.search:SetScript("OnTextChanged", function(self)
        local text = (self:GetText() or ""):lower():match("^%s*(.-)%s*$")
        if text == "" then self.hint:Show() else self.hint:Hide() end
        if text ~= search then search, offset = text, 0; Planner:Refresh() end
    end)
    frame.search:SetScript("OnEscapePressed", function(self) self:SetText(""); self:ClearFocus() end)
    frame.search:SetScript("OnEnterPressed", function(self) self:ClearFocus() end)
    frame.sources = Button(frame, "Sources", 100, function(b)
        Menu(b, function(_, root)
            root:CreateTitle("Items from")
            local on = Catalog():Sources()
            for _, s in ipairs(SOURCES) do
                root:CreateCheckbox(s[1], function() return on[s[2]] end, function()
                    local value = not on[s[2]] or nil
                    for i = 2, #s do on[s[i]] = value end
                    offset = 0
                    Planner:Refresh()
                end)
            end
        end)
    end, "Where the items may come from. As on the site, raids are off until you tick them.")
    frame.sources:SetPoint("TOPLEFT", frame, "TOPLEFT", 560, -41)
    frame.stat = Button(frame, "Any stat", 150, function(b)
        Menu(b, function(_, root)
            for _, s in ipairs(STATS) do root:CreateRadio(s[2], function() return stat == s[1] end, function() stat = s[1]; frame.stat:SetText(s[2]); offset = 0; Planner:Refresh() end) end
        end)
    end, "Only items with this stat")
    frame.stat:SetPoint("LEFT", frame.sources, "RIGHT", 6, 0)
    frame.higher = Check(frame, "Higher levels", "higher", "Also items you cannot wear yet")
    frame.higher:SetPoint("TOPLEFT", frame, "TOPLEFT", 346, -66)
    frame.profs = Check(frame, "Made by others", "otherProfs", "Also crafted items of professions you do not have, if they can be traded")
    frame.profs:SetPoint("TOPLEFT", frame, "TOPLEFT", 474, -66)
    frame.mine = Check(frame, "Only what I own", "mine", "Worn, in your bags or in your bank")
    frame.mine:SetPoint("TOPLEFT", frame, "TOPLEFT", 612, -66)
    frame.count = Text(frame, "GameFontNormal", 300)
    frame.count:SetPoint("TOPLEFT", frame, "TOPLEFT", 350, -98)
    frame.clearSlot = Button(frame, "Empty slot", 90, function() Planner:Pick(slotNow, nil) end)
    frame.clearSlot:SetPoint("TOPLEFT", frame, "TOPLEFT", 754, -94)

    for n = 1, ROWS do rows[n] = NewRow(n) end
    frame.empty = Text(frame, "GameFontDisable", 440, "CENTER")
    frame.empty:SetPoint("TOPLEFT", frame, "TOPLEFT", 375, -240)
    frame.empty:SetText("No items. Try other sources or filters.")
    local wheel = CreateFrame("Frame", nil, frame)
    wheel:SetPoint("TOPLEFT", frame, "TOPLEFT", 346, -120)
    wheel:SetSize(516, ROWS * ROW_HEIGHT)
    wheel:EnableMouseWheel(true)
    wheel:SetScript("OnMouseWheel", function(_, delta) Planner:Scroll(offset - delta * 3) end)
    frame.wheel = wheel
    local slider = CreateFrame("Slider", nil, frame)
    slider:SetOrientation("VERTICAL")
    slider:SetPoint("TOPLEFT", frame, "TOPLEFT", 849, -120)
    slider:SetSize(14, ROWS * ROW_HEIGHT - 2)
    slider.back = slider:CreateTexture(nil, "BACKGROUND")
    slider.back:SetAllPoints(slider)
    slider.back:SetColorTexture(0, 0, 0, 0.4)
    slider:SetThumbTexture("Interface\\Buttons\\UI-ScrollBar-Knob")
    slider:SetMinMaxValues(0, 0)
    slider:SetValueStep(1)
    slider:EnableMouse(true)
    slider:SetScript("OnValueChanged", function(self, value) if not self.setting then Planner:Scroll(value) end end)
    frame.slider = slider

    frame.note = Text(frame, "GameFontNormalSmall", 846)
    frame.note:SetPoint("TOPLEFT", frame, "TOPLEFT", 18, -540)
    local at = 16
    for _, b in ipairs({
        { "Worn gear", 100, function() Planner:LoadWorn() end, "Start from the gear you wear" },
        { "Best I own", 100, function() Planner:LoadOwned() end, "The best set of what you wear and have in your bags and bank" },
        { "Best in game", 110, function() Planner:LoadBest() end, "The best set of all items from the ticked sources that you can use at this level" },
        { "Clear", 70, function() Planner:Replace(Empty()) end, "Empty every slot" },
    }) do
        local button = Button(frame, b[1], b[2], b[3], b[4])
        button:SetPoint("BOTTOMLEFT", frame, "BOTTOMLEFT", at, 14)
        at = at + b[2] + 6
        frame[b[1]] = button
    end
    frame.export = Button(frame, "Export to the site", 140, function() Planner:ShowLink() end, "A link that opens this gear in the simulator")
    frame.export:SetPoint("BOTTOMRIGHT", frame, "BOTTOMRIGHT", -16, 14)
    frame.import = Button(frame, "Import from the site", 150, function() Planner:ShowImport() end, "Load the gear you have on the site")
    frame.import:SetPoint("RIGHT", frame.export, "LEFT", -6, 0)
    self.frame, self.slots, self.rows = frame, slotButtons, rows
end

function Planner:Toggle()
    if frame and frame:IsShown() then return frame:Hide() end
    if not frame then self:Build() end
    frame:Show()
    self:Refresh()
end

-- =========================================================================
-- Links to and from the site
-- =========================================================================
local box
local function LinkBox()
    if box then return box end
    box = Window("WoWSimLabGearLink", 560, 150, "")
    box:SetFrameStrata("DIALOG")
    box.help = Text(box, "GameFontHighlightSmall", 520)
    box.help:SetPoint("TOPLEFT", box, "TOPLEFT", 20, -42)
    box.edit = CreateFrame("EditBox", nil, box, "InputBoxTemplate")
    box.edit:SetSize(510, 22)
    box.edit:SetPoint("TOPLEFT", box, "TOPLEFT", 26, -64)
    box.edit:SetAutoFocus(false)
    box.edit:SetScript("OnEscapePressed", function() box:Hide() end)
    box.edit:SetScript("OnEnterPressed", function() if box.go:IsShown() then Planner:Import(box.edit:GetText()) end end)
    box.edit:SetScript("OnTextChanged", function(self) -- the link to copy stays as it is
        if box.link and self:GetText() ~= box.link then self:SetText(box.link); self:HighlightText() end
    end)
    box.status = Text(box, "GameFontNormalSmall", 400)
    box.status:SetPoint("TOPLEFT", box, "TOPLEFT", 20, -96)
    box.go = Button(box, "Import", 100, function() Planner:Import(box.edit:GetText()) end)
    box.go:SetPoint("BOTTOMRIGHT", box, "BOTTOMRIGHT", -16, 14)
    Planner.box = box
    return box
end

function Planner:ShowLink()
    LinkBox()
    box.link = Catalog():Link(self:Plan(), self:Set(), self:Level())
    box.title:SetText("Export to the site")
    box.help:SetText("Press Ctrl+C, then paste the link into your browser's address bar.")
    box.status:SetText("Gear, enchants, talents and level are in the link.")
    box.go:Hide()
    box:Show()
    box.edit:SetText(box.link)
    box.edit:SetFocus()
    box.edit:HighlightText()
end

function Planner:ShowImport()
    LinkBox()
    box.link = nil
    box.title:SetText("Import from the site")
    box.help:SetText("On the site: Share, then copy \"Gear for the addon\". Paste it here with Ctrl+V.")
    box.status:SetText("Links of Wowhead's gear planner work too.")
    box.go:Show()
    box:Show()
    box.edit:SetText("")
    box.edit:SetFocus()
end

function Planner:Import(text)
    local plan, note = Catalog():Read(text)
    if not plan then box.status:SetText("|cffff6060" .. note .. "|r") return end
    for i, set in ipairs(Scoring():GetFourSets()) do -- the first set of the spec in the link
        if plan.spec and not set.utility and Catalog():SiteSpec(set) == plan.spec then self.setIndex = i; break end
    end
    self.level = plan.level ~= UnitLevel("player") and plan.level or nil
    plan.level, plan.spec = nil, nil
    box:Hide()
    if not frame then self:Build() end
    frame:Show()
    offset = 0
    self:Replace(plan, "Loaded from the link." .. (note and (" " .. note) or ""))
end

-- =========================================================================
-- The button on the minimap
-- =========================================================================
local icon
function Planner:PlaceIcon()
    if not icon then return end
    local db = self:DB()
    local angle, radius = math.rad(db.angle or 200), (Minimap:GetWidth() or 140) / 2 + 6
    icon:ClearAllPoints()
    icon:SetPoint("CENTER", Minimap, "CENTER", math.cos(angle) * radius, math.sin(angle) * radius)
    if db.hideIcon then icon:Hide() else icon:Show() end
end

local function IconClick(mouse)
    GameTooltip:Hide()
    if mouse == "RightButton" then WoWSimLab.SetBar:OpenOptions() else Planner:Toggle() end
end

function Planner:CreateIcon()
    if icon or not Minimap then return end
    icon = CreateFrame("Button", "WoWSimLabMinimapButton", Minimap)
    icon:SetSize(31, 31)
    icon:SetFrameStrata("MEDIUM")
    icon:SetFrameLevel(8)
    icon.back = icon:CreateTexture(nil, "BACKGROUND")
    icon.back:SetSize(24, 24)
    icon.back:SetPoint("CENTER")
    icon.back:SetTexture("Interface\\Minimap\\UI-Minimap-Background")
    icon.icon = icon:CreateTexture(nil, "ARTWORK")
    icon.icon:SetSize(18, 18)
    icon.icon:SetPoint("CENTER")
    icon.icon:SetTexture("Interface\\Icons\\INV_Chest_Plate06")
    icon.icon:SetTexCoord(0.08, 0.92, 0.08, 0.92)
    icon.ring = icon:CreateTexture(nil, "OVERLAY")
    icon.ring:SetSize(53, 53)
    icon.ring:SetPoint("TOPLEFT")
    icon.ring:SetTexture("Interface\\Minimap\\MiniMap-TrackingBorder")
    icon:SetHighlightTexture("Interface\\Minimap\\UI-Minimap-ZoomButton-Highlight", "ADD")
    icon:RegisterForClicks("LeftButtonUp", "RightButtonUp")
    icon:RegisterForDrag("LeftButton")
    icon:SetScript("OnClick", function(_, mouse) IconClick(mouse) end)
    icon:SetScript("OnDragStart", function(self)
        GameTooltip:Hide()
        self:SetScript("OnUpdate", function()
            local x, y = GetCursorPosition()
            local scale, mx, my = Minimap:GetEffectiveScale(), Minimap:GetCenter()
            Planner:DB().angle = math.deg(math.atan2(y / scale - my, x / scale - mx)) % 360
            Planner:PlaceIcon()
        end)
    end)
    icon:SetScript("OnDragStop", function(self) self:SetScript("OnUpdate", nil) end)
    icon:SetScript("OnEnter", function(self)
        GameTooltip:SetOwner(self, "ANCHOR_LEFT")
        GameTooltip:AddLine("WoWSimLab", 1, 1, 1)
        GameTooltip:AddLine("Left-click: gear planner", 0.1, 1, 0.1)
        GameTooltip:AddLine("Right-click: settings", 0.1, 1, 0.1)
        GameTooltip:AddLine("Drag to move", 0.6, 0.6, 0.6)
        GameTooltip:Show()
    end)
    icon:SetScript("OnLeave", function() GameTooltip:Hide() end)
    self.icon = icon
    self:PlaceIcon()
end

-- The game's own menu of addons at the minimap
function WoWSimLab_OnAddonCompartmentClick(_, mouse) IconClick(mouse) end

SLASH_SIMGEAR1 = "/simgear"
SlashCmdList["SIMGEAR"] = function(text)
    if (text or ""):find("gear", 1, true) then LinkBox(); Planner:Import(text) else Planner:Toggle() end
end

local events = CreateFrame("Frame")
WoWSimLab.Character.RegisterEvents(events, { "PLAYER_LOGIN", "PLAYER_EQUIPMENT_CHANGED", "PLAYER_LEVEL_UP" })
events:SetScript("OnEvent", function(_, event)
    if event == "PLAYER_LOGIN" then Planner:CreateIcon() else Planner:Refresh() end
end)
