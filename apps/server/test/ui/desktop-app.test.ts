// ah as an app outside the browser's tab strip: the installed desktop app with its title bar
// hidden (Window Controls Overlay) draws its own, draggable, with nothing under the window's
// buttons; and on an Apple device whose app is signed in to this host, a session offers to
// open in the app (agenthub://, AppLink.swift). AH_UI_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type Page } from 'playwright-core';
import { cleanup } from '../helpers.ts';
import { launch, startBed } from '../fake-agents.ts';
import { menuEntries, openLevel } from './menus.ts';
import { withoutWorker } from './withoutWorker.ts';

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
let dist: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-ui-'));
  dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  ah = await startBed({}, { AH_DIST: dist });
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

test('desktop app, title bar hidden (Window Controls Overlay): ah draws a draggable bar where it was, and its own top starts under it', { skip, timeout: 60_000 }, async () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'web', 'public', 'manifest.webmanifest'), 'utf8'));
  assert.deepEqual(manifest.display_override, ['window-controls-overlay', 'standalone'], 'the installed app may hide its title bar');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await page.locator('.nav-item', { hasText: 'Inbox' }).waitFor();
  const top = () => page.locator('.sidebar').evaluate((el) => el.getBoundingClientRect().top);
  const before = await top();
  // A browser tab, or the app with its title bar: no bar of ah's own.
  assert.equal(await page.locator('.titlebar').isVisible(), false);

  // Chromium can't be told it's an installed app with its title bar hidden (CDP emulates no
  // display-mode), so the page's own rules for it are applied as Chrome applies them then; the
  // titlebar-area-* insets are undefined here, so their fallbacks are what's measured.
  const applied = await page.evaluate(() => {
    const inner: string[] = [];
    for (const sheet of document.styleSheets)
      for (const rule of sheet.cssRules) if (rule instanceof CSSMediaRule && rule.media.mediaText.includes('window-controls-overlay')) inner.push(...[...rule.cssRules].map((r) => r.cssText));
    const wco = new CSSStyleSheet();
    wco.replaceSync(inner.join('\n'));
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, wco];
    return inner.length;
  });
  assert.ok(applied > 0, 'the page has rules for a hidden title bar');
  await page.locator('.titlebar').waitFor();
  const bar = await page.locator('.titlebar').evaluate((el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el) as CSSStyleDeclaration & { appRegion?: string; webkitAppRegion?: string };
    return { top: r.top, height: r.height, width: r.width, region: cs.appRegion || cs.webkitAppRegion || cs.getPropertyValue('-webkit-app-region') };
  });
  assert.equal(bar.top, 0);
  assert.ok(bar.height >= 28, `the bar is a title bar's height (${bar.height})`);
  assert.equal(bar.region, 'drag', 'the window moves by it');
  assert.ok((await top()) >= before + bar.height - 1, `the sidebar starts under the bar (${before} → ${await top()})`);
  await shot(page, 'wco-1440.png');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("an iPhone whose app is signed in to this host: a session's menu opens it in Agent House, at the same place", { skip, timeout: 60_000 }, async () => {
  const w = await launch(ah, 'claude', ah.project, 'Fix the login redirect');
  const open = async (native: boolean, device = devices['iPhone 15']) => {
    const ctx = await browser.newContext({ ...device });
    // The host's devices, as Settings → Security lists them: the app signs in with its device key ("native").
    await ctx.route('**/api/auth/overview', (r) =>
      r.fulfill({ json: { passkeys: [], tokens: [], password: false, enabled: true, idleHours: 24, maxDays: 30, audit: [], sessions: [{ id: 's1', label: 'This browser', via: 'passkey', createdAt: 0, lastSeenAt: 0, expiresAt: 0, current: true }, ...(native ? [{ id: 's2', label: 'iPhone', via: 'native', createdAt: 0, lastSeenAt: 0, expiresAt: 0, current: false }] : [])] } }),
    );
    // What a tapped link would have opened.
    await ctx.addInitScript(() => {
      const opened: string[] = ((window as unknown as { __opened: string[] }).__opened = []);
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
        if (this.href.startsWith('agenthub:')) return void opened.push(this.href);
        return click.call(this);
      };
    });
    const page = await ctx.newPage();
    await page.goto(`http://localhost:${ah.port}/#${w.uid}`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'More', exact: true }).first().click();
    await page.getByRole('menuitem', { name: 'Rename' }).waitFor();
    return { ctx, page };
  };

  const { ctx, page } = await open(true);
  const item = page.getByRole('menuitem', { name: 'Open in Agent House' });
  await openLevel(page, 'More');
  await item.waitFor();
  await shot(page, 'open-in-app-390.png');
  await item.click();
  const host = new URL(page.url()).hostname;
  assert.deepEqual(await page.evaluate(() => (window as unknown as { __opened: string[] }).__opened), [`agenthub://${host}/${w.uid}?view=gui`]);
  await ctx.close();

  // No app signed in to this host, or not an Apple device: nothing offered.
  for (const [native, device] of [[false, devices['iPhone 15']], [true, devices['Pixel 7']]] as const) {
    const other = await open(native, device);
    await other.page.waitForTimeout(500);
    assert.equal((await menuEntries(other.page)).all.includes('Open in Agent House'), false, `${device.userAgent.slice(0, 40)} native=${native}`);
    await other.ctx.close();
  }
});
