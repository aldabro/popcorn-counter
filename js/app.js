import { Session, MIN_FIT_POPS } from './stats.js';
import { RateChart, fmtTime } from './chart.js';
import { makeDemo } from './demo.js';
import { loadModel } from './detector.js';
import { Recording, MAX_MINUTES } from './recorder.js';

const $ = (id) => document.getElementById(id);

/* ───────────── Constants ───────────── */

// Kernels per gram, from supplier spec sheets (kernels per 10 g ÷ 10)
const KPG = { butterfly: 6.5, mushroom: 5.2 };
// Share of a microwave bag's net weight that is kernels (rest: fat, salt)
const BAG_KERNEL_SHARE = 0.7;
// Demo batch
const DEMO_GRAMS = 25;
const DEMO_KERNELS = Math.round(DEMO_GRAMS * KPG.butterfly);
// Sensitivity 1…10 → how sure the model must be (0–1) that a sound is a pop.
// 5 uses the model's own best threshold.
const SENS_STEP = 0.7; // per step, on the logit scale

const SETTINGS_KEY = 'popcorn-counter:settings:v2';
const HISTORY_KEY = 'popcorn-counter:history';

/* ───────────── Storage (best effort) ───────────── */

function load(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v ? JSON.parse(v) : fallback;
  } catch {
    return fallback;
  }
}
function store(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode etc. – fine */
  }
}

const DEFAULTS = {
  grams: '',
  form: 'loose',
  variety: 'butterfly',
  kpg: 6.5,
  sensitivity: 5,
  alertPct: 85,
  gapSec: 2.5,
  sound: true,
  demoSound: true,
  record: false,
};
const settings = { ...DEFAULTS, ...load(SETTINGS_KEY, {}) };
const saveSettings = () => store(SETTINGS_KEY, settings);

/* ───────────── Derived values ───────────── */

function kernelsPerGram() {
  if (settings.variety === 'custom') {
    const v = parseFloat(settings.kpg);
    return v > 0 ? v : KPG.butterfly;
  }
  return KPG[settings.variety] || KPG.butterfly;
}

function estimatedKernels() {
  const g = parseFloat(settings.grams);
  if (!(g > 0)) return 0;
  const share = settings.form === 'bag' ? BAG_KERNEL_SHARE : 1;
  return Math.round(g * share * kernelsPerGram());
}

function threshold(model) {
  const logit = Math.log(model.threshold / (1 - model.threshold)) - (settings.sensitivity - 5) * SENS_STEP;
  return 1 / (1 + Math.exp(-logit));
}

let modelPromise = null;
function getModel() {
  modelPromise ??= fetch(new URL('../model/pop-model.json', import.meta.url))
    .then((r) => {
      if (!r.ok) throw new Error('the detection model did not load');
      return r.json();
    })
    .then(loadModel)
    .catch((err) => {
      modelPromise = null; // try again next time
      throw err;
    });
  return modelPromise;
}

/* ───────────── Setup form ───────────── */

const el = {
  grams: $('grams'),
  variety: $('variety'),
  kpg: $('kpg'),
  customField: $('custom-field'),
  formHint: $('form-hint'),
  estimate: $('estimate'),
  start: $('start'),
  demo: $('demo'),
  notice: $('notice'),
  setup: $('setup'),
  live: $('live'),
  status: $('status'),
  ack: $('ack'),
  count: $('count'),
  pct: $('pct'),
  pctLabel: $('pct-label'),
  pctBlock: $('pct-block'),
  progress: $('progress'),
  progressFill: $('progress-fill'),
  progressMarker: $('progress-marker'),
  popLayer: $('pop-layer'),
  demoTag: $('demo-tag'),
  meterFill: $('meter-fill'),
  scoreFill: $('score-fill'),
  scoreThreshold: $('score-threshold'),
  meterHint: $('meter-hint'),
  finish: $('finish'),
  reset: $('reset'),
  again: $('again'),
  sensitivity: $('sensitivity'),
  sensitivityOut: $('sensitivity-out'),
  alertPct: $('alert-pct'),
  gapSec: $('gap-sec'),
  sound: $('sound'),
  demoSound: $('demo-sound'),
  record: $('record'),
  recChip: $('rec-chip'),
  recCard: $('rec-card'),
  recInfo: $('rec-info'),
  recPlayer: $('rec-player'),
  recSave: $('rec-save'),
  recShare: $('rec-share'),
  recDiscard: $('rec-discard'),
  historyCard: $('history-card'),
  history: $('history'),
  clearHistory: $('clear-history'),
};

