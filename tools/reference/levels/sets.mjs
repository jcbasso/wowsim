// Auto-Build sets below 60 (items wowsims has) with the next best items per slot
import fs from 'node:fs'; import { loadEngine } from '../../../tests/engine.mjs';
const cases=JSON.parse(fs.readFileSync(new URL('../../../tests/upstream_levels.json', import.meta.url))),e=loadEngine(),U=new Set(JSON.parse(fs.readFileSync(process.env.WOWSIM_REF + '/forever/assets/database/db.json')).items.map(i => i.id)),LV=(process.argv[3]||'32,42,52').split(',').map(Number);
const cat=Object.fromEntries(Object.entries(e.catalog).map(([k,l])=>[k,l.filter(i=>U.has(i.id)&&!i.rand)])),by=Object.fromEntries(Object.values(cat).flat().map(i=>[i.id,i])),out=[];
for(const c of cases){if(!LV.includes(c.level))continue;const m=by[c.gear.mainhand]||{},o=by[c.gear.offhand];
const who={characterClass:c.characterClass,spec:c.spec,race:c.race,level:c.level,talents:c.talents,buffs:{},weapons:m.is2H?'twohand':o?.itemClass===2?'dual_wield':'onehand_shield'};const g=e.buildSet(who,cat);for(const k in g)if(!g[k])delete g[k];
const alts=[];for(const s in g){const pool=cat[s.replace(/[12]$/,'')==='ring'?'ring':s.replace(/[12]$/,'')==='trinket'?'trinket':s]||cat[s]||[];if(s==='ring2'||s==='trinket2'||s==='mainhand'||s==='offhand')continue;
const worn=new Set(Object.values(g));pool.filter(i=>!worn.has(i.id)).map(i=>[i,e.scoreItem(i,s,who)]).filter(x=>x[1]>0&&(x[0].itemReqLvl||x[0].reqLvl||0)<=c.level&&(x[0].reqLvl||0)<=c.level).sort((a,b)=>b[1]-a[1]).slice(0,4).forEach(([i,v])=>alts.push([s,i.id,+(v-e.scoreItem(by[g[s]],s,who)).toFixed(1)]))}
out.push({...c,ref:c.gear,refdps:c.dps,gear:g,alts})}
const base={};for(const c of out)base[[c.characterClass,c.race,c.level].join('|')]=e.classBaseStats(c.characterClass,c.level);
fs.writeFileSync(process.argv[2],JSON.stringify({base,sets:out}));console.log(out.length,'sets')
