// Dictation heard by the host on the web, as the app's (VOX-01, docs/spec/14-voice.md VOX-3): with
// a speech subscription picked in Settings → Voice, the microphone's audio goes to the host in
// batches cut at pauses while you speak, the words are joined and tidied once, and go into the box;
// a provider that doesn't answer loses nothing (Try Again); silence says so; a browser that can't
// write speech down itself (Firefox) gets the mic too. Without one, the browser's own speech hears
// it, as before. Real page → disposable host → a speech provider stand-in; Chromium's fake
// microphone says bursts of a voice-loud tone with pauses (voiceHost.ts).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright-core';
import { http, until } from '../helpers.ts';
import { tidy } from '../fixtures/voice-provider.ts';
import { join } from 'node:path';
import { chrome, desktop, voiceHost, WIDTHS, type VoiceHost } from './voiceHost.ts';

const skip = chrome ? false : 'no Chromium';
const shots = process.env.AH_VOICE_SHOTS;
let host: VoiceHost;
let uid: string;
// Each begins as speech does, after a moment of the room's quiet: the cutter hears speech over that floor.
/** Eleven seconds of speech, a pause (the first batch ends there), two more, then quiet. */
const LONG = [
  { talk: 0, pause: 1 },
  { talk: 10.6, pause: 0.8 },
  { talk: 2, pause: 30 },
];
/** A few seconds of speech: one batch. */
const SHORT = [
  { talk: 0, pause: 1 },
  { talk: 2.5, pause: 30 },
];
const QUIET = [{ talk: 0, pause: 31 }];
// Waits that let the speech end before ✓, with room for a loaded machine: SHORT's ends 3.5 s after the
// press; LONG's second part 2.4 s after its first batch is heard.
const SPOKEN = 4500;
const AFTER_FIRST = 4000;

before(async () => {
  if (skip) return;
  host = await voiceHost({ speech: SHORT });
  uid = await host.session();
});
after(async () => {
  if (host) await host.stop();
});

const box = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });
async function openSession(says = SHORT, init?: (page: Page) => Promise<void>) {
  const opened = await host.open(desktop, uid, 'light', says);
  if (init) {
    await init(opened.page);
    await opened.page.reload();
  }
  await drafted(opened.page);
  await box(opened.page).fill('');
  return opened;
}
/**
 * The box once the host's draft is in it. On load the box takes the host's copy when it comes, and a
 * late one would land on what a test types first ("Held:Cancelled:").
 */
async function drafted(page: Page) {
  await box(page).waitFor({ timeout: 20_000 });
  const there = async () => (await http(host.ah, 'GET', `/api/sessions/${uid}/draft`)).json().draft?.text ?? '';
  await until(async () => (await box(page).inputValue()) === (await there()), 10_000, 'the host’s draft in the box');
}
const transcriptions = () => host.provider.recorded();

/** Dictation started with the caret after `head` in `head + tail`. */
async function dictateInto(page: Page, head: string, tail: string) {
  await box(page).fill(head + tail);
  await box(page).evaluate((el: HTMLTextAreaElement, at) => el.setSelectionRange(at, at), head.length);
  await page.getByRole('button', { name: 'Dictate' }).click();
  await page.getByRole('button', { name: 'Stop dictation' }).waitFor({ timeout: 5000 });
}

