// The small parts that load just after the page (the nudges about who needs you, the offer of a new
// build, a review on its way) can be gone: a page that sets out while an update swaps the files asks for the old ones.
// Missing, the page loads the new build for it, once. Where that brings nothing its own place stays empty and it's asked for
// again; the page never goes with it, and never stays on an old build unsaid.
// A throwaway ah serving a build of the page; a stand-in agent asks for permission.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright-core';
import { ASKS } from './asks.ts';
import { cleanup, startAh, until, type Ah } from '../helpers.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';

let ah: Ah;
let browser: Browser;
let scratch: string;
let asking = 0;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-parts-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  // A stand-in agent, named `claude` so ah detects it: a moment in, it asks for permission.
  const bin = join(scratch, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), `#!/bin/bash\nsleep 2\n${ASKS}draw() { printf '\\033[2J\\033[H'; edge; printf ' Bash command\\n\\n   rm -rf build\\n\\n Do you want to proceed?\\n ❯ 1. Yes\\n   2. No\\n'; }\nwhile true; do ask; done\n`);
  chmodSync(join(bin, 'claude'), 0o755);
  const saved = { dist: process.env.AH_DIST, path: process.env.PATH };
  process.env.AH_DIST = dist;
  process.env.PATH = `${bin}:${process.env.PATH}`;
  try {
    ah = await startAh({ auth: { mode: 'off' } });
  } finally {
    process.env.PATH = saved.path;
    if (saved.dist === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved.dist;
  }
  ah.tmux('new-session', '-d', '-s', 'it', '-n', 'idle');
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** `nudged`: a nudge needs it. (What makes one, attention.ts, is in the same part: two could each be missing alone.) */
const PARTS = [['Nudges', true], ['update', false], ['CreatingReview', false]] as const;
type Away = 'gone' | 'cut off' | 'its own fault' | 'no module' | null;

/** Settings, on a page that can't have `part`: `away.now` says why, null once it can. */
async function openWithout(part: string, now: Away, { touch = false, hangs = 0, once = false, anew = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, hasTouch: touch });
  const page = await ctx.newPage();
  const away = { now, missed: 0, came: 0, hung: 0 };
  /** The page's own document, asked for: 1 is the first load. Counted where it's answered: a browser's events may say one twice. */
  let documents = 0;
  /** `hangs`, that long: in the page loaded anew, or from the start in one that says it was (`anew`). */
  const hung = () => hangs > 0 && (anew || documents > 1);
  await page.route((url) => url.pathname === '/', (route) => (route.request().resourceType() === 'document' && documents++, route.fallback()));
  // Counted by the page itself: the browsers' own events count one load twice, each in its way.
  await page.addInitScript(() => window === top && sessionStorage.setItem('loads', `${Number(sessionStorage.getItem('loads')) + 1}`));
  if (anew) await page.addInitScript(() => {
    if (sessionStorage.getItem('loads') !== '1') return;
    sessionStorage.setItem('ah.chunkReload', String(Date.now()));
    sessionStorage.setItem('ah.loadsInARow', '1 ');
  });
  await ctx.route(`**/assets/${part}-*.js`, async (route) => {
    if (!away.now) return away.came++, route.continue();
    away.missed++;
    // No use only once it has hung: WebKit may hand the next page what it has in memory, `no-store` or not, and nothing would hang there.
    const way = away.now === 'no module' && hangs > 0 && !hung() ? 'gone' : away.now;
    // The part itself hangs, not a look whether its file is there.
    if (hung() && route.request().resourceType() !== 'fetch') await (away.hung++, new Promise((r) => setTimeout(r, hangs)));
    if (!away.now || page.isClosed()) return;
    if (once && hung()) away.now = null;
    if (way === 'cut off') return route.abort('connectionreset');
    if (way === 'no module') return route.fulfill({ contentType: 'text/plain', headers: { 'cache-control': 'no-store' }, body: 'there, and no use' });
    return way === 'gone' ? route.fulfill({ status: 404, body: 'Not found' }) : route.fulfill({ contentType: 'text/javascript', body: "throw new Error('its own fault')" });
  });
  await page.goto(`http://localhost:${ah.port}/#settings`, { waitUntil: hangs ? 'commit' : 'load' });
  const settings = page.locator('h1.page-title', { hasText: 'Settings' });
  /** How often the page was loaded; 0 while it's loading. */
  const loads = () => page.evaluate(() => Number(sessionStorage.getItem('loads'))).catch(() => 0);
  const broke = () => page.getByText('Something broke').count();
  /** The next chance to ask, the page's last load for a missing part long ago: nothing but what the host has holds it back. */
  const chance = () =>
    page.evaluate(() => {
      sessionStorage.setItem('ah.chunkReload', String(Date.now() - 60_000));
      window.dispatchEvent(new Event('online'));
    }).catch(() => {});
  return { ctx, page, away, settings, loads, broke, chance };
}

