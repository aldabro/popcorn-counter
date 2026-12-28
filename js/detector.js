/*
 * The pop detector: audio in, pop times out.
 *
 *   microphone rate → 16 kHz → log-mel spectrum every 5 ms → background level
 *   removed per band → small convolutional network → score per 5 ms → peaks
 *
 * The network is trained in Python (see ml/). The features must match
 * ml/common.py exactly; `node tests/parity.mjs` checks that.
 *
 * Plain JavaScript without dependencies: it runs inside an AudioWorklet, frame
 * by frame, and also in Node for the tests.
 */

/** Windowed-sinc resampler from any rate to a lower one. */
class Resampler {
  constructor(from, to, emit) {
    this.step = from / to;
    this.emit = emit;
    const cutoff = Math.min(1, to / from) * 0.94;
    this.half = Math.ceil(16 / cutoff);
    this.phases = 64;
    const taps = 2 * this.half;
    this.taps = taps;
    this.table = new Float32Array((this.phases + 1) * taps);
    for (let p = 0; p <= this.phases; p++) {
      let sum = 0;
      for (let i = 0; i < taps; i++) {
        const x = i - this.half + 1 - p / this.phases;
        const a = Math.PI * cutoff * x;
        const w = Math.abs(x) >= this.half ? 0 : 0.5 + 0.5 * Math.cos((Math.PI * x) / this.half);
        sum += this.table[p * taps + i] = (x === 0 ? 1 : Math.sin(a) / a) * w;
      }
      for (let i = 0; i < taps; i++) this.table[p * taps + i] /= sum;
    }
    this.size = 1024;
    this.buf = new Float32Array(this.size);
    this.n = 0; // input samples so far
    this.k = 0; // output samples so far
    this.direct = from === to;
  }

  push(x) {
    if (this.direct) return this.emit(x);
    const mask = this.size - 1;
    this.buf[this.n++ & mask] = x;
    for (;;) {
      const pos = this.k * this.step;
      const base = Math.floor(pos);
      if (base + this.half >= this.n) return;
      const row = Math.round((pos - base) * this.phases) * this.taps;
      const first = base - this.half + 1;
      let s = 0;
      for (let i = 0; i < this.taps; i++) {
        const j = first + i;
        if (j >= 0) s += this.buf[j & mask] * this.table[row + i];
      }
      this.k++;
      this.emit(s);
    }
  }
}

/** Log-mel spectrum with the running background level removed. */
class Features {
  constructor(m) {
    this.m = m;
    const { window: W, fft: N, mels: M, sampleRate: sr } = m;
    this.win = new Float32Array(W);
    let sum = 0;
    for (let i = 0; i < W; i++) sum += this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / W);
    for (let i = 0; i < W; i++) this.win[i] /= sum;

    const toMel = (f) => 2595 * Math.log10(1 + f / 700);
    const toHz = (x) => 700 * (10 ** (x / 2595) - 1);
    const lo = toMel(m.fmin);
    const hi = toMel(m.fmax);
    const edge = Array.from({ length: M + 2 }, (_, i) => toHz(lo + ((hi - lo) * i) / (M + 1)));
    this.filters = [];
    for (let b = 0; b < M; b++) {
      const w = [];
      let start = -1;
      for (let i = 0; i <= N / 2; i++) {
        const f = (i * sr) / N;
        const v = Math.min((f - edge[b]) / (edge[b + 1] - edge[b]), (edge[b + 2] - f) / (edge[b + 2] - edge[b + 1]));
        if (v > 0) {
          if (start < 0) start = i;
          w.push(v);
        }
      }
      this.filters.push({ start: Math.max(0, start), w: Float32Array.from(w) });
    }

