// Dictation in Review, as the app's (D10): the reviewer's box and the message to an agent have the
// session box's dictation whole: heard by the host's speech subscription, live words, the ✕/waves/✓
// foot; ✓ in an empty reviewer box asks what's said once it's written. Real page → disposable host
// with a stand-in GitHub (reviewHost.ts) and a speech provider stand-in; Chromium's fake microphone.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { http, until } from '../helpers.ts';
import { voiceProvider } from '../fixtures/voice-provider.ts';
import { chrome, reviewHost, type ReviewHost } from './reviewHost.ts';
import { speechWav } from './voiceHost.ts';

const skip = chrome ? false : 'no Chromium';
let host: ReviewHost;
let provider: Awaited<ReturnType<typeof voiceProvider>>;
let scratch: string;
const desktop = { viewport: { width: 1440, height: 900 }, permissions: ['microphone'] };

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-review-voice-'));
  const mic = join(scratch, 'speech.wav');
  writeFileSync(mic, speechWav([{ talk: 0, pause: 1 }, { talk: 2.5, pause: 60 }]));
  provider = await voiceProvider();
  host = await reviewHost(undefined, { agent: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${mic}%noloop`] });
  const sub = await http(host.ah, 'POST', '/api/subscriptions', { body: { name: 'Groq', baseUrl: provider.url, model: 'llama-3.3-70b-versatile', apiKey: 'gsk-stand-in' } });
  assert.equal(sub.status, 200, sub.body);
  const put = await http(host.ah, 'PUT', '/api/voice', { body: { speech: { subscriptionId: sub.json().id, model: 'whisper-large-v3-turbo' }, cleanup: null } });
  assert.equal(put.status, 200, put.body);
  // A finding on #2, for a message to its agent.
  const f = await http(host.ah, 'POST', `/api/review/stacks/${host.stackId}/findings`, { body: { ownerPr: 2, title: 'Return 2', body: 'c should return 2.', severity: 'blocking', path: 'c.ts', lineStart: 1 } });
  assert.equal(f.status, 200, f.body);
});
after(async () => {
  if (host) await host.stop();
  if (provider) await provider.close();
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

test('desktop: the reviewer’s box is dictated through the host; ✓ in it empty asks what’s said once it’s written', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open(desktop, `review/${host.stackId}/2`);
  const asked: string[] = [];
  await page.route(`**/stacks/${host.stackId}/chat`, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    asked.push(body.text);
    const msg = (id: number, role: string, text: string) => ({ id, role, text, at: 1, pr: body.pr, context: [] });
    return route.fulfill({ json: { asked: msg(1, 'user', body.text), message: msg(2, 'assistant', 'It returns 2 now.'), followups: [], findings: [] } });
  });
  const side = page.getByRole('complementary', { name: 'Reviewer' });
  await page.getByRole('button', { name: 'Reviewer', exact: true }).click({ timeout: 20_000 });
  await side.getByRole('textbox').waitFor({ timeout: 20_000 });
  await side.getByRole('button', { name: 'Dictate' }).click();
  // The session box's foot: ✕, the waves, ✓; Ask steps aside.
  await side.getByRole('button', { name: 'Cancel Dictation' }).waitFor({ timeout: 5000 });
  assert.equal(await side.locator('.sidechat-field .send-btn').count(), 0);
  await page.waitForTimeout(4500);
  await side.getByRole('button', { name: 'Stop dictation' }).click();
  await until(() => asked.length === 1, 20_000, 'asked once it was written');
  assert.match(asked[0], /^part \d+ of what you said$/);
  assert.equal(provider.heardCalls().length >= 1, true, 'heard by the host');
  await page.getByText('It returns 2 now.').waitFor({ timeout: 10_000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a message to an agent from Review is dictated into at the caret through the host', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open(desktop, `review/${host.stackId}/2`);
  await page.getByRole('button', { name: /^Send 1 to / }).click();
  const dialog = page.locator('dialog.review-dispatch');
  const message = dialog.getByRole('textbox', { name: 'Message' });
  await message.waitFor({ timeout: 20_000 });
  await message.press('ControlOrMeta+End');
  const before = await message.inputValue();
  await dialog.getByRole('button', { name: 'Dictate' }).click();
  await dialog.getByRole('button', { name: 'Cancel Dictation' }).waitFor({ timeout: 5000 });
  assert.equal(await dialog.getByRole('button', { name: /^Send/ }).isDisabled(), true, 'Send waits while it listens');
  await page.waitForTimeout(4500);
  await dialog.getByRole('button', { name: 'Stop dictation' }).click();
  await until(async () => /part \d+ of what you said$/.test(await message.inputValue()), 20_000, 'in at the caret');
  assert.ok((await message.inputValue()).startsWith(before), 'after what was there');
  assert.deepEqual(errors, []);
  await ctx.close();
});

const shots = process.env.AH_VOICE_SHOTS;
test('screenshots for the PR: dictating in Review', { skip: skip || (!shots && 'set AH_VOICE_SHOTS'), timeout: 300_000 }, async () => {
  for (const theme of ['light', 'dark'] as const)
    for (const width of [1440]) {
      const { ctx, page } = await host.open({ viewport: { width, height: 900 }, permissions: ['microphone'] }, `review/${host.stackId}/2`, theme);
      const side = page.getByRole('complementary', { name: 'Reviewer' });
      await page.getByRole('button', { name: 'Reviewer', exact: true }).click({ timeout: 20_000 });
      await side.getByRole('textbox').waitFor({ timeout: 20_000 });
      await side.getByRole('textbox').fill('Why does c return 1 here,');
      await side.getByRole('button', { name: 'Dictate' }).click();
      await page.waitForTimeout(2200);
      await page.screenshot({ path: join(shots!, `review-dictating-${width}-${theme}.png`) });
      await side.getByRole('button', { name: /Cancel Dictation|Stop dictation/ }).first().click();
      await ctx.close();
    }
});
