/*
 * Keeps the microphone signal of a batch so it can be saved as a WAV file
 * (16-bit, mono, uncompressed, which is what training needs).
 */

export const MAX_MINUTES = 30; // about 170 MB at 48 kHz

export class Recording {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
    this.chunks = []; // Int16Array
    this.samples = 0;
    this.saved = false;
  }

  /** Returns false once the recording is full. */
  add(chunk) {
    if (this.seconds >= MAX_MINUTES * 60) return false;
    this.chunks.push(chunk);
    this.samples += chunk.length;
    return true;
  }

  get seconds() {
    return this.samples / this.sampleRate;
  }

  get bytes() {
    return 44 + this.samples * 2;
  }

  toFile(name) {
    const v = new DataView(new ArrayBuffer(44));
    const text = (at, s) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
    const size = this.samples * 2;
    text(0, 'RIFF');
    v.setUint32(4, 36 + size, true);
    text(8, 'WAVEfmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); // PCM
    v.setUint16(22, 1, true); // mono
    v.setUint32(24, this.sampleRate, true);
    v.setUint32(28, this.sampleRate * 2, true);
    v.setUint16(32, 2, true);
    v.setUint16(34, 16, true);
    text(36, 'data');
    v.setUint32(40, size, true);
    return new File([v, ...this.chunks], name, { type: 'audio/wav' });
  }
}
