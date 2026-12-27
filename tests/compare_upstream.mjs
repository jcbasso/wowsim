// Runs upstream's own level 60 test characters through this project's simulator and compares the DPS.
// No raid buffs and no consumables on either side. wowsims' mages cast Arcane Intellect on themselves, so ours have it too.
//   node tests/compare_upstream.mjs            check against tests/expected_ratios.json
//   node tests/compare_upstream.mjs --update   accept the current results as the new expectation
//   node tests/compare_upstream.mjs --detail   also list the damage of each ability
// The two engines do not agree for every spec yet. The check catches a spec moving away from where it was.
import fs from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { loadEngine } from './engine.mjs';

const TOLERANCE = 0.06;
const WORKERS = 4;
const here = (name) => new URL(name, import.meta.url);
const read = (name) => JSON.parse(fs.readFileSync(here(name), 'utf8'));
const { items, cases } = read('upstream_level60.json');
// Threat per second of the same characters, 3,000 fights each
const UPSTREAM_TPS = Object.fromEntries(read('upstream_roles.json').tanks.filter(t => cases.some(c => c.name === t.name)).map(t => [t.name, t.tps]));

if (!isMainThread) {
  const engine = loadEngine(items);
  for (let i = workerData; i < cases.length; i += WORKERS) {
    const c = cases[i];
    const pool = engine.generateCandidateRotationsForLevel(c.characterClass, c.spec, 60);
    let best = { dps: 0 };
    for (const name in pool) {
      const r = await engine.simulate({
        characterClass: c.characterClass, characterRace: c.race, spec: c.spec, level: 60, talents: c.talents, gear: c.gear, enchants: c.enchants,
        no_poison: true, // wowsims' test Rogue carries none
        buffs: c.characterClass === 'mage' ? { buff_intellect: 1 } : {}, misc_consumables: {}, imbue: c.spec === 'enhancement' ? 'WindfuryWeapon' : 'None',
        duration: 180, iterations: 150, seed: 7, target_level_offset: 3, custom_rotation: pool[name], rotation_preset: name, fastMode: true
      });
      if (r.dps.avg > best.dps) best = { dps: r.dps.avg, tps: r.tank.tps, name, actions: r.actions.map(a => `${a.name} ${a.dps}`) };
    }
    parentPort.postMessage([i, best]);
  }
} else {
  const update = process.argv.includes('--update');
  const expected = fs.existsSync(here('expected_ratios.json')) ? read('expected_ratios.json') : {};
  const results = [];
  await Promise.all(Array.from({ length: WORKERS }, (_, n) => new Promise((done, fail) => {
    new Worker(new URL(import.meta.url), { workerData: n }).on('message', ([i, best]) => { results[i] = best; }).on('error', fail).on('exit', done);
  })));
  const now = {};
  let failed = 0;
  console.log('Spec'.padEnd(24), 'Upstream'.padStart(9), 'Here'.padStart(9), 'Ratio'.padStart(7), 'Expected'.padStart(9), '  Rotation');
  cases.forEach((c, i) => {
    const best = results[i], ratio = best.dps / c.upstreamDps, want = expected[c.name];
    now[c.name] = Math.round(ratio * 100) / 100;
    const ok = update || (want !== undefined && Math.abs(ratio - want) <= Math.max(0.03, want * TOLERANCE));
    if (!ok) failed++;
    console.log(c.name.padEnd(24), c.upstreamDps.toFixed(1).padStart(9), best.dps.toFixed(1).padStart(9), ratio.toFixed(2).padStart(7), String(want ?? '-').padStart(9), ok ? ' ' : '!', best.name);
    if (UPSTREAM_TPS[c.name]) {
      const key = c.name + ' threat', tps = best.tps / UPSTREAM_TPS[c.name]; now[key] = Math.round(tps * 100) / 100;
      const same = update || (expected[key] !== undefined && Math.abs(tps - expected[key]) <= Math.max(0.03, expected[key] * TOLERANCE)); if (!same) failed++;
      console.log('  threat per second'.padEnd(24), UPSTREAM_TPS[c.name].toFixed(1).padStart(9), best.tps.toFixed(1).padStart(9), tps.toFixed(2).padStart(7), String(expected[key] ?? '-').padStart(9), same ? ' ' : '!');
    }
    if (process.argv.includes('--detail')) console.log('   ' + best.actions.join(', '));
  });
  if (update) fs.writeFileSync(here('expected_ratios.json'), JSON.stringify(now, null, 2) + '\n');
  console.log(failed ? `${failed} spec(s) moved by more than ${TOLERANCE * 100}%` : 'OK');
  process.exitCode = failed ? 1 : 0;
}