    const bits = Math.log2(N);
    this.rev = new Uint16Array(N);
    for (let i = 0; i < N; i++) this.rev[i] = (this.rev[i >> 1] >> 1) | ((i & 1) << (bits - 1));
    this.cos = Float64Array.from({ length: N / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / N));
    this.sin = Float64Array.from({ length: N / 2 }, (_, i) => Math.sin((2 * Math.PI * i) / N));
    this.re = new Float64Array(N);
    this.im = new Float64Array(N);
    this.power = new Float64Array(N / 2 + 1);
    this.floor = new Float64Array(M);
    this.out = new Float32Array(M);
    this.count = 0;
  }

  /** ring: circular buffer of samples, end: index after the newest one */
  compute(ring, end) {
    const { m, re, im, rev, cos, sin, floor, out } = this;
    const { window: W, fft: N } = m;
    const mask = ring.length - 1;
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < W; i++) re[rev[i]] = ring[(end - W + i) & mask] * this.win[i];
    for (let size = 2; size <= N; size *= 2) {
      const half = size / 2;
      const stride = N / size;
      for (let a = 0; a < N; a += size) {
        for (let j = 0, k = 0; j < half; j++, k += stride) {
          const p = a + j;
          const q = p + half;
          const tr = re[q] * cos[k] + im[q] * sin[k];
          const ti = im[q] * cos[k] - re[q] * sin[k];
          re[q] = re[p] - tr;
          im[q] = im[p] - ti;
          re[p] += tr;
          im[p] += ti;
        }
      }
    }
    for (let i = 0; i <= N / 2; i++) this.power[i] = re[i] * re[i] + im[i] * im[i];

    const warm = this.count < 60 ? 1 / (this.count + 1) : 0;
    const up = Math.max(m.floorUp, warm);
    const down = Math.max(m.floorDown, warm);
    for (let b = 0; b < m.mels; b++) {
      const { start, w } = this.filters[b];
      let e = m.eps;
      for (let i = 0; i < w.length; i++) e += this.power[start + i] * w[i];
      const v = Math.log(e);
      if (this.count === 0) floor[b] = v;
      floor[b] += (v > floor[b] ? up : down) * (v - floor[b]);
      out[b] = Math.max(-m.clip, Math.min(m.clip, (v - floor[b]) / m.scale));
    }
    this.count++;
    return out;
  }
}

function unpack({ data, scale }) {
  const bytes = typeof atob === 'function' ? atob(data) : Buffer.from(data, 'base64').toString('binary');
  const out = new Float32Array(bytes.length / 2);
  for (let i = 0; i < out.length; i++) {
    const v = bytes.charCodeAt(2 * i) | (bytes.charCodeAt(2 * i + 1) << 8);
    out[i] = (v > 32767 ? v - 65536 : v) * scale;
  }
  return out;
}

/** Decode the weights. Done on the page: AudioWorklets have no atob(). */
export function loadModel(json) {
  const w = {};
  for (const [k, v] of Object.entries(json.layers)) w[k] = unpack(v);
  const { layers, ...rest } = json;
  return { ...rest, weights: w, c1: layers['c1.w'].shape, c2: layers['c2.w'].shape, channels: layers['mix.w'].shape[0] };
}

/** History of the last `length` output vectors of a layer (zeros at first). */
class History {
  constructor(length, width) {
    this.rows = Array.from({ length }, () => new Float32Array(width));
    this.i = 0;
  }
  /** The slot for the newest row. */
  next() {
    this.i = (this.i + 1) % this.rows.length;
    return this.rows[this.i];
  }
  /** Row from `age` steps ago (0 = newest). */
  at(age) {
    const n = this.rows.length;
    return this.rows[(this.i - age + n) % n];
  }
}

/**
 * The network, one frame at a time. Each layer keeps the few past frames it
 * needs, so nothing is computed twice. The score that comes out belongs to the
 * frame `lookahead` steps ago.
 */
class Network {
  constructor(model) {
    this.m = model;
    const M = model.mels;
    this.bins1 = (M - 5) / 2 + 1 | 0;
    this.bins2 = (this.bins1 - 5) / 2 + 1 | 0;
    this.ch1 = model.c1[0];
    this.ch2 = model.c2[0];
    this.C = model.channels;
    this.h0 = new History(3, M);
    this.h1 = new History(3, this.ch1 * this.bins1);
    this.flat = new Float32Array(this.ch2 * this.bins2);
    this.tmp = new Float32Array(this.C);
    this.hist = model.dilations.map((d) => new History(4 * d + 1, this.C));
    this.last = new Float32Array(this.C);
    this.frames = 0;
  }

  /** 3×5 convolution (time × band, stride 2 over bands) with ReLU. */
  conv(hist, chIn, binsIn, w, b, chOut, binsOut, out) {
    const rows = [hist.at(2), hist.at(1), hist.at(0)];
    for (let o = 0; o < chOut; o++) {
      for (let f = 0; f < binsOut; f++) {
        let s = b[o];
        let k = o * chIn * 15;
        for (let c = 0; c < chIn; c++) {
          const at = c * binsIn + 2 * f;
          for (let t = 0; t < 3; t++, k += 5) {
            const r = rows[t];
            s += r[at] * w[k] + r[at + 1] * w[k + 1] + r[at + 2] * w[k + 2] + r[at + 3] * w[k + 3] + r[at + 4] * w[k + 4];
          }
        }
        out[o * binsOut + f] = s > 0 ? s : 0;
      }
    }
  }

