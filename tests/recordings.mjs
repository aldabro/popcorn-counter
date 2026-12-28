/*
 * Run the detector and the alarm logic over the two full recordings.
 *   node tests/recordings.mjs [model.json | v0.1]
 * "reference" is a rule-based count (ml/extract_pops.py), not a human one.
 */
import { readFileSync } from 'node:fs';
import { runInThisContext } from 'node:vm';
import { loadModel, PopDetector } from '../js/detector.js';
import { Session } from '../js/stats.js';

const arg = process.argv[2] || 'model/pop-model.json';
let make;
if (arg === 'v0.1') {
  const Old = runInThisContext(readFileSync('data/build/v01-worklet.js', 'utf8') + ';PopDetector');
  make = () => {
    const d = new Old(16000);
    d.setParams({ thresholdDb: 10, riseDb: 8, voiceFilter: true });
    return d;
  };
} else {
  const model = loadModel(JSON.parse(readFileSync(arg, 'utf8')));
  make = () => new PopDetector(model.sampleRate, model);
}
const npy = (f, T) => {
  const b = readFileSync(f);
  const at = 10 + b.readUInt16LE(8);
  return new T(b.buffer.slice(b.byteOffset + at, b.byteOffset + b.length));
};
for (const [name, before] of [['pot', 55], ['microwave', 35]]) {
  const x = npy(`data/build/${name}.npy`, Float32Array);
  const ref = [...npy(`data/build/${name}_reference.npy`, Float64Array)];
  const d = make();
  const s = new Session();
  const pops = [];
  d.onPop = (t) => {
    pops.push(t);
    s.add(t);
  };
  let next = 0.25;
  for (let i = 0; i < x.length; i += 128) {
    d.process(x.subarray(i, i + 128));
    if (d.time >= next) {
      s.evaluate(d.time, { alertPct: 0, gapSec: 2.5 });
      next += 0.25;
    }
  }
  const used = new Set();
  let hit = 0;
  for (const t of ref) {
    const k = pops.findIndex((p, i) => !used.has(i) && Math.abs(p - t) < 0.03);
    if (k >= 0) {
      used.add(k);
      hit++;
    }
  }
  const last = ref[ref.length - 1];
  console.log(
    `${name}: counted ${pops.length}, reference ${ref.length}, ${hit} in common; ` +
      `${pops.filter((t) => t < before).length} before the popping began (${before} s); ` +
      `alarm at ${s.alarmAt === null ? 'never' : s.alarmAt.toFixed(1) + ' s'}` +
      `${s.alarmReason ? ` (${s.alarmReason})` : ''}, ${s.alarmAt === null ? '' : ref.filter((t) => t > s.alarmAt).length + ' reference pops after it, '}last at ${last.toFixed(1)} s`,
  );
}