test('desktop: the host hears it: batches cut at a pause while you speak, joined, tidied once, into the box', { skip, timeout: 120_000 }, async () => {
  await host.use({ speech: { subscriptionId: host.groq, model: 'whisper-large-v3-turbo' }, cleanup: { subscriptionId: host.groq, model: '' }, style: 'clean' });
  const before = transcriptions();
  const asked = host.provider.heardCalls().length;
  const chats = host.provider.calls.filter((c) => c.path === '/v1/chat/completions').length;
  const { ctx, page, errors } = await openSession(LONG);
  // Words in the box first: ✓ in an empty one would send what's said (tested below).
  await dictateInto(page, 'Note:', '');
  // The first batch goes while you're still speaking: cut at the pause past ten seconds.
  await until(() => transcriptions() === before + 1, 20_000, 'the first batch heard while you speak');
  await page.waitForTimeout(AFTER_FIRST);
  await page.getByRole('button', { name: 'Stop dictation' }).click();
  await until(() => transcriptions() === before + 2, 20_000, 'the second batch heard');
  const calls = host.provider.heardCalls().slice(asked);
  assert.equal(calls.length, 2, 'two batches');
  for (const c of calls) assert.match(c.body.toString('latin1'), /filename="speech\.wav"/, 'each a WAV');
  assert.match(calls[1].body.toString('latin1'), /part 1 of what you said/, 'the second heard with the first as its context');
  assert.ok(calls[0].bytes > 300_000, `the first batch holds its ten seconds and more (${calls[0].bytes} bytes)`);
  await until(async () => (await box(page).inputValue()) === `Note: ${tidy(`part ${before + 1} of what you said part ${before + 2} of what you said`)}`, 10_000, 'tidied, in the box');
  // Counted once it's in: the live words fill the box before the tidy is asked for.
  assert.equal(host.provider.calls.filter((c) => c.path === '/v1/chat/completions').length, chats + 1, 'tidied once, at the end');
  await page.getByRole('button', { name: 'Dictate' }).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a provider that doesn’t answer loses nothing: Try Again writes it down', { skip, timeout: 90_000 }, async () => {
  await host.use({ speech: { subscriptionId: host.groq, model: 'whisper-large-v3-turbo' }, cleanup: null });
  const { ctx, page, errors } = await openSession(SHORT);
  host.provider.fail(2);
  await page.getByRole('button', { name: 'Dictate' }).click();
  await page.waitForTimeout(SPOKEN);
  await page.getByRole('button', { name: 'Stop dictation' }).click();
  const toast = page.locator('.toast').filter({ hasText: 'Couldn’t write down part of it: Groq didn’t answer.' });
  await toast.waitFor({ timeout: 20_000 });
  assert.equal(await box(page).inputValue(), '');
  await toast.getByRole('button', { name: 'Try Again' }).click();
  await until(async () => /^part \d+ of what you said$/.test(await box(page).inputValue()), 20_000, 'written down the second time, as said');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: silence goes in as nothing, and says so', { skip, timeout: 90_000 }, async () => {
  await host.use({ speech: { subscriptionId: host.groq, model: 'whisper-large-v3-turbo' } });
  const before = transcriptions();
  const { ctx, page, errors } = await openSession(QUIET);
  await page.getByRole('button', { name: 'Dictate' }).click();
  await page.waitForTimeout(2000);
  await page.getByRole('button', { name: 'Stop dictation' }).click();
  await page.locator('.toast').filter({ hasText: 'Didn’t catch anything.' }).waitFor({ timeout: 10_000 });
  assert.equal(transcriptions(), before, 'silence costs the provider nothing');
  assert.equal(await box(page).inputValue(), '');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a browser that can’t write speech down itself (Firefox) dictates through the host; without a speech subscription it has no mic', { skip, timeout: 90_000 }, async () => {
  const firefoxLike = (page: Page) => page.addInitScript(() => {
    delete (window as { SpeechRecognition?: unknown }).SpeechRecognition;
    delete (window as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
  });
  await host.use({ speech: null });
  const bare = await openSession(SHORT, firefoxLike);
  await bare.page.waitForTimeout(1500);
  assert.equal(await bare.page.getByRole('button', { name: 'Dictate' }).count(), 0, 'nobody to hear it');
  await bare.ctx.close();

  await host.use({ speech: { subscriptionId: host.groq, model: 'whisper-large-v3-turbo' }, cleanup: null });
  const { ctx, page, errors } = await openSession(SHORT, firefoxLike);
  await dictateInto(page, 'Note:', '');
  await page.waitForTimeout(SPOKEN);
  await page.getByRole('button', { name: 'Stop dictation' }).click();
  await until(async () => /^Note: part \d+ of what you said$/.test(await box(page).inputValue()), 20_000, 'the host wrote it down');
  assert.deepEqual(errors, []);
  await ctx.close();
});

const inked = (page: Page, selector: string) =>
  page.locator(selector).evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
    return n;
  });

