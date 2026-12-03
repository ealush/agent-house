#!/usr/bin/env node
// Makes the Read Aloud samples the app ships (App/ReadAloudSamples), and the web page serves the
// same (apps/server/web/public/voice-samples): one sentence in each of Groq's English Orpheus
// voices and each narration the host offers for it, so Settings plays a voice the moment it's
// picked, without asking the host or spending the provider's quota.
//
//   GROQ_API_KEY=gsk-… node scripts/read-aloud-samples.mjs
//
// Needs ffmpeg (or macOS's afconvert) to turn the provider's WAV into AAC. Run it again when the
// sentence, a voice or a narration changes: ReadAloudSamples.swift and web/voice.ts name them too.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MODEL = 'canopylabs/orpheus-v1-english';
// As in ReadAloudSamples.swift, and the host's readingVoices / readingNarrations (server/voice.ts).
const SENTENCE = 'The tests pass, and the fix is on its branch. Want me to open the pull request, or keep going?';
const VOICES = ['diana', 'hannah', 'autumn', 'troy', 'austin', 'daniel'];
const NARRATIONS = ['warm', 'friendly', 'calm', 'professionally'];

const key = process.env.GROQ_API_KEY;
if (!key) {
  console.error('GROQ_API_KEY is required');
  process.exit(1);
}
const base = process.env.GROQ_BASE_URL ?? 'https://api.groq.com/openai/v1';
const out = join(import.meta.dirname, '..', 'App', 'ReadAloudSamples');
const web = join(import.meta.dirname, '..', '..', 'server', 'web', 'public', 'voice-samples');
mkdirSync(out, { recursive: true });
mkdirSync(web, { recursive: true });

const encode = (wav, m4a) => {
  const ffmpeg = ['-hide_banner', '-loglevel', 'error', '-y', '-i', wav, '-c:a', 'aac', '-b:a', '48k', m4a];
  try {
    execFileSync('ffmpeg', ffmpeg);
  } catch {
    execFileSync('afconvert', ['-f', 'm4af', '-d', 'aac', '-b', '48000', wav, m4a]);
  }
};

for (const narration of NARRATIONS) {
  for (const voice of VOICES) {
    const name = `${voice}-${narration ?? 'plain'}`;
    const m4a = join(out, `${name}.m4a`);
    if (existsSync(m4a) && !process.argv.includes('--again')) {
      copyFileSync(m4a, join(web, `${name}.m4a`));
      continue;
    }
    const input = `${narration ? `[${narration}] ` : ''}${SENTENCE}`;
    for (;;) {
      const res = await fetch(`${base}/audio/speech`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: MODEL, input, voice, response_format: 'wav' }),
      });
      const body = Buffer.from(await res.arrayBuffer());
      if (res.status === 429) {
        // Groq's free plan reads 1,200 characters a minute and 3,600 a day: wait as long as it says.
        const said = /try again in ([0-9.]+)s/.exec(body.toString())?.[1];
        console.error(`${name}: waiting, ${body.toString().slice(0, 200)}`);
        await new Promise((r) => setTimeout(r, (Number(said) || 10) * 1000 + 500));
        continue;
      }
      if (!res.ok) throw new Error(`${name}: ${res.status} ${body.toString().slice(0, 300)}`);
      const wav = join(out, `${name}.wav`);
      writeFileSync(wav, body);
      encode(wav, m4a);
      rmSync(wav);
      copyFileSync(m4a, join(web, `${name}.m4a`));
      console.log(name);
      break;
    }
  }
}
