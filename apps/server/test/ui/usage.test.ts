// Usage in the real page: tiles that say an estimate is an estimate, a chart of
// tokens per day with a hover readout and a table view, the provider's limit
// windows. Light and dark. AH_UI_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type Page } from 'playwright-core';
import { cleanup, http } from '../helpers.ts';
import { launch, say, startBed } from '../fake-agents.ts';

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
  browser = await chromium.launch({ executablePath: CHROME });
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
  await http(ah, 'POST', '/api/usage/refresh');
  for (const theme of ['light', 'dark'] as const) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: theme });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    await page.addInitScript((t) => localStorage.setItem('ah.theme', t), theme);
    await page.goto(`http://localhost:${ah.port}/#usage`, { waitUntil: 'networkidle' });
    const tile = page.locator('.stat-tile', { hasText: 'Estimated API cost' });
    await tile.waitFor();
    assert.match(await tile.innerText(), /estimate/i);
    assert.match(await tile.innerText(), /plan bills differently/);
    await page.locator('.usage-chart .mark').first().hover();
    assert.match(await page.locator('.usage-tip').innerText(), /tokens · in/);
    assert.match(await page.locator('.usage-limits').first().innerText(), /reported by the provider/);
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
      ['none', '"In"', '"Out"', '"Cache reads"', '"Sessions"', '"Estimate"'],
    );
    await shot(page, `usage-phone-${width}.png`);
    await ctx.close();
  });
}
