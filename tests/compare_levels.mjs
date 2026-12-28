// Levels 22 to 52: is DPS right, and which gear is better? Compares 17 damage specs at four levels with wowsims/forever.
//   node tests/compare_levels.mjs            check against tests/expected_levels.json
//   node tests/compare_levels.mjs --update   accept the current results as the new expectation
// wowsims only plays level 60. upstream_levels.json comes from a copy of it (commit 9cb908d) changed to run at any level:
// the highest spell ranks learned by then, that level's creatures, pets, ammo and mana gems, and this page's class stats
// (which are the game's, see CLASS_LEVEL_STATS). At level 60 the copy gives the same results as the original. Its rotations
// are written for level 60, so a DPS ratio away from 1.00 can also mean that it plays a level badly (Affliction and
// Marksmanship below 40); the expected ratios keep that apart from a change here.
// So each case also has `same`: this page's own rotation, played by both simulators. There the ratio should be close to 1.00 at
// every level, and it moves only when a rule changes, not when a rotation does. No Marksmanship reference has a pet.
// `Worn` is how well the item list ranks gear for that character: hit above the cap adds nothing. Enhancement and Retribution are
// held against wowsims playing this page's rotation (`same.swaps`), as its own runs out of mana and overrates Intellect.
// One target of the character's level, no buffs, 50, 60 and 75 second fights, 4,500 in all: a swap is known to about 0.15%.
import fs from 'node:fs';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { loadEngine } from './engine.mjs';

const FIGHTS = 210, WORKERS = 4, LENGTHS = [50, 60, 75];
const here = (name) => new URL(name, import.meta.url), read = (name) => JSON.parse(fs.readFileSync(here(name), 'utf8'));
const cases = read('upstream_levels.json');

