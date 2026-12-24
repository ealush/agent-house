// The page's voice tests (web parity stack 5) against a disposable host built from this checkout,
// a speech provider stand-in (test/fixtures/voice-provider.ts) as its Groq subscription, and a
// Claude-shaped agent to dictate to. No production state, no real provider, no real microphone:
// Chromium's fake one plays `speech.wav`, made here (bursts of tone with pauses between, as speech).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { startAh, cleanup, http, until, type Ah } from '../helpers.ts';
import { voiceProvider } from '../fixtures/voice-provider.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
export const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p) => p && existsSync(p));
const agent = fileURLToPath(new URL('../fixtures/session-agent.js', import.meta.url));

export const desktop: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
export const phone: BrowserContextOptions = { ...devices['iPhone 15 Pro'], viewport: { width: 390, height: 844 } };
export const ipad: BrowserContextOptions = { ...devices['iPad Pro 11'], viewport: { width: 820, height: 1180 } };
/** The widths a PR's screenshots are taken at. */
export const WIDTHS: Array<[string, BrowserContextOptions]> = [
  ['390', phone],
  ['820', ipad],
  ['1180', { viewport: { width: 1180, height: 820 } }],
  ['1440', desktop],
];

/** Speech as a microphone hears it: `parts` bursts of a voice-loud tone, each `talk` s, with `pause` s of near-silence after. */
export function speechWav(parts: Array<{ talk: number; pause: number }>, rate = 16_000): Buffer {
  const total = parts.reduce((s, p) => s + p.talk + p.pause, 0);
  const n = Math.round(total * rate);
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
  let i = 0;
  for (const p of parts) {
    for (let k = 0; k < Math.round(p.talk * rate); k++, i++) {
      // A syllable's rise and fall, four a second, over a voice's pitch.
      const syllable = 0.55 + 0.45 * Math.abs(Math.sin((Math.PI * 4 * k) / rate));
      out.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 180 * k) / rate) * 9000 * syllable), 44 + i * 2);
    }
    for (let k = 0; k < Math.round(p.pause * rate); k++, i++) out.writeInt16LE(Math.round((Math.random() - 0.5) * 20), 44 + i * 2);
  }
  return out;
}

export type VoiceHost = Awaited<ReturnType<typeof voiceHost>>;

/** A host with the stand-in as subscription "Groq" (not yet picked for anything), and a browser whose microphone says `speech`. */
export async function voiceHost({ speech = [{ talk: 2, pause: 1 }], heard, failFirst }: { speech?: Array<{ talk: number; pause: number }>; heard?: (n: number) => string; failFirst?: number } = {}) {
  const scratch = mkdtempSync(join(tmpdir(), 'ah-voice-'));
  // AH_UI_DIST: a page already built (another commit's, to compare), not built again here.
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const provider = await voiceProvider({ heard, failFirst });
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  let ah: Ah;
  try {
    ah = await startAh({
      auth: { mode: 'off' },
      idleAfter: 1,
      presets: [{ id: 'claude', name: 'Voice test', command: `exec ${process.execPath} ${agent}`, match: '^node$', feed: 'claude', interruptKeys: ['Escape'] }],
    });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  // A browser for each thing its microphone says: Chromium's fake one plays a file, once (%noloop), then silence.
  const browsers = new Map<string, Browser>();
  async function browserSaying(parts: Array<{ talk: number; pause: number }>): Promise<Browser> {
    const key = JSON.stringify(parts);
    if (!browsers.has(key)) {
      const mic = join(scratch, `speech-${browsers.size}.wav`);
      writeFileSync(mic, speechWav(parts));
      browsers.set(key, withoutWorker(await chromium.launch({
        executablePath: chrome,
        args: ['--disable-lcd-text', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${mic}%noloop`, '--autoplay-policy=no-user-gesture-required'],
      })));
    }
    return browsers.get(key)!;
  }
  const browser = await browserSaying(speech);
  const sub = await http(ah, 'POST', '/api/subscriptions', { body: { name: 'Groq', baseUrl: provider.url, model: 'llama-3.3-70b-versatile', apiKey: 'gsk-stand-in' } });
  if (sub.status !== 200) throw new Error(`subscription: ${sub.body}`);
  const groq: string = sub.json().id;

  return {
    ah,
    provider,
    browser,
    /** The built page it serves. */
    dist,
    groq,
    /** Pick the stand-in for what the host's voice does, as Settings → Voice would. */
    async use(change: Record<string, unknown>) {
      const put = await http(ah, 'PUT', '/api/voice', { body: change });
      if (put.status !== 200) throw new Error(`voice: ${put.body}`);
      return put.json();
    },
    /** A session to dictate into, idle and ready. */
    async session(label = 'Dictation'): Promise<string> {
      // A folder each: the stand-in's transcripts are found by folder.
      const cwd = `${ah.dir}/files/${label.replace(/\W/g, '-')}`;
      mkdirSync(cwd, { recursive: true });
      const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd, label } });
      if (made.status !== 201) throw new Error(made.body);
      const uid: string = made.json().uid;
      await until(async () => {
        const w = (await http(ah, 'GET', '/api/state')).json().windows.find((x: { uid: string }) => x.uid === uid);
        return ['idle', 'attention'].includes(w?.status) && w?.harnessId;
      }, 20_000, `${label} ready`);
      return uid;
    },
    /** The page at `hash`, in `theme`, with what it throws collected; its microphone says `says` (by default the host's `speech`). */
    async open(options: BrowserContextOptions, hash: string, theme: 'light' | 'dark' = 'light', says?: Array<{ talk: number; pause: number }>) {
      const ctx = await (says ? await browserSaying(says) : browser).newContext({ ...options, colorScheme: theme, permissions: ['microphone'] });
      const page: Page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.addInitScript((theme) => {
        localStorage.setItem('ah.view', 'gui');
        localStorage.setItem('ah.theme', theme);
      }, theme);
      await page.goto(`http://localhost:${ah.port}/#${hash}`, { waitUntil: 'domcontentloaded' });
      return { ctx, page, errors };
    },
    async stop() {
      for (const b of browsers.values()) await b.close().catch(() => {});
      await cleanup(ah);
      await provider.close();
      rmSync(scratch, { recursive: true, force: true });
    },
  };
}
