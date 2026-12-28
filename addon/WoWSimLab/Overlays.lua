-- WoWSimLab: Overlays.lua
-- OneForAll-style upgrade arrows + small set icons + DE/AH/Vendor triage badges
-- Covers: Blizzard Bags & Bank, Tooltips, Quest Rewards, and Group Loot Rolls.
WoWSimLab = WoWSimLab or {}

local Overlays = {}
WoWSimLab.Overlays = Overlays

local GetItemLinkCompat = (C_Container and C_Container.GetContainerItemLink) or GetContainerItemLink
local GetNumSlotsCompat = (C_Container and C_Container.GetContainerNumSlots) or GetContainerNumSlots

-- Use OneForAll's exact arrow textures when OneForAll is loaded, with safe fallback
local function GetArrowTexture(arrowType)
    local hasOFA = (OneForAll_API ~= nil) or (IsAddOnLoaded and IsAddOnLoaded("OneForAll"))
    if hasOFA then
        if arrowType == "green" then
            return "Interface\\AddOns\\OneForAll\\Assets\\icon_arrow_up.tga"
        elseif arrowType == "blue" then
            return "Interface\\AddOns\\OneForAll\\Assets\\icon_arrow_up_blue.tga"
        elseif arrowType == "yellow" then
            return "Interface\\AddOns\\OneForAll\\Assets\\icon_arrow_up_yellow.tga"
        end
    end
    return "Interface\\Buttons\\UI-MicroStream-Green"
end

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

    -- Top-Right: OneForAll-style upgrade arrow
    local arrow = ov:CreateTexture(nil, "OVERLAY", nil, 7)
    arrow:SetSize(15, 15)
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

    -- 1. Upgrade Arrow (OFA green/blue arrow)
    if eval.arrowType then
        ov.arrow:SetTexture(GetArrowTexture(eval.arrowType))
        if not (OneForAll_API ~= nil or (IsAddOnLoaded and IsAddOnLoaded("OneForAll"))) then
            if eval.arrowType == "green" then
                ov.arrow:SetVertexColor(0.2, 1.0, 0.45, 1)
            else
                ov.arrow:SetVertexColor(0.35, 0.75, 1.0, 1)
            end
        else
            ov.arrow:SetVertexColor(1, 1, 1, 1)
        end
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
-- 4. ITEM TOOLTIP 4-SET BREAKDOWN & TRIAGE VERDICT
-- =========================================================================
local function OnTooltipSetItem(tooltip, tooltipData)
    if not tooltip or not WoWSimLab.Scoring then return end
    if tooltip.GetName and tooltip:GetName() == "WoWSimLabScanTooltip" then return end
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

    local _, syncHash = WoWSimLab.Scoring:GetFourSets()
    tooltip:AddLine(" ")
    tooltip:AddDoubleLine(
        "|cff00e5ffWoWSimLab|r |cffffd100[4-Set BiS]|r",
        "|cff64748bSync:" .. tostring(syncHash) .. "|r"
    )

    for _, sr in ipairs(eval.setResults) do
        local iconTag = sr.set.icon and ("|T" .. sr.set.icon .. ":13:13:0:0:64:64:4:60:4:60|t ") or ""
        local leftTxt = iconTag .. (sr.set.name or ("Set " .. sr.idx))
        local rightTxt
        if not sr.ok then
            rightTxt = "|cff64748b" .. (sr.reason or "Ineligible") .. "|r"
        elseif sr.isUpgrade then
            local sign = sr.delta >= 0 and "+" or ""
            rightTxt = string.format("|cff2ecc71%s%.1f%% (%.1f)|r", sign, sr.deltaPct, sr.score)
        elseif sr.isBestOwned then
            rightTxt = string.format("|cff38bdf8Best Owned (%.1f)|r", sr.score)
        else
            rightTxt = string.format("|cff94a3b8%.1f%% (%.1f)|r", sr.deltaPct, sr.score)
        end
        tooltip:AddDoubleLine(leftTxt, rightTxt)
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
            OnTooltipSetItem(tooltip, data)
        end)
    else
        for _, tt in ipairs({ GameTooltip, ItemRefTooltip, ShoppingTooltip1, ShoppingTooltip2 }) do
            if tt and tt.HasScript and tt:HasScript("OnTooltipSetItem") and tt.HookScript then
                pcall(tt.HookScript, tt, "OnTooltipSetItem", OnTooltipSetItem)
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
