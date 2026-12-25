// Level 60 tanks and healers: damage taken, threat, what survival stats are worth, and the size and staying power of heals,
// compared with wowsims/forever (commit 9cb908d).
//   node tests/compare_roles.mjs
// Tanks: the reference characters of upstream_level60.json against a level 63 boss for 180 seconds. "debuffs" are the ones the
// wowsims rotation keeps on the boss itself. Its boss only swings, so melee_only leaves out this page's boss specials and magic. This page has no Shield Wall, Barkskin or absorb shields, so it takes a little more.
// A tank's weights are wowsims' gains with the special attacks and magic of real raid bosses added to its boss's swings
// (RAID_BOSS_SPECIALS in the page, measured in Warcraft Logs), so avoidance and armor count for less than in wowsims itself.
// They are the mean of its reference gear and the gear this page picks: with that much mana, Intellect stops helping a Paladin.
// Healers: one heal cast back to back for 180 seconds, resting for mana when it runs out. healWeights are measured on
// wowsims' own raid healing setups, the mean of no buffs and raid buffs; the weights in the page have to stay close to them.
// mixHeals: the heals the best mix adds, per target or per full heal over time (Chain Heal: all three targets, without Riptide;
// Holy Paladin: half of the heals on the ally with Oath of Light).
import fs from 'node:fs';
import { loadEngine } from './engine.mjs';

const read = (name) => JSON.parse(fs.readFileSync(new URL(name, import.meta.url), 'utf8'));
const { cases, items } = read('upstream_level60.json'), ref = read('upstream_roles.json'), engine = loadEngine(items);
const problems = [], near = (what, got, want, tolerance) => { if (!(Math.abs(got - want) <= tolerance)) problems.push(`${what}: ${(+got).toFixed(2)}, wowsims ${want}`); };
const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8'), start = page.indexOf('const FOREVER_TABLES = ') + 23;
const tables = JSON.parse(page.slice(start, page.indexOf('\n', start)).trim().replace(/;$/, '')).modelWeights;
const last = (c, spec) => tables[c.toUpperCase()][spec].brackets.at(-1).stats;
const KEYS = { Str: 'str', Agi: 'agi', Sta: 'sta', Int: 'int', Spi: 'spi', MP5: 'manargn', Def: 'defrtng', Dodge: 'dodgePct', Armor: 'armor', Crit: 'critPct', Exp: 'expPct', Hit: 'hitPct' };
const fight = (c, extra = {}) => { const pool = engine.generateCandidateRotationsForLevel(c.characterClass, c.spec, 60), name = extra.rotation || Object.keys(pool)[0]; return engine.simulate({
  characterClass: c.characterClass, characterRace: c.race, spec: c.spec, level: 60, talents: c.talents, gear: c.gear, enchants: c.enchants || {}, buffs: {}, debuffs: {}, misc_consumables: {},
  duration: 180, iterations: 1, seed: 7, target_level_offset: 3, custom_rotation: pool[name], rotation_preset: name, fastMode: true, melee_only: true, ...extra }); };

console.log(`${'tank'.padEnd(20)}taken  wowsims   survival from +40 Agi, +40 Sta, +30 defense, +3% dodge, +500 armor (wowsims)`);
for (const t of ref.tanks) {
  const c = cases.find(x => x.name === t.name), debuffs = Object.fromEntries(t.debuffs.map(d => [d, 1])), pool = engine.generateCandidateRotationsForLevel(c.characterClass, c.spec, 60);
  let rotation, top = -1;
  for (const n in pool) { const tps = (await fight(c, { rotation: n, tank_role: 'main_tank', iterations: 100 })).metrics.tps; if (tps > top) { top = tps; rotation = n; } }
  const run = async (bonusStats) => (await fight(c, { rotation, debuffs, bonusStats, tank_role: 'main_tank', iterations: 200 })).tank, base = await run({}), life = (r) => r.max_hp / r.dtps, shown = [];
  near(`${t.name} health`, base.max_hp / t.hp, 1, 0.02); near(`${t.name} armor`, base.total_armor / t.armor, 1, 0.01); near(`${t.name} damage taken`, base.dtps / t.dtps, 1, 0.12);
  for (const [stat, [amount, want]] of Object.entries(t.survival)) {
    const got = 100 * (life(await run({ [stat]: amount })) / life(base) - 1); shown.push(`${got.toFixed(1)} (${want})`);
    near(`${t.name} survival from ${amount} ${stat}, %`, got, want, 1.5 + 0.3 * Math.abs(want));
  }
  console.log(`${t.name.padEnd(20)}${base.dtps.toFixed(0).padStart(5)}${t.dtps.toFixed(0).padStart(9)}   ${shown.join(', ')}`);
  const page = last(c.characterClass, { feral_tank: 'bear' }[c.spec] || c.spec);
  for (const k in KEYS) if (t.weights[k]) near(`${t.name} weight of ${k}`, page[KEYS[k]] || 0, t.weights[k], 0.05 + 0.1 * t.weights[k]);
}
console.log(`\n${'heal'.padEnd(48)}  size  wowsims    per second  wowsims`);
for (const c of ref.healers) {
  // Every heal and rank, not only the best one and the top ranks the page lists
  // The shaman's references repeat one heal and drop Mana Tide once, after 40 seconds, as wowsims' own healing rotation does
  const all = (await fight(c, { all_heals: true })).healing.ranks;
  for (const h of ref.heals.filter(x => x.name === c.name)) {
    const got = all.find(x => x.name === h.heal);
    if (!got) { problems.push(`${c.name} has no ${h.heal}`); continue; }
    console.log(`${`${c.name} ${h.heal}`.padEnd(48)}${String(got.avg_heal).padStart(6)}${h.avg.toFixed(0).padStart(9)}${got.sustained_hps.toFixed(0).padStart(14)}${h.hps.toFixed(0).padStart(9)}`);
    near(`${c.name} ${h.heal}, size`, got.avg_heal / h.avg, 1, 0.02); near(`${c.name} ${h.heal}, per second`, got.sustained_hps / h.hps, 1, 0.08);
  }
  for (const h of ref.mixHeals.filter(x => x.name === c.name)) {
    const got = all.find(x => x.name === h.heal);
    if (!got) { problems.push(`${c.name} has no ${h.heal}`); continue; }
    // The page counts a Riptide on the first target (half as much again) and the 2.82 targets a Chain Heal reaches in logs
    const size = h.heal.startsWith('Chain Heal') ? got.mix_heal / 1.5 * 1.75 / (1.5 + 0.25 * 0.82) : got.mix_heal / got.hits_per_cast;
    console.log(`${`${c.name} ${h.heal}, each`.padEnd(48)}${size.toFixed(0).padStart(6)}${h.size.toFixed(0).padStart(9)}`);
    // Divine Aegis is a shield, which wowsims does not count as healing
    const aegis = h.heal.startsWith('Penance') ? 1.02 : 1;
    near(`${c.name} ${h.heal}, size`, size / aegis / h.size, 1, 0.02);
  }
  const want = ref.healWeights[c.name], page = last(c.characterClass, c.spec);
  for (const k in want || {}) if (KEYS[k]) near(`${c.name} weight of ${k}`, page[KEYS[k]] || 0, want[k], 0.05 + 0.1 * Math.abs(want[k]));
}
for (const p of problems) console.log(`  FAIL  ${p}`);
console.log(problems.length ? `  FAIL  ${problems.length} tank or healer results differ from wowsims` : '  ok    tanks and healers agree with wowsims');
process.exitCode = problems.length ? 1 : 0;
