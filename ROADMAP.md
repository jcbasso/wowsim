# Roadmap

The list of work left on this simulator, in order. Any session can continue it: take the first open task, finish it, tick it, take the next.

## How to work a task

1. Read `CLAUDE.md` and the `wowsim-ship` skill. Start from the newest `main`.
2. Take the first task marked `[ ]`. Skip `[?]` (needs an answer from the user) and `[w]` (waits for data) unless that changed.
3. Measure first, against wowsims or real logs, and find the cause before changing anything. Check wowsims' rule against its evidence notes; do not copy it blindly.
4. Add a check that fails on the old page. Run `node tests/run.mjs`; everything must pass.
5. Tick the task here with one line on the result, commit, push to `main`, run `node tests/run.mjs --live`.
6. Report to the user in plain language, then go on with the next task.

Stop and ask when a task needs a choice only the user can make, when a check cannot run, or when the live site breaks. Two failed attempts at the same problem: write down what was tried, mark it `[?]`, and take the next task.

## Tools

- `tools/reference/setup.sh <folder>` rebuilds the wowsims reference (3 minutes). `batchsim <requests folder> <fights>` then reads one job per line, for example `{"id":"a","req":"wHolyPriest1","iters":4000,"stats":{"Intellect":40}}`.
- `python3 tools/reference/compare_versions.py <folder>` compares the pinned wowsims with the newest one: every saved request, item swap and levelling character, the catalogue's items and the evidence notes. 2 minutes.
- `python3 sync_upstream_spells.py <folder>/fnew` refreshes the generated blocks. 
- `tools/reference/wcl.sh '{ graphql }'` asks Warcraft Logs. The login exists only in the "wowsim" cloud environment. 1,000 points an hour.
- Never publish player names from logs.

## Weekly wowsims check

1. `tools/reference/setup.sh <folder>` if the folder is gone, then `compare_versions.py <folder>`. "NOTHING NEW": report one line, done.
2. "SAME RESULTS": set `PINNED` and `NEWER` in `setup.sh` to the new commit, run `sync_upstream_spells.py` on `<folder>/v-<commit>`. If `index.html` changed, treat it like any other change (skill `wowsim-ship`).
3. "SOMETHING DIFFERS": for each case, find the commit and its evidence note. A rule with data from the live game: bring it into this site, measure the saved numbers of the cases that differ again (never the others), and say old and new values. A rule without evidence, or for an unreleased patch: leave it, write it under "wowsims differs on purpose" below, and do not move the pin past it unless the saved numbers stay valid.
4. `python3 -I tools/reference/recipe_sources.py <folder>/v-<commit>`: crafted items nobody can learn to make, against the hidden ones (`UNAVAILABLE_ITEM_IDS`). Bring back what has a source now.
   New or changed items: look at what the site shows for them; items missing from the catalogue go through its usual scripts.
5. Drop chances: `git clone --depth 1 https://github.com/valcheffnet/DropTables`, `python3 -I sync_drop_rates.py <it> <folder>/v-<commit>`, then `node tools/addon_items.mjs --write`. Publish it with a new addon version when something else changes too, or once a month.
6. More than about an hour of work, or a choice for the user: add a task below, and tell them.

wowsims differs on purpose: demon melee crit (EV-0081), low-rank healing of paladins and shamans, Lapidis Tankard in combat, Thorns without the druid's spell power.

## Tasks

### 1. Healers
- [x] Mana from Innervate, Mana Tide, Mana Spring and repeated potions; a grade for the healer's own job; a 3-minute raid fight in one click.
- [x] Holy Paladin healed too little: 226 a second with a normal raid setup, now 313; the middle paladin in logs 327. Oath of Light was missing. Its measured weights pick the same items but one, so they stay.
- [x] Holy Word: Serenity, Nature's Swiftness and Lightwell: left out on purpose. In 70 logged raid healers Serenity did 0 to 2% of the healing of the 8 who used it, nobody used Lightwell, and Nature's Swiftness saves one cast every 3 to 5 minutes (about 1%).

