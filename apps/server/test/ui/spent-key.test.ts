// A key that just did something doesn't stop the agent as well (web/spentKey.ts): the second press of the Return
// that sent, or of the Escape that closed a menu, lands in the empty box, where it means stop. A deliberate one,
// a moment later, still does. Real page → disposable host → a stand-in agent at work → Chromium.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, startBed, windows } from '../fake-agents.ts';
import { SPENT_MS } from '../../web/spentKey.ts';
import { chrome } from './reviewHost.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
let ctx: BrowserContext;
let page: Page;
/** What the page asked of the host that ends a turn. */
const stops: string[] = [];

const box = () => page.getByRole('textbox', { name: 'Message', exact: true });
const queued = () => page.locator('.queue-words');

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-spent-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  ah = await startBed({}, { AH_DIST: dist });
  browser = await chromium.launch({ executablePath: chrome });
  ctx = await browser.newContext({ viewport: { width: 1280, height: 850 } });
  page = await ctx.newPage();
  page.on('request', (r) => {
    const end = /\/(interrupt|send-now)$/.exec(new URL(r.url()).pathname);
    if (end) stops.push(end[1]);
  });
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
});
after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** A session of its own on the page, its agent at work for as long as the test takes, the keyboard in its empty box. */
async function atWork(label: string) {
  const { uid } = await launch(ah, 'claude', ah.project, label);
  assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'SLOW 600000 sort the notes' } })).status, 200);
  await until(async () => (await windows(ah)).find((w) => w.uid === uid)?.status === 'busy', 15_000, 'the agent at work');
  await page.goto(`http://localhost:${ah.port}/#${uid}`);
  await page.locator('.composer.thinking').waitFor();
  await box().click();
  stops.length = 0;
}

/** Past any key's moment, and with time for a request to be seen. */
const pause = () => page.waitForTimeout(SPENT_MS + 300);

test('Return held as it queues a message leaves it in the queue, and the agent at work', { skip, timeout: 60_000 }, async () => {
  await atWork('Orbit headings');
  await page.keyboard.type('And the headings');
  await pause();
  await page.keyboard.down('Enter');
  await queued().waitFor();
  // Down again without having come up: a repeat, as from a key held on.
  for (let i = 0; i < 5; i++) {
    await page.keyboard.down('Enter');
    await page.waitForTimeout(40);
  }
  await page.keyboard.up('Enter');
  await pause();
  assert.deepEqual(stops, []);
  assert.equal(await queued().count(), 1);
});

// Each opened by its shortcut, from the box: the keyboard comes back there as it closes.
for (const [what, open, shown] of [
  ['the session’s menu', () => page.keyboard.press('Control+Alt+Period'), () => page.getByRole('menu')],
  ['the switcher', () => page.keyboard.press('Control+Shift+P'), () => page.locator('dialog.switcher[open]:not([data-leaving])')],
] as [string, () => Promise<unknown>, () => Locator][]) {
  test(`the second Escape, after one that closed ${what}, stops nothing`, { skip, timeout: 60_000 }, async () => {
    await atWork(`Orbit ${what}`);
    for (const apart of [200, 400]) {
      await box().click();
      await open();
      await shown().first().waitFor();
      await pause();
      await page.keyboard.press('Escape');
      await page.waitForTimeout(apart);
      await page.keyboard.press('Escape');
      await pause();
      assert.equal(await shown().count(), 0, 'the first closed it');
      assert.deepEqual(stops, [], `${apart} ms apart`);
    }
  });
}

test('a deliberate Escape stops the agent, once however fast it’s pressed again', { skip, timeout: 60_000 }, async () => {
  await atWork('Orbit stop');
  await pause();
  await page.keyboard.press('Escape');
  await until(() => stops.length > 0, 5000, 'the stop');
  await page.keyboard.press('Escape');
  await pause();
  assert.deepEqual(stops, ['interrupt'], 'pressed twice, it stops once');
});
