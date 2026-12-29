// A press while one page changes to the next (web/pageChange.ts): on what stands through the change
// it goes where it was aimed, and the second of a double tap reaches nothing on the next page.
//
// Real page → disposable host (tmux shells only, no agent) → Chromium. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Locator, type Page } from 'playwright-core';
import { cleanup, startAh, type Ah } from '../helpers.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';

let ah: Ah;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-chg-'));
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
  ah.tmux('new-session', '-d', '-s', 'chg', '-n', 'alpha');
  ah.tmux('new-window', '-t', 'chg', '-n', 'bravo');
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** The page, its changes slowed so that a press falls inside one however busy the machine is. */
async function open(options: BrowserContextOptions) {
  const ctx = await browser.newContext(options);
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  await page.addInitScript(() => {
    localStorage.setItem('ah.inbox.quiet', 'open');
    const w = window as unknown as { changes: number; clicks: string[]; left: string[]; hold?: number };
    w.changes = 0;
    w.left = [];
    w.clicks = [];
    const start = document.startViewTransition?.bind(document);
    // The browser calls back once it has its picture of the page you leave: what stood there then.
    const pictured = (cb: () => void) => () => (w.left.push(document.querySelector('.session-body') ? 'session' : 'list'), cb());
    if (start) document.startViewTransition = ((go: () => void, cb = pictured(go)) => (w.changes++, start(w.hold ? () => new Promise<void>((r) => setTimeout(() => r(cb()), w.hold)) : cb))) as typeof document.startViewTransition;
    // What a click reached: heard on its way down, as the page it was on may be gone by the way up.
    document.addEventListener('click', (e) => (e.target as Element).closest('.main') && w.clicks.push((e.target as Element).className.toString()), true);
  });
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Animation.enable');
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.15 });
  return { page, ctx };
}

const middle = async (l: Locator) => {
  const b = (await l.boundingBox())!;
  return [b.x + b.width / 2, b.y + b.height / 2] as const;
};
const isChanging = (page: Page) => page.waitForFunction(() => 'vtRun' in document.documentElement.dataset, null, { polling: 'raf' });
/** The next page is in place and still arriving. For a moment before that the browser is taking the old one's
 *  picture, and what only the next page has (its Back) isn't there to be pressed. */
const isArriving = (page: Page) => page.waitForFunction(() => 'vtRun' in document.documentElement.dataset && !!document.querySelector('.main [data-back]'), null, { polling: 'raf' });
const settled = (page: Page) => page.waitForFunction(() => !('vtRun' in document.documentElement.dataset));
const seen = (page: Page) => page.evaluate(() => { const w = window as unknown as { changes: number; clicks: string[] }; return { changes: w.changes, clicks: w.clicks }; });

test('computer: a click on the sidebar while the page changes goes where it was aimed', { skip, timeout: 60_000 }, async () => {
  const { page, ctx } = await open({ viewport: { width: 1280, height: 800 } });
  const nav = (name: string) => page.locator('.nav-item', { hasText: name });
  await nav('Notes').waitFor();
  const jobs = await middle(nav('Jobs'));
  await page.mouse.click(...(await middle(nav('Notes'))));
  await isChanging(page);
  await page.mouse.click(...jobs);
  await page.waitForFunction(() => location.hash === '#jobs');
  await settled(page);
  assert.equal(await page.locator('.nav-item.on').innerText(), 'Jobs');
  assert.equal((await seen(page)).changes, 2, 'one change for each click, no more');
  await ctx.close();
});

test('computer: the row beside the one clicked is no double click, however near', { skip, timeout: 60_000 }, async () => {
  const { page, ctx } = await open({ viewport: { width: 1280, height: 800 } });
  const items = page.locator('.nav-item');
  await items.first().waitFor();
  const boxes = await items.evaluateAll((all) => all.map((el) => el.getBoundingClientRect()).map((b) => ({ x: b.x, top: b.top, bottom: b.bottom })));
  const names = (await items.allInnerTexts()).map((t) => t.split('\n')[0]);
  const [notes, jobs] = [names.indexOf('Notes'), names.indexOf('Jobs')];
  const down = jobs > notes;
  assert.equal(Math.abs(jobs - notes), 1, names.join(', '));
  const x = boxes[notes].x + 20;
  await page.mouse.click(x, down ? boxes[notes].bottom - 4 : boxes[notes].top + 4);
  await isChanging(page);
  await page.mouse.click(x, down ? boxes[jobs].top + 4 : boxes[jobs].bottom - 4);
  await page.waitForFunction(() => location.hash === '#jobs');
  await ctx.close();
});

test("phone: a tab tapped while the page changes is the one you're on", { skip, timeout: 60_000 }, async () => {
  const { page, ctx } = await open({ ...devices['iPhone 15 Pro'] });
  const tab = (name: string) => page.locator('.tabbar button', { hasText: name });
  await tab('Review').waitFor();
  const inbox = await middle(tab('Inbox'));
  await page.touchscreen.tap(...(await middle(tab('Review'))));
  await isChanging(page);
  await page.touchscreen.tap(...inbox);
  await page.waitForFunction(() => document.querySelector('.tabbar [aria-current=page]')?.textContent?.includes('Inbox') && !location.hash.includes('review'));
  await settled(page);
  assert.match(await page.locator('.main .page-title').first().innerText(), /Inbox/);
  assert.equal((await seen(page)).changes, 2);
  await ctx.close();
});

