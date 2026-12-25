// Runs every check. This is the command to use before publishing.
//   node tests/run.mjs           check the files in this folder
//   node tests/run.mjs --head    check exactly what the last commit contains, ignoring uncommitted changes
//   node tests/run.mjs --live    wait until the published site matches the last commit, then check it there
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SITE = 'https://jcbasso.github.io/wowsim/';
const PUBLISHED = ['index.html', 'catalog_full.json', 'enchants_data.json', 'buffs_data.json', 'talents_data.json', 'scenarios_data.json'];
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
  console.log('\nIN-GAME ADDON (its own code, against the page)');
  results['in-game addon'] = await run('check_addon.mjs', [], folder);
  console.log('\nWOWSIMS COMPARISON (level 60, no buffs or consumables)');
  results['wowsims comparison'] = await run('compare_upstream.mjs', [], folder);
  console.log('\nGEAR COMPARISON (item swaps at level 60 against wowsims)');
  results['gear comparison'] = await run('compare_gear.mjs', [], folder);
  console.log('\nLEVELLING COMPARISON (DPS and item swaps at levels 22 to 52 against wowsims)');
  results['levelling comparison'] = await run('compare_levels.mjs', [], folder);
  console.log('\nTANKS AND HEALERS (level 60 against wowsims)');
  results['tanks and healers'] = await run('compare_roles.mjs', [], folder);
  results.page = await run('check_page.mjs', [], folder);
  if (folder !== root) {
    fs.cpSync(path.join(folder, 'tests', 'report'), path.join(root, 'tests', 'report'), { recursive: true });
    fs.rmSync(folder, { recursive: true, force: true });
  }
}
console.log(`\nRESULT after ${Math.round((Date.now() - start) / 1000)} s`);
for (const name in results) console.log(`  ${results[name] ? 'PASS' : 'FAIL'}  ${name}`);
process.exitCode = Object.values(results).every(Boolean) ? 0 : 1;
