// Data and simulator checks that need no browser.
//   node tests/check_engine.mjs
//   node tests/check_engine.mjs --only <text>   the checks whose name contains the text
import fs from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { loadEngine } from './engine.mjs';
import { runShared, isShared, must, none } from './report.mjs';

const read = (name) => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8');
// The Fire Mage rotation of wowsims, step by step. Ours drops to cheaper Fireballs instead of running dry, so extra mana or lost time is worth less in it
const wowsimsFire = (race) => {
  const when = (metric, cmp, val) => ({ op: 'all', clauses: [{ op: 'compare', metric, cmp, val, spellId: 2136 }] }), fireball = race.endsWith('skyborne') ? 3 / 1.02 : 3;
  return [[10199, 'on_cd'], [2136, '', when('cooldown', '<=', 0.2)], [2948, 'stack_lt_5'], [400574, 'buff_not_active'], [5143, 'on_proc'], [10151, '', when('cooldown', '>=', fireball)], [2948, '', when('time_passed', '>=', 0)]].map(([spellId, condition, condTree]) => ({ spellId, condition, condTree, enabled: true }));
};
const json = (name) => JSON.parse(read(name));
const LEVELS = [1, 10, 20, 30, 40, 50, 60];
const FULL_TREES = Array(3).fill('5'.repeat(24)).join('-');
const base = { characterRace: 'human', gear: {}, enchants: {}, buffs: {}, misc_consumables: {}, imbue: 'None', duration: 90, iterations: 10, seed: 3, target_level_offset: 0, fastMode: true };

