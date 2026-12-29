---
name: wowsim-ship
description: Test, publish and verify any change to this WoW simulator. Use it for EVERY change to the site, simulator, game data, styles or sync scripts in this repository, before saying the work is done - also when the user only asks to build, fix or change something. It covers which checks to add, running them, pushing when they pass and verifying the published page.
---

# Test, publish and verify a change

The user wants every change checked for features, look, usability and agreement with wowsims, then pushed when everything passes, then checked on the live site. That is a standing go-ahead to push to `main` **after a full pass**. Do not ask before committing or pushing, and do not end with changes left uncommitted: always do it. It also covers the addon's releases, which GitHub makes by itself for each new addon version (see Addon data). It covers nothing else: no force push, no other releases, no settings.

## 1. While building

- `index.html` holds the whole site. It uses CRLF line endings: keep them.
- Generated blocks (`SPELL_RANK_TABLE`, everything between `<upstream-stats>` marks, enchants, consumables) come from `sync_upstream_spells.py`. Change the script and rerun it, never the block.
- Add a check for what you build, in the place it belongs:

| You changed | Add or extend |
|---|---|
| A feature or button | a step in `features` in `tests/check_page.mjs` that uses it with a real click and checks the outcome |
| A new tab or dialog | `TABS` or `DIALOGS` in `tests/check_page.mjs`, so the look and usability checks visit it |
| Simulator, abilities, items | `tests/check_engine.mjs` |
| A feature wowsims has too | its line in `tests/wowsims_reference.json` (`here` is a selector, `null` means missing) |

- For a bug: write the check first, see it fail, then fix the bug.
- A new control must do something. If it cannot yet, give it `disabled title="Not simulated yet"`.

## 2. Check

```bash
node tests/run.mjs
```

It takes about 5 minutes on 4 cores, so run it in the background. While it runs, do not edit files it reads. It does not repeat the addon check and the wowsims comparisons that passed before with the same scripts, data, addon and tests; `--all` does. One part alone: `node tests/check_engine.mjs`, `node tests/compare_upstream.mjs --detail`, `node tests/check_page.mjs`; the first and last take `--only <part of a check's name>`.

Checks run side by side in any order, and each browser check starts as a first visitor. So a check sets up everything it needs itself, and never relies on another one.

Then **look at the screenshots** in `tests/report/local/` for the parts you changed, at 1440px and 390px at least. The checks find cut-off text, low contrast, missing labels and overflow. They cannot tell whether something looks right beside the rest of the page.

If something fails:
- Decide whether the site or the check is wrong, and fix that one. Never loosen or delete a check to get a pass, unless the check itself is mistaken; tell the user when you do.
- `compare_upstream.mjs` fails when a spec's DPS moved over 6% from `tests/expected_ratios.json`. If you meant to change the simulator and the ratios moved **towards 1.00**, accept them with `--update` and report old and new values. If they moved away, find out why first.
- A failure that also happens without your change is still a failure. Fix it, or tell the user and do not push.

## 3. Commit and push

1. `git status`. Read the diff of everything listed and stage files by name. Include `addon/WoWSimLab/SimData.lua`, `addon/WoWSimLab/Items.lua` (after a change of items, sources, weapon skills or races: `node tools/addon_items.mjs --write`) and `scoring_config.json` when the addon sync has rewritten them. If there is a change you did not make and cannot explain, or anything that looks like a password or key, leave that file out and tell the user.
2. Commit, then check exactly what is committed: `node tests/run.mjs --head`. Needed only if other uncommitted changes exist in files the site or the checks use.
3. `git push origin main`. If it hangs, Git is waiting for a GitHub sign-in on the user's computer: say so and wait. Never handle the credentials.

## 4. Verify the live site

```bash
node tests/run.mjs --live
```

Run it in the background. It waits up to 10 minutes for GitHub Pages to serve the commit, then runs the page checks there. If they fail on the live site only, tell the user right away and offer to revert; do not revert on your own.

## 5. Report

Say what changed, whether every check passed (name any that failed or were skipped), the DPS ratios if they moved, and that the live site was verified. The checks cannot prove everything: wowsims only plays level 60, it has no Shaman tank or druid healer rotation, and healing is checked one heal at a time.

## Addon data

Every change in `addon/WoWSimLab`, its data file included, needs a new version in `WoWSimLab.toc` and `Export.lua`. Pushing it to `main` starts `.github/workflows/addon-release.yml`, which releases the zip that WowUp installs. The addon check fails when a released version was changed, and `--live` checks that the release is there.

After changing `catalog_full.json`, stat weights, item or set effects, hit talents or mana limits, refresh the addon's data with `python sync_addon.py --no-deploy`. Without the flag it also copies the addon into the WoW folder on this computer: do that only when the user asks.