  dense(x, w, b, out) {
    const n = x.length;
    for (let o = 0; o < out.length; o++) {
      let s = b[o];
      const k = o * n;
      for (let i = 0; i < n; i++) s += x[i] * w[k + i];
      out[o] = s > 0 ? s : 0;
    }
  }

  step(features) {
    const { m, C } = this;
    const w = m.weights;
    this.h0.next().set(features);
    this.conv(this.h0, 1, m.mels, w['c1.w'], w['c1.b'], this.ch1, this.bins1, this.h1.next());
    this.conv(this.h1, this.ch1, this.bins1, w['c2.w'], w['c2.b'], this.ch2, this.bins2, this.flat);
    let x = this.last;
    this.dense(this.flat, w['mix.w'], w['mix.b'], x);
    for (let i = 0; i < m.dilations.length; i++) {
      const d = m.dilations[i];
      const h = this.hist[i];
      h.next().set(x);
      const dw = w[`d${i}.w`];
      const db = w[`d${i}.b`];
      const mid = h.at(2 * d);
      for (let c = 0; c < C; c++) {
        let s = db[c];
        for (let k = 0; k < 5; k++) s += h.at((4 - k) * d)[c] * dw[c * 5 + k];
        this.tmp[c] = s;
      }
      this.dense(this.tmp, w[`p${i}.w`], w[`p${i}.b`], x);
      for (let c = 0; c < C; c++) x[c] += mid[c];
    }
    let z = w['out.b'][0];
    for (let c = 0; c < C; c++) z += x[c] * w['out.w'][c];
    return 1 / (1 + Math.exp(-z));
  }
}

export class PopDetector {
  /** @param {number} rate sample rate of the input  @param model from loadModel() */
  constructor(rate, model) {
    this.model = model;
    this.threshold = model.threshold;
    this.features = new Features(model);
    this.net = new Network(model);
    this.ring = new Float32Array(1024);
    this.n = 0;
    this.resampler = new Resampler(rate, model.sampleRate, (x) => this.sample(x));
    this.scores = new Float32Array(5); // the peak picker looks 2 frames each way
    this.frame = -1; // frame the newest score belongs to
    this.lastPop = -1e9;
    this.warmup = 0.3; // s, while the background level settles
    this.muted = []; // [from, to] in seconds
    this.energy = 0;
    this.energyN = 0;
    this.onPop = null; // (seconds, score)
    this.onScore = null; // (frame, score), for the tests
  }

  /** Seconds of audio heard so far. */
  get time() {
    return this.n / this.model.sampleRate;
  }

  /** Ignore pops between two times, e.g. while our own alarm beeps. */
  mute(from, to) {
    this.muted = this.muted.filter((m) => m[1] > this.time - 2);
    this.muted.push([from, to]);
  }

  process(input) {
    for (let i = 0; i < input.length; i++) this.resampler.push(input[i]);
  }

  /** Level in dB since the last call. */
  level() {
    const db = 10 * Math.log10(this.energy / Math.max(1, this.energyN) + 1e-12);
    this.energy = this.energyN = 0;
    return db;
  }

  sample(x) {
    const { window: W, hop } = this.model;
    this.ring[this.n++ & 1023] = x;
    this.energy += x * x;
    this.energyN++;
    if (this.n < W || (this.n - W) % hop) return;
    const score = this.net.step(this.features.compute(this.ring, this.n));
    const f = (this.n - W) / hop - this.model.lookahead;
    if (f < 0) return;
    if (this.onScore) this.onScore(f, score);
    this.scores.copyWithin(0, 1);
    this.scores[4] = score;
    this.pick(f - 2);
  }

  pick(f) {
    const s = this.scores;
    const p = s[2];
    if (f < 0 || p < this.threshold || p < s[0] || p < s[1] || p < s[3] || p < s[4]) return;
    const { hop, window: W, sampleRate, minGap } = this.model;
    if (f - this.lastPop < Math.round((minGap * sampleRate) / hop)) return;
    const t = (f * hop + W / 2) / sampleRate;
    if (t < this.warmup || this.muted.some(([a, b]) => t >= a && t <= b)) return;
    this.lastPop = f;
    if (this.onPop) this.onPop(t, p);
  }
}
