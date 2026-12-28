-- WoWSimLab: Overlays.lua
-- Upgrade arrows + small set icons + DE/AH/Vendor triage badges
-- Covers: Blizzard Bags & Bank, Tooltips, Quest Rewards, and Group Loot Rolls.
WoWSimLab = WoWSimLab or {}

local Overlays = {}
WoWSimLab.Overlays = Overlays

local GetItemLinkCompat = (C_Container and C_Container.GetContainerItemLink) or GetContainerItemLink
local GetNumSlotsCompat = (C_Container and C_Container.GetContainerNumSlots) or GetContainerNumSlots

local ARROW_UP, ARROW_DOWN = "Interface\\AddOns\\WoWSimLab\\ArrowUp", "Interface\\AddOns\\WoWSimLab\\ArrowDown" -- white: coloured below
local GREEN, BLUE, RED, GREY = { 46, 204, 113 }, { 56, 189, 248 }, { 239, 68, 68 }, { 148, 163, 184 }

local function FormatCopper(copper)
    if not copper or copper <= 0 then return "0c" end
    local g = math.floor(copper / 10000)
    local s = math.floor((copper % 10000) / 100)
    local c = copper % 100
    if g > 0 then return string.format("%dg %ds", g, s) end
    if s > 0 then return string.format("%ds %dc", s, c) end
    return string.format("%dc", c)
end

-- Create or reuse overlay frame on any item button (Bag, Bank, Quest, Loot)
local function GetOrCreateOverlay(btn)
    if not btn then return nil end
    if btn.wowSimOverlay then return btn.wowSimOverlay end

    local ov = CreateFrame("Frame", nil, btn)
    ov:SetAllPoints(btn)
    ov:SetFrameLevel((btn:GetFrameLevel() or 1) + 6)

    -- Top-Right: upgrade arrow
    local arrow = ov:CreateTexture(nil, "OVERLAY", nil, 7)
    arrow:SetSize(16, 16)
    arrow:SetPoint("TOPRIGHT", ov, "TOPRIGHT", -1, -1)
    arrow:Hide()
    ov.arrow = arrow

    -- Bottom-Left: Up to 2 small set icons (12x12) showing which sets this item is good for
    ov.setIcons = {}
    for i = 1, 2 do
        local holder = CreateFrame("Frame", nil, ov)
        holder:SetSize(13, 13)
        holder:SetPoint("BOTTOMLEFT", ov, "BOTTOMLEFT", 1 + (i - 1) * 13, 1)
        local bg = holder:CreateTexture(nil, "BACKGROUND")
        bg:SetAllPoints(holder)
        bg:SetColorTexture(0, 0, 0, 0.85)
        local tex = holder:CreateTexture(nil, "OVERLAY")
        tex:SetPoint("TOPLEFT", holder, "TOPLEFT", 1, -1)
        tex:SetPoint("BOTTOMRIGHT", holder, "BOTTOMRIGHT", -1, 1)
        tex:SetTexCoord(0.08, 0.92, 0.08, 0.92)
        holder.tex = tex
        holder:Hide()
        ov.setIcons[i] = holder
    end

    -- Top-Right / Bottom-Right: Triage tag (AH / DE / V) for non-upgrade bag/bank items
    local tagBg = ov:CreateTexture(nil, "OVERLAY", nil, 5)
    tagBg:SetSize(20, 11)
    tagBg:SetPoint("TOPRIGHT", ov, "TOPRIGHT", -1, -1)
    tagBg:SetColorTexture(0.06, 0.08, 0.12, 0.85)
    tagBg:Hide()
    ov.tagBg = tagBg

    local tagText = ov:CreateFontString(nil, "OVERLAY", "GameFontHighlightSmall")
    tagText:SetPoint("CENTER", tagBg, "CENTER", 0, 0)
    tagText:SetFont(STANDARD_TEXT_FONT, 9, "OUTLINE")
    tagText:Hide()
    ov.tagText = tagText

    btn.wowSimOverlay = ov
    return ov
end

local function ClearOverlay(btn)
    local ov = btn and btn.wowSimOverlay
    if not ov then return end
    ov.arrow:Hide()
    ov.tagBg:Hide()
    ov.tagText:Hide()
    for _, h in ipairs(ov.setIcons) do h:Hide() end
end

