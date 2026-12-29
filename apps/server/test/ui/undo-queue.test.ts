// Real page → disposable host → an agent at work: a queued message taken out can be put back for
// six seconds, where it stood, from every place that removes one (web/ask.tsx, removeQueued).
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Locator, type Page } from 'playwright-core';
import { cleanup, http, until, sleep } from '../helpers.ts';
import { launch, startBed, windows } from '../fake-agents.ts';
import { asOlderHost } from './olderHost.ts';
import { chrome, shotsDir } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';
import { SETTLE_MS } from '../../web/askGuard.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_UNDO_SHOTS');
const WIDE = { viewport: { width: 1280, height: 860 } };
let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
let uid: string;

type Queued = { id: string; text: string };
const queue = async () => (await http(ah, 'GET', `/api/sessions/${uid}/queue`)).json() as Queued[];
const texts = async () => (await queue()).map((q) => q.text);
const THREE = ['Run the tests', 'Update the notes', 'Open the pull request'];

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-undo-queue-'));
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  ah = await startBed({}, { AH_DIST: dist });
  ({ uid } = await launch(ah, 'claude', ah.project, 'Harbour lights'));
  // Its turn outlasts the file, and prints: one silent for 30 s reads as over, and the first in the queue goes in.
  assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'SLOW 600000 LOUD a long one' } })).status, 200);
  await until(async () => (await windows(ah)).find((w) => w.uid === uid)?.status === 'busy', 20_000, 'working');
  await sleep(1000);
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

beforeEach(async () => {
  if (skip) return;
  await http(ah, 'DELETE', `/api/sessions/${uid}/queue`);
  for (const text of THREE) assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } })).json().outcome, 'queued');
});

async function open(options: BrowserContextOptions, view: 'gui' | 'terminal', prepare?: (page: Page) => Promise<void>) {
  const ctx = await browser.newContext(options);
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript((view) => {
    localStorage.setItem('ah.view', view);
    localStorage.setItem('ah.panel', view === 'terminal' ? 'queue' : '');
  }, view);
  await prepare?.(page);
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await page.locator('.queue-panel, .composer').first().waitFor();
  const close = async () => {
    assert.deepEqual(errors, []);
    await ctx.close();
  };
  return { page, close };
}

const toast = (page: Page) => page.locator('.toast');

/** The message leaves the queue just before the press gets there. */
const takenFirst = (page: Page) => page.route('**/api/sessions/*/queue/*', async (route) => {
  if (route.request().method() === 'DELETE') await http(ah, 'DELETE', new URL(route.request().url()).pathname);
  await route.continue();
});
const TAKEN = 'It had already left the queue, so the agent may have it';

/**
 * Until it has stood in one place, with nothing over it, for as long as a pointer's press needs there (still.ts). Counted from then, not from when
 * the list opened: the notice may lie over the rows as they come, and steps aside a moment later.
 */
const bare = (on: Locator) => on.evaluate((el, ms) => new Promise<void>((done, fail) => {
  const began = performance.now();
  let since = began, was = '';
  const look = () => {
    const now = performance.now(), r = el.getBoundingClientRect(), at = `${Math.round(r.x)} ${Math.round(r.y)}`;
    if (at !== was || !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))) since = now;
    was = at;
    if (now - since >= ms) done();
    else if (now - began > 10_000) fail(new Error('something kept moving it, or lying over it'));
    else requestAnimationFrame(look);
  };
  look();
}), SETTLE_MS + 100);

for (const [name, options] of [['desktop', WIDE], ['phone', devices['iPhone 13']]] as [string, BrowserContextOptions][]) {
  test(`${name}, what waits, in the box: taken out, back where it stood by Undo, and changing one takes only what still waits`, { skip, timeout: 60_000 }, async () => {
    const { page, close } = await open(options, 'gui');
    const was = await queue();
    const rows = page.locator('.queue-rows .queue-row');
    const words = () => rows.locator('.queue-text').allInnerTexts();
    const unfold = async () => (await page.locator('.queue-fold[aria-expanded=false]').click(), rows.first().waitFor());
    await unfold();
    await until(async () => (await rows.count()) === 3, 5_000, 'three rows');
    const row = rows.filter({ hasText: THREE[1] });
    const trash = row.getByRole('button', { name: 'Remove' });
    await (options.hasTouch ? trash.tap() : trash.click());
    const notice = toast(page).filter({ hasText: 'Message removed' });
    await notice.waitFor();
    await row.waitFor({ state: 'detached' });
    assert.deepEqual(await texts(), [THREE[0], THREE[2]], 'out on the host at once');
    await notice.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    if (shots) await page.screenshot({ path: join(shots, `queue-${name}.png`) });
    // A finger leaves nothing lit: the row that moved up under it isn't hovered.
    if (options.hasTouch) {
      assert.equal(new Set(await rows.evaluateAll((els) => els.map((el) => getComputedStyle(el).backgroundColor))).size, 1, 'the rows are one colour');
      assert.deepEqual(await rows.evaluateAll((els) => els.flatMap((el) => [...el.querySelectorAll('button')]).map((el) => getComputedStyle(el).backgroundColor).filter((c) => c !== 'rgba(0, 0, 0, 0)')), []);
    }
    // The notice is clear of what's still in the list, and of the box.
    const a = (await notice.boundingBox())!;
    for (const what of ['.queue-rows', '.composer']) {
      const b = (await page.locator(what).boundingBox())!;
      assert.ok(a.y + a.height <= b.y || a.y >= b.y + b.height || a.x >= b.x + b.width, `the notice ${JSON.stringify(a)} lies on ${what} ${JSON.stringify(b)}`);
    }
    await notice.getByRole('button', { name: 'Undo' }).click();
    await until(async () => (await rows.count()) === 3, 5_000, 'back in the list, which stays open');
    assert.deepEqual(await words(), THREE);
    assert.deepEqual(await queue(), was, 'the same message, its id and its place');
    await takenFirst(page);
    const change = row.getByRole('button', { name: /^Change/ });
    await bare(change);
    await change.click();
    await toast(page).filter({ hasText: TAKEN }).waitFor();
    assert.equal(await page.getByRole('textbox', { name: 'Message', exact: true }).inputValue(), '', 'not in the box too: it would go twice');
    await unfold();
    const remove = rows.filter({ hasText: THREE[2] }).getByRole('button', { name: 'Remove' });
    await bare(remove);
    await remove.click();
    await until(async () => (await rows.count()) === 1, 5_000, 'one left');
    assert.equal(await toast(page).getByRole('button', { name: 'Undo' }).count(), 0);
    await close();
  });
}