if (!isMainThread && !isShared()) {
  // Every spec, level and rotation, without talents and with every talent
  const engine = loadEngine(), problems = [];
  let runs = 0;
  for (const [cls, spec] of workerData) for (const level of LEVELS) {
    const pool = engine.generateCandidateRotationsForLevel(cls, spec, level);
    if (!Object.keys(pool).length) problems.push(`${cls} ${spec} level ${level}: no rotation`);
    for (const name in pool) for (const talents of ['', FULL_TREES]) {
      runs++;
      const at = `${cls} ${spec} level ${level} ${name}${talents ? ' with talents' : ''}`;
      try {
        const r = await engine.simulate({ ...base, characterClass: cls, spec, level, talents, custom_rotation: pool[name], rotation_preset: name });
        const healer = /heal/i.test(name);
        if (/null|NaN|undefined/.test(JSON.stringify([r.dps.avg, r.dps.min, r.dps.max, r.actions.map(a => [a.name, a.dps, a.casts_per_sim])]))) problems.push(`${at}: invalid numbers`);
        else if (!(r.dps.avg > 0) && !healer) problems.push(`${at}: 0 DPS`);
      } catch (e) { problems.push(`${at}: ${e.message}`); }
    }
  }
  parentPort.postMessage({ runs, problems });
} else {
  const engine = loadEngine();
  const catalog = json('catalog_full.json'), enchants = json('enchants_data.json'), buffs = json('buffs_data.json'), html = read('index.html');
  const specs = Object.entries(engine.WOW_CLASSES).flatMap(([cls, c]) => c.specs.map(s => [cls, s.id]));
  const best = (request) => engine.simulate({ ...base, iterations: 60, characterClass: 'warrior', spec: 'arms', level: 60, talents: '', ...request });
  const rotation = (cls, spec, level) => { const [name, steps] = Object.entries(engine.generateCandidateRotationsForLevel(cls, spec, level))[0]; return { characterClass: cls, spec, level, rotation_preset: name, custom_rotation: steps }; };

  const suites = [['DATA', [
    ['every item is complete and listed once per slot', () => {
      const problems = []; let count = 0;
      for (const slot in catalog) { const seen = new Set(); for (const i of catalog[slot]) { count++;
        if (i.id === 0 && i.name === 'None') continue; // the empty choice
        if (!i.id || !i.name || !i.icon || !(i.reqLvl >= 0)) problems.push(`${slot}: incomplete item: ${JSON.stringify(i).slice(0, 80)}`);
        if (seen.has(i.id)) problems.push(`${slot}: ${i.name} (${i.id}) is listed twice`);
        seen.add(i.id); } }
      none(problems, 'bad items'); must(count > 3000, `only ${count} items`);
      return `${count} items`;
    }],
    ['drop chances belong to listed items, say how many kills they rest on, and keep their credit and licence', () => {
      const file = json('drop_rates.json'), problems = [], byId = new Map(Object.values(engine.catalog).flat().map(i => [String(i.id), i])); let shown = 0;
      must(/Forever Drop Tables contributors, https:\/\/github.com\/valcheffnet\/DropTables/.test(file.credit) && /CC BY-SA 4\.0/.test(file.license) && file.imports.length >= 3 && file.imports.some(i => /Permission is hereby granted/.test(i.notice)), 'the credit or a licence text of the drop data is missing');
      for (const [id, by] of Object.entries(file.rates)) for (const [name, [pct, kills, from]] of Object.entries(by)) {
        const item = byId.get(id), source = item?.obtainSources.find(s => engine.dropSourceName(s.detail) === name);
        if (!source) { problems.push(`${id} does not come from ${name}`); continue; }
        if (!(pct >= 0 && pct <= 100) || kills < (pct ? 10 : 30)) problems.push(`${item.name}: ${pct}% of ${kills} kills`);
        const text = engine.dropShort(source); shown++;
        if (!(pct ? text.includes('%') && !text.startsWith('about') && (!from || text.includes(from)) : text === `not seen in ${kills} kills`)) problems.push(`${item.name} says "${text}"`);
        if (engine.dropLines(item).length > 3 || !engine.dropLines(item).length) problems.push(`${item.name}: ${engine.dropLines(item).length} lines`);
      }
      for (const i of byId.values()) for (const s of [{ detail: i.sourceDetail }, ...(i.obtainSources || [])]) if (/%$/.test(s.detail || '')) problems.push(`${i.name}: the source text still ends in a figure of its own: ${s.detail}`);
      const made = { x: [{ id: 5, sourceDetail: 'Dungeon: A (B) 12.5%', obtainSources: [{ detail: 'Dungeon: A (B) 12.5%' }, { detail: 'Dungeon: A (C)' }] }] }; engine.applyDropRates(made, { rates: { 5: { C: [4, 50] } } });
      const lines = engine.dropLines(made.x[0]).map(l => `${l.who} ${l.text}`).join('; '); must(lines === 'B about 13% (not measured); C 4% (50 kills)' && made.x[0].sourceDetail === 'Dungeon: A (B)', `an older figure and a measured one read "${lines}"`);
      none(problems, 'wrong drop chances'); must(shown > 900, `only ${shown} drop chances`);
      return `${shown} chances`;
    }],
    ['addon: every Lua file has matching blocks and brackets, and logging out keeps the last good save', () => {
      const dir = new URL('../addon/WoWSimLab/', import.meta.url), problems = [], files = fs.readFileSync(new URL('WoWSimLab.toc', dir), 'utf8').split(/\r?\n/).filter(l => /\.lua$/.test(l.trim())).map(l => l.trim());
      for (const file of files) {
        const code = fs.readFileSync(new URL(file, dir), 'utf8').replace(/--\[\[[\s\S]*?\]\]|\[(=*)\[[\s\S]*?\]\1\]|"(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*'|--[^\n]*/g, m => m.startsWith('--') ? ' ' : '""');
        const open = [];
        for (const [word] of code.matchAll(/\b(?:function|if|do|repeat|end|until)\b|[(){}[\]]/g)) {
          if (/^(function|if|do|repeat|[({[])$/.test(word)) { open.push(word); continue; }
          const last = open.pop(), fits = { end: ['function', 'if', 'do'], until: ['repeat'], ')': ['('], '}': ['{'], ']': ['['] }[word];
          if (!fits.includes(last)) { problems.push(`${file}: "${word}" closes "${last}"`); break; }
        }
        if (open.length) problems.push(`${file}: "${open.at(-1)}" is never closed`);
      }
      const exported = fs.readFileSync(new URL('Export.lua', dir), 'utf8'); if (exported.indexOf('if str == 0 and sta == 0 then') < 0 || exported.indexOf('if str == 0 and sta == 0 then') > exported.indexOf('characters[charKey] = snapshot')) problems.push('Export.lua would save the empty character the game reports on logout');
      none(problems, 'problems in the addon'); return `${files.length} files`;
    }],
    ['enchants and buffs have names', () => {
      const list = (d) => Object.entries(d).flatMap(([k, v]) => Array.isArray(v) ? v : [{ id: k, ...v }]);
      none([...list(enchants), ...list(buffs)].filter(x => !x.name).map(x => JSON.stringify(x).slice(0, 80)), 'entries without a name');
      return `${list(enchants).length} enchants, ${list(buffs).length} buffs`;
    }],
    ['no element id is used twice in the page', () => {
      const markup = html.replace(/<script[\s\S]*?<\/script>/g, ''), seen = {};
      for (const [, id] of markup.matchAll(/\sid="([^"$]+)"/g)) seen[id] = (seen[id] || 0) + 1;
      none(Object.keys(seen).filter(k => seen[k] > 1), 'repeated ids');
    }],
    ['every button calls a function that exists', () => {
      const names = new Set([...html.matchAll(/\bon(?:click|change|input)="([^"]+)"/g)].flatMap(([, code]) => [...code.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)].map(m => m[1])));
      const builtin = new Set(['if', 'function', 'typeof', 'Number', 'String', 'parseInt', 'parseFloat', 'alert', 'confirm', 'encodeURIComponent']);
      none([...names].filter(n => !builtin.has(n) && !new RegExp(`(function\\s+${n.replace('$', '\\$')}\\s*\\(|\\b${n.replace('$', '\\$')}\\s*=\\s*(async\\s*)?(\\(|function))`).test(html)), 'missing functions');
      return `${names.size} functions`;
    }],
    ['the code calls no function that does not exist', () => {
      const js = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      const called = new Set([...js.matchAll(/^\s*(?:await |return |void )?([a-z][A-Za-z]{5,})\(/gm)].map(m => m[1]));
      none([...called].filter(n => !(n in globalThis) && !['switch', 'return', 'function', 'confirm', 'prompt', 'requestAnimationFrame'].includes(n) && !new RegExp(`function\\*?\\s+${n}\\b|\\b${n}\\s*[=:]|[({,]\\s*${n}\\s*[,})]`).test(js)), 'missing functions');
    }],
    ['every setting in the page is used by the code', () => {
      const code = [...html.matchAll(/<script[\s\S]*?<\/script>/g)].join(''), markup = html.replace(/<script[\s\S]*?<\/script>/g, '');
      none([...markup.matchAll(/<(?:input|select|textarea)\b[^>]*?\sid="([^"]+)"[^>]*>/g)].filter(([tag, id]) => !code.includes(id) && !code.includes(id.replace(/[^-]+$/, '${')) && !/\sdisabled\s/.test(tag) && !/on(?:change|input)="[^"]*(?:this\.|event)/.test(tag)).map(m => m[1]), 'settings that do nothing');
    }]
  ]], ['SIMULATOR', [
    [`all ${specs.length} specs run at levels ${LEVELS.join(', ')}`, async () => {
      const groups = Array.from({ length: 4 }, (_, n) => specs.filter((_, i) => i % 4 === n));
      const done = await Promise.all(groups.map(workerData => new Promise((ok, fail) => new Worker(new URL(import.meta.url), { workerData }).on('message', ok).on('error', fail))));
      none(done.flatMap(d => d.problems), 'bad runs');
      return `${done.reduce((n, d) => n + d.runs, 0)} runs`;
    }],
    ['the goal decides gear: PvP adds health and armor, less hit is wanted below raids, short fights need no mana, raids score as before', async () => {
      const problems = [], by = Object.fromEntries(Object.values(engine.catalog).flat().map(i => [i.id, i]));
      const probe = (who, goal, stats, level = 60) => engine.scoreItem({ id: -1, slot: 'trinket', invType: 12, itemClass: 4, summary: '', reqLvl: 1, parsedStats: stats }, 'trinket1', { ...who, level, goal });
      const sum = (gear, stat) => Object.values(gear).reduce((n, id) => n + (by[id]?.parsedStats?.[stat] || 0), 0);
      for (const cls in engine.WOW_CLASSES) for (const { id: spec, role } of engine.WOW_CLASSES[cls].specs) for (const level of [30, 60]) {
        const who = { characterClass: cls, spec, race: Object.keys(engine.WOW_RACES).find(r => engine.CLASS_RACES[cls].includes(r)), level }, name = `${cls} ${spec} ${level}`;
        const usual = engine.buildSet(who), same = engine.buildSet({ ...who, goal: { kind: level === 60 ? 'raid' : 'world' } });
        if (JSON.stringify(usual) !== JSON.stringify(same)) problems.push(`${name}: the usual goal builds another set`);
        if (role === 'tank') continue;
        const pvp = (x) => ({ kind: 'pvp', ...x }), sta = (prio) => probe(who, pvp({ prio }), { Sta: 10 }, level);
        if (!(sta('damage') > 0 && sta('balanced') > sta('damage') && sta('survive') > sta('balanced'))) problems.push(`${name}: Stamina is worth ${sta('damage')}, ${sta('balanced')}, ${sta('survive')}`);
        const armor = (vs) => probe(who, pvp({ vs }), { BonusArmor: 100 }, level);
        if (!(armor('melee') > armor('anyone') && armor('anyone') > armor('casters'))) problems.push(`${name}: armor is worth ${armor('melee')}, ${armor('anyone')}, ${armor('casters')}`);
        const tough = engine.buildSet({ ...who, goal: pvp({ prio: 'survive' }) });
        if (!(sum(tough, 'Sta') > sum(usual, 'Sta'))) problems.push(`${name}: the set to stay alive has ${sum(tough, 'Sta')} Stamina, the usual one ${sum(usual, 'Sta')}`);
      }
      const mage = { characterClass: 'mage', spec: 'fire', race: 'gnome' };
      if (!(probe(mage, { kind: 'pvp' }, { MP5: 10 }) < probe(mage, { kind: 'raid' }, { MP5: 10 }))) problems.push('mana counts in PvP as in raids');
      const hit = (goal) => sum(engine.buildSet({ ...mage, goal }), 'Hit'); if (!(hit({ kind: 'pvp' }) < hit({ kind: 'raid' }))) problems.push(`hit: ${hit({ kind: 'pvp' })} for PvP, ${hit({ kind: 'raid' })} for raids`);
      none(problems, 'problems');
    }],
    ['every scenario works for every class', async () => {
      const problems = []; let n = 0;
      const scenarios = Array.isArray(engine.scenarios) ? engine.scenarios : engine.scenarios.scenarios || Object.values(engine.scenarios);
      for (const cls in engine.WOW_CLASSES) for (const scenario of scenarios) {
        n++;
        const r = await engine.simulateScenario(scenario, { ...base, talents: '', iterations: 10, ...rotation(cls, engine.WOW_CLASSES[cls].specs[0].id, 60) });
        if (!r || !r.primary_metric || /NaN|undefined|Infinity/.test(JSON.stringify(r))) problems.push(`${cls}: ${scenario.name || scenario.id}`);
      }
      none(problems, 'bad scenarios');
      return `${n} runs`;
    }],
    ['higher level, more stats and better weapons raise DPS', async () => {
      const dps = async (r) => (await best(r)).dps.avg, problems = [];
      for (const [cls, spec] of [['warrior', 'arms'], ['rogue', 'combat'], ['mage', 'frost'], ['warlock', 'destruction'], ['hunter', 'marksmanship'], ['paladin', 'retribution']]) {
        const by = []; for (const l of [20, 40, 60]) by.push(await dps(rotation(cls, spec, l)));
        if (!(by[0] < by[1] && by[1] < by[2])) problems.push(`${cls} ${spec} at 20, 40, 60: ${by.map(Math.round)}`);
      }
      const weapons = catalog.mainhand.filter(i => i.dps && i.reqLvl <= 60).sort((a, b) => a.dps - b.dps);
      const [bad, good] = [weapons[Math.floor(weapons.length * 0.2)], weapons.at(-1)];
      if (bad && good) { const [a, b] = [await dps({ ...rotation('warrior', 'arms', 60), gear: { mainhand: bad.id } }), await dps({ ...rotation('warrior', 'arms', 60), gear: { mainhand: good.id } })]; if (!(b > a)) problems.push(`${good.name} (${b.toFixed(0)}) is not better than ${bad.name} (${a.toFixed(0)})`); }
      none(problems, 'results in the wrong order');
    }],
    ['a real level 51 character has the same stats as on the armory', async () => {
      // Calculated from class, race, level, gear and talents alone
      const c = json('tests/character.json'), trees = json('talents_data.json')[c.class], plain = (t) => t.toLowerCase().replace(/[^a-z]/g, '');
      const talents = trees.map(t => t.talents.map(x => c.talents.find(y => plain(y.name) === plain(x.fancyName))?.rank || 0).join('')).join('-');
      const s = (await best({ ...rotation('shaman', 'resto', c.level), characterRace: c.race, talents, gear: { ...c.gear, offhand: c.wornOffhand }, iterations: 2 })).stats, a = c.armoryStats;
      none([['str', s.str, 0], ['agi', s.agi, 0], ['sta', s.sta, 0], ['int', s.int, 0], ['spi', s.spi, 0], ['armor', s.armor, 0], ['health', s.maxHP, 5], ['mana', s.maxMana, 5]].filter(([k, v, slack]) => Math.abs(v - a[k]) > slack).map(([k, v]) => `${k}: ${v}, armory ${a[k]}`), 'stats differ');
    }],
    ['the armory service passes on full item names, the off-hand and lasting enchants', async () => {
      // tools/armory_worker/worker.js on a saved armory page; the page checks import what it answers
      const { default: worker } = await import('../tools/armory_worker/worker.js'), c = json('tests/armory_page.json'), real = globalThis.fetch, wrong = [];
      c.gear.head.enchantments = [{ enchantment_id: 1665, enchantment_slot: { id: 8 } }, { enchantment_id: 2543, enchantment_slot: { id: 0 } }];
      const ask = async (query, page) => { globalThis.fetch = async () => page; try { const r = await worker.fetch(new Request('https://service/character?' + query)); return { status: r.status, ...await r.json() }; } finally { globalThis.fetch = real; } };
      const got = await ask('region=us&name=Cotto&surname=Earthshaker', new Response(`<script>var characterProfileInitialState = ${JSON.stringify({ character: c })};</script><script></script>`));
      if (got.items?.back?.name !== 'Mighty Cloak of Healing') wrong.push(`the cloak is called ${got.items?.back?.name}`);
      if (got.gear?.offhand !== 10362 || Object.keys(got.gear || {}).length !== 17) wrong.push(`gear ${JSON.stringify(got.gear)}`);
      if (JSON.stringify(got.enchants) !== '{"head":2543}') wrong.push(`enchants ${JSON.stringify(got.enchants)}`);
      if (got.level !== 56 || got.class !== 'shaman' || got.race !== 'tauren' || got.armoryStats?.int !== 184 || got.talents?.length !== 16 || got.professions?.map(p => p.id).join() !== 'tailoring,leatherworking') wrong.push(`the rest: ${JSON.stringify({ ...got, gear: 0, items: 0 }).slice(0, 300)}`);
      for (const [query, page, status] of [['name=cotto', null, 400], ['region=../x&name=a&surname=b', null, 400], ['name=a&surname=b', new Response('', { status: 500 }), 502], ['name=a&surname=b', new Response('<html></html>'), 502]]) { const r = await ask(query, page); if (r.status !== status || !r.error) wrong.push(`${query}: ${JSON.stringify(r)}`); }
      none(wrong, 'answers are wrong');
    }],
    ['class stats at every level follow the game', async () => {
      // Points per 1% crit and base mana from the game's PlayerExpectedStat table, attributes from Classic's
      const want = { mage: [20, { int: 48, mana: 371, intPerCrit: 16.86 }], hunter: [30, { agi: 64, mana: 775, agiPerCrit: 23.98 }], rogue: [20, { agiPerCrit: 8.1 }], warrior: [10, { agiPerCrit: 5.2 }], paladin: [60, { mana: 1512, agiPerCrit: 19.76, intPerCrit: 59.88 }], shaman: [51, { str: 74, agi: 45, int: 73, mana: 1289 }] };
      const problems = [], stats = engine.classBaseStats;
      for (const [cls, [level, values]] of Object.entries(want)) for (const k in values) if (stats(cls, level)[k] !== values[k]) problems.push(`${cls} level ${level} ${k}: ${stats(cls, level)[k]}, not ${values[k]}`);
      for (const cls of Object.keys(engine.WOW_CLASSES)) for (let l = 2; l <= 60; l++) {
        // The base values of health and mana dip at a few levels in the game's tables, what a character has in total does not
        const total = (level) => { const x = stats(cls, level); return { ...x, hp: x.hp + 10 * x.sta, mana: x.mana && x.mana + 15 * x.int }; }, a = total(l - 1), b = total(l);
        for (const k of ['str', 'agi', 'sta', 'int', 'spi', 'hp', 'mana', 'agiPerCrit', 'intPerCrit']) if (!(b[k] >= a[k])) problems.push(`${cls} ${k} drops at level ${l}: ${a[k]} to ${b[k]}`);
      }
      none(problems, 'class stats off');
    }],
    ['items that summon a helper deal its damage', async () => {
      const problems = [], hit = async (gear, name, low, high) => { // damage per fight of one minute
        const r = await best({ ...rotation('warrior', 'arms', 60), gear: { mainhand: 19364, ...gear }, duration: 60, iterations: 300 }), a = r.actions.find(x => x.name === name), dmg = a ? a.dps * 60 : 0;
        if (!(dmg >= low && dmg <= high)) problems.push(`${name}: ${dmg.toFixed(0)} damage, not ${low} to ${high}`);
      };
      await hit({ trinket1: 10455 }, 'Cloud of Chained Essence', 1240, 1280); // 9 ticks of 140
      await hit({ trinket1: 13382 }, 'Scarlet Cannon', 660, 685); // 6 shots of 112
      await hit({ trinket1: 16022 }, 'Arcanite Dragonling', 1000, 1700); // 115 a swing before armor
      await hit({ trinket1: 10725 }, 'Battle Chicken', 1100, 1900);
      await hit({ mainhand: 10847 }, 'Emerald Dragon Whelp', 1050, 2100); // once or twice a minute
      none(problems, 'summons off');
    }],
    ["armor stops damage by the attacker's level, not the target's", async () => {
      // Auto Shot never glances: its average hit without crits, against a target of the same level and one 3 levels higher
      const shot = async (offset) => { const a = (await best({ ...rotation('hunter', 'marksmanship', 60), gear: { relic: 18680 }, talents: '', iterations: 1500, target_level_offset: offset })).actions.find(x => x.name === 'Auto Shot'); return a.avg_hit / (1 + a.crit_percent / 100); };
      const armor = { 0: 3566, 3: 3731 }, through = (o) => 1 - armor[o] / (armor[o] + 400 + 85 * 60), got = await shot(3) / await shot(0), want = through(3) / through(0);
      must(Math.abs(got / want - 1) < 0.01, `the hit against +3 is ${got.toFixed(3)} of the one against +0, not ${want.toFixed(3)}`);
    }],
    ['encounter settings change the result: fight length, creature type, place, shield procs, tank role, weapon swap', async () => {
      const top = (list) => list.filter(i => i.dps && i.speed && i.reqLvl <= 60).sort((a, b) => b.dps - a.dps)[0].id;
      const sword = top(catalog.mainhand.filter(i => !i.is2H)), dagger = catalog.mainhand.find(i => i.dps < 15 && i.speed && !i.is2H).id, big = top(catalog.mainhand.filter(i => i.is2H));
      const war = { ...rotation('warrior', 'arms', 60), gear: { mainhand: sword, back: 18204 }, talents: '', duration: 60, iterations: 600 }, dps = async (o) => (await best({ ...war, ...o })).dps, problems = [];
      const near = (what, a, b, slack = 0.03) => { if (Math.abs(a / b - 1) > slack) problems.push(`${what}: ${a} is not about ${b}`); }, more = (what, a, b, by = 1.01) => { if (!(a > b * by)) problems.push(`${what}: ${a} is not above ${b}`); };
      const plain = await dps({}), length = await dps({ duration_variation: 20 });
      near('fight length +/- 20 sec', length.avg, plain.avg, 0.06); more('its spread', (await dps({ duration_variation: 20, iterations: 4000 })).stdev, (await dps({ iterations: 4000 })).stdev); // 600 fights leave more noise in the spread than the 5% this adds
      more("Eskhandar's Pelt against humanoids", (await best({ ...war, mob_type: 'humanoid' })).stats.ap, (await best({ ...war, mob_type: 'beast' })).stats.ap, 1.0001);
      const reed = catalog.trinket.find(i => i.id === 12930), sp = async (areas) => (await best({ ...rotation('mage', 'frost', 60), gear: { trinket1: reed.id }, areas, iterations: 2 })).stats.sp;
      more('Briarwood Reed in a swamp', await sp(['swamp']), await sp(['desert']));
      const orbs = async (n) => (await best({ ...rotation('shaman', 'enhancement', 60), gear: { mainhand: sword }, shield_procs_per_min: n, duration: 60, iterations: 100 })).actions.filter(a => /Lightning Shield/.test(a.name)).reduce((x, a) => x + a.hits_per_sim, 0);
      more('Lightning Shield at 12 a minute instead of 2', await orbs(12), await orbs(2));
      const shield = catalog.offhand.find(i => i.isShield && i.reqLvl >= 55).id, tank = (role) => best({ ...rotation('warrior', 'protection', 60), gear: { mainhand: sword, offhand: shield }, tank_role: role, iterations: 200 });
      const mt = await tank('main_tank'), ot = await tank('off_tank'); more('threat when attacked', mt.tank.tps, ot.tank.tps); if (ot.tank.dtps !== 0 || !(mt.tank.dtps > 0)) problems.push(`damage taken: main tank ${mt.tank.dtps}, off tank ${ot.tank.dtps}`);
      const swap = (mainhand, when) => dps({ weapon_swap: { mainhand, offhand: 0, when } });
      near('swapping to the same weapon', (await swap(sword, 'execute')).avg, plain.avg, 0.05); more('swapping to a two-hander', (await swap(big, 'execute')).avg, (await swap(dagger, 'execute')).avg);
      more('opening with a two-hander', (await swap(big, 'opener')).avg, (await swap(dagger, 'opener')).avg);
      none(problems, 'settings without the right effect');
    }],
  ['a PvP opponent attacks: armor, resistances and Stamina keep you alive, and your damage decides who wins', async () => {
    const c = json('tests/upstream_levels.json').find(x => x.name === 'Arms Warrior' && x.level === 52), problems = [], want = (ok, text) => ok || problems.push(text);
    const steps = Object.values(engine.generateCandidateRotationsForLevel('warrior', 'arms', 52))[0];
    const run = (vs, more = {}) => engine.simulate({ ...base, characterClass: 'warrior', characterRace: c.race, spec: 'arms', level: 52, talents: c.talents, gear: c.gear, enchants: {}, buffs: {}, misc_consumables: {}, imbue: 'None', duration: 60, fastMode: false, iterations: 1500, custom_rotation: steps, target_level_offset: 0, target_armor_override: '0', opponent: vs && engine.pvpOpponent(vs, 52), ...more });
    const [none0, plain, armor, stamina, mage, mageArmor, weak] = await Promise.all([run(null), run('warrior'), run('warrior', { bonusStats: { Armor: 3000 } }), run('warrior', { bonusStats: { Sta: 100 } }), run('mage'), run('mage', { bonusStats: { Armor: 3000 } }), run('warrior', { target_armor_override: '9000' })]);
    want(!none0.duel && plain.duel, 'a duel without an opponent, or none with one'); want(Math.abs(none0.dps.avg / plain.dps.avg - 1) < 0.03, `the opponent changed the DPS from ${none0.dps.avg} to ${plain.dps.avg}`);
    const d = plain.duel; want(Math.abs(d.win_pct + d.lose_pct + d.open_pct - 100) < 0.3 && d.kill_at > 2 && d.die_at > 2, `the duel makes no sense: ${JSON.stringify({ ...d, log: 0 })}`);
    want(armor.duel.die_at > d.die_at * 1.15, `3,000 armor: dead after ${armor.duel.die_at} s instead of ${d.die_at}`); want(stamina.duel.die_at > d.die_at * 1.12 && stamina.duel.win_pct > d.win_pct + 5, `100 Stamina: dead after ${stamina.duel.die_at} s instead of ${d.die_at}, ${stamina.duel.win_pct}% won instead of ${d.win_pct}%`);
    want(Math.abs(mageArmor.duel.die_at / mage.duel.die_at - 1) < 0.08, `armor against a Mage: ${mage.duel.die_at} to ${mageArmor.duel.die_at} s`); want(weak.duel.win_pct < d.win_pct - 5, `an opponent in heavy armor: ${weak.duel.win_pct}% won, ${d.win_pct}% without`);
    for (const x of [d.log, mage.duel.log]) want(x.events.length && x.events.every((e, i) => e.how === 'heal' || !i || e.hp <= x.events[i - 1].hp) && x.events.every(e => /^(hit|crit|block|miss|dodge|parry|heal)$/.test(e.how)), `the log of the duel is wrong: ${JSON.stringify(x).slice(0, 300)}`);
    for (const level of [10, 22, 37, 60]) for (const vs of ['anyone', 'melee', 'casters', 'warrior', 'mage', 'rogue', 'priest']) { const o = engine.pvpOpponent(vs, level), dps = o.classes.map(x => x.hits.reduce((n, h) => n + h.damage * h.rate, 0)); if (!dps.length || dps.some(n => !(n * 3 < o.hp && n * 40 > o.hp))) problems.push(`level ${level} ${vs}: ${dps.map(Math.round)} damage per second against ${o.hp} health`); }
    none(problems, 'the PvP opponent');
  }],
  ['resistances and immunity to bleeds change the damage as in wowsims', async () => {
    // Percent lost against 150 resistance to every school, and against a target immune to bleeds: wowsims 46742a71b, 1,500 fights each.
    // Its Warriors and Cats go on casting bleeds that cannot land; ours leave them out, so only the damage lost to the bleeds is checked
    const { cases, items } = json('tests/upstream_level60.json'), lab = loadEngine(items), problems = [], lost = {};
    const wowsims = { 'Arcane Mage': 24.5, 'Fire Mage': 23.6, 'Frost Mage': 27.7, 'Destruction Warlock': 8.6, 'Affliction Warlock': 2.8, 'Shadow Priest': 19.7, 'Elemental Shaman': 22.4, 'Balance Druid': 20.5, 'Enhancement Shaman': 9.2, 'Fury Warrior': 0 };
    const run = async (name, change) => { const c = cases.find(x => x.name === name), [id, steps] = Object.entries(lab.generateCandidateRotationsForLevel(c.characterClass, c.spec, 60))[0];
      return lab.simulate({ ...base, characterClass: c.characterClass, characterRace: c.race, spec: c.spec, level: 60, talents: c.talents, gear: c.gear, enchants: c.enchants, duration: 180, iterations: 150, target_level_offset: 3, custom_rotation: steps, rotation_preset: id, ...change }); };
    const all = Object.fromEntries(['Fire', 'Frost', 'Nature', 'Shadow', 'Arcane'].map(k => [k, 150]));
    for (const name in wowsims) { const plain = (await run(name, {})).dps.avg; lost[name] = 100 * (1 - (await run(name, { target_resistances: all })).dps.avg / plain); if (Math.abs(lost[name] - wowsims[name]) > 5) problems.push(`${name} loses ${lost[name].toFixed(1)}% to resistances, ${wowsims[name]}% in wowsims`); }
    const cat = await run('Feral Cat Druid', { target_bleed_immune: true }); if (cat.actions.some(a => /^(Rip|Rake)/.test(a.name) && Number(a.dps) > 0) || !cat.actions.some(a => /^Shred/.test(a.name) && Number(a.dps) > 50)) problems.push('a Cat still bleeds an immune target, or stops attacking it');
    const arms = await run('Arms Warrior', { target_bleed_immune: true }); if (arms.actions.some(a => /^(Rend|Deep Wounds)/.test(a.name) && Number(a.dps) > 0)) problems.push('a Warrior still bleeds an immune target');
    none(problems, 'differences');
    return Object.entries(lost).map(([n, v]) => `${n} ${v.toFixed(0)}%`).join(', ');
  }],
    ['set bonuses, idols and class mechanics that only show in the breakdown', async () => {
      // The same three pieces of Cadaverous Garb (+10 attack power for 3) with and without belonging to the set
      const problems = [], slots = ['chest', 'hands', 'waist', 'legs', 'feet', 'shoulders', 'head', 'wrist'];
      const pieces = slots.map(slot => [slot, catalog[slot].find(i => i.setId === 121)]).filter(([, i]) => i).slice(0, 3); must(pieces.length === 3, 'Cadaverous Garb has lost its set');
      const plain = loadEngine(pieces.map(([slot, i]) => ({ ...i, id: i.id + 9e6, slot, setId: undefined })));
      const ap = async (shift) => (await plain.simulate({ ...base, ...rotation('warrior', 'arms', 60), talents: '', iterations: 10, gear: Object.fromEntries(pieces.map(([slot, i]) => [slot, i.id + shift])) })).stats.ap;
      const bonus = await ap(0) - await ap(9e6); if (Math.abs(bonus - 10) > 0.6) problems.push(`3 pieces of Cadaverous Garb give ${bonus} attack power, not 10`);
      const upstream = json('tests/upstream_level60.json').cases, mechanics = loadEngine(json('tests/upstream_level60.json').items);
      const run = async (name, rotationName, change = {}) => { const c = upstream.find(x => x.name === name), pool = mechanics.generateCandidateRotationsForLevel(c.characterClass, c.spec, 60);
        return (await mechanics.simulate({ ...base, characterClass: c.characterClass, characterRace: c.race, spec: c.spec, level: 60, talents: c.talents, enchants: c.enchants, duration: 180, iterations: 60, target_level_offset: 3, custom_rotation: pool[rotationName], rotation_preset: rotationName, ...change, gear: { ...c.gear, ...change.gear } })).actions; };
      const hits = (actions, name) => actions.filter(a => a.name.startsWith(name)).reduce((n, a) => n + a.hits_per_sim + a.casts_per_sim, 0), perCast = (actions, name) => { const a = actions.find(x => x.name.startsWith(name)); return a.hits_per_sim / (a.casts_per_sim - a.misses_per_sim); };
      const cat = await run('Feral Cat Druid', 'feral_bleed_shred', { gear: { relic: 220606 } }), noIdol = await run('Feral Cat Druid', 'feral_bleed_shred', { gear: { relic: 0 } });
      if (!hits(cat, 'Shifting Power')) problems.push('the cat never uses Shifting Power');
      if (!(perCast(cat, 'Rip') > perCast(noIdol, 'Rip') + 0.4)) problems.push(`Idol of the Dream does not lengthen Rip: ${perCast(cat, 'Rip')} and ${perCast(noIdol, 'Rip')} ticks`);
      const tank = await run('Protection Paladin', 'prot_seal_of_fury'); for (const name of ['Retribution Aura', 'Holy Shield (Shieldsworn)', 'Seal of Fury']) if (!hits(tank, name)) problems.push(`the Protection Paladin has no ${name}`);
      const bolts = async (duration) => (await run('Frost Mage', 'frost_lance_chill', { duration })).filter(a => /^Frostbolt/.test(a.name)).length;
      const long = await bolts(180), short = await bolts(20); if (!(long > 1 && short === 1)) problems.push(`Frostbolt uses ${long} ranks in 3 minutes and ${short} in 20 seconds; expected several and 1`);
      const cats = engine.generateCandidateRotationsForLevel('druid', 'feral', 60), bear = await best({ characterClass: 'druid', spec: 'feral_tank', custom_rotation: Object.values(cats)[0], rotation_preset: 'cat', gear: {} });
      const wrong = bear.actions.filter(a => /Shred|Rip|Rake|Ferocious/.test(a.name) && a.casts_per_sim > 0); if (wrong.length) problems.push(`a bear casts ${wrong.map(a => a.name)}`);
      none(problems, 'missing effects');
    }],
    ['mechanics taken over from wowsims: debuffs, procs, stances, mana and pets', async () => {
      const { cases, items } = json('tests/upstream_level60.json'), lab = loadEngine(items), problems = [];
      const run = async (name, rotationName, change = {}) => { const c = cases.find(x => x.name === name), pool = lab.generateCandidateRotationsForLevel(c.characterClass, c.spec, 60);
        must(pool[rotationName], `${name} has no rotation ${rotationName}`);
        return lab.simulate({ ...base, characterClass: c.characterClass, characterRace: c.race, spec: c.spec, level: 60, talents: c.talents, gear: c.gear, duration: 180, iterations: 150, target_level_offset: 3, custom_rotation: pool[rotationName], rotation_preset: rotationName, ...change, enchants: { ...c.enchants, ...change.enchants }, ...(change.gear ? { gear: { ...c.gear, ...change.gear } } : {}) }); };
      const uses = (r, name) => r.actions.filter(a => a.name.startsWith(name)).reduce((n, a) => n + a.casts_per_sim + a.hits_per_sim, 0);
      const more = (what, a, b, by) => { if (!(a.dps.avg > b.dps.avg * by)) problems.push(`${what}: ${b.dps.avg} -> ${a.dps.avg} DPS`); };
      const wants = async (name, rotationName, ...actions) => { const r = await run(name, rotationName); for (const a of actions) if (!uses(r, a)) problems.push(`${name} never uses ${a}`); return r; };
      const fury = await wants('Fury Warrior', 'war_overpower_rend', 'Bloodrage', 'Overpower');
      await wants('Demonology Warlock', 'demo_brand', 'Curse of the Elements', 'Searing Pain');
      await wants('Combat Rogue', 'rogue_slice_and_dice', 'Shank', 'Instant Poison');
      await wants('Fire Mage', 'fire_arcane_charge', 'Sudden Insight', 'Robe of the Archmage');
      await wants('Feral Cat Druid', 'feral_bleed_shred', 'Innervate', 'Faerie Fire');
      await wants('Balance Druid', 'balance_starfire_weave', 'Prism of Duality');
      if (uses(await run('Combat Rogue', 'rogue_slice_and_dice', { no_poison: true }), 'Instant Poison')) problems.push('no_poison leaves the poison on');
      // Demonic Sacrifice without Demonic Pact: below 50 the demon does more than its sacrifice, so the talent must not cost DPS; at 60 Affliction gives its demon up
      const low = json('tests/upstream_levels.json').find(x => x.name === 'Demonology Warlock' && x.level === 32), lowPool = lab.generateCandidateRotationsForLevel('warlock', 'demonology', 32), lowRotation = Object.keys(lowPool)[0];
      const warlock = async (rank) => (await lab.simulate({ ...base, characterClass: 'warlock', characterRace: low.race, spec: 'demonology', level: 32, talents: low.talents.replace(/^(\d+-\d{9})\d/, `$1${rank}`), gear: low.gear, duration: 60, iterations: 150, target_level_offset: 0, custom_rotation: lowPool[lowRotation], rotation_preset: lowRotation })).dps.avg;
      const [kept, given] = [await warlock(0), await warlock(1)];
      if (!(given > kept * 0.99)) problems.push(`Demonic Sacrifice takes a level 32 warlock from ${kept} to ${given} DPS`);
      if ((await run('Affliction Warlock', Object.keys(lab.generateCandidateRotationsForLevel('warlock', 'affliction', 60))[0], { talents: '25500020135201351-0050203001-05' })).actions.some(x => /Melee/.test(x.name))) problems.push('a level 60 Affliction Warlock without Demonic Pact keeps the demon it sacrificed');
      // Sunder Armor lasts 30 seconds: 5 casts and 5 or more to renew it in 3 minutes (wowsims: 12 land). None when someone else keeps it up
      const sunders = async (change) => (await run('Arms Warrior', 'war_overpower_rend', change)).actions.filter(a => a.name.startsWith('Sunder')).reduce((n, a) => n + a.hits_per_sim, 0), mine = await sunders({}), theirs = await sunders({ debuffs: { major_armor: true } });
      if (!(mine > 9 && mine < 14) || theirs) problems.push(`Sunder Armor lands ${mine} times, and ${theirs} times on a target that has it already`);
      // Weapon enchants count on a paw (wowsims: 118 a swing, 538 a Shred), and Moonkin Form doubles Omen of Clarity (wowsims: 24.4 Starfires)
      const part = (r, name) => r.actions.find(x => x.name.startsWith(name)) || {}, cat = await run('Feral Cat Druid', 'feral_bleed_shred'), owl = await run('Balance Druid', 'balance_starfire_weave');
      if (!(part(cat, 'Melee').avg_hit > 113.5 && part(cat, 'Melee').avg_hit < 121)) problems.push(`a cat swings for ${part(cat, 'Melee').avg_hit}, wowsims 118`);
      if (!(part(owl, 'Starfire').casts_per_sim > 23)) problems.push(`a Moonkin casts ${part(owl, 'Starfire').casts_per_sim} Starfires in 3 minutes, wowsims 24.4`);
      // In Cat Form weapon procs and enchants roll on white swings alone (wowsims EV-0311), and a Shred lengthens Rake with Idol of Primal Attraction.
      // In wowsims Crusader adds 1.6%, the idol 2.9%, and Shimmering Platinum Warhammer is 2.2% behind The Unstoppable Force
      const cc = cases.find(x => x.name === 'Feral Cat Druid'), claws = async (gear, enchants) => (await run('Feral Cat Druid', 'feral_bleed_shred', { iterations: 700, gear: { ...cc.gear, ...gear }, enchants: { ...cc.enchants, ...enchants } })).dps.avg;
      const [plain, crusader, noIdol, idol, hammer] = await Promise.all([claws({}, { mainhand: null }), claws({}, { mainhand: 1900 }), claws({ relic: null }), claws({ relic: 278969 }), claws({ mainhand: 15418 })]), normal = await claws({});
      for (const [what, a, b, want] of [['Crusader', crusader, plain, 1.6], ['Idol of Primal Attraction', idol, noIdol, 2.9], ['Shimmering Platinum Warhammer', hammer, normal, -2.2]]) if (Math.abs(100 * (a / b - 1) - want) > 1.1) problems.push(`${what} changes a cat's DPS by ${(100 * (a / b - 1)).toFixed(1)}%, wowsims ${want}%`);
      // Arcane saves Arcane Blast for when mana is above half in a long fight and spends it freely in a short one (in wowsims 480 against 425 DPS over 3 minutes)
      const mage = async (rotationName, duration) => (await run('Arcane Mage', rotationName, { duration, iterations: 200 })).dps.avg, [longSave, longSpend, shortSave, shortSpend] = await Promise.all([mage('arcane_save_mana', 180), mage('arcane_blast_missiles', 180), mage('arcane_save_mana', 60), mage('arcane_blast_missiles', 60)]);
      if (!(longSave > longSpend * 1.03 && shortSpend > shortSave)) problems.push(`Arcane: saving mana gives ${longSave} DPS over 3 minutes and ${shortSave} over 1, spending it ${longSpend} and ${shortSpend}`);
      if (uses(fury, 'Rend') && !uses(fury, 'Whirlwind')) problems.push('Fury never goes back to Berserker Stance');
      const naked = (await engine.simulate({ ...base, ...rotation('warrior', 'fury', 60), talents: '' })).stats; // 160 + 2 per Strength, + 116 from their own Battle Shout
      if (Math.abs(naked.ap - 160 - 2 * naked.str - 116) > 2) problems.push(`a naked Warrior has ${naked.ap} attack power with ${naked.str} Strength; Battle Shout should add 116`);
      more('Judgement of the Crusader', await run('Protection Paladin', 'paladin_holy_strike_crusader'), await run('Protection Paladin', 'paladin_holy_strike'), 1.05);
      more('Revelation', await run('Elemental Shaman', 'ele_mana_spring'), await run('Elemental Shaman', 'ele_mana_spring', { enchants: { mainhand: 0 } }), 1.01);
      more('Totem of the Storm', await run('Elemental Shaman', 'ele_mana_spring'), await run('Elemental Shaman', 'ele_mana_spring', { gear: { relic: 0 } }), 1.01);
      none(problems, 'mechanics missing');
    }],
    ['gear, buffs and debuffs count once and as the game data says', async () => {
      // Every line is a rule that was wrong and made some item look better or worse than it is
      const { items, cases } = json('tests/upstream_level60.json'), problems = [], row = (id, stats, more = {}) => ({ ...catalog.trinket[1], slot: 'trinket', id, name: 'Test ' + id, reqLvl: 1, itemReqLvl: 1, summary: '', effects: undefined, parsedStats: stats, ...more });
      const real = catalog.trinket.find(i => i.id === 19120), lab = loadEngine([...items, row(9910001, { SpellPen: 20 }), row(9910002, { WeaponDmg: 20 }), row(9910003, { RangedHit: 3 }), row(9910004, { Haste: 30 }), row(9910005, catalog.feet.find(i => i.id === 278501).parsedStats, { slot: 'feet' })]);
      const run = (name, change = {}) => { const c = cases.find(x => x.name === name), pool = lab.generateCandidateRotationsForLevel(c.characterClass, c.spec, 60), id = change.rotation || Object.keys(pool)[0];
        return lab.simulate({ ...base, characterClass: c.characterClass, characterRace: c.race, spec: c.spec, level: 60, talents: c.talents, enchants: c.enchants, duration: 60, iterations: 100, target_level_offset: 3, custom_rotation: pool[id], rotation_preset: id, ...change, gear: { ...c.gear, ...change.gear } }); };
      const is = (what, got, want, slack) => { if (!(Math.abs(got - want) <= slack)) problems.push(`${what}: ${got}, expected ${want}`); }, act = (r, name) => r.actions.find(a => a.name.startsWith(name)) || { avg_hit: 0, hits_per_sim: 0, crits_per_sim: 0 };
      const more = (what, a, b, by) => { if (!(a > b * by)) problems.push(`${what}: ${b} -> ${a}`); };
      const plain = await run('Arms Warrior', { iterations: 2 }), kings = await run('Arms Warrior', { buffs: { buff_kings: 1 }, iterations: 2 });
      is('Blessing of Kings, Strength', kings.stats.str / plain.stats.str, 1.1, 0.01); is('Blessing of Kings, Stamina', kings.stats.sta / plain.stats.sta, 1.1, 0.01);
      const hunter = await run('Marksmanship Hunter', { iterations: 2 }), shout = await run('Marksmanship Hunter', { buffs: { buff_battle_shout: 1, buff_might: 1 }, iterations: 2 });
      is('ranged attack power from Battle Shout and Blessing of Might', shout.stats.rangedAP - hunter.stats.rangedAP, 0, 0); more('melee attack power from them', shout.stats.meleeAP, hunter.stats.meleeAP, 1.1);
      const hit = (r) => { const a = act(r, 'Auto Shot'); return a.miss_percent; }; more('Auto Shot misses without ranged hit', hit(await run('Marksmanship Hunter', { iterations: 600 })) + 0.01, hit(await run('Marksmanship Hunter', { iterations: 600, gear: { trinket1: 9910003 } })) + 0.01, 1.5);
      const white = (r) => act(r, 'Melee').avg_hit || act(r, 'Main Hand').avg_hit || act(r, 'Auto Attack').avg_hit;
      const bare = await run('Arms Warrior', { iterations: 400 }), armor = async (debuffs) => (await run('Arms Warrior', { debuffs, iterations: 1500 })).dps.avg;
      more('20 weapon damage', white(await run('Arms Warrior', { iterations: 400, gear: { trinket1: 9910002 } })), white(bare), 1.03);
      const none0 = await armor({}), ff = await armor({ minor_armor: 1 }), both = await armor({ minor_armor: 1, curse_recklessness: 1 }); more('Faerie Fire', ff, none0, 1.01); is('Curse of Recklessness on top of Faerie Fire', both / ff, 1, 0.015);
      const pen = async (gear) => (await run('Shadow Priest', { iterations: 1500, gear })).dps.avg; more('20 spell penetration', await pen({ trinket1: 9910001 }), await pen({ trinket1: 0 }), 1.01);
      const crit = (r, name) => act(r, name).crits_per_sim; if (!crit(await run('Retribution Paladin', { iterations: 300 }), 'Consecration')) problems.push('Consecration never crits');
      const channel = async (gear) => { const a = act(await run('Shadow Priest', { iterations: 400, duration: 30, gear }), 'Mind Flay'); return a.hits_per_sim; }; is('Mind Flay ticks with 30% more haste', await channel({ trinket1: 9910004 }) / await channel({ trinket1: 0 }), 1, 0.25);
      const wolves = async (gear) => (await run('Beast Mastery Hunter', { iterations: 300, gear })).actions.filter(a => /Pet|Wolf|Cat|Claw|Bite/.test(a.name) && !/Raptor/.test(a.name)).reduce((n, a) => n + a.damage_per_sim, 0); is("the pet's damage with 30% haste on the Hunter's gear (its swings are faster, its Claws are not: EV-0302)", await wolves({ trinket1: 9910004 }) / await wolves({ trinket1: 0 }), 1.24, 0.06);
      const mana = async (id) => (await run('Balance Druid', { duration: 180, iterations: 200, gear: { trinket1: id } })).dps.avg; more('Mindtap Talisman', await mana(18371), await mana(0), 1.02);
      if (!act(await run('Frost Mage', { gear: { trinket1: 13353 } }), 'Summoned Skeleton').hits_per_sim) problems.push('Book of the Dead summons nothing');
      const fire2 = async (Spi) => (await run('Fire Mage', { rotation: 'fire_arcane_charge', duration: 180, iterations: 400, bonusStats: { Spi }, gear: {head:280455,neck:278495,shoulders:278946,back:278270,chest:14152,wrist:279047,hands:278971,waist:18405,legs:278389,feet:280452,ring1:278981,ring2:278395,trinket1:272438,trinket2:278304,mainhand:278229,relic:278226} })).dps.avg; more('20 Spirit on a Fire Mage short of mana', await fire2(20), await fire2(0), 1.01);
      const boots = async (feet) => (await run('Destruction Warlock', { duration: 180, iterations: 1500, gear: { feet } })).dps.avg; more('Blackthorne Boots: 6% crit on a target below a quarter of its health', await boots(278501), await boots(9910005), 1.004);
      const hunts = { characterClass: 'hunter', spec: 'marksmanship', race: 'orc' }, ranged = catalog.relic.filter(i => i.itemClass === 2 && i.reqLvl === 60 && i.dps), offered = ranged.filter(i => i.subclass === 16 && lab.scoreItem(i, 'relic', hunts) > 0);
      // Crit that counts for one kind of attack only, in the score and in the fight; and what procs, wands and mana are worth at 60
      const worth = (id, slot, characterClass, spec, race, change) => lab.scoreItem({ ...Object.values(catalog).flat().find(i => i.id === id), ...change }, slot, { characterClass, spec, race }), per = (cls, spec, race, stat) => lab.scoreItem({ id: -1, slot: 'trinket', invType: 12, itemClass: 4, summary: '', reqLvl: 1, parsedStats: { [stat]: 100 } }, 'trinket1', { characterClass: cls, spec, race }) / 100;
      const inAP = (id, slot, cls, spec, race, stat = 'AP') => (worth(id, slot, cls, spec, race) - worth(id, slot, cls, spec, race, { id: -1, effects: null })) / per(cls, spec, race, stat);
      more("Blackhand's Breadth (physical crit) for a Warrior", worth(13965, 'trinket1', 'warrior', 'fury', 'orc'), 10 * per('warrior', 'fury', 'orc', 'AP'), 1); more('a crit trinket of the wrong kind for a Mage', 8 * per('mage', 'fire', 'gnome', 'SP'), worth(13965, 'trinket1', 'mage', 'fire', 'gnome'), 1);
      more('a spell crit trinket for a Warrior', 5 * per('warrior', 'fury', 'orc', 'AP'), worth(13968, 'trinket1', 'warrior', 'fury', 'orc'), 1);
      is("Brain Hacker's proc in attack power", inAP(1263, 'mainhand', 'warrior', 'arms', 'orc'), 17, 12); is("Ironfoe's proc in attack power", inAP(11684, 'mainhand', 'warrior', 'fury', 'orc'), 62, 15);
      for (const [cls, spec, race] of [['warlock', 'demonology', 'gnome'], ['priest', 'shadow', 'undead'], ['warlock', 'destruction', 'gnome']]) { const wand = catalog.relic.find(i => i.subclass === 19 && i.reqLvl >= 55 && i.dps > 50), at = (dps) => lab.scoreItem({ ...wand, id: -1, effects: null, parsedStats: { SP: 10 }, dps }, 'relic', { characterClass: cls, spec, race }); is(`${spec}: a wand's 50 damage per second in spell power`, (at(60) - at(10)) / per(cls, spec, race, 'SP'), 0, 6); }
      is('Destruction: 100 Intellect in spell power', 100 * per('warlock', 'destruction', 'gnome', 'Int') / per('warlock', 'destruction', 'gnome', 'SP'), 35, 15);
      const critOf = async (name, id) => (await run(name, { iterations: 2, gear: { trinket1: id } })).stats; const cm = await critOf('Fire Mage', 13965), c0 = await critOf('Fire Mage', 0), cw = await critOf('Fury Warrior', 13968), w0 = await critOf('Fury Warrior', 0);
      is("a Mage's spell crit with Blackhand's Breadth", cm.spellCritPct - c0.spellCritPct, 0, 0.05); is("a Warrior's melee crit with Eye of the Beast", cw.critPct - w0.critPct, 0, 0.05);
      if (catalog.legs.find(i => i.id === 278611).parsedStats.Crit !== 1) problems.push('Legguards of Bitter Cold lack their 1% crit');
      if (offered.length) problems.push(`a Hunter is offered thrown weapons, which Auto Shot cannot use: ${offered.slice(0, 3).map(i => i.name)}`); if (!ranged.some(i => i.subclass === 2 && lab.scoreItem(i, 'relic', hunts) > 0)) problems.push('a Hunter is offered no bow');
      none(problems, 'rules');
    }],
    ['item effects score what they are worth in wowsims, from level 12 to 60', async () => {
      const ref = json('tests/upstream_item_effects.json'), chars = {}, problems = [], byId = Object.fromEntries(Object.values(engine.catalog).flat().map(i => [i.id, i])); let sum = 0, n = 0;
      for (const c of [...json('tests/upstream_levels.json'), ...json('tests/upstream_roles.json').healers]) chars[c.name] = c;
      const open = { raceMask: null, factionRestriction: null, armorType: '', obtainSources: null, craftedProfession: null, requiredProfessionName: null, sourceLabel: '', reqLvl: 1, itemReqLvl: 1, classAllowlist: null };
      const effect = (id, slot, c, stat) => { const it = { ...byId[id], ...open }, relic = it.invType === 28, one = engine.scoreItem({ id: -1, slot: 'trinket', invType: 12, itemClass: 4, summary: '', reqLvl: 1, parsedStats: { [stat]: 100 } }, 'trinket1', c) / 100;
        return (engine.scoreItem(it, slot, c) - (relic ? 0 : engine.scoreItem({ ...it, id: -1, effects: null }, slot, c))) / one; };
      for (const who in ref.levels) { const [name, level] = who.split('|'), c = { ...chars[name], level: Number(level) }, caster = ['mage', 'warlock', 'priest'].includes(c.characterClass) || /Balance|Elemental/.test(name);
        for (const [id, slot, want] of ref.levels[who]) { if (byId[id].invType === 28) continue; const gap = (effect(id, slot, c, caster ? 'SP' : c.characterClass === 'hunter' ? 'RAP' : 'AP') - want) * ref.unit[who]; sum += Math.abs(gap); n++;
          if (Math.abs(gap) > 3.5) problems.push(`${byId[id].name} for ${who}: ${gap.toFixed(1)}% of DPS from what wowsims measures`); } }
      // A proc of fixed damage is worth fewer points at 60 than where the item drops: Dragon's Call 182 attack power at 52, 81 at 60
      for (const name in ref.at60) { const c = { ...json('tests/upstream_level60.json').cases.find(c => c.name === name), level: 60 }, caster = ['mage', 'warlock', 'priest'].includes(c.characterClass) || /Balance|Elemental/.test(name);
        for (const [id, slot, want, unit] of ref.at60[name]) { if (byId[id].invType === 28) continue; const gap = (effect(id, slot, c, caster ? 'SP' : c.characterClass === 'hunter' ? 'RAP' : 'AP') - want) * unit; if (Math.abs(gap) > 1.5) problems.push(`${byId[id].name} for ${name} at 60: ${gap.toFixed(1)}% of DPS from what wowsims measures`); } }
      if (sum / n > 0.6) problems.push(`the average effect is ${(sum / n).toFixed(2)}% of DPS off`);
      for (const name in ref.healers) for (const [id, slot, want] of ref.healers[name]) { if (byId[id].invType === 28) continue; const got = effect(id, slot, { ...chars[name], level: 60 }, 'Healing'); if (Math.abs(got - want) > 8) problems.push(`${byId[id].name} for ${name}: ${got.toFixed(0)} healing power, wowsims ${want}`); }
      // Tanks: armor and dodge from effects count, and less threat costs
      for (const [id, slot, name, cls, spec, sign] of [[13243, 'offhand', 'Protection Warrior', 'warrior', 'protection', 1], [19287, 'trinket1', 'Bear', 'druid', 'feral_tank', 1], [278299, 'chest', 'Protection Warrior', 'warrior', 'protection', -1]]) {
        const got = effect(id, slot, { characterClass: cls, spec, race: 'human', level: 60 }, 'AP'); if (!(got * sign > 15)) problems.push(`${byId[id].name} for ${name}: the effect scores ${got.toFixed(0)} attack power`); }
      const robe = async (chest) => (await best({ ...rotation('warrior', 'protection', 60), tank_role: 'main_tank', gear: { chest }, iterations: 2 })); const veil = await robe(278299), bare = await robe(0);
      const perDamage = (r) => r.tank.tps / r.dps.avg; if (!(Math.abs(perDamage(veil) / perDamage(bare) - 0.96) < 0.015)) problems.push(`Robe of Veiled Stars: ${(100 * perDamage(veil) / perDamage(bare)).toFixed(1)}% of the threat, expected 96%`);
      const legs = async (id) => (await best({ ...rotation('mage', 'fire', 60), gear: { legs: id }, iterations: 2 })).stats; const plus = await legs(278970); if (plus.healing !== 88) problems.push(`Legwraps of Gathering Flame give ${plus.healing} healing to someone who stands still, expected 88`);
      none(problems, 'item effects');
    }],
    ['effects wowsims leaves out: procs, bleeds and summons deal damage here and score what that is worth', async () => {
      // An item against a copy without its effect in this simulator, in attack power of the same fight, next to what the score gives it
      const list = json('tests/upstream_levels.json'), of = (name, level) => list.find(c => c.name === name && c.level === level), byId = Object.fromEntries(Object.values(engine.catalog).flat().map(i => [i.id, i])), problems = [];
      const cases = [['Glacial Stone', 5815, 'Arms Warrior', 32], ['Gutrender', 1986, 'Arms Warrior', 42], ['Darkblade', 260186, 'Retribution Paladin', 52], ['Vilerend Slicer', 11603, 'Fury Warrior', 52], ['Golem Fist', 282551, 'Combat Rogue', 42], ['The Jackhammer', 9423, 'Arms Warrior', 42]];
      const copy = (id) => ({ ...byId[id], id: id + 5000000, summary: '', effects: null }), ap = { ...catalog.neck[1], id: 9930100, armor: 0, dps: 0, summary: '', effects: null, reqLvl: 1, itemReqLvl: 1, parsedStats: { AP: 100 } }, bare = { ...ap, id: 9930101, parsedStats: {} };
      const lab = loadEngine([ap, bare, ...cases.map(c => copy(c[1]))]);
      for (const [name, id, who, level] of cases) {
        const c = of(who, level);
        const pool = lab.generateCandidateRotationsForLevel(c.characterClass, c.spec, level), rot = Object.keys(pool)[0];
        const dps = async (mainhand, neck) => (await lab.simulate({ ...base, characterClass: c.characterClass, characterRace: c.race, spec: c.spec, level, talents: c.talents, gear: { ...c.gear, mainhand, neck, ...(byId[id].is2H ? { offhand: 0 } : {}) }, duration: 120, iterations: 900, target_level_offset: 0, custom_rotation: pool[rot], rotation_preset: rot })).dps.avg;
        const plain = await dps(id + 5000000, 9930101), worth = (await dps(id, 9930101) - plain) / ((await dps(id + 5000000, 9930100) - plain) / 100);
        const per = engine.scoreItem({ ...ap, id: -1 }, 'neck', c) / 100, it = { ...byId[id], raceMask: null, factionRestriction: null, obtainSources: null, sourceLabel: '', armorType: '' }, score = (engine.scoreItem(it, 'mainhand', c) - engine.scoreItem({ ...it, id: -1, effects: null }, 'mainhand', c)) / per;
        if (!(worth > 8)) problems.push(`${name}: its effect is worth ${worth.toFixed(0)} attack power in the fight`);
        else if (!(score / worth > 0.55 && score / worth < 1.7)) problems.push(`${name}: scores ${score.toFixed(0)} attack power, the fight gives ${worth.toFixed(0)}`);
      }
      // Summons deal per use what real logs show, and score that over their cooldown: peasants 640, the whelp of Zarla's Snack Pouch 559
      const fury = json('tests/upstream_level60.json').cases.find(c => c.name === 'Fury Warrior'), pool = engine.generateCandidateRotationsForLevel('warrior', 'fury', 60), rot = Object.keys(pool)[0], ap_ = ap;
      for (const [name, id, action, low, high, want] of [['Barov Peasant Caller', 14022, 'Barov Peasants', 500, 800, 10], ["Zarla's Snack Pouch", 276744, 'Black Dragon Whelp', 480, 640, 3.5]]) {
        const r = await engine.simulate({ ...base, characterClass: 'warrior', characterRace: fury.race, spec: 'fury', level: 60, talents: fury.talents, gear: { ...fury.gear, trinket1: id }, duration: 60, iterations: 20, target_level_offset: 3, custom_rotation: pool[rot], rotation_preset: rot });
        const dealt = r.actions.find(x => x.name === action)?.damage_per_sim || 0; if (!(dealt > low && dealt < high)) problems.push(`${name}: ${dealt.toFixed(0)} damage a use, expected ${low} to ${high}`);
        const c = { characterClass: 'warrior', spec: 'fury', race: 'human', level: 60 }, it = { ...byId[id], raceMask: null, factionRestriction: null, obtainSources: null, sourceLabel: '' };
        const got = (engine.scoreItem(it, 'trinket1', c) - engine.scoreItem({ ...it, id: -1, effects: null }, 'trinket1', c)) / (engine.scoreItem({ ...ap_, id: -1 }, 'neck', c) / 100); if (Math.abs(got - want) > 2) problems.push(`${name} scores ${got.toFixed(0)} attack power, expected ${want}`);
      }
      none(problems, 'effects');
    }],
    ['levelling weights follow the level, weapon talents look at each hand, and Ragehammer also speeds up swings', async () => {
      const problems = [], byId = Object.fromEntries(Object.values(engine.catalog).flat().map(i => [i.id, i]));
      // Measured with the site's own rotations: Intellect is worth twice as much at 52 as at 32, not the same at every level
      const plain = (stats) => ({ id: -1, slot: 'trinket', invType: 12, itemClass: 4, summary: '', reqLvl: 1, parsedStats: stats });
      const worth = (cls, spec, level, stat) => { const c = { characterClass: cls, spec, race: cls === 'paladin' ? 'human' : 'orc', level }; return engine.scoreItem(plain({ [stat]: 100 }), 'trinket1', c) / engine.scoreItem(plain({ AP: 100 }), 'trinket1', c); };
      for (const [cls, spec] of [['shaman', 'enhancement'], ['paladin', 'retribution']]) { const low = worth(cls, spec, 24, 'Int'), high = worth(cls, spec, 52, 'Int'); if (!(high > 1.7 * low)) problems.push(`${spec}: Intellect scores ${low.toFixed(2)} at 24 and ${high.toFixed(2)} at 52`); }
      // Effects that had no score for some specs
      const effect = (id, slot, c) => { const it = { ...byId[id], raceMask: null, factionRestriction: null, obtainSources: null, sourceLabel: '', armorType: '' }; return (engine.scoreItem(it, slot, c) - engine.scoreItem({ ...it, id: -1, effects: null }, slot, c)) / (engine.scoreItem(plain({ AP: 100 }), 'trinket1', c) / 100); };
      for (const [id, cls, spec, level, low, high] of [[9449, 'druid', 'feral', 34, 20, 50], [9449, 'warrior', 'arms', 34, 40, 85], [10626, 'druid', 'feral', 52, 30, 55], [11803, 'druid', 'feral', 52, 25, 50], [10626, 'paladin', 'retribution', 52, 110, 170]]) {
        const got = effect(id, 'mainhand', { characterClass: cls, spec, race: cls === 'druid' ? 'tauren' : 'human', level }); if (!(got > low && got < high)) problems.push(`${byId[id].name} for ${spec}: the effect scores ${got.toFixed(0)} attack power`); }
      // Hack and Slash: an axe in the off hand still grants extra attacks beside a mace
      const list = json('tests/upstream_levels.json'), of = (name, level) => list.find(c => c.name === name && c.level === level);
      const run = (c, gear, extra = {}) => engine.simulate({ ...base, characterClass: c.characterClass, characterRace: c.race, spec: c.spec, level: c.level, talents: c.talents, gear: { ...c.gear, ...gear }, duration: 60, iterations: 400, target_level_offset: 0, no_poison: true, custom_rotation: c.same.steps.map(([spellId, condition]) => ({ spellId, condition, enabled: true })), rotation_preset: 'same', ...extra });
      const extraHits = (r) => r.actions.find(a => a.name === 'Extra Attack')?.hits_per_sim || 0, rogue = of('Combat Rogue', 42), sword = extraHits(await run(rogue, {})), mace = extraHits(await run(rogue, { mainhand: 272093 }));
      if (!(mace > 0.6 && mace < 0.75 * sword)) problems.push(`rogue with an off-hand axe: ${sword} extra attacks beside a sword, ${mace} beside a mace`);
      // Enrage: 102 attack power and 6% faster swings
      const arms = of('Arms Warrior', 52), swings = async (id) => (await run(arms, { mainhand: id, offhand: 0 }, { iterations: 1500, duration: 120 })).actions.find(a => a.name.startsWith('Melee'))?.casts_per_sim;
      const hammer = byId[10626], lab = loadEngine([{ ...hammer, slot: 'mainhand', id: 5010626, summary: '', effects: null }]);
      const bare = (await lab.simulate({ ...base, characterClass: 'warrior', characterRace: arms.race, spec: 'arms', level: 52, talents: arms.talents, gear: { ...arms.gear, mainhand: 5010626, offhand: 0 }, duration: 120, iterations: 1500, target_level_offset: 0, no_poison: true, custom_rotation: arms.same.steps.map(([spellId, condition]) => ({ spellId, condition, enabled: true })), rotation_preset: 'same' })).actions.find(a => a.name.startsWith('Melee'))?.casts_per_sim;
      const got = await swings(10626); if (!(got / bare > 1.01)) problems.push(`Ragehammer: ${got} swings, ${bare} without its effect`);
      none(problems, 'level weights and weapon effects');
    }],
    ['haste on gear counts: the items have it, pets take it, and Totem of the Maelstrom brings Maelstrom Weapon', async () => {
      const problems = [], byId = Object.fromEntries(Object.values(engine.catalog).flat().map(i => [i.id, i])), cases = json('tests/upstream_level60.json').cases;
      // Every item with haste in wowsims' database, in percent
      for (const [id, want] of Object.entries({ 278268: 2, 278657: 1, 278671: 2, 278941: 1, 278948: 1.1, 278968: 1, 278975: 1.5, 278978: 1.3, 278985: 1.8, 280205: 1, 280904: 1 })) if (byId[id].parsedStats.Haste !== want) problems.push(`${byId[id].name} has ${byId[id].parsedStats.Haste || 0}% haste, wowsims has ${want}%`);
      const play = async (name, extra) => { const c = cases.find(c => c.name === name), pool = engine.generateCandidateRotationsForLevel(c.characterClass, c.spec, 60), preset = Object.keys(pool)[0];
        return engine.simulate({ characterClass: c.characterClass, characterRace: c.race, spec: c.spec, level: 60, talents: c.talents, enchants: c.enchants, buffs: {}, debuffs: {}, misc_consumables: {}, imbue: 'None', duration: 180, iterations: 1500, seed: 3, target_level_offset: 3, custom_rotation: pool[preset], rotation_preset: preset, ...extra, gear: { ...c.gear, ...extra.gear } }); };
      const casts = (r, name) => r.actions.filter(a => a.name.startsWith(name)).reduce((n, a) => n + a.casts_per_sim, 0);
      for (const [name, action] of [['Beast Mastery Hunter', 'Pet (Melee)'], ['Demonology Warlock', 'Succubus (Melee)']]) {
        const [slow, fast] = await Promise.all([play(name, {}), play(name, { bonusStats: { Haste: 10 } })]), more = casts(fast, action) / casts(slow, action);
        if (!(more > 1.03)) problems.push(`${name}: 10% haste gives the pet ${((more - 1) * 100).toFixed(1)}% more attacks`);
      }
      const [none_, totem] = await Promise.all([play('Enhancement Shaman', { gear: { relic: 0 }, iterations: 6000 }), play('Enhancement Shaman', { gear: { relic: 272432 }, iterations: 6000 })]), bolts = casts(totem, 'Lightning Bolt') / casts(none_, 'Lightning Bolt');
      if (!(bolts > 1.01 && bolts < 1.05)) problems.push(`Totem of the Maelstrom gives ${((bolts - 1) * 100).toFixed(1)}% more Lightning Bolts, 2.4% in wowsims`);
      none(problems, 'haste');
    }],
    ["Rotmender's Raiment heals: five pieces add about 1.6 heals of 200 a minute, and the score says so", async () => {
      const problems = [], five = { chest: 286978, hands: 286979, waist: 286980, legs: 271207, feet: 271214 }, four = { ...five }; delete four.waist;
      for (const [characterClass, spec, race] of [['priest', 'holy', 'undead'], ['druid', 'restoration', 'tauren'], ['shaman', 'restoration', 'orc'], ['paladin', 'holy', 'human']]) {
        const pool = engine.generateCandidateRotationsForLevel(characterClass, spec, 22), preset = Object.keys(pool)[0];
        const hps = async (gear, bonusStats = {}) => (await engine.simulate({ characterClass, characterRace: race, spec, level: 22, talents: '', gear, bonusStats, enchants: {}, buffs: {}, debuffs: {}, misc_consumables: {}, imbue: 'None', duration: 60, iterations: 5, seed: 1, target_level_offset: 0, custom_rotation: pool[preset], rotation_preset: preset, fastMode: true })).healing.primary_hps;
        const base = await hps(four, { Sta: 6, Int: 6 }), points = (await hps(five) - base) / ((await hps(four, { Sta: 6, Int: 6, Healing: 30 }) - base) / 30);
        const who = { characterClass, spec, race, level: 22, gear: four }, belt = engine.catalog.waist.find(i => i.id === 286980), scored = engine.scoreWorn(belt, 'waist', who, engine.catalog) - engine.scoreItem(belt, 'waist', who);
        if (!(points > 11 && points < 22)) problems.push(`${characterClass}: the bonus heals like ${points.toFixed(1)} healing, expected about 17`);
        if (Math.abs(scored - 17) > 6) problems.push(`${characterClass}: the fifth piece scores ${scored.toFixed(1)} extra, expected 17`);
      }
      none(problems, 'Rotmender');
    }],
    ['gear scores and Auto-Build count bonuses for the place and the creatures, sets too, and nothing without them', async () => {
      const problems = [], item = (id) => Object.values(catalog).flat().find(i => i.id === id), who = { characterClass: 'shaman', spec: 'enhancement', race: 'tauren', level: 53 };
      const score = (id, slot, more = {}) => engine.scoreItem(item(id), slot, { ...who, ...more }), near = (what, a, b) => { if (Math.abs(a - b) > 0.2) problems.push(`${what}: ${a.toFixed(1)}, expected ${b.toFixed(1)}`); };
      near('Rune of the Guard Captain in a forest', score(19120, 'trinket1', { zone: 'forest' }) - score(19120, 'trinket1'), 28);
      near('the same in Ashenvale, a forest', score(19120, 'trinket1', { zone: '331' }) - score(19120, 'trinket1'), 28);
      near('the same in Tanaris, a desert', score(19120, 'trinket1', { zone: '440' }) - score(19120, 'trinket1'), 0);
      near('Beastslayer against beasts', score(11907, 'mainhand', { mob: 'beast' }) - score(11907, 'mainhand'), 36);
      near('Beastslayer against undead', score(11907, 'mainhand', { mob: 'undead' }) - score(11907, 'mainhand'), 0);
      // Auto-Build picks a trinket that only works against undead for those alone
      const small = { ...catalog, trinket: [19812, 19120].map(item) }, picks = (mob) => { const g = engine.buildSet({ characterClass: 'mage', spec: 'fire', race: 'gnome', level: 60, mob }, small, {}); return g.trinket1 === 19812 || g.trinket2 === 19812; };
      if (!picks('undead')) problems.push('Auto-Build does not pick Rune of the Dawn against undead');
      if (picks('beast')) problems.push('Auto-Build picks Rune of the Dawn against beasts');
      const data = engine.addonData();
      for (const [id, name, terrain] of [[2017, 'Stratholme', 'haunted'], [16805, 'The Undergrove', 'mountain'], [618, 'Winterspring', 'snow']]) if (data.zones[id]?.name !== name || !data.zones[id].areas.includes(terrain)) problems.push(`${name} is not listed as ${terrain}`);
      if (!data.setBonuses[2110]?.some(b => b.versus)) problems.push("The Spiritcaller's Rage misses its bonus against elementals in the addon");
      none(problems, 'conditions');
    }],
    ['below 60 too, weapon scores follow the weapon talents and speed: maces, daggers, fists, and a second mace', () => {
      const problems = [], byId = Object.fromEntries(Object.values(engine.catalog).flat().map(i => [i.id, i])), of = (name, level) => json('tests/upstream_levels.json').find(c => c.name === name && c.level === level);
      const weapon = (slot, subclass, speed, extra = {}) => ({ id: -1, slot, invType: 13, itemClass: 2, subclass, speed, dps: 35, dmgMin: 35 * speed * 0.8, dmgMax: 35 * speed * 1.2, summary: '', reqLvl: 1, parsedStats: {}, ...extra });
      const gap = (name, level, slot, a, b) => { const c = of(name, level); return engine.scoreItem(a, slot, c) - engine.scoreItem(b, slot, c); };
      // [who, level, slot, weapon, compared with, attack power measured in this simulator]
      const sword = weapon('mainhand', 7, 2.6), sword2 = weapon('mainhand', 8, 3.4, { is2H: true, invType: 17 }), off = weapon('offhand', 7, 1.8);
      for (const [name, level, slot, a, b, want] of [['Combat Rogue', 42, 'mainhand', weapon('mainhand', 4, 2.6), sword, 43], ['Combat Rogue', 52, 'offhand', weapon('offhand', 4, 1.8), off, 88], ['Combat Rogue', 52, 'mainhand', weapon('mainhand', 13, 2.6), sword, 29],
        ['Combat Rogue', 42, 'mainhand', weapon('mainhand', 15, 1.8), sword, -83], ['Combat Rogue', 52, 'mainhand', weapon('mainhand', 7, 1.8), sword, -79], ['Arms Warrior', 42, 'mainhand', weapon('mainhand', 5, 3.4, { is2H: true, invType: 17 }), sword2, -56],
        ['Arms Warrior', 52, 'mainhand', weapon('mainhand', 8, 2.4, { is2H: true, invType: 17 }), sword2, -107], ['Arms Warrior', 32, 'mainhand', weapon('mainhand', 8, 2.4, { is2H: true, invType: 17 }), sword2, -1]]) {
        const got = gap(name, level, slot, a, b); if (Math.abs(got - want) > 13) problems.push(`${name} ${level}, ${slot} of type ${a.subclass} and speed ${a.speed}: ${got.toFixed(0)} attack power, measured ${want}`); }
      // Beside a mace the armor is already ignored: a second mace is worse than a sword
      const c = of('Combat Rogue', 42), beside = (mainhand) => engine.scoreWorn(byId[281665], 'offhand', { ...c, gear: { ...c.gear, mainhand } }, engine.catalog) - engine.scoreItem(byId[281665], 'offhand', c), mace = beside(272093), blade = beside(869);
      if (!(mace < blade - 55 && mace > blade - 85)) problems.push(`an off-hand mace scores ${(mace - blade).toFixed(0)} differently beside a mace, measured -69`);
      none(problems, 'weapon scores');
    }],
    ['bears use their own weights, and a low heal rank keeps part of its healing power', async () => {
      const problems = [], bear = { characterClass: 'druid', spec: 'feral_tank', race: 'nightelf', level: 60 };
      const worth = (stat) => engine.scoreItem({ ...catalog.neck[1], id: 9930001, armor: 0, dps: 0, parsedStats: { [stat]: 100 } }, 'neck', bear);
      const wanted = JSON.parse(fs.readFileSync(new URL('upstream_roles.json', import.meta.url), 'utf8')).tanks.find(t => /Bear/.test(t.name)).weights;
      const ratio = worth('Sta') / worth('Str'); if (!(Math.abs(ratio / (wanted.Sta / wanted.Str) - 1) < 0.05)) problems.push(`Stamina is worth ${ratio.toFixed(2)} Strength to a bear, expected ${(wanted.Sta / wanted.Str).toFixed(2)}`);
      // Combat log of a level 60 druid (wowsims' note EV-0274): Regrowth rank 5 takes 0.651 of its healing power bonus
      const pool = engine.generateCandidateRotationsForLevel('druid', 'restoration', 60), name = Object.keys(pool)[0];
      const regrowth = async (Healing) => (await engine.simulate({ ...base, characterClass: 'druid', characterRace: 'nightelf', spec: 'restoration', level: 60, talents: '', gear: {}, buffs: {}, bonusStats: { Healing }, duration: 60, iterations: 1, custom_rotation: pool[name], rotation_preset: name, all_heals: true })).healing.ranks.find(h => h.name === 'Regrowth (Rank 5)').min_heal;
      const share = (await regrowth(1000) - await regrowth(0)) / 1000 / 0.286; if (!(Math.abs(share - 0.651) < 0.01)) problems.push(`Regrowth rank 5 keeps ${share.toFixed(3)} of its healing power, the combat log 0.651`);
      none(problems, 'weights and heal ranks');
    }],
    ['Auto-Build looks at the whole set: no wasted hit or mana, set bonuses, and tanks choose threat or survival', async () => {
      const problems = [], byId = Object.fromEntries(Object.values(engine.catalog).flat().map(i => [i.id, i]));
      const cases = JSON.parse(fs.readFileSync(new URL('upstream_level60.json', import.meta.url), 'utf8')).cases, named = (n) => cases.find(c => c.name === n);
      const raid = Object.fromEntries(['buff_wisdom', 'buff_intellect', 'buff_divine_spirit', 'buff_motw', 'buff_kings'].map(k => [k, 1]));
      const sum = (set, stat) => Object.values(set).reduce((n, id) => n + (byId[id]?.parsedStats[stat] || 0), 0);
      // The most hit that still helps, measured in wowsims with these talents. A little over is fine: items come in steps
      for (const [name, cap] of [['Arms Warrior', 8], ['Balance Druid', 13], ['Elemental Shaman', 12], ['Shadow Priest', 12], ['Fire Mage', 11], ['Beast Mastery Hunter', 8]]) {
        const hit = sum(engine.buildSet({ ...named(name), buffs: raid }), 'Hit');
        if (hit > cap + 1.6) problems.push(`${name}: ${hit.toFixed(1)}% hit on gear, more than ${cap}% does nothing`);
      }
      const shadow = named('Shadow Priest'), mana = (set) => sum(set, 'MP5') + 0.48 * sum(set, 'Int') + 0.4 * sum(set, 'Spi');
      const full = mana(engine.buildSet({ ...shadow, buffs: raid })), alone = mana(engine.buildSet(shadow));
      if (full > 125) problems.push(`Shadow Priest: ${full.toFixed(0)} mana per 5 sec from gear in a raid, about 97 is enough`);
      if (!(alone > full + 10)) problems.push(`Shadow Priest: without buffs the set should have more mana (${alone.toFixed(0)}, in a raid ${full.toFixed(0)})`);
      const stamina = (priority) => sum(engine.buildSet({ ...named('Feral Bear Druid'), priority }), 'Sta');
      const [threat, balanced, survival] = ['threat', 'balanced', 'survival'].map(stamina);
      if (!(threat < balanced && balanced < survival)) problems.push(`Bear stamina by priority: threat ${threat}, balanced ${balanced}, survival ${survival}`);
      const trinket = (name) => engine.scoreItem(byId[18371], 'trinket1', named(name));
      if (!(trinket('Shadow Priest') > 40)) problems.push(`Mindtap Talisman scores ${trinket('Shadow Priest')} for a Shadow Priest: its mana is not counted`);
      none(problems, 'sets');
    }],
    ['races: what each one adds, as in wowsims (8,000 fights each)', async () => {
      const problems = [], { items: worn, cases } = JSON.parse(read('tests/upstream_level60.json')), e = loadEngine(worn);
      // [spec, race, race it is compared with, enemy, percent more DPS in wowsims]
      const rows = [['Fury Warrior', 'undead', 'orc', 'none', 2.9], ['Fury Warrior', 'windshaper_skyborne', 'orc', 'elemental', 5.5], ['Fury Warrior', 'troll', 'orc', 'beast', 5.4], ['Fury Warrior', 'high_order_skyborne', 'human', 'none', -0.6],
        ['Fire Mage', 'gnome', 'human', 'none', 0.6], ['Fire Mage', 'high_order_skyborne', 'human', 'none', 7.5], ['Combat Rogue', 'undead', 'human', 'none', 2.4]];
      const memo = {}, dps = (name, race, mob_type) => (memo[name + race + mob_type] ||= (async () => {
        const c = cases.find(x => x.name === name), pool = e.generateCandidateRotationsForLevel(c.characterClass, c.spec, 60), run = async (custom_rotation, iterations) => (await e.simulate({ characterClass: c.characterClass, characterRace: race, spec: c.spec, level: 60, talents: c.talents, gear: c.gear, enchants: c.enchants, no_poison: true, buffs: name === 'Fire Mage' ? { buff_intellect: 1 } : {}, misc_consumables: {}, mob_type, duration: 180, iterations, seed: 7, target_level_offset: 3, custom_rotation, fastMode: true })).dps.avg;
        if (name === 'Fire Mage') return run(wowsimsFire(race), 1500);
        const tried = await Promise.all(Object.values(pool).map(async rot => [await run(rot, 60), rot])); return run(tried.sort((a, b) => b[0] - a[0])[0][1], 500);
      })());
      for (const [name, race, other, mob, want] of rows) { const got = (await dps(name, race, mob) / await dps(name, other, mob) - 1) * 100; if (!(Math.abs(got - want) < 1.7)) problems.push(`${name}, ${race} against ${other}, enemy ${mob}: ${got.toFixed(1)}%, wowsims ${want}%`); }
      const fire = await dps('Fire Mage', 'human', 'none'); if (!(Math.abs(fire / 485 - 1) < 0.03)) problems.push(`Fire Mage with the rotation of wowsims: ${fire} DPS, 485 there`);
      const [typeless, plain] = [await dps('Fury Warrior', 'orc', undefined), await dps('Fury Warrior', 'orc', 'none')]; if (Math.abs(typeless / plain - 1) > 0.001) problems.push(`an enemy without a type changes DPS: ${typeless}, ${plain}`);
      none(problems, 'races');
    }],
    ['mana from others: Innervate, Mana Tide and Mana Spring help healers and casters, by what they give in the game', async () => {
      const problems = [], sim = (c, spec, race, talents, party_buffs, misc = {}, duration = 180) => engine.simulate({ characterClass: c, characterRace: race, spec, level: 60, talents, gear: {}, enchants: {}, buffs: {}, debuffs: {}, party_buffs, misc_consumables: misc,
        bonusStats: { Healing: 500, SpellPower: 300, Spi: 150 }, duration, iterations: 60, seed: 7, target_level_offset: 3, custom_rotation: Object.values(engine.generateCandidateRotationsForLevel(c, spec, 60))[0], fastMode: true });
      const priest = (party, misc, duration) => sim('priest', 'holy', 'dwarf', '00500502103-33505003030121531', party, misc, duration);
      const none0 = await priest({}), mage0 = await sim('mage', 'fire', 'gnome', '', {});
      for (const id of ['innervate', 'mana_tide_ext', 'mana_spring_ext']) {
        const h = await priest({ [id]: true }), m = await sim('mage', 'fire', 'gnome', '', { [id]: true });
        if (!(h.healing.primary_hps > none0.healing.primary_hps * 1.01)) problems.push(`${id}: a priest heals ${h.healing.primary_hps}, without it ${none0.healing.primary_hps}`);
        if (!(m.dps.avg > mage0.dps.avg * 1.005)) problems.push(`${id}: a mage does ${m.dps.avg}, without it ${mage0.dps.avg}`);
      }
      // One totem restores 1452 mana in 5 minutes, less than one Major Mana Potion (1800 on average) or two
      const tide = (await priest({ mana_tide_ext: true })).healing.primary_hps, potion = (await priest({}, { major_mana_pot: true })).healing.primary_hps, short = [(await priest({}, { major_mana_pot: true }, 60)).healing.primary_hps, (await priest({}, {}, 60)).healing.primary_hps];
      if (!(tide < potion)) problems.push(`Mana Tide (${tide}) is worth more than two potions (${potion})`);
      if (!((potion - none0.healing.primary_hps) * 180 > (short[0] - short[1]) * 60 * 1.2)) problems.push('a second potion after two minutes adds nothing');
      none(problems, 'mana');
    }],
    ['healers cast the best mix of heals: within their time and mana, no better single heal, sizes as in a druid\'s combat log', async () => {
      const problems = [], healers = [['priest', 'holy', 'dwarf', '00500502103-33505003030121531'], ['priest', 'discipline', 'dwarf', '005005031330011531-335020030301'], ['paladin', 'holy', 'human', '55320015022101251-503020005001'],
        ['shaman', 'restoration', 'orc', '--5533523315513151'], ['druid', 'restoration', 'nightelf', '45302001--3553005103113051']];
      const heal = async ([c, spec, race, talents], extra = {}) => (await engine.simulate({ characterClass: c, characterRace: race, spec, level: 60, talents, gear: {}, enchants: {}, buffs: {}, debuffs: {}, misc_consumables: {}, bonusStats: { Healing: 500, Int: 100 },
        duration: 180, iterations: 1, seed: 7, target_level_offset: 3, custom_rotation: Object.values(engine.generateCandidateRotationsForLevel(c, spec, 60))[0], fastMode: true, all_heals: true, ...extra })).healing;
      for (const who of healers) {
        const at = `${who[1]} ${who[0]}`, h = await heal(who), best = Object.fromEntries(h.ranks.map(r => [r.name, r]));
        if (!h.mix?.length) { problems.push(`${at}: no mix`); continue; }
        const time = h.mix.reduce((n, m) => n + m.casts * best[m.name].interval, 0);
        if (time > 182) problems.push(`${at}: ${time.toFixed(0)} seconds of casting in a 180 second fight`);
        // Several heals when casting time is the limit. When mana is, one heal alone is right only if none heals more for its mana
        const short = await heal(who, { duration: 60, bonusStats: { Healing: 500, Int: 300, MP5: 40 } });
        if (short.mix.length < 2) problems.push(`${at}: only casts ${short.mix[0].name}`);
        if (h.mix.length < 2) {
          const left = { flash_of_light: 0.76, holy_light: 0.79, holy_shock: 0.83 }, perMana = (o) => o.mix_heal * (left[o.key] || 1) / o.net_cost, top = best[h.mix[0].name];
          for (const o of h.ranks) if (perMana(o) > perMana(top) * 1.001) problems.push(`${at}: only casts ${top.name}, but ${o.name} heals more for its mana`);
        }
        if (Math.abs(h.mix.reduce((n, m) => n + m.hps, 0) - h.primary_hps) > 0.5) problems.push(`${at}: the parts of the mix do not add up`);
        for (const more of [{ MP5: 40 }, { Healing: 100 }, { Crit: 5 }]) { const x = await heal(who, { bonusStats: { Healing: 500 + (more.Healing || 0), Int: 100, MP5: more.MP5 || 0, Crit: more.Crit || 0 } }); if (!(x.primary_hps > h.primary_hps)) problems.push(`${at}: ${JSON.stringify(more)} does not help`); }
        for (const level of [1, 10, 25, 40, 59]) { const x = await heal(who, { level, talents: '', target_level_offset: 0, bonusStats: {} }); if (!(x.primary_hps > 0) || x.group !== 'party') problems.push(`${at} at level ${level}: ${x.primary_hps} healing per second, ${x.group}`); }
      }
      // wowsims' note EV-0274: 20,000 heals of one druid with these talents; sizes without crits
      const druid = await heal(healers[4]), H = druid.total_healing_power;
      const logged = { 'Rejuvenation (Rank 10)': (161 + 0.2 * H) * 1.3915 * 5, 'Regrowth (Rank 9)': (1021 + 0.286 * H) * 1.1 + (142 + 0.071 * H) * 1.21 * 9, 'Regrowth (Rank 5)': (414.5 + 0.186 * H) * 1.1 + (52 + 0.0462 * H) * 1.21 * 9,
        'Wild Growth (Rank 3)': (97 + 0.066 * H) * 1.21 * 35, 'Swiftmend (Rank 1)': (142 + 0.071 * H) * 1.21 * 9, 'Healing Touch (Rank 10)': (1946.5 + H) * 1.1 };
      for (const name in logged) { const r = druid.ranks.find(x => x.name === name), got = r ? r.mix_heal / (1 + 0.5 * r.crit_pct / 100) : 0; if (!(Math.abs(got / logged[name] - 1) < 0.01)) problems.push(`${name}: ${got.toFixed(0)}, combat log ${logged[name].toFixed(0)}`); }
      if (druid.mix?.some(m => m.name === 'Rejuvenation (Rank 1)')) problems.push('the druid casts rank 1 Rejuvenation at level 60');
      // Oath of Light adds 600 to Holy Light, 350 to Flash of Light and 600 to Holy Shock at 60, on half of the heals, before talents
      const paladin = healers[2], sworn = await heal(paladin), unsworn = await heal([...paladin.slice(0, 3), '55320015022001251-503020005001']);
      if (!(sworn.primary_hps > 1.2 * unsworn.primary_hps)) problems.push(`Oath of Light: ${unsworn.primary_hps} to ${sworn.primary_hps} healing per second`);
      for (const [name, add] of [['Holy Light (Rank 8)', 300], ['Flash of Light (Rank 6)', 175], ['Flash of Light (Rank 4)', 122.5]]) {
        const [a, b] = [sworn, unsworn].map(h => h.ranks.find(r => r.name === name)?.mix_heal || 0), got = (a - b) / add;
        if (!(got > 1.1 && got < 1.3)) problems.push(`Oath of Light adds ${(a - b).toFixed(0)} to ${name}, not ${add} and talents`);
      }
      none(problems, 'healing');
    }],
    ['every buff, debuff, party buff and consumable changes something', async () => {
      const def = (n) => { const i = html.indexOf(`const ${n} = [`); return new Function('return ' + html.slice(html.indexOf('[', i), html.indexOf('\n    ];', i) + 6))(); };
      const left = [['party_buffs', def('WS_PARTY_BUFFS_DEF')], ['debuffs', def('WS_DEBUFFS_DEF')], ['misc_consumables', def('WS_MISC_CONS_DEF')], ['buffs', Object.values(engine.buffs).flat()]].flatMap(([group, list]) => list.map(x => [group, x.id]));
      const total = left.length;
      const people = [['warrior', 'protection', 'human', 'main_tank'], ['priest', 'holy', 'dwarf'], ['mage', 'fire', 'gnome'], ['druid', 'feral', 'nightelf'], ['hunter', 'marksmanship', 'dwarf'], ['paladin', 'retribution', 'human'], ['mage', 'frost', 'gnome'], ['warlock', 'affliction', 'undead'], ['shaman', 'elemental', 'orc']];
      for (const [characterClass, spec, characterRace, tank_role] of people) {
        const gear = engine.buildSet({ characterClass, spec, race: characterRace }), custom_rotation = Object.values(engine.generateCandidateRotationsForLevel(characterClass, spec, 60))[0];
        const run = async (group, id) => { const r = await engine.simulate({ ...base, characterClass, characterRace, spec, level: 60, talents: '', gear, debuffs: {}, party_buffs: {}, tank_role, target_level_offset: 3, duration: 120, iterations: 2, custom_rotation, ...(group ? { [group]: { [id]: group === 'buffs' ? 1 : true } } : {}) });
          return JSON.stringify([r.dps, r.healing?.primary_hps, r.tank, r.actions, r.stats], (k, v) => (/time_ms|elapsed|timestamp/i.test(k) ? undefined : v)); };
        const without = await run(), still = [];
        if (without !== await run()) throw new Error('the same fight gives two results, so nothing can be compared');
        for (const x of left) if (await run(...x) === without) still.push(x);
        left.length = 0; left.push(...still); if (!left.length) break;
      }
      none(left.map(x => x.join(': ')), 'switches that never change a result'); return `${total} switches`;
    }],
    ['party totems, Thorns and Power Infusion are worth what they are in wowsims', async () => {
      // Gains in wowsims/forever (commit 9cb908d), 4,000 fights each, for the reference characters of upstream_level60.json.
      // Its Thorns comes from a druid without spell power (18); in raid logs a hit does 30, so its gain is scaled to that
      const { items, cases } = JSON.parse(fs.readFileSync(new URL('upstream_level60.json', import.meta.url), 'utf8')), ref = loadEngine(items), problems = [];
      const T = [['Combat Rogue', 'windfury_totem_ext', 10.7, 2], ['Combat Rogue', 'flametongue_totem_ext', 4.0, 1.5], ['Feral Cat Druid', 'windfury_totem_ext', 6.8, 2], ['Retribution Paladin', 'windfury_totem_ext', 18.8, 3.5], ['Fury Warrior', 'flametongue_totem_ext', 3.5, 1.5],
        ['Fury Warrior', 'windfury_totem_ext', 18.3, 6], ['Protection Warrior', 'thorns', 1.3 * 30 / 18, 1], ['Frost Mage', 'power_infusion', 2.8, 1.5], ['Affliction Warlock', 'power_infusion', 1.5, 1.5], ['Marksmanship Hunter', 'windfury_totem_ext', 0, 0], ['Marksmanship Hunter', 'flametongue_totem_ext', 0, 0]];
      for (const [name, id, want, off] of T) {
        const c = cases.find(x => x.name === name), pool = ref.generateCandidateRotationsForLevel(c.characterClass, c.spec, 60);
        const run = async (rotation, extra) => (await ref.simulate({ ...base, characterClass: c.characterClass, characterRace: c.race, spec: c.spec, level: 60, talents: c.talents, gear: c.gear, enchants: c.enchants, no_poison: true, duration: 180, iterations: 400, seed: 7, target_level_offset: 3, custom_rotation: pool[rotation], rotation_preset: rotation, ...extra })).dps.avg;
        const [best] = (await Promise.all(Object.keys(pool).map(async n => [n, await run(n, { iterations: 30 })]))).sort((a, b) => b[1] - a[1])[0];
        const gain = 100 * (await run(best, { party_buffs: { [id]: true } }) / await run(best, {}) - 1);
        if (Math.abs(gain - want) > off + 1e-9) problems.push(`${name}, ${id}: ${gain.toFixed(1)}%, wowsims ${want}%`);
      }
      // Thorns misses like a spell of the tank: wowsims lands 51.8 of 56.8 on a boss under Thunder Clap, raid logs 6,270 of 6,709
      const c = cases.find(x => x.name === 'Protection Warrior'), thorns = async (level) => {
        const r = await ref.simulate({ ...base, characterClass: c.characterClass, characterRace: c.race, spec: c.spec, level, talents: level === 60 ? c.talents : '', gear: level === 60 ? c.gear : {}, enchants: level === 60 ? c.enchants : {}, party_buffs: { thorns: true }, debuffs: { as_reduction: true }, tank_role: 'main_tank', melee_only: true, target_level_offset: 3, duration: 180, iterations: 400, seed: 7, custom_rotation: Object.values(ref.generateCandidateRotationsForLevel(c.characterClass, c.spec, level))[0], fastMode: true });
        return r.actions.find(a => a.name === 'Thorns');
      };
      const at60 = await thorns(60), at40 = await thorns(40);
      if (Math.abs(at60.hits_per_sim / 51.8 - 1) > 0.05) problems.push(`Thorns lands ${at60.hits_per_sim} times, wowsims 51.8`);
      if (at60.avg_hit !== 30 || at40.avg_hit !== 12) problems.push(`Thorns hits for ${at60.avg_hit} at 60 and ${at40.avg_hit} at 40, not 30 and 12`);
      none(problems, 'party buffs');
    }],
    ['tanks take what they do in real logs: armor, stance, Righteous Fury and Devotion Aura', async () => {
      // 28 raid logs, December 2026: with armor / (armor + 400 + 85 x 63) taken out, melee hits land for 0.900 on Protection Warriors,
      // 0.880 on Protection Paladins with 3 points in Improved Righteous Fury and 1.000 on Bears (1,341 / 1,989 / 3,175 hits)
      const problems = [], trees = JSON.parse(fs.readFileSync(new URL('../talents_data.json', import.meta.url), 'utf8'));
      const run = (characterClass, spec, characterRace, level, talents, party_buffs, offset) => engine.simulate({ ...base, characterClass, characterRace, spec, level, talents, gear: {}, tank_role: 'main_tank', party_buffs, target_level_offset: offset, melee_only: true, duration: 60, iterations: 5, custom_rotation: [], fastMode: true });
      for (const [c, spec, race, talents, want] of [['warrior', 'protection', 'orc', '', 0.9], ['paladin', 'protection', 'human', '-00000000003', 0.88], ['druid', 'feral_tank', 'tauren', '', 1]]) {
        const t = (await run(c, spec, race, 60, talents, {}, 3)).tank, left = 100 - t.miss_pct - t.dodge_pct - t.parry_pct, blocked = Math.min(left, t.block_pct), crit = Math.min(left - blocked, 5), crush = Math.min(left - blocked - crit, 15);
        const share = t.max_hp / t.ehp / (1 - t.armor_dr_pct / 100) / ((left + crit + crush / 2) / 100);
        if (Math.abs(share - want) > 0.02) problems.push(`${c}: ${share.toFixed(3)} of a hit lands after armor, logs say ${want}`);
      }
      for (const [level, armor] of [[60, 735], [33, 390], [12, 160]]) {
        const [a, b] = [await run('warrior', 'protection', 'orc', level, '', {}, 0), await run('warrior', 'protection', 'orc', level, '', { devotion_aura: true }, 0)];
        if (b.tank.total_armor - a.tank.total_armor !== armor) problems.push(`Devotion Aura gives ${b.tank.total_armor - a.tank.total_armor} armor at ${level}, not ${armor}`);
      }
      const aura = async (offset, on) => (await run('paladin', 'protection', 'human', 60, '', { devotion_aura: on }, offset)).actions.some(x => /Retribution Aura/.test(x.name));
      if (!(await aura(0, false)) || await aura(0, true) || !(await aura(3, true))) problems.push('a Protection Paladin has the wrong aura');
      for (const [c, name, text] of [['hunter', 'Lone Wolf', '15%'], ['paladin', 'Improved Righteous Fury', '12%'], ['rogue', 'Aggression', '30%'], ['priest', 'Improved Mind Flay', '35%'], ['rogue', 'Dual Wield Specialization', '100%']])
        if (!trees[c].flatMap(t => t.talents).find(t => t.fancyName === name).rankDescriptions.at(-1).includes(text)) problems.push(`the text of ${name} does not say ${text}, which is what is simulated`);
      none(problems, 'tank damage');
    }],
    ['a Shaman\'s imbue and totems come from the rotation', async () => {
      const problems = [], c = json('tests/upstream_levels.json').find(x => x.name === 'Enhancement Shaman' && x.level === 32), ids = { 8232: 'WindfuryWeapon', 8024: 'FlametongueWeapon', 8033: 'FrostbrandWeapon', 8017: 'RockbiterWeapon' };
      const pool = engine.generateCandidateRotationsForLevel('shaman', 'enhancement', 32), own = Object.values(pool)[0], bare = own.filter(s => !ids[s.spellId]);
      const run = async (custom_rotation, extra = {}) => (await engine.simulate({ ...base, imbue: undefined, characterClass: 'shaman', characterRace: c.race, spec: c.spec, level: 32, talents: c.talents, gear: c.gear, duration: 60, iterations: 60, seed: 7, custom_rotation, ...extra })).dps.avg;
      const step = (spellId, prepull = 10) => ({ spellId, condition: 'on_cd', enabled: true, actionType: 'cast', prepull }), none32 = await run(bare);
      if (none32 !== await run(bare, { imbue: 'None' })) problems.push('without an imbue in the rotation the weapon still has one');
      for (const id in ids) {
        const got = await run([step(Number(id)), ...bare]), want = await run(bare, { imbue: ids[id] });
        if (got !== want || got <= none32) problems.push(`${ids[id]} in the rotation gives ${got}, as an option ${want}, without ${none32}`);
      }
      if (await run([step(8232, 5), step(8024, 9), ...bare]) !== await run([step(8232), ...bare])) problems.push('of two imbues the later one should count');
      for (const [spec, level, want] of [['enhancement', 60, 8232], ['enhancement', 25, 8024], ['enhancement', 5, 8017], ['tank', 60, 8017], ['elemental', 60, 8024], ['resto', 60, 8024]])
        for (const [name, steps] of Object.entries(engine.generateCandidateRotationsForLevel('shaman', spec, level))) {
          const got = steps.filter(s => ids[s.spellId]).map(s => s.spellId).join();
          if (got !== String(want)) problems.push(`${spec} ${level} ${name}: imbue ${got || 'missing'}, not ${want}`);
          for (const s of steps.filter(s => s.condition === 'totem_le_1s' && engine.getSpellDisplayInfo(s.spellId, level).isUnlocked)) if (!steps.some(x => x.spellId === s.spellId && x.prepull > 0)) problems.push(`${spec} ${level} ${name}: totem ${s.spellId} is not down before the pull`);
        }
      // wowsims gains 1.1 to 1.6% from these totems before the pull at levels 22 to 52
      const gain = 100 * (await run(own, { iterations: 600 }) / await run(own.filter(s => !s.prepull || ids[s.spellId]), { iterations: 600 }) - 1);
      if (!(gain > 0.3 && gain < 5)) problems.push(`totems before the pull change DPS by ${gain.toFixed(1)}%`);
      none(problems, 'imbue and totems');
    }],
    ['a Shaman tank holds threat and survives as in wowsims, and has weights for every level', async () => {
      // wowsims/forever (commit 9cb908d), 4,000 fights: Rockbiter Weapon, Spirit Weapons, Earth Shock, Lightning Shield, Searing Totem;
      // 903 damage taken a second with Stoneskin Totem
      const { items } = JSON.parse(fs.readFileSync(new URL('upstream_level60.json', import.meta.url), 'utf8')), ref = loadEngine(items), problems = [];
      const gear = {mainhand: 272683, offhand: 278658, head: 278273, neck: 278323, shoulders: 280956, back: 278550, chest: 280210, wrist: 278499, hands: 278924, waist: 279497, legs: 278958, feet: 278409, ring1: 278269, ring2: 275984, trinket1: 278208, trinket2: 278939, relic: 22395};
      const custom_rotation = ref.generateCandidateRotationsForLevel('shaman', 'tank', 60).tank_threat;
      const run = (extra = {}) => ref.simulate({ ...base, characterClass: 'shaman', characterRace: 'orc', spec: 'tank', level: 60, talents: '04-055233313551012251', gear, imbue: 'RockbiterWeapon', tank_role: 'main_tank', target_level_offset: 3, melee_only: true, duration: 180, iterations: 300, seed: 7, custom_rotation, rotation_preset: 'tank_threat', fastMode: true, ...extra });
      const r = await run(), near = (what, got, want, off) => { if (!(Math.abs(got / want - 1) <= off)) problems.push(`${what} ${got.toFixed(0)}, wowsims ${want}`); };
      near('threat per second', r.metrics.tps, 393.5, 0.05); near('damage taken', r.tank.dtps, 903, 0.02); near('health', r.tank.max_hp, 7390, 0.01); near('armor', r.tank.total_armor, 4812, 0.005);
      const picks = ref.buildSet({ characterClass: 'shaman', spec: 'tank', race: 'orc', level: 60, weapons: 'onehand_shield' }), better = await run({ gear: picks });
      if (better.metrics.tps < r.metrics.tps * 1.1) problems.push(`the recommended set makes ${better.metrics.tps.toFixed(0)} threat, not 10% more than the set of the old weights`);
      const who = { characterClass: 'shaman', spec: 'tank', race: 'orc', weapons: 'onehand_shield' }, low = ref.scoreItem({ parsedStats: { Dodge: 1 } }, 'neck', { ...who, level: 12 }), high = ref.scoreItem({ parsedStats: { Dodge: 1 } }, 'neck', { ...who, level: 60 });
      if (!(high > 3 * low && low > 0)) problems.push(`1% dodge scores ${low} at 12 and ${high} at 60`);
      none(problems, 'Shaman tank');
    }],
    ['raid bosses hurt with more than melee, Mindtap Talisman costs Intellect, Right Tusk needs a Demon', async () => {
      const problems = [], tank = { ...base, characterClass: 'druid', characterRace: 'nightelf', spec: 'feral_tank', level: 60, talents: '', tank_role: 'main_tank', target_level_offset: 3, iterations: 20 };
      const pool = engine.generateCandidateRotationsForLevel('druid', 'feral_tank', 60), name = Object.keys(pool)[0];
      const taken = async (extra) => (await engine.simulate({ ...tank, custom_rotation: pool[name], rotation_preset: name, ...extra })).tank.dtps;
      // Warcraft Logs: melee is 54% of what a main tank takes from the bosses of Hyjal Summit and Barrow Deeps, with 8,000 to 11,000 armor
      const armor = { Armor: 6000 }, share = await taken({ bonusStats: armor, melee_only: true }) / await taken({ bonusStats: armor });
      if (!(share > 0.45 && share < 0.65)) problems.push(`melee is ${(100 * share).toFixed(0)}% of a raid boss's damage, the logs say 54%`);
      const mage = async (trinket1, extra = {}) => { const p = engine.generateCandidateRotationsForLevel('mage', 'fire', 60), n = Object.keys(p)[0];
        return engine.simulate({ ...base, characterClass: 'mage', spec: 'fire', level: 60, talents: '', gear: trinket1 ? { trinket1 } : {}, duration: 180, iterations: 300, custom_rotation: p[n], rotation_preset: n, ...extra }); };
      const crits = (r) => { const all = r.actions.filter(a => a.name.startsWith('Fireball') || a.name.startsWith('Scorch')); return 100 * all.reduce((n, a) => n + a.crits_per_sim, 0) / all.reduce((n, a) => n + a.hits_per_sim, 0); };
      const lost = crits(await mage()) - crits(await mage(18371)); if (!(lost > 0.15)) problems.push(`Mindtap Talisman costs ${lost.toFixed(2)}% spell crit, expected about 0.5%`);
      const rogue = async (mob_type) => { const p = engine.generateCandidateRotationsForLevel('rogue', 'combat', 60), n = Object.keys(p)[0];
        return (await engine.simulate({ ...base, characterClass: 'rogue', spec: 'combat', level: 60, talents: '', gear: { mainhand: 19323, trinket1: 280573 }, mob_type, iterations: 60, custom_rotation: p[n], rotation_preset: n })).actions.some(a => a.name === 'Right Tusk of Umbrinoth'); };
      if (await rogue('none')) problems.push('Right Tusk of Umbrinoth procs against anything');
      if (!await rogue('demon')) problems.push('Right Tusk of Umbrinoth never procs against a Demon');
      none(problems, 'boss damage and trinkets');
    }],
    ['dungeon enemies hit as hard as in the logs, and a block stops no more than the hit', async () => {
      // Warcraft Logs, 108 groups of five: what a tank faces per second (46 at 12, 108 at 32) and the share that gets through
      // at 30 to 36: 57% on a bear, 45% on a warrior in the gear they had. A bare character is not that well armored, hence the wide limits.
      // 14 runs above 40, 593 pulls: 341 a second in Sunken Temple, about 600 in the level 60 dungeons, of which 171 to 175 got through to two
      // warriors
      const problems = [], tank = async (cls, spec, level, extra = {}) => { const p = engine.generateCandidateRotationsForLevel(cls, spec, level), n = Object.keys(p)[0], who = { characterClass: cls, spec, race: cls === 'druid' ? 'tauren' : 'orc', level };
        return (await engine.simulate({ ...base, ...who, characterRace: who.race, talents: '', gear: engine.buildSet(who), duration: 60, iterations: 60, target_level_offset: 2, tank_role: 'main_tank', custom_rotation: p[n], rotation_preset: n, ...extra })).tank; };
      const near = (what, got, low, high) => { if (!(got > low && got < high)) problems.push(`${what}: ${got}, expected ${low} to ${high}`); };
      near('damage a level 12 bear takes', (await tank('druid', 'bear', 12)).dtps, 24, 40);
      near('damage a level 32 bear takes', (await tank('druid', 'bear', 32)).dtps, 45, 72);
      near('damage a level 32 warrior takes', (await tank('warrior', 'protection', 32)).dtps, 32, 58);
      near('damage a level 60 bear takes in a dungeon', (await tank('druid', 'bear', 60)).dtps, 200, 310);
      near('damage a level 60 warrior takes in a dungeon', (await tank('warrior', 'protection', 60)).dtps, 150, 240);
      near('damage a level 53 warrior takes in Sunken Temple', (await tank('warrior', 'protection', 53)).dtps, 95, 170);
      const wall = await tank('warrior', 'protection', 57, { bonusStats: { BlockValue: 5000 } }), usual = await tank('warrior', 'protection', 57);
      if (!(wall.dtps > usual.dtps * 0.3)) problems.push(`5000 block value brings damage from ${usual.dtps} to ${wall.dtps}`);
      none(problems, 'dungeon damage numbers');
    }],
    ['walking: reach, the dead zone, Charge, pets that run in, and the cost of ten seconds away as in wowsims', async () => {
      const { items, cases } = json('tests/upstream_level60.json'), e = loadEngine(items), best = json('tests/expected_gear.json'), notes = [];
      const go = async (name, extra = {}, first = []) => {
        const c = cases.find(x => x.name === name), steps = name === 'Fire Mage' ? wowsimsFire(c.race) : e.generateCandidateRotationsForLevel(c.characterClass, c.spec, 60)[best[name].rotation];
        const r = await e.simulate({ ...base, buffs: name === 'Fire Mage' ? { buff_intellect: 1 } : {}, characterClass: c.characterClass, characterRace: c.race, spec: c.spec, level: 60, talents: c.talents, gear: c.gear, enchants: c.enchants, no_poison: true, duration: 180, iterations: 300, fastMode: false, seed: 7, target_level_offset: 3, custom_rotation: [...first, ...steps], rotation_preset: 'x', ...extra });
        return { dps: r.dps.avg, ...r.single_iter_trace.movement };
      };
      const cond = (metric, cmp, val) => ({ op: 'compare', metric, cmp, val }), move = (yards, ...clauses) => ({ actionType: 'move', enabled: true, yards, condTree: { op: 'all', clauses } });
      // Out at 60 s, back at 70 s. wowsims' share of the DPS that is left, 3,000 fights each
      for (const [name, stand, away, left] of [['Combat Rogue', 4, 20, 0.966], ['Enhancement Shaman', 4, 20, 0.963], ['Marksmanship Hunter', 12, 30, 0.993], ['Fire Mage', 20, 40, 0.993], ['Fury Warrior', 4, 20, 0.948]]) {
        const still = await go(name, { distance: stand }), trip = await go(name, { distance: stand }, [move(away, cond('time_passed', '>=', 60), cond('time_passed', '<', 68), cond('distance', '<=', stand)), move(stand, cond('time_passed', '>=', 70), cond('distance', '>=', away))]);
        must(Math.abs(trip.dps / still.dps - left) < 0.035, `${name} keeps ${(trip.dps / still.dps).toFixed(3)} of the DPS, ${left} in wowsims`);
        const w = trip.walks; must(w.length === 2 && w[0].from === stand && w[0].to === away && w[1].to === stand && Math.abs(w[0].end - w[0].start - Math.abs(away - stand) / 7) < 0.25, `${name} walked ${JSON.stringify(w)}`);
        notes.push(`${name} ${(trip.dps / still.dps).toFixed(2)}`);
      }
      const short = { iterations: 20 };
      must((await go('Marksmanship Hunter', { ...short, distance: 8 })).dps === 0, 'a hunter shoots from inside the dead zone');
      must((await go('Fire Mage', { ...short, distance: 45 })).dps === 0, 'a mage hits from 45 yards');
      const charge = (await go('Fury Warrior', { ...short, distance: 25 })).walks[0], run = (await go('Combat Rogue', { ...short, distance: 25 })).walks[0];
      must(charge.end < 1.05 && run.end > 2.7 && run.end < 3.1, `from 25 yards a warrior arrives after ${charge.end} s and a rogue after ${run.end} s`);
      const pet = (await go('Beast Mastery Hunter', { ...short, distance: 28 })).pet; must(pet && pet.walks[0].from === 28 && pet.walks[0].to === 4 && Math.abs(pet.walks[0].end - 3) < 0.01, `the pet walked ${JSON.stringify(pet)}`);
      const early = (await go('Combat Rogue', { ...short, distance: 25 }, [{ actionType: 'move', yards: 4, prepull: 3, enabled: true }])); must(early.from === -3 && early.walks[0].start === -3 && early.walks[0].end <= 0.01, `before the pull: ${JSON.stringify(early.walks)}`);
      return notes.join(', ');
    }],
    ['a hunter in melee: weaving and staying in deal what they do in wowsims, and a melee swing starts the Auto Shot over', async () => {
      const e = loadEngine(json('tests/upstream_level60.json').items), presets = e.ALL_CLASS_ROTATIONS.hunter, notes = [];
      const weave = { gear: { head: 252605, neck: 15411, shoulders: 272640, back: 13340, chest: 252483, wrist: 18375, hands: 15063, waist: 272397, legs: 15062, feet: 272496, ring1: 272408, ring2: 19325, trinket1: 22321, trinket2: 13965, mainhand: 12784, relic: 280020 },
        enchants: { head: 1508, neck: 904, back: 7667, chest: 1891, wrist: 7656, hands: 8206, legs: 1508, feet: 911, mainhand: 2646, relic: 664 } };
      const melee = { gear: { head: 252605, neck: 15411, shoulders: 18686, back: 13340, chest: 252483, wrist: 18375, hands: 15063, waist: 272397, legs: 15062, feet: 226881, ring1: 272408, ring2: 19325, trinket1: 22321, trinket2: 260205, mainhand: 1728, offhand: 18392, relic: 18323 },
        enchants: { head: 2543, neck: 904, back: 7667, chest: 1891, wrist: 7656, hands: 931, legs: 2543, feet: 911, mainhand: 1900, offhand: 2564, relic: 664 } };
      const go = (kit, talents, steps, extra = {}) => e.simulate({ ...base, ...kit, characterClass: 'hunter', characterRace: 'orc', spec: 'survival', level: 60, talents, buffs: {}, debuffs: { hunters_mark: true }, duration: 180, target_level_offset: 3, iterations: 300, custom_rotation: steps, distance: 12, ...extra });
      const own = (r) => r.dps.avg - r.actions.filter(a => a.name.startsWith('Pet')).reduce((n, a) => n + a.dps, 0), of = (r, name) => r.actions.find(a => a.name.startsWith(name)) || { hits_per_sim: 0, damage_per_sim: 0, casts_per_sim: 0 };
      const SV = '-00530501114-500230230050221051', MM = '502-0053552501520051-5', BM = '53200005001-005005-5002302300500221';
      // DPS without the pet, and the damage of one landed hit, 3,000 fights each (tools/reference/requests/hunter_*.json)
      for (const [name, kit, talents, steps, dps, hits] of [['Survival weaving', weave, SV, presets.weave_in_and_out, 319.7, { 'Auto Shot': 446, Melee: 341, 'Raptor Strike': 519, 'Mongoose Bite': 450, 'Wing Clip': 45.5 }],
        ['Marksmanship weaving', weave, MM, presets.weave_in_and_out, 232.9, { 'Raptor Strike': 378 }], ['two weapons', melee, BM, presets.stay_in_melee, 206.1, { Melee: 203, 'Off-Hand': 66, 'Mongoose Bite': 271, 'Strider Kick': 236 }]]) {
        const r = await go(kit, talents, steps), mine = own(r); must(Math.abs(mine / dps - 1) < 0.07, `${name}: ${mine.toFixed(0)} DPS, ${dps} in wowsims`);
        for (const [hit, want] of Object.entries(hits)) { const a = of(r, hit), one = a.damage_per_sim / a.hits_per_sim; must(Math.abs(one / want - 1) < 0.08, `${name}: ${hit} hits for ${one.toFixed(0)}, ${want} in wowsims`); }
        notes.push(`${name} ${(mine / dps).toFixed(2)}`);
      }
      const step = (spellId) => ({ spellId, condition: 'on_cd', enabled: true }), few = { iterations: 40 };
      const shots = async (steps, extra) => of(await go(weave, SV, steps, { ...few, ...extra }), 'Auto Shot').casts_per_sim, still = await shots([step(20900)]), weaving = await shots(presets.weave_in_and_out);
      must(weaving > still * 0.55 && weaving < still * 0.8, `${weaving} Auto Shots while weaving and ${still} standing still`);
      const far = await go(weave, SV, [step(14266), step(14271), step(14268), step(20900)], few); must(!of(far, 'Raptor').casts_per_sim && !of(far, 'Melee').casts_per_sim, 'a hunter swings from 12 yards');
      const closed = await go(weave, MM, [step(14271)], { ...few, distance: 4 }); must(!of(closed, 'Mongoose').casts_per_sim, 'Mongoose Bite works without Expose Prey');
      const hawk = own(await go(melee, BM, [step(14268)], { iterations: 150, distance: 4 })), beast = own(await go(melee, BM, [step(1299447), step(14268)], { iterations: 150, distance: 4 })); must(beast > hawk * 1.05, `Aspect of the Beast: ${beast.toFixed(0)} DPS in melee, ${hawk.toFixed(0)} with the Hawk`);
      return notes.join(', ');
    }],
    ['Blink, Charge, Intercept and Feral Charge move you, and a walk can stop when its condition ends', async () => {
      const step = (spellId, condTree) => ({ spellId, condition: 'on_cd', enabled: true, ...(condTree ? { condTree } : {}) }), cond = (metric, cmp, val) => ({ op: 'compare', metric, cmp, val }), walk = (yards, condTree, recheck) => ({ spellId: 0, actionType: 'move', enabled: true, yards, condTree, recheck });
      const go = async (characterClass, spec, talents, steps, distance, level = 60) => { const r = await engine.simulate({ ...base, characterClass, characterRace: { druid: 'tauren', mage: 'undead' }[characterClass] || 'orc', spec, level, talents, buffs: {}, duration: 40, iterations: 10, fastMode: false, custom_rotation: steps, distance }); return { ...r.single_iter_trace.movement, casts: r.single_iter_trace.events.filter(x => x.isCast) }; };
      const when = (r, name) => r.casts.filter(x => x.name.startsWith(name)).map(x => x.t), pull = (at) => ({ op: 'all', clauses: [cond('time_passed', '>=', at), cond('time_passed', '<', at + 0.6)] }), [tree, at] = engine.TALENT_EFFECTS.druid.feralCharge.at, feral = [0, 1, 2].map(n => n === tree ? '0'.repeat(at) + '1' : '').join('-');
      const blink = await go('mage', 'frost', '--', [step(1953, cond('distance', '>', 24)), step(10181)], 30); must(blink.walks[0].to === 10 && Math.abs(blink.walks[0].end - 1) < 0.01, `Blink from 30 yards: ${JSON.stringify(blink.walks)}`);
      const war = await go('warrior', 'arms', '--', [step(11578), step(20617), walk(20, pull(12))], 20), ch = when(war, 'Charge'), ic = when(war, 'Intercept'); must(ch.length === 1 && ch[0] === 0 && war.walks[0].to === 4.5 && war.walks[0].end < 0.8, `Charge: ${JSON.stringify(war.walks[0])}`); must(ic.length && ic[0] >= 12, `Intercept at ${ic}, before the target was 8 yards away`);
      const bear = await go('druid', 'feral_tank', feral, [step(16979), walk(20, pull(20)), walk(4)], 20), cat = await go('druid', 'feral', feral, [step(414924), walk(4)], 20), none = await go('druid', 'feral_tank', '1--', [step(16979), walk(4)], 20);
      must(when(bear, 'Feral Charge').length === 2 && bear.walks[0].end < 0.9, `a bear charged at ${when(bear, 'Feral Charge')}`); must(cat.walks[0].end < 0.3 && cat.walks[0].to === 0, `the cat's leap: ${JSON.stringify(cat.walks[0])}`); must(!when(none, 'Feral Charge').length, 'Feral Charge works without the talent');
      const early = cond('time_passed', '<', 1), whole = await go('mage', 'frost', '--', [walk(5, early), step(10181)], 30), part = await go('mage', 'frost', '--', [walk(5, early, true), step(10181)], 30);
      must(whole.walks[0].to === 5, `without the option the walk ended at ${whole.walks[0].to} yards`); must(part.walks[0].to > 19 && part.walks[0].to < 24 && part.walks[0].end < 1.4, `the walk did not stop: ${JSON.stringify(part.walks[0])}`);
      return `blinked to ${blink.walks[0].to} yards, stopped at ${part.walks[0].to.toFixed(1)}`;
    }],
    ['moving stops casts, channels and auto shots, and costs what it does in wowsims', async () => {
      // 14 yards every 10 seconds, 180 s, level 60 reference characters. wowsims' share of the DPS that is left, 2,000 fights each
      const { items, cases } = json('tests/upstream_level60.json'), e = loadEngine(items), notes = [];
      for (const [name, rotationName, left] of [['Beast Mastery Hunter', null, 0.936], ['Elemental Shaman', null, 0.960], ['Frost Mage', null, 0.993], ['Fury Warrior', null, 1.0], ['Feral Cat Druid', null, 1.0], ['Shadow Priest', 'channel', null]]) {
        const c = cases.find(x => x.name === name), pool = e.generateCandidateRotationsForLevel(c.characterClass, c.spec, 60);
        const run = (key, steps, extra) => e.simulate({ ...base, characterClass: c.characterClass, characterRace: c.race, spec: c.spec, level: 60, talents: c.talents, gear: c.gear, enchants: c.enchants, duration: 180, target_level_offset: 3, custom_rotation: steps, rotation_preset: key, ...extra });
        if (rotationName === 'channel') { // Always on the move: no Mind Flay after the first one
          const flay = [{ spellId: 18807, condition: 'continuous', enabled: true }], r = await run('mind', flay, { iterations: 20, movement_interval: 5, movement_yards: 40 });
          const casts = r.actions.find(a => a.name.startsWith('Mind Flay')).casts_per_sim; must(casts <= 3, `Mind Flay was channelled ${casts} times while running all the time`); continue;
        }
        let best = [0]; for (const key in pool) { const d = (await run(key, pool[key], { iterations: 40 })).dps.avg; if (d > best[0]) best = [d, key]; }
        const still = (await run(best[1], pool[best[1]], { iterations: 400 })).dps.avg, moving = (await run(best[1], pool[best[1]], { iterations: 400, movement_interval: 10, movement_yards: 14 })).dps.avg;
        must(Math.abs(moving / still - left) < 0.045, `${name} keeps ${(moving / still).toFixed(3)} of the DPS while moving, ${left} in wowsims`);
        notes.push(`${name} ${(moving / still).toFixed(2)}`);
      }
      const heals = async (extra) => (await engine.simulate({ ...base, characterClass: 'priest', spec: 'holy', level: 60, talents: '', duration: 20, ...extra })).healing;
      const a = await heals({}), b = await heals({ movement_interval: 5, movement_yards: 20 }); // Short enough that time is the limit, not mana
      const total = (h) => (h.mix || []).reduce((n, o) => n + (o.hps || 0), 0);
      must(total(b) < total(a) * 0.98, `a healer who runs half the time heals ${total(b).toFixed(0)}, standing ${total(a).toFixed(0)}`);
      return notes.join(', ');
    }],
    ['rotation: casts before the pull, waits, sequences and every condition do what they say', async () => {
      const mage = (steps, extra = {}) => engine.simulate({ ...base, characterClass: 'mage', spec: 'fire', level: 60, talents: '', duration: 60, iterations: 60, custom_rotation: steps, rotation_preset: 'test', ...extra });
      const casts = (r, name) => r.actions.filter(a => a.name.startsWith(name)).reduce((n, a) => n + a.casts_per_sim, 0);
      const step = (spellId, extra = {}) => ({ spellId, condition: 'on_cd', enabled: true, ...extra }), when = (condTree) => ({ condTree });
      const PYRO = 10199, FIREBALL = 10151, SCORCH = 2948, BLAST = 2136, short = { duration: 20 };
      const plain = await mage([step(FIREBALL)], short), early = await mage([step(PYRO, { prepull: 6 }), step(FIREBALL)], short);
      must(casts(early, 'Pyroblast') === 1, `one Pyroblast before the pull was cast ${casts(early, 'Pyroblast')} times`);
      must(casts(early, 'Fireball') === casts(plain, 'Fireball'), `a cast finished before the pull cost time: ${casts(early, 'Fireball')} Fireballs, ${casts(plain, 'Fireball')} without`);
      const blast = await mage([step(BLAST, { prepull: 6 }), step(BLAST)], { duration: 11 }), cold = await mage([step(BLAST)], { duration: 11 });
      must(casts(blast, 'Fire Blast') === casts(cold, 'Fire Blast') + 1, 'a cooldown started before the pull is not ready earlier');
      const half = casts(await mage([step(BLAST), { actionType: 'wait', wait: 60, enabled: true }, step(FIREBALL)]), 'Fireball');
      must(half === 0, `cast ${half} Fireballs while told to wait`);
      const seq = await mage([{ actionType: 'sequence', spells: [SCORCH, SCORCH, FIREBALL], enabled: true }]);
      must(Math.abs(casts(seq, 'Scorch') / casts(seq, 'Fireball') - 2) < 0.4, `Scorch, Scorch, Fireball became ${casts(seq, 'Scorch')} and ${casts(seq, 'Fireball')}`);
      // Each condition splits a 60 second fight: Scorch while it holds, otherwise Fireball
      const share = async (tree, extra) => { const r = await mage([step(SCORCH, when(tree)), step(FIREBALL), ...(extra?.also || [])], extra); return [casts(r, 'Scorch'), casts(r, 'Fireball')]; };
      const cmp = (metric, c, val, more = {}) => ({ op: 'compare', metric, cmp: c, val, ...more }), problems = [];
      for (const [name, tree, extra] of [['fight time passed', cmp('time_passed', '<', 30)], ['fight remaining %', cmp('time_remaining_pct', '<', 50)], ['target below 20%', { op: 'execute_phase' }], ['mana', cmp('mana', '>', 700)],
        ['moving', { op: 'not', clauses: [{ op: 'is_moving' }] }, { movement_interval: 9, movement_yards: 30, also: [step(BLAST)] }]]) {
        const [a, b] = await share(tree, extra); if (name === 'moving' ? !(a > 0) : !(a > 0 && b > 0)) problems.push(`${name}: ${a} Scorch, ${b} Fireball`);
      }
      const rest = await mage([step(BLAST), step(SCORCH, when({ op: 'spell_ready', spellId: BLAST })), step(FIREBALL)]); if (casts(rest, 'Scorch') > 0) problems.push('Fire Blast counts as ready while on cooldown');
      const soon = await mage([step(BLAST), step(SCORCH, when(cmp('cooldown', '<=', 3, { spellId: BLAST }))), step(FIREBALL)]); if (!(casts(soon, 'Scorch') > 0 && casts(soon, 'Fireball') > 0)) problems.push('cooldown left');
      const dot = await mage([step(PYRO, when(cmp('dot_left', '<=', 0, { spellId: PYRO }))), step(FIREBALL)]); if (!(casts(dot, 'Pyroblast') > 1 && casts(dot, 'Fireball') > 0)) problems.push(`DoT time left: ${casts(dot, 'Pyroblast')} Pyroblasts`);
      const cls = { characterClass: 'rogue', spec: 'combat' }, SINISTER = 11294, SLICE = 6774;
      const rogue = async (tree) => { const r = await mage([step(SLICE, when(tree)), step(SINISTER)], cls); return casts(r, 'Slice and Dice'); };
      const renew = await rogue({ op: 'all', clauses: [cmp('aura_left', '<=', 2, { aura: 'Slice and Dice' }), cmp('combo_points', '>=', 1)] }), always = await rogue(cmp('combo_points', '>=', 1));
      if (!(renew > 0 && renew < always)) problems.push(`aura time left: ${renew} Slice and Dice, always ${always}`);
      const pooled = casts(await mage([step(SINISTER, when(cmp('energy', '>=', 200)))], cls), 'Sinister Strike'); if (pooled) problems.push('energy');
      none(problems, 'conditions without effect');
    }],
    ['several enemies: area spells hit each of them as hard and as often as in wowsims, adds come and go', async () => {
      const { items, cases } = json('tests/upstream_level60.json'), lab = loadEngine(items), problems = [];
      const run = (name, steps, extra = {}) => { const c = cases.find(x => x.name === name); return lab.simulate({ characterClass: c.characterClass, characterRace: c.race, spec: c.spec, level: 60, talents: c.talents, gear: c.gear, enchants: c.enchants, no_poison: true, buffs: {}, misc_consumables: {}, imbue: 'None',
        duration: 60, iterations: 150, seed: 3, target_level_offset: 3, rotation_preset: 'x', custom_rotation: steps.map(s => ({ condition: 'on_cd', enabled: true, actionType: 'cast', ...(typeof s === 'number' ? { spellId: s } : s) })), ...extra }); };
      const part = (r, name) => { const a = r.actions.find(x => x.name.startsWith(name)) || { damage_per_sim: 0, casts_per_sim: 0, hits_per_sim: 0 }; return { dmg: a.damage_per_sim, casts: a.casts_per_sim, hits: a.hits_per_sim }; };
      // Average hit on four boss-level enemies in wowsims (the Frost Mage with Ice Barrier up), how many it reaches, and whether the cast itself counts as a hit here
      for (const [who, id, name, size, reach, ground] of [['Elemental Shaman', 421, 'Chain Lightning', 920, 3], ['Arcane Mage', 10202, 'Arcane Explosion', 416, 4], ['Frost Mage', 120, 'Cone of Cold', 913, 4], ['Frost Mage', 10187, 'Blizzard', 239, 4, 1], ['Destruction Warlock', 11678, 'Rain of Fire', 329, 4, 1],
        ['Destruction Warlock', 11684, 'Hellfire', 252, 4, 1], ['Balance Druid', 17402, 'Hurricane', 236, 4, 1], ['Marksmanship Hunter', 14295, 'Volley', 248, 4, 1], ['Arms Warrior', 11581, 'Thunder Clap', 95, 4], ['Feral Bear Druid', 9908, 'Swipe', 109, 3], ['Protection Paladin', 20924, 'Consecration', 44, 4, 1]]) {
        const long = { duration: 180, iterations: 80 }, [four, one] = [part(await run(who, [id], { ...long, num_targets: 4 }), name), part(await run(who, [id], long), name)], perHit = four.dmg / (four.hits - (ground ? four.casts : 0));
        if (!(Math.abs(perHit / size - 1) < 0.08)) problems.push(`${name} hits for ${perHit.toFixed(0)}, ${size} in wowsims`);
        const times = (four.dmg / four.casts) / (one.dmg / one.casts), full = name === 'Chain Lightning' ? 1 + 0.7 + 0.49 : name === 'Consecration' ? 4 : reach;
        if (!(Math.abs(times / full - 1) < 0.08)) problems.push(`${name} does ${times.toFixed(2)} times its damage on four enemies, not ${full}`);
      }
      const dps = async (who, steps, extra) => (await run(who, steps, extra)).dps.avg, boom = [10202];
      const plain = await dps('Arcane Mage', boom), there = await dps('Arcane Mage', boom, { enemies: [{ count: 2 }] }), half = await dps('Arcane Mage', boom, { duration: 40, enemies: [{ from: 10, life: 10, gap: 10 }] }), alone = await dps('Arcane Mage', boom, { duration: 40 });
      if (!(Math.abs(there / plain - 3) < 0.15)) problems.push(`two more enemies: ${(there / plain).toFixed(2)} times the DPS`);
      if (!(half > alone * 1.3 && half < alone * 1.7)) problems.push(`an enemy that is there half the time: ${(half / alone).toFixed(2)} times the DPS`);
      const soft = await dps('Arms Warrior', [1680], { enemies: [{ armor: 0 }] }), hard = await dps('Arms Warrior', [1680], { enemies: [{ armor: 9000 }] }); if (!(soft > hard * 1.1)) problems.push('the armor of the other enemy does not matter');
      const guard = { op: 'compare', metric: 'target_count', cmp: '>=', val: 2 }, wait = part(await run('Arcane Mage', [{ spellId: 10202, condTree: guard }], { duration: 40, enemies: [{ from: 20 }] }), 'Arcane Explosion').casts;
      if (!(wait > 0 && wait <= 14)) problems.push(`Arcane Explosion with two enemies or more: ${wait} casts in the 20 seconds they are there`);
      const pain = async (enemies) => part(await run('Shadow Priest', [{ spellId: 10894, condition: 'dot_not_active', actionType: 'multidot', maxDots: 3 }], { enemies }), 'Shadow Word: Pain').dmg;
      const [p1, p3, dies] = [await pain([]), await pain([{ count: 4 }]), await pain([{ count: 2, life: 9 }])]; if (!(Math.abs(p3 / p1 - 3) < 0.25)) problems.push(`a DoT on up to three enemies does ${(p3 / p1).toFixed(2)} times the damage`); if (!(dies < p3 * 0.6)) problems.push('a DoT outlives its enemy');
      const flurry = await run('Combat Rogue', [13877, 11294], { num_targets: 2 }), sweep = await run('Arms Warrior', [1680], { num_targets: 2 }); if (!(part(flurry, 'Blade Flurry').dmg > 0)) problems.push('Blade Flurry does not hit a second enemy'); if (!(part(sweep, 'Sweeping Strikes').dmg > 0)) problems.push('Sweeping Strikes does nothing');
      const cleave = part(await run('Fury Warrior', [20569], { num_targets: 3 }), 'Cleave'); if (!(cleave.hits > cleave.casts * 1.5 && cleave.hits <= cleave.casts * 2)) problems.push(`Cleave: ${cleave.hits} hits in ${cleave.casts} swings`);
      const execute = async (execute_pct) => part(await run('Arms Warrior', [5308], { execute_pct }), 'Execute').casts, [none0, some, all] = [await execute(0), await execute(20), await execute(100)]; if (!(none0 === 0 && some > 0 && all > some * 2)) problems.push(`Execute by time below 20% health: ${none0}, ${some}, ${all} casts`);
      none(problems, 'fights with several enemies');
    }],
    ['tanks: every enemy that attacks you, the chance of death and the worst moment as in wowsims', async () => {
      const { items, cases } = json('tests/upstream_level60.json'), roles = json('tests/upstream_roles.json').tanks, lab = loadEngine(items), problems = [], runs = {};
      const run = async (name, extra) => {
        const c = cases.find(x => x.name === name), debuffs = Object.fromEntries(roles.find(t => t.name === name).debuffs.map(d => [d, 1]));
        const go = (rot, more) => lab.simulate({ characterClass: c.characterClass, characterRace: c.race, spec: c.spec, level: 60, talents: c.talents, gear: c.gear, enchants: c.enchants, buffs: {}, misc_consumables: {}, debuffs, party_buffs: {}, melee_only: true,
          tank_role: 'main_tank', duration: 180, iterations: 60, seed: 7, target_level_offset: 3, rotation_preset: 'x', custom_rotation: rot, ...more });
        if (!runs[name]) { const pool = Object.values(lab.generateCandidateRotationsForLevel(c.characterClass, c.spec, 60)), tps = []; for (const r of pool) tps.push((await go(r, { iterations: 20, fastMode: true })).metrics.tps); runs[name] = pool[tps.indexOf(Math.max(...tps))]; }
        return (await go(runs[name], extra)).tank;
      };
      for (const [who, want] of [['Protection Warrior', 1475], ['Protection Paladin', 1743], ['Feral Bear Druid', 1239]]) {
        const { dtps } = await run(who, { num_targets: 3 }); if (!(Math.abs(dtps / want - 1) < 0.08)) problems.push(`${who} takes ${dtps} per second from three enemies, ${want} in wowsims`);
      }
      // Healing per second, share of it that absorbs, chance of death in wowsims (1,000 fights)
      for (const [who, hps, absorb, death] of [['Protection Warrior', 400, 0, 83], ['Protection Warrior', 600, 0, 0], ['Protection Warrior', 400, 50, 100], ['Protection Paladin', 900, 0, 2], ['Protection Paladin', 600, 50, 99], ['Feral Bear Druid', 600, 0, 0]]) {
        const { survival } = await run(who, { healing: { hps, every: 2, vary: 0, absorb } }); if (!(survival && Math.abs(survival.death_pct - death) <= 15)) problems.push(`${who} with ${hps} healing per second, ${absorb}% absorbs: dies in ${survival?.death_pct}% of the fights, ${death}% in wowsims`);
      }
      const v = await run('Protection Warrior', { healing: { hps: 600, every: 2 } }), log = v.survival?.log.events || [];
      if (!(Math.abs(v.survival?.tmi / 1309 - 1) < 0.2)) problems.push(`spikiness is ${v.survival?.tmi}, 1309 in wowsims`);
      if (!(log.length > 50 && log.every((e, i) => e.hp <= v.max_hp && (!i || e.t >= log[i - 1].t)))) problems.push('the log of the fight is wrong');
      const taken = async (extra) => (await run('Protection Warrior', extra)).dtps, one = await taken({}), idle = await taken({ enemies: [{ count: 4, hit: 0 }] }), weak = await taken({ boss_hit: 1000, boss_swing: 2 }), strong = await taken({ boss_hit: 3000, boss_swing: 2 });
      if (!(Math.abs(idle / one - 1) < 0.05)) problems.push('enemies that attack somebody else hurt the tank'); if (!(strong > weak * 2.5)) problems.push(`a boss that hits three times as hard: ${weak} to ${strong} damage per second`);
      none(problems, 'tanks');
    }],
    ['class options: each pet family, demon, sacrifice, shard, shout, rage and armor choice changes DPS as in wowsims, and cooldowns wait for the times you set', async () => {
      const { items, cases } = json('tests/upstream_level60.json'), lab = loadEngine(items), problems = [], best = {};
      const go = async (who, class_options, extra = {}) => {
        const c = cases.find(x => x.name === who), pool = lab.generateCandidateRotationsForLevel(c.characterClass, c.spec, 60);
        const one = (k, iterations) => lab.simulate({ ...base, characterClass: c.characterClass, characterRace: c.race, spec: c.spec, level: 60, talents: c.talents, gear: c.gear, enchants: c.enchants, buffs: {}, misc_consumables: {}, imbue: 'None', duration: 180, seed: 7, target_level_offset: 3, fastMode: true, iterations, custom_rotation: pool[k], rotation_preset: k, class_options, ...extra });
        if (!best[who]) { let top = 0; for (const k in pool) { const d = (await one(k, 40)).dps.avg; if (d > top) { top = d; best[who] = k; } } }
        return one(best[who], 200);
      };
      // DPS of each choice in wowsims (commit 9cb908d), 2,000 fights. The first one of each is what the others are compared with
      const ref = {
        'Beast Mastery Hunter': [[{ pet: 'Cat' }, 386.6], [{ pet: 'none' }, 247.2], [{ pet: 'Cat', pet_uptime: 50 }, 320.9], [{ pet: 'CoreHound' }, 397.3], [{ pet: 'WindSerpent' }, 389.4], [{ pet: 'CarrionBird' }, 373.3], [{ pet: 'Crab' }, 366.9], [{ pet: 'Scorpid' }, 365.8], [{ pet: 'Tallstrider' }, 363.1], [{ pet: 'Spider' }, 357.2], [{ pet: 'Wolf' }, 353.8], [{ pet: 'Fox' }, 350.4], [{ pet: 'Turtle' }, 337.6]],
        'Affliction Warlock': [[{}, 718.0], [{ demon: 'none', sacrificed: 'none' }, 624.4], [{ demon: 'imp', sacrificed: 'none' }, 646.7], [{ demon: 'voidwalker', sacrificed: 'none' }, 636.3], [{ demon: 'felhunter', sacrificed: 'none' }, 651.0], [{ demon: 'none', sacrificed: 'voidwalker' }, 657.2]],
        'Demonology Warlock': [[{}, 703.2], [{ demon: 'imp', sacrificed: 'none' }, 623.1], [{ demon: 'succubus', sacrificed: 'none' }, 637.4]],
        'Destruction Warlock': [[{}, 665.9], [{ demon: 'none' }, 627.4], [{ demon: 'voidwalker' }, 638.8], [{ shards: 0 }, 606.8], [{ shards: 5 }, 665.9]],
        'Fury Warrior': [[{ rage: 0 }, 243.3], [{ rage: 100 }, 248.1]],
        'Frost Mage': [[{}, 407.3], [{ armor: 'none' }, 360.5]]
      };
      for (const who in ref) {
        let mine0, theirs0;
        for (const [o, theirs] of ref[who]) {
          const mine = (await go(who, o)).dps.avg; mine0 ??= mine; theirs0 ??= theirs;
          if (!(Math.abs(mine / mine0 - theirs / theirs0) <= 0.04)) problems.push(`${who} ${JSON.stringify(o)}: ${(100 * mine / mine0).toFixed(1)}% of the first choice, ${(100 * theirs / theirs0).toFixed(1)}% in wowsims`);
        }
      }
      const shout = [], casts = async (times) => (await go('Beast Mastery Hunter', {}, times ? { cooldown_times: { 'Bestial Wrath': times } } : {}));
      for (const o of ['none', undefined, 'book']) shout.push((await go('Fury Warrior', o ? { shout: o } : {})).dps.avg);
      if (!(shout[0] < shout[1] && shout[1] < shout[2])) problems.push(`Battle Shout none, trainer, book: ${shout}`);
      const wrath = (r) => r.actions.find(a => a.name === 'Bestial Wrath')?.casts_per_sim || 0, free = await casts(), late = await casts([170]), never = await casts([500]);
      if (!(wrath(free) >= 1.5 && wrath(late) === 1 && wrath(never) === 0)) problems.push(`Bestial Wrath used ${wrath(free)}, ${wrath(late)} and ${wrath(never)} times`);
      if (!(free.cooldowns || []).includes('Bestial Wrath')) problems.push('the cooldowns are not listed');
      none(problems, 'class options');
    }],
    ['buffs and debuffs from other people change damage and damage taken as in wowsims', async () => {
      const { items, cases } = json('tests/upstream_level60.json'), lab = loadEngine(items), problems = [], best = {}, plain = {};
      const go = async (who, extra = {}, iterations = 500) => {
        const c = cases.find(x => x.name === who), pool = lab.generateCandidateRotationsForLevel(c.characterClass, c.spec, 60);
        const one = (k, n) => lab.simulate({ ...base, characterClass: c.characterClass, characterRace: c.race, spec: c.spec, level: 60, talents: c.talents, gear: c.gear, enchants: c.enchants, buffs: {}, misc_consumables: {}, no_poison: true, imbue: 'None', duration: 180, iterations: n, seed: 7, target_level_offset: 3, custom_rotation: pool[k], rotation_preset: k, fastMode: true, ...extra });
        if (!best[who]) { let top = 0; for (const k in pool) { const d = (await one(k, 60)).dps.avg; if (d > top) { top = d; best[who] = k; } } }
        return one(best[who], iterations);
      };
      // DPS gained in wowsims (commit 9cb908d), 1,200 fights or more, in %: [group or debuff, id, how many, gain, how far off it may be]
      const ref = {
        'Fury Warrior': [['p', 'strength_of_earth_ext', true, 5.3, 1.5], ['p', 'darkspear', true, 1.3, 1.2], ['d', 'armor_shatter', true, 4.7, 1.5]],
        'Combat Rogue': [['p', 'strength_of_earth_ext', true, 1.9, 1.2], ['p', 'furious_howl', true, 3.7, 1.8], ['d', 'armor_shatter', true, 3.7, 1.8]],
        'Protection Warrior': [['p', 'retribution_aura_ext', true, 1.5, 1.2]],
        'Shadow Priest': [['p', 'headmasters_charge', true, 2.6, 1.5], ['p', 'atiesh_warlock', 1, 2.3, 1.5], ['p', 'atiesh_druid', 1, 4.3, 1.5], ['p', 'innervate', 3, 41.5, 5], ['p', 'power_infusion', 3, 6.8, 2.5]],
        'Fire Mage': [['p', 'atiesh_mage', 1, 2.1, 1.5], ['p', 'power_infusion', 1, 2.9, 1.5]]
      };
      for (const who in ref) {
        plain[who] = await go(who);
        for (const [where, id, n, gain, off] of ref[who]) {
          const got = 100 * ((await go(who, { [where === 'p' ? 'party_buffs' : 'debuffs']: { [id]: n } })).dps.avg / plain[who].dps.avg - 1);
          if (!(Math.abs(got - gain) <= off)) problems.push(`${who}, ${id} x${Number(n)}: ${got.toFixed(1)}% more damage, ${gain}% in wowsims`);
        }
      }
      const taken = async (x) => (await go('Protection Warrior', x, 200)).tank.dtps, none0 = await taken({});
      for (const [name, x] of Object.entries({ 'Stoneskin Totem': { party_buffs: { stoneskin_ext: true } }, 'less enemy hit': { debuffs: { hit_reduction: true } }, 'Curse of Weakness': { debuffs: { curse_weakness: true } }, 'Judgement of Light': { debuffs: { judgement_light: true } }, 'Fire Resistance': { party_buffs: { resist_fire: true }, boss_school: 'fire' } }))
        if (!(await taken(x) < none0 * 0.997)) problems.push(`${name} does not lower the damage a tank takes`);
      if (await taken({ party_buffs: { resist_fire: true }, boss_school: 'nature' }) !== await taken({ boss_school: 'nature' })) problems.push('Fire Resistance helps against Nature');
      const stats = async (party_buffs) => (await go('Combat Rogue', { party_buffs }, 20)).stats, agi = (await stats({ grace_of_air_ext: true })).agi - (await stats({})).agi;
      if (!(agi >= 77 && agi <= 80)) problems.push(`Grace of Air gives ${agi} Agility`);
      const sp = async (n) => (await go('Fire Mage', { party_buffs: { atiesh_warlock: n } }, 20)).stats.sp, two = await sp(2) - await sp(0);
      if (two !== 66) problems.push(`two Atiesh of Warlocks give ${two} spell damage`);
      none(problems, 'buffs');
    }],
    ['Bulwark of Lost Seasons hurts what it blocks, with the school of the season', async () => {
      const { items, cases } = json('tests/upstream_level60.json'), c = cases.find(x => x.name === 'Protection Warrior'), shield = Object.values(json('catalog_full.json')).flat().find(i => i.id === 278216);
      const lab = loadEngine([...items, { ...shield, slot: 'offhand' }]), pool = lab.generateCandidateRotationsForLevel('warrior', c.spec, 60), key = Object.keys(pool)[0], problems = [], seen = {};
      const go = (areas, gear = { ...c.gear, offhand: 278216 }) => lab.simulate({ ...base, characterClass: 'warrior', characterRace: c.race, spec: c.spec, level: 60, talents: c.talents, gear, enchants: c.enchants, buffs: {}, duration: 60, iterations: 200, seed: 7, custom_rotation: pool[key], rotation_preset: key, areas });
      for (const [season, school] of [[null, 'Frost'], ['spring', 'Nature'], ['summer', 'Fire'], ['autumn', 'Shadow'], ['winter', 'Frost']]) {
        const row = (await go(season ? [season] : [])).actions.find(a => a.name === 'Bulwark of Lost Seasons'); seen[season] = row && row.avg_hit;
        if (!row || row.school !== school || !(row.avg_hit > 50 && row.avg_hit < 70) || !(row.hits_per_sim > 1 && row.hits_per_sim < 30)) problems.push(`${season}: ${JSON.stringify(row)}`);
      }
      if ((await go([], c.gear)).actions.some(a => a.name === 'Bulwark of Lost Seasons')) problems.push('another shield does it too');
      none(problems, 'seasons');
    }],
    ['mages, warlocks, druids and hunters use their mana, procs and movement as wowsims does', async () => {
      const { items, cases } = json('tests/upstream_level60.json'), problems = [], murloc = Object.values(json('catalog_full.json')).flat().find(i => i.id === 273840);
      const lab = loadEngine([...items, { ...murloc, slot: 'trinket' }]), by = (name) => cases.find(x => x.name === name), want = (ok, text) => { if (!ok) problems.push(text); };
      const go = (name, steps, extra = {}) => { const c = by(name); return lab.simulate({ ...base, characterClass: c.characterClass, characterRace: c.race, spec: c.spec, level: 60, talents: c.talents, gear: c.gear, enchants: c.enchants, duration: 180, iterations: 150, target_level_offset: 3, custom_rotation: typeof steps === 'string' ? lab.generateCandidateRotationsForLevel(c.characterClass, c.spec, 60)[steps] : steps.map(([spellId, condition]) => ({ spellId, condition, enabled: true })), ...extra }); };
      const row = (r, name) => r.actions.find(a => a.name.startsWith(name)) || { casts_per_sim: 0, hits_per_sim: 0, crits_per_sim: 0, dps: 0 }, mage = by('Arcane Mage'), missiles = [[5143, 'continuous']];
      const eye = await go('Arcane Mage', missiles, { gear: { ...mage.gear, trinket1: 273840 } }), am = row(eye, 'Arcane Missiles'), procs = row(eye, 'Cursed Murloc Eye').hits_per_sim;
      want(procs > am.hits_per_sim * 0.7, `${am.hits_per_sim} missiles rolled ${procs} item procs`);
      const crits = async (enchants) => { const a = row(await go('Arcane Mage', missiles, { enchants }), 'Arcane Missiles'); return 100 * a.crits_per_sim / a.hits_per_sim; };
      const plain = await crits({}), revelation = await crits({ mainhand: 8217 });
      want(revelation > plain + 3, `Revelation takes Arcane Missiles from ${plain.toFixed(1)}% to ${revelation.toFixed(1)}% crit`);
      const bolt = async (talents) => { const a = row(await go('Arcane Mage', [[10181, 'continuous']], { talents, duration: 30, iterations: 600 }), 'Frostbolt'); return a.dps / a.hits_per_sim; };
      const pierce = 100 * (await bolt('0002-0-0') / await bolt('0-0-0') - 1);
      want(pierce > 1.5 && pierce < 5, `Arcane Subtlety adds ${pierce.toFixed(1)}% to Frostbolt`);
      const blasts = row(await go('Arcane Mage', [[400574, 'buff_not_active'], [10181, 'continuous']], { duration: 90 }), 'Arcane Blast').casts_per_sim;
      want(blasts >= 5 && blasts <= 6, `${blasts} Arcane Blasts in 90 s keep the 18 s charge up`);
      const wraths = row(await go('Arcane Mage', 'arcane_save_mana'), 'Arcane Wrath').casts_per_sim;
      want(wraths > 16.6, `${wraths} casts of Arcane Wrath: a spell nearly ready is not queued`);
      const still = await go('Destruction Warlock', 'destro_incinerate'), walking = await go('Destruction Warlock', 'destro_incinerate', { movement_interval: 10, movement_yards: 14 });
      want(walking.dps.avg > still.dps.avg * 0.97, `Destruction does ${walking.dps.avg} DPS on the move and ${still.dps.avg} standing: no Life Tap while walking`);
      const alone = await go('Balance Druid', 'balance_starfire_weave', { iterations: 400 }), given = await go('Balance Druid', 'balance_starfire_weave', { iterations: 400, party_buffs: { innervate: 1 } });
      want(given.dps.avg > alone.dps.avg * 1.10, `an Innervate takes Balance from ${alone.dps.avg} to ${given.dps.avg} DPS`);
      const hunter = by('Beast Mastery Hunter').talents, index = (lab.TALENT_EFFECTS.hunter.summonHawk || {}).at, trees = hunter.split('-').map(t => t.split(''));
      if (!index) problems.push('Summon Hawk is not simulated');
      else {
        while (trees[index[0]].length <= index[1]) trees[index[0]].push('0');
        const withHawk = (rank) => { trees[index[0]][index[1]] = rank; return trees.map(t => t.join('')).join('-'); }, shots = [[1293527, 'on_cd'], [20900, 'on_cd']];
        const yes = await go('Beast Mastery Hunter', shots, { talents: withHawk('1'), duration: 60 }), no = await go('Beast Mastery Hunter', shots, { talents: withHawk('0'), duration: 60 });
        const casts = row(yes, 'Summon Hawk').casts_per_sim, bites = row(yes, 'Pet: Hawk').casts_per_sim;
        want(casts > 7 && casts <= 11 && row(yes, 'Summon Hawk').dps > 0 && row(yes, 'Arcane Shot').casts_per_sim < 1, `${casts} hawks and ${row(yes, 'Arcane Shot').casts_per_sim} Arcane Shots in a minute share one cooldown`);
        want(bites > 20 && row(yes, 'Pet: Hawk').dps > 0, `hawks strike ${bites} times a minute`);
        want(!row(no, 'Summon Hawk').casts_per_sim, 'a hawk without the talent');
      }
      none(problems, 'spec rules');
    }],
    ['Lightning Shield needs an attacker, Bane of Agony ramps, Shadow Weaving rolls on casts, channels leave a gap, Fury can open with Execute', async () => {
      const cases = json('tests/upstream_level60.json').cases, lab = loadEngine(json('tests/upstream_level60.json').items), problems = [], want = (ok, text) => { if (!ok) problems.push(text); };
      const by = name => cases.find(x => x.name === name), row = (r, name) => r.actions.find(a => a.name.startsWith(name)) || { casts_per_sim: 0, hits_per_sim: 0, dps: 0 };
      const go = (name, steps, extra = {}) => { const c = by(name); return lab.simulate({ ...base, characterClass: c.characterClass, characterRace: c.race, spec: c.spec, level: 60, talents: c.talents, gear: c.gear, enchants: c.enchants || {}, buffs: {}, misc_consumables: {}, imbue: 'None', duration: 60, iterations: 500, seed: 7, target_level_offset: 3,
        custom_rotation: steps.map(([spellId, condition]) => ({ spellId, condition, enabled: true })), fastMode: true, ...extra }); };
      const orbs = async (extra) => row(await go('Enhancement Shaman', [[324, 'buff_not_active']], extra), 'Lightning Shield').dps;
      want(!(await orbs({})), 'Lightning Shield goes off although nothing hits the shaman'); want(await orbs({ tank_role: 'main_tank' }) > 5 && await orbs({ shield_procs_per_min: 12 }) > 5, 'Lightning Shield does nothing for a tank or at a set rate');
      const bare = { talents: '', gear: {}, enchants: {}, iterations: 2000 }, agony = async (duration) => row(await go('Affliction Warlock', [[11713, 'dot_not_active']], { ...bare, duration }), 'Curse of Agony').dps * duration;
      const third = await agony(8.5), whole = await agony(24.5); // Thirds of 0.5, 1 and 1.5: the first is a sixth of the damage
      want(Math.abs(whole / third - 6) < 0.7, `the whole Bane of Agony deals ${(whole / third).toFixed(2)} times its first third, not 6`);
      const pain = async (talents) => row(await go('Shadow Priest', [[10894, 'dot_not_active']], { iterations: 1500, ...(talents ? { talents } : {}) }), 'Shadow Word').dps, own = by('Shadow Priest').talents;
      const place = lab.TALENT_EFFECTS.priest.shadowWeaving.at, trees = own.split('-'); trees[place[0]] = trees[place[0]].slice(0, place[1]) + '0' + trees[place[0]].slice(place[1] + 1);
      const gain = await pain() / await pain(trees.join('-')); want(gain > 1.01 && gain < 1.06, `Shadow Weaving raises Shadow Word: Pain alone by ${(100 * gain - 100).toFixed(1)}%, one stack is 3%`);
      const flay = row(await go('Shadow Priest', [[18807, 'continuous']], { gear: by('Shadow Priest').gear }), 'Mind Flay').casts_per_sim; want(flay > 16 && flay < 19.6, `${flay} Mind Flays in 60 seconds, 19 in wowsims`);
      want(lab.generateCandidateRotationsForLevel('warrior', 'fury', 52).war_execute_first?.[0].spellId === 5308, 'no Fury rotation puts Execute first');
      none(problems, 'spell rules');
    }],
    ['seals, casts that restart the swing, Sunder while levelling, spells before the pull and Life Tap follow wowsims and its logs', async () => {
      const cases = json('tests/upstream_level60.json').cases, lab = loadEngine(json('tests/upstream_level60.json').items), problems = [], want = (ok, text) => { if (!ok) problems.push(text); };
      const by = name => cases.find(x => x.name === name), row = (r, name) => r.actions.find(a => a.name.startsWith(name)) || { casts_per_sim: 0, hits_per_sim: 0, dps: 0, avg_hit: 0 };
      const go = (name, steps, extra = {}) => { const c = by(name); return lab.simulate({ ...base, characterClass: c.characterClass, characterRace: c.race, spec: c.spec, level: 60, talents: c.talents, gear: c.gear, enchants: c.enchants || {}, buffs: {}, misc_consumables: {}, imbue: 'None', duration: 180, iterations: 400, seed: 7, target_level_offset: 3,
        custom_rotation: steps.map(([spellId, condition, more]) => ({ spellId, condition, enabled: true, ...more })), fastMode: true, ...extra }); };
      { // Paladin seals
        const P = 'Retribution Paladin', command = await go(P, [[20375, 'buff_not_active']]), judged = await go(P, [[20375, 'buff_not_active'], [20271, 'on_cd']]), alone = await go(P, [[20271, 'on_cd']]);
        const right = await go(P, [[20293, 'buff_not_active']]), twist = await go(P, [[20293, 'seal_twist'], [20375, 'seal_twist']]);
        const rate = r => row(r, 'Seal of Command').hits_per_sim / row(r, 'Melee').hits_per_sim;
        want(Math.abs(rate(judged) / rate(command) - 1) < 0.08, `Judgement sets off Seal of Command: ${rate(command).toFixed(2)} a swing, ${rate(judged).toFixed(2)} with it`);
        want(!row(alone, 'Judgement').dps, 'Judgement works without a seal');
want(row(right, 'Seal of Righteousness').hits_per_sim > 40, `Seal of Righteousness hits ${row(right, 'Seal of Righteousness').hits_per_sim} times`);
        want(row(twist, 'Echo of Command').hits_per_sim > 5 && row(twist, 'Echo of Righteousness').hits_per_sim > 5 && !row(command, 'Echo').hits_per_sim, 'changing seals leaves no echoes');
        const crusader = [[20308, 'debuff_not_active'], [20293, 'buff_not_active']], libram = relic => go(P, crusader, { gear: { ...by(P).gear, relic } });
        const plain = row(await libram(undefined), 'Seal of Righteousness').avg_hit, fervor = row(await libram(23203), 'Seal of Righteousness').avg_hit;
        want(fervor > plain + 1.5, `Libram of Fervor adds nothing to Judgement of the Crusader: ${plain} and ${fervor}`);
        const best = lab.generateCandidateRotationsForLevel('paladin', 'retribution', 60).paladin_twist_crusader, top = (await lab.simulate({ ...base, characterClass: 'paladin', characterRace: by(P).race, spec: 'retribution', level: 60, talents: by(P).talents, gear: by(P).gear, enchants: by(P).enchants, buffs: {}, misc_consumables: {}, imbue: 'None', duration: 180, iterations: 400, seed: 7, target_level_offset: 3, custom_rotation: best || [], fastMode: true })), dps = top.dps.avg;
        const seal = row(top, 'Seal of Righteousness'), each = seal.dps * 180 / (seal.hits_per_sim - seal.casts_per_sim); // Its casts count as hits
        want(Math.abs(each / 224 - 1) < 0.06, `Seal of Righteousness hits for ${each}, 224 in wowsims`);
        want(best && Math.abs(dps / 353 - 1) < 0.05, `changing seals deals ${dps} DPS, 353 in wowsims`);
      }
      { // Wrack: Nightfall rolls on its ticks, and it ends early for a DoT that ran out
        const wrack = [[11675, 'dot_not_active'], [11661, 'on_proc'], [1316697, 'continuous']], r = await go('Affliction Warlock', wrack);
        want(row(r, 'Shadow Bolt').casts_per_sim > 5, `Wrack sets off ${row(r, 'Shadow Bolt').casts_per_sim} free Shadow Bolts`);
        want(row(r, 'Corruption').hits_per_sim > 80, `Corruption ticks ${row(r, 'Corruption').hits_per_sim} times beside Wrack`);
      }
      { // A cast with a cast time costs a melee fighter the swing under way (EV-0334)
        const none = await go('Retribution Paladin', [[20293, 'buff_not_active']]), bare = { talents: '', gear: { mainhand: by('Arms Warrior').gear.mainhand }, enchants: {} };
        const still = await go('Arms Warrior', [], bare), slam = await go('Arms Warrior', [[1464, 'on_cd']], bare), after = await go('Arms Warrior', [[1464, 'after_swing']], bare);
        const lost = r => (row(still, 'Melee').casts_per_sim - row(r, 'Melee').casts_per_sim) / row(r, 'Slam').casts_per_sim;
        want(none && lost(slam) > 0.6, `each Slam costs ${lost(slam).toFixed(2)} swings`); want(lost(after) < lost(slam) - 0.1, `Slam right after a swing costs ${lost(after).toFixed(2)} swings, ${lost(slam).toFixed(2)} at any time`);
      }
      { // Automatic rotations
        const low = lab.generateCandidateRotationsForLevel('warrior', 'arms', 32), arms = json('tests/upstream_levels.json').find(x => x.name === 'Arms Warrior' && x.level === 32);
        const at32 = async rot => (await engine.simulate({ ...base, characterClass: 'warrior', characterRace: arms.race, spec: 'arms', level: 32, talents: arms.talents, gear: arms.gear, enchants: {}, buffs: {}, misc_consumables: {}, imbue: 'None', duration: 60, iterations: 400, seed: 7, target_level_offset: 0, custom_rotation: rot, fastMode: true })).dps.avg;
        const top = Math.max(...await Promise.all(Object.values(low).map(at32))); want(top > 118, `the best Arms rotation at 32 deals ${top} DPS, 126 in wowsims`);
        const cat = by('Feral Cat Druid'), cats = Object.entries(lab.generateCandidateRotationsForLevel('druid', 'feral', 60)); let rip = 0;
        for (const [, steps] of cats) rip = Math.max(rip, row(await go('Feral Cat Druid', [], { custom_rotation: steps }), 'Rip').casts_per_sim); want(cat && rip > 12, `the best cat casts Rip ${rip} times, 12.4 in wowsims`);
        for (const [cls, spec] of [['mage', 'fire'], ['mage', 'frost'], ['mage', 'arcane'], ['warlock', 'affliction'], ['warlock', 'demonology'], ['warlock', 'destruction'], ['priest', 'shadow'], ['druid', 'balance'], ['shaman', 'elemental']])
          for (const level of [12, 60]) want(Object.values(lab.generateCandidateRotationsForLevel(cls, spec, level)).every(steps => steps.filter(s => s.prepull > 0 && !/Totem| Weapon/.test(lab.getSpellDisplayInfo(s.spellId, level).baseName)).length === 1), `${spec} at ${level} does not start with one spell before the pull`);
      }
      { // A chosen rank is the one cast, in a step, in a sequence, on a weapon and for what goes off on swings; an unknown one means the highest
        const casts = async (cls, race, spec, steps, level = 60) => (await engine.simulate({ ...base, imbue: undefined, characterClass: cls, characterRace: race, spec, level, talents: '', gear: {}, enchants: {}, buffs: {}, misc_consumables: {}, duration: 60, custom_rotation: steps.map(s => ({ condition: 'on_cd', enabled: true, actionType: 'cast', ...s })) })).actions.map(a => a.name).join();
        const seen = { step: [await casts('mage', 'gnome', 'frost', [{ spellId: 10181, rank: 3 }]), /^(?!.*Rank 10).*Frostbolt \(Rank 3\)/], filler: [await casts('mage', 'gnome', 'frost', [{ spellId: 10181, rank: 9, condition: 'continuous' }]), /^(?!.*Rank (10|[1-8])\)).*Frostbolt \(Rank 9\)/],
          sequence: [await casts('mage', 'gnome', 'frost', [{ actionType: 'sequence', spells: [10181, 10181], ranks: [1, 0] }]), /(?=.*Rank 10\))(?=.*Rank 1\))/], imbue: [await casts('shaman', 'orc', 'enhancement', [{ spellId: 8232, rank: 2, prepull: 10 }]), /Windfury Weapon \(Rank 2\)/],
          seal: [await casts('paladin', 'human', 'retribution', [{ spellId: 20293, rank: 4 }]), /Seal of Righteousness \(Rank 4\)/], strike: [await casts('warrior', 'orc', 'arms', [{ spellId: 25289, rank: 5 }]), /Heroic Strike \(Rank 5\)/], 'rank above the level': [await casts('mage', 'gnome', 'frost', [{ spellId: 10181, rank: 10 }], 20), /Frostbolt \(Rank 4\)/] };
        for (const k in seen) want(seen[k][1].test(seen[k][0]), `chosen rank (${k}): it casts ${seen[k][0]}`);
      }
      { // Life Tap: 30% of your health stays while levelling, unless you say otherwise
        const c = json('tests/upstream_levels.json').find(x => x.name === 'Destruction Warlock' && x.level === 42), steps = Object.values(engine.generateCandidateRotationsForLevel('warlock', 'destruction', 42))[1];
        const taps = async class_options => row(await engine.simulate({ ...base, characterClass: 'warlock', characterRace: c.race, spec: 'destruction', level: 42, talents: c.talents, gear: c.gear, enchants: {}, buffs: {}, misc_consumables: {}, imbue: 'None', duration: 60, iterations: 200, seed: 7, target_level_offset: 0, custom_rotation: steps, class_options, fastMode: true }), 'Life Tap').casts_per_sim;
        const auto = await taps({}), free = await taps({ tap_floor: 0 }), none = await taps({ tap_floor: 100 }); want(auto > 1 && free > auto + 1 && !none, `Life Tap: ${none} times with no health to spare, ${auto} automatically, ${free} down to 0%`);
      }
      none(problems, 'rules taken over from wowsims');
    }],
    ['items nobody can get are never suggested', () => {
      // Recipes without a source, Classic leftovers and content that is not out; the other Stormcloth pieces have patterns in Forever
      const problems = [], gone = [10020, 13503, 15141, 14550, 12795, 250598, 22761, 20380, 288900], real = [10010, 10011, 10032, 10038, 10039, 250556, 9718];
      const all = Object.values(catalog).flat(), lists = new Set();
      for (const [cls, spec, race] of [['shaman', 'resto', 'tauren'], ['priest', 'holy', 'undead'], ['warrior', 'fury', 'orc'], ['rogue', 'combat', 'orc'], ['hunter', 'marksmanship', 'orc']]) for (const slot of Object.keys(catalog))
        for (const i of engine.listItems({ characterClass: cls, spec, race, level: 60, otherProfs: true }, slot)) lists.add(i.id ?? i.item?.id);
      for (const id of gone) { const i = all.find(x => x.id === id); if (lists.has(id) || (i && engine.scoreItem(i, i.slot, { characterClass: 'shaman', spec: 'resto', race: 'tauren', level: 60 }) > 0)) problems.push(`${i.name} (${id}) is suggested`); }
      for (const id of real) if (!lists.has(id)) problems.push(`${all.find(x => x.id === id).name} (${id}) can be made, but is missing`);
      none(problems, 'items nobody can get');
    }],
    ['every combat stat and an off-hand weapon raise DPS', async () => {
      // Made-up trinkets with a lot of one stat, so that a stat the simulator ignores stands out. Two are worn, against a
      // boss 3 levels higher. Percentages stay within what real items have: the simulator reads crit and hit from 5 up as ratings.
      const stats = { warrior: { Str: 200, Agi: 400, AP: 400, Crit: 4, Hit: 3, Haste: 30 }, mage: { SP: 300, Crit: 4, Hit: 3, Haste: 30 } };
      const rows = Object.values(stats).flatMap(s => Object.entries(s)).map(([k, v], i) => ({ ...catalog.trinket[1], slot: 'trinket', id: 9900000 + i, name: 'Test ' + k, reqLvl: 1, itemReqLvl: 1, summary: '', parsedStats: { [k]: v }, k }));
      const lab = loadEngine(rows), problems = [], sword = catalog.mainhand.filter(i => i.dps && i.reqLvl <= 60 && i.speed && !i.is2H).sort((a, b) => b.dps - a.dps)[0], off = catalog.offhand.filter(i => i.dps && i.speed && i.reqLvl <= 60).sort((a, b) => b.dps - a.dps)[0];
      const dps = async (cls, spec, gear) => (await lab.simulate({ ...base, iterations: 1000, duration: 30, target_level_offset: 3, talents: '', ...rotation(cls, spec, 60), gear })).dps.avg;
      let i = 0;
      for (const [cls, spec] of [['warrior', 'fury'], ['mage', 'frost']]) {
        const gear = cls === 'warrior' ? { mainhand: sword.id } : {}, plain = await dps(cls, spec, gear);
        for (const k in stats[cls]) { const more = await dps(cls, spec, { ...gear, trinket1: rows[i].id, trinket2: rows[i++].id }); if (!(more > plain * 1.03)) problems.push(`${cls}: twice ${stats[cls][k]} ${k} changed ${plain.toFixed(0)} DPS to ${more.toFixed(0)}`); }
      }
      const one = await dps('warrior', 'fury', { mainhand: sword.id }), two = await dps('warrior', 'fury', { mainhand: sword.id, offhand: off.id });
      if (!(two > one * 1.05)) problems.push(`off-hand ${off.name} changed ${one.toFixed(0)} DPS to ${two.toFixed(0)}`);
      none(problems, 'stats without effect');
    }]
  ]]];
  const only = process.argv.indexOf('--only'), { failed } = await runShared(new URL(import.meta.url), suites, { only: only > 0 ? process.argv[only + 1] : '' });
  if (isMainThread) process.exitCode = failed ? 1 : 0;
}