local function ApplyEvaluationToButton(btn, itemLink, isBagOrBank)
    if not btn then return end
    if not itemLink or not WoWSimLab.Scoring then
        ClearOverlay(btn)
        return
    end

    local eval = WoWSimLab.Scoring:EvaluateItem(itemLink, isBagOrBank)
    if not eval then
        ClearOverlay(btn)
        return
    end

    local ov = GetOrCreateOverlay(btn)
    ClearOverlay(btn)

    -- 1. Upgrade arrow: green for your main spec, blue for another spec or a later level
    if eval.arrowType then
        local c = eval.arrowType == "green" and GREEN or BLUE
        ov.arrow:SetTexture(ARROW_UP)
        ov.arrow:SetVertexColor(c[1] / 255, c[2] / 255, c[3] / 255, 1)
        ov.arrow:Show()
    end

    -- 2. Small Set Icon(s) for whichever of the 4 sets want this item
    if eval.badgeSets and #eval.badgeSets > 0 then
        for i = 1, math.min(2, #eval.badgeSets) do
            local sDef = eval.badgeSets[i]
            if sDef and sDef.icon then
                ov.setIcons[i].tex:SetTexture(sDef.icon)
                ov.setIcons[i]:Show()
            end
        end
    elseif isBagOrBank then
        -- 3. Triage Pill (AH / DE / V) when not needed by any of the 4 sets
        if eval.verdict == "AH" then
            ov.tagText:SetText("|cffffd100AH|r")
            ov.tagBg:Show()
            ov.tagText:Show()
        elseif eval.verdict == "DE" then
            ov.tagText:SetText("|cffc084fcDE|r")
            ov.tagBg:Show()
            ov.tagText:Show()
        elseif eval.verdict == "VENDOR" then
            ov.tagText:SetText("|cff94a3b8$|r")
            ov.tagBg:Show()
            ov.tagText:Show()
        end
    end
end

function Overlays:ApplyToButton(btn, itemLink, isBagOrBank)
    ApplyEvaluationToButton(btn, itemLink, isBagOrBank)
end

-- =========================================================================
-- 1. BLIZZARD BAGS & BANK OVERLAYS (Zero Baganator required)
-- =========================================================================
function Overlays:RefreshBagsAndBank()
    if not WoWSimLab.Scoring then return end
    local cfg = WoWSimLab.Scoring:GetDB()

    -- Classic individual bag frames (ContainerFrame1..13)
    for fIdx = 1, (NUM_CONTAINER_FRAMES or 13) do
        local frame = _G["ContainerFrame" .. fIdx]
        if frame and frame:IsShown() then
            local bagID = frame:GetID()
            local numSlots = frame.size or (GetNumSlotsCompat and GetNumSlotsCompat(bagID)) or 0
            for slotIdx = 1, numSlots do
                local btn = _G["ContainerFrame" .. fIdx .. "Item" .. slotIdx]
                if btn then
                    if cfg.showBagIcons then
                        local realSlot = btn:GetID()
                        local link = GetItemLinkCompat and GetItemLinkCompat(bagID, realSlot)
                        ApplyEvaluationToButton(btn, link, true)
                    else
                        ClearOverlay(btn)
                    end
                end
            end
        end
    end

    -- Combined Bags frame (if enabled in 1.15 / WoW Forever)
    if ContainerFrameCombinedBags and ContainerFrameCombinedBags:IsShown() and ContainerFrameCombinedBags.EnumerateValidItems then
        for _, btn in ContainerFrameCombinedBags:EnumerateValidItems() do
            if cfg.showBagIcons and btn.GetBagID and btn.GetID then
                local link = GetItemLinkCompat and GetItemLinkCompat(btn:GetBagID(), btn:GetID())
                ApplyEvaluationToButton(btn, link, true)
            else
                ClearOverlay(btn)
            end
        end
    end

    -- Main Bank Frame (BankFrameItem1..28)
    if BankFrame and BankFrame:IsShown() then
        for slotIdx = 1, (NUM_BANKGENERIC_SLOTS or 28) do
            local btn = _G["BankFrameItem" .. slotIdx]
            if btn then
                if cfg.showBagIcons then
                    local link = GetItemLinkCompat and GetItemLinkCompat(-1, slotIdx)
                    ApplyEvaluationToButton(btn, link, true)
                else
                    ClearOverlay(btn)
                end
            end
        end
    end
end

-- =========================================================================
-- 2. QUEST REWARD OVERLAYS
-- =========================================================================
function Overlays:RefreshQuestRewards()
    if not WoWSimLab.Scoring then return end
    local cfg = WoWSimLab.Scoring:GetDB()
    local numChoices = (GetNumQuestChoices and GetNumQuestChoices()) or 0
    local numRewards = (GetNumQuestRewards and GetNumQuestRewards()) or 0
    local total = numChoices + numRewards

    for i = 1, math.max(total, 10) do
        local btn = _G["QuestInfoRewardsFrameQuestInfoItem" .. i]
        if btn and btn:IsShown() then
            if cfg.showQuestIcons and btn.type and btn.GetID then
                local link = GetQuestItemLink and GetQuestItemLink(btn.type, btn:GetID())
                ApplyEvaluationToButton(btn, link, false)
            else
                ClearOverlay(btn)
            end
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

-- A small bar: how close the item comes to the best one in the game
local function Bar(share)
    local width, out = 36, ""
    local full = math.floor(width * share + 0.5)
    local function piece(w, r, g, b)
        if w > 0 then out = out .. string.format("|TInterface\\Buttons\\WHITE8X8:7:%d:0:0:8:8:0:8:0:8:%d:%d:%d|t", w, r, g, b) end
    end
    piece(full, 255, 209, 0)
    piece(width - full, 51, 60, 77)
    return out .. " "
end

local function Gain(delta, before, c)
    local pct = before > 0 and delta < before * 10 and string.format(" (%+.0f%%)", delta / before * 100) or ""
    return Arrow(delta > 0, c) .. Paint(c, string.format("%+.1f%s", delta, pct))
end

-- The lines of one spec: { left, right }, and whether it is an upgrade
function Overlays:DescribeSet(sr, itemLevel)
    local icon = sr.set.icon and ("|T" .. sr.set.icon .. ":14:14:0:0:64:64:4:60:4:60|t ") or ""
    local name = icon .. "|cff93c5fd" .. ((sr.set.name or ("Set " .. sr.idx)):gsub("^Sim: ", "")) .. "|r"
    if not sr.ok or sr.score <= 0 then
        return { { name, Paint(GREY, sr.ok and "No use" or sr.reason or "Can't use") } }, false
    end
    local lines = { { (sr.share and Bar(sr.share) or "") .. name, string.format("|cffffffff%.1f|r", sr.score) } }
    local function versus(item, place)
        return Paint(GREY, item and ("vs " .. item .. ((place == "bag" and " (bags)") or (place == "bank" and " (bank)") or "")) or "vs empty slot")
    end
    local note, up
    if sr.isUpgrade then
        local later = itemLevel > (UnitLevel("player") or 1)
        up = true
        lines[2] = { Gain(sr.delta, sr.baseline, later and BLUE or GREEN), versus(sr.rivalName, sr.rivalPlace) }
        if later then note = Paint(BLUE, "At level " .. itemLevel) end
    elseif sr.isBestOwned then
        if sr.isWorn then
            note = Paint(GREEN, "Equipped, your best")
        elseif sr.isWornUpgrade then
            up = true
            lines[2] = { Gain(sr.wornGain, sr.wornScore, GREEN), versus(sr.wornName) }
            note = Paint(GREEN, "Best you own")
        else
            note = Paint(BLUE, "Best you own")
        end
    elseif sr.delta < 0 then
        lines[2] = { Gain(sr.delta, sr.baseline, RED), versus(sr.rivalName, sr.rivalPlace) }
    else
        lines[2] = { Paint(GREY, "Same"), versus(sr.rivalName, sr.rivalPlace) }
    end
    local share = sr.share and Paint(GREY, string.format("%.0f%% of best at level %d", sr.share * 100, sr.level))
    if share or note then lines[#lines + 1] = { share or note, share and note or " " } end
    return lines, up
end

-- A coloured panel behind the lines of the main spec
local function HidePanel(tooltip)
    if tooltip.wowSimPanel then for _, t in ipairs(tooltip.wowSimPanel) do t:Hide() end end
    tooltip.wowSimItem = nil
end
local function ShowPanel(tooltip, first, last, up)
    local name = tooltip.GetName and tooltip:GetName()
    local top, bottom = name and _G[name .. "TextLeft" .. first], name and _G[name .. "TextLeft" .. last]
    if not (top and bottom and tooltip.CreateTexture) then return end
    if not tooltip.wowSimPanel then
        tooltip.wowSimPanel = { tooltip:CreateTexture(nil, "BORDER", nil, 1), tooltip:CreateTexture(nil, "BORDER", nil, 2) }
        for _, script in ipairs({ "OnTooltipCleared", "OnHide" }) do
            if tooltip.HasScript and tooltip:HasScript(script) then tooltip:HookScript(script, HidePanel) end
        end
    end
    local c = up and GREEN or { 71, 85, 105 }
    for i, t in ipairs(tooltip.wowSimPanel) do
        local edge = i == 1 and 1 or 0 -- the first is the frame, one pixel larger than the fill
        t:ClearAllPoints()
        t:SetPoint("TOPLEFT", top, "TOPLEFT", -4 - edge, 3 + edge)
        t:SetPoint("BOTTOM", bottom, "BOTTOM", 0, -3 - edge)
        t:SetPoint("RIGHT", tooltip, "RIGHT", -6 + edge, 0)
        if i == 1 then t:SetColorTexture(c[1] / 255, c[2] / 255, c[3] / 255, 0.7) else t:SetColorTexture(up and 0.03 or 0.05, up and 0.13 or 0.07, up and 0.09 or 0.11, 1) end
        t:Show()
    end
end

function Overlays:FillTooltip(tooltip, tooltipData)
    if not tooltip or not WoWSimLab.Scoring then return end
    if tooltip.GetName and tooltip:GetName() == "WoWSimLabScanTooltip" then return end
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

    local eval = WoWSimLab.Scoring:EvaluateItem(link, true)
    if not eval then return end

    tooltip.wowSimItem = true
    local all = IsAltKeyDown and IsAltKeyDown() or false
    local active = WoWSimLab.Scoring:GetActiveSetIndex()
    tooltip:AddLine(" ")
    tooltip:AddDoubleLine("|cff00e5ffWoWSimLab|r", #eval.setResults > 1 and not all and Paint(GREY, "Hold Alt: all specs") or " ")

    -- The main spec first, the others below it
    local order, first, last, panelUp, others = { eval.setResults[active] }, nil, nil, false, {}
    for idx, sr in ipairs(eval.setResults) do
        if idx ~= active then
            if all then order[#order + 1] = sr
            elseif sr.isUpgrade or sr.isBestOwned then others[#others + 1] = sr end
        end
    end
    for n, sr in ipairs(order) do
        local lines, up = self:DescribeSet(sr, eval.parsed.reqLvl or 0)
        for i, l in ipairs(lines) do
            tooltip:AddDoubleLine(l[1], l[2])
            if n == 1 and tooltip.NumLines then
                last = tooltip:NumLines()
                if i == 1 then first, panelUp = last, up end
            end
        end
    end
    if first and last then ShowPanel(tooltip, first, last, panelUp) end
    -- Without Alt: only which other specs want it
    if #others > 0 then
        local names = {}
        for _, sr in ipairs(others) do
            names[#names + 1] = (sr.isUpgrade and Arrow(true, BLUE) or "") .. ((sr.set.name or ""):gsub("^Sim: ", ""))
        end
        tooltip:AddLine("Also good for: " .. table.concat(names, ", "), 0.58, 0.77, 0.99)
    end

    for _, line in ipairs(WoWSimLab.Scoring:GetSituationalLines(eval.parsed.id)) do
        if line.on then tooltip:AddLine(line.text .. " (counted here)", 0.18, 0.8, 0.44)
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
        if ContainerFrame_Update then
            hooksecurefunc("ContainerFrame_Update", function() Overlays:RequestRefresh() end)
        end
        if BankFrameItemButton_Update then
            hooksecurefunc("BankFrameItemButton_Update", function() Overlays:RequestRefresh() end)
        end
        if QuestInfo_Display then
            hooksecurefunc("QuestInfo_Display", function() Overlays:RequestRefresh() end)
        end
        if GroupLootFrame_OpenNewFrame then
            hooksecurefunc("GroupLootFrame_OpenNewFrame", function() Overlays:RequestRefresh() end)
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
        for _, tt in ipairs({ GameTooltip, ItemRefTooltip }) do
            if tt and tt.wowSimItem and tt:IsShown() then
                if tt.RefreshData then tt:RefreshData()
                elseif tt.GetOwner and tt:GetOwner() and tt:GetOwner().UpdateTooltip then tt:GetOwner():UpdateTooltip() end
            end
        end
    end)

    local ev = CreateFrame("Frame")
    WoWSimLab.Character.RegisterEvents(ev, {
        "BAG_UPDATE_DELAYED", "PLAYER_EQUIPMENT_CHANGED", "PLAYER_LEVEL_UP", "BANKFRAME_OPENED", "BANKFRAME_CLOSED", "PLAYERBANKSLOTS_CHANGED",
        "QUEST_DETAIL", "QUEST_COMPLETE", "START_LOOT_ROLL",
        "PLAYER_ENTERING_WORLD", "ZONE_CHANGED_NEW_AREA", "ZONE_CHANGED", "ZONE_CHANGED_INDOORS", -- some bonuses only count in some places
        "CHARACTER_POINTS_CHANGED", "TRAIT_CONFIG_UPDATED", "ACTIVE_COMBAT_CONFIG_CHANGED" -- talents: Classic, then Forever
    })
    ev:SetScript("OnEvent", function(_, event)
        if event == "BANKFRAME_OPENED" then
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
