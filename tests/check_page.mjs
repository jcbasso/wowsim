// Uses the page like a person would, in a real browser: features, look, usability and speed.
//   node tests/check_page.mjs                 the files in this folder
//   node tests/check_page.mjs --url <address> a published copy
//   node tests/check_page.mjs --only <text>   the checks whose name contains the text
// Screenshots go to tests/report/.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, serve, sleep, ROOT } from './browser.mjs';
import { audit } from './audit.mjs';
import { isMainThread } from 'node:worker_threads';
import { runChecks, runShared, must, none } from './report.mjs';

const at = process.argv.indexOf('--url');
const site = at > 0 ? { url: process.argv[at + 1], close() {} } : await serve();
const shots = path.join(ROOT, 'tests', 'report', at > 0 ? 'live' : 'local');
const reference = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'wowsims_reference.json'), 'utf8'));
const TABS = ['gear', 'buffs', 'talents', 'rotation', 'results'];
const BUDGET = { 'page load': 10, 'one simulation with every goal': 15, 'Auto-Build BiS': 25 }; // seconds
let browser; // each worker has its own

const IDLE = `!(window.__soon && window.__soon.size) && !document.getElementById('btn-simulate').disabled && /simulate/i.test(document.getElementById('btn-text').innerText)`;
// Wait until no simulation runs and nothing is about to start one: no short timer (see browser.mjs) is waiting, twice in a row
async function settle(p, ms = 60000) {
  await sleep(30);
  for (let quiet = 0, end = Date.now() + ms; quiet < 2; await sleep(40)) { quiet = await p.run(IDLE) ? quiet + 1 : 0; must(Date.now() < end, 'the simulation did not finish within ' + ms / 1000 + ' s'); }
}
async function visit(options) { const p = await browser.page(options); await p.open(site.url); await settle(p); return p; }
const choose = (p, id, value) => p.run((id, value) => { const e = document.getElementById(id); e.value = value; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }, id, value);
// An encounter of any goal, the goal first as a player would
const fight = async (p, e) => { await p.run((e) => setGoal({ kind: ENCOUNTER_GOALS[e][0] }), e); await choose(p, 'ws-enc-preset', e); };
const dps = (p) => p.run(`parseFloat(document.getElementById('res-dps').innerText.replace(/,/g, ''))`);
// The shown result comes from 200 fights and varies by a few percent. This one is precise enough to compare gear.
const precise = (p) => p.run(async () => +primaryMetric(await simulateCombatInBrowser({ ...buildSimRequest(), iterations: 2000 })).toFixed(1));
const text = (p, selector) => p.run((s) => document.querySelector(s)?.innerText || '', selector);
const tab = async (p, name) => { await p.click('#btn-build-' + name); await sleep(250); };
const goalCard = async (p) => { await tab(p, 'gear'); await p.click('#goal-fight'); await sleep(200); }; // what the gear is for, reached the way a player does
// The specs are in the Character card. Back to the tab it was on, as the checks go on there
const pickSpec = async (p, id) => { const was = await p.run(`document.querySelector('[id^="btn-build-"].active')?.id.slice(10) || 'gear'`); await tab(p, 'buffs'); await p.click('#set-card-character'); await p.click('#spec-btn-' + id); if (was !== 'buffs') await tab(p, was); };
const warrior60 = async (p) => { await choose(p, 'cfg-active-class', 'warrior'); await choose(p, 'cfg-level', 60); await settle(p); };
const noErrors = (p) => none(p.errors, 'errors in the browser console');
async function autoBuild(p) { await tab(p, 'gear'); await p.click('#btn-build-best'); await sleep(400); await settle(p); }

// ---- FEATURES
async function classes(names) {
  const p = await visit(), problems = [];
  const specs = await p.run(`Object.fromEntries(Object.entries(WOW_CLASSES).map(([k, c]) => [k, c.specs.map(s => s.id)]))`);
  for (const [name, level] of names) {
    try {
      await choose(p, 'cfg-active-class', name);
      await choose(p, 'cfg-level', level);
      await sleep(500); await settle(p);
      for (const spec of specs[name]) { await pickSpec(p, spec); await settle(p); must(await p.run('currentCharacterSpec') === spec, `the ${spec} button did not switch spec`);
        if (['holy', 'discipline', 'resto', 'restoration'].includes(spec)) { // healers see their healing, and the mix behind it
          const heal = await p.run(() => ({ card: document.getElementById('heal-mix').style.display, rows: document.querySelectorAll('#heal-mix tbody tr').length }));
          must(heal.card === 'block' && heal.rows > 0, `${spec}: best mix shown as ${heal.card}, ${heal.rows} heals in the best mix`);
        } }
      await pickSpec(p, specs[name][0]); await settle(p);
      const before = await precise(p);
      await autoBuild(p);
      const now = await p.run(() => ({
        gear: Object.values(currentGear).filter(Boolean).length, scenarios: suiteResultsData?.results?.length || 0, over: Object.entries(currentGear).filter(([, id]) => id).filter(([slot, id]) => Object.values(catalog).flat().find(i => i.id === id)?.reqLvl > getCurrentPlayerLevel()).map(([s]) => s),
        spent: getTotalSpentPoints(), bad: JSON.stringify(suiteResultsData?.results || []).match(/NaN|undefined|Infinity/)?.[0]
      }));
      const after = await precise(p);
      must(now.gear >= (level >= 20 ? 12 : 6), `Auto-Build equipped only ${now.gear} items`);
      must(!now.over.length, `Auto-Build equipped items above level ${level} in ${now.over}`);
      const goals = await p.run('getAllScenariosMerged().length'); must(goals >= 3 && now.scenarios === goals, `${now.scenarios} of ${goals} goals have a result`);
      const profile = await p.run('activeWeightProfile'); must(name === 'shaman' || profile === `${name}_${specs[name][0]}`, `Auto-Build scored gear with the weights of ${profile}`);
      must(!now.bad, `a scenario result contains ${now.bad}`);
      for (const goal of name === 'warrior' ? ['world', 'dungeon', 'raid', 'pvp'] : []) { await goalCard(p); await p.click(`[data-goal="${goal}"]`); await settle(p); await autoBuild(p); must(await p.run('gearGoal().kind') === goal, `the goal ${goal} did not stay`); }
      must(now.spent === Math.max(0, level - 9), `${now.spent} talent points spent at level ${level}`);
      must(after >= before * 0.97, `Auto-Build lowered the result (${before} to ${after})`);
    } catch (e) { problems.push(`${name} at level ${level}: ${e.message}`); }
  }
  try { noErrors(p); } catch (e) { problems.push(e.message); }
  await p.close();
  none(problems, 'problems');
}

