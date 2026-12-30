-- WoWSimLab: Overlays.lua
-- Upgrade arrows + small set icons + DE/AH/Vendor triage badges
-- Covers: Blizzard Bags & Bank, Tooltips, Quest Rewards, and Group Loot Rolls.
WoWSimLab = WoWSimLab or {}

local Overlays = {}
WoWSimLab.Overlays = Overlays

local GetItemLinkCompat = (C_Container and C_Container.GetContainerItemLink) or GetContainerItemLink
local GetItemInfoCompat = (C_Item and C_Item.GetItemInfo) or GetItemInfo

local ARROW_UP, ARROW_DOWN = "Interface\\AddOns\\WoWSimLab\\ArrowUp", "Interface\\AddOns\\WoWSimLab\\ArrowDown" -- white: coloured below
-- Two questions, a colour for each. Is it an upgrade? The arrow, the gain, the frame and the icons compare with what you wear:
--   better: green up to 15%, blue up to 40%, violet above, orange = the best in the game (Scoring:GetTier)
--   the same, worn or the best you own: white
--   worse: yellow = less than 10%, red = less than 50%, grey = more
-- How good is it in the whole game? The bar, the rank and the share of the best (Grade):
--   orange = the best in slot, violet from 90%, blue from 75%, green from 50%, white from 25%, grey below
local RED, GREY, WHITE, YELLOW = { 239, 68, 68 }, { 148, 163, 184 }, { 226, 232, 240 }, { 250, 214, 90 }
local function Loss(delta, before)
    local pct = before > 0 and -delta / before or 1
    return pct < 0.1 and YELLOW or pct < 0.5 and RED or GREY
end
local function Grade(rank, share)
    share = share or 0
    return (rank == 1 or not rank and share >= 0.995) and { 255, 140, 26 } or share >= 0.9 and { 190, 90, 255 } or share >= 0.75 and { 56, 150, 255 }
        or share >= 0.5 and { 46, 204, 113 } or share >= 0.25 and WHITE or GREY
end
local TIER_COLOR = { bis = { 255, 140, 26 }, huge = { 190, 90, 255 }, good = { 56, 150, 255 }, normal = { 46, 204, 113 } }

local function FormatCopper(copper)
    if not copper or copper <= 0 then return "0c" end
    local g = math.floor(copper / 10000)
    local s = math.floor((copper % 10000) / 100)
    local c = copper % 100
    if g > 0 then return string.format("%dg %ds", g, s) end
    if s > 0 then return string.format("%ds %dc", s, c) end
    return string.format("%dc", c)
end