for (const [part, nudged] of PARTS) for (const way of ['gone', 'cut off'] as const) {
  test(`${part} ${way}: loaded anew once for it, then the page stands and does all the rest; there once it can be had`, { skip, timeout: 90_000 }, async () => {
    const { ctx, page, away, settings, loads, broke, chance } = await openWithout(part, way);
    try {
      await until(async () => (await loads()) === 2 && away.missed >= 2, 20_000, 'the page loaded again for it, and the part still missing');
      await settings.waitFor({ timeout: 15_000 });
      await page.waitForTimeout(1500);
      assert.equal(await broke(), 0, 'the page stands');
      // Who needs you, while you're on another page.
      const ask = async () => {
        const name = `asks-${++asking}`;
        ah.tmux('new-window', '-d', '-t', 'it', '-n', name, 'claude');
        await page.locator('.side-session', { hasText: name }).first().waitFor({ timeout: 20_000 });
        return page.locator('.nudge', { hasText: name });
      };
      if (!nudged) await (await ask()).waitFor({ timeout: 20_000 });
      // It can be had again: asked for at the next chance.
      away.now = null;
      await chance();
      await until(() => away.came > 0, 15_000, 'asked for again');
      await page.waitForTimeout(2500);
      await settings.waitFor({ timeout: 15_000 });
      if (nudged) await (await ask()).waitFor({ timeout: 20_000 });
      assert.equal(await broke(), 0);
      assert.ok(await settings.isVisible(), 'where you were');
      // A browser that keeps a failed import (Chromium 153) has the page loaded once more for it; the others just ask.
      const n = await loads();
      assert.ok(n === 2 || n === 3, `loaded ${n} times`);
      await chance();
      await page.waitForTimeout(1500);
      assert.equal(await loads(), n, 'never again once it is there');
    } finally {
      await ctx.close();
    }
  });
}

test('a part this build never has: the page isn\'t loaded over and over; once the host has another build it is, untouched', { skip, timeout: 150_000 }, async () => {
  const { ctx, page, away, settings, loads, broke, chance } = await openWithout('update', 'gone');
  try {
    await until(async () => (await loads()) === 2 && away.missed >= 2, 20_000, 'the page loaded again for it');
    await settings.waitFor({ timeout: 15_000 });
    await page.waitForTimeout(1500); // what it does about that miss is done
    const missed = away.missed;
    for (let i = 0; i < 2; i++) {
      await chance();
      await page.waitForTimeout(2000);
    }
    assert.ok(away.missed > missed, 'asked for again');
    assert.equal(await loads(), 2, 'the same build would bring the same');
    assert.equal(await broke(), 0);
    // The next build, with the part in it. Nobody touches the page.
    await ctx.route((url) => url.port === String(ah.port) && url.pathname === '/', async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, body: (await res.text()).replace(/(<meta name="ah-build" content=")/, '$1next-') });
    });
    await until(async () => (await loads()) === 3, 45_000, 'the new build, by itself');
    away.now = null;
    await settings.waitFor({ timeout: 15_000 });
    assert.equal(await broke(), 0);
  } finally {
    await ctx.unrouteAll({ behavior: 'wait' });
    await ctx.close();
  }
});

test('a part that is there and no use: the page isn\'t loaded over and over for it', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, settings, loads, broke, chance } = await openWithout('update', 'no module');
  try {
    await until(async () => (await loads()) === 2, 20_000, 'the page loaded again for it');
    await settings.waitFor({ timeout: 15_000 });
    await page.waitForTimeout(1500);
    for (let i = 0; i < 3; i++) {
      await chance();
      await page.waitForTimeout(1500);
    }
    assert.equal(await loads(), 2);
    assert.equal(await broke(), 0);
  } finally {
    await ctx.close();
  }
});

