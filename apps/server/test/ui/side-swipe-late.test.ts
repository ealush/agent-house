// The sidebar that slides over a tablet's page has its swipe in a part of its own (web/sideSwipe.ts), fetched once the
// page is idle. The first swipe of all, with that part there, 600 ms late, never to be had, and failing once: a finger
// may find nothing happening, but the sidebar never stands half open, nothing else opens or scrolls, no tap is lost,
// no swipe starts by itself as the part comes, and the page never loads again for it.
// And a drag of it broken off before the finger lifts: the sidebar comes to rest, open or shut, never half out.
//
// Real page → disposable host (tmux shells only, no agent) → Chromium. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser } from 'playwright-core';
import { cleanup, startAh, until, type Ah } from '../helpers.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const T = { skip, timeout: 60_000 };

let ah: Ah;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-late-'));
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
  ah.tmux('new-session', '-d', '-s', 'late', '-n', 'alpha');
  ah.tmux('new-window', '-t', 'late', '-n', 'beta');
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** When the part comes: at once, that many ms after it's asked for, only when let, never, or not the first time. */
type Way = 'at once' | 600 | 'when let' | 'never' | 'failing once';
type Seen = { from: number[]; held: boolean[]; scrolled: number; clicks: number; same: boolean };

/** An upright iPad with the Inbox on it, opened over a session's page: Safari's own swipe back would go there. */
async function open(way: Way) {
  const ctx = await browser.newContext({ ...devices['iPad Pro 11'] });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let asked = 0;
  let given = 0;
  let part = '';
  let letCome = () => {};
  const may = new Promise<void>((resolve) => (letCome = resolve));
  await ctx.route('**/assets/sideSwipe-*.js', async (route) => {
    asked++;
    part = route.request().url();
    if (way === 600) await new Promise((r) => setTimeout(r, 600));
    if (way === 'when let') await may;
    if (way === 'never' || (way === 'failing once' && asked === 1)) return route.fulfill({ status: 404, body: 'Not there' });
    await route.continue().catch(() => {});
    given++;
  });
  await page.addInitScript(() => {
    for (const end of ['touchend', 'touchcancel']) addEventListener(end, (e) => (window as unknown as { __deaf?: boolean }).__deaf && e.stopImmediatePropagation(), true);
  });
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'domcontentloaded' });
  const button = page.getByRole('button', { name: 'Show sidebar' });
  await button.waitFor();
  await page.evaluate(() => {
    // Every frame: how far out the sidebar is, 0 as it stands open. Every touch: whether the browser was kept off it.
    const seen: Seen = { from: [], held: [], scrolled: 0, clicks: 0, same: true };
    Object.assign(window, { __seen: seen });
    const tick = () => {
      const el = document.querySelector<HTMLElement>('.side-over');
      if (el) seen.from.push(Math.round(el.getBoundingClientRect().x));
      requestAnimationFrame(tick);
    };
    tick();
    addEventListener('touchstart', (e) => setTimeout(() => seen.held.push(e.defaultPrevented)), { capture: true, passive: true });
    addEventListener('scroll', () => seen.scrolled++, true);
    addEventListener('click', () => seen.clicks++, true);
  });
  const over = page.locator('.side-over');
  const cdp = await ctx.newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number, y = 500) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y, id: 1 }] });
  const drag = async (from: number, to: number, halfway?: () => Promise<unknown>) => {
    await touch('touchStart', from);
    for (let i = 1; i <= 10; i++) {
      await touch('touchMove', from + ((to - from) * i) / 10);
      await page.waitForTimeout(16);
      if (i === 5) await halfway?.();
    }
    await touch('touchEnd');
  };
  /** A finger's tap, by touch alone: what's under it hears a click only if nobody took it. */
  const tap = async (x: number, y: number) => {
    await touch('touchStart', x, y);
    await touch('touchEnd');
  };
  const seen = () => page.evaluate(() => (window as unknown as { __seen?: Seen }).__seen ?? null);
  const still = async () => {
    await page.waitForTimeout(500);
    await over.evaluateAll((all) => Promise.all(all.flatMap((e) => e.getAnimations().map((a) => a.finished.catch(() => {})))).then(() => undefined));
  };
  /** The page has asked for the part itself, and it's here and running: the same file, asked for once more, is that one. */
  const here = async () => {
    await until(async () => given > 0, 10_000, 'the part, asked for by the page itself');
    await page.evaluate(async (part) => {
      await import(part);
      await new Promise(requestAnimationFrame);
    }, part);
  };
  /** Nothing came of it: no sidebar, not for a frame, and all else as it was. */
  const nothing = async (what: string) => {
    await still();
    const s = await seen();
    assert.ok(s, `${what}: the page didn't load again`);
    assert.deepEqual([s.from, s.scrolled, s.clicks], [[], 0, 0], `${what}: [the sidebar's place in any frame, scrolls, clicks]`);
    assert.equal(await page.evaluate(() => location.hash), '', `${what}: still in the Inbox`);
    assert.ok(s.held.length > 0 && s.held.every(Boolean), `${what}: the browser's own swipe is kept off (${s.held})`);
  };
  /** All the way out, at rest. */
  const whole = async (what: string) => {
    await over.waitFor();
    await still();
    assert.equal(await over.count(), 1, what);
    assert.equal(Math.round((await over.boundingBox())!.x), 0, `${what}: all of it`);
  };
  return { ctx, page, cdp, errors, over, button, touch, drag, tap, seen, still, here, nothing, whole, letCome, asked: () => asked, given: () => given };
}

