/* Check that js/detector.js computes the same scores as the Python network. */
import { readFileSync } from 'node:fs';
import { loadModel, PopDetector } from '../js/detector.js';

const read = (f) => {
  const b = readFileSync(f);
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
};
const model = loadModel(JSON.parse(readFileSync(process.argv[2] || 'model/pop-model.json', 'utf8')));
const want = read('data/build/parity-scores.f32');
const d = new PopDetector(model.sampleRate, model);
let worst = 0;
let n = 0;
d.onScore = (f, p) => {
  if (f < 80 || f >= want.length - 80) return; // edges are padded differently
  worst = Math.max(worst, Math.abs(p - want[f]));
  n++;
};
d.process(read('data/build/parity-audio.f32'));
console.log(`${n} frames compared, largest difference ${worst.toFixed(5)}`);
process.exit(n > 1000 && worst < 0.01 ? 0 : 1);
