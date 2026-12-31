// The other boxes you write in keep your words over a page that's gone, as the message box does
// (words-kept.test.ts; a review's comment is in words-stay.test.ts): New session, an answer typed in the
// Inbox, Send to…, the side chat. Real page → disposable host, fake agents. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, startBed } from '../fake-agents.ts';
import { state, tool } from '../hosts-bed.ts';
import { chrome } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
const shots = process.env.AH_KEPT_SHOTS;
let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
let uid: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-boxes-'));
  if (shots) mkdirSync(shots, { recursive: true });
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  ah = await startBed({}, { AH_DIST: dist });
  uid = (await launch(ah, 'claude', ah.project, 'Storage layer')).uid;
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

async function fresh(): Promise<BrowserContext> {
  for (const c of browser.contexts()) await c.close();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(() => { localStorage.setItem('ah.view', 'gui'); localStorage.setItem('ah.theme', 'light'); });
  return ctx;
}
/** Crashed tabs the browser may still hold for open: it lets go of one only once its core dump is written, seconds on a crowded machine. */
const crashed = new WeakMap<BrowserContext, Array<{ name: string; clientId: string }>>();
/** Waits until it has let go of them, however long that takes: a page's own time to bring their words back starts there. */
async function letGoOf(page: Page) {
  const tabs = crashed.get(page.context());
  if (!tabs) return;
  await until(() => page.evaluate(async (t) => !(await navigator.locks.query()).held!.some((l) => t.some((c) => c.name === l.name && c.clientId === l.clientId)), tabs), 40_000, 'the browser lets go of the crashed tab');
  crashed.delete(page.context());
}
async function visit(ctx: BrowserContext, hash = uid) {
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#${hash}`, { waitUntil: 'domcontentloaded' });
  await page.locator('main').waitFor({ timeout: 20_000 });
  await page.waitForTimeout(800);
  await letGoOf(page);
  return page;
}
async function gone(page: Page) {
  // The lock by which other pages know it's open (web/words.ts).
  const own = await page.evaluate(() => navigator.locks.request('whose', async () => {
    const held = (await navigator.locks.query()).held!;
    const me = held.find((l) => l.name === 'whose')!.clientId;
    return held.filter((l) => l.clientId === me && l.mode === 'exclusive' && l.name!.startsWith('ah-page-')).map((l) => ({ name: l.name!, clientId: l.clientId! }));
  }));
  assert.equal(own.length, 1, 'an open page holds its lock');
  crashed.set(page.context(), [...(crashed.get(page.context()) ?? []), ...own]);
  const cdp = await page.context().newCDPSession(page);
  await Promise.race([cdp.send('Page.crash').catch(() => {}), new Promise((r) => setTimeout(r, 400))]);
  await Promise.race([page.close().catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
}
const keptNone = (page: Page) => page.evaluate(() => !Object.keys(localStorage).some((k) => k.startsWith('ah.words.')));

test('New session: its words, its file and what was chosen are there again after the page is gone', { skip, timeout: 60_000 }, async () => {
  const ctx = await fresh();
  let page = await visit(ctx);
  const prompt = page.locator('#ns-prompt');
  await page.keyboard.press('Control+Shift+Enter');
  await prompt.waitFor();
  await page.locator('.ns-prompt input[type=file]').setInputFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('The plan.') });
  await page.locator('.new-session .composer-file:not(.uploading)').waitFor();
  await prompt.fill('Follow @plan.txt and split the ranking');
  await gone(page);
  page = await visit(ctx);
  await page.keyboard.press('Control+Shift+Enter');
  await page.locator('#ns-prompt').waitFor();
  // (A crashed window's words are free once the browser lets go of it, a moment after.)
  await until(async () => (await page.locator('#ns-prompt').inputValue()) === 'Follow @plan.txt and split the ranking', 8000, 'its words');
  assert.equal(await page.locator('.new-session .composer-file').count(), 1, 'its file, on the host already');
  if (shots) await page.locator('.new-session').screenshot({ path: join(shots, 'new-session.png') });
  await page.locator('#ns-prompt').fill('');
  await page.locator('.new-session .composer-file').hover();
  await page.locator('.new-session .composer-file-remove').click();
  await until(() => keptNone(page), 5000, 'emptied, nothing is kept');
});

