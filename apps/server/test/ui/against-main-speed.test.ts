// Typing and scrolling in a conversation of 120 long turns, this page against main's: a movement is paid for by
// everything that lies on the same page, and a budget with room for a shared runner doesn't show the first few
// milliseconds of it. Two builds, one host, the same transcript; the pages take turns, so whatever else this
// machine does falls on both. AH_UI_MAIN=<main's dist> (and AH_UI_DIST=<this one's>), or it isn't run: one checkout
// has no second build. composer-speed.test.ts holds the page alone, on every run.
//
// What's compared is the work the browser did (its own count of the main thread's time in tasks), not the time
// that passed, and how many elements it styled for one key, one step of the wheel: that count doesn't know how fast the machine is.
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
const MAIN = process.env.AH_UI_MAIN ? resolve(root, process.env.AH_UI_MAIN) : '';
const skip = !chrome ? 'no Chromium' : MAIN ? false : 'set AH_UI_MAIN to a build of main';
/** So much more work than main's is noise: a share of it, and a little for what's next to nothing. */
const MORE = 1.1;
const MORE_MS = 0.25;
const ROUNDS = 7;

let ah: Ah;
let browser: Browser;
let scratch: string;
let uid: string;
let mine = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-main-'));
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
const TEXT = 'so the inbox stays quick while typing';
const DOES = {
  /** One key, of a sentence typed quickly. */
  key: async ({ page }: Side) => {
    await box(page).focus();
    await page.keyboard.type(TEXT, { delay: 40 });
    await page.waitForTimeout(200);
    return TEXT.length;
  },
  /** One step of the wheel, up through the conversation and down again. */
  scroll: async ({ page }: Side) => {
    const r = (await page.locator('.gui-scroll').first().boundingBox())!;
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 3);
    for (let i = 0; i < 40; i++) {
      await page.mouse.wheel(0, i < 20 ? -500 : 500);
      await page.waitForTimeout(25);
    }
    await page.waitForTimeout(300);
    return 40;
  },
};
type Doing = keyof typeof DOES;
/** The main thread's work for one of them, ms. */
async function work(side: Side, what: Doing): Promise<number> {
  const spent = async () => (await side.cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration')!.value * 1000;
  const was = await spent();
  const n = await DOES[what](side);
  const ms = ((await spent()) - was) / n;
  if (what === 'key') await box(side.page).fill('');
  return ms;
}
/** The most elements the browser styled at once meanwhile. */
async function styled(side: Side, what: Doing): Promise<number> {
  const events: Array<{ name: string; args?: { elementCount?: number } }> = [];
  const take = (e: { value: unknown[] }) => void events.push(...(e.value as typeof events));
  side.cdp.on('Tracing.dataCollected', take);
  await side.cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline'] } });
  await DOES[what](side);
  const done = new Promise((r) => side.cdp.once('Tracing.tracingComplete', r));
  await side.cdp.send('Tracing.end');
  await done;
  side.cdp.off('Tracing.dataCollected', take);
  if (what === 'key') await box(side.page).fill('');
  return Math.max(0, ...events.filter((e) => e.name === 'UpdateLayoutTree').map((e) => e.args?.elementCount ?? 0));
}
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const r2 = (n: number) => Math.round(n * 100) / 100;

for (const [on, options, cpu] of [
  ['computer', { viewport: { width: 1440, height: 900 } }, 1],
  ['phone at 4× CPU', { ...devices['iPhone 15 Pro'], viewport: { width: 390, height: 844 } }, 4],
] as const)
  test(`${on}: typing and scrolling in 120 long turns take no more work than on main`, { skip, timeout: 600_000 }, async () => {
    const sides = { main: await openLong(MAIN, options, cpu), here: await openLong(mine, options, cpu) };
    try {
      const wrong: string[] = [];
      for (const what of Object.keys(DOES) as Doing[]) {
        const took = { main: [] as number[], here: [] as number[] };
        for (let i = 0; i <= ROUNDS; i++) for (const side of i % 2 ? (['main', 'here'] as const) : (['here', 'main'] as const)) {
          const ms = await work(sides[side], what);
          // The first of each is the page finding its feet.
          if (i) took[side].push(ms);
        }
        const [was, is] = [median(took.main), median(took.here)];
        const [wasAll, isAll] = [await styled(sides.main, what), await styled(sides.here, what)];
        console.log(`against main, ${on}, ${what}: ${r2(was)} ms there, ${r2(is)} here (${took.main.map(r2)} | ${took.here.map(r2)}); styled at once ${wasAll} there, ${isAll} here`);
        if (is > was * MORE + MORE_MS) wrong.push(`${what}: ${r2(is)} ms of work, ${r2(was)} on main`);
        if (isAll > Math.max(wasAll * 1.5, wasAll + 60)) wrong.push(`${what}: ${isAll} elements styled at once, ${wasAll} on main`);
      }
      assert.deepEqual(wrong, []);
      assert.deepEqual([sides.main.errors, sides.here.errors], [[], []]);
    } finally {
      await sides.main.close();
      await sides.here.close();
    }
  });