test('desktop: Words as You Speak: each batch goes in at the caret as it’s heard, the tidied words take its place, and yours come back if you ask; the foot is ✕, the waves, how long, ✓', { skip, timeout: 120_000 }, async () => {
  await host.use({ speech: { subscriptionId: host.groq, model: 'whisper-large-v3-turbo' }, cleanup: { subscriptionId: host.groq, model: '' }, style: 'clean' });
  const before = transcriptions();
  const { ctx, page, errors } = await openSession(LONG);
  await dictateInto(page, 'Start.', ' End.');
  // While it listens: ✕, the waves (drawn from what the microphone hears), ✓ with its halo; the corners' own controls step aside.
  await page.getByRole('button', { name: 'Cancel Dictation' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Dictate' }).count(), 0);
  await until(async () => (await inked(page, 'canvas.dictation-waves')) > 50, 5000, 'the waves drawn');
  await until(async () => (await inked(page, 'canvas.dictation-halo')) > 50, 5000, 'the halo drawn');
  // The first batch, in as soon as it's heard, at the caret.
  await until(() => transcriptions() === before + 1, 20_000, 'the first batch heard');
  const first = `part ${before + 1} of what you said`;
  await until(async () => (await box(page).inputValue()) === `Start. ${first} End.`, 5000, 'in at the caret as it’s heard');
  await page.waitForTimeout(AFTER_FIRST);
  await page.getByRole('button', { name: 'Stop dictation' }).click();
  const second = `part ${before + 2} of what you said`;
  await until(async () => (await box(page).inputValue()) === `Start. ${tidy(`${first} ${second}`)} End.`, 20_000, 'the tidied words in its place');
  assert.equal(await page.locator('.dictation-foot').count(), 0, 'the foot goes');
  // It was tidied, and says so: your own words again, and nothing is sent by it.
  const own = page.getByRole('button', { name: 'Use what I said' });
  await own.waitFor();
  await box(page).press('End');
  await box(page).pressSequentially(' More.');
  assert.ok(await own.isVisible(), 'written on after it, it still stands');
  await own.click();
  assert.equal(await box(page).inputValue(), `Start. ${first} ${second} End. More.`);
  assert.equal(await own.count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: what went in as you spoke, edited, is yours: kept as you left it; ✕ takes back only what’s still dictation’s', { skip, timeout: 120_000 }, async () => {
  await host.use({ speech: { subscriptionId: host.groq, model: 'whisper-large-v3-turbo' }, cleanup: { subscriptionId: host.groq, model: '' }, style: 'clean' });
  let before = transcriptions();
  const opened = await openSession(LONG);
  await dictateInto(opened.page, '', '');
  // The caret put inside the words as soon as they're there: it stays.
  const caretIn = box(opened.page).evaluate(async (el: HTMLTextAreaElement) => {
    while (!el.value.startsWith('part ')) await new Promise((r) => setTimeout(r));
    el.setSelectionRange(4, 4);
  });
  await until(() => transcriptions() === before + 1, 20_000, 'the first batch heard');
  await caretIn;
  // An edit inside it: yours now.
  await box(opened.page).pressSequentially('X');
  await box(opened.page).press('End');
  const edited = await box(opened.page).inputValue();
  await opened.page.waitForTimeout(AFTER_FIRST);
  await opened.page.getByRole('button', { name: 'Stop dictation' }).click();
  await opened.page.locator('.toast').filter({ hasText: 'Kept your edits; the rest went in as said.' }).waitFor({ timeout: 20_000 });
  // The next batch went in at the caret, after your edit; nothing was tidied over either.
  assert.equal(await box(opened.page).inputValue(), `${edited} part ${before + 2} of what you said`);
  await opened.ctx.close();

  // ✕: nothing of it stays.
  before = transcriptions();
  const again = await openSession(LONG);
  await dictateInto(again.page, 'Keep this.', '');
  await until(() => transcriptions() === before + 1, 20_000, 'a batch heard');
  await until(async () => (await box(again.page).inputValue()).startsWith('Keep this. part '), 5000, 'in the box');
  await again.page.getByRole('button', { name: 'Cancel Dictation' }).click();
  await until(async () => (await box(again.page).inputValue()) === 'Keep this.', 5000, 'what you had, only');
  await again.page.getByRole('button', { name: 'Dictate' }).waitFor();
  assert.deepEqual([...opened.errors, ...again.errors], []);
  await again.ctx.close();
});

test('desktop: with Words as You Speak off, nothing goes in until you’re done, then all of it at the caret', { skip, timeout: 120_000 }, async () => {
  await host.use({ speech: { subscriptionId: host.groq, model: 'whisper-large-v3-turbo' }, cleanup: null });
  const before = transcriptions();
  const { ctx, page, errors } = await openSession(LONG, (p) => p.addInitScript(() => localStorage.setItem('ah.wordsAsYouSpeak', 'off')));
  await dictateInto(page, 'A ', 'Z');
  await until(() => transcriptions() === before + 1, 20_000, 'the first batch heard');
  await page.waitForTimeout(1000);
  assert.equal(await box(page).inputValue(), 'A Z', 'nothing yet');
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: 'Stop dictation' }).click();
  await until(async () => (await box(page).inputValue()) === `A part ${before + 1} of what you said part ${before + 2} of what you saidZ`, 20_000, 'all of it at the caret');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: the browser’s own hearing, without a speech subscription: what it isn’t sure of yet shows under your words, what it is goes in at the caret', { skip, timeout: 90_000 }, async () => {
  await host.use({ speech: null });
  // A stand-in for the browser's recognizer: half a phrase heard, then all of it settled.
  const fake = (page: Page) =>
    page.addInitScript(() => {
      class FakeRecognition {
        onresult: ((e: unknown) => void) | null = null;
        onend: (() => void) | null = null;
        onerror: ((e: unknown) => void) | null = null;
        continuous = false;
        interimResults = false;
        lang = '';
        start() {
          const result = (transcript: string, isFinal: boolean) => ({ resultIndex: 0, results: [Object.assign([{ transcript }], { isFinal })] });
          setTimeout(() => this.onresult?.(result('hello wor', false)), 200);
          setTimeout(() => this.onresult?.(result('hello world', true)), 1500);
        }
        stop() {
          setTimeout(() => this.onend?.(), 50);
        }
        abort() {
          this.stop();
        }
      }
      (window as unknown as { webkitSpeechRecognition: unknown }).webkitSpeechRecognition = FakeRecognition;
      (window as unknown as { SpeechRecognition: unknown }).SpeechRecognition = FakeRecognition;
    });
  const { ctx, page, errors } = await openSession(SHORT, fake);
  // Once, in CI, the press on Cancel met a bare <html> and then no button at all: the page went somewhere by itself. If it does again, this says where.
  const did: string[] = [];
  page.on('framenavigated', (f) => did.push(`went to ${f.url()}`));
  page.on('requestfailed', (r) => did.push(`no answer: ${r.url()} ${r.failure()?.errorText ?? ''}`));
  page.on('response', (r) => r.status() >= 400 && did.push(`${r.status()} ${r.url()}`));
  await dictateInto(page, 'Say', ' now');
  const unsure = page.locator('.dictation-heard').filter({ hasText: 'hello wor' });
  await unsure.waitFor({ timeout: 5000 });
  const [heard, words, foot] = await Promise.all([unsure, box(page), page.locator('.dictation-foot')].map(async (l) => (await l.boundingBox())!));
  assert.ok(heard.y >= words.y + words.height - 1 && heard.y + heard.height <= foot.y + 1, `under your words, over the foot: ${JSON.stringify({ words, heard, foot })}`);
  assert.match(await page.locator('.dictation-time').innerText(), /^0:0\d$/);
  await until(async () => (await box(page).inputValue()) === 'Say hello world now', 5000, 'the settled words at the caret');
  await page.getByRole('button', { name: 'Cancel Dictation' }).click().catch(async (e: Error) => {
    const shows = await page.evaluate(() => `${location.href}: ${document.body.innerText.slice(0, 600)}`).catch(String);
    throw new Error(`${e.message}\nwhat the page did since it opened:\n${did.join('\n') || 'nothing'}\nwhat it shows: ${shows}`);
  });
  await until(async () => (await box(page).inputValue()) === 'Say now', 5000, 'taken back');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: Stop or Cancel pressed before the host has said who hears it leaves dictation off: the browser’s own hearing never starts', { skip, timeout: 90_000 }, async () => {
  await host.use({ speech: null });
  // The host is slow to say who hears dictation: every answer waits until the test lets it go.
  let answer!: () => void;
  let held = new Promise<void>((r) => (answer = r));
  const slowHost = async (page: Page) => {
    await page.route('**/api/voice', async (route) => {
      if (route.request().method() === 'GET') await held;
      await route.continue();
    });
    // A stand-in for the browser's recognizer that counts each time it's started.
    await page.addInitScript(() => {
      const w = window as unknown as { started: number; webkitSpeechRecognition: unknown; SpeechRecognition: unknown };
      w.started = 0;
      class FakeRecognition {
        onresult: ((e: unknown) => void) | null = null;
        onend: (() => void) | null = null;
        onerror: ((e: unknown) => void) | null = null;
        start() {
          w.started++;
        }
        stop() {
          setTimeout(() => this.onend?.(), 50);
        }
        abort() {
          this.stop();
        }
      }
      w.webkitSpeechRecognition = FakeRecognition;
      w.SpeechRecognition = FakeRecognition;
    });
  };
  const opened = await host.open(desktop, uid, 'light', SHORT);
  const { ctx, page, errors } = opened;
  await slowHost(page);
  const started = () => page.evaluate(() => (window as unknown as { started: number }).started);
  for (const press of ['Stop dictation', 'Cancel Dictation']) {
    held = new Promise<void>((r) => (answer = r));
    await page.reload();
    await box(page).waitFor({ timeout: 20_000 });
    // Pressed while the host hasn't answered: the microphone opens in the press, and it shows as listening.
    await page.getByRole('button', { name: 'Dictate' }).click();
    await page.getByRole('button', { name: 'Stop dictation' }).waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: press }).click();
    // The host answers: nobody there hears it. The browser's own hearing must not start now.
    answer();
    await page.getByRole('button', { name: 'Dictate' }).waitFor({ timeout: 10_000 });
    await page.waitForTimeout(1500);
    assert.equal(await started(), 0, `${press}: the browser’s recognizer never started`);
    assert.equal(await page.getByRole('button', { name: 'Stop dictation' }).count(), 0, `${press}: not listening`);
    // …and pressed again, now that the page knows, it dictates as ever.
    await page.getByRole('button', { name: 'Dictate' }).click();
    await page.getByRole('button', { name: 'Stop dictation' }).waitFor({ timeout: 5000 });
    assert.equal(await started(), 1);
    await page.getByRole('button', { name: 'Cancel Dictation' }).click();
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('screenshots for the PR: dictating', { skip: skip || (!shots && 'set AH_VOICE_SHOTS'), timeout: 300_000 }, async () => {
  await host.use({ speech: { subscriptionId: host.groq, model: 'whisper-large-v3-turbo' }, cleanup: null });
  const talking = [
    { talk: 0, pause: 1 },
    { talk: 8, pause: 30 },
  ];
  for (const theme of ['light', 'dark'] as const)
    for (const [w, options] of WIDTHS) {
      const { ctx, page } = await host.open(options, uid, theme, talking);
      await box(page).waitFor({ timeout: 20_000 });
      await box(page).fill('Look at the failing test, then');
      await page.getByRole('button', { name: 'Dictate' }).click();
      await page.waitForTimeout(2500);
      await page.screenshot({ path: join(shots!, `dictating-${w}-${theme}.png`) });
      await page.getByRole('button', { name: 'Stop dictation' }).first().click();
      await ctx.close();
    }
});

/** A message of yours in the conversation (its row also holds its time). */
const sent = (page: Page, words: RegExp) => page.locator('.gui .msg.user').filter({ hasText: words }).first();

test('desktop: Send pressed while the words are being written goes once they’re in; pressed again, they stay; Return does the same', { skip, timeout: 150_000 }, async () => {
  await host.use({ speech: { subscriptionId: host.groq, model: 'whisper-large-v3-turbo' }, cleanup: null });
  host.provider.slow(2500);
  try {
    const { ctx, page, errors } = await openSession(SHORT);
    const send = page.getByRole('button', { name: 'Send', exact: true });
    // Pressed while writing: faded with its ring, then full; it goes once the words are in.
    await dictateInto(page, 'Waited for:', '');
    await page.waitForTimeout(SPOKEN);
    await page.getByRole('button', { name: 'Stop dictation' }).click();
    await send.waitFor({ timeout: 5000 });
    assert.equal(await send.getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('.send-btn.waiting .writing-ring').count(), 1, 'the ring turns');
    await send.click();
    assert.equal(await send.getAttribute('aria-pressed'), 'true', 'it waits, armed');
    await sent(page, /Waited for: part \d+ of what you said/).waitFor({ timeout: 20_000 });
    assert.equal(await box(page).inputValue(), '', 'sent from the box');

    // Pressed again: it stays in the box.
    await dictateInto(page, 'Kept:', '');
    await page.waitForTimeout(SPOKEN);
    await page.getByRole('button', { name: 'Stop dictation' }).click();
    await send.click();
    await send.click();
    assert.equal(await send.getAttribute('aria-pressed'), 'false', 'disarmed');
    await until(async () => /^Kept: part \d+ of what you said$/.test(await box(page).inputValue()), 20_000, 'in the box');
    await page.waitForTimeout(1000);
    assert.match(await box(page).inputValue(), /^Kept: /, 'and not sent');
    await box(page).fill('');

    // Return while writing arms it too.
    await dictateInto(page, 'By Return:', '');
    await page.waitForTimeout(SPOKEN);
    await page.getByRole('button', { name: 'Stop dictation' }).click();
    await send.waitFor();
    await box(page).press('Enter');
    assert.equal(await send.getAttribute('aria-pressed'), 'true');
    await sent(page, /By Return: part \d+ of what you said/).waitFor({ timeout: 20_000 });
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally {
    host.provider.slow(0);
  }
});

test('desktop: ✓ in an empty box: what’s said is the message, sent once it’s written', { skip, timeout: 90_000 }, async () => {
  await host.use({ speech: { subscriptionId: host.groq, model: 'whisper-large-v3-turbo' }, cleanup: null });
  const before = transcriptions();
  // A session of its own, idle: the last test's messages keep the other one working (a message then queues).
  const idle = await host.session('Empty box');
  const { ctx, page, errors } = await host.open(desktop, idle, 'light', SHORT);
  await box(page).waitFor({ timeout: 20_000 });
  await dictateInto(page, '', '');
  await page.waitForTimeout(SPOKEN);
  await page.getByRole('button', { name: 'Stop dictation' }).click();
  await sent(page, new RegExp(`^part ${before + 1} of what you said`)).waitFor({ timeout: 20_000 });
  await until(async () => (await box(page).inputValue()) === '', 5000, 'the box empty again');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('screenshots for the PR: Send while the words are written', { skip: skip || (!shots && 'set AH_VOICE_SHOTS'), timeout: 300_000 }, async () => {
  await host.use({ speech: { subscriptionId: host.groq, model: 'whisper-large-v3-turbo' }, cleanup: null });
  host.provider.slow(6000);
  try {
    for (const theme of ['light', 'dark'] as const)
      for (const [w, options] of WIDTHS) {
        const { ctx, page } = await host.open(options, uid, theme, SHORT);
        await box(page).waitFor({ timeout: 20_000 });
        await box(page).fill('Look at the failing test, then');
        await page.getByRole('button', { name: 'Dictate' }).click();
        await page.waitForTimeout(SPOKEN);
        await page.getByRole('button', { name: 'Stop dictation' }).first().click();
        await page.waitForTimeout(400);
        await page.screenshot({ path: join(shots!, `writing-${w}-${theme}.png`) });
        const waiting = page.locator('.send-btn.waiting');
        if (await waiting.count()) {
          await waiting.click();
          await page.waitForTimeout(300);
          await page.screenshot({ path: join(shots!, `writing-armed-${w}-${theme}.png`) });
        }
        await ctx.close();
      }
  } finally {
    host.provider.slow(0);
  }
});

/** The mouse down on the mic, held `ms`. */
async function holdMic(page: Page, ms = 700) {
  const mic = (await page.getByRole('button', { name: 'Dictate' }).boundingBox())!;
  const at = { x: mic.x + mic.width / 2, y: mic.y + mic.height / 2 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  return at;
}
async function slide(page: Page, from: { x: number; y: number }, dx: number, dy: number) {
  for (let i = 1; i <= 8; i++) await page.mouse.move(from.x + (dx * i) / 8, from.y + (dy * i) / 8);
}

test('desktop: hold the mic to dictate, let go to put it in; slide left to cancel; slide up to lock it hands-free; a tap still toggles', { skip, timeout: 180_000 }, async () => {
  await host.use({ speech: { subscriptionId: host.groq, model: 'whisper-large-v3-turbo' }, cleanup: null });
  const { ctx, page, errors } = await openSession(SHORT);
  const hints = page.locator('.mic-hold');

  // Held: it listens, the hints float over it; let go, the words go in.
  let before = transcriptions();
  await box(page).fill('Held:');
  let at = await holdMic(page);
  await page.getByRole('button', { name: 'Stop dictation' }).waitFor({ timeout: 3000 });
  assert.equal(await hints.locator('.mic-hold-lock').textContent(), 'Slide up to lock dictation');
  assert.equal(await hints.locator('.mic-hold-cancel').textContent(), '‹ Slide to cancel');
  await page.waitForTimeout(SPOKEN);
  await page.mouse.up();
  await until(async () => (await box(page).inputValue()) === `Held: part ${before + 1} of what you said`, 20_000, 'in when let go');
  assert.equal(await hints.count(), 0, 'the hints go');
  await page.getByRole('button', { name: 'Dictate' }).waitFor();

  // Slid left past the line: nothing goes in, and nothing is heard.
  await page.reload();
  await drafted(page);
  await box(page).fill('Cancelled:');
  before = transcriptions();
  at = await holdMic(page);
  await page.getByRole('button', { name: 'Stop dictation' }).waitFor({ timeout: 3000 });
  await slide(page, at, -50, 0);
  assert.equal(await hints.locator('.mic-hold-cancel.near').count(), 1, 'red near the line');
  await slide(page, { x: at.x - 50, y: at.y }, -40, 0);
  await page.mouse.up();
  await page.getByRole('button', { name: 'Dictate' }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(1500);
  assert.equal(await box(page).inputValue(), 'Cancelled:');
  assert.equal(transcriptions(), before, 'nothing heard');

  // Slid up: locked, it goes on listening when let go; ✓ puts it in.
  await page.reload();
  await drafted(page);
  await box(page).fill('Locked:');
  before = transcriptions();
  at = await holdMic(page);
  await slide(page, at, 0, -60);
  await page.mouse.up();
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Stop dictation' }).waitFor({ timeout: 2000 });
  await page.waitForTimeout(SPOKEN);
  await page.getByRole('button', { name: 'Stop dictation' }).click();
  await until(async () => (await box(page).inputValue()) === `Locked: part ${before + 1} of what you said`, 20_000, 'in on ✓');

  // A tap: on, then ✓.
  await page.reload();
  await drafted(page);
  await box(page).fill('Tapped:');
  before = transcriptions();
  await page.getByRole('button', { name: 'Dictate' }).click();
  await page.getByRole('button', { name: 'Stop dictation' }).waitFor({ timeout: 3000 });
  assert.equal(await hints.count(), 0, 'no hints for a tap');
  await page.waitForTimeout(SPOKEN);
  await page.getByRole('button', { name: 'Stop dictation' }).click();
  await until(async () => (await box(page).inputValue()) === `Tapped: part ${before + 1} of what you said`, 20_000, 'in on ✓');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('screenshots for the PR: the mic held', { skip: skip || (!shots && 'set AH_VOICE_SHOTS'), timeout: 300_000 }, async () => {
  await host.use({ speech: { subscriptionId: host.groq, model: 'whisper-large-v3-turbo' }, cleanup: null });
  for (const theme of ['light', 'dark'] as const)
    for (const [w, options] of WIDTHS) {
      const { ctx, page } = await host.open({ ...options, hasTouch: false, isMobile: false }, uid, theme, SHORT);
      await box(page).waitFor({ timeout: 20_000 });
      // The host's copy of the draft lands a moment after the page: then the words for the picture.
      await page.waitForTimeout(1000);
      await box(page).fill('Look at the failing test, then');
      const mic = (await page.getByRole('button', { name: 'Dictate' }).boundingBox())!;
      await page.mouse.move(mic.x + mic.width / 2, mic.y + mic.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(1500);
      await page.screenshot({ path: join(shots!, `held-${w}-${theme}.png`) });
      await page.mouse.move(mic.x + mic.width / 2 - 55, mic.y + mic.height / 2, { steps: 6 });
      await page.waitForTimeout(150);
      await page.screenshot({ path: join(shots!, `held-cancel-${w}-${theme}.png`) });
      await page.mouse.move(mic.x + mic.width / 2 - 100, mic.y + mic.height / 2, { steps: 6 });
      await page.mouse.up();
      await ctx.close();
    }
});
