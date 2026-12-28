-- WoWSimLab: Dungeons.lua
-- Visual Dungeon -> Boss -> Item Icon upgrade browser (OneForAll 3rd-party panel + standalone /simdg)
-- Stamps the exact OneForAll upgrade arrow + 12x12 set icon(s) directly onto every boss drop icon.
WoWSimLab = WoWSimLab or {}

local Dungeons = {}
WoWSimLab.Dungeons = Dungeons

local GetItemInfoCompat = (C_Item and C_Item.GetItemInfo) or GetItemInfo

local showAllDungeons = false
local activeScrollChild = nil
local renderedWidgets = {}

local function ClearWidgets()
    for _, w in ipairs(renderedWidgets) do
        w:Hide()
        w:SetParent(nil)
    end
    wipe(renderedWidgets)
end

-- Collect dungeons & bosses that have at least 1 upgrade for any of the 4 sets
function Dungeons:ScanDungeonUpgrades(includeAllLevels)
    local results = {}
    if not WoWSimLab_Data or not WoWSimLab_Data.dungeonLoot or not WoWSimLab.Scoring then
        return results, false
    end

    local lvl = UnitLevel("player") or 1
    local cfg = WoWSimLab.Scoring:GetDB()
    local lookahead = cfg.lookaheadLevels or 5
    local sets = WoWSimLab.Scoring:GetFourSets()
    local anyUnloaded = false

    for _, dg in ipairs(WoWSimLab_Data.dungeonLoot) do
        local inRange = includeAllLevels or ((dg.maxLvl >= (lvl - 8)) and (dg.minLvl <= (lvl + lookahead + 3)))
        if inRange then
            local dgUpgrades = {}
            local setCounts = {}
            for i = 1, #sets do setCounts[i] = 0 end
            local totalUp = 0

            for _, bEntry in ipairs(dg.bosses or {}) do
                local bossItems = {}
                for _, itemID in ipairs(bEntry.items or {}) do
                    local name, link, quality, _, _, _, _, _, _, icon = GetItemInfoCompat(itemID)
                    if not link then
                        anyUnloaded = true
                    else
                        local eval = WoWSimLab.Scoring:EvaluateItem(link, false)
                        if eval and (eval.arrowType == "green" or eval.arrowType == "blue") then
                            table.insert(bossItems, {
                                itemID = itemID,
                                name = name,
                                link = link,
                                icon = icon,
                                quality = quality or 1,
                                eval = eval,
                            })
                            totalUp = totalUp + 1
                            for _, sDef in ipairs(eval.badgeSets or {}) do
                                for sIdx, s in ipairs(sets) do
                                    if s.id == sDef.id then
                                        setCounts[sIdx] = (setCounts[sIdx] or 0) + 1
                                    end
                                end
                            end
                        end
                    end
                end
                if #bossItems > 0 then
                    table.insert(dgUpgrades, { boss = bEntry.boss, items = bossItems })
                end
            end

            if totalUp > 0 then
                table.insert(results, {
                    name = dg.name,
                    minLvl = dg.minLvl,
                    maxLvl = dg.maxLvl,
                    totalUp = totalUp,
                    setCounts = setCounts,
                    bosses = dgUpgrades,
                })
            end
        end
    end

    table.sort(results, function(a, b)
        if a.totalUp ~= b.totalUp then return a.totalUp > b.totalUp end
        return a.minLvl < b.minLvl
    end)

    return results, anyUnloaded
end

