// A phone's tab bar, as the app's (NAV-05, NAV-13; apps/ios SceneRootController, #82, #164,
// #257): Inbox, Review and More, and Search apart at the bar's end. Search's tap puts the keyboard
// in its field inside that same tap (iOS Safari raises the keyboard only for a focus made there),
// its title says Search, and Cancel goes back to the tab it was tapped on. Each tab keeps what
// was pushed on it; the tab you're on, tapped again, pops back to its top, then scrolls up. More
// holds what has no tab: Notes, Jobs, Usage, Worktrees, and the commands. Stand-in agents.
// AH_UI_SHOTS=<dir> saves screenshots.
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
import { reviewHost } from './reviewHost.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = process.env.AH_UI_SHOTS;

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'), null, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(SHOTS, name) });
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
  ah = await startBed({}, { AH_DIST: dist });
  browser = await chromium.launch({ executablePath: CHROME });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  await launch(ah, 'claude', ah.project, 'Fix the login redirect');
  // Enough rows that the Inbox scrolls on a phone.
  for (let i = 1; i <= 12; i++) await launch(ah, i % 2 ? 'codex' : 'claude', ah.project, `Chore ${String(i).padStart(2, '0')}`);
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

async function phone() {
  const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'] });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await page.locator('.rows .row', { hasText: 'Fix the login redirect' }).waitFor();
  return { ctx, page, errors };
}

/** A view transition over: a tap during one reaches the snapshot, not the page. */
const settled = (page: Page) => page.waitForFunction(() => !document.getAnimations().some((a) => String((a.effect as KeyframeEffect | null)?.pseudoElement).startsWith('::view-transition')));
const title = (page: Page) => page.locator('.main h1.page-title').first();
const current = (page: Page) => page.locator('.tabdock [aria-current=page]').evaluate((el) => el.getAttribute('aria-label') || (el as HTMLElement).innerText);

