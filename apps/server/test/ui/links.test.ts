// Session rows are links (NAV-11): the Inbox's and the sidebar's rows point at the session
// (#<uid>), so a plain click opens it here while ⌘/Ctrl-click and a middle click open it in a
// new tab, as any link would; a row's menu has Open in New Tab (New Window in the installed app); and each browser window keeps
// its own split, instead of every window sharing one. Stand-in agents (test/fake-agents.ts).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { cleanup } from '../helpers.ts';
import { launch, startBed } from '../fake-agents.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = process.env.AH_UI_SHOTS;

let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
let one: string;
let two: string;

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
  one = (await launch(ah, 'claude', ah.project, 'First session')).uid;
  two = (await launch(ah, 'codex', ah.project, 'Second session')).uid;
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

async function open(ctx: BrowserContext, hash = ''): Promise<{ page: Page; errors: string[] }> {
  const page = await ctx.newPage();
  // Every session's row, the quiet ones too (closed by default beside a sidebar: inbox-attention.test.ts).
  await page.addInitScript(() => localStorage.setItem('ah.inbox.quiet', 'open'));
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://localhost:${ah.port}/${hash}`, { waitUntil: 'networkidle' });
  return { page, errors };
}

/** The page a click opens in a new tab or window, if one opens within a moment. */
const opened = (ctx: BrowserContext) => ctx.waitForEvent('page', { timeout: 4000 }).then((p) => p.waitForLoadState().then(() => p)).catch(() => null);

test('desktop: Inbox and sidebar rows are links: a click opens here, Ctrl-click and a middle click in a new tab', { skip, timeout: 90_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  // (The Inbox's page has the rows while the sidebar is away.)
  for (const [scope, turn] of [['main .rows', 'Hide sidebar'], ['.sidebar', 'Show sidebar']] as const) {
    await page.getByRole('button', { name: turn }).click();
    const row = page.locator(`${scope} a[href$="#${one}"]`).first();
    await row.waitFor();
    assert.match((await row.textContent()) ?? '', /First session/);
    // Ctrl-click: a new tab on the session, this page where it was.
    const ctrl = opened(ctx);
    await row.click({ modifiers: ['Control'] });
    const tab = await ctrl;
    assert.ok(tab, `${scope}: Ctrl-click opens a new tab`);
    assert.equal(new URL(tab!.url()).hash, `#${one}`);
    await tab!.close();
    assert.equal(await page.evaluate(() => location.hash), '', 'this page stays where it was');
    // A middle click, the same.
    const middle = opened(ctx);
    await row.click({ button: 'middle' });
    const tab2 = await middle;
    assert.ok(tab2, `${scope}: a middle click opens a new tab`);
    await tab2!.close();
  }
  // A plain click opens it here, and no tab.
  const none = opened(ctx);
  await page.locator(`.sidebar a[href$="#${two}"]`).click();
  await page.waitForFunction((uid) => location.hash === `#${uid}`, two);
  assert.equal(await none, null);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: a row's menu opens the session in a new tab (in the installed app, a new window)", { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  await page.locator(`.sidebar a[href$="#${one}"]`).hover();
  await page.getByRole('button', { name: 'Actions for First session' }).click();
  const win = opened(ctx);
  // A browser tab opens a tab; the installed app (display-mode standalone) calls it a window.
  await page.getByRole('menuitem', { name: 'Open in new tab' }).click();
  const popup = await win;
  assert.ok(popup, 'a new window opens');
  assert.equal(new URL(popup!.url()).hash, `#${one}`);
  await popup!.locator('main .session-head').waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: each window keeps its own split', { skip, timeout: 90_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  // This window: a split of both sessions.
  const { page: a, errors } = await open(ctx, `#${one}`);
  await a.locator('main .session-head').first().waitFor();
  await a.keyboard.press('Control+Shift+\\');
  await a.locator('.pane-picker-filter').waitFor();
  await a.keyboard.type('Second session');
  await a.keyboard.press('Enter');
  await a.waitForFunction(() => document.querySelectorAll('main .pane').length === 2);
  // Another window, opened from a row (Ctrl-click): that session alone, not the first window's split.
  const tab = opened(ctx);
  await a.locator(`.sidebar a[href$="#${two}"]`).click({ modifiers: ['Control'] });
  const b = (await tab)!;
  await b.locator('main .session-head').first().waitFor();
  await b.waitForTimeout(800);
  assert.equal(await b.locator('main .pane').count(), 0, 'the new window shows its own session, not the split');
  assert.equal(new URL(b.url()).hash, `#${two}`);
  // A window opened any other way (a bookmark, the app launched) still starts from the last split.
  const { page: c } = await open(ctx, `#${one}`);
  await c.waitForFunction(() => document.querySelectorAll('main .pane').length === 2);
  // The first keeps its split across a reload.
  await a.reload({ waitUntil: 'networkidle' });
  await a.waitForFunction(() => document.querySelectorAll('main .pane').length === 2);
  if (SHOTS) await a.screenshot({ path: join(SHOTS, 'links-split-1440.png') });
  assert.deepEqual(errors, []);
  await ctx.close();
});
