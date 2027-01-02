// Usage and Settings on a slow line: what is read after the page is drawn moves nothing under it,
// so "Restart server" isn't under a finger that aimed at something else. The first visit learns
// how high each part is (useRoom, states.tsx); the visits looked at here come after it.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { cleanup, http } from '../helpers.ts';
import { startBed } from '../fake-agents.ts';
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
  assert.equal((await http(ah, 'POST', '/api/env', { body: { name: 'TIDE_TABLE', value: 'north', secret: false } })).status, 200);
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

/** Opens `hash` once to learn, then again with every answer in `held` on its way: `at` reads a control's place, before and after they land. */
async function twice(hash: string, held: string[], width: number, at: (page: Page) => Promise<unknown>, ready: (page: Page) => Promise<unknown>) {
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#${hash}`);
  await ready(page);
  await page.waitForTimeout(500);
  let go = () => {};
  const wait = new Promise<void>((r) => (go = r));
  await page.route((u) => held.includes(u.pathname), async (route) => {
    await wait;
    await route.continue().catch(() => {});
  });
  await page.reload();
  // Past the beat after which a placeholder is drawn: it takes no room of its own.
  await page.waitForTimeout(1200);
  const before = await at(page);
  go();
  await ready(page);
  await page.waitForTimeout(500);
  const now = await at(page);
  await ctx.close();
  return { before, now };
}
const top = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: true }).evaluate((e) => Math.round(e.getBoundingClientRect().top + document.scrollingElement!.scrollTop));

for (const width of [390, 1440]) {
  test(`${width}px: Settings, System: the server's buttons and every card stay where they were drawn`, { skip, timeout: 60_000 }, async () => {
    const places = (page: Page) => page.locator('.system-panels > .sec-card').evaluateAll((els) => els.map((e) => `${e.querySelector('h2')?.textContent} ${Math.round(e.getBoundingClientRect().top)}`));
    const { before, now } = await twice('settings/system', ['/api/system/version', '/api/system/hooks', '/api/system/desktop', '/api/system/logging'], width, async (p) => [await top(p, 'Restart server'), ...(await places(p))], (p) => p.getByRole('button', { name: 'Check for updates' }).waitFor());
    assert.deepEqual(now, before);
  });

  test(`${width}px: Settings: the button under a list stays where it was drawn`, { skip, timeout: 90_000 }, async () => {
    for (const [hash, held, button, row] of [
      ['settings/subscriptions', ['/api/subscriptions'], 'Add subscription', /answer with one of these/],
      ['settings/environment', ['/api/env'], 'Add variable', /TIDE_TABLE/],
      ['settings/hosts', ['/api/hosts', '/api/system/version', '/api/dir', '/api/kept'], 'Add a machine…', /\//],
    ] as const) {
      const { before, now } = await twice(hash, [...held], width, (p) => top(p, button), (p) => p.locator('.sec-card').getByText(row).first().waitFor());
      assert.deepEqual(now, before, hash);
    }
  });

  test(`${width}px: Usage: the numbers and the buttons under them stay where they were drawn`, { skip, timeout: 60_000 }, async () => {
    const { before, now } = await twice('usage', ['/api/usage', '/api/usage/limits'], width, async (p) => [await top(p, 'Read again'), await top(p, 'Show table')], (p) => p.locator('.usage-basis', { hasText: 'Read from' }).waitFor());
    assert.deepEqual(now, before);
  });
}

// A part's height is kept as it's first shown, and its words may be the first in the code font: that is asked for only once they are laid out.
test("the height kept of a part is the one in the page's own fonts, also where its words were the first to need one", { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 844 }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  // No machine's own copy of it, and another height until it's here, whatever this machine's fallback is.
  await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => document.head.append(Object.assign(document.createElement('style'), { textContent: `
    @font-face { font-family: Stand-in; src: local('Rubik'), local('DejaVu Sans'), local('Liberation Sans'), local('Noto Sans'), local('Arial'); ascent-override: 300%; }
    :root { --mono: 'JetBrains Mono Variable', Stand-in !important; }` }))));
  // What is drawn has its effects before the next frame, as on a quick machine (React's scheduler takes this where there is one): with a frame in between, the font is on its way by then.
  await page.addInitScript(() => Object.assign(window, { setImmediate: (run: () => void) => void Promise.resolve().then(run) }));
  let asked = 0;
  await page.route((u) => /jetbrains-mono[^/]*\.woff2$/.test(u.pathname), async (route) => {
    asked++;
    await new Promise((r) => setTimeout(r, 700));
    await route.continue().catch(() => {});
  });
  // Every other font first: with one of those on its way the height is measured again anyway.
  await page.goto(`http://localhost:${ah.port}/#settings/appearance`);
  await page.getByRole('heading', { name: 'Appearance' }).first().waitFor();
  await page.evaluate(async () => { await document.fonts.load('16px "Rubik Variable"', 'Search'); await document.fonts.ready; });
  await page.waitForTimeout(300);
  assert.equal(asked, 0, 'nothing in the code font so far');
  await page.evaluate(() => (location.hash = 'settings/environment'));
  await page.locator('.sec-card').getByText(/TIDE_TABLE/).first().waitFor();
  const kept = () => page.evaluate(() => JSON.parse(localStorage.getItem('ah.room.v1') ?? '{}').at?.['settings.environment'] as number | undefined);
  const high = () => page.locator('.env-panels > .sec-card').evaluate((e) => e.getBoundingClientRect().height);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('ah.room.v1') ?? '{}').at?.['settings.environment']);
  const without = await high();
  assert.equal(asked, 1, 'its words sent for the font, which is still on its way');
  await page.waitForFunction(() => document.fonts.status === 'loaded' && document.fonts.check("12px 'JetBrains Mono Variable'"));
  await page.waitForTimeout(300);
  assert.ok(Math.abs((await high()) - without) > 2, 'another height in it');
  assert.equal(await kept(), await high(), 'the height kept is the one that stands there');
  await ctx.close();
});

test('the shortcut table is drawn once, with each command’s sentence in its row', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    const seen = ((window as any).heights = [] as number[]);
    const look = () => {
      const table = document.querySelector('.keymap-table');
      const h = table && Math.round(table.getBoundingClientRect().height);
      if (h && seen.at(-1) !== h) seen.push(h);
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  // The sentences come with the palette's chunk (CommandPalette.tsx): hold that, so the table
  // is drawn with them or not at all, never first without and then taller.
  await page.route((u) => /CommandPalette-[\w-]+\.js$/.test(u.pathname), async (route) => {
    await new Promise((r) => setTimeout(r, 800));
    await route.continue().catch(() => {});
  });
  // The page's font first, so the table's height says only what came into it. Asked for by
  // name: fonts.ready alone can settle before the preload is even pending on a slow machine,
  // and then the table is drawn in the fallback and jumps a line when Rubik lands.
  await page.goto(`http://localhost:${ah.port}/`);
  await page.evaluate(async () => { await document.fonts.load('16px "Rubik Variable"', 'Search'); await document.fonts.ready; });
  await page.goto(`http://localhost:${ah.port}/#settings/shortcuts`);
  await page.getByText('Search the actions you can run right now').waitFor();
  await page.waitForTimeout(1200);
  const heights = await page.evaluate(() => (window as any).heights as number[]);
  assert.equal(heights.length, 1, `the table was ${heights.join(', then ')} px high`);
  await ctx.close();
});