let main; // the page most checks use. Each check gets it as a first visitor would (see fresh)
const features = [
  ['page opens without errors', async () => { noErrors(main); must(await dps(main) > 0, 'no first result'); }],
  ['pick an item: search, equip, stats change, unequip', async () => {
    const p = main;
    await choose(p, 'cfg-active-class', 'warrior'); await choose(p, 'cfg-level', 60); await settle(p);
    if (await p.run('currentGear.chest')) { await p.click('#pd-slot-chest .ws-slot-clear-btn'); await settle(p); }
    const armor = () => p.run(`parseFloat(document.getElementById('ws-sb-armor').innerText.replace(/,/g, ''))`), before = await armor();
    await p.click('#pd-slot-chest .ws-slot-icon-box');
    const rows = () => p.run(`document.querySelectorAll('#modal-items-container .picker-item-row').length`), all = await rows();
    must(all > 5, `only ${all} chest items`);
    await p.run(`document.getElementById('modal-search-input').focus()`); await p.type('plate');
    const found = await rows(); must(found > 0 && found < all, `searching "plate" left ${found} of ${all} rows`);
    await p.run(`document.querySelectorAll('#modal-items-container .picker-item-row')[1]?.click()`); await settle(p);
    const id = await p.run('currentGear.chest'); must(id > 0, 'the item was not equipped');
    must(await armor() > before, 'armour did not rise');
    await p.click('#pd-slot-chest .ws-slot-clear-btn'); await settle(p);
    must(await p.run('currentGear.chest') === 0 && await armor() === before, 'unequipping did not restore the old stats');
  }],
  ['tank priority: only tanks see it, and survival picks more stamina than threat', async () => {
    const p = main, shown = () => p.run(`getComputedStyle(document.getElementById('tank-priority-field')).display !== 'none'`);
    must(!await shown(), 'a damage spec shows the tank priority');
    const out = await p.run(async () => {
      const cls = activeCharacterClass, spec = currentCharacterSpec, gear = { ...currentGear }, field = document.getElementById('tank-priority-field'), select = document.getElementById('cfg-tank-priority');
      activeCharacterClass = 'warrior'; currentCharacterSpec = 'protection'; const profile = activeWeightProfile; activeWeightProfile = 'warrior_protection'; const level = document.getElementById('cfg-level'), wasLevel = level.value; level.value = 60;
      const sta = () => Object.values(currentGear).reduce((n, id) => n + (Object.values(catalog).flat().find(i => i.id === id)?.parsedStats?.Sta || 0), 0), all = [];
      const look = () => { const got = {}; showTankPriority(); got.shown = field.style.display !== 'none'; for (const v of ['threat', 'survival']) { select.value = v; autoEquipLevelingBiS(false, true); got[v] = sta(); } all.push(got); };
      try { look(); activeCharacterClass = 'shaman'; currentCharacterSpec = 'tank'; activeWeightProfile = 'shaman_tank'; look(); }
      finally { select.value = 'balanced'; level.value = wasLevel; activeCharacterClass = cls; currentCharacterSpec = spec; activeWeightProfile = profile; currentGear = gear; syncModelWeightsToCurrentStatWeights(); renderGearSlots(); }
      return all;
    });
    for (const [i, who] of ['Protection Warrior', 'Shaman tank'].entries()) {
      must(out[i].shown, `a ${who} does not see the tank priority`);
      must(out[i].survival > out[i].threat, `${who}: stamina with survival first ${out[i].survival}, threat first ${out[i].threat}`);
    }
  }],
  ['item tooltips show once, with the full text, and stay inside the window', async () => {
    const p = main;
    const out = await p.run(async () => {
      const realFetch = window.fetch, tt = document.getElementById('unified-tooltip'), bad = [];
      const item = catalog.head.find(i => i.reqLvl === 60), saved = wowheadTooltipCache[item.id];
      window.fetch = async () => { await new Promise(r => setTimeout(r, 50)); return { ok: true, json: async () => ({ tooltip: Array(28).fill('<div>A line of a long tooltip</div>').join('') }) }; };
      try {
        for (const [kind, show] of [['gear', e => showItemTooltip(e, item)], ['settings', e => showSettingsItemTooltip(e, { itemId: item.id, name: item.name })]]) for (const y of [0.3, 0.5, 0.95]) {
          delete wowheadTooltipCache[item.id];
          const at = { clientX: 400, clientY: innerHeight * y }, seen = new Set(); show(at); moveUnifiedTooltip(at);
          for (let i = 0; i < 20; i++) { if (tt.style.display === 'block') seen.add(tt.innerText); await new Promise(r => setTimeout(r, 10)); }
          const r = tt.getBoundingClientRect();
          if (seen.size !== 1 || ![...seen][0].includes('A line of a long tooltip')) bad.push(`${kind}: ${seen.size} different texts one after the other`);
          else if (r.top < 0 || r.bottom > innerHeight) bad.push(`${kind} tooltip, pointer at ${y * 100}% of the height: from ${Math.round(r.top)} to ${Math.round(r.bottom)} px in a window of ${innerHeight}`);
          hideUnifiedTooltip();
          // Leaving before the text arrives shows nothing afterwards
          delete wowheadTooltipCache[item.id]; show(at); hideUnifiedTooltip(); await new Promise(r => setTimeout(r, 90)); if (tt.style.display === 'block') bad.push(`${kind}: shows up after the pointer has left`);
        }
        // Without an answer our own text shows, and stays
        for (const f of [async () => { throw new Error('offline'); }, () => new Promise(r => setTimeout(() => r({ ok: true, json: async () => ({ tooltip: 'too late' }) }), TOOLTIP_WAIT_MS + 200))]) {
          delete wowheadTooltipCache[item.id]; delete wowheadTooltipLoads[item.id]; window.fetch = f; showItemTooltip({ clientX: 400, clientY: 300 }, item); await new Promise(r => setTimeout(r, TOOLTIP_WAIT_MS + 400));
          if (tt.style.display !== 'block' || !tt.innerText.includes(item.name)) bad.push('nothing shows when Wowhead does not answer'); hideUnifiedTooltip(); delete wowheadTooltipLoads[item.id];
        }
      } finally { window.fetch = realFetch; delete wowheadTooltipCache[item.id]; if (saved) wowheadTooltipCache[item.id] = saved; }
      return bad;
    });
    must(!out.length, out.join('; '));
  }],
  ['on a phone, details open in a card that is easy to close, and a tap leaves nothing behind', async () => {
    const p = await visit({ width: 390, height: 844, mobile: true });
    await choose(p, 'cfg-level', 60); await settle(p); await p.run('runUnifiedAutoBiS()'); await settle(p); await tab(p, 'gear');
    const now = () => p.run(() => ({ card: !!document.getElementById('tip-card')?.open, text: document.getElementById('tip-card-body')?.innerText || '', loose: document.getElementById('unified-tooltip').checkVisibility({ visibilityProperty: true }), picker: !!document.querySelector('.modal-overlay.open'), points: getTotalSpentPoints() }));
    const row = '#pd-slot-waist .ws-slot-info', name = await p.run(`catalog.waist.find(i => i.id === currentGear.waist).name`), closed = async (how) => must(!(await now()).card, `${how} does not close the card`);
    let s;
    // A tap changes the item and shows no loose tooltip
    await p.touch('#pd-slot-waist .ws-slot-icon-box'); s = await now(); must(s.picker, 'a tap does not open the item list'); must(!s.loose && !s.card, 'a tap leaves a tooltip on the screen');
    await p.touch('.picker-item-row:nth-child(3)', 700); s = await now(); must(s.card && s.picker, 'holding an item of the list does not show its details'); await p.touch('#tip-card-close'); await closed('the button'); must((await now()).picker, 'closing the details closed the list too');
    await p.run('closePickerModal()');
    // Holding shows the details, and does nothing else. Three ways to close them.
    for (const [how, close] of [['the button', () => p.touch('#tip-card-close')], ['a tap beside the card', () => p.touch({ x: 195, y: 30 })], ['Escape or the phone\'s back button', () => p.key('Escape')]]) {
      await p.touch(row, 700); s = await now(); must(s.card && s.text.includes(name.replace(/ of (the )?.*/, '')), `holding ${name} shows ${JSON.stringify(s)}`); must(!s.picker && !s.loose, 'holding an item does more than show its details');
      const box = await p.run(`(() => { const r = document.querySelector('.tip-card-in').getBoundingClientRect(), b = document.getElementById('tip-card-close').getBoundingClientRect(); return [r.top, r.bottom, b.height, innerHeight]; })()`);
      must(box[0] > 60 && box[1] <= box[3] + 1 && box[2] >= 44, `the card goes from ${box[0]} to ${box[1]} px, its button is ${box[2]} px high`);
      await close(); await closed(how);
    }
    // Talents: a point can be taken back without a right mouse button
    await tab(p, 'talents'); // the deepest talent of the build: nothing else needs it
    await p.run(() => { [...document.querySelectorAll('.talent-node')].filter(n => n.matches('.maxed, .partial')).pop().id = 'held-talent'; }); const before = (await now()).points;
    await p.touch('#held-talent', 700); s = await now(); must(s.card && s.points === before, 'holding a talent does not only show it');
    await p.touch('#tip-card-remove'); s = await now(); must(s.card && s.points === before - 1, `removing a point: ${before} became ${s.points}`);
    await p.touch('#tip-card-add'); s = await now(); must(s.card && s.points === before, `adding it again: ${s.points}, not ${before}`);
    await p.touch('#tip-card-close'); await closed('the button');
    // Rows of the results have no action of their own: a tap is enough
    await tab(p, 'results'); await p.touch('#ws-res-damage-body tr td'); must((await now()).card, 'a tap on a row of the results shows nothing'); await p.touch('#tip-card-close'); await closed('the button');
    noErrors(p); await p.close();
  }],
  ['consumables: the useful ones first, the beaten ones on request, and no Wowhead button on the icons', async () => {
    const p = await visit({ width: 390, height: 844, mobile: true });
    await choose(p, 'cfg-level', 60); await settle(p); await tab(p, 'buffs');
    await p.click('#set-card-consumables');
    const open = async (slot) => { await p.click(`[data-con="${slot}"]`); await sleep(200); }, close = () => p.click('#con-picker [aria-label="Close"]');
    const look = () => p.run(() => ({ food: document.querySelectorAll('#con-picker [data-id]:not([data-id=""])').length, foods: Object.values(buffsCatalog).filter(b => b.category === 'food' && (!b.classes || b.classes.includes(activeCharacterClass))).length,
      wh: document.querySelectorAll('.con-row a, #con-picker a, .ws-buff-tile a').length, button: document.getElementById('con-picker-more').innerText, text: document.getElementById('con-picker').innerText }));
    await p.run(`for (const b of Object.values(buffsCatalog)) if (b.category === 'food') delete activeBuffs[b.id]; renderBuffsView()`);
    await open('food'); const few = await look();
    must(few.food > 0 && few.food < few.foods / 3, `${few.food} of ${few.foods} foods show at first`); must(!few.wh, `${few.wh} Wowhead links are on the icons`);
    must(few.button.includes(`${few.foods - few.food} more`), `the button says "${few.button}"`);
    // Every slot that shows has something useful, the others wait behind the button, and none is lost
    const rows = await p.run(() => { const c = judgeConsumables(60), slots = [...document.querySelectorAll('[data-con]')].map(e => e.dataset.con), all = Object.values(buffsCatalog).filter(b => CONSUMABLE_CATEGORIES.includes(b.category) && (!b.classes || b.classes.includes(activeCharacterClass)));
      return { useless: slots.filter(s => conOptions(s).every(b => c.hidden.has(b.id) && !activeBuffs[b.id])), missing: [...new Set(all.filter(b => !c.hidden.has(b.id)).map(conSlot))].filter(s => !slots.includes(s)), homeless: (() => { const known = Object.values(CON_SECTIONS).flat().flatMap(([, x]) => x.map(y => y[0])); return [...new Set(Object.values(buffsCatalog).filter(b => CONSUMABLE_CATEGORIES.includes(b.category)).map(conSlot))].filter(s => !known.includes(s)); })() }; });
    none(rows.useless, 'slots of no use show'); none(rows.missing, 'useful slots do not show'); none(rows.homeless, 'consumables without a slot');
    // Scrolls add up with everything else: the best one for each useful stat shows
    const scrolls = await p.run(() => { const c = judgeConsumables(60); return Object.values(buffsCatalog).filter(b => b.category === 'scroll' && !c.hidden.has(b.id)).map(b => b.name); });
    must(['Strength', 'Agility'].every(w => scrolls.filter(n => n.includes(w)).length === 1), `scrolls that show: ${scrolls}`);
    await p.click('#con-picker-more'); const all = await look(); must(all.food === all.foods, `after asking for more: ${all.food} of ${all.foods} foods`); await close();
    // What is chosen always shows, even when something better exists
    const weak = await p.run(() => { const id = [...judgeConsumables(60).hidden].find(id => buffsCatalog[id].category === 'food' && (buffsCatalog[id].level || 1) <= 60); toggleBuff(id); return { id, name: buffsCatalog[id].name }; });
    must((await p.run(`document.querySelector('[data-con="food"]').innerText`)).includes(weak.name), 'the row does not name the chosen food');
    await open('food'); const one = await look(); must(one.food === few.food + 1, `with a weaker food chosen ${one.food} show, not ${few.food + 1}`);
    // Choosing another replaces it, and None clears the slot
    const best = await p.run(`document.querySelector('#con-picker [data-id]:not([data-id=""])').dataset.id`); await p.click(`#con-picker [data-id="${best}"]`); must(await p.run(`Boolean(activeBuffs['${best}']) && !activeBuffs['${weak.id}'] && !document.getElementById('con-picker').open`), 'choosing a food did not replace the other');
    await open('food'); await p.click('#con-picker [data-id=""]'); must(await p.run(`!Object.keys(activeBuffs).some(id => activeBuffs[id] && buffsCatalog[id]?.category === 'food')`), 'None leaves a food'); await open('food');
    // Every hidden food you could eat has one that shows and is at least as good in every stat, or gives nothing
    const wrong = await p.run(() => { const c = judgeConsumables(60); return [...c.hidden].filter(id => buffsCatalog[id].category === 'food' && c.worth[id].score > 0 && !Object.values(buffsCatalog).some(o => o.category === 'food' && !c.hidden.has(o.id) && (c.worth[o.id].score > 2 * c.worth[id].score || Object.keys(c.worth[id].parts).every(k => (c.worth[o.id].parts[k] || 0) >= c.worth[id].parts[k])))); });
    none(wrong, 'foods hidden without a better one');
    await p.touch('#con-picker [data-id]:not([data-id=""])', 700); must(await p.run(`document.getElementById('tip-card').open && !document.getElementById('tip-card-wowhead').hidden`), 'holding a food does not offer Wowhead');
    noErrors(p); await p.close();
  }],
  ['tooltips and item lists show the drop chance per kill', async () => {
    const p = await visit({}), r = await p.run(async () => {
      const item = Object.values(catalog).flat().find(i => i.id === 13372), l = dropLines(item)[0], own = buildFullWowheadTooltipHtml(item, '<div>x</div>'), badge = getSourceBadgeHtml(item);
      return { l, own, badge, loaded: Object.values(catalog).flat().filter(i => (i.obtainSources || []).some(s => s.drop && s.drop.kills)).length };
    });
    must(r.loaded > 900, `only ${r.loaded} items have a measured drop chance on the page`);
    must(r.l && /^[\d.]+% \(\d+ kills\)$/.test(r.l.text) && r.own.includes(`Counted by players: Ramstein the Gorger ${r.l.text}`), `the tooltip of Slavedriver's Cane has no drop chance`);
    must(/>[\d.]+% drop · Dungeon: Stratholme \(Ramstein the Gorger\)</.test(r.badge), `its source in the lists reads "${r.badge.replace(/<[^>]*>/g, '')}"`);
  }],
  ['item tooltips count the worn pieces of a set', async () => {
    const text = await main.run(() => {
      const saved = { ...currentGear }, wowhead = '<span class="q"><a href="#">Test Set</a> (0/3)</span><div><span><!--si101:201--><a href="#">One</a></span><span><!--si102--><a href="#">Two</a></span><span><!--si103--><a href="#">Three</a></span></div><span>(2) Set : <a href="#">Two pieces</a></span><span>(3) Set : <a href="#">Three pieces</a></span>';
      try { currentGear.head = 201; currentGear.hands = 102; const e = document.createElement('div'); e.innerHTML = buildFullWowheadTooltipHtml({ id: 201 }, wowhead); return [e.textContent, e.querySelectorAll('span.tt-green').length]; } finally { Object.assign(currentGear, saved); }
    });
    must(text[0].includes('(2/3)') && text[1] === 1 && text[0].includes('(3) Set'), `two of three pieces worn shows "${text[0].slice(0, 90)}" with ${text[1]} active bonuses`);
  }],
  ['changing gear or talents updates the DPS without pressing Simulate', async () => {
    const p = main; await warrior60(p); await autoBuild(p); const full = await dps(p);
    await p.click('#pd-slot-mainhand .ws-slot-clear-btn'); await settle(p); const bare = await dps(p); must(bare < full * 0.8, `without a weapon the DPS shows ${bare}, with one ${full}`);
    await autoBuild(p); const again = await dps(p); await tab(p, 'talents'); await p.click(`[onclick^="resetAllTalents"]`); await settle(p); must(await dps(p) < again, 'removing all talents did not lower the DPS'); await tab(p, 'gear');
  }],
  ['the item list agrees with Auto-Build: what it put on is at the top of its list', async () => {
    // A single score used to count hit above the cap and forget set bonuses: a Frost Mage's best shoulders were 15th in their list
    const p = main; await choose(p, 'cfg-active-class', 'mage'); await choose(p, 'cfg-level', 60); await settle(p);
    await p.run(`(() => { const s = document.getElementById('tal-strategy-select'); s.value = 'frost'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await settle(p); await p.run('autoEquipLevelingBiS()'); await settle(p);
    const low = JSON.parse(await p.run(`JSON.stringify(['head', 'neck', 'shoulders', 'back', 'wrist', 'waist', 'legs', 'feet'].map(slot => { activeSlotPicking = slot; modalSourceFilter = 'all'; document.getElementById('modal-search-input').value = ''; renderModalItems();
      const rows = [...document.querySelectorAll('#modal-items-container .picker-item-row')].slice(1), name = catalog[slot].find(i => i.id === currentGear[slot]).name; activeSlotPicking = null;
      return [slot, name, rows.findIndex(r => r.innerText.includes(name)) + 1]; }).filter(x => x[2] < 1 || x[2] > 2))`));
    must(!low.length, low.map(x => `${x[0]}: ${x[1]} is number ${x[2]}`).join(', '));
  }],
  ['enchants: auto-enchant and the enchant picker', async () => {
    const p = main; await warrior60(p); await autoBuild(p); await p.run('clearAllEnchants()'); await settle(p); const bare = await dps(p);
    await tab(p, 'gear'); await p.click('#btn-gear-actions'); await p.click(`[onclick^="autoEnchantAllSlots"]`); await settle(p); must(await dps(p) > bare, `the result does not follow the enchants: ${bare}, then ${await dps(p)}`);
    const n = await p.run(`Object.values(currentEnchants).filter(Boolean).length`); must(n >= 6, `only ${n} enchants`);
    await p.click('#pd-slot-chest .ws-slot-enchant-btn');
    must(await p.run(`document.querySelectorAll('#modal-enchants-container .picker-item-row').length`) > 2, 'the enchant picker is empty');
    await p.key('Escape');
    return n + ' enchants';
  }],
  ['Simulate button and every results tab', async () => {
    const p = main; await p.click('#btn-simulate'); await sleep(200); await settle(p); await tab(p, 'results');
    const empty = [];
    for (const t of ['damage', 'threat', 'buffs', 'casts', 'resources', 'timeline', 'log', 'scenarios', 'attributes']) {
      await p.click('#ws-rtab-' + t); await sleep(150);
      const pane = await p.run((t) => { const e = document.getElementById(t === 'scenarios' ? 'view-scenarios' : t === 'attributes' ? 'view-attributes' : 'ws-rp-' + t) || document.getElementById('view-results'); return { shown: e.checkVisibility(), words: e.innerText.trim().length, bad: e.innerText.match(/\b(NaN|undefined|Infinity|\[object Object\])\b/)?.[0] }; }, t);
      if (!pane.shown || pane.words < 40) empty.push(`${t} is empty`); if (pane.bad) empty.push(`${t} shows "${pane.bad}"`);
    }
    none(empty, 'bad tabs'); return '9 tabs';
  }],
  ['legacy perk Talented: points come up to 5 levels earlier, 51 stays the most, and it is remembered', async () => {
    const p = await visit(), problems = [];
    const points = () => p.run(() => [maxTalentPoints, getTotalSpentPoints()]);
    for (const [rank, level, want] of [[0, 9, 0], [0, 20, 11], [1, 9, 1], [5, 4, 0], [5, 5, 1], [5, 20, 16], [3, 57, 51], [5, 55, 51], [5, 60, 51]]) {
      await p.run((r, l) => { document.getElementById('cfg-legacy-talented').value = r; document.getElementById('cfg-level').value = l; onLegacyTalentedChanged(); }, String(rank), level);
      const [max, spent] = await points(); if (max !== want || spent !== want) problems.push(`rank ${rank} at level ${level}: ${max} points, ${spent} spent, not ${want}`);
    }
    const kept = await p.run(() => { saveUserSettings(); document.getElementById('cfg-legacy-talented').value = '0'; loadUserSettings(); return legacyTalentedRank(); }); if (kept !== 5) problems.push(`the saved rank came back as ${kept}`);
    const early = await p.run(() => { document.getElementById('cfg-legacy-talented').value = '0'; setLegacyTalentedFrom(14, 20); return legacyTalentedRank(); }); if (early !== 3) problems.push(`14 points at level 20 means rank 3, not ${early}`);
    none(problems, 'talent points');
  }],
  ['talent text shows what a bonus is worth at your level', async () => {
    const p = await visit();
    const text = await p.run(() => { document.getElementById('cfg-active-class').value = 'paladin'; onClassSelected('paladin'); document.getElementById('cfg-level').value = 60; onLevelChanged(); const t = talentTrees[0].talents.find(x => x.fieldName === 'oathOfLight'); return getTalentRankDescription(t, 1); });
    none([600, 350, 600].every(n => text.includes(`up to ${n}`)) && !/up to 0/.test(text) ? [] : [text], 'Oath of Light');
  }],
  ['healers: graded on healing only, and one click shows a 3-minute raid boss', async () => {
    const p = await visit(), problems = [];
    await p.run(() => { document.getElementById('cfg-active-class').value = 'priest'; onClassSelected('priest'); document.getElementById('cfg-level').value = 60; onLevelChanged(); }); await settle(p);
    await pickSpec(p, 'holy'); await settle(p); await autoBuild(p);
    const suite = await p.run(() => ({ score: suiteResultsData.composite_score, own: suiteResultsData.results.filter(r => /healing/.test(r.category)).map(r => r.score) }));
    if (Math.abs(suite.score - suite.own.reduce((a, b) => a + b, 0) / suite.own.length) > 1 || suite.score < 50) problems.push(`grade ${suite.score} from healing scores ${suite.own}`);
    await tab(p, 'results'); await p.click('#heal-raid-fight'); await settle(p);
    const now = await p.run(() => [latestSimData.healing.group, getCurrentFightDuration(), Boolean(document.getElementById('heal-raid-fight'))]);
    if (now[0] !== 'raid' || now[1] !== 180 || now[2]) problems.push(`after the click: ${now}`);
    none(problems, 'healer results');
  }],
  ['a newer simulation stops the older one, and whoever waits for the older one gets the newer result', async () => {
    const p = main; await warrior60(p); await choose(p, 'cfg-iterations', 2000); await settle(p);
    const out = await p.run(async () => {
      const real = simulateCombatInBrowser, fights = []; simulateCombatInBrowser = async (...a) => { const r = await real(...a); fights.push(r.iterations); return r; };
      try { const older = runSimulation(); await new Promise(r => setTimeout(r, 60)); document.getElementById('cfg-duration').value = 45; const newer = runSimulation(); await older; const shown = latestSimData.fight_duration; await newer; return { fights, shown }; }
      finally { simulateCombatInBrowser = real; }
    });
    must(Math.min(...out.fights) < 2000 && Math.max(...out.fights) === 2000, `both ran ${out.fights} fights`); must(out.shown === 45, `the older one ended with the result of a ${out.shown} s fight`);
    return `stopped after ${Math.min(...out.fights)} fights`;
  }],
  ['talents: add, remove and reset points', async () => {
    const p = main; await warrior60(p); await tab(p, 'talents');
    const spent = () => p.run('getTotalSpentPoints()');
    await p.click(`[onclick^="resetAllTalents"]`); await settle(p); must(await spent() === 0, 'reset left points spent');
    await p.click('.talent-node.available'); must(await spent() === 1, 'a click did not add a point');
    await p.run(`document.querySelector('.talent-node.partial, .talent-node.maxed').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`); must(await spent() === 0, 'a right click did not remove it');
    must(await p.run(`document.querySelectorAll('.talent-node').length`) > 40, 'talents are missing');
  }],
  ['buffs change stats and can be switched off', async () => {
    const p = main; await tab(p, 'buffs'); const ap = () => p.run(`parseFloat(document.getElementById('ws-sb-ap').innerText.replace(/,/g, ''))`);
    await p.run(`Object.keys(activeBuffs).filter(k => activeBuffs[k]).forEach(k => toggleBuff(k))`); await settle(p); const none_ = await ap();
    const id = await p.run(`Object.values(buffsCatalog).flat().find(b => /blessing of might/i.test(b.name || '')).id`);
    await p.run((id) => toggleBuff(id), id); await settle(p); const on = await ap(); must(on > none_, `Blessing of Might left attack power at ${on}`);
    await p.run((id) => toggleBuff(id), id); await settle(p); must(await ap() === none_, 'switching it off did not restore attack power');
    return `+${on - none_} attack power`;
  }],
  ['rotation: switching an ability off changes the result', async () => {
    const p = main; await warrior60(p); await autoBuild(p); await tab(p, 'rotation');
    const rows = await p.run(`document.querySelectorAll('[onclick^="wsAplToggleAction"]').length`); must(rows > 1, 'the rotation is empty');
    const on = () => p.run(`currentRotation.filter(s => s.enabled !== false).length`), before = await on();
    const toggle = () => p.run(`[...document.querySelectorAll('[onclick^="wsAplToggleAction"]')].find(e => e.checkVisibility()).click()`);
    await toggle(); await settle(p); must(await on() === before - 1, 'the ability stayed on');
    await toggle(); await settle(p); must(await on() === before, 'the ability stayed off');
    return rows + ' actions';
  }],
  ['rotation editor: a cast before the pull, a wait, a sequence and a variable reach the simulator', async () => {
    const p = main; await tab(p, 'rotation');
    const click = (sel) => p.run((q) => { const e = [...document.querySelectorAll(q)].find(x => x.checkVisibility()); if (!e) throw new Error('nothing to click: ' + q); e.click(); }, sel);
    const pick = (sel, value) => p.run((q, v) => { const e = [...document.querySelectorAll(q)].filter(x => x.checkVisibility()).pop(); if (!e) throw new Error('not found: ' + q); e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); }, sel, value);
    const flat = () => p.run(`currentRotation.map(s => ({ type: s.actionType, prepull: s.prepull, wait: s.wait, spells: s.spells, cond: s.condTree }))`);
    await click(`[onclick="wsAplResetToDefault()"]`); await settle(p); const fresh = JSON.stringify(await flat());
    await click('[data-apl-tab="prepull"]'); await click('[onclick="wsAplAddPrepull()"]'); await pick('[aria-label="Seconds before the pull"]', 3);
    await click('[data-apl-tab="priority"]');
    await click(`[onclick="wsAplAddPriorityAction('cast')"]`); await pick('#ws-apl-priority-list [aria-label="Action type"]', 'wait'); await pick('[aria-label="Seconds to wait"]', 2);
    await pick('#ws-apl-priority-list [aria-label="Condition"]', 'compare'); await pick('#ws-apl-priority-list [aria-label="Number or variable"]', 'mana_reserve_pct');
    await click(`[onclick="wsAplAddPriorityAction('cast')"]`); await pick('#ws-apl-priority-list [aria-label="Action type"]', 'sequence');
    const steps = await flat(), wait = steps.find(s => s.type === 'wait');
    must(steps.some(s => s.prepull === 3), 'the cast before the pull is missing'); must(wait && wait.wait === 2, 'the wait is missing'); must(wait.cond.val === 15, `the variable counted as ${wait.cond.val}, not 15`);
    must(steps.some(s => s.type === 'sequence' && s.spells.length === 2), 'the sequence is missing');
    await settle(p); must(await p.run(`document.querySelector('.ws-apl-subtabs').scrollWidth <= document.documentElement.clientWidth`), 'the tabs are wider than the page');
    await click(`[onclick="wsAplResetToDefault()"]`); await settle(p); must(JSON.stringify(await flat()) === fresh, 'reset left them in');
    await click('[data-apl-tab="groups"]');
  }],
  ['rotation editor: a spell is chosen by its icon and its rank on its own', async () => {
    const p = await visit(); await choose(p, 'cfg-active-class', 'shaman'); await choose(p, 'cfg-level', 53); await settle(p); await pickSpec(p, 'elemental'); await settle(p); await tab(p, 'rotation');
    await p.run(() => { currentRotation = [{ spellId: 403, condition: 'on_cd', enabled: true, actionType: 'cast' }]; wsRenderAplFromExternal(); wsFlattenAplToCurrentRotation(); wsSwitchAplSubTab('groups'); }); await settle(p);
    const row = '#ws-apl-groups-container .ws-apl-card ', step = () => p.run(`currentRotation.find(s => !s.prepull && !JSON.stringify(s.condTree || '').includes('target_count'))`), high = await precise(p);
    await p.click(row + '.ws-spell-btn');
    const list = await p.run(`[...document.querySelectorAll('#ws-spell-picker [data-id]')].map(e => ({ name: e.textContent.trim(), icon: /\\.jpg/.test(e.querySelector('img').src) }))`), names = list.map(x => x.name);
    must(list.length > 15 && list.every(x => x.icon), 'spells without an icon'); must(new Set(names).size === names.length && names.filter(n => n === 'Healing Wave').length === 1, 'a spell is listed twice'); must(!names.some(n => /Rank/.test(n)), 'ranks are still in the list');
    await p.run(`(e => { e.value = 'shock'; e.dispatchEvent(new Event('input', { bubbles: true })); })(document.querySelector('#ws-spell-picker input'))`); must(/^(\w+ Shock\s*){3}$/.test(await text(p, '#ws-spell-picker .ws-spell-grid')), 'the search finds ' + await text(p, '#ws-spell-picker .ws-spell-grid'));
    await p.click('#ws-spell-picker [data-id="8045"]'); await settle(p); must((await step()).spellId === 8045 && !(await p.run(`document.querySelector('#ws-spell-picker').open`)), 'the chosen spell is not in the rotation');
    await p.click(row + '.ws-spell-btn'); await p.click('#ws-spell-picker [data-id="403"]'); await settle(p);
    const rank = (n) => p.run((q, n) => { const e = document.querySelector(q); e.value = n; e.dispatchEvent(new Event('change', { bubbles: true })); }, row + '[aria-label="Rank"]', n);
    await rank(2); await settle(p); const low = await precise(p); must((await step()).rank === 2 && low < high * 0.8, `rank 2 does ${low} DPS, the highest ${high}`);
    await p.run('wsRenderAplFromExternal()'); must(await p.run(`[...document.querySelectorAll('#ws-apl-groups-container [data-spell="403"]')].some(e => e.parentElement.querySelector('[aria-label="Rank"]').value === '2')`) && (await step()).rank === 2, 'the rank is lost');
    await p.run(() => { currentRotation = currentRotation.filter(s => s.spellId === 403); wsRenderAplFromExternal(); }); await sleep(200);
    await p.click(row + '.ws-spell-btn'); await p.click('#ws-spell-picker [data-id="8045"]'); await settle(p); must(!(await step()).rank, 'another spell keeps the old rank');
    const note = `${list.length} spells, ${high} DPS, ${low} with rank 2`; await p.close(); return note;
  }],
  ['shaman: the imbue and the totems are part of the rotation, and older setups keep their imbue', async () => {
    const p = await visit();
    await choose(p, 'cfg-active-class', 'shaman'); await choose(p, 'cfg-level', 53); await settle(p); await pickSpec(p, 'enhancement'); await settle(p);
    await tab(p, 'buffs'); must(!/weapon imbue/i.test(await text(p, '#view-buffs')), 'Settings still has an imbue');
    await tab(p, 'rotation'); must(!/active weapon imbue|active totems/i.test(await text(p, '#view-rotation')), 'the rotation tab still has a separate imbue or totem panel');
    await p.run(() => wsSwitchAplSubTab('prepull')); await sleep(200);
    const imbues = () => p.run(`currentRotation.filter(s => IMBUE_SPELLS[s.spellId]).map(s => IMBUE_SPELLS[s.spellId]).join()`);
    const spells = () => p.run(`[...document.querySelectorAll('#ws-apl-prepull-list .ws-spell-btn')].map(e => e.textContent.trim())`), shown = await spells();
    must(/Windfury Weapon|Flametongue Weapon|Rockbiter Weapon/.test(shown[0]) && shown.slice(1).some(t => /Totem/.test(t)), 'before the pull it shows ' + shown.join(', '));
    const dpsWith = async (id) => { await p.click('#ws-apl-prepull-list .ws-spell-btn'); if (await p.run(`document.querySelector('#ws-apl-prepull-list .ws-spell-btn').dataset.spell`) === String(id)) await p.key('Escape'); else await p.click(`#ws-spell-picker [data-id="${id}"]`); await settle(p); return precise(p); };
    const wind = await dpsWith(8232), frost = await dpsWith(8033);
    must(await imbues() === 'FrostbrandWeapon' && Math.abs(wind / frost - 1) > 0.02, `choosing another imbue changed nothing: ${wind} and ${frost}`);
    await p.run(() => wsSwitchAplSubTab('groups')); await sleep(200); await p.click('#ws-apl-groups-container .ws-spell-btn'); const offered = await text(p, '#ws-spell-picker'); await p.key('Escape');
    must(/Totem/.test(offered) && !offered.includes('Frostbrand Weapon'), 'an imbue is offered during the fight');
    await p.run(() => autoOptimizeRotationForCurrentGear(true)); await settle(p); must(/^\w+$/.test(await imbues()) && await imbues() !== 'FrostbrandWeapon', 'after optimizing the imbues are: ' + await imbues());
    await p.run(() => { const c = JSON.parse(localStorage.getItem(STORAGE_KEY)); c.imbue = 'RockbiterWeapon'; c.customRotation = c.customRotation.filter(s => !IMBUE_SPELLS[s.spellId]); localStorage.setItem(STORAGE_KEY, JSON.stringify(c)); currentRotation = []; loadUserSettings(); });
    must(await imbues() === 'RockbiterWeapon', 'an older setup lost its imbue');
    await pickSpec(p, 'tank'); await settle(p); must(await imbues() === 'RockbiterWeapon', 'the tank has ' + await imbues());
    noErrors(p); await p.close(); return `${shown.length} casts before the pull`;
  }],
  ['zones and creatures: every zone can be chosen, a dungeon fills in its creatures, and gear scores follow', async () => {
    const p = main; await goalCard(p); const goal = async (k) => { await p.click(`[data-goal="${k}"]`); await settle(p); }; await goal('world');
    const mob = () => p.run(`document.getElementById('ws-enc-mobtype').value`), score = (id, slot) => p.run(`calculateItemScore(Object.values(catalog).flat().find(i => i.id === ${id}), 60, { slotContext: '${slot}', ignoreSourceFilters: true }).score`);
    let places = 0; for (const k of ['dungeon', 'raid', 'pvp', 'world']) { await goal(k); places += await p.run(`document.querySelectorAll('#ws-enc-zone option').length`); } must(places > 110, `only ${places} places`);
    await choose(p, 'ws-enc-zone', 'none'); await choose(p, 'ws-enc-mobtype', 'none'); const before = await score(19120, 'trinket1');
    await choose(p, 'ws-enc-zone', '331'); must(await score(19120, 'trinket1') > before, 'Rune of the Guard Captain is not better in Ashenvale'); must(await mob() === 'none', 'Ashenvale filled in creatures');
    await goal('dungeon'); await choose(p, 'ws-enc-zone', '2017'); must(await mob() === 'undead', 'Stratholme did not fill in undead');
    must(/dungeon bosses.*haunted areas.*fighting undead/.test(await p.run(`document.getElementById('gear-conditions').innerText`)), 'the encounter does not say what gear is scored for'); must(/Dungeon, Stratholme/.test(await p.run(`document.getElementById('goal-fight').textContent`)), 'the gear tab does not name the goal');
    const sent = await p.run(`(({ areas, mob_type }) => ({ areas, mob_type }))(buildSimRequest())`); must(sent.mob_type === 'undead' && sent.areas.includes('haunted'), `the simulation got ${JSON.stringify(sent)}`);
    await goal('world'); await choose(p, 'ws-enc-zone', '331'); must(await mob() === 'none', 'the undead of Stratholme stayed in Ashenvale');
    must(await p.run(`situationalHtml(Object.values(catalog).flat().find(i => i.id === 19120))`).then(t => /\+28 Attack Power in forests and grassland \(counted\)/.test(t)), 'the item does not say what it gives in a forest');
    await choose(p, 'ws-enc-mobtype', 'beast'); await choose(p, 'ws-enc-zone', 'none'); must(await mob() === 'beast', 'a chosen enemy was lost with the zone');
    await choose(p, 'ws-enc-mobtype', 'none'); await settle(p); must(!/undead|beasts|areas/.test(await p.run(`document.getElementById('gear-conditions').innerText`)), 'the note stays without conditions');
  }],
  ['Settings has four cards, and goal and encounter are one fight', async () => {
    const p = await visit({}); await warrior60(p); await tab(p, 'buffs');
    const pressed = () => p.run(`document.querySelector('[data-goal][aria-pressed="true"]').dataset.goal`), preset = () => p.run(`document.getElementById('ws-enc-preset').value`), text = (id) => p.run(`document.getElementById('${id}').innerText`), seen = (id) => p.run(`document.getElementById('${id}').checkVisibility()`);
    for (const c of ['character', 'encounter', 'consumables', 'buffs']) { await p.click('#set-card-' + c); must(await p.run(`[...document.querySelectorAll('.set-panel')].filter(e => e.checkVisibility()).map(e => e.id).join()`) === 'set-' + c, `the ${c} card shows something else`); }
    await p.click('#set-buffs .ws-buff-tile'); must(/1 buff /.test(await text('set-card-buffs')), `the card says ${await text('set-card-buffs')}`);
    const goal = async (g) => { await p.click('#set-card-character'); await p.click(`[data-goal="${g}"]`); await settle(p); await p.click('#set-card-encounter'); };
    await p.click('#set-card-character'); must(await seen('goal-bar') && await p.run(`document.getElementById('set-character').contains(document.getElementById('goal-bar'))`), 'the goal is not part of the character'); await p.click('#set-card-encounter'); must(!await seen('goal-bar'), 'the goal is asked for twice');
    // The encounter menu only has the fights of the goal, so the two cannot disagree
    const fights = () => p.run(`[...document.getElementById('ws-enc-preset').options].filter(o => !o.hidden).map(o => o.value).join()`);
    for (const [g, list] of [['world', 'st_static,st_move'], ['raid', 'raid_boss,adds,onyxia,umbrinoth'], ['dungeon', 'dungeon_boss,cleave_2,pack_3,aoe_5']]) { await goal(g); must(await fights() === list, `${g} offers ${await fights()}`); }
    for (const [e, goal_, kind] of [['pvp', 'pvp', 'PvP'], ['raid_boss', 'raid', 'Raid'], ['st_static', 'world', 'World'], ['pack_3', 'dungeon', 'Dungeon']]) { await goal(goal_); await choose(p, 'ws-enc-preset', e); await settle(p); must(await pressed() === goal_ && await preset() === e && (await text('set-card-character')).includes(kind), `the encounter ${e} goes with ${await pressed()}: ${await text('set-card-encounter')}`); }
    must(await p.run(`gearGoal().fight`) === 'packs', 'the dungeon groups were forgotten');
    await goal('world'); await goal('dungeon'); must(await preset() === 'pack_3', `dungeon groups are simulated as ${await preset()}`); await choose(p, 'ws-enc-preset', 'dungeon_boss'); await settle(p); must(await preset() === 'dungeon_boss', `a dungeon boss is simulated as ${await preset()}`);
    // A fight changed by hand says so everywhere, and one click brings the usual one back
    await choose(p, 'ws-enc-target-lvl', '3'); await settle(p); must(await preset() === 'custom' && await pressed() === 'dungeon' && await seen('fight-custom') && /3 levels above/.test(await text('gear-conditions')), `after a change by hand: ${await preset()}, ${await text('gear-conditions')}`);
    await p.click('#fight-custom button'); await settle(p); must(await preset() === 'dungeon_boss' && !await seen('fight-custom'), 'the usual fight did not come back');
    // Resistances and bleeds reach the simulation
    await choose(p, 'ws-enc-res-fire', 100); await p.click('#ws-enc-bleed'); await settle(p); must(await p.run(`(r => r.target_resistances.Fire === 100 && r.target_bleed_immune)(buildSimRequest())`) && await preset() === 'custom', 'resistances or bleed immunity did not arrive');
    // Everything is still there after a reload
    await p.run('location.reload()'); await sleep(1500); await p.until(`typeof isInitializing !== 'undefined' && !isInitializing`, 20000); await settle(p); await tab(p, 'buffs');
    must(await preset() === 'custom' && await pressed() === 'dungeon' && await p.run(`document.getElementById('ws-enc-res-fire').value`) === '100' && await seen('set-encounter'), 'the fight is lost after a reload');
    // Each card saves its own part
    await p.run(`document.getElementById('ws-saved-enc-name').value = 'Fire dungeon'`); await p.click('[onclick^="wsSaveEncounterProfile"]'); await goal('pvp'); await p.click('#ws-saved-encounters-list button'); await settle(p);
    must(await pressed() === 'dungeon' && await p.run(`document.getElementById('ws-enc-res-fire').value`) === '100', 'a saved encounter does not come back');
    await p.click('#set-card-consumables'); await p.click('#con-right .con-row'); await sleep(200); await p.click('#con-picker [data-id]:not([data-id=""])'); const eaten = await text('set-card-consumables');
    await p.run(`document.getElementById('ws-saved-settings-name').value = 'Dinner'`); await p.click('[onclick^="wsSaveCurrentSettingsProfile"]'); await p.run(`applyBuffPreset('unbuffed')`); must(/None/.test(await text('set-card-consumables')) && /1 buff /.test(await text('set-card-buffs')), 'clearing the consumables does not leave the buffs alone');
    await p.click('#ws-saved-settings-list button'); await settle(p); must(await text('set-card-consumables') === eaten && /1 buff /.test(await text('set-card-buffs')) && await pressed() === 'dungeon', `saved consumables came back as ${await text('set-card-consumables')}`);
    await p.click('#set-card-buffs'); must(!/Dinner/.test(await text('ws-saved-settings-list')), 'saved consumables are listed under buffs');
    noErrors(p); await p.close();
  }],
  ['only the gear is above the gear: the goal is in Settings, who you are too, and there is one import', async () => {
    const wrong = [];
    for (const phone of [false, true]) {
      const p = await visit(phone ? { width: 390, height: 844, mobile: true } : {}), on = phone ? 'phone' : 'computer', need = (ok, message) => ok || wrong.push(`${on}: ${message}`), seen = (q) => p.run((q) => !!document.querySelector(q)?.checkVisibility(), q);
      for (const t of ['gear', 'talents', 'rotation', 'results']) { await tab(p, t); need(!await seen('#goal-bar'), `the goal takes room on ${t}`); }
      await goalCard(p); need(await seen('#goal-bar') && await seen('#set-character'), 'the button on the gear tab does not lead to the goal'); await p.click('[data-goal="pvp"]'); await settle(p); await tab(p, 'gear'); need(/PvP/.test(await text(p, '#goal-fight')), `the gear tab says "${await text(p, '#goal-fight')}"`);
      const drawer = async () => { if (phone) { await p.run('wsToggleMobileSidebar(true)'); await sleep(400); } };
      const who = phone ? '#ws-mob-spec-lbl' : '#id-open'; await drawer(); need(!await seen('.ws-sidebar #cfg-level') && await seen('#res-dps'), 'level and class still take room in the left column'); need(await seen('#btn-simulate') === !phone, phone ? 'the drawer repeats the bar at the top' : 'no Simulate button'); if (phone) { await p.key('Escape'); await p.run('wsToggleMobileSidebar(false)'); await sleep(400); } need(/Level \d+/.test(await text(p, who)), `it says "${await text(p, who)}"`);
      await p.click(who); await sleep(200); await p.click('#char-menu-edit'); await sleep(400); for (const q of ['#cfg-level', '#cfg-active-faction', '#cfg-active-class', '#cfg-active-race', '#class-specs-list', '#cfg-weapon-style', '#char-row-weights', '#btn-open-character', '#char-row-builds', '#char-row-limits']) need(await seen('#set-character ' + q), `${q} is not in the Character card`);
      await p.click('#char-row-weights'); await sleep(200); need(await p.run(`!!document.querySelector('.modal-overlay.open, .modal.open, [id*=weights][class*=open]')`), 'the stat weights do not open'); await p.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`); await sleep(200); await tab(p, 'gear');
      const imports = await p.run(`[...document.querySelectorAll('[onclick*="openArmoryImportModal()"]')].filter(e => e.checkVisibility()).length`); need(imports === (phone ? 0 : 1), `${imports} buttons open the import`); if (phone) { await p.click('#btn-more'); await sleep(200); await p.click('[data-more="btn-open-armory"]'); await sleep(200); need(await seen('#ws-direct-armory-name'), 'More does not open the import'); await p.run('closeArmoryImportModal()'); } need(!/\bsync/i.test(await p.run('document.body.innerText')), 'something still says sync');
      await p.run('openArmoryImportModal()'); need(!await seen('#new-char-build-name') && /^Import Character$/.test(await text(p, '#armory-title')), 'the import shows more than the import'); need(await seen('#share-paste') && await seen('#import-pasted'), 'no way to paste an addon export'); await p.run(`document.getElementById('share-paste').value = 'nonsense'`); await p.click('#import-pasted'); await sleep(200); need(/none of/.test(await text(p, '#armory-import-error')), 'nothing says that the paste is not understood');
      noErrors(p); await p.close();
    }
    none(wrong, 'problems');
  }],
  ['one button for each thing to do, and a phone has them all', async () => {
    // What may be opened from two places, because both show it: the same menu or card opens, there is nothing of its own in either
    const twice = { 'openCharacterMenu(this)': 2, 'openSettingsCard(\'character\')': 2 }, sizes = {}, wrong = [];
    for (const phone of [false, true]) {
      const p = await visit(phone ? { width: 390, height: 844, mobile: true } : {}), all = sizes[phone ? 'phone' : 'computer'] = {};
      await p.run((t) => { document.getElementById('armory-json-input').value = t; return applyArmoryJsonImport(); }, fs.readFileSync(new URL('./character.json', import.meta.url), 'utf8')); await settle(p);
      const look = async () => { for (const [what, button] of await p.run(() => [...document.querySelectorAll('button[onclick], a[href], [onclick].dropdown-item')].filter(e => e.checkVisibility() && !e.closest('#apl-rotation-panel .ws-apl-card, .ws-equip-grid, dialog')).map((e, n) => [(e.getAttribute('onclick') || e.href).replace(/ ?closeGearActionsMenu\(\);?/, '').replace(/; ?onSettingChanged\(\);?/, '').replace(/; ?$/, '').trim(), e.id || e.className + e.textContent.trim().slice(0, 20)]))) (all[what] ??= new Set()).add(button); };
      for (const t of TABS) { await tab(p, t); if (t === 'buffs') for (const c of ['character', 'encounter', 'consumables', 'buffs']) { await p.click('#set-card-' + c); await look(); } else if (t === 'gear') { await p.click('#btn-gear-actions'); await look(); await p.run('closeGearActionsMenu()'); } else await look(); }
      if (phone) { const bar = await p.run(`document.getElementById('ws-mob-dps-val').textContent`), side = await p.run(`document.getElementById('res-dps').textContent.replace(/,/g, '') + ' ' + document.getElementById('res-unit-pill').textContent`); if (!/HPS/.test(bar) || Math.abs(parseFloat(bar) - parseFloat(side)) > 1) wrong.push(`the bar at the top says ${bar}, the result ${side}`);
        await p.click('.ws-mobile-topbar .ws-mob-icon-btn'); await sleep(400); await look(); await p.run('wsToggleMobileSidebar(false)'); await sleep(400); await p.click('#btn-more'); await sleep(200); for (const [what, id] of await p.run(() => [...document.querySelectorAll('#more-menu [data-more]')].filter(e => e.checkVisibility()).map(e => { const b = document.getElementById(e.dataset.more); return [b.getAttribute('onclick') || b.href, b.id]; }))) (all[what] ??= new Set()).add(id); }
      for (const [what, buttons] of Object.entries(all)) if (!/^wsApl|^wsOpenSpell|^ws(Timeline|SwitchApl)/.test(what) && buttons.size > (twice[what] || 1)) wrong.push(`${phone ? 'phone' : 'computer'}: ${what} has ${buttons.size} buttons: ${[...buttons].join(', ')}`);
      noErrors(p); await p.close();
    }
    for (const what of Object.keys(sizes.computer)) if (!sizes.phone[what] && !/^ws(Apl|OpenSpell|Timeline)/.test(what)) wrong.push(`not on a phone: ${what}`);
    none(wrong, 'problems'); return `${Object.keys(sizes.computer).length} things to do`;
  }],
  ['one goal for everything: PvP, dungeon, raid or world sets the fight, the scores, the best gear and what is saved', async () => {
    const p = await visit({}); await choose(p, 'cfg-active-class', 'mage'); await choose(p, 'cfg-level', 60); await settle(p);
    const now = () => p.run(`(({ target_level_offset, enemies, duration }) => ({ off: target_level_offset, more: enemies.length, duration }))(buildSimRequest())`), sta = () => p.run(`getEffectiveStatWeights(60).Sta || 0`), shown = (id) => p.run(`document.getElementById('${id}').checkVisibility()`);
    const pressed = () => p.run(`[...document.querySelectorAll('[data-goal][aria-pressed="true"]')].map(b => b.dataset.goal).join()`);
    must(await pressed() === 'raid', `level 60 starts with ${await pressed()}`); const raidSta = await sta(), gear = await p.run('JSON.stringify(currentGear)');
    await goalCard(p); await p.click('[data-goal="pvp"]'); await settle(p); let f = await now();
    must(await pressed() === 'pvp' && f.off === 0 && f.duration === 30, `PvP simulates ${JSON.stringify(f)}`); must(await sta() > raidSta + 0.5, 'Stamina is not worth more in PvP');
    must(await shown('ws-enc-prio'), 'PvP does not ask what counts'); await p.click('#set-card-encounter'); must(await shown('ws-enc-vs') && !await shown('ws-enc-mobtype') && !await shown('ws-enc-preset'), 'PvP shows the wrong choices'); await p.click('#set-card-character');
    must(await p.run('JSON.stringify(currentGear)') === gear, 'choosing a goal changed the gear');
    const tags = () => p.run(`[...document.querySelectorAll('.ws-slot-bis-tag')].map(e => e.textContent)`), top = (t) => t.filter(x => x === 'Top Pick').length; const raidTags = await tags(); must(raidTags.some(t => /^#\d+, \d+% of best$/.test(t)), `raid gear is still all top picks for PvP: ${raidTags.join(' / ')}`);
    const balanced = await sta(); await choose(p, 'ws-enc-prio', 'survive'); await settle(p); must(await sta() > balanced * 2, 'staying alive does not raise Stamina');
    const health = () => p.run(`Object.values(currentGear).reduce((n, id) => n + (Object.values(catalog).flat().find(i => i.id === id)?.parsedStats?.Sta || 0), 0)`), was = await health();
    await autoBuild(p); await goalCard(p); must(await health() > was, `the PvP set has ${await health()} Stamina, the raid set ${was}`); must(await pressed() === 'pvp', 'building gear lost the goal'); must(top(await tags()) > top(raidTags), `the PvP set has ${top(await tags())} top picks, raid gear had ${top(raidTags)}`);
    await p.run('location.reload()'); await sleep(1500); await p.until(`typeof isInitializing !== 'undefined' && !isInitializing`, 20000); await settle(p); await goalCard(p); f = await now();
    must(await pressed() === 'pvp' && await p.run(`document.getElementById('ws-enc-prio').value`) === 'survive' && await sta() > balanced * 2, 'the goal is lost after a reload');
    await p.click('[data-goal="dungeon"]'); await settle(p); f = await now(); must(f.off === 2 && !f.more && f.duration === 60, `a dungeon boss is ${JSON.stringify(f)}`);
    await choose(p, 'ws-enc-preset', 'cleave_2'); await settle(p); f = await now(); must(f.off === 0 && f.more === 1, `a dungeon group is ${JSON.stringify(f)}`);
    await p.click('[data-goal="raid"]'); await settle(p); f = await now(); must(f.off === 3 && f.duration === 180, `a raid boss is ${JSON.stringify(f)}`);
    await choose(p, 'ws-enc-zone', '2159'); await settle(p); must(await p.run(`document.getElementById('ws-enc-preset').value`) === 'onyxia', "Onyxia's Lair is not her fight");
    await tab(p, 'results'); await p.click('#ws-rtab-scenarios'); await sleep(300); must(await p.run(`document.querySelectorAll('#scenarios-grid-container .sc-row').length`) === 5, 'a damage dealer does not see five goals');
    await p.click('#scen-card-damage_pvp summary'); await sleep(200); await p.click('#scen-card-damage_pvp .scenario-link-btn'); await settle(p); must(await pressed() === 'pvp' && /Your goal/.test(await p.run(`document.getElementById('scen-card-damage_pvp').textContent`)), 'the goal was not taken from the results');
    noErrors(p); await p.close();
  }],
  ['item sources, weapons and professions change what is offered, never what you wear', async () => {
    const p = await visit({}); await warrior60(p); await autoBuild(p); await tab(p, 'gear'); const worn = () => p.run('JSON.stringify(currentGear)'), gear = await worn(), can = () => p.run(`Object.values(catalog).flat().filter(i => calculateItemScore(i, 60).score > 0).length`), all = await can();
    for (const id of ['dungeon', 'raid', 'quest', 'crafted', 'world', 'pvp', 'vendor', 'bop', 'primary-armor', 'other-profs']) { await p.click('#src-filter-' + id); await sleep(60); must(await worn() === gear, `${id} changed the gear`); }
    await settle(p); must(await worn() === gear, 'the sources changed the gear'); must(await can() !== all, 'the sources do not change what is offered');
    for (const id of ['quest', 'dungeon']) await p.click('#src-filter-' + id); await p.click('#btn-build-best'); await settle(p); must(await worn() !== gear, 'Build best gear does not follow the sources'); const built = await worn();
    await goalCard(p); for (const w of ['twohand', 'dual_wield', 'onehand_shield']) { await choose(p, 'cfg-weapon-style', w); await settle(p); must(await worn() === built, `${w} changed the gear`); } await choose(p, 'cfg-prof1', 'tailoring'); await settle(p); must(await p.run(`Object.values(currentGear).filter(Boolean).length`) > 0 && await p.run((b) => Object.entries(currentGear).every(([k, id]) => !id || id === b[k]), JSON.parse(built)), 'a profession put other gear on');
    await choose(p, 'cfg-active-class', 'shaman'); await settle(p); const styles = () => p.run(`[...document.getElementById('cfg-weapon-style').options].map(o => o.textContent).join()`); await pickSpec(p, 'resto'); await settle(p); must(await p.run(`document.getElementById('cfg-weapon-style').value`) === 'auto' && /^Automatic/.test(await styles()) && !/DPS|Dual/.test(await styles()), `a healer can choose ${await styles()}`);
    noErrors(p); await p.close();
  }],
  ['PvP: the class of the opponent sets the armor, the log names them, and the log fills the window', async () => {
    const p = await visit({}); await warrior60(p); await goalCard(p); await p.click('[data-goal="pvp"]'); await settle(p); await p.click('#set-card-encounter');
    const armor = async (c) => { await choose(p, 'ws-enc-vs', c); await settle(p); return Number(await p.run(`buildSimRequest().target_armor_override`)); }, mage = await armor('mage'), easy = await precise(p), warrior = await armor('warrior'), hard = await precise(p);
    must(mage > 0 && warrior > mage * 3 && hard < easy * 0.8, `mage ${mage} armor and ${easy} DPS, warrior ${warrior} and ${hard}`); must(/Warrior.*health/.test(await text(p, '#fight-targets')), `the target is "${await text(p, '#fight-targets')}"`);
    must(await p.run(`gearGoal().vs`) === 'warrior' && await p.run(`getEffectiveStatWeights(60).Armor || 0`) >= 0, 'the goal forgot the opponent'); await p.run('runSimulation()'); await settle(p);
    await tab(p, 'results'); await p.click('#ws-rtab-log'); await sleep(300); must(/\[Warrior\]/.test(await text(p, '#ws-combat-log-container')), 'the log does not name the opponent');
    const box = await p.run(`(r => ({ top: r.top, gap: innerHeight - r.bottom }))(document.querySelector('.ws-log-box').getBoundingClientRect())`); must(Math.abs(box.gap) < 45, `the log ends ${Math.round(box.gap)} px above the bottom of the window`);
    noErrors(p); await p.close();
  }],
  ['PvP: the opponent fights back, with who dies first in the results and their hits in the log', async () => {
    const p = await visit({}); await warrior60(p); must(!await p.run(`buildSimRequest().opponent`), 'a raid boss came with a PvP opponent'); await p.run('runSimulation()'); await settle(p); await tab(p, 'results');
    must(!await p.run(`document.getElementById('duel').checkVisibility()`), 'a duel is shown against a boss');
    await goalCard(p); await p.click('[data-goal="pvp"]'); await settle(p); await p.click('#set-card-encounter'); await choose(p, 'ws-enc-vs', 'mage'); await settle(p); await p.run('runSimulation()'); await settle(p); await tab(p, 'results');
    must(await p.run(`document.getElementById('duel').checkVisibility()`) && /^\d+%$/.test(await text(p, '#duel-win')) && /\d s$/.test(await text(p, '#duel-die')) && /a Mage/.test(await text(p, '#duel-title')), `the duel says "${await text(p, '#duel')}"`);
    must(/You win \d+%/.test(await text(p, '#duel-line')), 'the result on the left does not name the duel');
    must(Number(await text(p, '#ws-rkpi-dtps')) > 50, `damage taken per second in a duel: ${await text(p, '#ws-rkpi-dtps')}`);
    await p.click('#ws-rtab-log'); await sleep(300); const log = await text(p, '#ws-combat-log-container');
    must(/\[Mage\][^\n]*\[Player 1\] for \d+ (Fire|Frost|Arcane)[^\n]*Health: \d+\/\d+/.test(log.replace(/\n(?!\s*\[?\d\d)/g, ' ')), `no hit of the Mage in the log: ${log.slice(0, 400)}`); must(/is dead after|You are dead after/.test(log), 'the log does not say who died');
    must(await p.run(`document.querySelectorAll('.log-foe').length`) >= 2, 'too few attacks of the opponent');
    await fight(p, 'umbrinoth'); await settle(p); await p.run('runSimulation()'); await settle(p); must(!await p.run(`document.querySelectorAll('.log-foe').length || !document.getElementById('duel-line').hidden`), 'the opponent stayed for a raid boss');
    noErrors(p); await p.close();
  }],
  ['several enemies: presets fill them in, each can be changed, and the picked rotation uses area spells', async () => {
    const p = main; await tab(p, 'buffs');
    const sent = () => p.run(`(({ enemies, execute_pct }) => ({ enemies, execute_pct }))(buildSimRequest())`), rows = () => p.run(`document.querySelectorAll('.ws-enemy-row').length`);
    await fight(p, 'aoe_5'); await settle(p);
    let s = await sent(); must(s.enemies.length === 1 && s.enemies[0].count === 4, `the pack is ${JSON.stringify(s.enemies)}`); must(await rows() === 1, 'the pack is not shown');
    await choose(p, 'ws-enemy-count-0', 2); await choose(p, 'ws-enemy-armor-0', 1500); await choose(p, 'ws-enemy-life-0', 20); await choose(p, 'ws-enc-execute', 35); await settle(p);
    s = await sent(); must(s.enemies[0].count === 2 && s.enemies[0].armor === 1500 && s.enemies[0].life === 20 && s.execute_pct === 35, `the changes did not arrive: ${JSON.stringify(s)}`);
    await p.click('[onclick="wsAddEnemy()"]'); await settle(p); must(await rows() === 2, 'no second group'); await p.run(`document.querySelector('.ws-enemy-row button').click()`); await settle(p); must(await rows() === 1, 'the group was not removed');
    must(await p.run(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`), 'the settings are wider than the page');
    await fight(p, 'umbrinoth'); await settle(p); must(await rows() >= 3, 'Umbrinoth has no portal waves'); must(await p.run(`document.getElementById('ws-enc-target-lvl').value`) === '3', 'Umbrinoth is not a boss');
    // The rotation the page picks for a pack has a step that asks for several enemies, and none for one target
    const area = () => p.run(`currentRotation.some(s => /target_count/.test(JSON.stringify(s.condTree || '')))`);
    await choose(p, 'cfg-active-class', 'mage'); await choose(p, 'cfg-level', 60); await settle(p); await autoBuild(p); await fight(p, 'st_static'); await settle(p); must(!await area(), 'one target, but the rotation has a step for several');
    await fight(p, 'aoe_5'); await p.until(`currentRotation.some(s => /target_count/.test(JSON.stringify(s.condTree || '')))`, 20000).catch(() => {}); must(await area(), 'the rotation for five enemies has no step for them'); await settle(p);
    await choose(p, 'ws-enc-execute', 20); await choose(p, 'ws-enc-mobtype', 'none'); await fight(p, 'st_static'); await settle(p); must(await rows() === 0 && !(await sent()).enemies.length, 'the enemies stayed');
  }],
  ['a tank sees the chance of death, the worst moment and one fight with its log, and can set the damage and the healing', async () => {
    const p = await visit({}); await warrior60(p); must(!await p.run(`document.getElementById('ws-tank-settings').checkVisibility()`), 'a damage dealer sees tank settings');
    await p.run(`selectCharacterSpec('protection', true)`); await settle(p); await autoBuild(p); await tab(p, 'buffs'); await choose(p, 'cfg-duration', 180); await fight(p, 'umbrinoth');
    must(await p.run(`document.getElementById('ws-tank-hit').checkVisibility()`), 'a tank has no tank settings');
    const sent = await p.run(`(({ boss_hit, boss_swing, enemies }) => ({ boss_hit, boss_swing, enemies }))(buildSimRequest())`); must(sent.boss_hit === 5954 && sent.boss_swing === 2 && sent.enemies.some(e => e.hit === 143), `Umbrinoth's damage did not arrive: ${JSON.stringify(sent)}`);
    must(await p.run(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`), 'the settings are wider than the page');
    const death = async (hps) => { await choose(p, 'ws-heal-hps', hps); await p.run('runSimulation()'); await settle(p); return p.run(`({ death: parseFloat(document.getElementById('tank-death').textContent), title: document.getElementById('tank-curve-title').textContent, rows: document.querySelectorAll('#tank-log tbody tr').length, dtps: Number(document.getElementById('ws-rkpi-dtps').textContent) })`); };
    const weak = await death(100); await choose(p, 'ws-heal-every', 0.5); await choose(p, 'ws-heal-vary', 0); const strong = await death(20000);
    must(weak.death === 100 && /you lose/.test(weak.title), `with 100 healing per second: ${JSON.stringify(weak)}`); must(strong.death < 50 && strong.death < weak.death, `with 20,000 healing per second: ${JSON.stringify(strong)}`);
    // 200 random fights with much healing can still hold a lost one, and the page then shows that short fight
    const whole = /you lose/.test(strong.title) ? 3 : 50; must(weak.rows > 3 && strong.rows > whole && weak.dtps > 100, `the log or the damage taken is empty: ${JSON.stringify([weak, strong])}`);
    await tab(p, 'results'); must(await p.run(`document.querySelector('#tank-curve path').getBoundingClientRect().width > 100`), 'no health curve'); must(await p.run(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`), 'the results are wider than the page');
  }],
  ['the Movement tab plays the fight: distances, casts, pets, speeds and the time slider', async () => {
    const p = await visit({}); await choose(p, 'cfg-active-class', 'hunter'); await settle(p); await choose(p, 'cfg-level', 60); await settle(p); await autoBuild(p); await choose(p, 'cfg-duration', 30); await settle(p); await sleep(1500);
    const see = (id) => p.run(`document.getElementById('${id}').checkVisibility()`), open = async () => { await tab(p, 'results'); await p.click('#ws-rtab-movement'); await sleep(300); };
    const readout = () => p.run(`['time', 'yards', 'zone'].map(k => document.getElementById('ws-mv-' + k).textContent)`), sim = async () => { await p.run('runSimulation()'); await settle(p); };
    await p.run(`(currentRotation = [{ actionType: 'move', yards: 4, enabled: true, condTree: { op: 'compare', metric: 'time_passed', cmp: '>=', val: 10 } }, ...currentRotation], wsRenderAplFromExternal(), wsFlattenAplToCurrentRotation())`);
    must(await p.run(`currentRotation.some(s => s.actionType === 'move' && s.yards === 4)`), 'the rotation editor drops a Move'); await tab(p, 'buffs'); await choose(p, 'ws-enc-distance', 25); await sim(); await open();
    must(await see('ws-mv-field') && !await see('ws-mv-none'), 'no playback'); const start = await readout(); must(/ 25.00 yd/.test(start[1]) && start[2] === 'At range', `at the start: ${start}`);
    const ink = (id) => p.run(`(() => { const c = document.getElementById('${id}'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) n += d[i] > 0; return n; })()`);
    must(await ink('ws-mv-field') > 1500 && await ink('ws-mv-strip') > 500, 'nothing is drawn');
    await p.run(`wsMoveSeek(12)`); const dead = await readout(); await p.run(`wsMoveSeek(29)`); const melee = await readout(); must(dead[2] !== 'At range' || Number(dead[1].match(/[\d.]+(?= yd)/)[0]) < 25, `at 12 s: ${dead}`); must(/ 4.00 yd/.test(melee[1]) && melee[2] === 'In melee range', `at 29 s: ${melee}`);
    must(await p.run(`(() => { for (let t = 10; t < 15; t += 0.05) { wsMoveSeek(t); if (document.getElementById('ws-mv-zone').textContent === 'In the dead zone') return true; } return false; })()`), 'never in the dead zone on the way in');
    await p.run(`wsMoveSeek(1)`); await p.run(`wsMoveSpeed(4)`); await p.click('#ws-mv-play'); await sleep(1000); await p.click('#ws-mv-play'); const at = parseFloat((await readout())[0]); must(at > 2.5 && at < 9, `one second at 4x went from 1 s to ${at} s`);
    await sleep(300); must(parseFloat((await readout())[0]) === at, 'pause does not hold the time'); must(await p.run(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`), 'the tab is wider than the page');
    await p.click('#ws-rtab-log'); await sleep(200); must(/Moving\s+from 25.0 to 4.0 yards/.test(await text(p, '#ws-combat-log-container')), 'the log does not say where you walked');
    await choose(p, 'cfg-active-class', 'mage'); await settle(p); await choose(p, 'ws-enc-distance', ''); await sim(); await open(); must(await see('ws-mv-none') && !await see('ws-mv-view'), 'a mage that stands still has a playback');
  }],
  ['hunter melee rotations: the presets walk in and out, and a Move can stop when its condition ends', async () => {
    const p = await visit({}); await choose(p, 'cfg-active-class', 'hunter'); await settle(p); await choose(p, 'cfg-level', 60); await settle(p); await autoBuild(p); await choose(p, 'cfg-duration', 60); await settle(p); await sleep(1500);
    must(!await p.run(`currentRotation.some(s => s.actionType === 'move')`), 'the automatic rotation walks in and out by itself');
    await tab(p, 'rotation'); await p.click('#chip-rot-weave_in_and_out'); await settle(p); await sleep(500);
    must(await p.run(`currentRotation.filter(s => s.actionType === 'move').length === 2 && activeRotationPresetKey === 'weave_in_and_out'`), 'the weaving preset did not load');
    must(/Raptor Strike/.test(await text(p, '#chip-rot-weave_in_and_out')) && !/Spell 0/.test(await text(p, '#rotation-presets-container')), 'the preset does not name its abilities');
    await p.run('runSimulation()'); await settle(p); const names = await p.run(`latestSimData.actions.map(a => a.name.replace(/ \\(Rank.*/, ''))`);
    for (const n of ['Auto Shot', 'Melee (Auto-Attack)', 'Raptor Strike', 'Moving']) must(names.includes(n), `no ${n} in the results: ${names}`);
    await tab(p, 'results'); await p.click('#ws-rtab-movement'); await sleep(300);
    const zones = await p.run(`(() => { const seen = {}; for (let t = 5; t < 30; t += 0.1) { wsMoveSeek(t); seen[document.getElementById('ws-mv-zone').textContent] = 1; } return Object.keys(seen); })()`); must(zones.length === 3, `the Movement tab shows only ${zones}`);
    await tab(p, 'rotation'); await sleep(200);
    const box = `[...document.querySelectorAll('input[type=checkbox][onchange*="recheck"]')]`; must(await p.run(`${box}.length`) === 2, 'no option to stop walking');
    await p.run(`${box}[0].click()`); await settle(p); must(await p.run(`currentRotation.find(s => s.actionType === 'move').recheck === true`), 'the option is not kept'); must(await p.run(`${box}[0].checked`), 'the box does not stay ticked');
    const q = await visit({ width: 390, height: 844, mobile: true }); await tab(q, 'rotation'); await sleep(500); must(await q.run(`Math.max(...[...document.querySelectorAll('.ws-apl-card-tools button')].map(b => b.getBoundingClientRect().right)) <= document.documentElement.clientWidth - 8`), 'on a phone the buttons of a rotation card stick out');
    must(await p.run(`[...document.querySelectorAll('select[aria-label="Condition"]')].some(s => s.selectedOptions[0].textContent === 'Auto Shot Since Last Swing')`), 'the condition has no name');
  }],
  ['class options: a hunter chooses a pet and cooldown times, and they are kept', async () => {
    const p = await visit({}); await choose(p, 'cfg-active-class', 'hunter'); await settle(p); await choose(p, 'cfg-level', 60); await settle(p); await p.run('runSimulation()'); await settle(p); must(/Lone Wolf/.test(await text(p, '#ws-class-note')), 'the page does not say why the pet is missing'); await p.run(`selectCharacterSpec('beast_mastery', true)`); await settle(p); await tab(p, 'buffs'); await sleep(300);
    const petDps = () => p.run(`latestSimData.actions.filter(a => a.name.startsWith('Pet')).reduce((n, a) => n + a.dps, 0)`);
    must(await p.run(`document.getElementById('ws-class-pet').options.length`) >= 20, 'the pet families are not listed');
    await p.run('runSimulation()'); await settle(p); must(await petDps() > 0, 'the hunter has no pet');
    const field = await p.run(`document.querySelector('#ws-cooldown-times input')?.id`); must(field, 'no cooldown to choose the times of');
    await choose(p, field, '20, 5'); await settle(p); must(await p.run(`document.getElementById('${field}').value`) === '5, 20', 'the times are not kept in order');
    await choose(p, 'ws-class-pet', 'none'); await settle(p); await p.run('runSimulation()'); await settle(p); must(await petDps() === 0, 'the pet still fights');
    must(await p.run(`(() => { const r = buildSimRequest(); return r.class_options.pet === 'none' && Object.values(r.cooldown_times)[0].join() === '5,20' && JSON.parse(localStorage.getItem('ws_class_options_v1')).options.hunter.pet === 'none'; })()`), 'the choices are not kept');
    await choose(p, 'cfg-active-class', 'warlock'); await settle(p); must(await p.run(`Boolean(document.getElementById('ws-class-demon')) && !document.getElementById('ws-class-pet')`), 'a warlock does not see its own options');
    must(await p.run(`!Object.keys(buildSimRequest().class_options).length`), 'the hunter choices are used for a warlock');
    const q = await visit({ width: 390, height: 844, mobile: true }); await tab(q, 'buffs'); await sleep(300); must(await q.run(`(() => { const b = document.getElementById('ws-class-block'); return b.scrollWidth <= b.clientWidth + 1; })()`), 'the options stick out on a phone');
  }],
  ['party buffs: a tile counts how many people give one, and reaches the simulation', async () => {
    const p = await visit({}); await choose(p, 'cfg-level', 60); await settle(p); await tab(p, 'buffs'); await sleep(200);
    const tile = (id) => `document.querySelector('[data-buff="${id}"]')`, sent = (id) => p.run(`buildSimRequest().party_buffs.${id}`);
    for (const n of [1, 2]) { await p.run(`${tile('innervate')}.click()`); await settle(p); must(await sent('innervate') === n, `${n} clicks send ${await sent('innervate')} Innervates`); }
    must(/×2/.test(await p.run(`${tile('innervate')}.innerText`)), 'the count is not shown');
    for (let n = 0; n < 4; n++) await p.run(`${tile('innervate')}.click()`); await settle(p); must(!await sent('innervate'), 'more clicks do not switch it off');
    await p.run(`${tile('resist_fire')}.click()`); await settle(p); await p.run('runSimulation()'); await settle(p);
    must(Number(await p.run(`document.getElementById('attr-res-fire').textContent`)) >= 60, 'the resistance is not shown');
    const q = await visit({ width: 390, height: 844, mobile: true }); await tab(q, 'buffs'); await sleep(300); must(await q.run(`(() => { const b = document.getElementById('ws-settings-party-buffs'); return b.scrollWidth <= b.clientWidth + 1; })()`), 'the party buffs do not fit a phone');
  }],
  ['upgrade roadmap lists upgrades by level and by slot', async () => {
    const p = main; await choose(p, 'cfg-level', 30); await settle(p); await tab(p, 'gear'); await p.click('#btn-gear-subview-roadmap'); await sleep(300);
    const size = () => p.run(`document.getElementById('roadmap-list-body').innerText.length`);
    must(await size() > 200, 'the roadmap is empty by level'); await p.click('#btn-roadmap-mode-slot'); await sleep(200); must(await size() > 200, 'the roadmap is empty by slot');
    await p.click('#btn-gear-subview-paperdoll');
  }],
  ['pin a result and compare with it', async () => {
    const p = main; await warrior60(p); await autoBuild(p); await p.click('#btn-set-reference'); must(/Clear ref/.test(await text(p, '#btn-set-reference')), 'the result was not pinned');
    await p.run(`document.querySelector('#pd-slot-mainhand .ws-slot-clear-btn').click()`); await settle(p); must(await p.run(`document.getElementById('ws-ref-delta-line').checkVisibility()`), 'no comparison is shown');
    await p.click('#btn-set-reference');
  }],
  ['import a character: class, race, spec, talents, professions, gear and stats', async () => {
    // A real character, as the armory service returned it. The service itself is asked only on the published site:
    // it refuses other addresses.
    const saved = JSON.parse(fs.readFileSync(new URL('./character.json', import.meta.url))), p = await visit({}); let c = saved;
    if (/github\.io/.test(site.url)) c = await p.run(async (d) => (await fetch(`${WS_ARMORY_WORKER_URL}/character?region=${d.region}&name=${d.firstName}&surname=${d.surname}`)).json(), saved);
    else await p.run((d) => { const real = window.fetch; window.fetch = (u, ...rest) => String(u).includes('/character?') ? Promise.resolve(new Response(JSON.stringify(d))) : real(u, ...rest); }, saved);
    must(c.level > 0, `the armory service answered ${JSON.stringify(c).slice(0, 200)}`);
    await p.run('openArmoryImportModal()'); await p.run((d) => { document.getElementById('ws-direct-armory-name').value = d.firstName; document.getElementById('ws-direct-armory-realm').value = d.surname; }, c);
    await p.click('#ws-btn-direct-armory-fetch'); await p.until('!!importedCharacter', 20000).catch(() => {}); await settle(p);
    const got = await p.run(() => ({ message: document.getElementById('ws-direct-armory-status').innerText, class: activeCharacterClass, race: activeCharacterRace, level: getCurrentPlayerLevel(), faction: activeCharacterFaction.toLowerCase(), points: talentPoints.flat().reduce((a, b) => a + b, 0), gear: currentGear, professions: Object.values(activeCharacterProfessions), str: +document.getElementById('ws-sb-str').innerText.replace(/,/g, '') }));
    const wrong = ['class', 'race', 'level', 'faction'].filter(k => got[k] !== c[k]).map(k => `${k}: ${got[k]}, not ${c[k]}`);
    for (const slot in c.gear) if (got.gear[slot] !== c.gear[slot]) wrong.push(`${slot}: ${got.gear[slot]}, not ${c.gear[slot]}`);
    if (got.gear.offhand !== saved.wornOffhand && c.level === saved.level) wrong.push(`the shield was not worked out from the armor: ${got.gear.offhand}`);
    const points = c.talents.reduce((n, t) => n + t.rank, 0); if (got.points !== points) wrong.push(`${got.points} talent points, not ${points}`);
    for (const x of c.professions) if (!got.professions.includes(x.id)) wrong.push(`${x.id} is missing`);
    if (got.str !== c.armoryStats.str) wrong.push(`strength ${got.str}, not ${c.armoryStats.str}`);
    none(wrong, `differences (${got.message})`); noErrors(p); await p.close();
    return `level ${c.level} ${c.class}`;
  }],
  ['several characters: each keeps its own gear, talents, bags, builds and goal, and the button beside the name switches', async () => {
    const c = JSON.parse(fs.readFileSync(new URL('./character.json', import.meta.url))), wrong = [];
    const bags = [{ id: 15178, name: 'Potent Belt of the Owl' }], mage = { name: 'Testa Frost', class: 'mage', race: 'undead', faction: 'horde', level: 40, professions: [{ id: 'tailoring', skill: 200 }], gear: { head: 9915 }, enchants: {}, talents: [], bags: [], bank: [] };
    for (const phone of [false, true]) {
      const p = await visit(phone ? { width: 390, height: 844, mobile: true } : {}), need = (ok, message) => ok || wrong.push(`${phone ? 'phone' : 'computer'}: ${message}`), seen = (q) => p.run((q) => !!document.querySelector(q)?.checkVisibility(), q);
      const load = async (d) => { await p.run((t) => { document.getElementById('armory-json-input').value = t; return applyArmoryJsonImport(); }, JSON.stringify(d)); await settle(p); };
      const now = () => p.run(() => ({ name: importedCharacter?.name, cls: activeCharacterClass, spec: currentCharacterSpec, level: getCurrentPlayerLevel(), gear: JSON.stringify(currentGear), talents: talentPoints.flat().join(''), bags: (importedCharacter?.bags || []).length, builds: characterSavedBuilds.map(b => b.name).join(), goal: gearGoal().kind, rotation: currentRotation.length, sent: buildSimRequest().characterClass }));
      let fromCard = false; const open = async () => { if (fromCard) await goalCard(p); await p.click(fromCard ? '#btn-open-character' : phone ? '#ws-mob-spec-lbl' : '#id-open'); await sleep(250); };
      const go = async (name) => { await open(); await p.run(`window.__old = true`); await p.run((n) => setTimeout(() => [...document.querySelectorAll('#char-menu [data-character]')].find(b => b.textContent.startsWith(n)).click(), 50), name); await sleep(700); await p.until(`!window.__old && typeof importedCharacter !== 'undefined' && importedCharacter && !isInitializing`, 20000); await settle(p); };
      const same = (a, b, what) => { for (const k in a) if (a[k] !== b[k]) need(false, `${what}: ${k} is ${String(b[k]).slice(0, 120)}, not ${String(a[k]).slice(0, 120)}`); };
      await open(); need(await p.run(`document.querySelectorAll('#char-menu [data-character]').length`) === 0 && await seen('#char-menu-import'), 'no import in the menu without characters'); await p.key('Escape'); await load({ ...c, bags }); await goalCard(p); await p.click('[data-goal="dungeon"]'); await settle(p); const first = await now(); need(first.bags === 1 && first.goal === 'dungeon', `the first one is ${JSON.stringify(first).slice(0, 200)}`);
      await load(mage); const second = await now(); need(await p.run(`document.getElementById('cfg-prof2').value`) === 'none', 'the second one has a profession of the first'); need(second.cls === 'mage' && second.level === 40 && !second.bags && !second.builds.includes(c.name), `the second one is ${JSON.stringify(second)}`);
      await tab(p, 'talents'); await go(c.name); same(first, await now(), 'back to the first'); need(await seen('#view-talents'), 'another tab than before the switch');
      if (!phone) { await p.run('clearAllGear()'); await settle(p); const bare = await now(); await go('Testa'); same(second, await now(), 'to the second'); await go(c.name); same(bare, await now(), 'changes of the first'); await go('Testa'); }
      else await go('Testa');
      // The same character from the armory: no second entry, and the bags from the addon stay
      await load({ ...c, name: c.firstName }); let list = await p.run('characterList().map(x => x.name)'); need(list.length === 2, `importing a known one again gives ${list}`); const again = await now(); need(again.bags === 1 && again.gear === first.gear, 'importing again lost the bags or the gear'); need(again.rotation === first.rotation, `importing again leaves a rotation of ${again.rotation} steps, not ${first.rotation}`);
      fromCard = true; await go('Testa'); same(second, await now(), 'from Settings > Character'); await go(c.firstName); await open(); need(await p.run(`document.querySelectorAll('#char-menu [data-character]').length`) === 2, 'the Character card does not list them'); await p.key('Escape'); fromCard = false;
      if (!phone) { // A shared link is not taken for one of them
        await p.run(async () => { const link = await setupLink(); location.hash = link.split('#')[1]; window.__old = true; location.reload(); }); await sleep(700); await p.until(`!window.__old && typeof characterList === 'function' && !isInitializing`, 20000); await settle(p); need(!await p.run('importedCharacter'), 'the link shows a character of yours');
        await go('Testa'); same(second, await now(), 'from a link to the second'); await go(c.firstName); same(again, await now(), 'the first after a link');
      }
      await open(); const drop = '#char-menu .char-other:not(:has([aria-current])) .danger'; await p.click(drop); need(await p.run('characterList().length') === 2, 'removed without asking'); await p.click(drop); need(await p.run('characterList().length') === 1 && await p.run(`JSON.parse(localStorage.getItem('wowsim_characters_v1')).length`) === 1, 'not removed');
      need(await p.run(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`), 'wider than the page'); noErrors(p); await p.close();
    }
    none(wrong, 'problems');
  }],
  ['armory import: random stats are the ones the character has, and count once', async () => {
    const { readPage, toPayload } = await import('../tools/armory_worker/worker.js'), page = JSON.parse(fs.readFileSync(new URL('./armory_page.json', import.meta.url)));
    const full = toPayload(readPage(`characterProfileInitialState = ${JSON.stringify({ character: page })};</script>`), ''), p = await visit({}), wrong = [];
    const load = async (d) => {
      await p.run((d) => { importedCharacter = null; window.__toast = ''; const show = showToastNotice; window.showToastNotice = (t, ...a) => { window.__toast += t; return show(t, ...a); }; openArmoryImportModal('import'); document.getElementById('armory-json-input').value = JSON.stringify(d); }, d);
      await p.run('applyArmoryJsonImport()'); await settle(p);
      return p.run(() => { const at = (id) => +document.getElementById(id).innerText.replace(/,/g, ''), v = {}; for (const slot in currentGear) { const i = (catalog[getCatalogSlotName(slot)] || []).find(x => x.id === currentGear[slot]); if (i && i.rand) v[slot] = getRandomSuffixes(i).find(x => x.id === itemSuffixes[i.id])?.name || ''; }
        return { versions: v, shown: document.querySelector('#pd-slot-back .random-stats-menu, #ws-slot-back .random-stats-menu')?.selectedOptions[0].text, toast: window.__toast, str: at('ws-sb-str'), agi: at('ws-sb-agi'), sta: at('ws-sb-sta'), int: at('ws-sb-int'), spi: at('ws-sb-spi') }; });
    };
    const totals = (got, what) => { for (const k of ['str', 'agi', 'sta', 'int', 'spi']) if (got[k] !== full.armoryStats[k]) wrong.push(`${what}: ${k} ${got[k]}, armory ${full.armoryStats[k]}`); };
    const got = await load(full), want = { back: 'of Healing', hands: 'of Healing', head: 'of Healing', ring1: 'of the Prophet', waist: 'of Healing', offhand: 'of Healing' };
    for (const slot in want) if (got.versions[slot] !== want[slot]) wrong.push(`${slot} is "${got.versions[slot]}", not "${want[slot]}"`);
    if (/random stats/.test(got.toast)) wrong.push('asks for random stats it was told'); totals(got, 'with names');
    // An answer without names, as the service gave before: say so instead of passing off a guess
    const old = await load({ ...full, items: undefined }); if (!/random stats.*Mighty Cloak/.test(old.toast)) wrong.push(`without names it only says: ${old.toast}`); totals(old, 'without names');
    none(wrong, 'differences'); noErrors(p); await p.close();
  }],
  ['armory without gear: asks again, and keeps the current setup if it stays empty', async () => {
    const c = JSON.parse(fs.readFileSync(new URL('./character.json', import.meta.url))), p = await visit({});
    const load = (empties) => p.run(async (d, empties) => {
      const real = window.fetch; let asked = 0; window.fetch = (u, ...rest) => String(u).includes('/character?') ? Promise.resolve(new Response(JSON.stringify(asked++ < empties ? { ...d, gear: {} } : d))) : real(u, ...rest);
      openArmoryImportModal(); document.getElementById('ws-direct-armory-name').value = d.firstName; document.getElementById('ws-direct-armory-realm').value = d.surname; document.getElementById('ws-btn-direct-armory-fetch').click();
      const until = Date.now() + 15000, button = document.getElementById('ws-btn-direct-armory-fetch'); do await new Promise(r => setTimeout(r, 100)); while (button.disabled && Date.now() < until);
      window.fetch = real; return { asked, message: document.getElementById('ws-direct-armory-status').innerText, head: currentGear.head, all: JSON.stringify(currentGear) };
    }, c, empties);
    const before = await p.run('JSON.stringify(currentGear)'), never = await load(99); must(/no gear/.test(never.message) && never.all === before, `an empty answer changed the gear or said "${never.message}"`);
    const second = await load(1); await settle(p); must(second.asked === 2 && second.head === c.gear.head, `asked ${second.asked} times, head ${second.head}: ${second.message}`); noErrors(p); await p.close();
  }],
  ["import the addon's saved file, and refuse one without gear", async () => {
    const c = JSON.parse(fs.readFileSync(new URL('./character.json', import.meta.url))), p = await visit({});
    const lua = (v) => Array.isArray(v) ? '{\n' + v.map((x, i) => `${lua(x)}, -- [${i + 1}]\n`).join('') + '}' : v && typeof v === 'object' ? '{\n' + Object.entries(v).map(([k, x]) => `["${k}"] = ${lua(x)},\n`).join('') + '}' : JSON.stringify(v);
    const snapshot = (gear) => ({ addon_version: '1.3.0', name: 'Saved', level: c.level, class: c.class, race: c.race, faction: 'Horde', gear, enchants: {}, talents: c.talents, professions: [{ id: 'cooking', name: 'Cooking', skill: 150, max: 300 }, ...c.professions], character: { name: 'Saved', class: c.class, race: c.race, level: c.level } });
    const drop = (gear) => p.run(async (text) => { openArmoryImportModal(); await handleSavedVarsFileDrop(new File([text], 'WoWSimLab.lua')); const e = document.getElementById('armory-import-error'); return e.style.display === 'none' ? '' : e.innerText; },
      `\nWoWSimLabDB = ${lua({ characters: { 'Saved-': snapshot(gear) }, lastSyncedChar: 'Saved-' })}\n`);
    const refused = await drop(Object.fromEntries(Object.keys(c.gear).map(k => [k, 0]))); must(/without gear/.test(refused), `an empty character gave the message "${refused}"`);
    const message = await drop(c.gear); await settle(p); const got = await p.run('({ level: getCurrentPlayerLevel(), cls: activeCharacterClass, gear: currentGear })');
    must(got.level === c.level && got.cls === c.class, `got level ${got.level} ${got.cls} ${message}`);
    none(Object.keys(c.gear).filter(k => c.gear[k] && got.gear[k] !== c.gear[k]).map(k => `${k}: ${got.gear[k]}, not ${c.gear[k]}`), 'different gear'); const own = await p.run(`({ points: talentPoints.flat().reduce((a, b) => a + b, 0), profs: [document.getElementById('cfg-prof1').value, document.getElementById('cfg-prof2').value] })`), points = c.talents.reduce((n, t) => n + t.rank, 0);
    must(own.points === points, `${own.points} talent points, not ${points}`); must(own.profs.join() === c.professions.map(x => x.id).join(), `professions ${own.profs.join()}`); noErrors(p); await p.close();
  }],
  ['imported character: no bar above the gear, and each of its functions is where it is used, on a computer and a phone', async () => {
    const c = JSON.parse(fs.readFileSync(new URL('./character.json', import.meta.url))), wrong = []; let extra = '';
    for (const phone of [false, true]) {
      const p = await visit(phone ? { width: 390, height: 844, mobile: true } : {}), on = phone ? 'phone' : 'computer', need = (ok, message) => ok || wrong.push(`${on}: ${message}`);
      const file = { ...c, bags: [{ id: 15178, name: 'Potent Belt of the Owl' }], bank: [], talents: c.talents };
      await p.run(async (text) => { openArmoryImportModal(); await handleSavedVarsFileDrop(new File([text], 'c.json')); }, JSON.stringify(file)); await settle(p);
      await tab(p, 'gear'); const seen = (q) => p.run((q) => { const e = document.querySelector(q); if (!e) return false; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return e.checkVisibility() && r.left >= 0 && r.right <= innerWidth + 1; }, q);
      const gap = await p.run(`document.querySelector('.ws-gear-canvas').getBoundingClientRect().top - document.querySelector('.ws-topnav').getBoundingClientRect().bottom`); need(gap < 40, `${Math.round(gap)} px between the tabs and the gear`);
      // limits, with the gear filters
      const allowed = () => p.run(`catalog.waist.filter(i => calculateItemScore(i, 60).score > 0).length`), all = await allowed();
      need(await seen('#chk-owned-only'), 'no "Only items I own"'); await p.click('#chk-owned-only'); const own = await allowed(); need(own > 0 && own < 5 && own < all, `${own} of ${all} belts are owned`);
      await p.run(`openPickerModal('waist')`); if (phone) await p.run('toggleModalMobileFilters()'); need(await seen('#modal-owned-only') && await p.run(`document.getElementById('modal-owned-only').checked`), 'the item list does not show that only owned items count');
      await p.click('#modal-owned-only'); need(await allowed() === all, 'the item list did not turn it off'); await p.run('closePickerModal()');
      for (const id of ['prof', 'rep', 'pvp']) { need(await seen(`#chk-preview-${id}`), `no switch for ${id}`); await p.click(`#chk-preview-${id}`); }
      need(await p.run(`!characterConstraints.strictProf && !characterConstraints.strictRep && !characterConstraints.strictPvp`), 'the limits were not lifted');
      // gain beside the result, and back to the imported gear
      const base = await p.run('importedCharacter.baselineDps'); need(base > 0, 'the DPS of the imported gear was not kept'); await p.run('clearAllGear()'); await p.run('runOneStopSimulate()'); await settle(p);
      if (phone) { await p.run('wsToggleMobileSidebar(true)'); await sleep(400); } need(await seen('#imp-char-dps-delta') && /^-.*vs your imported gear/.test(await text(p, '#imp-char-dps-delta')), 'no loss shown beside the result');
      // builds and the dialog, from the sidebar. Importing folded the character away
      if (phone) { await p.run('wsToggleMobileSidebar(false)'); await sleep(400); } await goalCard(p); need(await seen('#char-row-bags') && /1 item\b/.test(await text(p, '#char-row-bags')), `bags and bank say "${await text(p, '#char-row-bags')}"`);
      need(/1 saved/.test(await text(p, '#char-row-builds')), `builds say "${await text(p, '#char-row-builds')}"`);
      for (const [row, q] of [['builds', '#new-char-build-name'], ['bags', '#synced-inventory-grid'], ['limits', '#lim-pvp-rank']]) { await p.click(`#char-row-${row}`); await sleep(150); need(await seen(q) && !await seen('#ws-direct-armory-name'), `${row} does not open, or not alone`); await p.run('closeArmoryImportModal()'); }
      await tab(p, 'gear'); await p.click('#btn-gear-actions'); need(await seen('#gear-action-revert'), 'no way back in the Actions menu'); await p.click('#gear-action-revert'); await settle(p); need(await p.run('currentGear.head') === c.gear.head, 'the imported gear did not come back');
      await goalCard(p); await p.click('#btn-open-character'); await sleep(200); for (const n of [1, 2]) await p.click('#char-menu .char-other:has([aria-current]) .danger'); await p.key('Escape'); need(!(await p.run('!!importedCharacter')) && !(await seen('#chk-owned-only')) && !(await seen('#char-card')), 'something of the character is left after removing it');
      noErrors(p); await p.close(); extra += `${on}: ${own} of ${all} belts owned. `;
    }
    none(wrong, 'problems'); return extra.trim();
  }],
  ['random stats: your own version is imported, can be changed, is simulated and is kept', async () => {
    const p = await visit({}); const name = "Captain's Breastplate", id = 7486; // empty stats in the catalogue: all of them come from the version
    await choose(p, 'cfg-active-class', 'shaman'); await choose(p, 'cfg-level', 53); await settle(p);
    const file = { name: 'Random', level: 53, class: 'shaman', race: 'tauren', faction: 'Horde', gear: { chest: { id, name: name + ' of Healing' }, mainhand: 9413 }, bags: [{ id: 15178, name: 'Potent Belt of the Owl' }, { id: 14418, name: 'Silksand Boots' }], bank: [], professions: [], talents: [] };
    await p.run(async (text) => { openArmoryImportModal(); await handleSavedVarsFileDrop(new File([text], 'c.json')); }, JSON.stringify(file)); await settle(p);
    const stats = () => p.run(async () => { const s = (await simulateCombatInBrowser({ ...buildSimRequest(), iterations: 5 })).stats; return { str: s.str, sta: s.sta, int: s.int }; });
    const label = () => p.run((id) => getFormattedItemDisplay(catalog.chest.find(i => i.id === id), 'chest').name, id);
    must(await label() === name + ' of Healing', `imported as ${await label()}`);
    must(await p.run(`getFormattedItemDisplay(catalog.waist.find(i => i.id === 15178), 'waist').name`) === 'Potent Belt of the Owl', 'the version of a belt in the bags was lost');
    const healing = await stats(), menu = `[...document.querySelectorAll('.random-stats-menu')].find(e => e.checkVisibility())`;
    await tab(p, 'gear'); must(await p.run(`!!${menu}`), 'no menu for the random stats on the Gear tab');
    const pick = async (text) => { await p.run(`(() => { const e = ${menu}; e.value = [...e.options].find(o => o.text.startsWith(${JSON.stringify(text)})).value; e.dispatchEvent(new Event('change', { bubbles: true })); })()`); await settle(p); };
    await pick('of the Bear'); const bear = await stats(); must(await label() === name + ' of the Bear', `after choosing the Bear: ${await label()}`);
    must(bear.str > healing.str + 5 && bear.sta > healing.sta + 5 && bear.int === healing.int, `of Healing ${JSON.stringify(healing)}, of the Bear ${JSON.stringify(bear)}`);
    await p.open(site.url); await settle(p); must(await label() === name + ' of the Bear', `after a reload: ${await label()}`);
    await tab(p, 'gear'); await pick('Best for your spec'); must(await p.run(`Object.keys(itemSuffixes).join()`) === '15178', 'the best version again did not clear the choice');
    // Caster versions of a weapon hit less hard
    const hits = await p.run(async () => { const w = catalog.mainhand.filter(i => i.rand && i.cdps && i.reqLvl > 40 && i.reqLvl <= 53 && i.speed && !i.is2H).find(i => getRandomSuffixes(i).some(x => x.casterDps) && getRandomSuffixes(i).some(x => x.name === 'of Stamina')), all = getRandomSuffixes(w), out = [];
      for (const x of [all.find(x => x.name === 'of Stamina'), all.find(x => x.casterDps)]) { itemSuffixes[w.id] = x.id; out.push((await simulateCombatInBrowser({ ...buildSimRequest(), gear: { mainhand: w.id }, iterations: 5 })).stats.mhDps); } return out; });
    must(hits[1] < hits[0] * 0.75, `a caster version of a weapon has ${hits[1]} DPS of its own, a normal one ${hits[0]}`);
    noErrors(p); await p.close(); return `Strength ${healing.str} to ${bear.str}`;
  }],
  ['compare gear: finds real upgrades and equips them', async () => {
    const p = main; await warrior60(p); await autoBuild(p); await p.run(`currentGear.mainhand = 0; currentGear.chest = 0; renderGearSlots(); onSettingChanged()`); await settle(p); const before = await dps(p);
    await p.click('#btn-open-compare'); await choose(p, 'cmp-count', 3); await p.click('#cmp-run'); await p.until(`!document.getElementById('cmp-run').disabled`, 'the comparison', 90000);
    const rows = await p.run(`_compared.top.map(c => ({ slot: c.slot, gain: c.gain, name: c.item.name }))`), result = await text(p, '#cmp-status');
    must(rows.length >= 5, `only ${rows.length} results: ${result}`); must(rows[0].slot === 'mainhand' && rows[0].gain > before * 0.2, `an empty main hand should be the largest upgrade, not ${JSON.stringify(rows[0])}`);
    await p.click('#cmp-results .cmp-item button'); await settle(p); const after = await dps(p);
    must(Math.abs(after - before - rows[0].gain) < 0.12 * after, `predicted +${rows[0].gain.toFixed(1)}, the page went from ${before} to ${after}`); noErrors(p);
    return `${rows[0].name} +${rows[0].gain.toFixed(0)}`;
  }],
  ['batch simulation: combinations, drops of a boss and saved sets are simulated, ranked and saved as CSV', async () => {
    const p = await visit({}); await warrior60(p); await autoBuild(p); const done = (id) => p.until(`!document.getElementById('${id}').disabled && document.querySelector('#batch-results .cmp-item')`, id, 120000);
    // Two chest pieces and two rings, one of each clearly weak: 3 chests x (the worn pair, each new ring on either hand, and both new ones)
    const picked = await p.run(() => {
      const worn = { ...currentGear }, usable = (s) => catalog[s].filter(i => i.id && wearable(i, s) && !Object.values(worn).includes(i.id) && !/of the/.test(i.name)).map(i => [calculateItemScore(i, 60, { slotContext: batchSlots(s)[0] }).score, i.id]).sort((a, b) => b[0] - a[0]).map(x => x[1]);
      wsSaveCurrentGearSet(); currentGear.chest = 0; openCompareModal('combos'); const [chest, ring] = [usable('chest'), usable(getCatalogSlotName('ring1'))];
      for (const id of [chest[0], chest.at(-1)]) toggleComboItem('chest', id); for (const id of [ring[0], ring.at(-1)]) toggleComboItem(getCatalogSlotName('ring1'), id); return { chest: [chest[0], chest.at(-1)], ring: [ring[0], ring.at(-1)] };
    });
    must(/^17 combinations/.test(await text(p, '#combo-count')), `three chests and six ring pairs make: ${await text(p, '#combo-count')}`);
    await choose(p, 'combo-ring', 'ring1'); must(/^8 combinations/.test(await text(p, '#combo-count')), `with ring 1 kept: ${await text(p, '#combo-count')}`);
    await p.click('#combo-run'); await done('combo-run');
    const top = await p.run(`({ chest: _batch.ranked[0].gear.chest, gain: _batch.ranked[0].gain, margin: _batch.ranked[0].margin, fights: _batch.ranked[0].fights, worst: _batch.ranked.at(-1).fights, csv: batchCsv().split('\\n') })`);
    must(top.chest === picked.chest[0] && top.gain > top.margin, `the best chest does not win: ${JSON.stringify({ ...top, csv: 0 })}`); must(top.fights >= 1000, `the best one got ${top.fights} fights`);
    must(top.csv.length === 10 && top.csv[0].startsWith('rank,change,DPS'), `the CSV has ${top.csv.length} lines: ${top.csv[0].slice(0, 60)}`);
    await p.run(`showCompareTab('drops')`); await choose(p, 'drops-kind', 'raid'); const place = await p.run(`[...document.getElementById('drops-place').options].find(o => /Onyxia/.test(o.value)).value`); await choose(p, 'drops-place', place); await p.click('#drops-run'); await done('drops-run');
    must(await p.run(`_batch.ranked.filter(c => c.item).every(c => c.item.obtainSources.some(o => /Onyxia's Lair/.test(o.detail)))`), 'items from somewhere else are listed'); must(/drops better/.test(await text(p, '#batch-results')), 'no boss is shown');
    const single = await p.run(async () => { const c = _batch.ranked[0], b = await compareSim({ iterations: 1500 }), r = await compareSim({ iterations: 1500, gear: c.gear }); return [c.gain, primaryMetric(r) - primaryMetric(b), 2 * c.margin + 6]; });
    must(Math.abs(single[0] - single[1]) < single[2], `the best drop gains ${single[0]} in the list, ${single[1]} simulated alone`);
    await p.run(`showCompareTab('sets')`); await p.click('#sets-run'); await done('sets-run'); must(await p.run(`_batch.ranked[0].name`) !== 'Your current gear', 'the saved set with a chest loses to none');
    await p.click('#batch-results .cmp-item button'); await settle(p); must(await p.run(`currentGear.chest > 0`), 'the saved set was not put on'); noErrors(p);
    return `${await p.run('_batch.ranked.length')} sets, best chest +${top.gain.toFixed(0)}`;
  }],
  ['precision: "until ±1%" fights until the result is that sure', async () => {
    const p = await visit({}); await warrior60(p); await autoBuild(p); const seen = {};
    for (const v of ['within1', 'within0.5']) { await choose(p, 'cfg-iterations', v); await settle(p); await p.run(`runSimulation()`); seen[v] = await p.run(`({ n: latestSimData.iterations, margin: 196 * latestSimData.dps.stdev / latestSimData.dps.avg / Math.sqrt(latestSimData.iterations), casts: latestSimData.actions.reduce((n, a) => n + a.dps, 0) / latestSimData.dps.avg })`); }
    must(seen.within1.margin <= 1.01 && seen['within0.5'].margin <= 0.505, `the margins are ${JSON.stringify(seen)}`); must(seen.within1.n >= 100 && seen['within0.5'].n > 2 * seen.within1.n, `the fights are ${JSON.stringify(seen)}`);
    must(Math.abs(seen.within1.casts - 1) < 0.02, `the damage table adds up to ${seen.within1.casts} of the DPS`); must(/±0\.\d+%/.test(await text(p, '#sim-meta')), await text(p, '#sim-meta')); noErrors(p); await p.close();
    return Object.values(seen).map(x => `${x.n} fights`).join(', ');
  }],
  ['share: a setup link carries everything, and Wowhead, SixtyUpgrades and Pawn formats work', async () => {
    const p = await visit({}); await warrior60(p); await autoBuild(p);
    await p.run(async () => { wsActiveDebuffs = { major_armor: true }; activeBuffs = { ...activeBuffs, mark_of_the_wild: true }; wsEnemies = [{ ...WS_ENEMY, count: 3, from: 5 }]; document.getElementById('ws-enc-execute').value = '35'; document.getElementById('cfg-duration').value = '77'; currentRotation = currentRotation.slice(1); saveClassOptions(); onSettingChanged(); });
    await settle(p); const what = `JSON.stringify([buildSimRequest(), currentRotation])`, mine = await p.run(what), link = await p.run(`setupLink()`); must(link.length < 12000, `the link has ${link.length} characters`);
    // Somebody else with a Mage opens it, sees the same, and gets the Mage back
    const other = await visit({}); await choose(other, 'cfg-active-class', 'mage'); await settle(other); await other.run(`openArmoryImportModal()`); await other.run(`document.getElementById('share-paste').value = ${JSON.stringify(link)}; importShared()`).catch(() => {});
    await other.until(`typeof latestSimData !== 'undefined' && latestSimData && activeCharacterClass === 'warrior' && !isInitializing`, 'the linked setup', 60000); await settle(other); const theirs = JSON.parse(await other.run(what)), own = JSON.parse(mine);
    const same = (x) => JSON.stringify(x && typeof x === 'object' && !Array.isArray(x) ? Object.entries(x).filter(([, v]) => v).sort() : x);
    const differs = Object.keys(own[0]).filter(k => same(own[0][k]) !== same(theirs[0][k])); must(!differs.length, `the link changes ${differs.map(k => `${k}: ${JSON.stringify(own[0][k])} to ${JSON.stringify(theirs[0][k])}`).join('; ').slice(0, 500)}`);
    await other.run(`openShareModal(); backToOwnSetup()`).catch(() => {}); await other.until(`typeof latestSimData !== 'undefined' && latestSimData && activeCharacterClass === 'mage'`, 'the own setup', 60000);
    // Text in a link is not run as code
    must(await p.run(`JSON.stringify(plainText({ a: ["<img src=x onerror=alert(1)>", "Nature's Grace", ">=", "x');alert(1)//"] }))`) === `{"a":["img src=x onerror=alert(1)","Nature's Grace",">=","x);alert(1)//"]}`, 'HTML or code survives in a link');
    // A gear planner link that Wowhead made (from wowsims' tests)
    const made = 'https://www.wowhead.com/forever/gear-planner/shaman/windshaper-skyborne/FQBgcQ8Bfy54KvrgJI4kvgBDgLGvgakgdAQBB4vKa1UcBC1Nj8AosBAD4vKbBF48HZ8AqFSAG4vKgBH41Ym1UcBI4vKf8AqFSBJ4vKZ8AhvwBK4vKe8AollAL46P2AM1MjAN46QWAO0QHBP46P713cBQzJR8AhfcAS1Z_A'; await p.run(`openArmoryImportModal(); document.getElementById('share-paste').value = ${JSON.stringify(made)}; importShared()`); await settle(p);
    const got = await p.run(`({ cls: activeCharacterClass, race: activeCharacterRace, level: getCurrentPlayerLevel(), talents: getSerializedTalents(), gear: currentGear, spell: enchantsCatalog.find(e => e.effectId === currentEnchants.head)?.spell, link: plannerLink() })`);
    must(got.cls === 'shaman' && got.race === 'windshaper_skyborne' && got.level === 60 && got.talents === '5500331023001351-05500001-053' && got.gear.neck === 22403 && got.gear.mainhand === 13937 && got.gear.head === 227002 && got.spell === 22844, `the gear planner link gives ${JSON.stringify(got)}`);
    const both = await p.run(`JSON.stringify([${JSON.stringify(made)}, plannerLink()].map(l => [l.split('/').slice(0, -1), readPlanner(l.split('/').pop())]))`).then(JSON.parse); must(JSON.stringify(both[0]) === JSON.stringify(both[1]), `written again it says ${JSON.stringify(both[1])}`); // Wowhead also writes the gender and a block of its own
    const sixty = { character: { gameClass: 'WARRIOR', race: 'ORC', level: 60 }, items: [{ id: 12640, slot: 'HEAD', name: 'Lionheart Helm' }, { id: 19325, slot: 'FINGER_1' }, { id: 17063, slot: 'FINGER_2' }] }; await p.run(`document.getElementById('share-paste').value = ${JSON.stringify(JSON.stringify(sixty))}; importShared()`); await settle(p);
    const worn = await p.run(`[activeCharacterClass, activeCharacterRace, currentGear.head, currentGear.ring1 + currentGear.ring2]`); must(worn.join() === `warrior,orc,12640,${worn[3]}` && worn[3] > 0, `SixtyUpgrades gives ${worn}`);
    const pawn = await p.run(`SHARE_EXPORTS.pawn[2]()`), ep = await p.run(`SHARE_EXPORTS.sixty[2]()`); must(/^\( Pawn: v1: "Warrior .*": Class=Warrior,.*Strength=\d+\.\d{3}.*HitRating=.*MeleeDps=.* \)$/.test(pawn), pawn); must(/^https:\/\/sixtyupgrades\.com\/forever\/ep\/import\?name=[^&]+&strength=\d.*&hit=/.test(ep), ep);
    noErrors(p); noErrors(other); await other.close(); await p.close(); return `link of ${link.length} characters`;
  }],
  ['share: gear links to and from the planner of the addon', async () => {
    const p = await visit({}); await warrior60(p); await autoBuild(p); const what = `[...[currentGear, currentEnchants].map(x => Object.entries(x).filter(([, id]) => id).map(String).sort().join(' ')), getSerializedTalents().replace(/-+$/, ''), getCurrentPlayerLevel(), currentCharacterSpec, activeCharacterRace].join(' | ')`, mine = await p.run(what);
    await p.run(`openShareModal()`); must((await text(p, '#share-modal')).includes('Gear for the addon'), 'Share does not offer it'); const link = await p.run(`gearLink()`); must(/#gear=warrior\/\w+\/\w+\/F[\w-]+$/.test(link), link);
    // Pasted under Share, with a mage on the page
    const other = await visit({}); await choose(other, 'cfg-active-class', 'mage'); await settle(other); const mage = await other.run(`JSON.stringify(currentGear)`);
    await other.run(`openArmoryImportModal(); document.getElementById('share-paste').value = ${JSON.stringify(link)}; importShared()`); await settle(other); must(await other.run(what) === mine, `pasted: ${await other.run(what)}, not ${mine}`);
    // A goal chosen in the addon comes along
    await other.run(`openArmoryImportModal(); document.getElementById('share-paste').value = ${JSON.stringify(link + '&goal=pvp.boss.casters.survive')}; importShared()`); await settle(other);
    must(await other.run(`Object.values(gearGoal()).join()`) === 'pvp,true,boss,casters,survive' && await other.run(what) === mine, `the goal of the link: ${await other.run(`Object.values(gearGoal()).join()`)}`);
    // Opened from the address bar, which must keep the own setup
    await choose(other, 'cfg-active-class', 'mage'); await settle(other); await other.run(`location.hash = ${JSON.stringify(link.split('#')[1])}`); await other.until(`activeCharacterClass === 'warrior'`, 'the linked gear', 30000); await settle(other);
    must(await other.run(what) === mine, `opened: ${await other.run(what)}, not ${mine}`); must(!await other.run(`location.hash`), 'the link stays in the address bar, so a reload would undo later changes');
    await other.run(`openShareModal(); backToOwnSetup()`).catch(() => {}); await other.until(`typeof latestSimData !== 'undefined' && latestSimData && activeCharacterClass === 'mage' && !isInitializing`, 'the own setup', 60000);
    // A damaged link says so and changes nothing
    await other.run(`openArmoryImportModal(); document.getElementById('share-paste').value = 'https://x/#gear=nobody/arms/orc/FAAA'; importShared()`); must(/Unknown class/.test(await text(other, '#armory-import-error')), await text(other, '#armory-import-error')); must(await other.run(`activeCharacterClass`) === 'mage', 'a wrong link changed the character');
    noErrors(p); noErrors(other); await other.close(); await p.close(); return `link of ${link.length} characters`;
  }],
  ['stat sweep: attack power helps, stamina does not', async () => {
    const p = main; await warrior60(p); await autoBuild(p); const result = {};
    for (const stat of ['AP', 'Sta']) { await p.run(`openCompareModal('sweep')`); await choose(p, 'sweep-stat', stat); await p.click('#sweep-run'); await p.until(`!document.getElementById('sweep-run').disabled`, 'the sweep'); result[stat] = await text(p, '#sweep-status'); }
    must(/Each point of attack power is worth about 0\.[1-9]/.test(result.AP), result.AP); must(/no measurable difference/.test(result.Sta), result.Sta);
    must(await p.run(`document.querySelectorAll('#sweep-chart circle').length`) === 11, 'the chart does not have 11 points'); await p.key('Escape'); noErrors(p); return result.AP.split('.  ')[0].slice(0, 60);
  }],
  ['item swap: a second weapon set changes the result', async () => {
    const p = main; await warrior60(p); await autoBuild(p); const before = await dps(p);
    await p.run(`toggleBuildSubPanel('buffs')`); await p.click('#set-card-character'); await p.click('#ws-other-item-swap'); await p.run(`[...document.getElementById('swap-mainhand').options].find(o => o.value === '0').selected = true; onSettingChanged()`); await settle(p); const bare = await dps(p);
    must(bare < before * 0.97, `fighting the last 20% without a weapon changed ${before} DPS only to ${bare}`); await p.click('#ws-other-item-swap'); await settle(p); noErrors(p); return `${before} to ${bare}`;
  }],
  ['first visit: the tour shows once and can be skipped or finished', async () => {
    const p = await visit({ width: 390, height: 844, mobile: true });
    await p.run(`sessionStorage.firstVisit = '1'; localStorage.removeItem('wowsim_tour_seen_v1')`); await p.open(site.url);
    const shown = () => p.run(`document.getElementById('tour-card').checkVisibility()`);
    must(await shown(), 'no tour on the first visit'); let steps = 0; while (await shown() && steps < 9) { must(await p.run(() => { const b = document.getElementById('tour-card').getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight; }), 'the tour card is partly off the screen'); await p.click('#tour-next'); steps++; await sleep(100); }
    must(steps >= 2 && steps < 9, `the tour had ${steps} steps`); await p.open(site.url); must(!await shown(), 'the tour came back on the second visit'); noErrors(p); await p.close(); return `${steps} steps on a phone`;
  }],
  ['gear set and character survive a reload', async () => {
    const p = main; await autoBuild(p); await p.run(`document.getElementById('ws-gear-set-name').value = 'Check Set'`); await p.click(`[onclick^="wsSaveCurrentGearSet"]`);
    const state = `JSON.stringify([activeCharacterClass, currentCharacterSpec, getCurrentPlayerLevel(), currentGear])`, before = await p.run(state);
    await p.open(site.url); await settle(p); const after = await p.run(state); must(after === before, `after the reload: ${after.slice(0, 200)}\nbefore: ${before.slice(0, 200)}`);
    must(await p.run(`document.body.innerText.includes('Check Set')`), 'the saved set is gone');
  }],
  ...[['warrior', 60], ['mage', 60], ['rogue', 19], ['paladin', 60], ['priest', 60], ['hunter', 35], ['shaman', 60], ['warlock', 60], ['druid', 45]]
    .map(([name, level]) => [`every ${name} spec at level ${level}: switch, Auto-Build, every goal`, () => classes([[name, level]])]),
  ['same features as wowsims, as recorded', async () => {
    const p = main; const lost = [];
    for (const f of [...reference.features, ...reference.onlyHere]) if (f.here && !await p.run((s) => !!document.querySelector(s), f.here)) lost.push(`${f.wowsims || f.name} (${f.here})`);
    none(lost, 'features gone from the page');
    return `${reference.features.filter(f => f.here).length} of ${reference.features.length}; missing here: ${reference.features.filter(f => !f.here).map(f => f.wowsims).join(', ')}`;
  }]
];

// ---- LOOK AND USABILITY
const DIALOGS = { consumables: `toggleBuildSubPanel('buffs'), openSettingsCard('consumables'), openConsumablePicker('food', 'Food', document.querySelector('[data-con="food"]'))`, spells: `toggleBuildSubPanel('rotation'), wsOpenSpellPicker(document.querySelector('.ws-spell-btn'), () => {}, false)`, items: `openPickerModal('head')`, enchants: `openEnchantPickerModal('head')`, weights: 'openWeightsModal()', 'patch notes': 'openPatchNotesModal()', SimLab: 'openSimLabDialog()', import: 'openArmoryImportModal()', character: `openArmoryImportModal('builds')`, characters: `toggleBuildSubPanel('buffs'), openSettingsCard('character'), openCharacterMenu(document.getElementById('btn-open-character'))`, more: `openMoreMenu(document.getElementById('btn-more'))`, limits: `openArmoryImportModal('limits')`, compare: 'openCompareModal()', sweep: `openCompareModal('sweep')`, combinations: `openCompareModal('combos')`, drops: `openCompareModal('drops')`, share: 'openShareModal()' };
const DIALOG_OPEN = `[...document.querySelectorAll('.modal-overlay.open, dialog[open], #armory-import-modal')].some(e => e.checkVisibility())`;
async function inspect(width, height, mobile) {
  const found = {}, notClosing = [];
  const p = await visit({ width, height, mobile }), size = `${width}px`;
  const look = async (where) => {
    await sleep(350);
    const r = await p.run(audit, { mobile });
    for (const kind in r) for (const what of r[kind]) ((found[kind] ??= {})[what] ??= []).push(`${size} ${where}`);
    await p.screenshot(path.join(shots, `${size}-${where.replace(/ /g, '-')}.png`));
  };
  await choose(p, 'cfg-level', 60); await sleep(300); await p.run('runUnifiedAutoBiS()'); await settle(p);
  for (const t of TABS) { await tab(p, t); await look(t); if (t === 'buffs') for (const c of ['character', 'consumables', 'buffs', 'encounter']) { await p.click('#set-card-' + c); await look(`settings ${c}`); } }
  if (mobile) { await p.click('.ws-mobile-topbar .ws-mob-icon-btn'); await look('drawer'); await p.key('Escape'); await sleep(300); }
  for (const name in DIALOGS) {
    await p.run(DIALOGS[name]); await look(name);
    await p.key('Escape'); await sleep(200);
    if (await p.run(DIALOG_OPEN)) { notClosing.push(`${name} at ${size}`); await p.open(site.url); await settle(p); }
  }
  noErrors(p); await p.close();
  return { note: 'screenshots in tests/report', data: { found, notClosing } };
}
let seen = []; // what the three sizes found
const report = (kind) => () => { const found = {}; for (const d of seen) for (const [what, where] of Object.entries(d.found[kind] || {})) (found[what] ??= []).push(...where); none(Object.entries(found).map(([what, where]) => `${what}  [${where.slice(0, 3).join(', ')}]`), 'problems'); };
const sizes = [[1440, 900], [768, 1024], [390, 844, true]].map(([w, h, mobile]) => [`looked at every tab and dialog at ${w} px`, () => inspect(w, h, mobile)]);
const look = [
  ['nothing is wider than the window', report('overflow')], ['no text or button is cut off', report('clipped')], ['text is readable against its background', report('contrast')],
  ['no text under 9px', report('tiny')], ['no emoji shows as an empty box', report('glyphs')], ['icons come from the icon font, not from emoji', () => {
    report('emoji')();
    const wrong = []; // also what only shows now and then: messages, choices in a menu, results
    for (const f of ['index.html', 'scenarios_data.json']) fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').forEach((l, i) => { const e = l.match(/(?![©®™↔↕▪▫])\p{Extended_Pictographic}|[★✕➔☰]/gu); if (e) wrong.push(`${f}:${i + 1} ${e.join(' ')}`); });
    none(wrong, 'emoji');
  }], ['no broken pictures', report('images')],
  ['item and class colours match wowsims', async () => {
    const page = await main.run(() => Object.fromEntries(Object.entries(WOW_CLASSES).map(([k, c]) => [k, c.color.toLowerCase()]))), wrong = [];
    for (const [k, c] of Object.entries(reference.classColours)) if (page[k] !== c && page[k] !== reference.classColourExceptions[k]) wrong.push(`${k}: ${page[k]}, wowsims ${c}`);
    const quality = await main.run((names) => Object.fromEntries(names.map(n => { const e = document.createElement('span'); e.className = 'ws-slot-name ' + n; document.body.append(e); const c = getComputedStyle(e).color.match(/\d+/g).slice(0, 3).map(x => (+x).toString(16).padStart(2, '0')).join(''); e.remove(); return [n, '#' + c]; })), Object.keys(reference.qualityColours));
    for (const [k, c] of Object.entries(reference.qualityColours)) if (quality[k] !== c) wrong.push(`${k} items: ${quality[k]}, wowsims ${c}`);
    none(wrong, 'different colours');
  }]
];
const ux = [
  ['every button and link has a name', report('unnamed')], ['every field has a label', report('unlabelled')], ['buttons are big enough to tap on a phone', report('targets')],
  ['Escape closes every dialog', () => none(seen.flatMap(d => d.notClosing), 'dialogs stay open')],
  ['keyboard: Tab shows where you are, Enter opens a gear slot', async () => {
    const p = main; await p.run(`document.activeElement?.blur()`); const hidden = [];
    for (let i = 0; i < 12; i++) { await p.key('Tab'); const f = await p.run(() => { const e = document.activeElement, s = getComputedStyle(e); return { name: e.tagName + '#' + e.id, seen: e === document.body || s.outlineStyle !== 'none' || s.boxShadow !== 'none' }; }); if (!f.seen) hidden.push(f.name); }
    none(hidden, 'controls with no visible focus');
    await p.run(`toggleBuildSubPanel('gear')`); await p.run(`document.getElementById('pd-slot-head').focus()`); await p.key('Enter'); must(await p.run(DIALOG_OPEN), 'Enter did not open the item picker'); await p.key('Escape');
  }],
  ['a level outside 1-60 is corrected', async () => { for (const [typed, want] of [[99, 60], [0, 1]]) { await choose(main, 'cfg-level', typed); await sleep(400); await settle(main); const l = await main.run('getCurrentPlayerLevel()'); const shown = +await main.run(`document.getElementById('cfg-level').value`); must(l === want && shown === want, `${typed} became ${l} and the box shows ${shown}`); } }],
  ['the page answers while it simulates', async () => {
    const p = main; await choose(p, 'cfg-level', 60); await settle(p);
    const longest = await p.run(async () => { let last = performance.now(), worst = 0, on = true; const beat = () => { const n = performance.now(); worst = Math.max(worst, n - last); last = n; if (on) setTimeout(beat, 0); }; beat(); await runOneStopSimulate(); on = false; return worst; });
    must(longest < 1500, `the page froze for ${(longest / 1000).toFixed(1)} s`); return `longest pause ${Math.round(longest)} ms`;
  }]
];
// Every check starts from the page as a first visitor sees it, so none depends on what another one left behind.
// Checks that open pages of their own do not need `main`.
const fresh = (checks) => checks.map(([name, check]) => [name, async () => {
  browser ??= await launch();
  if (!/\bmain\b/.test(check.toString())) return check();
  if (main) { main.errors.length = 0; await main.forget(site.url); } else main = await browser.page();
  await main.open(site.url); await settle(main);
  const note = await check(); noErrors(main); return note;
}]);
const speed = Object.entries({
  'page load': async () => { const p = await browser.page(); const t = performance.now(); await p.open(site.url); await p.close(); return performance.now() - t; },
  'one simulation with every goal': async () => { const t = performance.now(); await main.run('runOneStopSimulate()'); await settle(main); return performance.now() - t; },
  'Auto-Build BiS': async () => { const t = performance.now(); await autoBuild(main); return performance.now() - t; }
}).map(([name, measure]) => [`${name} within ${BUDGET[name]} s`, async () => { const s = await measure() / 1000; must(s <= BUDGET[name], `took ${s.toFixed(1)} s`); return s.toFixed(1) + ' s'; }]);

// --only <text>: just the checks whose name contains the text, for use while building
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : '';
const alone = ux.pop(); // needs the computer to itself, like the speed checks
const shared = [['FEATURES  ' + site.url, fresh(features)], ['LOOK AND USABILITY', fresh([...sizes, ...ux.splice(-2)])]];
let failed = 0;
try {
  const done = await runShared(new URL(import.meta.url), shared, { workers: Math.max(2, os.availableParallelism() + 2), only });
  if (isMainThread) {
    failed += done.failed; seen = done.data;
    if (!only) {
      failed += await runChecks('ALL SIZES TOGETHER', fresh([...look, ...ux]));
      failed += await runChecks('SPEED', fresh([alone, ...speed]));
    }
    console.log(failed ? `\n${failed} page check(s) failed` : '\nAll page checks passed');
    process.exitCode = failed ? 1 : 0;
  }
} finally { if (browser) await browser.close(); site.close(); }
