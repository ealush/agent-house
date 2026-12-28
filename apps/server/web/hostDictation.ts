// Dictation heard by the host, as the app's (DictationModel.swift's host route, VoiceCapture.swift;
// docs/spec/14-voice.md VOX-3): the microphone's audio is cut into batches at pauses while you
// speak (voiceBatches.ts), each batch goes to the host's speech subscription as it's cut (with what
// was heard before it as context, tried twice), and once you're done the words are joined and
// tidied once in the host's style. Loaded only when a dictation starts: never in the entry.
import { ApiError, type HostApi } from './api.ts';
import type { BoxAccess } from './dictation.ts';
import { LiveSpan } from './liveWords.ts';
import { BatchCutter, downsample, LEAST_SPEECH, LONGEST_DICTATION, loudness, rmsOf, SHORTEST_LAST, wav } from './voiceBatches.ts';
import type { VoiceSettings } from './voice.ts';

/** What the host hears: speech needs no more than this. */
const RATE = 16_000;
/** As the app's tap: a buffer about a twelfth of a second long. */
const BUFFER = 4096;
/** What was said before a batch, as its context: the end of it. */
const CONTEXT = 1200;

export type Phase = 'listening' | 'writing' | 'idle';
export type HostDictationEvents = {
  phase(p: Phase): void;
  /** Loudness, about thirty times a second (0…1). */
  level?(l: number): void;
  /** The words are in the box; `edited`: what went in as you spoke was yours by then, and stays as you left it. */
  written?(edited: boolean): void;
  /** They went in tidied: where they stand, and what you said. */
  tidied?(at: LiveSpan, said: string): void;
  /** Something to tell (a toast); `retry` when the words can still be written down. */
  notice(text: string, tone?: 'error', retry?: () => void): void;
};

type Batch = { audio: Blob; speech: number; text?: string };

/**
 * The microphone's audio, in batches: each cut at a pause past ten seconds (or a quiet moment
 * past thirty, or at forty), downsampled to 16 kHz, as a WAV. `stop` closes the last one.
 */
function record(ctx: AudioContext, stream: MediaStream, on: { level(l: number): void; batch(b: Batch): void; tooLong(): void }) {
  const source = ctx.createMediaStreamSource(stream);
  // A ScriptProcessor, not a worklet: a worklet's module would be a blob the CSP's script-src doesn't allow.
  const tap = ctx.createScriptProcessor(BUFFER, 1, 1);
  const mute = ctx.createGain();
  mute.gain.value = 0;
  const cutter = new BatchCutter();
  let chunks: Float32Array[] = [];
  let seconds = 0;
  let speech = 0;
  let elapsed = 0;
  const window = Math.max(1, Math.round(ctx.sampleRate / 30));
  let squares = 0;
  let frames = 0;
  const close = () => {
    const all = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
    let at = 0;
    for (const c of chunks) {
      all.set(c, at);
      at += c.length;
    }
    const b = { audio: wav(all, RATE), speech };
    chunks = [];
    seconds = 0;
    speech = 0;
    return b;
  };
  tap.onaudioprocess = (e) => {
    const samples = e.inputBuffer.getChannelData(0);
    const s = samples.length / ctx.sampleRate;
    const loud = loudness(rmsOf(samples));
    chunks.push(downsample(samples, ctx.sampleRate, RATE));
    seconds += s;
    elapsed += s;
    if (loud > cutter.floor + 0.2) speech += s;
    if (cutter.take(s, loud)) on.batch(close());
    for (let i = 0; i < samples.length; i++) {
      squares += samples[i] * samples[i];
      if (++frames >= window) {
        on.level(loudness(Math.sqrt(squares / frames)));
        squares = 0;
        frames = 0;
      }
    }
    if (elapsed >= LONGEST_DICTATION) on.tooLong();
  };
  source.connect(tap);
  tap.connect(mute);
  mute.connect(ctx.destination);
  return {
    /** No more audio: the open batch, unless it holds next to nothing. */
    stop(): Batch | null {
      tap.onaudioprocess = null;
      source.disconnect();
      tap.disconnect();
      mute.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close().catch(() => {});
      return seconds < SHORTEST_LAST ? null : close();
    },
  };
}

