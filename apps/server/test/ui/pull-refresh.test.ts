// Pull to refresh on a phone's lists (NAV-12), as the app's: a finger pulled down from the top
// of the Inbox, Review or Notes shows a spinner that turns with the pull, and past its point,
// let go, the list is asked of the host again; short of it, or on a list that isn't at its top,
// nothing is. (The other half of NAV-12, a banner over what was last shown when the host can't
// be reached, is #398's "Can't reach" pill: pwa.test.ts.) Stand-in agents (test/fake-agents.ts).
// AH_UI_SHOTS=<dir> saves screenshots mid-pull.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type Page } from 'playwright-core';
import { cleanup, until } from '../helpers.ts';
import { launch, startBed } from '../fake-agents.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = process.env.AH_UI_SHOTS;

let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-ui-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  ah = await startBed({}, { AH_DIST: dist });
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  // Enough rows that the Inbox scrolls.
  for (let i = 0; i < 9; i++) await launch(ah, i % 2 ? 'codex' : 'claude', ah.project, `Session ${i + 1}`);
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

/** A finger down at `x, y`, along by `dy`, and (with `during`, after it) up. */
async function pull(page: Page, x: number, y: number, dy: number, during?: () => Promise<void>) {
  const cdp = await page.context().newCDPSession(page);
  const at = (yy: number) => [{ x, y: yy, id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(y) });
  for (let i = 1; i <= 12; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(y + (dy * i) / 12) });
    await page.waitForTimeout(16);
  }
  if (during) await during();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

for (const theme of ['light', 'dark'] as const) {
  test(`phone (${theme}): the Inbox, Review and Notes refresh when pulled down from their top`, { skip, timeout: 120_000 }, async () => {
    const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'] });
    await ctx.addInitScript((t) => localStorage.setItem('ah.theme', t), theme);
    const asked: string[] = [];
    await ctx.route(/\/api\/(state|review\/stacks|notes)(\?|$)/, (r) => (asked.push(new URL(r.request().url()).pathname), r.continue()));
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
    await page.locator('.rows .row', { hasText: 'Session 9' }).waitFor();
    await page.waitForTimeout(800);
    const { width } = page.viewportSize()!;
    const list = await page.locator('main.main .page').first().boundingBox();
    const y = list!.y + 200;

    // Short of the point: nothing.
    asked.length = 0;
    await pull(page, width / 2, y, 40);
    await page.waitForTimeout(800);
    assert.deepEqual(asked.filter((p) => p === '/api/state'), [], 'a short pull asks nothing');

    // Past it: the spinner while the finger is down, the host asked once it lifts.
    await pull(page, width / 2, y, 220, async () => {
      const spinner = page.locator('.pull-refresh');
      assert.equal(await spinner.count(), 1, 'a spinner turns with the pull');
      // The row under the finger lets go of its pressed look once the pull starts, as a table cell does.
      assert.equal(await page.locator('main.main .page[data-pulling]').count(), 1, 'the list says it is being pulled');
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `pull-inbox-390-${theme}.png`) });
    });
    await until(async () => asked.includes('/api/state'), 5000, 'the Inbox asked of the host again');
    await page.locator('.pull-refresh').waitFor({ state: 'detached', timeout: 5000 });

    // Scrolled down, a pull scrolls the list back up and refreshes nothing.
    await page.locator('main.main .page').first().evaluate((el) => (el.scrollTop = 200));
    asked.length = 0;
    await pull(page, width / 2, y, 150);
    await page.waitForTimeout(800);
    assert.equal(asked.includes('/api/state'), false, 'not from the middle of the list');

    // Review's list and Notes, the same.
    for (const [hash, path] of [['review', '/api/review/stacks'], ['notes', '/api/notes']] as const) {
      await page.evaluate((h) => (location.hash = h), hash);
      await page.locator('main.main h1.page-title', { hasText: hash === 'review' ? 'Review' : 'Notes' }).waitFor();
      await page.waitForTimeout(800);
      asked.length = 0;
      const top = (await page.locator('main.main .page').first().boundingBox())!.y + 160;
      await pull(page, width / 2, top, 220);
      await until(async () => asked.includes(path), 5000, `${hash} asked of the host again`);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}
