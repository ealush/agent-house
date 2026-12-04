// Where a long dictation is cut into batches the host hears while you speak, as the app's
// BatchCutter (DictationBatches.swift; docs/spec/14-voice.md VOX-3): at the first pause once a
// batch holds 10 seconds (the speech providers bill 10 seconds a request at least, so less only
// costs more), at a quieter moment past 30, and at 40 whatever. Pauses are read from the audio's
// loudness, so it works in any language. Pure, so the numbers are tested as the app's.

export const LEAST = 10;
export const LONGEST = 30;
export const HARDEST = 40;
/** Quiet this long is a pause: longer than the gaps between words. */
export const PAUSE = 0.35;
/** A batch with less speech than this is silence: nothing to hear, nothing for a model to make up. */
export const LEAST_SPEECH = 0.25;
/** An open batch shorter than this when listening stops is dropped. */
export const SHORTEST_LAST = 0.3;
/** The longest dictation: it finishes itself here. */
export const LONGEST_DICTATION = 300;

/** 0 for silence, 1 for shouting: an RMS on a 50 dB scale. */
export function loudness(rms: number): number {
  const db = 20 * Math.log10(Math.max(rms, 1e-7));
  return Math.max(0, Math.min(1, (db + 50) / 50));
}

export function rmsOf(samples: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return samples.length ? Math.sqrt(sum / samples.length) : 0;
}

export class BatchCutter {
  /** Audio in the batch so far. */
  length = 0;
  private quiet = 0;
  /** The room's own level: the quietest it's been, creeping up slowly, so a fan that starts later is heard as quiet too. */
  floor = 1;

  /** One buffer: how long and how loud. True when the batch ends after it. */
  take(seconds: number, level: number): boolean {
    this.length += seconds;
    this.floor = level < this.floor ? level : this.floor + (level - this.floor) * Math.min(1, seconds * 0.02);
    this.quiet = level < this.floor + 0.12 ? this.quiet + seconds : 0;
    const cut = (this.length >= LEAST && this.quiet >= PAUSE) || (this.length >= LONGEST && level < this.floor + 0.2) || this.length >= HARDEST;
    if (cut) this.length = 0;
    return cut;
  }
}

/** A mono 16-bit WAV of `samples` (−1…1) at `rate`: what the host hears a batch as. */
export function wav(samples: Float32Array, rate: number): Blob {
  const out = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at: number, s: string) => [...s].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  out.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVEfmt ');
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true);
  out.setUint16(22, 1, true);
  out.setUint32(24, rate, true);
  out.setUint32(28, rate * 2, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  text(36, 'data');
  out.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    out.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
  }
  return new Blob([out.buffer], { type: 'audio/wav' });
}

/** `input` at `from` Hz as `to` Hz (speech needs no more than 16 kHz): each output sample the average of the input it spans. */
export function downsample(input: Float32Array, from: number, to: number): Float32Array {
  if (from <= to) return input.slice();
  const ratio = from / to;
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * ratio);
    const b = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let k = a; k < b; k++) sum += input[k];
    out[i] = sum / Math.max(1, b - a);
  }
  return out;
}

/** How many words: whitespace-separated runs. */
export const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
