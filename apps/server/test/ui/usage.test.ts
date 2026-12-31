// Usage in the real page: tiles that say an estimate is an estimate, a chart of
// tokens per day with a hover readout and a table view, the provider's limit
// windows. Light and dark. AH_UI_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type Page } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, say, startBed } from '../fake-agents.ts';
import { openLevel } from './menus.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = process.env.AH_UI_SHOTS;

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'), null, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(SHOTS, name), fullPage: true });
}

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
  ah = await startBed({ usage: { billing: { anthropic: 'subscription' } } }, { AH_DIST: dist, AH_USAGE: '0' });
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

test('desktop: Usage shows estimates as estimates, a chart with a readout and a table, and limit windows', { skip, timeout: 120_000 }, async () => {
  const c = await launch(ah, 'claude', ah.project, 'Metered');
  await say(ah, c.uid, 'first');
  const x = await launch(ah, 'codex', ah.project, 'Codex');
  await say(ah, x.uid, 'one');
  const resets_at = new Date(Date.now() + 86400_000).toISOString();
  const limits = [
    { kind: 'weekly_all', percent: 81, resets_at },
    { kind: 'weekly_scoped', scope: { model: { display_name: 'Fable' } }, percent: 0, resets_at },
  ];
  writeFileSync(join(ah.dir, 'claude', '.claude.json'), JSON.stringify({ cachedUsageUtilization: { fetchedAtMs: Date.now(), utilization: { limits } } }));
  await http(ah, 'POST', '/api/usage/refresh');
  for (const theme of ['light', 'dark'] as const) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: theme });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    await page.addInitScript((t) => localStorage.setItem('ah.theme', t), theme);
    await page.goto(`http://localhost:${ah.port}/#usage`, { waitUntil: 'networkidle' });
    // An estimate says so on its number, and what it's based on once, at the foot of the page.
    await page.locator('.stat-tile', { hasText: 'Estimated cost' }).waitFor();
    assert.match(await page.locator('.usage-basis').innerText(), /estimates at list price, not your bill: your plan bills differently/);
    assert.equal((await page.locator('.usage-page').innerText()).match(/estimate/gi)?.length, 2);
    await page.locator('.usage-chart .mark').first().hover();
    assert.match(await page.locator('.usage-tip').innerText(), /tokens · in/);
    // Each limit: how long its window is, how much is used, and a bar of it.
    const limit = page.locator('.usage-limits li').first();
    assert.match(await limit.innerText(), /^Codex, (5 hours\n12|7 days\n40)% used/);
    const shared = page.locator('.usage-limits li', { hasText: 'Weekly (all models)' });
    assert.match(await shared.innerText(), /81% used[\s\S]*Near limit · Resets .* · Reported /);
    const fable = page.locator('.usage-limits li', { hasText: 'Weekly (Fable)' });
    assert.match(await fable.innerText(), /0% used/);
    assert.equal(await fable.getByRole('meter').getAttribute('aria-valuenow'), '0');
    assert.equal(await limit.getAttribute('title'), 'Reported by the provider');
    const [bar, row] = [await limit.getByRole('meter').boundingBox(), await limit.boundingBox()];
    assert.ok(bar!.width >= row!.width - 1, 'the bar has the row');
    await shot(page, `usage-${theme}.png`);
    if (theme === 'light') {
      await page.getByRole('button', { name: 'Show table' }).click();
      assert.ok((await page.locator('.usage-table').count()) >= 2);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

/** Nothing on the page is wider than the screen: no sideways scroll, nothing cut at its edge. */
async function fits(page: Page) {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const over = [...document.querySelectorAll<HTMLElement>('.usage-page *')].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.right > vw + 1 && !el.closest('.usage-chart svg');
    });
    return { scroll: document.scrollingElement!.scrollWidth <= vw + 1, over: over.slice(0, 3).map((el) => `${el.tagName}.${el.className}`) };
  });
}

