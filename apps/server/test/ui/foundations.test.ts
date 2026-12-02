// The web's design-system foundations in the real page (web parity, stack 3): what a finger,
// a keyboard and a screen reader get from the shared pieces (gesture.ts, motion.ts, and the
// components built on them), on a phone and a desktop viewport.
//
// Real page → disposable host (tmux shells only, no agent) → Chromium. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright-core';
import { cleanup, startAh, type Ah } from '../helpers.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';

let ah: Ah;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-fdn-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({ auth: { mode: 'off' } });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  ah.tmux('new-session', '-d', '-s', 'fdn', '-n', 'alpha');
  ah.tmux('new-window', '-t', 'fdn', '-n', 'bravo');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** A page that records every script and console error, to be asserted empty. */
async function open(ctx: BrowserContext, hash = ''): Promise<{ page: Page; errors: string[] }> {
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  await page.goto(`http://localhost:${ah.port}/${hash}`, { waitUntil: 'networkidle' });
  return { page, errors };
}

const phone = () => browser.newContext({ ...devices['iPhone 15 Pro'] });

/**
 * A finger along `path`, a frame apart unless a point says how long it took to get there
 * (`ms`): real touches through CDP, at real speed, each stamped with the time it says, so
 * what reads the finger's speed (from the events' own timeStamp) sees exactly that speed,
 * however busy the machine running the test is.
 */
async function finger(page: Page, cdp: CDPSession, path: Array<{ x: number; y: number; ms?: number }>) {
  const at = (p: { x: number; y: number }) => [{ x: p.x, y: p.y, id: 1 }];
  let t = await page.evaluate(() => (performance.timeOrigin + performance.now()) / 1000);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(path[0]), timestamp: t });
  for (const p of path.slice(1)) {
    await page.waitForTimeout(p.ms ?? 16);
    t += (p.ms ?? 16) / 1000;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(p), timestamp: t });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [], timestamp: t + 0.008 });
}

/** `n` points from `a` to `b`, each `ms` after the last. */
const line = (a: { x: number; y: number }, b: { x: number; y: number }, n: number, ms = 16) =>
  Array.from({ length: n }, (_, i) => ({ x: a.x + ((b.x - a.x) * (i + 1)) / n, y: a.y + ((b.y - a.y) * (i + 1)) / n, ms }));

/** Wait out every animation on the page that ends (a settle, a sheet's rise; not a spinner, not one scroll drives). */
const still = (page: Page) =>
  page.waitForFunction(
    () => !document.getAnimations().some((a) => a.playState === 'running' && a.timeline === document.timeline && Number(a.effect?.getComputedTiming().endTime) !== Infinity),
    null,
    { timeout: 5000 },
  );

test("phone: a quick flick opens a row's actions, and a flick back shuts them, wherever it's let go", { skip, timeout: 60_000 }, async () => {
  const ctx = await phone();
  const { page, errors } = await open(ctx);
  const row = page.locator('.swipe', { hasText: 'alpha' }).first();
  await row.waitFor();
  const cdp = await ctx.newCDPSession(page);
  const box = (await row.boundingBox())!;
  const y = box.y + box.height / 2;
  const from = { x: box.x + box.width - 40, y };

  // A short flick: well short of half the actions, but thrown.
  await finger(page, cdp, [from, ...line(from, { x: from.x - 50, y }, 3)]);
  await still(page);
  assert.equal(await row.evaluate((el) => el.classList.contains('open')), true, 'a flick opens the actions');

  // Shut it, then drag it open slowly past half, and flick back a little.
  await page.locator('h1.page-title').tap();
  await page.waitForFunction((el) => !el.classList.contains('open'), await row.elementHandle());
  await still(page);
  const slow = line(from, { x: from.x - 130, y }, 13, 40);
  const back = line(slow.at(-1)!, { x: from.x - 95, y }, 3);
  await finger(page, cdp, [from, ...slow, ...back]);
  await still(page);
  assert.equal(await row.evaluate((el) => el.classList.contains('open')), false, 'flicked back past half: it shuts');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a sheet dragged down past a quarter and flicked back up stays up; a flick down from near the top puts it away', { skip, timeout: 60_000 }, async () => {
  const ctx = await phone();
  const { page, errors } = await open(ctx);
  const cdp = await ctx.newCDPSession(page);
  await page.getByRole('button', { name: 'Commands' }).tap();
  const sheet = page.locator('dialog.palette-tree');
  const bar = sheet.locator('.sheet-bar');
  await bar.waitFor();
  await still(page);
  const b = (await bar.boundingBox())!;
  const top = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  const height = (await sheet.boundingBox())!.height;

  // Slowly down a third of the way, then a flick back up.
  const down = line(top, { x: top.x, y: top.y + height / 3 }, 12, 40);
  await finger(page, cdp, [top, ...down, ...line(down.at(-1)!, { x: top.x, y: top.y + height / 3 - 40 }, 3)]);
  await still(page);
  assert.equal(await sheet.isVisible(), true, 'flicked back up: it stays');
  assert.equal(await sheet.evaluate((el) => (el as HTMLElement).style.transform), '', 'and settles all the way back');

  // A short flick down, not far at all: it goes.
  await finger(page, cdp, [top, ...line(top, { x: top.x, y: top.y + 60 }, 3)]);
  await sheet.waitFor({ state: 'detached', timeout: 5000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});