test('its swipe is there: the first one of all brings the sidebar', T, async () => {
  const at = await open('at once');
  await at.here();
  await at.drag(6, 260);
  await at.whole('the first swipe');
  assert.deepEqual(at.errors, []);
  await at.ctx.close();
});

test('600 ms late: a swipe before it either brings all of the sidebar or none, and the next one brings it', T, async () => {
  const at = await open(600);
  await at.drag(6, 260);
  await at.still();
  if (await at.over.count()) await at.whole('the first swipe');
  else {
    await at.nothing('the first swipe');
    await at.here();
    await at.drag(6, 260);
    await at.whole('the second swipe');
  }
  assert.deepEqual(at.errors, []);
  await at.ctx.close();
});

test('it comes with the finger halfway: that swipe stays nothing, and the next one brings the sidebar', T, async () => {
  const at = await open('when let');
  await until(async () => at.asked() > 0, 10_000, 'the part is asked for before any finger');
  await at.drag(6, 260);
  await at.nothing('a swipe in the wait');
  await at.drag(6, 260, async () => {
    at.letCome();
    await at.here();
  });
  await at.nothing('a swipe it came into');
  await at.drag(6, 260);
  await at.whole('the next swipe');
  assert.deepEqual(at.errors, []);
  await at.ctx.close();
});

for (const way of ['when let', 'never', 'failing once'] as const)
  test(`${way === 'when let' ? 'in the wait' : way}: no tap is lost, the button and Escape bring it and put it away, and a finger on it moves nothing`, T, async () => {
    const at = await open(way);
    await until(async () => at.asked() > 0, 10_000, 'the part is asked for');
    await at.drag(6, 260);
    await at.nothing('the first swipe');
    // In the edge's own strip too, where the touch was taken from the browser.
    const b = (await at.button.boundingBox())!;
    for (const x of [Math.max(b.x + 3, 20), b.x + b.width / 2]) {
      await at.tap(x, b.y + b.height / 2);
      await at.whole(`a tap on its button at ${x}`);
      // Across it and off to the left, as to put it away: it stays, whole, and the row under the finger isn't pressed.
      const row = (await at.over.locator('.side-session').first().boundingBox())!;
      const y = row.y + row.height / 2;
      await at.touch('touchStart', 200, y);
      for (const to of [180, 140, 90, 40]) await at.touch('touchMove', to, y), await at.page.waitForTimeout(16);
      await at.touch('touchEnd');
      await at.whole('a drag to the left across it');
      assert.equal(await at.page.evaluate(() => location.hash), '', 'no session opened');
      await at.page.keyboard.press('Escape');
      await at.over.waitFor({ state: 'detached' });
    }
    // The dimmed page puts it away, and a row opens its session, as ever.
    await at.tap(b.x + b.width / 2, b.y + b.height / 2);
    await at.whole('the button again');
    await at.tap(780, 600);
    await at.over.waitFor({ state: 'detached' });
    await at.tap(b.x + b.width / 2, b.y + b.height / 2);
    await at.whole('and again');
    const row = (await at.over.locator('.side-session').first().boundingBox())!;
    await at.tap(row.x + 60, row.y + row.height / 2);
    await at.over.waitFor({ state: 'detached' });
    assert.notEqual(await at.page.evaluate(() => location.hash), '', 'a tap on a row opens its session');
    assert.ok(await at.seen(), "the page didn't load again");
    if (way === 'failing once') {
      // Asked for again as you go on, five seconds apart. (Chromium before 159 keeps a failed file for as long as the page is open: there it's `never`.)
      await at.page.waitForTimeout(5200);
      await at.tap(700, 5);
      await at.page.waitForTimeout(500);
      if (at.given()) await at.here();
      await at.drag(6, 260);
      await at.still();
      if (at.given()) await at.whole('a swipe once it came');
      else assert.equal(await at.over.count(), 0);
    }
    assert.deepEqual(at.errors, []);
    await at.ctx.close();
  });