-- Our marks on an item button (bag, bank, quest, loot, merchant). Kept in a table of our own: Blizzard's buttons stay untouched.
local overlays = setmetatable({}, { __mode = "k" })
local function GetOrCreateOverlay(btn)
    if overlays[btn] then return overlays[btn] end
    local icon = btn.Icon or btn.icon -- quest rewards are wide: only their left end is the icon
    local ov = CreateFrame("Frame", nil, btn)
    ov:SetAllPoints(type(icon) == "table" and icon or btn)
    ov:SetFrameLevel((btn:GetFrameLevel() or 1) + 6)
    local width = tonumber(type(icon) == "table" and icon.GetWidth and icon:GetWidth() or btn:GetWidth()) or 0
    local size = width > 0 and math.max(0.75, math.min(1, width / 37)) or 1

    -- Top right: the arrow, over a dark copy of itself so it stands out on any icon
    local shade = ov:CreateTexture(nil, "OVERLAY", nil, 6)
    shade:SetSize(18 * size, 18 * size)
    shade:SetPoint("TOPRIGHT", ov, "TOPRIGHT", 1, 1)
    shade:SetTexture(ARROW_UP)
    shade:SetVertexColor(0, 0, 0, 0.9)
    local arrow = ov:CreateTexture(nil, "OVERLAY", nil, 7)
    arrow:SetSize(14 * size, 14 * size)
    arrow:SetPoint("CENTER", shade, "CENTER", 0, 0)
    arrow:SetTexture(ARROW_UP)
    ov.shade, ov.arrow = shade, arrow

    -- Bottom right: how much better it is
    local gain = ov:CreateFontString(nil, "OVERLAY", "GameFontHighlightSmall")
    gain:SetFont(STANDARD_TEXT_FONT, 11 * size, "OUTLINE")
    gain:SetPoint("BOTTOMRIGHT", ov, "BOTTOMRIGHT", 1, 1)
    ov.gain = gain

    -- Top left: up to 2 icons of the specs that want it
    ov.setIcons = {}
    for i = 1, 2 do
        local holder = CreateFrame("Frame", nil, ov)
        holder:SetSize(11 * size, 11 * size)
        holder:SetPoint("TOPLEFT", ov, "TOPLEFT", (i - 1) * 11 * size, 0)
        local bg = holder:CreateTexture(nil, "BACKGROUND")
        bg:SetAllPoints(holder)
        bg:SetColorTexture(0, 0, 0, 0.85)
        local tex = holder:CreateTexture(nil, "OVERLAY")
        tex:SetPoint("TOPLEFT", holder, "TOPLEFT", 1, -1)
        tex:SetPoint("BOTTOMRIGHT", holder, "BOTTOMRIGHT", -1, 1)
        tex:SetTexCoord(0.08, 0.92, 0.08, 0.92)
        holder.tex = tex
        ov.setIcons[i] = holder
    end

    -- Top right instead of the arrow: what to do with an item no spec wants (AH / DE / $)
    local tagBg = ov:CreateTexture(nil, "OVERLAY", nil, 5)
    tagBg:SetSize(20, 11)
    tagBg:SetPoint("TOPRIGHT", ov, "TOPRIGHT", -1, -1)
    tagBg:SetColorTexture(0.06, 0.08, 0.12, 0.85)
    ov.tagBg = tagBg
    local tagText = ov:CreateFontString(nil, "OVERLAY", "GameFontHighlightSmall")
    tagText:SetPoint("CENTER", tagBg, "CENTER", 0, 0)
    tagText:SetFont(STANDARD_TEXT_FONT, 9, "OUTLINE")
    ov.tagText = tagText

    overlays[btn] = ov
    return ov
end

local function ClearOverlay(btn)
    local ov = btn and overlays[btn]
    if not ov then return end
    for _, part in ipairs({ ov.shade, ov.arrow, ov.gain, ov.tagBg, ov.tagText, ov.setIcons[1], ov.setIcons[2] }) do part:Hide() end
end

local TAGS = { AH = "|cffffd100AH|r", DE = "|cffc084fcDE|r", VENDOR = "|cff94a3b8$|r" }
local waiting = false -- an item the game has not loaded yet
local function ApplyEvaluationToButton(btn, itemLink, isBagOrBank, isBound)
    if not btn then return end
    ClearOverlay(btn)
    if not itemLink or not WoWSimLab.Scoring then return end
    local eval = WoWSimLab.Scoring:EvaluateItem(itemLink, isBagOrBank, isBound)
    if not eval then
        if not GetItemInfoCompat(itemLink) then waiting = true end
        return
    end
    local ov = GetOrCreateOverlay(btn)
    ClearOverlay(btn)

    local a = eval.arrow
    if a then
        local c = a.main and TIER_COLOR[a.tier] or WHITE -- only another spec wants it: no upgrade colour
        ov.arrow:SetVertexColor(c[1] / 255, c[2] / 255, c[3] / 255, 1)
        ov.shade:Show()
        ov.arrow:Show()
        -- An item for a later level says which one; nothing to compare with says "new"
        ov.gain:SetText(a.level and ("L" .. a.level) or not a.main and "" or not a.pct and "new" or string.format("+%.0f%%", math.max(1, math.min(999, a.pct))))
        ov.gain:SetTextColor(c[1] / 255, c[2] / 255, c[3] / 255, 1)
        ov.gain:Show()
    end
    -- The spec the arrow is for comes first
    local n = 0
    local function spec(set)
        if n < 2 and set and set.icon then
            n = n + 1
            ov.setIcons[n].tex:SetTexture(set.icon)
            ov.setIcons[n]:Show()
        end
    end
    if a then spec(a.set) end
    for _, set in ipairs(eval.badgeSets or {}) do if not (a and a.set == set) then spec(set) end end
    if n == 0 and isBagOrBank and TAGS[eval.verdict] then
        ov.tagText:SetText(TAGS[eval.verdict])
        ov.tagBg:Show()
        ov.tagText:Show()
    end
