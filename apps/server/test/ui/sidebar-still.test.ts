// The sidebar and New session on a slow line: what arrives after the first paint (the state, the
// Spaces list) moves nothing that is already there. The answers are held back here, so an order a
// fast machine never shows is the one looked at.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { cleanup, http } from '../helpers.ts';
import { launch, startBed } from '../fake-agents.ts';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';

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
  await launch(ah, 'claude', ah.project, 'Beside the Spaces');
  for (const name of ['Garden', 'Kitchen', 'Workshop']) assert.equal((await http(ah, 'POST', '/api/spaces', { body: { name } })).status, 201);
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

/** Holds every answer to `path` until it's let go; `asked` resolves with the first request. */
async function hold(page: Page, path: string) {
  let go = () => {};
  const held = new Promise<void>((r) => (go = r));
  let first = () => {};
  const asked = new Promise<void>((r) => (first = r));
  await page.route((u) => u.pathname === path, async (route) => {
    first();
    await held;
    await route.continue().catch(() => {});
  });
  return { asked, go };
}

/** From before the page's first script: every place the session's row was drawn at, and whether anything in the sidebar glided. */
const watchRow = (page: Page) =>
  page.addInitScript(() => {
    const seen = ((window as any).seen = { tops: [] as number[], glided: false });
    const look = () => {
      const row = [...document.querySelectorAll('.sidebar .side-session')].find((e) => e.textContent?.includes('Beside the Spaces'));
      if (row) {
        const top = Math.round(row.getBoundingClientRect().top);
        if (seen.tops.at(-1) !== top) seen.tops.push(top);
      }
      if (document.getAnimations().some((a) => a.id === 'flip')) seen.glided = true;
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
const seen = (page: Page) => page.evaluate(() => (window as any).seen as { tops: number[]; glided: boolean });
const settled = async (page: Page) => {
  await page.locator('.sidebar .side-space-btn', { hasText: 'Workshop' }).waitFor();
  await page.waitForTimeout(500);
};

const tops = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((els) => els.filter((e) => e.checkVisibility()).map((e) => `${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim()} ${Math.round(e.getBoundingClientRect().top)}`));

test("the sidebar's pages are there before the state, and the state moves none of them", { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await overHttp(page);
  const held = await Promise.all(['/api/events', '/api/state'].map((p) => hold(page, p)));
  await page.goto(`http://localhost:${ah.port}/`);
  await page.locator('.sidebar .nav-item').first().waitFor();
  const pages = '.sidebar .nav-item .grow, .sidebar .side-foot button';
  const before = await tops(page, pages);
  for (const h of held) h.go();
  await page.locator('.sidebar .side-session', { hasText: 'Beside the Spaces' }).waitFor();
  assert.deepEqual(await tops(page, pages), before);
  await ctx.close();
});

test('the Spaces are asked for beside the state: the sidebar draws once, with both', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  // This browser's stream worked before: the page opens it before the sign-in check answers.
  await ctx.addInitScript(() => localStorage.setItem('ah.streamOk', '1'));
  const page = await ctx.newPage();
  await watchRow(page);
  await overHttp(page);
  const state = await hold(page, '/api/events');
  const answered = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/spaces', { timeout: 3000 }).then((r) => r.finished(), () => null);
  await page.goto(`http://localhost:${ah.port}/`);
  await answered;
  state.go();
  await settled(page);
  const { tops: places } = await seen(page);
  assert.equal(places.length, 1, `the session's row was drawn at ${places.join(', then ')}`);
  await ctx.close();
});

test('a Spaces list that answers late is drawn in place: nothing glides over the rest', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await watchRow(page);
  const spaces = await hold(page, '/api/spaces');
  await page.goto(`http://localhost:${ah.port}/`);
  await page.locator('.sidebar .side-session', { hasText: 'Beside the Spaces' }).waitFor();
  await spaces.asked;
  spaces.go();
  await settled(page);
  assert.equal((await seen(page)).glided, false);
  // What moves later is a change, and does glide.
  assert.equal((await http(ah, 'POST', '/api/spaces', { body: { name: 'Attic' } })).status, 201);
  await page.locator('.sidebar .side-space-btn', { hasText: 'Attic' }).waitFor();
  await page.waitForFunction(() => (window as any).seen.glided, null, { timeout: 5000 });
  await ctx.close();
});