function renderEstimate() {
  const n = estimatedKernels();
  const kpg = kernelsPerGram();
  el.customField.hidden = settings.variety !== 'custom';
  el.formHint.textContent =
    settings.form === 'bag'
      ? 'Use the net weight printed on the bag. About 70% of it is kernels; the rest is oil or butter and salt.'
      : '';
  el.estimate.replaceChildren();
  if (n > 0) {
    const strong = document.createElement('strong');
    strong.textContent = `≈ ${n.toLocaleString()} kernels`;
    const g = parseFloat(settings.grams);
    const how =
      settings.form === 'bag'
        ? ` (${g} g × 70% kernels × ${kpg} per g)`
        : ` (${g} g × ${kpg} kernels per g)`;
    el.estimate.append(strong, how);
  } else {
    el.estimate.textContent =
      'Enter the amount to see what share has popped. Counting and the slow-down alarm work without it.';
  }
}

function initForm() {
  el.grams.value = settings.grams;
  el.variety.value = settings.variety;
  el.kpg.value = settings.kpg;
  document.querySelector(`input[name="form"][value="${settings.form}"]`).checked = true;
  el.sensitivity.value = settings.sensitivity;
  el.alertPct.value = String(settings.alertPct);
  el.gapSec.value = String(settings.gapSec);
  el.sound.checked = settings.sound;
  el.demoSound.checked = settings.demoSound;
  el.record.checked = settings.record;
  renderSensitivity();
  renderEstimate();

  el.grams.addEventListener('input', () => {
    settings.grams = el.grams.value;
    saveSettings();
    renderEstimate();
  });
  document.querySelectorAll('.chip[data-grams]').forEach((b) =>
    b.addEventListener('click', () => {
      el.grams.value = b.dataset.grams;
      settings.grams = b.dataset.grams;
      saveSettings();
      renderEstimate();
    }),
  );
  document.querySelectorAll('input[name="form"]').forEach((r) =>
    r.addEventListener('change', () => {
      settings.form = r.value;
      saveSettings();
      renderEstimate();
    }),
  );
  el.variety.addEventListener('change', () => {
    settings.variety = el.variety.value;
    saveSettings();
    renderEstimate();
  });
  el.kpg.addEventListener('input', () => {
    settings.kpg = el.kpg.value;
    saveSettings();
    renderEstimate();
  });
  el.sensitivity.addEventListener('input', () => {
    settings.sensitivity = parseInt(el.sensitivity.value, 10);
    saveSettings();
    renderSensitivity();
    if (audio) audio.node.port.postMessage({ type: 'threshold', value: threshold(audio.model) });
  });
  el.alertPct.addEventListener('change', () => {
    settings.alertPct = parseFloat(el.alertPct.value);
    saveSettings();
    renderProgressMarker();
  });
  el.gapSec.addEventListener('change', () => {
    settings.gapSec = parseFloat(el.gapSec.value);
    saveSettings();
  });
  el.sound.addEventListener('change', () => {
    settings.sound = el.sound.checked;
    saveSettings();
  });
  el.record.addEventListener('change', () => {
    settings.record = el.record.checked;
    saveSettings();
  });
  el.demoSound.addEventListener('change', () => {
    settings.demoSound = el.demoSound.checked;
    saveSettings();
    if (audio && audio.gain) audio.gain.gain.value = settings.demoSound ? 0.8 : 0;
  });
}

function renderSensitivity() {
  const s = settings.sensitivity;
  const word = s <= 3 ? 'low' : s <= 7 ? 'normal' : 'high';
  el.sensitivityOut.textContent = `${s} (${word})`;
}