-- Render visual Dungeon -> Boss -> Item Icons (with OFA arrows + small set icons) inside scrollChild
function Dungeons:RenderInto(scrollChild, width)
    if not scrollChild then return end
    ClearWidgets()
    activeScrollChild = scrollChild

    local sets = WoWSimLab.Scoring:GetFourSets()
    local list, anyUnloaded = self:ScanDungeonUpgrades(showAllDungeons)
    local y = -6
    local rowW = math.max(360, (width or 480) - 24)

    if #list == 0 then
        local empty = scrollChild:CreateFontString(nil, "OVERLAY", "GameFontHighlight")
        empty:SetPoint("TOPLEFT", scrollChild, "TOPLEFT", 10, -14)
        empty:SetText(anyUnloaded
            and "|cffffd100Loading WoW Forever dungeon item cache... click Refresh in 1s!|r"
            or "|cff94a3b8No dungeon upgrades found in this level range. Try toggling 'All Dungeons'.|r")
        table.insert(renderedWidgets, empty)
        scrollChild:SetHeight(60)
        if anyUnloaded and C_Timer and C_Timer.After then
            C_Timer.After(1.0, function()
                if scrollChild:IsVisible() then Dungeons:RenderInto(scrollChild, width) end
            end)
        end
        return
    end

    for _, dg in ipairs(list) do
        -- Dungeon Card Header
        local card = CreateFrame("Frame", nil, scrollChild, "BackdropTemplate")
        card:SetWidth(rowW)
        card:SetPoint("TOPLEFT", scrollChild, "TOPLEFT", 6, y)
        card:SetBackdrop({
            bgFile = "Interface\\ChatFrame\\ChatFrameBackground",
            edgeFile = "Interface\\Tooltips\\UI-Tooltip-Border",
            tile = false, edgeSize = 10,
            insets = { left = 3, right = 3, top = 3, bottom = 3 }
        })
        card:SetBackdropColor(0.06, 0.09, 0.14, 0.92)
        card:SetBackdropBorderColor(0.25, 0.45, 0.65, 0.8)
        table.insert(renderedWidgets, card)

        local dgTitle = card:CreateFontString(nil, "OVERLAY", "GameFontNormalLarge")
        dgTitle:SetPoint("TOPLEFT", card, "TOPLEFT", 10, -8)
        dgTitle:SetText(string.format("|cffffd100%s|r |cff94a3b8(Lvl %d-%d)|r", dg.name, dg.minLvl, dg.maxLvl))

        -- Per-set visual icon count badges on the dungeon header!
        local badgeStr = ""
        for i, sDef in ipairs(sets) do
            local cnt = dg.setCounts[i] or 0
            if cnt > 0 and sDef.icon then
                badgeStr = badgeStr .. string.format(" |T%s:14:14:0:0:64:64:4:60:4:60|t|cff2ecc71%d|r", sDef.icon, cnt)
            end
        end
        local dgBadges = card:CreateFontString(nil, "OVERLAY", "GameFontHighlightSmall")
        dgBadges:SetPoint("LEFT", dgTitle, "RIGHT", 8, 0)
        dgBadges:SetText(badgeStr)

        -- "Open in OFA" button if OneForAll_API is present
        if OneForAll_API and OneForAll_API.OpenDungeon then
            local ofaBtn = CreateFrame("Button", nil, card, "UIPanelButtonTemplate")
            ofaBtn:SetSize(82, 20)
            ofaBtn:SetPoint("TOPRIGHT", card, "TOPRIGHT", -8, -7)
            ofaBtn:SetText("Open in OFA")
            ofaBtn:SetScript("OnClick", function()
                OneForAll_API.OpenDungeon(dg.name)
            end)
        end

        local cy = -30
        for _, bossRow in ipairs(dg.bosses) do
            local bLabel = card:CreateFontString(nil, "OVERLAY", "GameFontHighlightSmall")
            bLabel:SetPoint("TOPLEFT", card, "TOPLEFT", 12, cy)
            bLabel:SetText("|cffcbd5e1" .. bossRow.boss .. "|r")
            cy = cy - 16

            -- Visual 32x32 Item Icons with OFA upgrade arrow + 12x12 set icon(s)!
            local x = 14
            local maxRowX = rowW - 44
            for _, it in ipairs(bossRow.items) do
                if x > maxRowX then
                    x = 14
                    cy = cy - 38
                end
                local btn = CreateFrame("Button", nil, card)
                btn:SetSize(34, 34)
                btn:SetPoint("TOPLEFT", card, "TOPLEFT", x, cy)

                local bg = btn:CreateTexture(nil, "BACKGROUND")
                bg:SetAllPoints(btn)
                local qr, qg, qb = GetItemQualityColor(it.quality or 1)
                bg:SetColorTexture(qr or 0.5, qg or 0.5, qb or 0.5, 0.9)

                local tex = btn:CreateTexture(nil, "ARTWORK")
                tex:SetPoint("TOPLEFT", btn, "TOPLEFT", 1.5, -1.5)
                tex:SetPoint("BOTTOMRIGHT", btn, "BOTTOMRIGHT", -1.5, 1.5)
                tex:SetTexture(it.icon or "Interface\\Icons\\INV_Misc_QuestionMark")
                tex:SetTexCoord(0.07, 0.93, 0.07, 0.93)

                -- The same arrow, percentage and spec icons as in the bags
                if WoWSimLab.Overlays and WoWSimLab.Overlays.ApplyToButton then
                    WoWSimLab.Overlays:ApplyToButton(btn, it.link, false)
                end

                btn:SetScript("OnEnter", function(self)
                    GameTooltip:SetOwner(self, "ANCHOR_RIGHT")
                    GameTooltip:SetHyperlink(it.link)
                    GameTooltip:Show()
                end)
                btn:SetScript("OnLeave", function() GameTooltip:Hide() end)
                btn:SetScript("OnClick", function()
                    if IsModifiedClick and IsModifiedClick("CHATLINK") and ChatEdit_InsertLink then
                        ChatEdit_InsertLink(it.link)
                    end
                end)

                x = x + 38
            end
            cy = cy - 42
        end

        local cardH = math.abs(cy) + 6
        card:SetHeight(cardH)
        y = y - cardH - 8
    end

    scrollChild:SetHeight(math.max(120, math.abs(y) + 12))

    if anyUnloaded and C_Timer and C_Timer.After then
        C_Timer.After(1.2, function()
            if scrollChild:IsVisible() then Dungeons:RenderInto(scrollChild, width) end
        end)
    end
end

