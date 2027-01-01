# WoW Forever • WoW Sim ⚡

> **Interactive Level 1–60 Character Sheet, BiS Optimizer & Combat Simulator tailored for WoW Forever (Classic 1.12.1 Custom Scaled & Blizzlike Rates).**

[![GitHub Pages](https://img.shields.io/badge/GitHub%20Pages-Live%20Demo-brightgreen?style=flat-square&logo=github)](https://jcbasso.github.io/wowsim/)
[![WoW Forever Version](https://img.shields.io/badge/WoW%20Forever-v1.4.2%20Live-orange?style=flat-square)](https://wowforever.site/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)

---

## 🌟 Key Features

- **⚡ In-Browser Client Monte-Carlo Combat Simulator:**
  - Runs 50–2,000 iterations of full combat encounters directly in your browser client in milliseconds.
  - Complete simulation of auto-attacks, weapon imbues (Flametongue, Rockbiter, Frostbrand, Windfury), spell rotations (Shocks, Totems, Stormstrike), and enchant procs (Crusader, Fiery Weapon, Lifestealing).
  - Works 100% standalone on **GitHub Pages** with zero backend or installation required.

- **🛡️ Authentic Character Equipment Sheet:**
  - 17 gear slot cards with authentic WoW item rarity borders, Wowhead dynamic tooltips, and middle-click Wowhead navigation.
  - Interactive gear picker with instant search, stat filters, BoP vs. BoE filtering, and faction restrictions.
  - Multi-source badges: 🏰 Dungeons, 📜 Quests, 🔨 Crafted, 🌍 World BoE, ⚔️ PvP / Rep, and 💰 Vendors.

- **📈 Next-Level BiS Upgrade Roadmap & Planner:**
  - Inline unlock pills on each equipment slot (`🔼 Lvl X: [Item Name] (+Y pts)`) showing upcoming BiS unlocks.
  - Chronological Timeline mode (`📅 By Level`) and progression chain mode (`🛡️ By Slot Chain`).
  - Scan lookahead horizons (`+5 Levels`, `+10 Levels / Next Bracket`, `+20 Levels`, or up to `Level 60`).

- **⚖️ Configurable Stat Weights & Spec Profiles:**
  - Full support for **Enhancement DPS**, **Elemental Caster**, **Warden Tank**, and **Restoration Healer**.
  - Customizable Pawn stat weights (Strength, Agility, Attack Power, Melee/Spell Crit, Spell Power, MP5, Armor, Defense, Dodge).

- **🌳 Authentic Talent Calculator:**
  - Interactive talent trees (Elemental, Enhancement, Restoration) with level 1–60 point constraints.
  - Default starter setup at Level 1 with 0 talent points, unlocking points dynamically as you level.

- **🍲 Consumables & Buffs Studio:**
  - Well Fed food ranking (+6 Str, +6 Agi, +6 Sta, +3 Spell Damage Smoked Sagefish), Battle & Guardian elixirs, scrolls, alcohol, and party buffs.

- **🎯 One goal for your gear:**
  - In Settings, Character, choose world, dungeon, raid or PvP and the place. The Gear tab names the goal and links to it. Item scores, Auto-Build and the simulated fight all follow it. For PvP you also choose how much staying alive counts, and in Encounter the opponent, by class if you like. The opponent has the usual armor and health of that class and attacks back with its usual abilities (`tools/opponent_attacks.mjs` measures them). Results shows who dies first, the Log one whole duel.
  - The Encounter card lists the fights of that goal. A fight you change by hand in Settings is shown as Custom, and one click brings the usual one back.
  - Level, class, race, spec, weapons, professions, stat weights, builds, bags and ranks are all in the Character card.
  - Several characters can be imported. Each keeps its own gear, talents, bags, builds, goal and settings in this browser; the menu behind the character's name switches, imports and removes them, and opens the same from the left column, the top bar of a phone and the Character card.
  - Every action has one button, and a phone has all that a computer has. `tests/check_page.mjs` fails when something gets a second one.
  - The sources beside your gear only change which items are offered. What you wear stays on until you press Build best gear.
  - Settings has four cards, as in wowsims: Character, Encounter, Consumables, Buffs & Debuffs. Each sums up what is chosen and can be saved on its own.
  - Results, All goals shows the gear you wear in every kind of fight of your role.

---

## 🚀 Running Locally

1. **Clone the repository:**
   ```bash
   git clone https://github.com/jcbasso/wowsim.git
   cd wowsim
   ```

2. **Start the local Python server (optional):**
   ```bash
   python server.py
   ```

3. **Open in your browser:**
   ```
   http://localhost:8090/
   ```
   *(Any static file server works too, for example `python -m http.server`.)*

`server.py` can also run upstream's own engine through `wowsimcli.exe`, which is not in this repository. That endpoint only covers level 60 Enhancement Shamans. The page itself always uses the simulator built into `index.html`.

---

## 🧪 Checking the site

```bash
node tests/run.mjs          # everything, about 5 minutes; comparisons that passed with the same simulator are not repeated
node tests/run.mjs --all    # repeats those too
node tests/run.mjs --head   # exactly what the last commit contains
node tests/run.mjs --live   # wait for GitHub Pages to publish the last commit, then check it there
```

This needs Node 22 or newer and Chrome or Edge, and no packages. It covers:

- **Data and simulator** (`check_engine.mjs`): the game data, all 29 specs at seven levels with every rotation, and every goal for every class.
- **wowsims** (`compare_upstream.mjs`): level 60 DPS against their engine, see below. `wowsims_reference.json` records their colours and which of their features exist here.
- **Gear** (`compare_gear.mjs`): whether item swaps change DPS as much as in wowsims, see below.
- **Levelling** (`compare_levels.mjs`): the same at levels 22 to 52, see below.
- **In-game addon** (`check_addon.mjs`): runs the addon's own code and compares its item scores, sets and upgrade arrows with this page, for random bags of every class, and checks that its data file is current and that the zip WowUp installs is complete. Takes about 40 seconds
- **Tanks and healers** (`compare_roles.mjs`): damage taken, what survival stats are worth, heal sizes and healing per second at level 60 against wowsims, and that the fixed weights stay close to the measured ones. Takes about 10 seconds.
- **The page** (`check_page.mjs`): uses each feature in a real browser, then looks for cut-off text, low contrast, missing labels, small buttons, keyboard problems and slowness at three screen sizes. Screenshots go to `tests/report/`.

### Comparison with wowsims

```bash
node tests/compare_upstream.mjs
```

This runs 20 of wowsims/forever's own level 60 test characters through this simulator and compares the DPS with 3,000 fights of the same characters in their engine. It reports any spec that has moved away from the ratio saved in `tests/expected_ratios.json`. A ratio of 1.00 means both simulators agree; most specs are within 5%, and all within 10%.

- `node tests/compare_upstream.mjs --update` accepts the current results.
- Where wowsims' own test rotation wastes something, the reference is the better one: Warriors do not refresh Sunder Armor for nothing, Hunters stand at range and do not spend mana on Arcane Shot (Marksmanship also not on Sniper Shot), the Elemental Shaman does not spend mana on Chain Lightning (545 DPS, 489 with it), the Arcane Mage casts Arcane Blast only above 50% mana and Frostbolt otherwise (480 DPS, 425 with wowsims' rotation; with raid buffs wowsims' own is better and stays the reference), the Rogue has no poison.
- `python tests/make_upstream_cases.py <wowsims/forever checkout>` rebuilds the test characters.

```bash
node tests/compare_gear.mjs
```

This swaps 240 items on the same characters and compares the change in DPS with wowsims (`upstream_gear.json`: 4,500 fights per swap over five fight lengths, measured by `tools/reference/gear.py`). It also checks the DPS with raid buffs, and whether the page's fixed stat weights, which the BiS lists and Auto-Build use, put about 1,600 items in the same order as wowsims does with raid buffs. It fails when a swap moves away from wowsims by more than chance explains or two items change places. `--update` accepts the current results into `expected_gear.json`.

The level 60 stat weights of the DPS specs are measured in wowsims: the change in DPS per point with raid buffs. Complete sets chosen with these also did better in wowsims for a character alone than sets chosen with weights measured alone.

```bash
node tests/compare_levels.mjs
```

wowsims only plays level 60. `upstream_levels.json` comes from a copy of it changed to run at any level (spell ranks learned by then, creatures, pets, ammo and base stats of that level), which at 60 gives the same results as the original. It holds 17 specs at levels 22, 32, 42 and 52 and 880 item swaps, each from 4,500 fights. Its rotations are written for level 60, so a few specs score low there (Affliction and Marksmanship below 45, Arcane at 22); `expected_levels.json` holds the ratio each one should keep.

Base mana and the Agility and Intellect per 1% crit come from the game's own `PlayerExpectedStat` table at every level. Health and attributes below 60 are Classic's. The level 1–59 weights of the DPS specs are measured in both simulators; the tank and healer ones in this simulator, adjusted towards wowsims with rising level. At level 60 they come from wowsims. A tank's weight is 55% threat and 45% survival (health divided by damage taken) at 60, and 45/55 below. The Shaman tank's are measured in this simulator, whose threat, damage taken and health for it agree with a Shaman tank built in wowsims, which has no such preset.

The item list and the gear comparison score an item by what it adds to the gear being worn. Auto-Build scores the set as a whole (`refineGearSet`): it counts set bonuses, and ignores hit above the cap and, at 60, mana beyond what a 3-minute raid fight uses. How much mana that is depends on the buffs switched on. The mana limits (`MANA_LIMITS`), the worth of about 25 item effects the catalogue has no value for (`ITEM_VALUES`) and of set bonuses that are not plain stats (`SET_VALUES`) are measured in wowsims with raid buffs. The in-game addon still scores item by item. Protection Warriors, Bears and Protection Paladins can choose threat first (80% threat, 20% survival) or survival first (the reverse); the default is 55/45 at 60 and 45/55 below.

Party totems follow wowsims and its evidence notes: Windfury Totem has a 20% chance on landed main-hand swings and melee abilities (EV-0008), Flametongue Totem adds fire damage to main-hand swings and does nothing under a Windfury Totem (EV-0102). One note there is out of date: Warcraft Logs from December 2026 show armor does reduce the Windfury Totem hit.

A Warlock with Demonic Sacrifice but not Demonic Pact keeps the demon below level 50, and at any level when Demonology talents strengthen it: in wowsims that is worth 10 to 60% more. From 50 on Affliction gives it up (+4%). The level 32 Demonology reference was measured again with its demon.

In Cat and Bear Form, weapon procs and weapon enchants roll on white swings only, never on abilities or Windfury Totem hits (EV-0311), and weapon damage enchants add their full damage to every paw swing. Omen of Clarity procs twice a minute (EV-0020), and Moonkin Form doubles that.

Healers are rated by the best mix of heals, not by one heal repeated. The mix (`bestAmounts`) heals the most after overhealing within the time, mana and cooldowns of the fight. How much is wasted, how many people a heal reaches and how often HoTs and shields are needed (`HEAL_USE`) come from public Warcraft Logs boss kills: 70 healers in raids, but only 7 in dungeons, so the group-of-five numbers are rougher. It uses ranks learned within 26 levels of yours, as healers in the logs do. Heal sizes match wowsims, and for druids, whose heals wowsims does not simulate, the combat logs in its note EV-0274. Mana potions, runes, Mana Spring, Mana Tide and Innervate count when they are switched on (a druid always has its own Innervate). A Holy Paladin's Oath of Light is on the target of half of the heals, as in the logs. Not included: Nature's Swiftness, Lightwell and Holy Word: Serenity. A healer's grade counts only the healing scenarios; 70 is what wowsims' raid set for the spec does there.

The Talents tab has the Legacy perk Talented (0 to 5 ranks). Each rank gives talent points one level earlier, and 51 stays the most (reached at 55 with rank 5). This rule comes from published guides. An imported character with more points than its level gives sets it by itself.

wowsims' boss only swings. In 28 raid logs from Hyjal Summit and Barrow Deeps (Warcraft Logs, December 2026), a main tank's damage is 54% melee, 14% special attacks and 32% magic, so this page adds both to a raid boss, and dodge, defense and armor weigh less for tanks at 60 than in wowsims. In dungeons (`DUNGEON_ENEMIES`) a tank faces 46 damage a second from bosses at 12, 67 at 22 and 108 at 32, before armor and avoidance, in a swing every 1.4 seconds: 108 groups in low-level Forever logs. From there to about 350 at 60 it rests on ten runs only. 6% are special attacks and 10% magic. The tank weights below 60 are measured against that, and block stops no more than the hit itself. Healers in those groups waste far less than in raids (`low` in `HEAL_USE`). The logs also confirm the armor formula, critical strikes (x2), crushing blows (x1.5) and what low heal ranks keep for Paladins and Shamans.

## 🔄 Updating the game data

With a checkout of [wowsims/forever](https://github.com/wowsims/forever):

```bash
python sync_upstream_spells.py <checkout>   # spells, talents, consumables, enchants
python sync_upstream_items.py <checkout>    # items missing from the catalogue
```

---

## 🌐 GitHub Pages Deployment

This repository runs directly on **GitHub Pages** as a static web application:

1. Go to your repository on GitHub: `https://github.com/<your-username>/<repo-name>`
2. Navigate to **Settings** ➔ **Pages**.
3. Under **Build and deployment** ➔ **Source**, select **Deploy from a branch**.
4. Choose the `main` branch and `/ (root)` folder, then click **Save**.
5. Your app will be live at `https://<your-username>.github.io/<repo-name>/`.

---

## 🙏 Credits and licence

Items, spells, talents, base stats and combat formulas come from [wowsims/forever](https://github.com/wowsims/forever), by the wowsims team. This is a separate project with its own simulator, so please report problems with it here and not to them.

Drop chances come from [Forever Drop Tables](https://github.com/valcheffnet/DropTables) and its contributors, counted by players in the game. The files made from them, `drop_rates.json` and `addon/WoWSimLab/Drops.lua`, are under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) and name every source. Loot that went to a roll can be missing in the counts, so chances of dungeon bosses may read a little low. `sync_drop_rates.py` refreshes them.

Everything else is MIT. See [LICENSE](LICENSE), which includes the wowsims notice.