/* ───────────── Support check ───────────── */

function showNotice(msg) {
  el.notice.textContent = msg;
  el.notice.hidden = !msg;
}

function checkSupport() {
  const hasWorklet = typeof window.AudioWorkletNode === 'function';
  const hasMic = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  if (!hasWorklet) {
    el.start.disabled = true;
    el.demo.disabled = true;
    showNotice(
      'This browser is missing the audio features this app needs. Please use a current version of Chrome, Firefox, Safari or Edge.',
    );
    return;
  }
  if (!window.isSecureContext || !hasMic) {
    el.start.disabled = true;
    showNotice(
      window.isSecureContext
        ? 'This browser does not give web pages access to the microphone. The demo still works.'
        : 'Microphone access only works over HTTPS (or on localhost). Open the page via its https:// address. The demo still works.',
    );
  }
}

/* ───────────── Audio + session ───────────── */

let audio = null; // { ctx, node, src, stream, gain, kind }
let session = null;
let recording = null; // Recording of the current or last batch, if turned on
let t0 = 0; // AudioContext time at which the session started
let state = 'setup'; // setup | running | finished
let finalNow = 0;
let meter = null;
let shownLevel = -120;
let shownScore = 0;
let silentSince = null;
let countShown = -1;
let alarm = { started: false, acked: false, timer: null };
let wakeLock = null;
let slowTimer = null;
let rafId = null;
let lastEval = null;

const chart = new RateChart($('chart'), $('chart-tip'));

function now() {
  if (state === 'finished') return finalNow;
  return audio ? Math.max(0, audio.ctx.currentTime - t0) : 0;
}

async function start(kind) {
  showNotice('');
  el.start.disabled = el.demo.disabled = true;
  let ctx = null;
  let stream = null;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC({ latencyHint: 'interactive' });
    const resumed = ctx.resume(); // must be called inside the click

    if (kind === 'mic') {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
        },
        video: false,
      });
    }

    const [model] = await Promise.all([
      getModel(),
      ctx.audioWorklet.addModule(new URL('./worklet.js', import.meta.url)),
      resumed,
    ]);

    const record = kind === 'mic' && settings.record;
    const node = new AudioWorkletNode(ctx, 'pop-detector', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      processorOptions: { model, threshold: threshold(model), record },
    });
    node.connect(ctx.destination); // outputs silence; keeps the node running everywhere

    let src;
    let gain = null;
    let kernels;
    if (kind === 'mic') {
      src = ctx.createMediaStreamSource(stream);
      src.connect(node);
      kernels = estimatedKernels();
    } else {
      const { buffer } = await makeDemo(ctx, {
        kernels: DEMO_KERNELS,
        seed: (Math.random() * 1e9) | 0,
      });
      src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(node);
      gain = ctx.createGain();
      gain.gain.value = settings.demoSound ? 0.8 : 0;
      src.connect(gain).connect(ctx.destination);
      src.onended = () => {
        if (audio && audio.src === src && state === 'running') finish();
      };
      src.start();
      kernels = DEMO_KERNELS;
    }

    node.port.onmessage = onWorkletMessage;
    audio = { ctx, node, src, stream, gain, kind, model };
    recording = record ? new Recording(ctx.sampleRate) : null;
    el.recChip.hidden = !record;
    beginSession(kernels, kind === 'demo');
  } catch (err) {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    if (ctx) ctx.close().catch(() => {});
    showNotice(describeError(err));
  } finally {
    el.start.disabled = el.demo.disabled = false;
    checkSupport();
  }
}

function describeError(err) {
  const name = err && err.name;
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'Microphone access was blocked. Allow it in your browser’s site settings (the icon next to the address bar) and try again.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found on this device.';
  if (name === 'NotReadableError') return 'The microphone is busy. Close other apps that use it and try again.';
  return `Could not start listening: ${err && err.message ? err.message : err}`;
}

