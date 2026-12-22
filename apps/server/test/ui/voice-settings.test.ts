// Settings → Voice on the web, as the app's (VOX-05): who hears you, who tidies, the language, the
// words to spell right, the microphone, and who reads aloud, with the shipped samples. Every pick
// is the host's (GET/PUT /api/voice), so the app and the page share them. Real page → disposable
// host → a speech provider stand-in as its Groq subscription (voiceHost.ts).
// AH_VOICE_SHOTS=<dir> also writes the PR's screenshots (390, 820, 1180, 1440; light, dark).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { http, until } from '../helpers.ts';
import { chrome, desktop, phone, voiceHost, WIDTHS, type VoiceHost } from './voiceHost.ts';

const skip = chrome ? false : 'no Chromium';
const shots = process.env.AH_VOICE_SHOTS;
let host: VoiceHost;

before(async () => {
  if (skip) return;
  host = await voiceHost();
  if (shots) mkdirSync(shots, { recursive: true });
});
after(async () => {
  if (host) await host.stop();
});

const voice = async () => (await http(host.ah, 'GET', '/api/voice')).json();
/** Each <audio> the page plays, by its file. */
const played = (page: Page) => page.evaluate(() => (window as unknown as { played: string[] }).played);
/** Records each play; the host's own audio (a blob) really plays, so a page that can't (its CSP) fails. The shipped
 *  samples are AAC, which this Chromium can't decode (real Chrome and Safari can): those are only recorded. */
const listenForPlays = (page: Page) =>
  page.addInitScript(() => {
    const w = window as unknown as { played: string[]; heard: number; blocked: string[] };
    w.played = [];
    w.heard = 0;
    w.blocked = [];
    document.addEventListener('securitypolicyviolation', (e) => w.blocked.push(`${e.violatedDirective} ${e.blockedURI}`));
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      const blob = this.src.startsWith('blob:');
      w.played.push(blob ? 'blob' : this.src.replace(location.origin + '/', ''));
      if (!blob) return Promise.resolve();
      this.addEventListener('timeupdate', () => this.currentTime > 0 && w.heard++, { once: true });
      return play.call(this);
    };
  });

