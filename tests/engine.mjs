// Loads the simulator out of index.html into Node, with just enough of a fake page for its script to start.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const json = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, name), 'utf8'));

function fakePage() {
  const node = new Proxy(function () {}, {
    get: (_, key) => {
      if (key === Symbol.toPrimitive) return () => '';
      if (key === Symbol.iterator) return function* () {};
      if (key === 'length') return 0;
      if (key === 'value' || key === 'textContent' || key === 'innerText' || key === 'innerHTML') return '';
      if (key === 'checked') return false;
      if (key === 'then') return undefined;
      return node;
    },
    set: () => true,
    apply: () => node,
    construct: () => node
  });
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  const document = { addEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], createElement: () => node, body: node, head: node, documentElement: node };
  const page = {
    document, localStorage: storage, sessionStorage: storage, console: { ...console, warn() {}, log() {} },
    location: { hostname: 'localhost', protocol: 'http:', search: '', hash: '', href: '' }, navigator: { userAgent: '' },
    addEventListener() {}, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, performance, URLSearchParams, URL,
    requestAnimationFrame: () => 0, matchMedia: () => ({ matches: false, addEventListener() {} }), fetch: () => new Promise(() => {}),
    MutationObserver: class { observe() {} disconnect() {} }, ResizeObserver: class { observe() {} disconnect() {} }
  };
  page.window = page.self = page;
  return page;
}

// extraItems: catalogue rows to add for this run only
export function loadEngine(extraItems = []) {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n;\n');
  const context = vm.createContext(fakePage());
  vm.runInContext(code + `
;globalThis.__engine = { simulateCombatInBrowser, simulateSingleScenarioInBrowser, generateCandidateRotationsForLevel, WOW_CLASSES, CLASS_RACES, TALENT_EFFECTS,
  classBaseStats: getClassBaseStats,
  // How the BiS lists score an item with the page's fixed stat weights
  scoreItem: (item, slot, { characterClass, spec, race, level = 60 }) => { activeCharacterClass = characterClass; currentCharacterSpec = spec; activeCharacterRace = race; activeWeightProfile = characterClass + '_' + spec;
    return calculateItemScore(item, level, { slotContext: slot, ignoreSourceFilters: true }).score; },
  // The set Auto-Build equips. talents: '123-45-6', buffs: { id: 1 }, weapons: auto, twohand, onehand_shield or dual_wield
  buildSet: ({ characterClass, spec, race, level = 60, talents = '', buffs = {}, weapons = 'auto', priority = 'balanced' }, items, buffRows) => {
    activeCharacterClass = characterClass; currentCharacterSpec = spec; activeCharacterRace = race; activeWeightProfile = characterClass + '_' + spec; userCustomizedStatWeights = false;
    talentPoints = [0, 1, 2].map(n => [...(talents.split('-')[n] || '')].map(Number)); activeBuffs = buffs; buffsCatalog = buffRows; catalog = items; activeSourceFilters.add('raid');
    const fields = { 'cfg-level': { value: String(level) }, 'cfg-weapon-style': { value: weapons }, 'cfg-tank-priority': { value: priority } }, find = document.getElementById;
    document.getElementById = (id) => fields[id] || null;
    try { currentGear = {}; autoEquipLevelingBiS(false, true); return { ...currentGear }; } finally { document.getElementById = find; } } };`, context, { filename: 'index.html' });
  const engine = context.__engine;
  const data = [json('catalog_full.json'), json('enchants_data.json'), json('buffs_data.json')];
  for (const item of extraItems) data[0][item.slot].push(item);
  return {
    ...engine,
    catalog: data[0],
    scenarios: json('scenarios_data.json'),
    buffs: data[2],
    buildSet: (who, items = data[0]) => engine.buildSet(who, items, data[2]),
    simulate: (request) => engine.simulateCombatInBrowser(request, ...data),
    simulateScenario: (scenario, request) => engine.simulateSingleScenarioInBrowser(scenario, request, ...data)
  };
}