test("an answer typed in the Inbox is there again after the page is gone, and nothing is answered by it", { skip, timeout: 60_000 }, async () => {
  const asked = await tool(ah, uid, 'ask_user', { question: 'What should the package be called?', timeoutMinutes: 240 });
  assert.equal(asked.error, false, asked.text);
  await until(async () => (await state(ah)).jobs.waiting.length === 1, 10_000, 'it waits');
  const ctx = await fresh();
  let page = await visit(ctx, '');
  const field = () => page.locator('.card-decision').getByRole('textbox');
  await field().fill('tide-queue');
  await gone(page);
  page = await visit(ctx, '');
  await until(async () => (await field().inputValue()) === 'tide-queue', 8000, 'the answer in its box');
  assert.equal((await state(ah)).jobs.waiting.length, 1, 'still yours to send');
  await field().press('Enter');
  await until(async () => (await state(ah)).jobs.waiting.length === 0, 10_000, 'answered');
  await until(() => keptNone(page), 5000, 'let go');
});

const box = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });
const beside = (page: Page) => page.locator('.other-words bdi').allInnerTexts();

test('Edit on a queued message: the words in the box go in a card over it, and Swap brings them back', { skip, timeout: 90_000 }, async () => {
  const busy = (await launch(ah, 'claude', ah.project, 'Tide table')).uid;
  assert.equal((await http(ah, 'POST', `/api/sessions/${busy}/send`, { body: { text: 'SLOW 60000' } })).status, 200);
  await until(async () => (await state(ah)).windows.find((w: any) => w.uid === busy)?.status === 'busy', 15_000, 'working');
  assert.equal((await http(ah, 'POST', `/api/sessions/${busy}/send`, { body: { text: 'one, queued' } })).status, 200);
  const page = await visit(await fresh(), busy);
  await box(page).fill('two, half written');
  await page.locator('button.queue-fold').click();
  await page.getByRole('button', { name: 'Change: one, queued', exact: true }).click();
  await until(async () => (await box(page).inputValue()) === 'one, queued', 8000, 'the queued one in the box');
  await until(async () => (await beside(page)).join() === 'two, half written', 5000, 'and yours over it');
  await page.locator('.other-words').getByRole('button', { name: 'Swap' }).click();
  await until(async () => (await box(page).inputValue()) === 'two, half written' && (await beside(page)).join() === 'one, queued', 5000, 'swapped');
});

test("a new session's first message that fails doesn't go over the next one you've begun there", { skip, timeout: 90_000 }, async () => {
  const ctx = await fresh();
  const page = await visit(ctx);
  let fail = () => {};
  const held = new Promise<void>((ok) => (fail = ok));
  await ctx.route('**/api/upload?**', async (r) => (await held, r.abort('connectionreset')));
  await page.keyboard.press('Control+Shift+Enter');
  await page.locator('#ns-prompt').waitFor();
  await page.locator('.ns-prompt input[type=file]').setInputFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('The plan.') });
  await page.locator('#ns-prompt').pressSequentially('the first message');
  const before = new Set((await state(ah)).windows.map((w: any) => w.uid));
  await page.locator('.new-session button.send-btn[type=submit]').click();
  const made: string = await until(async () => (await state(ah)).windows.find((w: any) => !before.has(w.uid))?.uid, 20_000, 'started');
  await until(async () => (await page.evaluate(() => location.hash)).includes(made), 10_000, 'its page');
  await box(page).fill('the second message');
  await page.waitForTimeout(1200);
  await page.evaluate((u) => void (location.hash = '#' + u), uid);
  await page.waitForTimeout(800);
  fail();
  await page.waitForTimeout(1500);
  await page.evaluate((u) => void (location.hash = '#' + u), made);
  await until(async () => (await box(page).inputValue()) === 'the second message', 8000, 'what you had begun');
  await until(async () => (await beside(page)).join().includes('the first message'), 5000, 'the first one over it');
  assert.equal((await http(ah, 'GET', `/api/sessions/${made}/draft`)).json().draft?.text, 'the second message');
});

