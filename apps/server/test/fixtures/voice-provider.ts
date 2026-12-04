// A speech provider stand-in (OpenAI-compatible, Groq-shaped) for the page's voice tests and a
// demo host: it lists Groq's speech, chat and reading models, hears each recording as the next of
// `heard`'s words, tidies a transcript the way a cleanup model would (fillers out, a capital, a
// full stop), and reads text aloud as a real WAV (a soft tone as long as the words take to say).
// It keeps what it was asked, so a test can check what reached the provider.
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

export type VoiceCall = { path: string; type: string | undefined; bytes: number; body: Buffer };

async function read(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

/** A mono 16-bit WAV: a quiet 220 Hz tone `seconds` long, faded in and out so it doesn't click. */
export function toneWav(seconds: number, rate = 24_000): Buffer {
  const n = Math.round(seconds * rate);
  const out = Buffer.alloc(44 + n * 2);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + n * 2, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(n * 2, 40);
  const fade = Math.min(n / 2, rate * 0.02);
  for (let i = 0; i < n; i++) {
    const edge = Math.min(1, i / fade, (n - i) / fade);
    out.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * i) / rate) * 3000 * edge), 44 + i * 2);
  }
  return out;
}

/** What a cleanup model makes of a transcript: fillers out, a capital, a full stop. */
export const tidy = (said: string) => {
  const t = said.replace(/\b(um|uh|so um)\b,?\s*/gi, '').replace(/\s+/g, ' ').trim();
  return t ? t[0].toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? '' : '.') : '';
};

/** `failFirst`: that many recordings answered 503 first, as a provider that's down for a moment. `fail()` sets it again. */
export async function voiceProvider({ heard = (n: number) => `part ${n} of what you said`, delay = 0, failFirst = 0 }: { heard?: (n: number) => string; delay?: number; failFirst?: number } = {}) {
  const calls: VoiceCall[] = [];
  let recordings = 0;
  let failing = failFirst;
  let slow = 0;
  const server = createServer(async (req, res) => {
    const body = await read(req);
    calls.push({ path: req.url ?? '', type: req.headers['content-type'], bytes: body.length, body });
    if (delay) await new Promise((r) => setTimeout(r, delay));
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/models')
      return res.end(JSON.stringify({ data: ['whisper-large-v3-turbo', 'whisper-large-v3', 'llama-3.3-70b-versatile', 'canopylabs/orpheus-v1-english'].map((id) => ({ id })) }));
    if (req.url === '/v1/audio/transcriptions') {
      if (slow) await new Promise((r) => setTimeout(r, slow));
      if (failing > 0) {
        failing--;
        res.statusCode = 503;
        return res.end(JSON.stringify({ error: { message: 'Service Unavailable' } }));
      }
      const said = heard(++recordings);
      return res.end(JSON.stringify({ text: said, language: 'english', duration: 2, segments: said ? [{ text: said, no_speech_prob: 0.01, avg_logprob: -0.1 }] : [] }));
    }
    if (req.url === '/v1/chat/completions') {
      const ask = JSON.parse(body.toString() || '{}');
      const user = String(ask.messages?.at(-1)?.content ?? '');
      const transcript = /<transcript>\n?([\s\S]*?)\n?<\/transcript>/.exec(user)?.[1] ?? user;
      return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: tidy(transcript) } }] }));
    }
    if (req.url === '/v1/audio/speech') {
      const text = String(JSON.parse(body.toString() || '{}').input ?? '');
      res.setHeader('content-type', 'audio/wav');
      return res.end(toneWav(Math.min(6, 0.3 + text.length * 0.012)));
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    calls,
    /** How many recordings it has heard (answered with words): the next is `part <this + 1>`. */
    recorded: () => recordings,
    /** Each recording heard `ms` late (0: at once), as a provider under load. */
    slow: (ms: number) => void (slow = ms),
    /** The next `n` recordings are answered 503. */
    fail: (n: number) => void (failing = n),
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    /** The recordings it was sent to hear, oldest first. */
    heardCalls: () => calls.filter((c) => c.path === '/v1/audio/transcriptions'),
    spoken: () => calls.filter((c) => c.path === '/v1/audio/speech').map((c) => String(JSON.parse(c.body.toString()).input)),
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
