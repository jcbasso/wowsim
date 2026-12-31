// The armory service of the site: https://wowsim-armory.jcbasso95.workers.dev
//
// Browsers may not read Blizzard's armory pages from another site, so this Cloudflare Worker reads one and answers with the
// character as JSON. It is not published with the site: after a change here, paste this file into the Worker in the
// Cloudflare dashboard (Edit code, replace everything, Deploy). tests/check_engine.mjs runs it on a saved page.

const SITE = 'https://jcbasso.github.io';
const HEADERS = { 'Access-Control-Allow-Origin': SITE, Vary: 'Origin', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'GET, OPTIONS' };
const SLOTS = {
  head: 'head', neck: 'neck', shoulder: 'shoulders', back: 'back', chest: 'chest', wrist: 'wrist', hand: 'hands', waist: 'waist', leg: 'legs', foot: 'feet',
  leftFinger: 'ring1', rightFinger: 'ring2', leftTrinket: 'trinket1', rightTrinket: 'trinket2', weapon: 'mainhand', offhand: 'offhand', ranged: 'relic'
};
const STATS = { health: 'health', mana: 'mana', strength: 'str', agility: 'agi', intellect: 'int', stamina: 'sta', armor: 'armor', spirit: 'spi' };
const PROFESSIONS = ['engineering', 'leatherworking', 'blacksmithing', 'tailoring', 'alchemy', 'enchanting', 'skinning', 'mining', 'herbalism'];

const answer = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...HEADERS, 'Content-Type': 'application/json', 'Cache-Control': status === 200 ? 'public, max-age=60' : 'no-store' } });

// The page carries its data as "var characterProfileInitialState = {...};"
export function readPage(html) {
  const mark = 'characterProfileInitialState = ', at = html.indexOf(mark);
  if (at < 0) return null;
  const from = at + mark.length, end = html.indexOf('</script>', from);
  return JSON.parse(html.slice(from, end < 0 ? undefined : end).trim().replace(/;$/, '')).character || null;
}

export function toPayload(c, armoryUrl) {
  const gear = {}, items = {}, enchants = {}, armoryStats = {}, talents = [];
  for (const [theirs, slot] of Object.entries(SLOTS)) {
    const item = c.gear?.[theirs];
    if (!item?.id) continue;
    gear[slot] = item.id;
    items[slot] = { id: item.id, name: item.name || '' }; // the full name says which random stats it has: "Mighty Cloak of Healing"
    const enchant = (item.enchantments || []).find(e => (e.enchantment_slot?.id ?? 0) === 0); // 0 is the lasting one; Flametongue is in 8
    if (enchant?.enchantment_id) enchants[slot] = enchant.enchantment_id;
  }
  (function walk(o) {
    if (!o || typeof o !== 'object') return;
    const key = STATS[o.slug], value = o.value?.value;
    if (key && typeof value === 'number' && armoryStats[key] === undefined) armoryStats[key] = value;
    Object.values(o).forEach(walk);
  })(c.stats);
  for (const spec of c.specs || []) for (const t of spec.talents || []) if (t.rank > 0) talents.push({ tree: spec.name, name: t.name, rank: t.rank, id: t.id });
  const professions = Object.values(c.professions || {}).flat().filter(p => PROFESSIONS.includes((p?.name || '').toLowerCase()))
    .map(p => ({ id: p.name.toLowerCase(), name: p.name, skill: Math.max(0, ...(p.tiers || []).map(t => t.skillPoints || 0)), max: Math.max(0, ...(p.tiers || []).map(t => t.maxSkillPoints || 0)) || 300 }));
  return {
    source: 'wowsim-armory-worker', version: 2, armoryUrl, name: [c.name, c.surname].filter(Boolean).join(' '), firstName: c.name || '', surname: c.surname || '',
    ruleset: c.ruleset?.name || '', region: c.region || '', level: c.level || 0, class: (c.class?.slug || '').toLowerCase(), race: (c.race?.slug || '').replace(/-/g, '_').toLowerCase(),
    faction: (c.faction?.slug || '').toLowerCase(), guild: c.guild?.name || '', avatar: c.avatar?.url || '', render: '', pvpRank: c.pvp?.rank?.value || 0, honorableKills: c.pvp?.honorableKills?.value || 0,
    professions, gear, items, enchants, talents, armoryStats, lastUpdatedTimestamp: c.lastUpdatedTimestamp || null
  };
}

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: HEADERS });
    const url = new URL(request.url), get = (k) => (url.searchParams.get(k) || '').trim().toLowerCase();
    if (url.pathname === '/health') return answer({ ok: true, service: 'wowsim-armory', version: 2 });
    if (url.pathname !== '/character') return answer({ error: 'Use /character?region=us&name=cotto&surname=earthshaker' }, 404);
    const name = get('name'), surname = get('surname'), region = get('region') || 'us';
    if (!name || !surname) return answer({ error: 'Missing required query parameters: name and surname' }, 400);
    if (!/^[a-z]{2}$/.test(region)) return answer({ error: 'Unknown region' }, 400);
    const slug = `${name}-${surname}`.replace(/\s+/g, '-'), armoryUrl = `https://worldofwarcraft.blizzard.com/en-us/forever/${region}/armory/character/${encodeURIComponent(slug)}`;
    try {
      const page = await fetch(armoryUrl, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'text/html' } });
      if (!page.ok) return answer({ error: `Armory returned HTTP ${page.status} for ${slug} (${region.toUpperCase()}). Check character Name, Surname, and Region.`, armoryUrl }, 502);
      const character = readPage(await page.text());
      if (!character) return answer({ error: `The armory page of ${slug} holds no character.`, armoryUrl }, 502);
      return answer(toPayload(character, armoryUrl));
    } catch (e) {
      return answer({ error: `The armory could not be read: ${e.message}`, armoryUrl }, 502);
    }
  }
};