if (!isMainThread) {
  const engine = loadEngine();
  parentPort.on('message', async (index) => {
    if (index === null) return parentPort.close();
    const c = cases[index], pool = engine.generateCandidateRotationsForLevel(c.characterClass, c.spec, c.level);
    const fight = async (rotation, iterations, duration, gear = c.gear) => (await engine.simulate({
      characterClass: c.characterClass, characterRace: c.race, spec: c.spec, level: c.level, talents: c.talents, gear, enchants: {}, no_poison: true, buffs: c.characterClass === 'mage' ? { buff_intellect: 1 } : {}, debuffs: {}, misc_consumables: {},
      class_options: c.characterClass === 'warlock' ? { tap_floor: 0 } : c.spec === 'marksmanship' ? { pet: 'none' } : {}, // wowsims taps without looking at its health
      imbue: c.spec === 'enhancement' ? (c.level >= 30 ? 'WindfuryWeapon' : 'FlametongueWeapon') : 'None', duration, iterations, seed: 7, target_level_offset: 0,
      custom_rotation: rotation === 'same' ? c.same.steps.map(([spellId, condition, prepull]) => ({ spellId, condition, enabled: true, ...(prepull ? { prepull } : {}) })) : pool[rotation], rotation_preset: rotation, fastMode: true })).dps;
    let name, top = -1;
    for (const n in pool) { const r = (await fight(n, 90, 60)).avg; if (r > top) { top = r; name = n; } }
    const run = async (fights, gear, rotation = name) => { let avg = 0, stdev = 0; for (const d of LENGTHS) { const r = await fight(rotation, fights / LENGTHS.length, d, gear); avg += r.avg / LENGTHS.length; stdev += r.stdev / LENGTHS.length; } return { avg, stdev }; };
    const base = await run(FIGHTS * 2), same = (await run(FIGHTS * 2, c.gear, 'same')).avg / c.same.dps, swaps = [];
    for (const [slot, id] of c.swaps) swaps.push(100 * ((await run(FIGHTS, { ...c.gear, [slot]: id })).avg / base.avg - 1));
    parentPort.postMessage([index, { ratio: base.avg / c.dps, same, noise: 100 * base.stdev / base.avg * Math.sqrt(1.5 / FIGHTS), swaps }]);
  });
} else {
  const update = process.argv.includes('--update'), expected = fs.existsSync(here('expected_levels.json')) ? read('expected_levels.json') : {}, results = [];
  let next = 0;
  await Promise.all(Array.from({ length: WORKERS }, () => new Promise((done, fail) => {
    const worker = new Worker(new URL(import.meta.url)), give = () => worker.postMessage(next < cases.length ? next++ : null);
    worker.on('message', ([i, r]) => { results[i] = r; give(); }).on('error', fail).on('exit', done); give();
  })));
  const page = loadEngine(), byId = Object.fromEntries(Object.values(page.catalog).flat().map(i => [i.id, i])), now = {}, problems = [];
  const correlation = (pairs) => {
    const mean = (n) => pairs.reduce((s, p) => s + p[n], 0) / pairs.length, a = mean(0), b = mean(1);
    return pairs.reduce((s, p) => s + (p[0] - a) * (p[1] - b), 0) / Math.sqrt(pairs.reduce((s, p) => s + (p[0] - a) ** 2, 0) * pairs.reduce((s, p) => s + (p[1] - b) ** 2, 0));
  };
  const round = (x) => Math.round(100 * x) / 100, levels = [...new Set(cases.map(c => c.level))];
  console.log('Spec'.padEnd(24), ...levels.map(l => `DPS at ${l}`.padStart(9)), ...levels.map(l => `Same ${l}`.padStart(8)), 'Swaps'.padStart(8), 'Mean gap'.padStart(9), 'Fixed weights'.padStart(14), ...levels.map(l => `Worn ${l}`.padStart(8)));
  for (const spec of [...new Set(cases.map(c => c.name))]) {
    const simulated = [], scored = [], row = { ratios: {}, same: {}, worn: {} }, old = expected[spec]; let noise = 0;
    cases.forEach((c, i) => {
      if (c.name !== spec) return;
      const r = results[i], who = { ...c };
      row.ratios[c.level] = round(r.ratio); row.same[c.level] = round(r.same); const asWorn = []; noise = Math.max(noise, r.noise);
      c.swaps.forEach(([slot, id, want], k) => {
        simulated.push([r.swaps[k], want]);
        const worn = byId[c.gear[slot]], slow = (item) => item && Number((/\((\d+) Min Cooldown/.exec(item.summary || '') || [])[1]) >= 5;
        if (slow(worn) || slow(byId[id])) return; // one use fills a short fight, the fixed scores rightly spread it over the cooldown
        const score = (item) => item ? page.scoreItem(item, slot, who) : 0;
        scored.push([(score(byId[id]) - score(worn)) / c.level, want * c.dps / c.level]); // DPS, not percent: a point of score is worth about the same at every level
        const worth = (item) => item ? page.scoreWorn(item, slot, who, page.catalog) : 0; if (id !== 9449 && c.gear[slot] !== 9449) asWorn.push([worth(byId[id]) - worth(worn), c.same.swaps ? c.same.swaps[k] : want]); // The Pummeler's use fills half of a short fight as well
      });
      row.worn[c.level] = round(correlation(asWorn));
    });
    row.swaps = round(correlation(simulated)); row.gap = round(simulated.reduce((s, [a, b]) => s + Math.abs(a - b), 0) / simulated.length); row.weights = round(correlation(scored)); now[spec] = row;
    console.log(spec.padEnd(24), ...levels.map(l => row.ratios[l].toFixed(2).padStart(9)), ...levels.map(l => row.same[l].toFixed(2).padStart(8)), row.swaps.toFixed(2).padStart(8), `${row.gap.toFixed(2)}%`.padStart(9), row.weights.toFixed(2).padStart(14), ...levels.map(l => row.worn[l].toFixed(2).padStart(8)));
    if (!old) { problems.push(`${spec}: no expected result, run with --update`); continue; }
    for (const l of levels) if (Math.abs(row.ratios[l] - old.ratios[l]) > 0.04) problems.push(`${spec} level ${l}: DPS is ${row.ratios[l]} of wowsims, was ${old.ratios[l]}`);
    for (const l of levels) {
      if (Math.abs(row.same[l] - 1) > 0.1) problems.push(`${spec} level ${l}: with the same rotation DPS is ${row.same[l]} of wowsims, more than 10% off`);
      else if (old.same && Math.abs(row.same[l] - old.same[l]) > 0.03) problems.push(`${spec} level ${l}: with the same rotation DPS is ${row.same[l]} of wowsims, was ${old.same[l]}`);
    }
    for (const l of levels) if (old.worn && row.worn[l] < old.worn[l] - 0.03) problems.push(`${spec} level ${l}: the item list ranks gear worse for a worn set (${row.worn[l]}, was ${old.worn[l]})`);
    if (row.swaps < old.swaps - 0.05) problems.push(`${spec}: item swaps agree less with wowsims (${row.swaps}, was ${old.swaps})`);
    if (row.gap > old.gap + 0.35) problems.push(`${spec}: item swaps are ${row.gap}% off wowsims on average, was ${old.gap}%`);
    if (row.weights < old.weights - 0.03) problems.push(`${spec}: the fixed stat weights rank gear worse (${row.weights}, was ${old.weights})`);
  }
  const all = Object.values(now), mean = (f) => (all.reduce((s, r) => s + f(r), 0) / all.length).toFixed(3);
  console.log(`\nMean: swaps ${mean(r => r.swaps)}, gap ${mean(r => r.gap)}%, fixed weights ${mean(r => r.weights)}`);
  if (update) { fs.writeFileSync(here('expected_levels.json'), JSON.stringify(now, null, 1) + '\n'); console.log('Saved to tests/expected_levels.json'); }
  else if (problems.length) { console.log(`\nFAIL  ${problems.length} change${problems.length === 1 ? '' : 's'} against tests/expected_levels.json:\n  ${problems.join('\n  ')}`); process.exitCode = 1; }
  else console.log('\nok    DPS and gear at levels 22 to 52 as expected');
}
