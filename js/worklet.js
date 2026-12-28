/* Runs the pop detector on the audio thread. */
import { PopDetector } from './detector.js';

const SILENCE = new Float32Array(128);

class PopProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions: o }) {
    super();
    this.det = new PopDetector(sampleRate, o.model);
    this.det.threshold = o.threshold;
    this.tape = o.record ? new Int16Array(Math.round(sampleRate / 4)) : null;
    this.taped = 0;
    this.t0 = null; // context time at which the detector started
    this.score = 0;
    this.blocks = 0;
    this.meterEvery = Math.max(1, Math.round((0.04 * sampleRate) / 128));
    this.det.onPop = (t, score) => this.port.postMessage({ type: 'pop', t: this.t0 + t, score });
    this.det.onScore = (_, p) => {
      if (p > this.score) this.score = p;
    };
    this.port.onmessage = ({ data: m }) => {
      if (m.type === 'threshold') this.det.threshold = m.value;
      else if (m.type === 'mute' && this.t0 !== null) this.det.mute(m.from - this.t0, m.to - this.t0);
    };
  }

  /** Collect the raw signal and hand it over every quarter of a second. */
  record(x) {
    for (let i = 0; i < x.length; i++) {
      this.tape[this.taped++] = Math.max(-1, Math.min(1, x[i])) * 32767;
      if (this.taped === this.tape.length) this.flush();
    }
  }

  flush() {
    const chunk = this.tape.slice(0, this.taped);
    this.taped = 0;
    this.port.postMessage({ type: 'audio', chunk }, [chunk.buffer]);
  }

  process(inputs) {
    if (this.t0 === null) this.t0 = currentTime;
    const ch = inputs[0] && inputs[0][0];
    // Keep the detector's clock in step with the context even without input
    this.det.process(ch || SILENCE);
    if (this.tape) this.record(ch || SILENCE);
    if (++this.blocks >= this.meterEvery) {
      this.blocks = 0;
      this.port.postMessage({ type: 'meter', level: this.det.level(), score: this.score });
      this.score = 0;
    }
    return true;
  }
}

registerProcessor('pop-detector', PopProcessor);
