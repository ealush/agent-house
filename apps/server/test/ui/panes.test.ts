// Split view from the keyboard, in the real page: the palette's Recent, a session that is
// already in a pane focused there instead of shown twice, ⌘↵ to open one beside, the pane
// commands the app has (split left and above, balance, swap, next and previous pane), and panes
// that can't keep 300×220 shown one at a time. Stand-in agents (test/fake-agents.ts).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { cleanup } from '../helpers.ts';
import { launch, startBed } from '../fake-agents.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';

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
  await launch(ah, 'claude', ah.project, 'Fix the login redirect');
  await launch(ah, 'codex', ah.project, 'Write the release notes');
  await launch(ah, 'claude', ah.project, 'Ship the parser');
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

async function desktop(width = 1440, height = 900) {
  const ctx = await browser.newContext({ viewport: { width, height } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await page.locator('.side-session', { hasText: 'Fix the login redirect' }).waitFor();
  return { ctx, page, errors };
}

/** Runs a palette row: the palette, a search, then `key` (Enter, or ⌘↵ to open beside). */
async function palette(page: Page, query: string, key = 'Enter') {
  await page.keyboard.press('Control+Shift+P');
  const input = page.locator('dialog.palette-tree[open] input');
  await input.waitFor();
  await input.fill(query);
  await page.locator('.palette-tree .cmd-row.on').waitFor();
  await page.keyboard.press(key);
  await page.locator('.palette-tree').waitFor({ state: 'detached' });
}

/** The panes left to right, top to bottom: what each shows, and which has the focus. */
async function panes(page: Page) {
  await page.waitForTimeout(400);
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.ws-root > .pane[data-pane]')]
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .sort((a, b) => Math.round(a.r.top / 40) - Math.round(b.r.top / 40) || a.r.left - b.r.left)
      .map(({ el, r }) => ({
        title: el.querySelector('.pane-picker') ? 'chooser' : (['Fix the login redirect', 'Write the release notes', 'Ship the parser'].find((t) => el.textContent?.includes(t)) ?? '?'),
        focused: el.classList.contains('focused'),
        width: Math.round(r.width),
      })),
  );
}

/** The login session beside the release notes, through Workspace → Open as a new pane. */
async function splitTwo(page: Page) {
  await page.locator('.side-session', { hasText: 'Fix the login redirect' }).click();
  await palette(page, 'new pane release');
  await page.locator('.ws-root > .pane[data-pane]').nth(1).waitFor();
}

test('desktop: ⌘↵ on a session in the palette opens it beside, and Enter on one already in a pane goes to that pane instead of showing it twice', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, errors } = await desktop();
  await page.locator('.side-session', { hasText: 'Fix the login redirect' }).click();
  await palette(page, 'release', 'Meta+Enter');
  await page.locator('.ws-root > .pane[data-pane]').nth(1).waitFor();
  assert.deepEqual((await panes(page)).map((p) => [p.title, p.focused]), [['Fix the login redirect', false], ['Write the release notes', true]]);
  // Back to the left pane, then ask for the right one's session again.
  await page.keyboard.press('Control+Shift+ArrowLeft');
  assert.deepEqual((await panes(page)).map((p) => p.focused), [true, false]);
  await palette(page, 'release');
  assert.deepEqual((await panes(page)).map((p) => [p.title, p.focused]), [['Fix the login redirect', false], ['Write the release notes', true]]);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: the palette opens on Recent, newest first, and a search puts what you ran recently first among equals', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, errors } = await desktop();
  const dialog = page.locator('dialog.palette-tree[open]');
  // Both Claude sessions match "claude" only on their detail line: a tie, kept in tree order.
  const claudeOrder = async () => {
    await page.keyboard.press('Control+Shift+P');
    await dialog.locator('input').fill('claude');
    await dialog.locator('.cmd-row').first().waitFor();
    const names = (await dialog.locator('.cmd-row .name').allInnerTexts()).filter((n) => n === 'Fix the login redirect' || n === 'Ship the parser');
    await dialog.locator('input').fill('');
    await page.keyboard.press('Escape');
    await page.locator('.palette-tree').waitFor({ state: 'detached' });
    return names;
  };
  const [, second] = await claudeOrder();
  await palette(page, second === 'Ship the parser' ? 'parser' : 'login redirect');
  await palette(page, 'keyboard shortcuts');
  await page.locator('.keymap').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.keymap').waitFor({ state: 'detached' });
  await page.keyboard.press('Control+Shift+P');
  await dialog.locator('.cmd-row').first().waitFor();
  assert.equal((await dialog.locator('.palette-section').first().innerText()).toLowerCase(), 'recent');
  assert.deepEqual((await dialog.locator('.cmd-row .name').allInnerTexts()).slice(0, 2), ['Keyboard shortcuts', second]);
  await page.keyboard.press('Escape');
  await page.locator('.palette-tree').waitFor({ state: 'detached' });
  assert.equal((await claudeOrder())[0], second, 'the session opened recently comes first among equal matches');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: the pane commands the app has: split left and above, swap, next and previous pane, balance', { skip, timeout: 90_000 }, async () => {
  // Wide enough that a split half split again keeps 300 px a pane.
  const { ctx, page, errors } = await desktop(1920, 1000);
  await splitTwo(page);
  // Swap with the pane on the left: the sessions trade places, the focus goes with yours.
  await palette(page, 'swap with pane left');
  assert.deepEqual((await panes(page)).map((p) => [p.title, p.focused]), [['Write the release notes', true], ['Fix the login redirect', false]]);
  // Next pane, wrapping; previous pane.
  await palette(page, 'next pane');
  assert.deepEqual((await panes(page)).map((p) => p.focused), [false, true]);
  await palette(page, 'next pane');
  assert.deepEqual((await panes(page)).map((p) => p.focused), [true, false]);
  await palette(page, 'previous pane');
  assert.deepEqual((await panes(page)).map((p) => p.focused), [false, true]);
  // Split left: a chooser opens on the focused pane's left and takes the focus.
  await page.keyboard.press('Control+Alt+Shift+\\');
  assert.deepEqual((await panes(page)).map((p) => [p.title, p.focused]), [['Write the release notes', false], ['chooser', true], ['Fix the login redirect', false]]);
  // Balance: three columns come out as thirds.
  await page.keyboard.press('Control+Shift+=');
  const widths = (await panes(page)).map((p) => p.width);
  assert.ok(Math.max(...widths) - Math.min(...widths) <= 4, `thirds: ${widths}`);
  // Split above the chooser.
  await palette(page, 'split above');
  assert.equal((await panes(page)).filter((p) => p.title === 'chooser').length, 2);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: panes that would be under 300×220 show one at a time, as tabs, and side by side again once there is room', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, errors } = await desktop();
  await splitTwo(page);
  assert.equal(await page.locator('.ws-root > .pane[data-pane]').count(), 2);
  // A third pane, splitting the right half: two quarters of the workspace, under 300 wide.
  await page.keyboard.press('Control+Shift+\\');
  const tabs = page.locator('.workspace .ws-tabs [role="tab"]');
  await tabs.first().waitFor();
  assert.deepEqual(await tabs.allInnerTexts(), ['Fix the login redirect', 'Write the release notes', 'New pane']);
  assert.equal(await page.locator('.ws-tabs [role="tab"][aria-selected="true"]').innerText(), 'New pane');
  // Balanced, three thirds fit side by side.
  await page.keyboard.press('Control+Shift+=');
  await page.locator('.ws-root > .pane[data-pane]').nth(2).waitFor();
  assert.equal(await tabs.count(), 0);
  // A narrower window: one at a time again, and back.
  await page.setViewportSize({ width: 1140, height: 900 });
  await tabs.first().waitFor();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('.ws-root > .pane[data-pane]').nth(2).waitFor();
  assert.equal(await tabs.count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a page that opens with a split shows its bar and its panes’ frames at once, and nothing moves when the panes come', { skip, timeout: 60_000 }, async () => {
  const first = await desktop();
  await splitTwo(first.page);
  await first.page.waitForTimeout(400);
  // The split, in a browser that has none of the page yet. The panes' code (Workspace.tsx) stays on its way till `come()`.
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, storageState: await first.ctx.storageState() });
  await first.ctx.close();
  let come!: () => void;
  const here = new Promise<void>((r) => (come = r));
  await ctx.route('**/assets/Workspace-*.js', async (route) => (await here, route.continue()));
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://localhost:${ah.port}/`);
  await page.locator('.ws-root > .pane').nth(1).waitFor();
  await page.waitForTimeout(600);
  assert.equal(await page.locator('.ws-root .session-head').count(), 0, 'only their frames yet');
  const where = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.ws-bar, .ws-bar .hint, .ws-bar .btn, .ws-root, .ws-root > .pane')].map((el) => {
        const r = el.getBoundingClientRect();
        return [el.classList[0], ...[r.left, r.top, r.width, r.height].map((n) => Math.round(n * 10) / 10)].join(' ');
      }),
    );
  const before = await where();
  assert.ok(before.length >= 4, `the bar and two panes: ${before}`);
  come();
  await page.locator('.ws-root .session-head').nth(1).waitFor();
  await page.waitForTimeout(600);
  assert.deepEqual(await where(), before);
  assert.deepEqual(errors, []);
  await ctx.close();
});