for (const width of [320, 390]) {
  test(`phone ${width}: Usage fits the screen: tiles, the chart, limits and By model stacked as cards`, { skip, timeout: 60_000 }, async () => {
    const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(`http://localhost:${ah.port}/#usage`, { waitUntil: 'networkidle' });
    await page.locator('.usage-table').first().waitFor();
    await page.locator('.usage-limits li').first().waitFor();
    assert.deepEqual(await fits(page), { scroll: true, over: [] });
    // A model's numbers, each with its name, a card per model.
    const card = page.locator('.usage-table tbody tr').first();
    assert.deepEqual(
      await card.locator('td').evaluateAll((tds) => tds.map((td) => getComputedStyle(td, '::before').content)),
      ['none', '"In"', '"Out"', '"Cache reads"', '"Sessions"', '"Cost"'],
    );
    await shot(page, `usage-phone-${width}.png`);
    await ctx.close();
  });
}

test('desktop: the chart steps day by day from the keyboard, the readout saying each; By provider; Read again; Export shares a file; a conversation has its own usage', { skip, timeout: 120_000 }, async () => {
  // Something used today by the host's days (UTC): what the first test sent may be yesterday's by now.
  const { windows } = (await http(ah, 'GET', '/api/state')).json();
  await say(ah, windows.find((w: { name: string }) => w.name === 'Metered').uid, 'today');
  await http(ah, 'POST', '/api/usage/refresh');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  // A browser with a share sheet: what it was handed is kept.
  await ctx.addInitScript(() => {
    const w = window as unknown as { shared: Array<{ name: string; type: string; size: number }> };
    w.shared = [];
    Object.defineProperty(navigator, 'canShare', { value: (d: { files?: File[] }) => !!d.files?.length, configurable: true });
    Object.defineProperty(navigator, 'share', { value: async (d: { files: File[] }) => void w.shared.push(...d.files.map((f) => ({ name: f.name, type: f.type, size: f.size }))), configurable: true });
  });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/#usage`, { waitUntil: 'networkidle' });

  // The keyboard: the chart takes focus, the arrows step a day, End goes to today.
  const chart = page.getByRole('slider', { name: /Tokens per day/ });
  await chart.focus();
  await page.keyboard.press('End');
  const today = await page.evaluate(() => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date()));
  await page.locator('.usage-tip', { hasText: `${today}:` }).waitFor();
  assert.match(await page.locator('.usage-tip').innerText(), /tokens · in/);
  await page.keyboard.press('ArrowLeft');
  assert.doesNotMatch(await page.locator('.usage-tip').innerText(), new RegExp(today));
  await page.keyboard.press('ArrowRight');
  await page.locator('.usage-tip', { hasText: `${today}:` }).waitFor();
  assert.equal(await chart.getAttribute('aria-valuetext'), await page.locator('.usage-tip').innerText());

  // By provider: the same table, by who serves the models.
  await page.getByRole('radio', { name: 'By provider' }).click();
  await page.locator('.usage-table td', { hasText: 'anthropic' }).first().waitFor();
  await shot(page, 'usage-provider.png');

  // Read again: the host reads the transcripts afresh, and says what it read.
  const refreshed = page.waitForRequest((r) => r.url().endsWith('/api/usage/refresh') && r.method() === 'POST');
  await page.getByRole('button', { name: 'Read again' }).click();
  await refreshed;
  await page.locator('.toast', { hasText: /Read \d+ transcripts?/ }).waitFor();

  // Export: a file to the device's share sheet.
  await page.getByRole('button', { name: 'Share CSV' }).click();
  await until(() => page.evaluate(() => (window as unknown as { shared: unknown[] }).shared.length === 1), 5000, 'shared');
  const [file] = await page.evaluate(() => (window as unknown as { shared: Array<{ name: string; type: string; size: number }> }).shared);
  assert.match(file.name, /^ah-usage-.*\.csv$/);
  assert.ok(file.size > 0);

  // A conversation's own usage, from Busiest conversations: by model, with Open.
  await page.locator('.usage-section', { hasText: 'Busiest conversations' }).getByRole('button', { name: /Metered/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Usage of Metered' });
  await sheet.locator('.session-usage-model').first().waitFor();
  assert.match(await sheet.innerText(), /in .* · out .* · cache reads .* · \d+ messages?/);
  await shot(page, 'usage-session.png');
  await sheet.getByRole('button', { name: 'Open session' }).click();
  await page.locator('.term, .gui').first().waitFor();

  // And from the session's own menu.
  await page.getByRole('button', { name: 'More' }).first().click();
  await openLevel(page, 'More');
  await page.getByRole('menuitem', { name: 'Usage…' }).click();
  await page.getByRole('dialog', { name: 'Usage of Metered' }).locator('.session-usage-model').first().waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a finger drawn across the chart reads each day it passes', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#usage`, { waitUntil: 'networkidle' });
  const svg = page.locator('.usage-chart svg');
  await svg.waitFor();
  // Scrolled to, clear of the tab bar.
  await svg.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  // Where the chart is once the page has stopped moving it: measured mid-layout, its right edge
  // falls days short of today.
  let b = (await svg.boundingBox())!;
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(50);
    const now = (await svg.boundingBox())!;
    if (JSON.stringify(now) === JSON.stringify(b)) break;
    b = now;
  }
  const cdp = await ctx.newCDPSession(page);
  const y = b.y + b.height / 2;
  // What the tip reads once it has drawn what the finger did: a touch is drawn a frame or more
  // later, on a busy machine more. A tip that never gets there still fails, with what it read.
  const tip = async (shows: RegExp, what: string) => {
    await page.locator('.usage-tip', { hasText: shows }).waitFor({ timeout: 5000 }).catch(() => {});
    assert.match(await page.locator('.usage-tip').innerText(), shows, what);
  };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + 4, y, id: 1 }] });
  await tip(/^[A-Z][a-z]{2} \d{1,2}: /, 'a day under the finger as it lands');
  for (let i = 1; i <= 10; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: b.x + 4 + ((b.width - 8) * i) / 10, y, id: 1 }] });
    await page.waitForTimeout(16);
  }
  await tip(new RegExp(`^${new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date())}: `), 'today at the right edge');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await ctx.close();
});