end

function Overlays:ApplyToButton(btn, itemLink, isBagOrBank)
    ApplyEvaluationToButton(btn, itemLink, isBagOrBank)
end

-- =========================================================================
-- 1. BAGS & BANK. Forever draws both from pools: the buttons have no global names, the frame lists them.
-- =========================================================================
local function BagFrames()
    local list = { ContainerFrameCombinedBags }
    for i = 1, (NUM_CONTAINER_FRAMES or NUM_TOTAL_BAG_FRAMES or 13) do list[#list + 1] = _G["ContainerFrame" .. i] end
    return list
end

local function MarkItems(frame, show)
    if not (frame and frame:IsShown() and frame.EnumerateValidItems) then return end
    for a, b in frame:EnumerateValidItems() do
        local btn = type(a) == "table" and a or b -- bags give index and button, the bank only the button
        local bag, slot
        if btn.GetBankTabID then bag, slot = btn:GetBankTabID(), btn:GetContainerSlotID()
        else bag, slot = btn:GetBagID(), btn:GetID() end
        local info = bag and slot and C_Container and C_Container.GetContainerItemInfo and C_Container.GetContainerItemInfo(bag, slot)
        ApplyEvaluationToButton(btn, show and bag and slot and GetItemLinkCompat(bag, slot), true, info and info.isBound)
    end
end

function Overlays:RefreshBagsAndBank()
    if not WoWSimLab.Scoring then return end
    local show = WoWSimLab.Scoring:GetDB().showBagIcons
    for _, frame in pairs(BagFrames()) do MarkItems(frame, show) end
    MarkItems(BankPanel, show)
end

-- =========================================================================
-- 2. QUEST REWARDS: at the quest giver, in the quest log and beside the map
-- =========================================================================
function Overlays:RefreshQuestRewards()
    if not WoWSimLab.Scoring then return end
    local show = WoWSimLab.Scoring:GetDB().showQuestIcons
    local fromLog = QuestInfoFrame and QuestInfoFrame.questLog
    for _, frame in pairs({ QuestInfoRewardsFrame, MapQuestInfoRewardsFrame }) do
        for _, btn in ipairs(frame:IsShown() and frame.RewardButtons or {}) do
            local link
            if show and btn:IsShown() and btn.type and btn.objectType == "item" then
                local get = fromLog and GetQuestLogItemLink or GetQuestItemLink
                link = get and get(btn.type, btn:GetID())
                if not link then waiting = true end
            end
            ApplyEvaluationToButton(btn, link, false)
        end
    end
end

-- =========================================================================
-- 3. GROUP LOOT ROLL OVERLAYS
-- =========================================================================
function Overlays:RefreshLootRolls()
    if not WoWSimLab.Scoring then return end
    local cfg = WoWSimLab.Scoring:GetDB()
    for i = 1, (NUM_GROUP_LOOT_FRAMES or 4) do
        local frame = _G["GroupLootFrame" .. i]
        if frame and frame:IsShown() and frame.rollID then
            local iconBtn = frame.IconFrame or _G["GroupLootFrame" .. i .. "IconFrame"]
            if iconBtn then
                if cfg.showLootIcons then
                    local link = GetLootRollItemLink and GetLootRollItemLink(frame.rollID)
                    ApplyEvaluationToButton(iconBtn, link, false)
                else
                    ClearOverlay(iconBtn)
                end
            end
        end
    end
end

-- =========================================================================
-- 3B. MERCHANT / VENDOR OVERLAYS
-- =========================================================================
function Overlays:RefreshMerchant()
    if not WoWSimLab.Scoring or not MerchantFrame or not MerchantFrame:IsShown() then return end
    local cfg = WoWSimLab.Scoring:GetDB()
    local perPage = MERCHANT_ITEMS_PER_PAGE or 10
    local page = MerchantFrame.page or 1
    for i = 1, perPage do
        local btn = _G["MerchantItem" .. i .. "ItemButton"]
        if btn and btn:IsShown() then
            if cfg.showBagIcons and GetMerchantItemLink then
                local idx = (page - 1) * perPage + i
                local link = GetMerchantItemLink(idx)
                ApplyEvaluationToButton(btn, link, false)
            else
                ClearOverlay(btn)
            end
        end
    end
end

-- =========================================================================
-- 4. ITEM TOOLTIP: your main spec, or all of them while Alt is held
-- =========================================================================
local function Paint(c, text) return string.format("|cff%02x%02x%02x%s|r", c[1], c[2], c[3], text) end
local function Arrow(up, c) return string.format("|T%s:13:13:0:0:32:32:0:32:0:32:%d:%d:%d|t ", up and ARROW_UP or ARROW_DOWN, c[1], c[2], c[3]) end

-- A small bar: how close the item comes to the best one in the game, in the colour of that grade
local function Bar(share, c)
    local width, out = 36, ""
    local full = math.floor(width * share + 0.5)
    local function piece(w, r, g, b)
        if w > 0 then out = out .. string.format("|TInterface\\Buttons\\WHITE8X8:7:%d:0:0:8:8:0:8:0:8:%d:%d:%d|t", w, r, g, b) end
    end
    piece(full, c[1], c[2], c[3])
    piece(width - full, 51, 60, 77)
    return out .. " "
end

local function Gain(delta, before, c)
    local pct = before > 0 and delta < before * 10 and string.format(" (%+.0f%%)", delta / before * 100) or ""
    return Arrow(delta > 0, c) .. Paint(c, string.format("%+.1f%s", delta, pct))
end

-- The lines of one spec: { left, right }, its colour, and whether the spec can use the item.
-- The first line says how good the item is in the whole game, the second how it compares with what you wear, each in its
-- own colour (see the top). The panel has the second one.
function Overlays:DescribeSet(sr, itemLevel)
    local icon = sr.set.icon and ("|T" .. sr.set.icon .. ":14:14:0:0:64:64:4:60:4:60|t ") or ""
    local name = icon .. "|cff93c5fd" .. ((sr.set.name or ("Set " .. sr.idx)):gsub("^Sim: ", "")) .. "|r"
    if not sr.ok or sr.score <= 0 then
        return { { name, Paint(GREY, sr.ok and "No use" or sr.reason or "Can't use") } }, GREY, false
    end
    local function versus(item, place)
        return Paint(GREY, item and ("vs " .. item .. ((place == "bag" and " (bags)") or (place == "bank" and " (bank)") or "")) or "vs empty slot")
    end
    local color, lines, note = WHITE, { true }, nil
    if sr.apart then
        color = GREY
        note = Paint(GREY, sr.isBestOwned and "Your best, but a two-hander is better" or "Your set uses a two-hander")
    elseif sr.isUpgrade and not sr.isWorn then
        color = TIER_COLOR[sr.tier]
        lines[2] = { Gain(sr.gain, sr.over, color), versus(sr.overName, sr.overPlace) }
        if itemLevel > (UnitLevel("player") or 1) then note = Paint(GREY, "At level " .. itemLevel) end
    elseif sr.isBestOwned then
        note = Paint(WHITE, sr.isWorn and "Equipped, your best" or "Best you own")
        if not sr.isWorn and sr.isWornUpgrade then
            color = TIER_COLOR[sr.tier]
            lines[2] = { Gain(sr.gain, sr.over, color), versus(sr.overName, sr.overPlace) }
        end
    else
        if sr.gain > 0.05 then color = TIER_COLOR[WoWSimLab.Scoring:GetTier(sr.over > 0 and sr.gain / sr.over * 100 or nil)] -- but you own something better
        elseif sr.gain < -0.05 then color = Loss(sr.gain, sr.over) end
        lines[2] = { math.abs(sr.gain) > 0.05 and Gain(sr.gain, sr.over, color) or Paint(WHITE, "Same"), versus(sr.overName, sr.overPlace) }
        if sr.betterName then note = Paint(GREY, "You own better: " .. sr.betterName .. (sr.betterPlace == "bank" and " (bank)" or " (bags)")) end
    end
    local rank, share = nil, sr.share
    if WoWSimLab.Catalog and sr.rankOf then rank, share = WoWSimLab.Catalog:Rank(sr.rankOf, sr.set, sr.level, sr.score) end
    local standing = (rank and ("#" .. rank) or "") .. (share and string.format("%s%.0f%% of best", rank and "  " or "", math.min(share * 100, rank and rank > 1 and 99 or 100)) or "")
    local grade = Grade(rank, share)
    lines[1] = { (share and Bar(share, grade) or "") .. name .. (standing ~= "" and ("  " .. Paint(grade, standing)) or ""), string.format("|cffffffff%.1f|r", sr.score) }
    if note then lines[#lines + 1] = { note, " " } end
    return lines, color, true
end

-- A panel behind the lines of each spec, with a stripe in its colour. The main spec has a frame in that colour too
local function HidePanel(tooltip)
    for _, panel in ipairs(tooltip.wowSimPanels or {}) do for _, t in ipairs(panel) do t:Hide() end end
    tooltip.wowSimItem = nil
end
local function ShowPanel(tooltip, n, first, last, c)
    local name = tooltip.GetName and tooltip:GetName()
    local top, bottom = name and _G[name .. "TextLeft" .. first], name and _G[name .. "TextLeft" .. last]
    if not (top and bottom and tooltip.CreateTexture) then return end
    if not tooltip.wowSimPanels then
        tooltip.wowSimPanels = {}
        for _, script in ipairs({ "OnTooltipCleared", "OnHide" }) do
            if tooltip.HasScript and tooltip:HasScript(script) then tooltip:HookScript(script, HidePanel) end
        end
    end
    local panel = tooltip.wowSimPanels[n]
    if not panel then
        panel = {}
        for i = 1, 3 do panel[i] = tooltip:CreateTexture(nil, "BORDER", nil, i) end
        tooltip.wowSimPanels[n] = panel
    end
    for i, t in ipairs(panel) do
        local edge = i == 1 and 1 or 0 -- 1 is the frame, one pixel larger than 2, the fill; 3 is the stripe
        t:ClearAllPoints()
        t:SetPoint("TOPLEFT", top, "TOPLEFT", -5 - edge, 3 + edge)
        t:SetPoint("BOTTOMLEFT", bottom, "BOTTOMLEFT", -5 - edge, -3 - edge)
        if i == 3 then t:SetWidth(3) else t:SetPoint("RIGHT", tooltip, "RIGHT", -6 + edge, 0) end
    end
    local frame = n == 1 and c or { 51, 60, 77 }
    panel[1]:SetColorTexture(frame[1] / 255, frame[2] / 255, frame[3] / 255, n == 1 and 0.7 or 1)
    panel[2]:SetColorTexture(0.03 + c[1] / 2600, 0.04 + c[2] / 2600, 0.07 + c[3] / 2600, 1)
    panel[3]:SetColorTexture(c[1] / 255, c[2] / 255, c[3] / 255, 1)
    for _, t in ipairs(panel) do t:Show() end
end

-- Whether the tooltip shows a copy that is already bound
local function ShowsBound(tooltip, data)
    local name = tooltip.GetName and tooltip:GetName()
    for i = 2, 8 do
        local line = data and data.lines and data.lines[i]
        local region = name and _G[name .. "TextLeft" .. i]
        local text = line and line.leftText or (region and region.GetText and region:GetText())
        if text and (text == ITEM_SOULBOUND or text == ITEM_ACCOUNTBOUND or text == ITEM_BNETACCOUNTBOUND) then return true end
    end
    return false
end

function Overlays:FillTooltip(tooltip, tooltipData)
    if not tooltip or not WoWSimLab.Scoring then return end
    local own = tooltip.GetName and tooltip:GetName() or ""
    if own == "WoWSimLabScanTooltip" then return end
    if own:find("ShoppingTooltip") then return end -- "Equipped", beside the item under the mouse: that one says it all
    HidePanel(tooltip)
    local cfg = WoWSimLab.Scoring:GetDB()
    if not cfg.showTooltip then return end

    local link = nil
    if tooltip.GetItem then
        local ok, _, l = pcall(tooltip.GetItem, tooltip)
        if ok and l then link = l end
    end
    if not link and tooltipData then
        link = tooltipData.hyperlink
        if not link and tooltipData.id then
            local getInfo = (C_Item and C_Item.GetItemInfo) or GetItemInfo
            if getInfo then
                link = select(2, getInfo(tooltipData.id))
            end
        end
    end
    if not link then return end

    local eval = WoWSimLab.Scoring:EvaluateItem(link, true, ShowsBound(tooltip, tooltipData))
    if not eval then return end

    tooltip.wowSimItem = true
    local all = IsAltKeyDown and IsAltKeyDown() or false
    local active = WoWSimLab.Scoring:GetActiveSetIndex()
    tooltip:AddLine(" ")
    local level = eval.setResults[active] and eval.setResults[active].level
    tooltip:AddDoubleLine("|cff00e5ffWoWSimLab|r" .. (level and Paint(GREY, "  level " .. level) or ""), #eval.setResults > 1 and not all and Paint(GREY, "Hold Alt: all specs") or " ")

    -- The main spec first, then the others, each in a panel of its own. Specs that cannot use it come last, one line each
    local order, useless, others = { eval.setResults[active] }, {}, {}
    for idx, sr in ipairs(eval.setResults) do
        if idx ~= active then
            if all then
                local list = sr.ok and sr.score > 0 and order or useless
                list[#list + 1] = sr
            elseif sr.isUpgrade or (sr.isBestOwned and not sr.apart) then others[#others + 1] = sr end
        end
    end
    local panels = {}
    for n, sr in ipairs(order) do
        if n > 1 then tooltip:AddLine(" ") end
        local lines, color = self:DescribeSet(sr, eval.parsed.reqLvl or 0)
        for _, l in ipairs(lines) do tooltip:AddDoubleLine(l[1], l[2]) end
        local last = tooltip.NumLines and tooltip:NumLines()
        if last then panels[n] = { last - #lines + 1, last, color } end
    end
    for n, p in ipairs(panels) do ShowPanel(tooltip, n, p[1], p[2], p[3]) end
    if #useless > 0 then tooltip:AddLine(" ") end
    for _, sr in ipairs(useless) do
        local l = self:DescribeSet(sr, eval.parsed.reqLvl or 0)[1]
        tooltip:AddDoubleLine(l[1], l[2])
    end
    if #order + #useless > 1 or panels[1] then tooltip:AddLine(" ") end
    -- Without Alt: only which other specs want it
    if #others > 0 then
        local names = {}
        for _, sr in ipairs(others) do
            names[#names + 1] = (sr.isUpgrade and Arrow(true, WHITE) or "") .. ((sr.set.name or ""):gsub("^Sim: ", ""))
        end
        tooltip:AddLine("Also good for: " .. table.concat(names, ", "), 0.58, 0.77, 0.99)
    end

    for _, line in ipairs(WoWSimLab.Scoring:GetSituationalLines(eval.parsed.id)) do
        if line.on then tooltip:AddLine(line.text .. " (counted here)", 0.58, 0.77, 0.99)
        else tooltip:AddLine(line.text .. " (not counted here)", 0.55, 0.6, 0.68) end
    end

    -- Verdict Line + TSM Price Details if relevant
    local vc = eval.verdictColor or { 0.8, 0.8, 0.8 }
    local ahVal, deVal = WoWSimLab.Scoring:GetTSMPrices(link, eval.parsed.id)
    local extra = ""
    if eval.verdict == "AH" and ahVal > 0 then
        extra = " (TSM: " .. FormatCopper(ahVal) .. ")"
    elseif eval.verdict == "DE" and deVal > 0 then
        extra = " (DE: " .. FormatCopper(deVal) .. ")"
    elseif eval.verdict == "VENDOR" and (eval.parsed.sellPrice or 0) > 0 then
        extra = " (" .. FormatCopper(eval.parsed.sellPrice) .. ")"
    end
    tooltip:AddLine(">> " .. eval.verdictLabel .. extra, vc[1], vc[2], vc[3])
    tooltip:Show()
end

-- Throttled refresh
local refreshQueued = false
function Overlays:RequestRefresh()
    if refreshQueued then return end
    refreshQueued = true
    if C_Timer and C_Timer.After then
        C_Timer.After(0.08, function()
            refreshQueued = false
            Overlays:RefreshBagsAndBank()
            Overlays:RefreshQuestRewards()
            Overlays:RefreshLootRolls()
            Overlays:RefreshMerchant()
        end)
    else
        refreshQueued = false
        self:RefreshBagsAndBank()
    end
end

-- Writes the open item tooltips again
local function RewriteTooltips()
    for _, tt in ipairs({ GameTooltip, ItemRefTooltip }) do
        if tt and tt.wowSimItem and tt:IsShown() then
            if tt.RefreshData then tt:RefreshData()
            elseif tt.GetOwner and tt:GetOwner() and tt:GetOwner().UpdateTooltip then tt:GetOwner():UpdateTooltip() end
        end
    end
end

-- Another main spec: every mark and open tooltip is about that one now
function Overlays:SpecChanged()
    if not self._initialized then return end
    self:RequestRefresh()
    RewriteTooltips()
end

-- Initialize all hooks safely
function Overlays:Init()
    if self._initialized then return end
    self._initialized = true

    if TooltipDataProcessor and TooltipDataProcessor.AddTooltipPostCall and Enum and Enum.TooltipDataType and Enum.TooltipDataType.Item then
        TooltipDataProcessor.AddTooltipPostCall(Enum.TooltipDataType.Item, function(tooltip, data)
            Overlays:FillTooltip(tooltip, data)
        end)
    else
        for _, tt in ipairs({ GameTooltip, ItemRefTooltip, ShoppingTooltip1, ShoppingTooltip2 }) do
            if tt and tt.HasScript and tt:HasScript("OnTooltipSetItem") and tt.HookScript then
                pcall(tt.HookScript, tt, "OnTooltipSetItem", function(t) Overlays:FillTooltip(t) end)
            end
        end
    end

    if hooksecurefunc then
        local function redraw() Overlays:RequestRefresh() end
        for _, frame in pairs(BagFrames()) do
            if frame.UpdateItems then hooksecurefunc(frame, "UpdateItems", redraw) end
        end
        for _, name in ipairs({ "GenerateItemSlotsForSelectedTab", "RefreshAllItemsForSelectedTab" }) do
            if BankPanel and BankPanel[name] then hooksecurefunc(BankPanel, name, redraw) end
        end
        if QuestInfo_Display then
            hooksecurefunc("QuestInfo_Display", function() Overlays:RequestRefresh() end)
        end
        if GroupLootContainer_OpenNewFrame then
            hooksecurefunc("GroupLootContainer_OpenNewFrame", function() Overlays:RequestRefresh() end)
        end
        if MerchantFrame_UpdateMerchantInfo then
            hooksecurefunc("MerchantFrame_UpdateMerchantInfo", function() Overlays:RequestRefresh() end)
        end
    end

    -- Pressing or releasing Alt over an item writes its tooltip again
    local keys = CreateFrame("Frame")
    WoWSimLab.Character.RegisterEvents(keys, { "MODIFIER_STATE_CHANGED" })
    keys:SetScript("OnEvent", function(_, _, key)
        if key ~= "LALT" and key ~= "RALT" then return end
        RewriteTooltips()
    end)

    local ev = CreateFrame("Frame")
    WoWSimLab.Character.RegisterEvents(ev, {
        "BAG_UPDATE_DELAYED", "PLAYER_EQUIPMENT_CHANGED", "PLAYER_LEVEL_UP", "BANKFRAME_OPENED", "BANKFRAME_CLOSED", "PLAYERBANKSLOTS_CHANGED",
        "QUEST_DETAIL", "QUEST_COMPLETE", "QUEST_ITEM_UPDATE", "GET_ITEM_INFO_RECEIVED", "START_LOOT_ROLL",
        "PLAYER_ENTERING_WORLD", "ZONE_CHANGED_NEW_AREA", "ZONE_CHANGED", "ZONE_CHANGED_INDOORS", -- some bonuses only count in some places
        "CHARACTER_POINTS_CHANGED", "TRAIT_CONFIG_UPDATED", "ACTIVE_COMBAT_CONFIG_CHANGED" -- talents: Classic, then Forever
    })
    ev:SetScript("OnEvent", function(_, event)
        if event == "GET_ITEM_INFO_RECEIVED" then
            local gear = WoWSimLab.Scoring and WoWSimLab.Scoring.gearNotLoaded
            if not waiting and not gear then return end -- the game loads items all the time
            waiting = false
            if gear then
                WoWSimLab.Scoring.gearNotLoaded = nil
                WoWSimLab.Scoring:InvalidateCaches()
            end
        elseif event == "BANKFRAME_OPENED" then
            if WoWSimLab.Scoring then WoWSimLab.Scoring:SetBankOpen(true) end
            if WoWSimLab.Sets and WoWSimLab.Sets.OnBankOpened then WoWSimLab.Sets:OnBankOpened() end
        elseif event == "BANKFRAME_CLOSED" then
            if WoWSimLab.Scoring then WoWSimLab.Scoring:SetBankOpen(false) end
        elseif event == "PLAYER_ENTERING_WORLD" or event:find("^ZONE_CHANGED") then
            if WoWSimLab.Scoring then WoWSimLab.Scoring:PlaceChanged() end
            return
        elseif event == "CHARACTER_POINTS_CHANGED" or event == "TRAIT_CONFIG_UPDATED" or event == "ACTIVE_COMBAT_CONFIG_CHANGED" then
            WoWSimLab.Character:Reset()
            if WoWSimLab.Scoring then WoWSimLab.Scoring:InvalidateCaches() end
        elseif event == "BAG_UPDATE_DELAYED" or event == "PLAYER_EQUIPMENT_CHANGED" or event == "PLAYER_LEVEL_UP" or event == "PLAYERBANKSLOTS_CHANGED" then
            if WoWSimLab.Scoring then WoWSimLab.Scoring:InvalidateCaches() end
        end
        Overlays:RequestRefresh()
    end)
end