-- Build shared browser content inside any host panel (OneForAll page OR standalone /simdg window)
function Dungeons:BuildBrowserUI(parentFrame)
    local topBar = CreateFrame("Frame", nil, parentFrame)
    topBar:SetHeight(32)
    topBar:SetPoint("TOPLEFT", parentFrame, "TOPLEFT", 8, -8)
    topBar:SetPoint("TOPRIGHT", parentFrame, "TOPRIGHT", -8, -8)

    local hdr = topBar:CreateFontString(nil, "OVERLAY", "GameFontNormalLarge")
    hdr:SetPoint("LEFT", topBar, "LEFT", 4, 0)
    hdr:SetText("|cff00e5ffDungeon Boss Upgrades|r |cffffd100(4-Set Icons)|r")

    local refreshBtn = CreateFrame("Button", nil, topBar, "UIPanelButtonTemplate")
    refreshBtn:SetSize(74, 22)
    refreshBtn:SetPoint("RIGHT", topBar, "RIGHT", -2, 0)
    refreshBtn:SetText("Refresh")

    local rangeBtn = CreateFrame("Button", nil, topBar, "UIPanelButtonTemplate")
    rangeBtn:SetSize(118, 22)
    rangeBtn:SetPoint("RIGHT", refreshBtn, "LEFT", -6, 0)
    rangeBtn:SetText("My Level Range")

    local scrollFrame = CreateFrame("ScrollFrame", nil, parentFrame, "UIPanelScrollFrameTemplate")
    scrollFrame:SetPoint("TOPLEFT", topBar, "BOTTOMLEFT", 0, -6)
    scrollFrame:SetPoint("BOTTOMRIGHT", parentFrame, "BOTTOMRIGHT", -26, 8)

    local scrollChild = CreateFrame("Frame", nil, scrollFrame)
    scrollChild:SetSize(480, 400)
    scrollFrame:SetScrollChild(scrollChild)

    local function doRefresh()
        local w = scrollFrame:GetWidth()
        if not w or w < 300 then w = 480 end
        scrollChild:SetWidth(w)
        Dungeons:RenderInto(scrollChild, w)
    end

    refreshBtn:SetScript("OnClick", doRefresh)
    rangeBtn:SetScript("OnClick", function()
        showAllDungeons = not showAllDungeons
        rangeBtn:SetText(showAllDungeons and "All Dungeons" or "My Level Range")
        doRefresh()
    end)

    parentFrame:SetScript("OnShow", doRefresh)
    return doRefresh
end

-- Register as a 2nd OneForAll 3rd-Party Plugin Page!
function Dungeons:RegisterOneForAllPage()
    local api = OneForAll_API
    if not (api and (api.version or 0) >= 1) then return end
    if self._ofaPageRegistered then return end
    self._ofaPageRegistered = true

    api.RegisterPanel({
        addon = "WoWSimLab",
        key = "wowsimlab_dungeon_upgrades",
        label = "Dungeon Boss Upgrades",
        desc = "Visual boss drop icons stamped with OneForAll arrows & your 4-set icons.",
        icon = "Interface\\Icons\\INV_Misc_Map_01",
        create = function(panel)
            Dungeons:BuildBrowserUI(panel)
        end,
    })
end

-- Standalone window (/simdg) in case user wants to open it directly
local standaloneFrame = nil
function Dungeons:ToggleStandalone()
    if OneForAll_API and OneForAll_API.OpenPanel then
        OneForAll_API.OpenPanel("wowsimlab_dungeon_upgrades")
        return
    end
    if not standaloneFrame then
        standaloneFrame = CreateFrame("Frame", "WoWSimLabDungeonsFrame", UIParent, "BackdropTemplate")
        standaloneFrame:SetSize(560, 480)
        standaloneFrame:SetPoint("CENTER")
        standaloneFrame:SetMovable(true)
        standaloneFrame:EnableMouse(true)
        standaloneFrame:RegisterForDrag("LeftButton")
        standaloneFrame:SetScript("OnDragStart", standaloneFrame.StartMoving)
        standaloneFrame:SetScript("OnDragStop", standaloneFrame.StopMovingOrSizing)
        standaloneFrame:SetBackdrop({
            bgFile = "Interface\\DialogFrame\\UI-DialogBox-Background-Dark",
            edgeFile = "Interface\\Tooltips\\UI-Tooltip-Border",
            tile = true, tileSize = 16, edgeSize = 16,
            insets = { left = 4, right = 4, top = 4, bottom = 4 }
        })
        local close = CreateFrame("Button", nil, standaloneFrame, "UIPanelCloseButton")
        close:SetPoint("TOPRIGHT", standaloneFrame, "TOPRIGHT", -4, -4)
        close:SetScript("OnClick", function() standaloneFrame:Hide() end)
        Dungeons:BuildBrowserUI(standaloneFrame)
    end
    if standaloneFrame:IsShown() then standaloneFrame:Hide() else standaloneFrame:Show() end
end

SLASH_SIMDG1 = "/simdg"
SlashCmdList["SIMDG"] = function()
    Dungeons:ToggleStandalone()
end

local dgBoot = CreateFrame("Frame")
dgBoot:RegisterEvent("PLAYER_LOGIN")
dgBoot:SetScript("OnEvent", function()
    Dungeons:RegisterOneForAllPage()
end)