test("phone: a tab pressed before the next page is in place is the one you're on", { skip, timeout: 60_000 }, async () => {
  const { page, ctx } = await open({ ...devices['iPhone 15 Pro'] });
  const tab = (name: string) => page.locator('.tabbar button', { hasText: name });
  await tab('Review').waitFor();
  const inbox = await middle(tab('Inbox'));
  // The browser is slow to take the old page's picture. A mouse: Chromium keeps a touch until it has.
  await page.evaluate(() => void ((window as unknown as { hold: number }).hold = 3000));
  await page.mouse.click(...(await middle(tab('Review'))));
  await isChanging(page);
  assert.match(await page.locator('.main .page-title').first().innerText(), /Inbox/, 'not yet in place');
  await page.mouse.click(...inbox);
  await settled(page);
  await page.waitForFunction(() => document.querySelector('.tabbar [aria-current=page]')?.textContent?.includes('Inbox') && !location.hash.includes('review'));
  assert.match(await page.locator('.main .page-title').first().innerText(), /Inbox/);
  await ctx.close();
});

test('phone: Back tapped while a session still slides in goes back', { skip, timeout: 60_000 }, async () => {
  const { page, ctx } = await open({ ...devices['iPhone 15 Pro'] });
  const row = page.locator('.row', { hasText: 'alpha' }).first();
  await row.waitFor();
  // Where Back will be: from a session opened and left once.
  await row.tap();
  const back = page.locator('[data-back]:visible').first();
  await back.waitFor();
  await settled(page);
  const at = await middle(back);
  await page.touchscreen.tap(...at);
  await row.waitFor();
  await settled(page);
  await page.waitForTimeout(400);
  await page.touchscreen.tap(...(await middle(row)));
  await isArriving(page);
  await page.touchscreen.tap(...at);
  await row.waitFor();
  await settled(page);
  assert.equal(await page.locator('[data-back]:visible').count(), 0, 'still in the session');
  await ctx.close();
});

// At the screen's edge, where a swipe back may start, the click is ah's own (web/edges.ts), not the browser's.
test('iPad: the button at the screen’s edge that shows the sidebar, tapped while the page changes, shows it', { skip, timeout: 60_000 }, async () => {
  const { page, ctx } = await open({ ...devices['iPad Pro 11'], viewport: { width: 820, height: 1180 } });
  const at = await middle(page.getByRole('button', { name: 'Show sidebar' }));
  assert.ok(at[0] <= 28, `at the edge: ${at[0]}`);
  await page.evaluate(() => { location.hash = '#jobs'; });
  await isChanging(page);
  await page.touchscreen.tap(...at);
  await page.getByRole('button', { name: 'Hide sidebar' }).waitFor({ timeout: 5000 });
  await ctx.close();
});

test('phone: Back tapped at the screen’s edge while a session still slides in goes back, and a second tap opens nothing', { skip, timeout: 60_000 }, async () => {
  const { page, ctx } = await open({ ...devices['iPhone 15 Pro'] });
  const row = page.locator('.row', { hasText: 'alpha' }).first();
  await row.waitFor();
  await row.tap();
  const back = page.locator('[data-back]:visible').first();
  await back.waitFor();
  await settled(page);
  const b = (await back.boundingBox())!;
  const at = [b.x + 4, b.y + b.height / 2] as const;
  assert.ok(at[0] <= 28, `at the edge: ${at[0]}`);
  await page.touchscreen.tap(...at);
  await page.touchscreen.tap(at[0] + 2, at[1] + 2);
  await row.waitFor();
  await settled(page);
  await page.waitForTimeout(600);
  assert.equal((await seen(page)).clicks.length, 2, 'the row, then Back, and nothing after');
  await page.touchscreen.tap(...(await middle(row)));
  await isChanging(page);
  await page.touchscreen.tap(...at);
  await row.waitFor({ timeout: 5000 });
  await settled(page);
  assert.equal(await page.locator('[data-back]:visible').count(), 0, 'still in the session');
  await ctx.close();
});

for (const reducedMotion of ['no-preference', 'reduce'] as const)
  test(`phone: the second of a double tap reaches nothing on the next page (${reducedMotion === 'reduce' ? 'Reduce Motion' : 'the change shown'})`, { skip, timeout: 60_000 }, async () => {
    const { page, ctx } = await open({ ...devices['iPhone 15 Pro'], reducedMotion });
    const row = page.locator('.row', { hasText: 'alpha' }).first();
    await row.waitFor();
    const at = await middle(row);
    await page.touchscreen.tap(...at);
    await page.touchscreen.tap(at[0] + 3, at[1] + 2);
    await page.locator('[data-back]:visible').first().waitFor();
    await settled(page);
    assert.equal((await seen(page)).clicks.length, 1, 'only the row was tapped');
    // A tap after that is a tap.
    await page.waitForTimeout(300);
    await page.locator('[data-back]:visible').first().tap();
    await row.waitFor();
    await ctx.close();
  });

