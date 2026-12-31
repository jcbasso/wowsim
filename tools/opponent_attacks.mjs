// What each class does to another player, for the PvP opponent (OPPONENT_ATTACKS in index.html).
// The damage characters of the wowsims comparisons, in the best gear of this site for their level, fight 12 seconds, about as long as a duel, against a player of their level without armor or
// resistances; the page takes off yours. Prints the table: node tools/opponent_attacks.mjs
import fs from 'node:fs';
import { loadEngine } from '../tests/engine.mjs';

const read = (name) => { const j = JSON.parse(fs.readFileSync(new URL('../tests/' + name, import.meta.url))); return Array.isArray(j) ? j : j.cases; };
const SECONDS = 12, LEVELS = [22, 32, 42, 52, 60], engine = loadEngine(), best = {};
const cases = [...read('upstream_levels.json'), ...read('upstream_level60.json').map(c => ({ ...c, level: 60 }))].filter(c => LEVELS.includes(c.level) && !/tank|protection|bear|warden/i.test(c.spec + c.name));
for (const c of cases) {
  const gear = engine.buildSet(c), pool = engine.generateCandidateRotationsForLevel(c.characterClass, c.spec, c.level);
  const fight = (key, iterations) => engine.simulate({ characterClass: c.characterClass, characterRace: c.race, spec: c.spec, level: c.level, talents: c.talents, gear, enchants: {}, buffs: {}, debuffs: {}, misc_consumables: {},
    duration: SECONDS, iterations, tank_role: 'main_tank', // the other one hits back, which gives rage
    boss_hit: 1, target_level_offset: 0, target_armor_override: '0', custom_rotation: pool[key], rotation_preset: key });
  let top = null;
  for (const key in pool) { const r = await fight(key, 40); if (!top || r.dps.avg > top[0]) top = [r.dps.avg, key]; }
  const r = await fight(top[1], 600), i = LEVELS.indexOf(c.level), row = (best[c.characterClass] ||= []);
  if (row[i] && row[i].dps >= r.dps.avg) continue;
  // The attacks that make up 97% of the damage; the rest is added to them
  const all = r.actions.filter(a => a.damage_per_sim > 0), total = all.reduce((n, a) => n + a.damage_per_sim, 0), kept = [];
  let sum = 0; for (const a of all) { if (sum >= total * 0.97 || kept.length === 8) break; kept.push(a); sum += a.damage_per_sim; }
  row[i] = { spec: c.name || c.spec, dps: Math.round(r.dps.avg), hits: kept.map(a => {
    const crit = a.crits_per_sim / Math.max(1e-9, a.hits_per_sim), physical = a.school === 'Physical' || a.name.startsWith('Windfury Totem') || a.name.startsWith('Extra Attack'), times = physical ? 2 : 1.5;
    const bleed = /^(Rip|Rake|Rend|Rupture|Garrote|Deep Wounds)\b/.test(a.name), how = bleed ? 'bleed' : /^(Auto Shot|Aimed Shot|Multi-Shot|Steady Shot|Sniper Shot)/.test(a.name) ? 'ranged' : physical ? 'melee' : a.school;
    return [a.name.replace(/ \(Rank \d+\)/, ''), a.icon, how, Math.round(a.damage_per_sim * total / sum / a.hits_per_sim / (1 + crit * (times - 1))), +((a.hits_per_sim + (physical ? a.misses_per_sim : 0)) / SECONDS).toFixed(3), Math.round(crit * 100)];
  }) };
}
console.log('    const OPPONENT_ATTACKS = {');
console.log(Object.keys(best).sort().map(c => `      ${c}: [\n${best[c].map(x => `        { dps: ${x.dps}, hits: ${JSON.stringify(x.hits).replaceAll('","', '", "')} } /* ${x.spec} */`).join(',\n')}\n      ]`).join(',\n'));
console.log('    };');