### 2. Settings that do nothing
- [x] Flametongue Totem, Thorns and Power Infusion under party buffs did nothing; now simulated, and a check switches all 237 buffs, debuffs and consumables on. Windfury Totem was wrong too: it gave melee about half its worth and hunters 13% they never get. Left: Thorns hits 67 times a tank fight, wowsims 52, because wowsims' full blocks reflect nothing (0.4% DPS); a Fury Warrior gains 14% from Windfury, wowsims 18%.

### 3. Damage specs against wowsims at level 60
- [x] Arms, 1.09 to 1.05: Sunder Armor never ran out, now it lasts 30 seconds and is renewed. What is left is rotation: this site casts 3 more abilities in 3 minutes.
- [x] Protection Warrior, 1.07 to 1.04, threat 1.10 to 1.08: the same Sunder Armor. Fury 0.99 to 0.98, with Whirlwind before Bloodthirst.
- [x] Feral Cat, 0.93 to 0.96: weapon damage enchants did nothing on a paw, weapon procs never fired in a form, and Idol of Primal Attraction did nothing. Pooling energy for Rip gave under 0.4%, so the rotation stays. Bear 1.01.
- [x] Balance, 0.94 to 1.01: Moonkin Form doubles Omen of Clarity's chance and halves its wait.
- [x] Arcane, 1.06 to 1.00: the gap was wowsims' test rotation, which runs out of mana. The same rotation gives 479 DPS here and 480 there. It is now one of the rotations the site picks from, and the reference.
- [x] Warlock Auto-Build sets: with raid buffs and a free choice of weapons they are ahead of wowsims' reference sets (Destruction +0.3%, Demonology +0.8%, Affliction +1.8% without counting its random-enchantment belt). The old test forced the reference's staff on them.
- [x] Shadow Priest item order: 0.90 when wowsims is measured with raid buffs, as the scores are. The 0.82 compares them with fights without buffs, where mana trinkets are worth far more. The stat weights were measured again with 20,000 fights and are the same; the Auto-Build set is 2.4% ahead of the reference.

### 4. Levelling
- [x] Stat weights below 60 with the extra talent points of the Legacy perk Talented: no change needed. With 5 extra points today's weights predict gear as well as without (17 specs, 4 levels), and using the weights of 5 levels later is no better. Found on the way: below 50 a Warlock's demon is worth more than its sacrifice.
- [x] Enemy damage in dungeons below level 50, and healing in groups of five. 2,366 pulls of 108 groups: the site assumed too much damage below 30 and far too little from 50, and too few, too big hits, so block was worth too little. The share a tank takes agrees with the logs (32: warrior 44% here, 45% there; bear 57% both). Dungeon healers waste 4 to 21% instead of 14 to 44%. Thin: levels 41 to 60 rest on ten runs. Beware of the same run uploaded many times. How to find such logs: `reports(gameZoneID: ...)`, one dungeon per request (3065 Hall of Thanes, 2999 Ruins of Lordaeron, 2998 Wetlands, 2959 Dalaran, 43 Wailing Caverns, 389 Ragefire Chasm, 47 Razorfen Kraul). A player's level lies between the highest required level of the worn gear (or talent points + 4) and talent points + 9.
- [x] Lowest agreement of levelling weights: Affliction (0.69), Beast Mastery (0.73), Arcane (0.75). The weights are fine: those numbers score items one at a time, and the reference characters are past the hit cap, which Auto-Build knows. Its 51 sets at 32, 42 and 52 beat the reference gear in wowsims by 1.6% in 20 second fights, 1.4% in 30, 0.9% in 45 and 0.6% in 60. The losers (Frost at 32, Shadow at 42) win by 5% until they run out of mana after 45 seconds. Repeat with `tools/reference/levels/sets.py`.