// A press may end without a click: dragged off, scrolled, held for a menu. What was decided about it ends with it.
for (const [what, on] of [['the second of a double tap', 'the row'], ['a press handed on to Back', 'Back']] as const)
  test(`phone: ${what}, dragged off, leaves Enter to the button it's on`, { skip, timeout: 60_000 }, async () => {
    const { page, ctx } = await open({ ...devices['iPhone 15 Pro'] });
    const row = page.locator('.row', { hasText: 'alpha' }).first();
    await row.waitFor();
    const back = page.locator('[data-back]:visible').first();
    let at = await middle(row);
    if (on === 'Back') {
      await row.tap();
      await back.waitFor();
      await settled(page);
      const there = await middle(back);
      await back.tap();
      await row.waitFor();
      await settled(page);
      await page.waitForTimeout(400);
      await page.touchscreen.tap(...(await middle(row)));
      at = there;
    } else await page.touchscreen.tap(...at);
    await (on === 'Back' ? isArriving : isChanging)(page);
    const cdp = await ctx.newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: at[0], y, id: 1 }] });
    await touch('touchStart', at[1]);
    for (let i = 1; i <= 6; i++) await touch('touchMove', at[1] + i * 20);
    await touch('touchEnd');
    await settled(page);
    const more = page.locator('[aria-label="More"]:visible').first();
    await more.waitFor();
    await more.focus();
    await page.keyboard.press('Enter');
    await page.locator('.action-sheet').waitFor();
    await ctx.close();
  });

test("a control still there under the finger is pressed again; what came in its place isn't, nor what covers it", { skip, timeout: 30_000 }, async () => {
  const page = await browser.newPage();
  // As plain script: without its one import, which only a letter with Option asks (letters-after-a-switch.test.ts).
  const code = stripTypeScriptTypes(readFileSync(join(ROOT, 'web/pageChange.ts'), 'utf8')).replace(/^import .*$/m, '').replaceAll('export ', '');
  const heard = async (shown: boolean, then: 'stays' | 'goes' | 'is covered') => {
    await page.setContent('<!doctype html><body style="margin:0"><div class="main" style="height:300px"><button id="next" style="position:absolute;left:20px;top:20px;width:90px;height:40px">Next</button></div>');
    await page.evaluate(
      ({ code, shown, then }) => {
        const w = window as unknown as { heard: string[]; stop?: AbortController };
        w.heard = [];
        const { changing } = new Function(`${code}; return { changing };`)() as { changing: (land: () => void, end: (() => void) | null) => () => void };
        document.addEventListener('click', (e) => w.heard.push((e.target as Element).id));
        const next = document.querySelector<HTMLElement>('#next')!;
        next.addEventListener('click', () => {
          const other = document.createElement('button');
          other.id = 'other';
          other.style.cssText = next.style.cssText + ';z-index:1';
          // As the browser has it while a change is shown: a press reaches nothing on the page.
          if (shown) document.body.style.pointerEvents = 'none';
          const over = changing(() => {}, shown ? () => (over(), (document.body.style.pointerEvents = '')) : null);
          if (then === 'goes') next.replaceWith(other);
          if (then === 'is covered') next.after(other);
        });
      },
      { code, shown, then },
    );
    await page.mouse.click(60, 40);
    await page.mouse.click(62, 41);
    const all = await page.evaluate(() => (window as unknown as { heard: string[] }).heard);
    await page.goto('about:blank');
    return all.filter(Boolean);
  };
  for (const shown of [false, true]) {
    assert.deepEqual(await heard(shown, 'stays'), ['next', 'next'], `stays, shown: ${shown}`);
    assert.deepEqual(await heard(shown, 'goes'), ['next'], `goes, shown: ${shown}`);
    assert.deepEqual(await heard(shown, 'is covered'), ['next'], `is covered, shown: ${shown}`);
  }
  await page.close();
});

for (const [phone, how] of [[true, "the page's own Back"], [true, "the browser's Back"], [false, "the browser's Back"]] as const) test(`${phone ? 'phone' : 'computer'}: by ${how} it's the session that leaves, not a second list`, { skip, timeout: 60_000 }, async () => {
  const { page, ctx } = await open(phone ? { ...devices['iPhone 15 Pro'] } : { viewport: { width: 1280, height: 800 } });
  await page.locator('.main a.row', { hasText: 'alpha' }).click();
  await page.locator('.session-body').waitFor();
  await settled(page);
  if (how === "the browser's Back") await page.evaluate(() => history.back());
  else await page.locator('.main [data-back]').tap();
  await page.locator('.main .mission-inbox').waitFor();
  await settled(page);
  assert.deepEqual(await page.evaluate(() => (window as unknown as { left: string[] }).left), ['list', 'session']);
  assert.equal((await seen(page)).changes, 2);
  await ctx.close();
});