function beginSession(kernels, demo) {
  session = new Session({ kernels, demo });
  t0 = audio.ctx.currentTime;
  state = 'running';
  resetAlarm();
  countShown = -1;
  silentSince = null;

  el.setup.hidden = true;
  el.live.hidden = false;
  el.finish.hidden = el.reset.hidden = false;
  el.again.hidden = true;
  el.demoTag.hidden = !demo;
  el.pctBlock.hidden = !(kernels > 0);
  el.progress.hidden = !(kernels > 0);
  el.pctLabel.textContent = `of ≈ ${kernels.toLocaleString()} kernels`;
  renderProgressMarker();
  window.scrollTo({ top: 0, behavior: 'smooth' });

  acquireWakeLock();
  clearInterval(slowTimer);
  slowTimer = setInterval(renderSlow, 250);
  cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(frame);
  renderSlow();
}

function onWorkletMessage(e) {
  const m = e.data;
  if (m.type === 'pop') {
    if (state !== 'running' || !session) return;
    const t = m.t - t0;
    if (t < 0) return;
    session.add(t);
    popEffect();
  } else if (m.type === 'audio') {
    if (recording && !recording.add(m.chunk)) el.recChip.hidden = true;
  } else if (m.type === 'meter') {
    meter = m;
    shownScore = Math.max(m.score, shownScore);
  }
}

function resetCount() {
  if (state !== 'running') return;
  session = new Session({ kernels: session.kernels, demo: session.demo });
  t0 = audio.ctx.currentTime;
  resetAlarm();
  renderSlow();
}

function finish() {
  if (state !== 'running') return;
  renderSlow();
  finalNow = now();
  state = 'finished';
  stopAlarm();
  releaseWakeLock();
  clearInterval(slowTimer);
  cancelAnimationFrame(rafId);
  teardownAudio();

  el.finish.hidden = el.reset.hidden = true;
  el.again.hidden = false;
  el.meterFill.style.width = el.scoreFill.style.width = '0%';
  renderFast();
  renderFinished();
  if (!session.demo && session.count > 0) saveToHistory();
  showRecording();
}

function teardownAudio() {
  if (!audio) return;
  const a = audio;
  audio = null;
  try {
    a.node.port.onmessage = null;
    if (a.src && a.src.stop && a.kind === 'demo') a.src.onended = null;
    if (a.src && a.src.stop && a.kind === 'demo') a.src.stop();
  } catch {
    /* already stopped */
  }
  if (a.stream) a.stream.getTracks().forEach((t) => t.stop());
  a.ctx.close().catch(() => {});
}

function newBatch() {
  if (!dropRecording()) return;
  state = 'setup';
  session = null;
  el.live.hidden = true;
  el.setup.hidden = false;
  renderEstimate();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ───────────── Recording ───────────── */

function recordingFile() {
  const d = new Date(recording.startedAt);
  const two = (n) => String(n).padStart(2, '0');
  const parts = [
    'popcorn',
    `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`,
    `${two(d.getHours())}-${two(d.getMinutes())}`,
  ];
  const g = parseFloat(settings.grams);
  if (g > 0) parts.push(`${g}g`, settings.form === 'bag' ? 'microwave-bag' : 'kernels');
  parts.push(`${session.count}-counted`);
  return recording.toFile(`${parts.join('_')}.wav`);
}

function showRecording() {
  el.recChip.hidden = true;
  if (!recording || !recording.samples) return;
  recording.startedAt = Date.now() - recording.seconds * 1000;
  const file = recordingFile();
  recording.file = file;
  el.recPlayer.src = URL.createObjectURL(file);
  const full = recording.seconds >= MAX_MINUTES * 60 ? ` It stopped at the limit of ${MAX_MINUTES} minutes.` : '';
  el.recInfo.textContent = `${fmtTime(recording.seconds)} min, ${(file.size / 1e6).toFixed(1)} MB. It exists only in this tab until you save it.${full}`;
  el.recShare.hidden = !(navigator.canShare && navigator.canShare({ files: [file] }));
  el.recCard.hidden = false;
}

function saveRecording() {
  const a = document.createElement('a');
  a.href = el.recPlayer.src;
  a.download = recording.file.name;
  a.click();
  recording.saved = true;
}

async function shareRecording() {
  try {
    await navigator.share({ files: [recording.file] });
    recording.saved = true;
  } catch {
    /* cancelled */
  }
}

/** Forget the recording. Asks first if it hasn't been saved. */
function dropRecording() {
  if (recording && recording.file && !recording.saved && !window.confirm('Discard the recording without saving it?')) {
    return false;
  }
  if (el.recPlayer.src) URL.revokeObjectURL(el.recPlayer.src);
  el.recPlayer.removeAttribute('src');
  el.recCard.hidden = true;
  recording = null;
  return true;
}

window.addEventListener('beforeunload', (e) => {
  if (recording && recording.samples && !recording.saved) e.preventDefault();
});

/* ───────────── Wake lock ───────────── */

async function acquireWakeLock() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
    }
  } catch {
    /* not allowed / not supported */
  }
}
function releaseWakeLock() {
  if (wakeLock) wakeLock.release().catch(() => {});
  wakeLock = null;
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state === 'running') {
    acquireWakeLock();
    if (audio && audio.ctx.state === 'suspended') audio.ctx.resume().catch(() => {});
  }
});