/**
 * `box`: where the words go. `live` (Words as You Speak): each batch into it as soon as it's heard,
 * the tidied words in their place once you're done; else everything at the caret then.
 */
export function hostDictation({ client, settings, ctx, stream, box, live, on }: { client: HostApi; settings: VoiceSettings; ctx: AudioContext; stream: MediaStream; box: BoxAccess; live: boolean; on: HostDictationEvents }) {
  const speech = settings.speech?.name ?? 'The speech subscription';
  const batches: Batch[] = [];
  const span = new LiveSpan();
  let hearing: Promise<void> = Promise.resolve();
  let cancelled = false;
  let done = false;

  /** One batch heard by the host, with what was heard before it as its context; tried twice. */
  async function hear(b: Batch) {
    if (cancelled || b.text !== undefined) return;
    // Silence: nothing to hear, and nothing for a speech model to make up.
    if (b.speech < LEAST_SPEECH) {
      b.text = '';
      return;
    }
    const context = batches.slice(0, batches.indexOf(b)).map((x) => x.text ?? '').filter(Boolean).join(' ').slice(-CONTEXT);
    for (let i = 0; i < 2 && b.text === undefined && !cancelled; i++) {
      try {
        b.text = (await client.dictate(b.audio, { name: 'speech.wav', style: 'verbatim', context })).text.trim();
      } catch (e) {
        // A refusal (signed out, the settings changed) won't answer differently a second time.
        if (e instanceof ApiError && e.status < 500 && e.status !== 429) break;
      }
    }
    if (live && b.text && !cancelled) box.set(span.place(box.get(), b.text));
  }
  /** Every batch not yet heard, each after the one before it. */
  const queue = () => {
    for (const b of batches) if (b.text === undefined) hearing = hearing.then(() => hear(b));
    return hearing;
  };

  const capture = record(ctx, stream, {
    level: (l) => on.level?.(l),
    batch: (b) => {
      batches.push(b);
      hearing = hearing.then(() => hear(b));
    },
    tooLong: () => void finish(),
  });
  on.phase('listening');

  /** Everything heard joined, tidied once, and into the box. */
  async function write() {
    on.phase('writing');
    await queue();
    if (cancelled) return;
    if (batches.some((b) => b.text === undefined)) {
      on.phase('idle');
      return on.notice(`Couldn’t write down part of it: ${speech} didn’t answer.`, 'error', () => void write());
    }
    const raw = batches.map((b) => b.text).filter(Boolean).join(' ');
    if (!raw) {
      on.phase('idle');
      return on.notice('Didn’t catch anything.');
    }
    if (span.placed && !span.finish(box.get(), span.placed)) {
      // What went in as you spoke was edited: it stays as you left it, untidied.
      on.written?.(true);
      on.phase('idle');
      return on.notice('Kept your edits; the rest went in as said.');
    }
    let text = raw;
    let note: string | null = null;
    if (settings.cleanup && settings.style !== 'verbatim') {
      try {
        text = (await client.refine(raw, settings.style)).text || raw;
      } catch {
        note = `Couldn’t tidy it with ${settings.cleanup.name}, so it’s as said.`;
      }
    }
    if (cancelled) return;
    const after = span.finish(box.get(), text);
    if (after) {
      box.set(after);
      if (text !== raw) on.tidied?.(LiveSpan.standing(text, after.caret - text.length), raw);
    }
    on.written?.(!after);
    on.phase('idle');
    // Edited while it was being tidied: yours stays.
    if (!after) on.notice('Kept your edits; the rest went in as said.');
    else if (note) on.notice(note);
  }

  /** Done speaking: the last batch, then the words. */
  function finish() {
    if (done) return;
    done = true;
    const last = capture.stop();
    if (last) batches.push(last);
    void write();
  }

  return {
    finish,
    /** Nothing of it stays in the box: what went in as you spoke goes, unless it's yours now. */
    cancel() {
      cancelled = true;
      if (!done) {
        done = true;
        capture.stop();
      }
      const gone = span.placed ? span.finish(box.get(), '') : null;
      if (gone) box.set(gone);
      on.phase('idle');
    },
    /** A change to the box that wasn't dictation's. */
    follow: (before: string, after: string) => span.follow(before, after),
  };
}
export type HostDictation = ReturnType<typeof hostDictation>;
