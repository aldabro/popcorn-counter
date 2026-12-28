/*
 * Compare detectors on the scenes from ml/make_tests.py, using the real browser code.
 *   node tests/evaluate.mjs <name> <model.json | v0.1> [threshold ...]
 * SHARD=1/4 runs a quarter of the scenes; `node tests/report.mjs <name>` adds the shards up.
 * "v0.1" needs the old detector:
 *   git show v0.1:js/pop-worklet.js > data/build/v01-worklet.js
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { runInThisContext } from 'node:vm';
import { loadModel, PopDetector } from '../js/detector.js';
import { Session } from '../js/stats.js';

const RATE = 48000;
const dir = 'data/build/tests/';
const [name, modelPath, ...ths] = process.argv.slice(2);
const [shard, shards] = (process.env.SHARD || '1/1').split('/').map(Number);
const index = JSON.parse(readFileSync(dir + 'index.json', 'utf8')).filter((_, i) => i % shards === shard - 1);

let detect;
if (modelPath === 'v0.1') {
  const Old = runInThisContext(readFileSync('data/build/v01-worklet.js', 'utf8') + ';PopDetector');
  detect = (x) => {
    const d = new Old(RATE);
    d.setParams({ thresholdDb: 10, riseDb: 8, voiceFilter: true }); // the app's defaults
    const out = [];
    d.onPop = (t) => out.push([t, 1]);
    for (let i = 0; i < x.length; i += 128) d.process(x.subarray(i, i + 128));
    return out;
  };
} else {
  const model = loadModel(JSON.parse(readFileSync(modelPath, 'utf8')));
  detect = (x) => {
    const d = new PopDetector(RATE, model);
    d.threshold = Math.min(...(ths.length ? ths.map(Number) : [model.threshold]));
    const out = [];
    d.onPop = (t, p) => out.push([t, p]);
    for (let i = 0; i < x.length; i += 128) d.process(x.subarray(i, i + 128));
    return out;
  };
  if (!ths.length) ths.push(model.threshold);
}

function match(found, truth) {
  let i = 0;
  let j = 0;
  const hit = new Set();
  while (i < found.length && j < truth.length) {
    if (Math.abs(found[i] - truth[j]) <= 0.03) {
      hit.add(j++);
      i++;
    } else if (found[i] < truth[j]) i++;
    else j++;
  }
  return hit;
}

/** When would the app's stop alarm go off (without a kernel count)? */
function alarmAt(times, seconds) {
  const s = new Session();
  let k = 0;
  for (let t = 0.25; t <= seconds; t += 0.25) {
    while (k < times.length && times[k] <= t) s.add(times[k++]);
    s.evaluate(t, { alertPct: 0, gapSec: 2.5 });
    if (s.alarmAt !== null) return s.alarmAt;
  }
  return null;
}

const rows = [];
const t0 = Date.now();
for (const it of index) {
  const b = readFileSync(dir + it.file);
  const all = detect(new Float32Array(b.buffer, b.byteOffset, b.length / 4));
  for (const th of ths.length ? ths.map(Number) : [0]) {
    const found = all.filter((p) => p[1] >= th).map((p) => p[0]);
    const hit = match(found, it.times);
    const alarm = alarmAt(found, it.seconds);
    rows.push({
      alarm, left: alarm === null ? 0 : it.times.filter((t) => t > alarm).length,
      scene: it.scene, pops: it.pops, th, n: it.times.length, found: found.length, hit: hit.size,
      audible: it.audible.filter(Boolean).length, hitAudible: it.audible.filter((a, j) => a && hit.has(j)).length,
    });
  }
}
const speed = (index.length * 60000) / (Date.now() - t0);
writeFileSync(`data/build/result-${name}-${shard}.json`, JSON.stringify(rows));
console.log(`${name} ${shard}/${shards}: ${speed.toFixed(0)}x real time`);