test('phone: a conversation\'s usage is a sheet over the page', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#usage`, { waitUntil: 'networkidle' });
  await page.locator('.usage-section', { hasText: 'Busiest conversations' }).getByRole('button', { name: /Metered/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Usage of Metered' });
  await sheet.locator('.session-usage-model').first().waitFor();
  const b = (await sheet.boundingBox())!;
  assert.ok(b.x >= 0 && b.x + b.width <= 391, 'on the screen');
  await shot(page, 'usage-session-phone.png');
  await sheet.getByRole('button', { name: 'Close' }).click();
  await sheet.waitFor({ state: 'detached' });
  await ctx.close();
});

test('days with nothing used have no number up their chart, and it says nothing was recorded', { skip, timeout: 60_000 }, async () => {
  const page = await browser.newPage();
  await page.route(/\/api\/usage\?/, async (route) => {
    const answer = await route.fetch();
    await route.fulfill({ response: answer, json: { ...(await answer.json()), rows: [] } });
  });
  await page.goto(`http://localhost:${ah.port}/#usage`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('slider', { name: /Tokens per day, last \d+ days; nothing recorded/ }).waitFor();
  assert.equal(await page.locator('.usage-top').count(), 0);
  await shot(page, 'usage-nothing.png');
  await page.unrouteAll({ behavior: 'wait' });
  await page.close();
});

test('a usage read that failed says so with Try again, never that nothing was used', { skip, timeout: 60_000 }, async () => {
  const page = await browser.newPage();
  let down = true;
  await page.route(/\/api\/usage(\/|\?|$)/, (route) => (down ? route.fulfill({ status: 500, json: { error: 'the index is locked' } }) : route.continue()));
  await page.goto(`http://localhost:${ah.port}/#usage`, { waitUntil: 'domcontentloaded' });
  const failed = page.locator('.usage-page .read-failed');
  await failed.waitFor();
  assert.match(await failed.innerText(), /Couldn't read the usage\.[\s\S]*the index is locked/);
  assert.equal(await page.locator('.stat-tiles, .usage-chart, .usage-foot').count(), 0, 'no numbers that were never read');
  await shot(page, 'usage-failed.png');
  down = false;
  await failed.getByRole('button', { name: 'Try again' }).click();
  await page.locator('.usage-table').first().waitFor();
  assert.equal(await failed.count(), 0);
  // What was read stays when a later read fails; the page says it's from before.
  down = true;
  await page.getByRole('radio', { name: '7 days' }).click();
  await page.locator('.usage-page .read-stale').waitFor();
  assert.equal(await page.locator('.stat-tiles').count(), 1);
  await page.close();
});
