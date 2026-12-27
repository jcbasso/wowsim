// Collects check results and prints them. Each suite is a list of [name, function]; a function throws to fail
// and may return a short note to show beside its name.
import fs from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

export async function runChecks(title, checks, log = console.log) {
  let failed = 0;
  log(`\n${title}`);
  for (const [name, check] of checks) {
    const start = performance.now();
    try {
      const note = await check();
      log(`  ok    ${name}${note ? '  (' + note + ')' : ''}  ${((performance.now() - start) / 1000).toFixed(1)}s`);
    } catch (e) {
      failed++;
      log(`  FAIL  ${name}\n        ${String(e.message || e).split('\n').slice(0, 14).join('\n        ')}`);
    }
  }
  return failed;
}
const TIMES = new URL('./report/times.json', import.meta.url);
// The checks of all suites ([title, checks]) spread over worker threads that run the same file, the longest first. So a check
// cannot rely on another one having run before it. Results are printed in the order of the list. A check may return
// { note, data }: the data of all checks comes back with the number of failures. `only` picks checks by a part of their name.
export async function runShared(file, suites, { workers = 4, only = '' } = {}) {
  const all = suites.flatMap(([title, checks]) => checks.map(([name, check]) => ({ title, name, check })));
  if (!isMainThread) {
    await new Promise(done => parentPort.on('message', async (i) => {
      if (i === null) { parentPort.close(); return done(); }
      const lines = [], data = [];
      const failed = await runChecks('', [[all[i].name, async () => { const r = await all[i].check(); if (r && r.data) { data.push(r.data); return r.note; } return r; }]], (line) => lines.push(line));
      parentPort.postMessage({ i, failed, line: lines[1], data: data[0] });
    }).postMessage(null));
    return { failed: 0, data: [] };
  }
  let times = {}; try { times = JSON.parse(fs.readFileSync(TIMES, 'utf8')); } catch { /* the first run */ }
  const wanted = all.map((_, i) => i).filter(i => all[i].name.toLowerCase().includes(only.toLowerCase())), results = [];
  if (!wanted.length) throw new Error(`no check has "${only}" in its name`);
  const queue = [...wanted].sort((a, b) => (times[all[b].name] ?? 15) - (times[all[a].name] ?? 15));
  let printed = 0, title = '';
  const print = () => {
    for (; printed < wanted.length && results[wanted[printed]]; printed++) {
      const at = all[wanted[printed]]; if (at.title !== title) console.log('\n' + (title = at.title));
      console.log(results[wanted[printed]].line);
    }
  };
  await Promise.all(Array.from({ length: Math.min(workers, queue.length) }, () => new Promise((done, fail) => {
    const worker = new Worker(file, { argv: process.argv.slice(2), workerData: { shared: true } }); let since = 0;
    worker.on('message', (r) => {
      if (r) { results[r.i] = r; if (!r.failed) times[all[r.i].name] = Math.round((performance.now() - since) / 100) / 10; print(); }
      since = performance.now(); worker.postMessage(queue.length ? queue.shift() : null);
    }).on('error', fail).on('exit', done);
  })));
  const lost = wanted.filter(i => !results[i]); if (lost.length) { console.log(`  FAIL  ${lost.length} checks never finished: ${lost.map(i => all[i].name).join('; ')}`); }
  fs.mkdirSync(new URL('./report/', import.meta.url), { recursive: true }); fs.writeFileSync(TIMES, JSON.stringify(times, null, 1));
  return { failed: lost.length + results.reduce((n, r) => n + (r ? r.failed : 0), 0), data: results.map(r => r && r.data).filter(Boolean) };
}
export const isShared = () => !isMainThread && Boolean(workerData && workerData.shared);
export function must(condition, message) { if (!condition) throw new Error(message); }
// Fails with every problem found, not only the first
export function none(problems, what) { if (problems.length) throw new Error(`${problems.length} ${what}:\n${[...new Set(problems)].slice(0, 12).join('\n')}`); }