### 5. Later
- [x] In-game addon (`addon/WoWSimLab`): it now values the set as a whole like the site, with set bonuses, hit and mana limits, tank priority (`/simsets tank threat`) and the item effect values, and `check_addon.mjs` compares the two. Also fixed: weapon speed counted a tenth, off-hand weapons were scored as main hand, large hit and crit percentages were taken for ratings, and weapons the class cannot use were called upgrades. The Legacy perk needs nothing here: it changes talents, and the addon reads the real ones. Not tested in the game itself.
- [x] The reference is wowsims of 25 December 2026 (`9cb908d`). Its rules changed in 17 files; 60 characters, 167 item swaps, 34 tank and healer cases and 948 levelling cases give the same result to the last digit, so every saved number stays. New from it: Quel'Shalla's proc, Teebu's rate, two items, and the size of Power Word: Shield, which agrees. Next time: build both versions, replay the saved cases, and measure again only what differs.
- [x] Item tooltips count the set pieces you wear and light up active bonuses (Wowhead's text always said "(0/8)").

### 6. Known weak spots
- [x] Protection Paladins at 30 to 36 took less in real dungeons (42 to 45%) than here (51 to 62%). Replaying 50 logged tanks with their own gear and talents: miss, dodge, parry, block and block value agree. The difference was Devotion Aura (140 to 300 more armor), which this site did not have and now has as a party buff, and shields such as Power Word: Shield (4 to 10%). Armor formula, Defensive Stance and Improved Righteous Fury match 28 December raid logs to 0.1%. The dungeon logs are from October, when that talent gave 6% instead of 12%: do not fit it to them. Weights stay. Texts of six talents showed old numbers.
- [x] Shaman tank: wowsims has no preset, but knows the rules, so one was built from its Enhancement Shaman. Spirit Weapons with Rockbiter gives 1.3 times threat (this site: 0.7), Rockbiter's own threat counts per hit and is multiplied too, and Stoneskin Totem takes its amount off each hit before armor (EV-0154). Threat, damage taken, health, armor and the order of nine rotations now agree. One table of guessed weights for all levels became measured ones per level, with threat and survival versions: at 60 the new set makes 15 to 18% more threat for 3 to 4% less survival in wowsims. The rank of Rockbiter's threat below 54 is an estimate.
- [x] Dungeon damage at 41 to 60. High-level logs often hold a whole run as one fight, so the first count had the walking between pulls in it. Cut into pulls (a pull ends after 6 quiet seconds), 14 runs give 341 a second in Sunken Temple and about 600 in the level 60 dungeons, not 205 and 270 to 550. Block, block value and, for warriors, armor are worth 4 to 24% less at 45 to 59; nothing else moves. Most reports the search finds for old dungeons are retail runs (Death Knights, item level over 100): leave those out. Thin: levels 41 to 50 have no runs, the curve is drawn between 40 and Sunken Temple.
- [x] Windfury Totem gives a Fury Warrior 14 to 17% here, depending on the rotation, and 18% in wowsims. The rule and the size of a hit are the same (200 and 202 damage). wowsims' rotation lands 149 main-hand hits in 180 seconds, with Sunder Armor and Hamstring among them, and this site's 130. Nothing to fix.
- [x] Thorns: it can miss (439 of 6,709 in raid logs), which this site left out; the rest of the gap was Thunder Clap on wowsims' boss. Now 51 to 52 hits in both. A raid druid's spell power makes it 30 a hit at 60, not 18. A swing that a shield absorbs in full never triggers it (3 of 193).

### 7. Keeping up with wowsims
- [x] `tools/reference/compare_versions.py` replays the saved cases in the pinned and the newest wowsims and lists what differs. Tried on 01cab7d against 9cb908d: 1,248 cases, and only the one known difference (Discipline's shields) plus three changed proc rates, which this site already has.
- [x] A scheduled task runs the weekly wowsims check above every Tuesday.

### 8. Weakest spots after sections 1 to 7

- [x] Item scores against wowsims' item order, now measured there with raid buffs like the scores: Marksmanship 0.95, Demonology 0.95 (was 0.91), Shadow Priest 0.91 (0.90), Destruction 0.89 (0.87), the others 0.96 to 1.00. Wand damage counted fully although nobody uses a wand in a raid, Destruction's Intellect weight was a local dip, and about 65 item effects were far off (Arcanite Champion, Brain Hacker, The Needler, Ironfoe). Blackhand's Breadth gives physical crit only and Eye of the Beast spell crit only. Not fixed: one hit weight cannot say that hit is worth 10 before the cap and 1.5 after it; Auto-Build knows, a single score does not. wowsims does not simulate Barov Peasant Caller, Defender of the Barkskin and Baron Charr's Sceptre.
- [x] Protection Warrior threat, 1.08 of wowsims, was measured against an old number typed into `compare_upstream.mjs` (1,128.8). The reference with the same DPS makes 1,259.8, so the site is at 0.97. Threat per landed ability agrees within 2%. The check now reads `upstream_roles.json`.
- [x] Healer gear picks, tested again with potions, Innervate and Mana Tide: weights measured anew give the same druid set, and sets within about 1% for paladins and shamans, both ways. Discipline gains in fights over 3 minutes and loses in shorter ones. Holy Priest would gain 1 to 3% here in raid fights, but in wowsims 1% with raid buffs against a loss of 2.6% alone. The weights stay.
- [x] Dungeon damage at 41 to 50: no public Warcraft Logs report exists for Alcaz Prison, The Drowned City or Krol'dok Stronghold (25 December 2026), and the old dungeons of that range are nearly all retail runs. The numbers stay drawn between the measured levels 40 and 52 to 60. Look again when more people level.
- [x] Shaman tanks and Restoration Druids against real logs. No Shaman among 130 raid tanks; eight in low-level dungeons (levels 13 to 37) miss and dodge as here (miss 5.2 and 5.0%, dodge 10.2 and 8.4%), and what armor lets through scatters around the site's value. Too few to change anything, and logs do not show threat. 22 raid druids heal for 471 a second in the middle and 628 in the best quarter; the site's mix gives 569 to 686 with raid buffs, with the same heals and Bloom at 100% of Spirit.

### 9. Item values the last round did not cover

- [x] Item effects below level 55, against the levelled wowsims characters: each item against the same item without its effect. About 70 items were off or had no value (Ironforge Greathammer, Duskbringer, Dragon's Call, Cursed Murloc Eye). A proc of fixed damage is worth fewer points at 60, so values can fade (`at60`, `from`). New sets at levels 12 to 57 do 2.3% more in wowsims where they changed.
- [x] Item effects for tanks and healers at 60: threat-reducing pieces now cost tanks threat, armor, dodge and block from effects count, Legwraps of Gathering Flame give their doubled bonus.
- [x] Item list and gear comparison score an item by what it adds to the gear being worn (`getWornGearScorer`): hit cap, mana limit and set bonuses. The upgrade roadmap keeps plain scores, because the other slots change on the way.

Left: bleeds and pets wowsims does not simulate keep the catalogue's value; on-use items keep theirs, averaged over their cooldown.

### 10. Effects wowsims does not simulate

- [x] Weapon procs and bleeds: 22 weapons had no effect in the simulator and an unproven score or none. They are in `UNLISTED_PROCS` in `sync_upstream_spells.py`; their scores and those of 19 more weapons come from this simulator, item against effect alone, corrected by how it compares with wowsims on 112 weapons both have (0.77 to 1.09). Rates marked "assumed" there are not measured
- [x] Summoned creatures, from Warcraft Logs: Barov's peasants deal 640 a use (scored two to three times too high), the whelp of Zarla's Snack Pouch 559, the Dog Whistle's hound 3.4 a second for owners around level 32 and under 1 by 44. No log has the Defender of the Barkskin: it counts as hard as Blade of Necromancy's skeleton (30 a second)

Left: measure the assumed proc rates when more people wear those weapons. Blade of Necromancy's skeleton (5% on a kill) and the two dragonlings with an hour's cooldown have no value.

### 11. The addon in the real game

- [x] The export came out without talents, professions and reputations, and item tooltips stopped with an error in `GetHitLimit`:
  Forever runs on the modern client, which no longer has `GetTalentInfo`, `GetSkillLineInfo` and `GetFactionInfo`. `Character.lua` now
  reads all of these the modern way (as the WowSims exporter does) with the Classic way as a fallback. `check_addon.mjs` runs the addon
  against both kinds of client. The export's `client` part lists which functions the game has. Confirmed in the game.
- [x] Random-stats items ("of the Bear") always counted as the best version for the spec. Each one now has a menu for its version
  (`itemSuffixes`), an import reads the owned versions from the item names, and caster versions of a weapon hit less hard in the simulator.
  One version per item: with two different copies, the worn one counts.

### 12. Features wowsims has and this site does not

Compared on 26 December 2026 with wowsims `9cb908d`. In order of how much they change results or decisions.

- [x] Movement: it only paused melee swings, so casters and hunters lost nothing. Now a move waits for the cast under way, then stops casts,
  channels and auto shots; instants and swings go on. Against wowsims with 14 yards every 10 seconds most specs lose the same within 3%.
  Marksmanship and Arcane lose about 5 to 7% more here, because their rotations do not save instants for the move. wowsims still lets a channel
  start on the move (its channels have cast time 0), so Affliction and Shadow lose nothing there; its own comment says only instants are possible.
- [x] Movement tab and positions: the results have wowsims' Movement tab (you, your pet and the target from above, playback at four speeds, a
  time slider and the distance over time). The simulator now knows where you stand: a distance setting, a Move action, a distance condition,
  melee range, the hunters' dead zone, spell ranges, Charge, and pets that run in. Without a distance or a Move everyone stands in reach, as before.
  Ten seconds away from the target cost within 3 points of what they cost in wowsims for five specs. Hunters fight in melee
  too (presets "Weave In And Out" and "Stay In Melee": 1.00, 1.04 and 0.93 of wowsims, requests `tools/reference/requests/hunter_*.json`);
  Blink, Charge, Intercept and Feral Charge move you, and a Move can stop when its condition ends. The automatic rotation and
  Auto-Build keep a hunter at range. Not here: skipping trips that are not worth it (wowsims' missed-weave settings).
  Retribution losing 11% to movement in wowsims is its setup: the Movement enemy cancels the paladin's walk in, so the first
  Judgement never happens. Pulled from 4 yards it loses nothing, as here. A hunter has to tick Hunter's Mark here; wowsims' casts it.
- [x] Rotation: casts before the pull, waits, sequences, and conditions on energy, mana, cooldowns, time, DoT and effect time left, target below
  20% and moving. A condition can name a variable; until now the variables did nothing. The spell effects a condition can ask for are the
  class's own (`AURA_CLASS`, `AURA_KEYS`).
- [x] Targets: groups of extra enemies with their own number, level, armor and times to arrive, die and return, the length of the phase below
  20% health, and presets for adds, Onyxia and Umbrinoth. Until now only Swipe hit a second enemy. New: twelve area spells, Cleave, Sweeping
  Strikes, Blade Flurry's second target, DoTs on several enemies, and an automatic rotation that uses them. Hit sizes on four enemies agree with
  wowsims within 8% for eleven spells. Cooldowns of spells with a cast time now start when the cast ends. A rotation with nothing to
  cast now looks again the moment a cooldown ends, not up to half a second later.
- [x] Tanks: chance of death, worst moments, a health curve and the log of one fight, with the target's damage and your healing to choose. Extra
  enemies attack the tank. Damage from three enemies is within 8% of wowsims, the chance of death within 15 points in six cases. The size of
  boss spells comes from 444 raid boss fights in logs. Not modelled: a bear's own healing (Frenzied Regeneration, about 50 per second in
  wowsims) and parry haste.
- [x] Destruction Warlock: item swaps are 1.8% off wowsims on average over five fight lengths (1.1% at exactly 180 s). The reference gear itself
  loses a cast in wowsims at 150 and 210 s, which lifts every swap there by the same 2 to 4%. The order of the items is not affected.
- [x] Class settings (Settings, Class Options): 19 hunter pet families with their own damage and abilities, pet uptime, the warlock's demon,
  sacrifice and Soul Shards, the warrior's Battle Shout and starting rage, mage armor, and times for each cooldown. Every choice changes DPS as in
  wowsims within 4 points. Found on the way: Shadowburn cost no mana here, an Imp got no mana from Life Tap (Demonic Energies), and Soul Fire
  was missing. Not here: pet abilities that change no damage, and Swipe and the like are only used with several enemies up (EV-0187).
- [x] Missing buffs and debuffs: Strength of Earth and Stoneskin Totem, Retribution Aura, Furious Howl, Darkspear, Headmaster's Charge, Admiral's Hat,
  Dark Inspiration, Atiesh, resistances (with the school of the target's spells), Judgement of Light, Armor Shatter, Puncture Armor, Curse of Weakness,
  less enemy hit, and up to 5 Innervates and Power Infusions. Grace of Air from a group gives the game's 77 Agility and its attack power, not 54 and crit
  alone. Left out because they change no result in wowsims either: Concentration Aura and Blessing of Salvation. Innervates are worth much the same as in wowsims for most casters; Fire and Elemental gain a smaller share, from a higher start.
- [x] Batch simulation (Compare dialog): combinations of chosen items, drops of a place with the gain per boss, saved gear sets with any automatic
  rotation, ranked by damage or, for tanks, damage taken or chance of death, as CSV. At most 1,500 combinations at once.
- [x] Runs until a chosen precision instead of a fixed number of fights. Season: only Bulwark of Lost Seasons depends on it; which spell belongs to
  which season is wowsims' assumption.
- [x] Import and export (Share dialog): Wowhead gear planner both ways, SixtyUpgrades gear in and weights out, Pawn weights out, and a link that
  holds the whole setup. SixtyUpgrades does not give talent points or usable random suffixes.
- [x] Races: the two Skyborne and the new class combinations, Touch of the Grave, bonus damage against Beasts and Elementals, Read Leyline before
  Evocation, and the Gnome and Dwarf bonuses as the game states them. Within about 1% of wowsims. A Human Retribution Paladin gains 2% there and nothing here: that is one Judgement more or less in wowsims' rotation, not the race.
- [?] Translations and the text form of rotations (SimL import): a lot of work that changes no result.

This site has and wowsims does not: levels 1 to 59, levelling gear lists and the upgrade roadmap, dungeon enemies from real logs, a druid
healer, the mix of heals, the in-game addon's advice.

### 13. The differences from wowsims that were left

- [x] Mages: each Arcane Missile rolls item procs and Revelation (EV-0149, EV-0229), Arcane Subtlety gives its 15 Spell Piercing, Arcane Charges run out after 18 seconds, Missile Barrage is seen a moment late.
- [x] A spell that is ready within 0.4 seconds is queued, as in the game. Warlocks use Life Tap while they walk. Innervates are spent on stronger ranks.
- [x] Summon Hawk, worth about nothing for either hunter in both simulators.
- [x] The mages of the comparisons have Arcane Intellect, because wowsims' mages cast it on themselves. Damage per hit then agrees within about 2%. Fire (1.10) and Frost (1.11) stay above wowsims without raid buffs because our rotations drop to cheaper ranks: the same trick in wowsims lifts Frost from 407 to 429 and Fire from 488 to 563. With wowsims' own rotation our Fire Mage does 488 DPS against 487, which a check now holds. With raid buffs they are at 1.01 and 1.03.
- What was left here is dealt with in section 15.

### 14. Faster checks

- [x] The simulator is about 40% faster with identical results (714 full results compared), and a newer simulation in the page stops the older one.
- [x] Simulator and browser checks run side by side, each from a clean start; waits end as soon as the page is idle; comparisons that passed with the same simulator are not repeated. A full run takes about 5 minutes instead of 15.

### 15. The last differences from wowsims

- [x] Retribution: Seal of Righteousness, the echoes of Unsealed Wrath, a rotation that changes seals, and seal hits with their own roll. Judgement needs a seal and no longer sets off Seal of Command (0.7% in the logs, EV-0136). 353 DPS in both.
- [x] Affliction: Nightfall rolls on Wrack's ticks, and Wrack ends early for a DoT that ran out.
- [x] A cast with a cast time restarts the melee swings (EV-0334), which is what makes Slam cost what it does. "Right after a swing" is a condition for it.
- [x] Automatic rotations: Sunder Armor for Arms and Fury below 40, Rip before bites for cats, one spell before the pull for casters. The same lists run in wowsims agree that Sunder and Seal of Righteousness are worth it.
- [x] "Life Tap Down To": 30% of your health by default while levelling. The level comparison sets it to 0, because wowsims taps without looking at its health.
- Not errors: Rend, Corruption and other DoTs looked smaller per tick only because wowsims counts the landing as a hit. High ratios at 22 to 42 (Arcane, Affliction, Marksmanship) come from wowsims playing a level 60 rotation there.
- [x] A Windfury Totem hit sets off the active Seal, without the echoes (EV-0002), and a swing brings one at most.
- [x] Same rotation in both simulators at levels 22 to 52 (`same` in `tests/upstream_levels.json`): every spec is within 10%, most within 5%. The far-off ratios at 22 to 42 (Arcane 3.3, Affliction 1.9) are wowsims playing its level 60 rotation, not wrong damage here.
- [x] Fury at 52 (0.93 to 0.97): a rotation with Execute first. The comparison had not let wowsims change stance for Rend and Overpower.
- [x] Lightning Shield goes off only when something attacks: for tanks, or at the rate set in the settings. It was most of Enhancement's surplus at 32 to 52.
- [x] Bane of Agony ramps by thirds (EV-0085), Shadow Weaving rolls when a DoT lands and not on its ticks, and a full channel is followed by a gap of 0.1 to 0.25 seconds, as in wowsims (an assumption about the player).
- [x] References corrected: Enhancement at 22 uses Flametongue (Windfury is learned at 30), Marksmanship is compared without a pet.
- Explained, left as they are: Fire and Frost at 60 (1.11, 1.10) save mana with cheaper ranks, which gains as much in wowsims. Affliction loses 3% when moving and wowsims nothing, because it lets Wrack start on the move, which looks like its mistake. Elemental loses 8% against 4%, because wowsims' rotation has idle time to spare.

### 16. Gear scores while levelling

- [x] Enhancement and Retribution below 60 had hand-written stat weights (Intellect 1.85 at every level for Enhancement). They now have weights measured with the site's own rotations at 11 levels. Sets built by Auto-Build do about 1.7% more here and 1.1% more in wowsims on average, with single cases both ways.
- [x] `compare_levels.mjs` also checks each set of worn gear on its own (`Worn`), as the item list shows it: hit above the cap adds nothing. Enhancement and Retribution are compared with wowsims playing the same rotation.
- [x] Item effects that had no value for some specs: Manual Crowd Pummeler, Ragehammer and nine other weapons for cats, Infernal Lasso for warriors, Serpentbane Crown.
- [x] Ragehammer's Enrage also gives 6% attack speed. `sync_upstream_spells.py` dropped speed when a buff had other stats too.
- [x] Hack and Slash and Weaponmaster look at the weapon in each hand, so an off-hand axe or sword grants extra attacks beside a mace.
- [x] Weapon types and speed below 60 for Combat Rogues, Arms and Fury, measured in this simulator: maces, daggers, fists and axes had a value only at 60 (Rogue at 42: 0.29 to 0.96). Speed is measured over the whole range of weapon speeds: for Arms it starts to count at about 40. Two maces ignore armor once, so the set score takes the second one off (`maceTwice`), also in the addon.
- Checked, no error: the new Enhancement sets with this page's rotation in wowsims do +0.8, +0.2, -0.6 and +2.1% at 22, 32, 42 and 52. The loss at 32 and 42 came from wowsims' own rotation.
- Checked, no error: Shadow. Without mana regeneration each 100 mana is one more cast, so 5 and 10 Intellect are worth the same in both simulators at 32 (0.57). Stagspeaker Sash is -0.1% in wowsims and +0.3% here over seven fight lengths; the 1.1% was such a step.
- Explained, left as it is: Destruction at 52 (0.76) wears a trinket with a 5 minute cooldown. Its score spreads the effect over the cooldown, which fits long fights; the comparison lasts a minute.

### 17. wowsims of 27 December, and haste

- [x] The reference is wowsims of 27 December 2026 (`3081201`). Of 303 level 60 cases only Enhancement and Demonology changed (saved again: Enhancement 468.8 to 465.4), and none of 948 while levelling. `compare_versions.py` no longer takes a changed label for a changed heal; `gear.py --only` measures single specs.
- [x] Haste on items was missing: `sync_upstream_items.py` had no entry for it, so 11 raid items (Parallax, Destructive Bindings, Inverted Stopwatch and others) counted as if they had none. All other main stats of the items wowsims has agree. The addon read the rating as a percentage, ten times too much.
- [x] Pets take the haste on their owner's gear, counted in logs (EV-0302). A check here had assumed the opposite and now requires it. Totem of the Maelstrom brings Maelstrom Weapon in the simulator, on the bolt's cast time (EV-0344); its score was 45 attack power, measured 21.
- [x] What 1% haste is worth at 60, measured in wowsims over five fight lengths: Destruction 6.0 to 2.3 spell damage, Affliction 3.6 to 2.3, Demonology 8.7 to 10.8, Elemental 4.6 to 6.6, Beast Mastery 16 to 21.8, Marksmanship 24 to 15.8, Enhancement 27 to 21, Retribution 16 to 21.7. Destruction's swings with the fight length, so its middle value is used. Tanks keep theirs: their scores also count threat and survival.
- [x] Rotmender's Raiment, 5 pieces (level 17 to 19): its heal has a measured rate now (EV-0341). Worth about 17 healing.
- No change here: Embrace of the Viper's bonus only stuns, Matron's Call summons a whelp that deals damage and heals nobody, and wowsims' new warrior rotations and sets do not change its rules.

### 18. Bonuses for a place or a kind of creature

- [x] Gear scores, set bonuses, Auto-Build and the addon count them, as the simulation already did. 190 items and 15 sets have one. Chosen under Settings, Conditions; without a choice nothing changes.
- [x] Every zone of wowsims' zone table can be chosen (`ZONES`, written by `sync_upstream_spells.py`). A place inside a zone also counts as that zone's terrain (EV-0315). Dungeons and raids with one leading kind of creature fill it in (`ZONE_CREATURES`): that list is from knowledge of the places, no game file has it, and the new dungeons are left open.
- [x] The addon knows the zone the player is in, in any game language, or takes `/simsets zone` and `/simsets enemy`. It keeps an item that is only wanted elsewhere, and no longer counts "+36 Attack Power against Beasts" everywhere.
- Not detected in the addon: day, night and water (three items). When Forever's day begins is not known.