/** The side panel beside the terminal (in Chat it holds the tray), and the button that takes its second message out. */
async function inPanel(page: Page) {
  const items = page.locator('.queue-panel .queue-items > li');
  await until(async () => (await items.count()) === 3, 10_000, 'three in the panel');
  return { items, cancel: items.nth(1).getByRole('button', { name: 'Cancel message' }) };
}

test('the panel: taken out, and back where it stood by Undo', { skip, timeout: 60_000 }, async () => {
  const { page, close } = await open(WIDE, 'terminal');
  const was = await queue();
  const { items, cancel } = await inPanel(page);
  await cancel.click();
  await toast(page).filter({ hasText: 'Message removed' }).waitFor();
  assert.deepEqual(await texts(), [THREE[0], THREE[2]], 'out on the host at once');
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await until(async () => (await items.count()) === 3, 5_000, 'back in the panel');
  assert.deepEqual(await queue(), was, 'the same message, its id and its place');
  assert.match(await items.nth(1).innerText(), /Update the notes/);
  await close();
});

/** The command menu's `what` for the second message. */
async function inMenu(page: Page, what: 'Cancel' | 'Edit') {
  await page.keyboard.press('Control+Shift+p');
  await page.locator('dialog.palette-tree[open] input').fill(`notes ${what}`);
  await page.locator('dialog.palette-tree [role="option"]', { hasText: what }).filter({ hasText: /notes/i }).first().click();
}

test('the menu: Cancel can be undone, and Edit takes only what still waits', { skip, timeout: 60_000 }, async () => {
  const { page, close } = await open(WIDE, 'gui');
  const was = await queue();
  await inMenu(page, 'Cancel');
  await toast(page).filter({ hasText: 'Message removed' }).getByRole('button', { name: 'Undo' }).click();
  await until(async () => (await texts()).length === 3, 5_000, 'back');
  assert.deepEqual(await queue(), was);
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await takenFirst(page);
  await inMenu(page, 'Edit');
  await toast(page).filter({ hasText: TAKEN }).waitFor();
  assert.doesNotMatch(await box.inputValue(), /Update the notes/, 'not in the box too: it would go twice');
  await page.unroute('**/api/sessions/*/queue/*');
  await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: THREE[1] } });
  await inMenu(page, 'Edit');
  await until(async () => /Update the notes/.test(await box.inputValue()), 5_000, 'one that waits goes to the box');
  assert.deepEqual(await texts(), [THREE[0], THREE[2]]);
  await close();
});

test('the agent took it first: the page says so, and offers no Undo', { skip, timeout: 60_000 }, async () => {
  const { page, close } = await open(WIDE, 'terminal');
  await takenFirst(page);
  const { cancel } = await inPanel(page);
  await cancel.click();
  await toast(page).filter({ hasText: TAKEN }).waitFor();
  assert.equal(await toast(page).getByRole('button', { name: 'Undo' }).count(), 0);
  await close();
});

for (const [who, prepare] of [
  ['an older host', (page: Page) => asOlderHost(page, 'undoDelete')],
  // The host passes it on, and the session's own machine is older: its answer has no `removed`.
  ["a session's older machine", (page: Page) => page.route('**/api/sessions/*/queue/*', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ok: true } });
  })],
] as const) {
  test(`${who}: taken out as ever, and nothing offers Undo`, { skip, timeout: 60_000 }, async () => {
    const { page, close } = await open(WIDE, 'terminal', prepare as (page: Page) => Promise<void>);
    const { items, cancel } = await inPanel(page);
    await cancel.click();
    await until(async () => (await items.count()) === 2, 5_000, 'out of the panel');
    await sleep(400);
    assert.equal(await toast(page).count(), 0);
    assert.deepEqual(await texts(), [THREE[0], THREE[2]]);
    await close();
  });
}