// A page of its own: the page is loaded anew for it when it's missed at first. What stands beside the page, or is brought ahead, may or may
// not be a reason at first (main.tsx; a host that takes over 5 s to answer counts as away), so that page says it has just been loaded for
// something else. And one that comes at last and is no use, as when what it needs doesn't come: loaded once more, since it is there, and no more than that.
/**
 * Another part needs these (Settings, GuiSurface), and a browser may name that one as what it couldn't get. Its file is there, so when the
 * page looks that one up it's loaded once more, by chance: whichever miss comes first. Never a third time.
 */
const NEEDED: readonly string[] = ['CommandPalette', 'MarkdownView'];
const HANG = [['update', 1], ['Settings'], ['backSwipe', 1], ['MarkdownView', 1], ['AhMenuView', 1], ['CommandPalette', 1], ['Settings', 2, 'no module'], ['Settings', 2, 'gone', 70_000]] as const;
test('a file that hangs for longer than the 30 s and then fails: the page isn\'t loaded again and again for it', { skip, timeout: 150_000 }, async () => {
  const over = await Promise.all(
    HANG.map(async ([part, first = 2, way = 'gone', hangs = 33_000]) => {
      const { ctx, page, away, loads } = await openWithout(part, way, { touch: true, hangs, anew: first === 1 });
      try {
        await until(async () => (await loads()) === first, 30_000, `${part}: the page loaded`);
        await until(() => away.hung > 0, 20_000, `${part} ${way}: asked for, and hanging`);
        // The page may load once more: then until what hangs in that one has failed too.
        const more = way !== 'gone' || NEEDED.includes(part);
        await page.waitForTimeout(more ? 82_000 : hangs + 7000);
        const n = await loads();
        return n === first || (more && n === first + 1) ? [] : [`${part} ${way} after ${hangs / 1000} s: loaded ${n} times, not ${first}${more ? ' or one more' : ''}`];
      } finally {
        await ctx.close();
      }
    }),
  );
  assert.deepEqual(over.flat(), []);
});