test("phone: the tabs are Inbox, Review and More, with Search apart; the Inbox keeps no field of its own", { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await phone();
  assert.deepEqual(await page.locator('.tabbar > button').allInnerTexts(), ['Inbox', 'Review', 'More']);
  await page.locator('.tabdock').getByRole('button', { name: 'Search', exact: true }).waitFor();
  assert.equal(await page.getByLabel('Search sessions and conversations').count(), 0, "the Inbox's own field is Search's tab now");
  await shot(page, 'tabs-phone.png');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("phone: Search's tap puts the keyboard in its field within the tap; its title says Search; Cancel goes back to the tab it came from", { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await phone();
  // Where focus moves, and whether a tap was being handled then: iOS raises the keyboard only then.
  await page.evaluate(() => {
    const w = window as Window & { inTap?: boolean; focuses?: Array<{ tag: string; inTap: boolean }> };
    w.focuses = [];
    addEventListener('click', () => (w.inTap = true), true);
    addEventListener('click', () => (w.inTap = false));
    addEventListener('focusin', (e) => w.focuses!.push({ tag: (e.target as Element).tagName, inTap: !!w.inTap }), true);
  });
  await page.locator('.tabbar').getByRole('button', { name: 'Review' }).tap();
  await title(page).filter({ hasText: 'Review' }).waitFor();
  await settled(page);

  await page.locator('.tabdock').getByRole('button', { name: 'Search', exact: true }).tap();
  const field = page.getByLabel('Search sessions and conversations');
  await field.waitFor();
  await until(() => field.evaluate((el) => el === document.activeElement), 3000, 'the field has the keyboard');
  const focuses = await page.evaluate(() => (window as Window & { focuses?: Array<{ tag: string; inTap: boolean }> }).focuses!);
  // The button itself takes focus as it's pressed; the first field to take it, inside the tap.
  assert.deepEqual(focuses.find((f) => f.tag === 'INPUT'), { tag: 'INPUT', inTap: true }, `a field took focus inside the tap: ${JSON.stringify(focuses)}`);
  await title(page).filter({ hasText: 'Search' }).waitFor();
  assert.equal(await current(page), 'Search');
  // The line under the title says what it searches, as the app's does, not the Inbox's counts.
  assert.equal(await page.locator('.tagline').first().innerText(), 'Sessions, History and what was said, on every host.');
  await page.locator('.search-lists .rows .row', { hasText: 'Fix the login redirect' }).waitFor();
  // The field is at the bottom, in the tab bar's place (the app's): under the results, the bar away.
  const at = await page.evaluate(() => {
    const f = document.querySelector('.inbox-search')!.getBoundingClientRect();
    const list = document.querySelector('.search-lists')!.getBoundingClientRect();
    const dock = document.querySelector('.tabdock');
    return { gap: innerHeight - f.bottom, underResults: f.top >= list.top, dock: dock ? getComputedStyle(dock).display : 'none' };
  });
  assert.ok(at.gap >= 0 && at.gap < 40, `the field rests on the bottom edge: ${JSON.stringify(at)}`);
  assert.equal(at.underResults, true);
  assert.equal(at.dock, 'none');
  await shot(page, 'tabs-search-phone.png');

  await page.getByRole('button', { name: 'Cancel' }).tap();
  await title(page).filter({ hasText: 'Review' }).waitFor();
  assert.equal(await current(page), 'Review');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("phone: each tab keeps what was pushed on it (Review's layer); the tab tapped again pops to its top, then scrolls up", { skip, timeout: 120_000 }, async () => {
  // A stack in review, on a stand-in GitHub (reviewHost.ts): its third layer is pushed on Review's tab.
  const host = await reviewHost();
  try {
    const { ctx, page, errors } = await host.open(devices['iPhone 15 Pro'], `review/${host.stackId}/3`);
    const tab = (name: string) => page.locator('.tabbar').getByRole('button', { name });
    await page.locator('.layer.phone').waitFor({ timeout: 20_000 });
    await settled(page);

    // To the Inbox and back: the layer is still on Review's tab.
    await tab('Inbox').tap();
    await title(page).filter({ hasText: 'Inbox' }).waitFor();
    await settled(page);
    await tab('Review').tap();
    await page.locator('.layer.phone').waitFor();
    assert.match(await page.evaluate(() => location.hash), new RegExp(`^#review/${host.stackId}/3$`), 'the layer it was on');
    await settled(page);

    // Tapped again: back to Review's top.
    await tab('Review').tap();
    await until(async () => (await page.evaluate(() => location.hash)) === '#review', 10_000, "back at Review's top");
    await page.locator('.layer.phone').waitFor({ state: 'detached' });
    await settled(page);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally {
    await host.stop();
  }
});

test('phone: the Inbox tab tapped again scrolls its list back up', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await phone();
  const list = page.locator('.main > .page').first();
  await list.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await until(async () => (await list.evaluate((el) => el.scrollTop)) > 100, 3000, 'scrolled down');
  await page.locator('.tabbar').getByRole('button', { name: 'Inbox' }).tap();
  await until(async () => (await list.evaluate((el) => el.scrollTop)) === 0, 3000, 'back at the top');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: More holds Notes, Jobs, Usage, Worktrees and the commands; a page from it has More current', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await phone();
  await page.locator('.tabbar').getByRole('button', { name: 'More' }).tap();
  const menu = page.getByRole('menu', { name: 'More' });
  await menu.waitFor();
  const items = await menu.getByRole('menuitem').allInnerTexts();
  for (const want of ['Jobs', 'Usage', 'Worktrees', 'Commands']) assert.ok(items.some((t) => t.startsWith(want)), `${want} in ${JSON.stringify(items)}`);
  await shot(page, 'tabs-more-phone.png');
  await menu.getByRole('menuitem', { name: 'Jobs' }).tap();
  await title(page).filter({ hasText: 'Jobs' }).waitFor();
  assert.equal(await current(page), 'More');

  // The commands, from More, as a sheet.
  await settled(page);
  await page.locator('.tabbar').getByRole('button', { name: 'More' }).tap();
  await page.getByRole('menu', { name: 'More' }).getByRole('menuitem', { name: /^Commands/ }).tap();
  await page.locator('.palette-tree .sheet-title', { hasText: 'Commands' }).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});