/* ───────────── Alarm ───────────── */

function resetAlarm() {
  stopAlarm();
  alarm = { started: false, acked: false, timer: null };
  el.ack.hidden = true;
}
function stopAlarm() {
  clearInterval(alarm.timer);
  alarm.timer = null;
  el.status.classList.remove('flash');
}
function startAlarm() {
  alarm.started = true;
  el.ack.hidden = false;
  el.status.classList.add('flash');
  ring();
  alarm.timer = setInterval(ring, 8000);
}
function ring() {
  if (alarm.acked || state !== 'running') return;
  if (navigator.vibrate) {
    try {
      navigator.vibrate([300, 150, 300, 150, 300]);
    } catch {
      /* ignore */
    }
  }
  if (!settings.sound || !audio) return;
  const { ctx, node } = audio;
  const t = ctx.currentTime + 0.05;
  node.port.postMessage({ type: 'mute', from: t - 0.05, to: t + 1.3 }); // don't count our own beeps
  for (let i = 0; i < 3; i++) {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = i === 2 ? 660 : 880;
    const s = t + i * 0.3;
    g.gain.setValueAtTime(0.0001, s);
    g.gain.exponentialRampToValueAtTime(0.5, s + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, s + 0.22);
    osc.connect(g).connect(ctx.destination);
    osc.start(s);
    osc.stop(s + 0.25);
  }
}
function ackAlarm() {
  alarm.acked = true;
  stopAlarm();
  el.ack.hidden = true;
  renderSlow();
}

/* ───────────── Rendering ───────────── */

function frame() {
  renderFast();
  if (state === 'running') rafId = requestAnimationFrame(frame);
}

function renderFast() {
  if (!session) return;
  const n = session.count;
  if (n !== countShown) {
    el.count.textContent = n.toLocaleString();
    if (n > countShown && countShown >= 0) {
      el.count.classList.remove('bump');
      void el.count.offsetWidth; // restart animation
      el.count.classList.add('bump');
    }
    countShown = n;
    if (session.kernels > 0) {
      const p = (n / session.kernels) * 100;
      el.pct.textContent = `${p < 10 && p > 0 ? p.toFixed(1) : Math.round(p)}%`;
      el.progressFill.style.width = `${Math.min(100, p)}%`;
      el.progress.setAttribute('aria-valuenow', String(Math.round(Math.min(100, p))));
    }
  }

  if (meter && state === 'running') {
    const pos = (db) => Math.min(100, Math.max(0, ((db + 90) / 90) * 100));
    shownLevel = Math.max(meter.level, shownLevel - 2.5);
    shownScore *= 0.93;
    const th = threshold(audio.model);
    el.meterFill.style.width = `${pos(shownLevel)}%`;
    el.scoreFill.style.width = `${shownScore * 100}%`;
    el.scoreFill.classList.toggle('hot', shownScore >= th);
    el.scoreThreshold.style.left = `${th * 100}%`;
  }
}

