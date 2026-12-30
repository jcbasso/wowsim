// Runs every check. This is the command to use before publishing.
//   node tests/run.mjs           check the files in this folder
//   node tests/run.mjs --head    check exactly what the last commit contains, ignoring uncommitted changes
//   node tests/run.mjs --all     also repeat the comparisons that passed before with the same simulator, data, addon and tests
//   node tests/run.mjs --live    wait until the published site matches the last commit, then check it there
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SITE = 'https://jcbasso.github.io/wowsim/';
const PUBLISHED = ['index.html', 'catalog_full.json', 'enchants_data.json', 'buffs_data.json', 'talents_data.json', 'scenarios_data.json', 'drop_rates.json'];
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 1 << 28, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, timeout: 30000 });
const hash = (data) => createHash('sha1').update(data).digest('hex');
const run = (file, args = [], cwd = root) => new Promise(done => {
  let text = '';
  const child = spawn(process.execPath, [path.join('tests', file), ...args], { cwd });
  child.stdout.on('data', d => { text += d; }); child.stderr.on('data', d => { text += d; });
  child.on('exit', code => { console.log(text.trimEnd()); done(code === 0); });
});
const start = Date.now(), results = {};
// The addon check and the wowsims comparisons see only the page's scripts, the data, the addon and their own files. When one passed
// with exactly these before, its result still holds, so a change to texts or styles does not repeat it.
const PASSED = path.join(root, 'tests', 'report', 'passed.json');
const passed = (() => { try { return JSON.parse(fs.readFileSync(PASSED, 'utf8')); } catch { return {}; } })();
const inputs = (folder) => {
  const files = fs.readdirSync(folder).filter(f => f.endsWith('.json')).concat(...['tests', 'addon'].map(d => fs.readdirSync(path.join(folder, d), { recursive: true }).map(f => path.join(d, f))))
    .filter(f => !/^tests[\\/](report([\\/]|$)|(check_page|check_engine|browser|audit)\.mjs$)/.test(f) && fs.statSync(path.join(folder, f)).isFile()).sort();
  const scripts = [...fs.readFileSync(path.join(folder, 'index.html'), 'utf8').matchAll(/<script[\s\S]*?<\/script>/g)].join('\n');
  return hash(JSON.stringify([process.version, hash(scripts), files.map(f => [f, hash(fs.readFileSync(path.join(folder, f)))])]));
};

if (process.argv.includes('--live')) {
  const commit = git('rev-parse', 'HEAD').toString().trim();
  const remote = git('ls-remote', 'origin', 'refs/heads/main').toString().split('\t')[0];
  if (remote !== commit) { console.log(`GitHub's main is at ${remote.slice(0, 7)} and this folder at ${commit.slice(0, 7)}. Push first.`); process.exit(1); }
  const want = Object.fromEntries(PUBLISHED.map(f => [f, hash(git('show', 'HEAD:' + f))]));
  let old = PUBLISHED;
  for (const end = Date.now() + 10 * 60000; old.length && Date.now() < end;) {
    const now = await Promise.all(old.map(f => fetch(`${SITE}${f}?check=${Date.now()}`, { signal: AbortSignal.timeout(20000) }).then(r => r.arrayBuffer()).then(b => hash(Buffer.from(b))).catch(() => '')));
    old = old.filter((f, i) => now[i] !== want[f]);
    if (old.length) await new Promise(r => setTimeout(r, 10000));
  }
  console.log(old.length ? `Still not published after 10 minutes: ${old.join(', ')}` : `The site has commit ${commit.slice(0, 7)} (${Math.round((Date.now() - start) / 1000)} s)`);
  if (old.length) process.exit(1);
  // The addon's release, made by .github/workflows/addon-release.yml: what WowUp downloads
  const version = git('show', 'HEAD:addon/WoWSimLab/WoWSimLab.toc').toString().match(/^## Version: *(\S+)/m)[1], zip = `WoWSimLab-${version}-forever.zip`;
  let release;
  for (const end = Date.now() + 5 * 60000; ;) {
    release = await fetch(`https://github.com/jcbasso/wowsim/releases/download/addon-v${version}/${zip}`, { signal: AbortSignal.timeout(30000) }).then(async r => r.ok ? Buffer.from(await r.arrayBuffer()) : `answer ${r.status}`).catch(e => e.cause?.message || e.message);
    if (Buffer.isBuffer(release) || Date.now() > end) break;
    await new Promise(r => setTimeout(r, 10000));
  }
  const good = Buffer.isBuffer(release) && release.toString('latin1', 0, 2) === 'PK' && release.includes('WoWSimLab/WoWSimLab.toc');
  console.log(good ? `The addon's release has ${zip}` : `The addon's release misses ${zip}: ${Buffer.isBuffer(release) ? 'not a zip of the addon' : release}`);
  results['addon release'] = good;
  results['live site'] = await run('check_page.mjs', ['--url', `${SITE}?check=${commit.slice(0, 7)}`]);
} else {
  let folder = root;
  if (process.argv.includes('--head')) {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'wowsim-head-'));
    git('archive', '--format=tar', '-o', path.join(folder, 'head.tar'), 'HEAD');
    execFileSync(process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar', ['-xf', 'head.tar'], { cwd: folder });
  }
  // The simulator checks use every core, so the browser checks come after them
  results['data and simulator'] = await run('check_engine.mjs', [], folder);
  const key = inputs(folder);
  for (const [name, file, title] of [
    ['in-game addon', 'check_addon.mjs', 'IN-GAME ADDON (its own code, against the page)'],
    ['wowsims comparison', 'compare_upstream.mjs', 'WOWSIMS COMPARISON (level 60, no buffs or consumables)'],
    ['gear comparison', 'compare_gear.mjs', 'GEAR COMPARISON (item swaps at level 60 against wowsims)'],
    ['levelling comparison', 'compare_levels.mjs', 'LEVELLING COMPARISON (DPS and item swaps at levels 22 to 52 against wowsims)'],
    ['tanks and healers', 'compare_roles.mjs', 'TANKS AND HEALERS (level 60 against wowsims)']
  ]) {
    console.log('\n' + title);
    if (passed[file] === key && !process.argv.includes('--all')) { console.log('  passed before, and nothing it uses has changed since (--all repeats it)'); results[name] = true; continue; }
    results[name] = await run(file, [], folder);
    if (results[name]) passed[file] = key; else delete passed[file];
    fs.mkdirSync(path.dirname(PASSED), { recursive: true }); fs.writeFileSync(PASSED, JSON.stringify(passed));
  }
  results.page = await run('check_page.mjs', [], folder);
  if (folder !== root) {
    fs.cpSync(path.join(folder, 'tests', 'report'), path.join(root, 'tests', 'report'), { recursive: true });
    fs.rmSync(folder, { recursive: true, force: true });
  }
}
console.log(`\nRESULT after ${Math.round((Date.now() - start) / 1000)} s`);
for (const name in results) console.log(`  ${results[name] ? 'PASS' : 'FAIL'}  ${name}`);
process.exitCode = Object.values(results).every(Boolean) ? 0 : 1;
