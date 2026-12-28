/*
 * A simulated batch for the demo mode: real pops (cut from a recording of
 * popcorn in a pot) at random times, over synthetic kitchen noise.
 * Pop times follow a slightly right-skewed bell curve, like a real batch.
 */

const SLOT = 0.36; // seconds per pop in demo-pops.wav

function rng(seed) {
  // mulberry32
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(rand) {
  const u = 1 - rand();
  const v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/**
 * @param {BaseAudioContext} ctx
 * @param {object} o
 * @returns {Promise<{buffer: AudioBuffer, popTimes: number[]}>}
 */
export async function makeDemo(ctx, o = {}) {
  const {
    kernels = 160,
    popYield = 0.92,
    duration = 60,
    center = 26, // s, peak of popping
    spreadEarly = 6, // s, std-dev before the peak
    spreadLate = 8.5, // s, std-dev after the peak (late stragglers)
    seed = 7,
    noise = 1, // background loudness multiplier
    sizzleRate = 40, // faint oil crackles per second
  } = o;

  const res = await fetch(new URL('../model/demo-pops.wav', import.meta.url));
  if (!res.ok) throw new Error('the demo sounds did not load');
  const pops = (await ctx.decodeAudioData(await res.arrayBuffer())).getChannelData(0);
  const slot = Math.floor(SLOT * ctx.sampleRate);
  const nPops = Math.round(pops.length / slot);

  const rand = rng(seed);
  const fs = ctx.sampleRate;
  const n = Math.round(duration * fs);
  const buffer = ctx.createBuffer(1, n, fs);
  const d = buffer.getChannelData(0);

  // Background: hum + low rumble + hiss
  let lp = 0;
  const lpK = Math.exp((-2 * Math.PI * 300) / fs);
  for (let i = 0; i < n; i++) {
    const t = i / fs;
    lp = lpK * lp + (1 - lpK) * (rand() * 2 - 1);
    d[i] =
      noise *
      (0.02 * Math.sin(2 * Math.PI * 100 * t) +
        0.008 * Math.sin(2 * Math.PI * 200 * t + 1) +
        0.25 * lp +
        0.003 * (rand() * 2 - 1));
  }

  // Faint sizzle: tiny clicks (should NOT be counted)
  const nSizzle = Math.round(sizzleRate * duration);
  for (let k = 0; k < nSizzle; k++) {
    const i0 = Math.floor(rand() * (n - 64));
    const amp = noise * (0.002 + rand() * 0.006);
    for (let j = 0; j < 24; j++) d[i0 + j] += amp * (rand() * 2 - 1) * Math.exp(-j / 6);
  }

  // Pops
  const popTimes = [];
  for (let k = 0; k < kernels; k++) {
    if (rand() > popYield) continue; // an unpopped "old maid"
    const g = gauss(rand);
    const t = center + g * (g < 0 ? spreadEarly : spreadLate);
    if (t < 1 || t > duration - 0.5) continue;
    popTimes.push(t);
  }
  popTimes.sort((a, b) => a - b);

  for (const t of popTimes) {
    const amp = Math.pow(10, -0.9 + rand() * 0.8); // peaks at about -19 … -3 dBFS
    const from = Math.floor(rand() * nPops) * slot;
    const at = Math.floor(t * fs);
    for (let j = 0; j < slot && at + j < n && from + j < pops.length; j++) d[at + j] += amp * pops[from + j];
  }

  // Soft clip so nothing exceeds full scale
  for (let i = 0; i < n; i++) {
    const v = d[i];
    if (v > 0.95 || v < -0.95) d[i] = Math.tanh(v);
  }

  return { buffer, popTimes };
}