function renderProgressMarker() {
  const a = settings.alertPct;
  el.progressMarker.hidden = !(a > 0);
  el.progressMarker.style.left = `${Math.min(100, a)}%`;
  el.progressMarker.title = `Alarm at ${a}%`;
}

function setStatus(kind, icon, title, detail) {
  el.status.classList.remove('neutral', 'good', 'warning', 'critical');
  el.status.classList.add(kind);
  el.status.querySelector('.status-icon').textContent = icon;
  const titleEl = el.status.querySelector('.status-title');
  const changed = titleEl.textContent !== title;
  titleEl.textContent = title;
  el.status.querySelector('.status-detail').textContent = detail;
  // Announce only phase changes (the detail line updates several times a second)
  if (changed) {
    const sr = $('sr-status');
    sr.setAttribute('aria-live', kind === 'critical' ? 'assertive' : 'polite');
    sr.textContent = `${title} ${detail}`;
  }
}

function setText(id, text) {
  const node = $(id);
  if (node.textContent !== text) node.textContent = text;
}

function renderSlow() {
  if (!session) return;
  const t = now();
  const ev = session.evaluate(t, settings);
  lastEval = ev;

  // Status banner
  if (state === 'running') {
    if (ev.phase === 'stop' && !alarm.started) startAlarm();
    switch (ev.phase) {
      case 'waiting':
        setStatus('neutral', '👂', 'Listening…', 'Waiting for the first pop.');
        break;
      case 'starting':
        setStatus('neutral', '✨', 'First pops!', 'Popping is getting started.');
        break;
      case 'popping':
        setStatus('good', '🔥', 'Popping in full swing', `${ev.rateNow.toFixed(1)} pops per second right now.`);
        break;
      case 'ready': {
        const share = session.peakRate > 0 ? Math.round((ev.rateNow / session.peakRate) * 100) : 0;
        const detail = ev.postPeak
          ? `Popping is down to ${share}% of its peak. Get ready to take it off the heat.`
          : `${Math.round(ev.pct * 100)}% popped. The alarm goes off at ${settings.alertPct}%.`;
        setStatus('warning', '⏳', 'Slowing down, get ready', detail);
        break;
      }
      case 'stop':
        setStatus(
          'critical',
          '🛑',
          'Take it off the heat!',
          `Because ${session.alarmReason}.` + (alarm.acked ? ' Press Finish when you’re done.' : ''),
        );
        break;
    }
  }

  // Stats
  setText('s-elapsed', fmtTime(t));
  setText('s-first', session.first === null ? '–' : fmtTime(session.first));
  setText('s-rate', ev.rateNow.toFixed(1));
  setText('s-peak', session.peakRate > 0 ? session.peakRate.toFixed(1) : '–');
  setText('s-peak-at', session.peakRate > 0 ? `at ${fmtTime(session.peakAt)}` : '');
  setText('s-gap', ev.sinceLast === null ? '–' : `${ev.sinceLast.toFixed(1)} s`);
  if (ev.curveOk) {
    setText('s-curve', `${Math.min(99, Math.round(ev.curve.progress * 100))}%`);
    const left = ev.curve.doneAt - t;
    setText('s-curve-sub', left > 1 ? `≈ ${Math.round(left)} s to go` : 'nearly done');
  } else {
    setText('s-curve', '–');
    setText('s-curve-sub', ev.n < MIN_FIT_POPS ? `needs ${MIN_FIT_POPS}+ pops` : 'after the peak');
  }

  // Microphone hint
  if (state === 'running' && meter) {
    if (meter.level < -95) silentSince = silentSince === null ? t : silentSince;
    else silentSince = null;
    setText(
      'meter-hint',
      silentSince !== null && t - silentSince > 3
        ? 'No sound is reaching the microphone. Is the right microphone selected, or is it muted?'
        : 'Sounds that push the lower bar past the tick are counted.',
    );
  }

  const markers = session.alarmAt !== null ? [{ t: session.alarmAt, label: 'alarm' }] : [];
  chart.update(session.pops, t, markers);
}

