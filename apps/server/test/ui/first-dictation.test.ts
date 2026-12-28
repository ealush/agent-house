// What you say into a box stays there, whatever happens to the parts that load at the press. The hold's (web/micHold.ts):
// a click is over before it's here, and a hold that never saw its end took the mouse's next way left for "slide to
// cancel", and what was said was gone. The waves' (web/voiceWaves.tsx): without it ✓ stood beside ✕, a way left.
// AH_FIREFOX and AH_WEBKIT: paths of Playwright's builds of them, for the same rows there.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { firefox, webkit, type Browser, type BrowserType, type Page } from 'playwright-core';
import { http, until } from '../helpers.ts';
import { chrome, desktop, voiceHost, type VoiceHost } from './voiceHost.ts';

const skip = chrome ? false : 'no Chromium';
const ENGINES: Array<[string, BrowserType | null, string | undefined]> = [['Chromium', null, ''], ['Firefox', firefox, process.env.AH_FIREFOX], ['Safari', webkit, process.env.AH_WEBKIT]];
let host: VoiceHost;
let uid: string;
const others: Browser[] = [];
before(async () => {
  if (skip) return;
  // The room first, then you: what's said is told from it.
  host = await voiceHost({ speech: [{ talk: 0, pause: 1 }, { talk: 2.5, pause: 30 }] });
  uid = await host.session();
});
after(async () => {
  for (const b of others) await b.close().catch(() => {});
  if (host) await host.stop();
});

const box = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });
const words = (page: Page) => box(page).inputValue();
const done = (page: Page) => page.locator('.dictation-done');
const stopped = (page: Page) => page.locator('.dictation-foot').waitFor({ state: 'detached', timeout: 15_000 });