test('Send to…: what you changed in it is there again after the page is gone', { skip, timeout: 90_000 }, async () => {
  await launch(ah, 'claude', ah.project, 'Search ranking');
  const ctx = await fresh();
  const openIt = async (page: Page) => {
    await page.keyboard.press('Control+Shift+P');
    await page.locator('dialog.switcher[open] input').fill('Send to…');
    await page.getByRole('option', { name: /Send to…/ }).first().click();
    await page.locator('dialog.send-to textarea').waitFor({ timeout: 15_000 });
  };
  let page = await visit(ctx);
  await openIt(page);
  await page.locator('dialog.send-to textarea').fill('Take the ranking from here, and keep the tests');
  await gone(page);
  page = await visit(ctx);
  await openIt(page);
  await until(async () => (await page.locator('dialog.send-to textarea').inputValue()) === 'Take the ranking from here, and keep the tests', 8000, 'what you changed');
  await page.locator('dialog.send-to').getByRole('button', { name: 'Cancel' }).click();
  await until(() => keptNone(page), 5000, 'put away, it goes');
});

test('Send to…, open before the page that wrote in it is gone: its words come into it', { skip, timeout: 90_000 }, async () => {
  await launch(ah, 'claude', ah.project, 'Search index');
  const ctx = await fresh();
  const openIt = async (page: Page) => {
    await page.keyboard.press('Control+Shift+P');
    await page.locator('dialog.switcher[open] input').fill('Send to…');
    await page.getByRole('option', { name: /Send to…/ }).first().click();
    await page.locator('dialog.send-to textarea').waitFor({ timeout: 15_000 });
  };
  const first = await visit(ctx);
  await openIt(first);
  await first.locator('dialog.send-to textarea').fill('Only the index, not the ranking');
  const page = await visit(ctx);
  await openIt(page);
  assert.notEqual(await page.locator('dialog.send-to textarea').inputValue(), 'Only the index, not the ranking', 'the open page has them');
  await gone(first);
  await until(async () => (await page.locator('dialog.send-to textarea').inputValue()) === 'Only the index, not the ranking', 8000, 'left by the page that is gone');
  await page.locator('dialog.send-to').getByRole('button', { name: 'Cancel' }).click();
  await until(() => keptNone(page), 5000, 'put away, it goes');
});

test('the side chat: words half-written, and a question the page closed over, are there again', { skip, timeout: 90_000 }, async () => {
  const ctx = await fresh();
  const subs = [{ id: 'model', name: 'Model', baseUrl: 'http://127.0.0.1:9', model: 'm', isDefault: true, hasKey: true }];
  await ctx.route('**/api/subscriptions', (r) => (r.request().method() === 'GET' ? r.fulfill({ json: subs }) : r.continue()));
  await ctx.route(/\/chat$/, (r) => (r.request().method() === 'POST' ? undefined /* never answered */ : r.continue()));
  const openIt = async (page: Page) => {
    await page.keyboard.press('Control+Shift+P');
    await page.locator('dialog.switcher[open] input').fill('Side chat');
    await page.getByRole('option', { name: /side chat/i }).first().click();
    await page.locator('.sidechat textarea').waitFor({ timeout: 15_000 });
  };
  let page = await visit(ctx);
  await openIt(page);
  const field = () => page.locator('.sidechat textarea');
  await field().fill('Does the index cover the date?');
  await field().press('Enter');
  await page.locator('.sidechat-msg', { hasText: 'Does the index cover the date?' }).waitFor();
  await field().fill('And what about');
  await gone(page);
  page = await visit(ctx);
  if (!(await field().isVisible())) await openIt(page);
  await until(async () => (await field().inputValue()) === 'And what about', 8000, 'half-written');
  await page.locator('.sidechat-msg', { hasText: 'Does the index cover the date?' }).waitFor();
  await page.locator('.sidechat').getByText('The page closed before it was answered.').waitFor();
  await page.locator('.sidechat').getByRole('button', { name: 'Retry' }).waitFor();
});
