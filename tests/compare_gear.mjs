// Which gear is better? Swaps items on upstream's level 60 test characters and compares the change in DPS with what
// wowsims/forever measures for the same swap (4,500 fights each over five fight lengths, saved in upstream_gear.json by
// tools/reference/gear.py). One fixed length is not enough: a swap is worth up to 2% more or less there, depending on
// whether one more cast fits. The scores, which are made for
// raids, are compared with about 1,600 swaps measured there with raid buffs (2,500 fights each).
//   node tests/compare_gear.mjs            check against tests/expected_gear.json
//   node tests/compare_gear.mjs --update   accept the current results as the new expectation
// It fails when a swap or the DPS with raid buffs moves further than chance explains, when two items that wowsims
// separates clearly change places, or when the page's fixed stat weights rank the items worse than before.
import fs from 'node:fs';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { loadEngine } from './engine.mjs';

const FIGHTS = 350, BASE_FIGHTS = 800, WORKERS = 4, LENGTHS = [150, 165, 180, 195, 210];
const here = (name) => new URL(name, import.meta.url);
const read = (name) => JSON.parse(fs.readFileSync(here(name), 'utf8'));
const { items, cases } = read('upstream_level60.json'), reference = read('upstream_gear.json');
const TANKS = ['protection', 'feral_tank']; // their weights also count survival, which DPS does not show

// The same raid as in the wowsims requests behind buffedDps
function raid(c) {
  const caster = ['mage', 'warlock', 'priest'].includes(c.characterClass) || ['balance', 'elemental'].includes(c.spec);
  const on = ['buff_fortitude', 'buff_intellect', 'buff_motw', 'buff_battle_shout', 'buff_might', 'buff_wisdom', 'buff_kings', 'buff_trueshot', 'buff_divine_spirit',
    ...(caster ? ['buff_moonkin', 'flask_supreme_power', 'elixir_greater_arcane', 'oil_wizard_std'] : ['buff_lotp', 'elixir_mongoose', 'elixir_juju_power', 'elixir_juju_might', 'food_smoked_desert_dumplings'])];
  return { buffs: Object.fromEntries(on.map(k => [k, 1])), debuffs: { major_armor: 1, minor_armor: 1, curse_recklessness: 1, curse_elements: 1, judgement_crusader: 1, hunters_mark: 1 } };
}

