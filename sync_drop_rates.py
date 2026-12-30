#!/usr/bin/env python3
"""Writes drop_rates.json: how often the site's items dropped from the bosses and creatures they are listed with, counted by
players in WoW Forever.

  python3 -I sync_drop_rates.py <DropTables checkout> <wowsims/forever checkout>
  node tools/addon_items.mjs --write       # the same for the addon

Data: Forever Drop Tables contributors, https://github.com/valcheffnet/DropTables (data/shared.json), CC BY-SA 4.0. What is made
from it keeps that licence and credit, so it stays in files of its own: drop_rates.json and addon/WoWSimLab/Drops.lua.
"""
import collections, json, os, re, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
CREDIT = "Forever Drop Tables contributors, https://github.com/valcheffnet/DropTables"
IMPORTS = {"blackthornes-mit", "eglink", "everloot"}  # a new one brings its own licence text: read it first
MIN_KILLS = 10      # fewer looted kills say too little
NEVER_KILLS = 30    # this many without the item are worth telling
OTHER_DROPS = 5     # drops from another creature before it is named in place of the listed one
SOURCE = re.compile(r"^(?:Raid|Dungeon|Dungeon BoE): .* \(([^()]*)\)$|^World BoE: (.+?) \(")  # dropSourceName() on the page


def main(drop_tables, wowsims):
    shared = json.load(open(os.path.join(drop_tables, "data", "shared.json"), encoding="utf8"))
    if shared["attribution"] != CREDIT or shared["license"] != "CC-BY-SA-4.0": sys.exit("The credit or licence of Drop Tables changed")
    new = {i["id"] for i in shared["imports"]} - IMPORTS
    if new: sys.exit(f"Drop Tables has new imports, read their licence first: {new}")
    mobs, names, ids, droppers = {}, {}, collections.defaultdict(set), collections.defaultdict(set)
    for npc in json.load(open(os.path.join(wowsims, "assets", "database", "db.json"), encoding="utf8"))["npcs"]:
        names[npc["id"]] = npc["name"]; ids[npc["name"]].add(npc["id"])
    for key, mob in shared["mobs"].items():
        buckets, npc = mob["buckets"].values(), int(key)
        total = {k: sum(b[k] for b in buckets) for k in ("kills", "lootable", "opened")}
        if not total["opened"] or not total["kills"]: continue
        drops = collections.Counter()
        for b in buckets:
            for item, x in b["items"].items(): drops[int(item)] += x["drops"]; droppers[int(item)].add(npc)
        mobs[npc] = (total, drops)
        if mob.get("name"): names[npc] = mob["name"]; ids[mob["name"]].add(npc)

    def rate(npcs, item):
        found = [mobs[n] for n in npcs if n in mobs]
        t = {k: sum(m[0][k] for m in found) for k in ("kills", "lootable", "opened")}
        n = sum(m[1][item] for m in found)
        return (n, t["opened"], round(100 * t["lootable"] / t["kills"] * n / t["opened"], 1)) if found else (0, 0, 0)

    rates, count = {}, collections.Counter()
    catalog = json.load(open(os.path.join(HERE, "catalog_full.json"), encoding="utf8"))
    for item in {i["id"]: i for items in catalog.values() for i in items}.values():
        for source in item.get("obtainSources") or []:
            at = SOURCE.match(re.sub(r"\)\s*[\d.]+%$", ")", source["detail"]))
            if not at: continue
            name = at[1] or at[2]
            n, kills, pct = rate(ids.get(name, ()), item["id"])
            row = [pct, kills] if n and kills >= MIN_KILLS else [0, kills] if not n and kills >= NEVER_KILLS else None
            if not n and (row or name == "Trash"):
                # Not from this one: who does drop it?
                others = [(rate(ids[names[o]], item["id"]), names[o]) for o in droppers[item["id"]] if names.get(o)]
                best = max((o for o in others if o[0][0] >= OTHER_DROPS and o[0][1] >= MIN_KILLS), default=None)
                if best: row = [best[0][2], best[0][1], best[1]]
            if row: rates.setdefault(str(item["id"]), {})[name] = row; count["other creature" if len(row) == 3 else "never seen" if not row[0] else "measured"] += 1
    out = {"credit": CREDIT, "license": "CC BY-SA 4.0, https://creativecommons.org/licenses/by-sa/4.0/",
           "changed": "Group sizes added up and turned into the chance per kill, for the items and creatures this site lists.",
           "updated": time.strftime("%Y-%m-%d", time.gmtime(shared["built"])),
           "imports": [{k: i[k] for k in ("name", "url", "license", "copyright", "notice") if i.get(k)} for i in shared["imports"]]}
    text = json.dumps(out, ensure_ascii=False, indent=1)[:-2] + ',\n "rates": {\n' + ",\n".join(f"  {json.dumps(k)}: {json.dumps(v, ensure_ascii=False)}" for k, v in sorted(rates.items(), key=lambda x: int(x[0]))) + "\n }\n}\n"
    json.loads(text)
    open(os.path.join(HERE, "drop_rates.json"), "w", encoding="utf8", newline="\n").write(text)
    print(f"drop_rates.json: {len(rates)} items, {dict(count)}, data of {out['updated']}")


if __name__ == "__main__": main(*sys.argv[1:3])