function renderFinished() {
  const s = session.summary(finalNow);
  const parts = [`${s.pops.toLocaleString()} pops`];
  if (s.pct !== null) parts[0] += ` (${Math.round(s.pct * 100)}% of ≈ ${s.kernels.toLocaleString()} kernels)`;
  if (s.firstPop !== null) parts.push(`first pop after ${fmtTime(s.firstPop)}`);
  if (s.firstPop !== null && s.lastPop !== null) parts.push(`popping lasted ${fmtTime(s.lastPop - s.firstPop)}`);
  setStatus('good', '✅', session.demo ? 'Demo finished' : 'Finished, enjoy!', parts.join(' · ') + '.');
  el.ack.hidden = true;
  renderSlow();
}

function popEffect() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (el.popLayer.childElementCount > 14) return;
  const s = document.createElement('span');
  s.className = 'pop-fx';
  s.textContent = '🍿';
  s.style.left = `${8 + Math.random() * 84}%`;
  s.style.setProperty('--dx', `${(Math.random() - 0.5) * 60}px`);
  s.style.setProperty('--rot', `${(Math.random() - 0.5) * 120}deg`);
  s.addEventListener('animationend', () => s.remove());
  el.popLayer.append(s);
}

/* ───────────── History ───────────── */

function saveToHistory() {
  const s = session.summary(finalNow);
  const entry = {
    date: new Date().toISOString(),
    grams: parseFloat(settings.grams) || null,
    form: settings.form,
    kernels: s.kernels,
    pops: s.pops,
    pct: s.pct,
    firstPop: s.firstPop,
    popping: s.firstPop !== null && s.lastPop !== null ? s.lastPop - s.firstPop : null,
    peakRate: s.peakRate,
    alarmAt: s.alarmAt,
  };
  const list = load(HISTORY_KEY, []);
  list.unshift(entry);
  store(HISTORY_KEY, list.slice(0, 20));
  renderHistory();
}

function renderHistory() {
  const list = load(HISTORY_KEY, []);
  el.historyCard.hidden = list.length === 0;
  el.history.replaceChildren(
    ...list.map((h) => {
      const li = document.createElement('li');
      const d = new Date(h.date);
      const strong = document.createElement('strong');
      strong.textContent = d.toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      });
      const bits = [];
      if (h.grams) bits.push(`${h.grams} g ${h.form === 'bag' ? 'bag' : 'kernels'}`);
      bits.push(`${h.pops} pops${h.pct !== null ? ` (${Math.round(h.pct * 100)}%)` : ''}`);
      if (h.firstPop !== null) bits.push(`first pop at ${fmtTime(h.firstPop)}`);
      if (h.popping !== null) bits.push(`popping lasted ${fmtTime(h.popping)}`);
      if (h.peakRate) bits.push(`peak ${h.peakRate.toFixed(1)}/s`);
      if (h.alarmAt !== null) bits.push(`alarm at ${fmtTime(h.alarmAt)}`);
      li.append(strong, document.createElement('br'), bits.join(' · '));
      return li;
    }),
  );
}

/* ───────────── Wire up ───────────── */

initForm();
checkSupport();
renderHistory();
getModel().catch(() => {}); // have it ready before the first click

el.start.addEventListener('click', () => start('mic'));
el.demo.addEventListener('click', () => start('demo'));
el.finish.addEventListener('click', finish);
el.reset.addEventListener('click', resetCount);
el.again.addEventListener('click', newBatch);
el.ack.addEventListener('click', ackAlarm);
el.recSave.addEventListener('click', saveRecording);
el.recShare.addEventListener('click', shareRecording);
el.recDiscard.addEventListener('click', dropRecording);
el.clearHistory.addEventListener('click', () => {
  store(HISTORY_KEY, []);
  renderHistory();
});

// Exposed for debugging in the console
window.popcorn = {
  get session() {
    return session;
  },
  get evaluation() {
    return lastEval;
  },
};