if (!isMainThread) {
  const engine = loadEngine(items);
  parentPort.on('message', async (index) => {
    if (index === null) return parentPort.close();
    const c = cases[index], pool = engine.generateCandidateRotationsForLevel(c.characterClass, c.spec, 60), wanted = reference[c.name];
    const run = async (rotation, iterations, change = {}) => (await engine.simulate({
      characterClass: c.characterClass, characterRace: c.race, spec: c.spec, level: 60, talents: c.talents, gear: c.gear, enchants: c.enchants,
      no_poison: true, buffs: c.characterClass === 'mage' ? { buff_intellect: 1 } : {}, misc_consumables: {}, imbue: c.spec === 'enhancement' ? 'WindfuryWeapon' : 'None',
      duration: 180, iterations, seed: 7, target_level_offset: 3, custom_rotation: pool[rotation], rotation_preset: rotation, fastMode: true, ...change })).dps;
    const best = async (change) => { let top = { avg: 0 }; for (const name in pool) { const r = await run(name, 100, change); if (r.avg > top.avg) top = { avg: r.avg, name }; } return top; };
    const { name } = await best(), swaps = {};
    const over = (fights, change) => Promise.all(LENGTHS.map(duration => run(name, fights / LENGTHS.length, { ...change, duration })));
    const bases = await over(BASE_FIGHTS), base = bases[2];
    for (const [slot, id] of wanted.swaps) swaps[`${slot}:${id}`] = Math.round(10000 * ((await over(FIGHTS, { gear: { ...c.gear, [slot]: id } })).reduce((sum, r, n) => sum + r.avg / bases[n].avg, 0) / LENGTHS.length - 1)) / 100;
    const noise = 100 * base.stdev / base.avg * Math.sqrt(1 / FIGHTS + 1 / BASE_FIGHTS);
    parentPort.postMessage([index, { rotation: name, noise, swaps, buffed: Math.round(100 * (await best(raid(c))).avg / wanted.buffedDps) / 100 }]);
  });
} else {
  const update = process.argv.includes('--update'), expected = fs.existsSync(here('expected_gear.json')) ? read('expected_gear.json') : {}, results = [];
  let next = 0;
  await Promise.all(Array.from({ length: WORKERS }, () => new Promise((done, fail) => {
    const worker = new Worker(new URL(import.meta.url)), give = () => worker.postMessage(next < cases.length ? next++ : null);
    worker.on('message', ([i, r]) => { results[i] = r; give(); }).on('error', fail).on('exit', done); give();
  })));
  const correlation = (pairs) => {
    const mean = (n) => pairs.reduce((s, p) => s + p[n], 0) / pairs.length, a = mean(0), b = mean(1);
    return pairs.reduce((s, p) => s + (p[0] - a) * (p[1] - b), 0) / Math.sqrt(pairs.reduce((s, p) => s + (p[0] - a) ** 2, 0) * pairs.reduce((s, p) => s + (p[1] - b) ** 2, 0));
  };
  const page = loadEngine(items), byId = Object.fromEntries(Object.values(page.catalog).flat().map(i => [i.id, i])), now = {}, problems = [];
  console.log('Spec'.padEnd(24), 'Agreement'.padStart(9), 'Mean gap'.padStart(9), 'Noise'.padStart(7), 'Misordered'.padStart(11), 'Raid DPS'.padStart(9), 'Fixed weights'.padStart(14));
  cases.forEach((c, index) => {
    const r = results[index], want = reference[c.name], old = expected[c.name], at = ([slot, id]) => r.swaps[`${slot}:${id}`];
    const gap = want.swaps.reduce((s, w) => s + Math.abs(at(w) - w[2]), 0) / want.swaps.length, wrong = [];
    // Pairs in one slot that wowsims separates by more than 2.5% and that come out the other way round here
    for (const a of want.swaps) for (const b of want.swaps) if (a[0] === b[0] && a[2] > b[2] + 2.5 && at(a) < at(b) - 2 * r.noise) wrong.push(`${b[1]} over ${a[1]}`);
    // The score only compares items of one slot, so each slot is taken around its own average
    let scores = null;
    if (!TANKS.includes(c.spec)) {
      const pairs = [];
      for (const slot in want.all) {
        const rows = Object.entries(want.all[slot]).map(([id, change]) => [change, byId[id] ? page.scoreItem(byId[id], slot, c) : 0]).filter(row => row[1] > 0);
        if (rows.length > 1) for (const row of rows) pairs.push(row.map((v, n) => v - rows.reduce((s, x) => s + x[n], 0) / rows.length));
      }
      scores = Math.round(100 * correlation(pairs)) / 100;
    }
    now[c.name] = { rotation: r.rotation, gap: Math.round(100 * gap) / 100, wrong, buffed: r.buffed, scores, swaps: r.swaps };
    console.log(c.name.padEnd(24), correlation(want.swaps.map(w => [w[2], at(w)])).toFixed(2).padStart(9), (gap.toFixed(2) + '%').padStart(9), (r.noise.toFixed(2) + '%').padStart(7), String(wrong.length).padStart(11), r.buffed.toFixed(2).padStart(9), (scores === null ? '-' : scores.toFixed(2)).padStart(14));
    if (!old) return problems.push(`${c.name}: nothing saved, run with --update`);
    const name = (id) => `${byId[id]?.name || 'item'} (${id})`;
    for (const w of want.swaps) {
      const was = old.swaps[`${w[0]}:${w[1]}`], is = at(w), slack = Math.max(1.5, 4.5 * Math.SQRT2 * r.noise);
      if (was === undefined || (Math.abs(is - was) > slack && Math.abs(is - w[2]) > Math.abs(was - w[2]))) problems.push(`${c.name}: ${name(w[1])} changes DPS by ${is}%, before ${was}%, wowsims ${w[2]}%`);
    }
    for (const pair of wrong) if (!old.wrong.includes(pair)) problems.push(`${c.name}: now prefers ${pair.split(' over ').map(name).join(' over ')}, wowsims the other way round`);
    if (gap > old.gap + Math.max(0.4, r.noise)) problems.push(`${c.name}: swaps are ${gap.toFixed(2)}% away from wowsims on average, before ${old.gap}%`);
    if (Math.abs(r.buffed - old.buffed) > 0.05 && Math.abs(r.buffed - 1) > Math.abs(old.buffed - 1)) problems.push(`${c.name}: ${r.buffed} of wowsims' DPS with raid buffs, before ${old.buffed}`);
    if (scores !== null && scores < old.scores - 0.03) problems.push(`${c.name}: the fixed stat weights rank gear worse (${scores}, before ${old.scores})`);
  });
  if (update) fs.writeFileSync(here('expected_gear.json'), '{\n' + Object.entries(now).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n') + '\n}\n');
  else if (problems.length) console.log(problems.join('\n'));
  console.log(update ? 'Saved' : problems.length ? `${problems.length} problem(s) with gear` : 'OK');
  process.exitCode = problems.length && !update ? 1 : 0;
}