/** The browser's own recognizer: half a phrase heard, then all of it settled. */
const hears = (page: Page) =>
  page.addInitScript(() => {
    class FakeRecognition {
      onresult: ((e: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        const result = (transcript: string, isFinal: boolean) => ({ resultIndex: 0, results: [Object.assign([{ transcript }], { isFinal })] });
        setTimeout(() => this.onresult?.(result('hello wor', false)), 300);
        setTimeout(() => this.onresult?.(result('hello world', true)), 2500);
      }
      stop() {
        setTimeout(() => this.onend?.(), 50);
      }
      abort() {
        this.stop();
      }
    }
    Object.assign(window, { webkitSpeechRecognition: FakeRecognition, SpeechRecognition: FakeRecognition });
  });

type Parts = {
  /** The hold's part comes this long after it's asked for. */
  late?: number;
  /** This part answers 404, as one a deploy took away. */
  gone?: 'voiceWaves' | 'micHold';
  /** The page loaded itself for a missing part just now, so it won't again. */
  justLoaded?: boolean;
};

/** The session on screen, its box holding "Say now" with the caret between the two words. `by`: null, the host hears it. */
async function open(by: Browser | null, { late = 0, gone, justLoaded }: Parts) {
  await host.use({ speech: by ? null : { subscriptionId: host.groq, model: 'whisper-large-v3-turbo' }, cleanup: null });
  await http(host.ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text: '', device: 'test', client: 'test' } });
  const ctx = await (by ?? host.browser).newContext({ ...desktop, serviceWorkers: 'block', ...(by ? {} : { permissions: ['microphone'] }) });
  const page = await ctx.newPage();
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  if (by) await hears(page);
  let came = 0;
  let missed = 0;
  let documents = 0;
  await ctx.route((url) => url.pathname === '/', (route) => (route.request().resourceType() === 'document' && documents++, route.fallback()));
  await ctx.route('**/assets/micHold-*.js', async (route) => {
    await new Promise((r) => setTimeout(r, late));
    await route.fallback();
    came++;
  });
  if (gone) await ctx.route(`**/assets/${gone}-*.js`, (route) => (missed++, route.fulfill({ status: 404, body: 'Not found' })));
  await page.goto(`http://localhost:${host.ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await box(page).waitFor({ timeout: 20_000 });
  await page.locator('.gui .msg').first().waitFor({ timeout: 20_000 });
  await page.waitForTimeout(500);
  if (justLoaded) await page.evaluate(() => sessionStorage.setItem('ah.chunkReload', String(Date.now())));
  await box(page).fill('Say now');
  await box(page).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(3, 3));
  return { ctx, page, came: () => came, missed: () => missed, documents: () => documents };
}
const said = (page: Page) => until(async () => (await words(page)) === 'Say hello world now', 12_000, 'the words said, in the box');

for (const [name, engine, path] of ENGINES) {
  const off = skip || (engine && !path ? `no ${name}` : false);
  let by: Browser;
  const browser = async () => (by ??= engine ? (others.push(await engine.launch({ executablePath: path })), others.at(-1)!) : host.browser);

  test(`${name}: a click on the mic, then the mouse goes left: what you said stays, and Done keeps it`, { skip: off, timeout: 60_000 }, async () => {
    const { ctx, page, came } = await open(await browser(), { late: 150 });
    await page.getByRole('button', { name: 'Dictate' }).click();
    await said(page);
    assert.equal(came(), 1, "the hold's part came, after the click");
    const at = (await done(page).boundingBox())!;
    for (let x = at.x; x > at.x - 300; x -= 30) await page.mouse.move(x, at.y - 10);
    await page.waitForTimeout(300);
    assert.equal(await words(page), 'Say hello world now', 'the mouse only moved');
    assert.equal(await page.locator('.mic-hold').count(), 0, 'nothing says it is held');
    await done(page).click();
    await stopped(page);
    assert.equal(await words(page), 'Say hello world now');
    await ctx.close();
  });

  test(`${name}: held, the part late: it's still a hold, and letting go puts the words in`, { skip: off, timeout: 60_000 }, async () => {
    const { ctx, page } = await open(await browser(), { late: 600 });
    await page.getByRole('button', { name: 'Dictate' }).hover();
    await page.mouse.down();
    await until(async () => (await page.locator('.mic-hold').count()) === 1, 5000, 'held');
    await said(page);
    await page.mouse.up();
    await stopped(page);
    assert.equal(await words(page), 'Say hello world now');
    assert.equal(await page.locator('.mic-hold').count(), 0, 'the hints go');
    await ctx.close();
  });

  test(`${name}: the waves can't be had, the page just loaded for a missing part: Done stays in its place and keeps the words`, { skip: off, timeout: 60_000 }, async () => {
    const { ctx, page, missed } = await open(await browser(), { gone: 'voiceWaves', justLoaded: true });
    await page.getByRole('button', { name: 'Dictate' }).click();
    await said(page);
    assert.ok(missed() > 0, 'the part was asked for');
    const cancel = (await page.locator('.dictation-cancel').boundingBox())!;
    const at = (await done(page).boundingBox())!;
    assert.ok(at.x - (cancel.x + cancel.width) > 200, `Done is away from Cancel: ${Math.round(at.x - cancel.x - cancel.width)} px`);
    await done(page).click();
    await stopped(page);
    assert.equal(await words(page), 'Say hello world now');
    await ctx.close();
  });
}

test('heard by the host, the waves gone, the page just loaded: Done keeps the words', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, missed } = await open(null, { gone: 'voiceWaves', justLoaded: true });
  await page.getByRole('button', { name: 'Dictate' }).click();
  await page.waitForTimeout(4500);
  assert.ok(missed() > 0, 'the part was asked for');
  await done(page).click();
  await stopped(page);
  await until(async () => /^Say part \d+ of what you said now$/.test(await words(page)), 10_000, 'the words said, in the box');
  await ctx.close();
});

test("heard by the host, the hold's part gone: the page's own new load waits for the words, and they're there after it", { skip, timeout: 90_000 }, async () => {
  const { ctx, page, documents } = await open(null, { gone: 'micHold' });
  await page.getByRole('button', { name: 'Dictate' }).click();
  await page.waitForTimeout(4500);
  assert.equal(documents(), 1, 'not loaded while it listens');
  await done(page).click();
  await until(() => documents() === 2, 30_000, 'loaded once the words are in');
  await until(async () => /^Say part \d+ of what you said now$/.test(await words(page).catch(() => '')), 15_000, 'the words said, in the box');
  await ctx.close();
});
