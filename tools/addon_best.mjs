// The best score any item can reach, for each spec, slot and level: the addon shows how close an item comes to it.
// Prints { CLASS: { spec: { slot: "level 1,level 2,...,level 60" } } }. sync_addon.py reads it.
import fs from 'node:fs';
import os from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { loadEngine } from '../tests/engine.mjs';

const SETUP = { auto: 'auto', twohand: 'twohand', shield: 'onehand_shield', dualwield: 'dual_wield' };
export const SPECS = Object.entries(JSON.parse(fs.readFileSync(new URL('../scoring_config.json', import.meta.url), 'utf8')).defaultFourSets)
  .flatMap(([cls, defs]) => defs.filter((d, i) => !d.weightOverrides && defs.findIndex(x => x.specKey === d.specKey) === i).map(d => ({ cls, spec: d.specKey, weapons: SETUP[d.weaponSetup] })));

/** Best score per slot. One-handed and two-handed weapons are apart: a one-hander is only half of what a two-hander replaces. */
export function bestScores(engine, { cls, spec, weapons }, level) {
  const characterClass = cls.toLowerCase(), race = engine.CLASS_RACES[characterClass].map(r => r.id || r.key || r).find(r => r !== 'human');
  const who = { characterClass, spec: spec === 'SHAMAN_TANK_CUSTOM' ? 'tank' : spec, race, level, weapons, priority: 'balanced', talents: '' }, best = {};
  for (const [slot, list] of Object.entries(engine.catalog)) for (const i of list) {
    if (Math.max(i.itemReqLvl || 0, i.reqLvl || 0) > level || engine.UNAVAILABLE_ITEM_IDS.has(i.id)) continue;
    const key = slot === 'mainhand' && i.is2H ? 'twohand' : slot, score = engine.scoreItem(i, slot, who);
    if (score > (best[key] || 0)) best[key] = score;
  }
  return best;
}

if (!isMainThread && workerData?.best) {
  const engine = loadEngine(), out = [];
  for (const n of workerData.best) {
    const rows = {}, all = Array.from({ length: 60 }, (_, i) => bestScores(engine, SPECS[n], i + 1));
    for (const slot of [...new Set(all.flatMap(Object.keys))].sort()) rows[slot] = all.map(b => Math.round((b[slot] || 0) * 10) / 10).join(',');
    out.push([n, rows]);
  }
  parentPort.postMessage(out);
} else if (isMainThread && process.argv[1]?.endsWith('addon_best.mjs')) {
  const parts = Math.max(1, Math.min(4, os.availableParallelism())), out = {};
  const done = await Promise.all(Array.from({ length: parts }, (_, p) => new Promise((ok, fail) => new Worker(new URL(import.meta.url), { workerData: { best: SPECS.map((_, n) => n).filter(n => n % parts === p) } }).on('message', ok).on('error', fail))));
  for (const [n, rows] of done.flat().sort((a, b) => a[0] - b[0])) (out[SPECS[n].cls] ||= {})[SPECS[n].spec] = rows;
  process.stdout.write(JSON.stringify(out));
}
