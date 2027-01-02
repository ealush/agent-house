// Graphite has two sides: one entry in Appearance, worn light or dark as the device is, live and from the first paint, with
// grey charts and a logo that shows on both.
//
// Real page → disposable host (no agent) → Chromium. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { contrast } from '../../web/statusColors.ts';
import { cleanup, startAh, until, type Ah } from '../helpers.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';

let ah: Ah;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-graphite-'));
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
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const hex = (rgb: string) => '#' + rgb.match(/\d+/g)!.slice(0, 3).map((n) => Number(n).toString(16).padStart(2, '0')).join('');

/** What the page wears: its ground, a chart's bar as the conversation's style paints it, and the sidebar's logo. */
async function worn(page: Page) {
  const seen = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const probe = document.createElement('div');
    probe.className = 'gui';
    probe.innerHTML = '<span class="bar"></span>';
    document.body.append(probe);
    const bar = getComputedStyle(probe.firstElementChild!).backgroundColor;
    probe.remove();
    const logo = getComputedStyle(document.querySelector('.sidebar .logo')!);
    return {
      theme: document.documentElement.dataset.theme!,
      bg: root.getPropertyValue('--bg').trim(),
      term: root.getPropertyValue('--term-bg').trim(),
      surface: root.getPropertyValue('--surface').trim(),
      accent: root.getPropertyValue('--accent').trim(),
      strong: root.getPropertyValue('--accent-strong').trim(),
      bar,
      arrow: logo.color,
    };
  });
  return { ...seen, bar: hex(seen.bar), arrow: hex(seen.arrow) };
}

const LIGHT = { theme: 'light', bg: '#f7f7f7', term: '#f7f7f7' };
const DARK = { theme: 'dark', bg: '#0f0f0f', term: '#0f0f0f' };

test('Graphite is one entry, follows the device without a reload, with grey charts and a logo that shows, and starts right in the dark', { skip, timeout: 90_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://localhost:${ah.port}/#settings/appearance`);
  await page.getByRole('button', { name: /^Theme: / }).click();
  const group = page.getByRole('radiogroup', { name: 'Theme' });
  assert.equal(await group.getByRole('radio', { name: 'Graphite' }).count(), 1);
  await group.getByRole('radio', { name: 'Graphite' }).click();
  await page.evaluate(() => ((window as { same?: boolean }).same = true));
  for (const [scheme, want] of [['light', LIGHT], ['dark', DARK], ['light', LIGHT], ['dark', DARK]] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    // The bar and the arrow go by the tones worked out from the palette, which come a moment after it does.
    await until(async () => {
      const now = await worn(page);
      return now.bg === want.bg && now.bar === (scheme === 'dark' ? '#9a9a9a' : '#6e6e6e');
    }, 5000, `the ${scheme} side`);
    const now = await worn(page);
    assert.deepEqual({ theme: now.theme, bg: now.bg, term: now.term }, want);
    assert.ok(contrast(now.bar, now.surface) >= 3, `a bar: ${contrast(now.bar, now.surface).toFixed(2)}:1`);
    // The wide sidebar's tile runs from the accent to the strong accent.
    for (const tile of [now.accent, now.strong]) assert.ok(contrast(now.arrow, tile) >= 3, `${scheme}: the arrow on ${tile} is ${contrast(now.arrow, tile).toFixed(2)}:1`);
    assert.equal(await group.getByRole('radio', { name: 'Graphite' }).getAttribute('aria-checked'), 'true');
  }
  assert.equal(await page.evaluate(() => (window as { same?: boolean }).same), true, 'not reloaded');

  // Each side keeps its own worked-out tones.
  const kept = await page.evaluate(() => ['ah.palette.fitted', 'ah.palette.fitted.dark'].map((k) => JSON.parse(localStorage.getItem(k) ?? 'null')));
  assert.deepEqual(kept.map((k) => [JSON.parse(k.of)['--bg'], k.colors['--chart-1']]), [['#f7f7f7', '#6e6e6e'], ['#0f0f0f', '#9a9a9a']]);

  // The first paint, before any of the app's own scripts has run: the device's side, with that side's kept tones.
  await page.route('**/assets/index-*.js', (route) => route.abort());
  for (const [scheme, ground] of [['dark', 'rgb(15, 15, 15)'], ['light', 'rgb(247, 247, 247)']] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.reload({ waitUntil: 'domcontentloaded' });
    assert.deepEqual(await page.evaluate(() => [document.documentElement.dataset.theme, document.documentElement.style.background]), [scheme, ground]);
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a theme with one look, chosen before there were two-sided ones, stays as it is when the device changes', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    localStorage.setItem('ah.theme', 'palette');
    // As an older page kept it: no second side, and one set of fitted tones.
    localStorage.setItem('ah.palette', JSON.stringify({ id: 'nord', name: 'Nord', mode: 'dark', colors: { background: '#2e3440', foreground: '#d8dee9', accent: '#88c0d0' } }));
  });
  await page.goto(`http://localhost:${ah.port}/`);
  await page.locator('.sidebar .logo').waitFor();
  // A pale accent: white wouldn't read on it, so the arrow is the accent's ink.
  await until(async () => (await worn(page)).arrow === '#2e3440', 5000, "the logo's arrow");
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForTimeout(300);
  const now = await worn(page);
  assert.deepEqual([now.theme, now.bg, now.bar], ['dark', '#2e3440', '#88c0d0'], 'and its charts keep its accent');
  await ctx.close();
});
