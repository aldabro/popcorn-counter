/* Print the results of tests/evaluate.mjs: node tests/report.mjs <name> [--short] */
import { readdirSync, readFileSync } from 'node:fs';

const name = process.argv[2];
const short = process.argv.includes('--short');
const rows = readdirSync('data/build')
  .filter((f) => new RegExp(`^result-${name}-\\d+\\.json$`).test(f))
  .flatMap((f) => JSON.parse(readFileSync('data/build/' + f, 'utf8')));
const sum = (r, k) => r.reduce((a, x) => a + x[k], 0);
const pct = (a, b) => ((100 * a) / Math.max(1, b)).toFixed(0).padStart(4) + '%';

for (const th of new Set(rows.map((r) => r.th))) {
  console.log(`\n${name}, threshold ${th}`);
  console.log('scene'.padEnd(20), 'pops'.padEnd(10), 'found  correct  counted/true   false per min without popcorn');
  for (const scene of short ? ['ALL'] : [...new Set(rows.map((r) => r.scene)), 'ALL']) {
    const s = rows.filter((r) => r.th === th && (scene === 'ALL' || r.scene === scene));
    const none = s.filter((r) => !r.pops);
    for (const src of ['pot', 'microwave']) {
      const q = s.filter((r) => r.pops === src);
      console.log(
        scene.padEnd(20), src.padEnd(10), pct(sum(q, 'hit'), sum(q, 'n')), ' ', pct(sum(q, 'hit'), sum(q, 'found')),
        '   ', (sum(q, 'found') / sum(q, 'n')).toFixed(2), src === 'pot' ? `          ${(sum(none, 'found') / none.length).toFixed(1)}` : '',
      );
    }
  }
  const cooked = rows.filter((r) => r.th === th && r.pops);
  const none = rows.filter((r) => r.th === th && !r.pops);
  const rang = cooked.filter((r) => r.alarm !== null);
  const early = rang.filter((r) => r.left > 0.15 * r.n).length;
  console.log(
    `stop alarm: ${rang.length} of ${cooked.length} batches, ${early} of them with more than 15% still to pop; ` +
      `false alarms without popcorn: ${none.filter((r) => r.alarm !== null).length} of ${none.length}`,
  );
}