/** What can break a drag off, and whether the finger's own lift is still heard after it. */
const BREAKS = {
  'a second finger touches': async (at: Open, x: number) => {
    await at.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: 500, id: 1 }, { x: 600, y: 700, id: 2 }] });
    await at.still();
    await at.touch('touchEnd');
  },
  'a call comes in': (at: Open) => at.cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] }),
  // Its lift is never heard.
  'the app goes to the back': async (at: Open) => {
    for (const hidden of [true, false]) {
      await at.page.evaluate((hidden) => {
        Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
        Object.defineProperty(document, 'visibilityState', { value: hidden ? 'hidden' : 'visible', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      }, hidden);
      // The system has taken the finger, and said so to nobody.
      if (hidden) await at.page.evaluate(() => Object.assign(window, { __deaf: true })), await at.touch('touchEnd');
      await at.page.waitForTimeout(100);
    }
    await at.page.evaluate(() => Object.assign(window, { __deaf: false }));
  },
  'the page changes under it': async (at: Open) => {
    await at.page.evaluate(() => {
      location.hash = '#notes';
      document.getElementById('touched')?.remove();
    });
    await at.page.waitForTimeout(400);
    await at.touch('touchEnd');
    await at.still();
    await at.page.evaluate(() => (location.hash = ''));
  },
  'the tablet is turned, and back': async (at: Open) => {
    const { width, height } = at.page.viewportSize()!;
    await at.page.setViewportSize({ width: height, height: width });
    await at.over.waitFor({ state: 'detached' });
    await at.touch('touchEnd');
    await at.page.setViewportSize({ width, height });
  },
  'the tablet is turned as it settles': async (at: Open) => {
    const { width, height } = at.page.viewportSize()!;
    await at.cdp.send('Animation.enable');
    await at.cdp.send('Animation.setPlaybackRate', { playbackRate: 0.05 });
    await at.touch('touchEnd');
    await at.page.waitForTimeout(100);
    assert.equal(await at.over.evaluate((el) => el.getAnimations().some((a) => a.playState === 'running')), true, 'still settling');
    await at.page.setViewportSize({ width: height, height: width });
    await at.over.waitFor({ state: 'detached' });
    await at.cdp.send('Animation.setPlaybackRate', { playbackRate: 1 });
    await at.page.setViewportSize({ width, height });
  },
} satisfies Record<string, (at: Open, x: number) => Promise<unknown>>;
type Open = Awaited<ReturnType<typeof open>>;

for (const [what, broken] of Object.entries(BREAKS))
  test(`dragged, and ${what}: the sidebar comes to rest, open or shut by where it stood`, T, async () => {
    for (const way of ['in', 'out'] as const) for (const shown of [0.25, 0.75]) {
      const says = `${way}, ${shown * 100}% of it out`;
      const at = await open('at once');
      await at.here();
      await at.button.tap();
      await at.whole('its button');
      const wide = (await at.over.boundingBox())!.width;
      if (way === 'in') {
        await at.page.keyboard.press('Escape');
        await at.over.waitFor({ state: 'detached' });
      }
      const from = way === 'in' ? 6 : wide - 10, to = way === 'in' ? wide * shown : from - wide * (1 - shown);
      // The page that goes takes along what was touched.
      if (what.startsWith('the page')) await at.page.evaluate((x) => {
        const strip = Object.assign(document.createElement('div'), { id: 'touched' });
        strip.style.cssText = `position: fixed; z-index: 99; left: ${x - 6}px; top: 450px; width: 12px; height: 100px`;
        (document.querySelector('.side-over') ?? document.querySelector('main')!).append(strip);
      }, from);
      if (what.startsWith('the page')) assert.equal(await at.page.evaluate((x) => document.elementFromPoint(x, 500)?.id, from), 'touched', says);
      await at.touch('touchStart', from);
      for (let i = 1; i <= 8; i++) {
        await at.touch('touchMove', from + ((to - from) * i) / 8);
        await at.page.waitForTimeout(16);
      }
      const out = 1 + (await at.over.boundingBox())!.x / wide;
      assert.ok(Math.abs(out - shown) < 0.05, `${says}: ${out.toFixed(2)} of it before`);
      await broken(at, to);
      await at.still();
      // Turned to where the sidebar has its own place, the one over the page is put away, as an open one is.
      const stays = shown > 0.5 && !what.startsWith('the tablet');
      if (stays) {
        await at.whole(says);
        assert.ok(await at.page.locator('main[inert], [inert] main').count(), `${says}: the page under it is out of reach`);
        // The dimmed page puts it away, and Escape.
        if (way === 'in') await at.tap(780, 600);
        else await at.page.keyboard.press('Escape');
        await at.over.waitFor({ state: 'detached' });
      } else assert.equal(await at.over.count(), 0, `${says}: put away`);
      // Nothing of the drag is left: its button is within reach, and a swipe goes as ever.
      const b = (await at.button.boundingBox())!;
      await at.tap(b.x + b.width / 2, b.y + b.height / 2);
      await at.whole(`${says}, then its button`);
      await at.page.keyboard.press('Escape');
      await at.over.waitFor({ state: 'detached' });
      await at.drag(6, 260);
      await at.whole(`${says}, then a swipe`);
      const row = (await at.over.locator('.side-session').first().boundingBox())!;
      await at.tap(row.x + 60, row.y + row.height / 2);
      await at.over.waitFor({ state: 'detached' });
      assert.notEqual(await at.page.evaluate(() => location.hash), '', `${says}: a tap on a row opens its session`);
      assert.deepEqual(at.errors, []);
      await at.ctx.close();
    }
  });
