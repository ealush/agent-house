// The first letter in a conversation of 120 long turns, and the box emptied: the browser styles the box and what's
// round it, never the conversation. One rule is enough to break it, also one for a page that isn't on screen
// (":has(.x) > :not(.y)" can mean any element). The count doesn't know how fast the machine is.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type CDPSession, type Page } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { withoutWorker } from './withoutWorker.ts';
import { chrome } from './reviewHost.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const skip = !chrome && 'no Chromium';
let ah: Ah;
let browser: Browser;
let scratch: string;
let uid: string;
let mine = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-first-'));
  if (!mine) {
    mine = join(scratch, 'dist');
    execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', mine, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  }
  const agent = join(root, 'test/fixtures/long-transcript-agent.js');
  ah = await startAh({ auth: { mode: 'off' }, idleAfter: 2, presets: [{ id: 'claude', name: 'Claude', command: `exec ${process.execPath} ${agent}`, match: '^node$', feed: 'claude' }] });
  const files = join(ah.dir, 'files', 'project');
  mkdirSync(files, { recursive: true });
  const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: files, label: 'Long conversation' } });
  assert.equal(made.status, 201, made.body);
  uid = made.json().uid;
  await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.some((w: { uid: string; harnessId?: string; status: string }) => w.uid === uid && w.harnessId && w.status !== 'busy'), 30_000, 'the transcript');
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
});
after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

type Side = { page: Page; cdp: CDPSession; close: () => Promise<void>; errors: string[] };
async function openLong(dist: string, options: BrowserContextOptions, cpu: number): Promise<Side> {
  const ctx = await browser.newContext(options);
  await ctx.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  // The page is this build's; all it asks the host for is the host's.
  await ctx.route((url) => url.port === String(ah.port) && !url.pathname.startsWith('/api'), (route) => {
    const path = join(dist, new URL(route.request().url()).pathname === '/' ? 'index.html' : new URL(route.request().url()).pathname);
    return existsSync(path) ? route.fulfill({ path }) : route.fulfill({ status: 404, body: '' });
  });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await page.locator('.msg:visible').first().waitFor({ timeout: 60_000 });
  for (let last = -1, n = 0, end = Date.now() + 60_000; n !== last && Date.now() < end; ) {
    last = n;
    await page.waitForTimeout(1500);
    n = await page.locator('.msg').count();
  }
  const cdp = await ctx.newCDPSession(page);
  if (cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  await cdp.send('Performance.enable');
  return { page, cdp, errors, close: () => ctx.close() };
}

const box = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });
/** The most elements styled at once while `go` runs. */
async function styled({ page, cdp }: Side, go: () => Promise<unknown>): Promise<number> {
  const events: Array<{ name: string; args?: { elementCount?: number } }> = [];
  const take = (e: { value: unknown[] }) => void events.push(...(e.value as typeof events));
  cdp.on('Tracing.dataCollected', take);
  await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline'] } });
  await go();
  await page.waitForTimeout(450);
  const done = new Promise((r) => cdp.once('Tracing.tracingComplete', r));
  await cdp.send('Tracing.end');
  await done;
  cdp.off('Tracing.dataCollected', take);
  return Math.max(0, ...events.filter((e) => e.name === 'UpdateLayoutTree').map((e) => e.args?.elementCount ?? 0));
}

for (const [on, options] of [
  ['computer', { viewport: { width: 1440, height: 900 } }],
  ['phone', { ...devices['iPhone 15 Pro'], viewport: { width: 390, height: 844 } }],
] as const)
  test(`${on}: the first letter and the box emptied style the box, not the conversation`, { skip, timeout: 120_000 }, async () => {
    const side = await openLong(mine, options, 1);
    try {
      const { page } = side;
      const all = await page.evaluate(() => document.querySelectorAll('*').length);
      assert.ok(all > 5000, `a long conversation is on the page (${all} elements)`);
      await box(page).focus();
      await page.waitForTimeout(300);
      const first = await styled(side, () => page.keyboard.type('a'));
      const gone = await styled(side, () => page.keyboard.press('Backspace'));
      console.log(`${on}: of ${all} elements, styled for the first letter ${first}, for the last one gone ${gone}`);
      assert.ok(first > 0 && gone > 0, 'the browser said what it styled');
      assert.ok(first < 1000, `the first letter styles the box, not the conversation: ${first} of ${all}`);
      assert.ok(gone < 1000, `nor does emptying it: ${gone} of ${all}`);
      assert.deepEqual(side.errors, []);
    } finally {
      await side.close();
    }
  });