test('desktop: Settings → Voice: a subscription hears you, tidies, and reads aloud; every pick is the host’s', { skip, timeout: 120_000 }, async () => {
  await host.use({ speech: null, cleanup: null, reading: null, style: 'clean', language: 'auto', vocabulary: [] });
  const { ctx, page, errors } = await host.open(desktop, 'settings/voice');
  await listenForPlays(page);
  await page.reload();
  const hears = page.getByLabel('Speech to text');
  await hears.waitFor({ timeout: 20_000 });
  // Nothing picked: this browser writes it down.
  assert.equal(await hears.locator('option:checked').textContent(), 'This browser');
  // It listens in its own language, and a key is a pick away.
  assert.equal(await page.getByLabel('Language').locator('option:checked').textContent(), 'Automatic (English)');

  // A subscription hears you, on its fastest Whisper.
  await hears.selectOption({ label: 'Groq' });
  await until(async () => (await voice()).speech?.model === 'whisper-large-v3-turbo', 10_000, 'the host hears with Groq');
  assert.equal(await page.getByLabel('Speech model').inputValue(), 'whisper-large-v3-turbo');
  assert.equal(await hears.getAttribute('title'), 'Recordings go through your host to Groq. Its key stays on the host.');
  await page.getByLabel('Speech model').selectOption('whisper-large-v3');
  await until(async () => (await voice()).speech?.model === 'whisper-large-v3', 10_000, 'another model');

  // Tidied by it, on its own model, in a style.
  await page.getByLabel('Text cleanup').selectOption({ label: 'Groq' });
  await until(async () => (await voice()).cleanup?.subscriptionId === host.groq, 10_000, 'tidied by Groq');
  await page.getByLabel('Cleanup style').selectOption({ label: 'Structured' });
  await until(async () => (await voice()).style === 'structured', 10_000, 'structured');
  await page.getByText('Clean, and a long message in paragraphs and lists.').waitFor();

  await page.getByLabel('Language').selectOption({ label: 'Hebrew' });
  await until(async () => (await voice()).language === 'he', 10_000, 'Hebrew');

  // Custom vocabulary: one each, whatever its case.
  const word = page.getByLabel('Add a word');
  await word.fill('tmux');
  await word.press('Enter');
  await word.fill('TMUX');
  await word.press('Enter');
  await word.fill('SwiftUI');
  await word.press('Enter');
  await until(async () => JSON.stringify((await voice()).vocabulary) === '["tmux","SwiftUI"]', 10_000, 'two words');
  await page.getByRole('button', { name: 'Remove tmux' }).click();
  await until(async () => JSON.stringify((await voice()).vocabulary) === '["SwiftUI"]', 10_000, 'one left');

  // Read aloud by it: Orpheus in its first voice; a voice and a narration play their shipped sample.
  await page.getByLabel('Read by').selectOption({ label: 'Groq' });
  await until(async () => (await voice()).reading?.model === 'canopylabs/orpheus-v1-english', 10_000, 'read by Groq');
  assert.equal((await voice()).reading.voice, 'diana');
  await page.getByLabel('Voice', { exact: true }).selectOption('hannah');
  await until(async () => (await voice()).reading?.voice === 'hannah', 10_000, 'hannah');
  await page.getByLabel('Narration').selectOption({ label: 'Calm' });
  await until(async () => (await voice()).reading?.narration === 'calm', 10_000, 'calm');
  await until(async () => (await played(page)).includes('voice-samples/hannah-calm.m4a'), 5000, 'its sample plays');
  await page.getByRole('button', { name: 'Hear a sample' }).click();
  await until(async () => (await played(page)).filter((p) => p === 'voice-samples/hannah-calm.m4a').length === 2, 5000, 'again');
  assert.equal(host.provider.spoken().length, 0, 'a shipped sample costs the provider nothing');
  assert.match((await page.getByLabel('Read by').getAttribute('title')) ?? '', /^Open an agent’s message menu, then Read aloud\./);

  // A voice with no shipped sample is read by the host, the sample sentence.
  await host.use({ reading: { subscriptionId: host.groq, model: 'canopylabs/orpheus-v1-english', voice: 'troy', narration: null } });
  await page.reload();
  await page.getByRole('button', { name: 'Hear a sample' }).click();
  await until(async () => host.provider.spoken().some((t) => t.includes('The tests pass, and the fix is on its branch.')), 10_000, 'the host reads the sample sentence');
  await until(async () => (await played(page)).includes('blob'), 5000, 'and it plays');
  await until(() => page.evaluate(() => (window as unknown as { heard: number }).heard > 0), 5000, 'its audio is heard');
  assert.deepEqual(await page.evaluate(() => (window as unknown as { blocked: string[] }).blocked), [], 'nothing blocked');
  // The shipped samples are served as what they are: Safari won't play octet-stream under nosniff.
  const shipped = await page.request.get(`http://localhost:${host.ah.port}/voice-samples/hannah-calm.m4a`);
  assert.equal(shipped.status(), 200);
  assert.equal(shipped.headers()['content-type'], 'audio/mp4');

  await page.getByLabel('Read by').selectOption({ label: 'Off' });
  await until(async () => (await voice()).reading === null, 10_000, 'nobody reads');
  await page.getByLabel('Speech to text').selectOption({ label: 'This browser' });
  await until(async () => (await voice()).speech === null, 10_000, 'the browser hears');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: Voice is among the host’s settings, a page of its own', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open(phone, 'settings');
  const row = page.getByRole('button', { name: /^Voice/ });
  await row.waitFor({ timeout: 20_000 });
  await row.click();
  await page.getByLabel('Speech to text').waitFor({ timeout: 10_000 });
  assert.equal(await page.evaluate(() => location.hash), '#settings/voice');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('screenshots for the PR: Settings → Voice', { skip: skip || (!shots && 'set AH_VOICE_SHOTS'), timeout: 240_000 }, async () => {
  await host.use({ speech: { subscriptionId: host.groq, model: 'whisper-large-v3-turbo' }, cleanup: { subscriptionId: host.groq, model: '' }, style: 'clean', language: 'auto', vocabulary: ['SwiftUI', 'tmux'], reading: { subscriptionId: host.groq, model: 'canopylabs/orpheus-v1-english', voice: 'hannah', narration: 'warm' } });
  for (const theme of ['light', 'dark'] as const)
    for (const [w, options] of WIDTHS) {
      const { ctx, page } = await host.open(options, 'settings/voice', theme);
      await page.getByLabel('Speech to text').waitFor({ timeout: 20_000 });
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(shots!, `voice-settings-${w}-${theme}.png`) });
      await page.getByRole('button', { name: 'Hear a sample' }).scrollIntoViewIfNeeded();
      await page.waitForTimeout(200);
      await page.screenshot({ path: join(shots!, `voice-reading-${w}-${theme}.png`) });
      await ctx.close();
    }
});
