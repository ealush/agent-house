// The web client's voice settings, as the app's (SettingsModels.swift, ReadAloudSamples.swift):
// what a host's `voice` feature allows, the model a new pick starts on, its voice, and the
// shipped sample for a reading.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { voiceLevel, preferredSpeechModel, preferredReadingModel, readingVoice, sampleFor, narrationLabel, languages, STYLES, SAMPLE_VOICES, SAMPLE_NARRATIONS } from '../web/voice.ts';

test("a host's voice feature: none hears nothing, 1 hears, 2 reads aloud, 3 says how", () => {
  assert.deepEqual(voiceLevel(undefined), { hears: false, reads: false, narrates: false });
  assert.deepEqual(voiceLevel({}), { hears: false, reads: false, narrates: false });
  assert.deepEqual(voiceLevel({ voice: 1 }), { hears: true, reads: false, narrates: false });
  assert.deepEqual(voiceLevel({ voice: 2 }), { hears: true, reads: true, narrates: false });
  assert.deepEqual(voiceLevel({ voice: 3 }), { hears: true, reads: true, narrates: true });
});

test("a new pick starts on the fastest Whisper, Groq's English Orpheus, OpenAI's newest; else what's listed first", () => {
  assert.equal(preferredSpeechModel(['whisper-large-v3', 'whisper-large-v3-turbo']), 'whisper-large-v3-turbo');
  assert.equal(preferredSpeechModel(['whisper-1', 'gpt-4o-mini-transcribe']), 'gpt-4o-mini-transcribe');
  assert.equal(preferredSpeechModel(['someones-model']), 'someones-model');
  assert.equal(preferredSpeechModel([]), null);
  assert.equal(preferredReadingModel(['tts-1', 'canopylabs/orpheus-v1-english']), 'canopylabs/orpheus-v1-english');
  assert.equal(preferredReadingModel(['tts-1', 'tts-1-hd']), 'tts-1-hd');
  assert.equal(preferredReadingModel([]), null);
});

test('the voice kept when the new model has it, else its first; any name on a model whose voices are unknown', () => {
  const listed = { 'canopylabs/orpheus-v1-english': ['diana', 'hannah'], 'tts-1': [] };
  assert.equal(readingVoice('canopylabs/orpheus-v1-english', listed, 'hannah'), 'hannah');
  assert.equal(readingVoice('canopylabs/orpheus-v1-english', listed, 'alloy'), 'diana');
  assert.equal(readingVoice('canopylabs/orpheus-v1-english', listed, null), 'diana');
  assert.equal(readingVoice('tts-1', listed, 'nova'), 'nova');
  assert.equal(readingVoice('tts-1', listed, null), 'alloy');
});

test('a reading has a shipped sample only on Orpheus, in a voice and a narration the samples were made in', () => {
  const r = { model: 'canopylabs/orpheus-v1-english', voice: 'hannah', narration: 'warm' };
  assert.equal(sampleFor(r), 'voice-samples/hannah-warm.m4a');
  assert.equal(sampleFor({ ...r, narration: null }), null);
  assert.equal(sampleFor({ ...r, voice: 'alloy' }), null);
  assert.equal(sampleFor({ ...r, model: 'tts-1' }), null);
  // Every one named is shipped with the page, the very file the app ships.
  for (const v of SAMPLE_VOICES)
    for (const n of SAMPLE_NARRATIONS) {
      const web = new URL(`../web/public/voice-samples/${v}-${n}.m4a`, import.meta.url);
      const app = new URL(`../../ios/App/ReadAloudSamples/${v}-${n}.m4a`, import.meta.url);
      assert.ok(existsSync(web), `${v}-${n}`);
      if (existsSync(app)) assert.ok(readFileSync(web).equals(readFileSync(app)), `${v}-${n} is the app's`);
    }
  assert.equal(narrationLabel('professionally'), 'Professional');
  assert.equal(narrationLabel('warm'), 'Warm');
});

test('the languages offered: the common ones, and the one set when it is not among them', () => {
  assert.equal(languages('auto').length, 17);
  assert.deepEqual(languages('he'), languages('auto'));
  assert.deepEqual(languages('sv').at(-1), 'sv');
  assert.deepEqual(STYLES.map((s) => s.label), ['As Said', 'Clean', 'Structured']);
});