for (const what of ['the host has a new build by then', 'it was cut off, and is there again'] as const)
  test(`a page's file hangs right after the page was loaded anew, and fails; ${what}: the page you wanted comes`, { skip, timeout: 90_000 }, async () => {
    const next = what === 'the host has a new build by then';
    const { ctx, page, away, settings, loads, broke } = await openWithout('Settings', next ? 'gone' : 'cut off', { hangs: 33_000, once: !next });
    try {
      await until(async () => (await loads()) === 2 && away.missed >= 2, 20_000, 'the page loaded again, and the part asked for again');
      if (next)
        await ctx.route((url) => url.port === String(ah.port) && url.pathname === '/', async (route) => {
          if (route.request().resourceType() === 'document') away.now = null;
          const res = await route.fetch();
          await route.fulfill({ response: res, body: (await res.text()).replace(/(<meta name="ah-build" content=")/, '$1next-') });
        });
      await settings.waitFor({ timeout: 55_000 });
      await page.waitForTimeout(2500);
      assert.equal(await broke(), 0);
      assert.ok(await settings.isVisible());
      const n = await loads();
      assert.ok(n === 3 || (!next && n === 2), `loaded ${n} times`);
    } finally {
      await ctx.unrouteAll({ behavior: 'ignoreErrors' });
      await ctx.close();
    }
  });

// What the page goes by can be wrong: the computer's clock is set while the tab is open, its own notes are spoiled, every page has stood
// for long, or a host that's being put right has now the one build, now the other. It never goes on by itself: then it says so, with a button.
const WRONG = [
  ['the clock is set back 90 seconds', 2], ['the clock is an hour on at every load', 2], ['its note of the time is spoiled at every load', 2],
  ['every page has stood for 70 seconds', 2], ['its file is there and no use, and all its notes but the count are spoiled', 4], ['the host has two builds by turns', 4],
] as const;
for (const [what, most] of WRONG)
  test(`a page's file is gone for good, and ${what}: loaded ${most - 1} time${most > 2 ? 's' : ''} for it, then it says so and stays`, { skip, timeout: 60_000 }, async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await ctx.newPage();
    try {
      await page.addInitScript(() => {
        if (window !== top) return;
        const loads = Number(sessionStorage.getItem('loads')) + 1;
        sessionStorage.setItem('loads', `${loads}`);
        const now = Date.now;
        Date.now = () => now() + Number(sessionStorage.getItem('back') ?? 0) + Number(sessionStorage.getItem('on') ?? 0) * loads;
        if (sessionStorage.getItem('stood')) {
          const stood = performance.now.bind(performance);
          performance.now = () => stood() + 70_000;
        }
        if (sessionStorage.getItem('spoil')) sessionStorage.setItem('ah.chunkReload', '0');
        if (sessionStorage.getItem('spoil') === 'all') sessionStorage.setItem('ah.loadsInARow', (sessionStorage.getItem('ah.loadsInARow') ?? '0').split(' ')[0]);
      });
      await ctx.route('**/assets/Settings-*.js', (route) => route.fulfill(/no use/.test(what) ? { contentType: 'text/plain', headers: { 'cache-control': 'no-store' }, body: 'no use' } : { status: 404, body: 'Not found' }));
      let pages = 0;
      if (/two builds/.test(what))
        await ctx.route((url) => url.port === String(ah.port) && url.pathname === '/', async (route) => {
          const res = await route.fetch();
          // A page is of the one, and a look at the host finds the other.
          const n = route.request().resourceType() === 'document' ? ++pages : pages + 1;
          await route.fulfill({ response: res, body: (await res.text()).replace(/(<meta name="ah-build" content=")/, `$1n${n % 2}-`) });
        });
      await page.goto(`http://localhost:${ah.port}/`);
      await page.locator('.side-session, .rows').first().waitFor({ timeout: 20_000 });
      await page.evaluate(([what]) => {
        if (/back/.test(what)) sessionStorage.setItem('back', '-90000');
        if (/hour/.test(what)) sessionStorage.setItem('on', '3600000');
        if (/70 seconds/.test(what)) (sessionStorage.setItem('stood', 'yes'), sessionStorage.setItem('on', '70000'));
        if (/spoiled/.test(what)) sessionStorage.setItem('spoil', /all/.test(what) ? 'all' : 'yes');
        location.hash = '#settings';
      }, [what]);
      const loads = () => page.evaluate(() => Number(sessionStorage.getItem('loads'))).catch(() => 0);
      await page.getByText('Something broke').waitFor({ timeout: 30_000 });
      await page.waitForTimeout(3000);
      const n = await loads();
      // A browser that doesn't name the file (WebKit) has nothing to look for, and stops sooner.
      assert.ok(n === most || (n === 2 && /no use/.test(what)), `loaded ${n} times, not ${most}`);
      assert.equal(await page.getByText('Something broke').count(), 1, 'it stays');
      // Its button always loads.
      await ctx.unroute('**/assets/Settings-*.js');
      await page.getByRole('button', { name: /reload/i }).click();
      await page.locator('h1.page-title', { hasText: 'Settings' }).waitFor({ timeout: 20_000 });
    } finally {
      await ctx.unrouteAll({ behavior: 'wait' });
      await ctx.close();
    }
  });

test('a part whose own code fails isn\'t missing: it shows, and the page isn\'t loaded again for it', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, loads, broke } = await openWithout('Nudges', 'its own fault');
  // Each engine writes an error out in its own way: what's asked is the error itself.
  const log: string[] = [];
  page.on('console', async (m) => { for (const a of m.args()) log.push(await a.evaluate((e) => (e instanceof Error ? e.message : String(e))).catch(() => '')); });
  try {
    await page.reload(); // the log from its first line
    await until(async () => (await broke()) === 1, 15_000, 'it shows');
    await until(() => log.some((l) => l.includes('its own fault')), 5000, 'and is in the log');
    await page.waitForTimeout(1500);
    assert.equal(await loads(), 2, 'only by hand');
  } finally {
    await ctx.close();
  }
});
