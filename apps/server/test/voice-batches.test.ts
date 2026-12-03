// The web's dictation batches, cut as the app cuts them (DictationTests.swift's
// batchesAreCutAtAPauseOnceTheyHoldTenSeconds, the same steps), and each one a WAV the host takes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BatchCutter, downsample, loudness, rmsOf, wav, words } from '../web/voiceBatches.ts';

test('batches are cut at a pause once they hold ten seconds, at a quieter moment past thirty, and at forty whatever', () => {
  const cutter = new BatchCutter();
  const buffer = 0.085;
  const run = (seconds: number, level: number) => {
    const cuts: number[] = [];
    for (let t = 0; t < seconds - 1e-9; ) {
      t += buffer;
      if (cutter.take(buffer, level)) cuts.push(t);
    }
    return cuts;
  };
  run(0.5, 0.1);
  assert.deepEqual(run(8, 0.7), [], 'speech');
  assert.deepEqual(run(0.6, 0.1), [], 'a pause under ten seconds is no cut');
  assert.deepEqual(run(1.5, 0.7), [], 'past ten seconds, still speaking');
  assert.equal(run(0.6, 0.1).length, 1, 'the first pause past ten seconds');
  assert.ok(cutter.length < 0.5, 'the next batch starts there');
  assert.deepEqual(run(29, 0.7), [], 'no pause yet');
  assert.deepEqual(run(1, 0.75), [], 'louder: still not a moment to cut');
  assert.equal(run(0.2, cutter.floor + 0.15).length, 1, 'past thirty seconds, a quieter moment, short of a pause');

  const steady = new BatchCutter();
  steady.take(0.5, 0.2);
  let at: number | null = null;
  for (let t = 0.5; at === null && t < 60; ) {
    t += buffer;
    if (steady.take(buffer, 0.9)) at = t;
  }
  assert.ok(at! >= 40 && at! <= 41, `forty seconds of one loud sound: cut anyway (${at})`);
});

test('loudness is the RMS on a 50 dB scale: silence 0, full scale 1', () => {
  assert.equal(loudness(0), 0);
  assert.equal(loudness(1), 1);
  assert.ok(Math.abs(loudness(rmsOf(new Float32Array(100).fill(0.1))) - 0.6) < 1e-6);
});

test('a batch is a 16 kHz mono 16-bit WAV, its samples averaged down from the microphone’s rate', async () => {
  const at48 = new Float32Array(48_000).map((_, i) => Math.sin((2 * Math.PI * 200 * i) / 48_000) * 0.5);
  const at16 = downsample(at48, 48_000, 16_000);
  assert.equal(at16.length, 16_000);
  const file = wav(at16, 16_000);
  assert.equal(file.type, 'audio/wav');
  const bytes = new DataView(await file.arrayBuffer());
  assert.equal(String.fromCharCode(...new Uint8Array(bytes.buffer, 0, 4)), 'RIFF');
  assert.equal(bytes.getUint32(24, true), 16_000, 'its rate');
  assert.equal(bytes.getUint16(22, true), 1, 'mono');
  assert.equal(bytes.byteLength, 44 + 16_000 * 2);
  assert.equal(words('  part one\nof it '), 4);
});
