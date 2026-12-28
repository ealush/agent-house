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
async function openWithout(part: string, now: Away) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage();
  const away = { now, missed: 0, came: 0 };
  // Counted by the page itself: the browsers' own events count one load twice, each in its way.
  await page.addInitScript(() => window === top && sessionStorage.setItem('loads', `${Number(sessionStorage.getItem('loads')) + 1}`));
  await ctx.route(`**/assets/${part}-*.js`, (route) => {
    if (!away.now) return away.came++, route.continue();
    away.missed++;
    if (away.now === 'cut off') return route.abort('connectionreset');
    if (away.now === 'no module') return route.fulfill({ contentType: 'text/plain', body: 'there, and no use' });
    return away.now === 'gone' ? route.fulfill({ status: 404, body: 'Not found' }) : route.fulfill({ contentType: 'text/javascript', body: "throw new Error('its own fault')" });
  });
  await page.goto(`http://localhost:${ah.port}/#settings`, { waitUntil: 'load' });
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
