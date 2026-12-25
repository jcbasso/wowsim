#!/usr/bin/env python3
"""
Single-Source-of-Truth compiler & deployer for WoWSimLab.

Reads:
  - scoring_config.json (4-set defaults, class armor rules, triage defaults)
  - index.html (through tools/addon_data.mjs: weights, item effects, set bonuses, hit and mana limits)

Writes:
  - addon/WoWSimLab/SimData.lua (auto-generated, includes deterministic syncHash)
  - Deploys addon/WoWSimLab/* to live WoW Forever AddOns directory if present.
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from datetime import datetime, timezone

REPO_DIR = os.path.dirname(os.path.abspath(__file__))
CONFIG_PATH = os.path.join(REPO_DIR, "scoring_config.json")
CATALOG_PATH = os.path.join(REPO_DIR, "catalog_full.json")
ADDON_SRC_DIR = os.path.join(REPO_DIR, "addon", "WoWSimLab")
SIMDATA_LUA_PATH = os.path.join(ADDON_SRC_DIR, "SimData.lua")
LIVE_ADDON_DIR = r"F:\Games\World of Warcraft\_forever_\Interface\AddOns\WoWSimLab"


def page_data() -> dict:
    """Weights, item effects, set bonuses and limits, as the page itself works them out (needs Node)."""
    out = subprocess.run(["node", os.path.join(REPO_DIR, "tools", "addon_data.mjs")], capture_output=True, encoding="utf-8")
    if out.returncode:
        raise RuntimeError("Could not read the page's gear data: " + out.stderr)

    def numbered(val):  # item, set and talent ids become numbers, as the game has them
        if isinstance(val, dict):
            return {int(k) if k.isdigit() else k: numbered(v) for k, v in val.items()}
        return [numbered(v) for v in val] if isinstance(val, list) else val

    return numbered(json.loads(out.stdout))


def to_lua(val, indent=0) -> str:
    pad = "  " * indent
    if val is None:
        return "nil"
    if isinstance(val, bool):
        return "true" if val else "false"
    if isinstance(val, (int, float)):
        if isinstance(val, float) and val.is_integer():
            return str(int(val))
        return repr(val)
    if isinstance(val, str):
        escaped = val.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")
        return f'"{escaped}"'
    if isinstance(val, list):
        if not val:
            return "{}"
        # Compact single-line for simple lists of numbers/strings
        if all(isinstance(x, (int, float, str, bool)) for x in val) and len(val) <= 8:
            return "{ " + ", ".join(to_lua(x) for x in val) + " }"
        parts = [f"{pad}  {to_lua(x, indent + 1)}" for x in val]
        return "{\n" + ",\n".join(parts) + f"\n{pad}}}"
    if isinstance(val, dict):
        if not val:
            return "{}"
        # Compact single-line for small flat stat dicts
        if all(isinstance(v, (int, float, str, bool)) for v in val.values()) and len(val) <= 40:
            inner = []
            for k, v in val.items():
                key_lua = k if re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", str(k)) else f"[{to_lua(k)}]"
                inner.append(f"{key_lua} = {to_lua(v)}")
            return "{ " + ", ".join(inner) + " }"
        parts = []
        for k, v in val.items():
            key_lua = k if re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", str(k)) else f"[{to_lua(k)}]"
            parts.append(f"{pad}  {key_lua} = {to_lua(v, indent + 1)}")
        return "{\n" + ",\n".join(parts) + f"\n{pad}}}"
    raise TypeError(f"Unsupported type: {type(val)}")


def build_simdata():
    with open(CONFIG_PATH, "r", encoding="utf-8") as f:
        cfg = json.load(f)

    data = page_data()

    canonical_payload = {
        "version": cfg["version"],
        "config": {k: v for k, v in cfg.items() if k != "syncHash"},
        "data": data,
    }
    sync_hash = hashlib.sha256(
        json.dumps(canonical_payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()[:10]

    # Store syncHash back into scoring_config.json if changed so site & addon show identical hash
    if cfg.get("syncHash") != sync_hash:
        cfg["syncHash"] = sync_hash
        with open(CONFIG_PATH, "w", encoding="utf-8") as f:
            json.dump(cfg, f, indent=2)

    generated_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    # Build compact Dungeon -> Boss -> ItemIDs from catalog_full.json
    dungeon_loot = []
    if os.path.exists(CATALOG_PATH):
        with open(CATALOG_PATH, "r", encoding="utf-8") as f:
            cat = json.load(f)
        dg_map = {}
        for slot, items in cat.items():
            for it in items:
                if it.get("sourceCategory") in ("dungeon", "raid"):
                    sd = it.get("sourceDetail") or ""
                    m = re.match(r"(?:Dungeon|Raid):\s*([^(]+?)(?:\s*\(([^)]+)\))?$", sd)
                    if not m:
                        continue
                    dg_name = m.group(1).strip()
                    boss_name = (m.group(2) or "Zone / Trash Drop").strip()
                    req = int(it.get("reqLvl") or 0)
                    entry = dg_map.setdefault(dg_name, {"name": dg_name, "minLvl": 60, "maxLvl": 1, "bosses": {}})
                    if req > 0:
                        entry["minLvl"] = min(entry["minLvl"], req)
                        entry["maxLvl"] = max(entry["maxLvl"], req)
                    b_list = entry["bosses"].setdefault(boss_name, [])
                    if it["id"] not in b_list:
                        b_list.append(int(it["id"]))
        for dg_name, entry in sorted(dg_map.items(), key=lambda kv: (kv[1]["minLvl"], kv[0])):
            boss_arr = []
            for b_name, id_list in sorted(entry["bosses"].items()):
                boss_arr.append({"boss": b_name, "items": id_list})
            dungeon_loot.append({
                "name": entry["name"],
                "minLvl": entry["minLvl"] if entry["minLvl"] <= 60 else 1,
                "maxLvl": entry["maxLvl"] if entry["maxLvl"] >= 1 else 60,
                "bosses": boss_arr,
            })

    lua_lines = [
        "-- AUTO-GENERATED BY sync_addon.py — DO NOT EDIT BY HAND",
        f"-- Generated: {generated_at} | SyncHash: {sync_hash}",
        "WoWSimLab_Data = {",
        f'  version = {to_lua(cfg["version"])},',
        f'  syncHash = {to_lua(sync_hash)},',
        f'  generatedAt = {to_lua(generated_at)},',
        f'  upgradeThresholdPct = {to_lua(cfg["upgradeThresholdPct"])},',
        f'  lookaheadLevels = {to_lua(cfg["lookaheadLevels"])},',
        f'  triageDefaults = {to_lua(cfg["triageDefaults"], 1)},',
        f'  classArmorRules = {to_lua(cfg["classArmorRules"], 1)},',
        f'  defaultFourSets = {to_lua(cfg["defaultFourSets"], 1)},',
        f'  shamanTankCustomWeights = {to_lua(cfg["shamanTankCustomWeights"], 1)},',
        *(f"  {key} = {to_lua(value, 1)}," for key, value in data.items()),
        f'  dungeonLoot = {to_lua(dungeon_loot, 1)},',
        "}",
        "",
    ]

    with open(SIMDATA_LUA_PATH, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lua_lines))

    print(f"[sync_addon] Wrote {SIMDATA_LUA_PATH} ({os.path.getsize(SIMDATA_LUA_PATH):,} bytes, syncHash={sync_hash})")
    return sync_hash


def deploy_to_live_client():
    if not os.path.isdir(os.path.dirname(LIVE_ADDON_DIR)):
        print(f"[sync_addon] Live WoW AddOns folder not found ({LIVE_ADDON_DIR}), skipping deploy.")
        return
    os.makedirs(LIVE_ADDON_DIR, exist_ok=True)
    copied = 0
    for fn in os.listdir(ADDON_SRC_DIR):
        src = os.path.join(ADDON_SRC_DIR, fn)
        dst = os.path.join(LIVE_ADDON_DIR, fn)
        if os.path.isfile(src):
            shutil.copy2(src, dst)
            copied += 1
    print(f"[sync_addon] Deployed {copied} files -> {LIVE_ADDON_DIR}")


if __name__ == "__main__":
    build_simdata()
    if "--no-deploy" not in sys.argv:
        deploy_to_live_client()
