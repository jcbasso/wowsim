// Collects check results and prints them. Each suite is a list of [name, function]; a function throws to fail
// and may return a short note to show beside its name.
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
export function must(condition, message) { if (!condition) throw new Error(message); }
// Fails with every problem found, not only the first
export function none(problems, what) { if (problems.length) throw new Error(`${problems.length} ${what}:\n${[...new Set(problems)].slice(0, 12).join('\n')}`); }
