// Turned round halfway: a dialog, a phone's sheet, the sidebar over a narrow page and a picture go on
// from where they're seen, and a finger can catch them on their way (web/sheet.tsx, useSideSwipe.ts,
// gui/Gallery.tsx). Measured frame by frame, the page's animations slowed so that a leap shows.
//
// Real page → disposable host (tmux shells only, no agent) → Chromium. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type CDPSession, type Locator, type Page } from 'playwright-core';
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
  scratch = mkdtempSync(join(tmpdir(), 'ah-half-'));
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
  ah.tmux('new-session', '-d', '-s', 'half', '-n', 'alpha');
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

type Frame = { t: number; y: number; x: number; op: number; dim: number };
type Probe = { __half: { on: boolean; f: Frame[] } };

async function open(options: BrowserContextOptions) {
  const ctx = await browser.newContext(options);
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  await page.addInitScript(() => localStorage.setItem('ah.inbox.quiet', 'open'));
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Animation.enable');
  /** 1 is full speed. */
  const speed = (playbackRate: number) => cdp.send('Animation.setPlaybackRate', { playbackRate });
  return { ctx, page, cdp, speed };
}

/** Write down what the last `sel` looks like in every frame, from now until `frames`. */
const watch = (page: Page, sel: string, dimmed: string | null = null) =>
  page.evaluate(([s, d]) => {
    const w = window as unknown as Probe;
    const mine = (w.__half = { on: true, f: [] as Frame[] });
    const tick = () => {
      if (!mine.on) return;
      const el = [...document.querySelectorAll<HTMLElement>(s!)].at(-1);
      if (el) {
        const c = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        const dim = d === '::backdrop' ? getComputedStyle(el, d).opacity : d && document.querySelector(d) ? getComputedStyle([...document.querySelectorAll(d)].at(-1)!).opacity : '0';
        mine.f.push({ t: performance.now(), x: r.x, y: r.y, op: Number(c.opacity), dim: Number(dim) });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, [sel, dimmed]);
const frames = (page: Page) =>
  page.evaluate(() => {
    const p = (window as unknown as Probe).__half;
    p.on = false;
    return p.f;
  });
const now = (page: Page) => page.evaluate(() => performance.now());

/** Wait until the last `sel` is `part` of its way in. */
const partway = (page: Page, sel: string, part: number) =>
  page.waitForFunction(([s, q]) => {
    const a = [...document.querySelectorAll(s as string)].at(-1)?.getAnimations().find((x) => x.timeline === document.timeline);
    return !!a && Number(a.currentTime) / Number(a.effect!.getComputedTiming().endTime) >= (q as number);
  }, [sel, part] as const, { polling: 'raf' });

/** The furthest something went in one frame, as a list of values. */
const leap = (values: number[]) => values.slice(1).reduce((most, v, i) => Math.max(most, Math.abs(v - values[i])), 0);
/** The furthest it went up in one frame: a dialog flashing on, a sheet or sidebar leaping to where its motion would
 *  have ended. A busy machine skips frames, and that shows only the way it was going anyway. */
const flash = (values: number[]) => values.slice(1).reduce((most, v, i) => Math.max(most, v - values[i]), 0);
const since = (f: Frame[], from: number) => {
  const i = f.findIndex((x) => x.t > from);
  return i < 0 ? [] : f.slice(Math.max(0, i - 1));
};

const middle = async (l: Locator) => {
  const b = (await l.boundingBox())!;
  return [b.x + b.width / 2, b.y + b.height / 2] as const;
};
const touch = (cdp: CDPSession) => (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
const top = (page: Page, sel: string) => page.evaluate((s) => [...document.querySelectorAll(s)].at(-1)!.getBoundingClientRect().y, sel);
const SHEET = 'dialog.sheet-view[open]';
const settings = (page: Page) => page.locator('[aria-label="Settings"]:visible').first();

for (const reducedMotion of ['no-preference', 'reduce'] as const)
  test(`computer: a dialog closed as it opens leaves from what's seen${reducedMotion === 'reduce' ? ' (Reduce Motion)' : ''}`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, speed } = await open({ viewport: { width: 1280, height: 800 }, reducedMotion });
    const search = await middle(page.locator('button.search:visible').first());
    for (const close of ['Escape', 'beside it']) {
      await speed(0.1);
      await watch(page, 'dialog[open]', '::backdrop');
      await page.mouse.click(...search);
      await partway(page, 'dialog[open]', 0.1);
      const at = await now(page);
      if (close === 'Escape') await page.keyboard.press('Escape');
      else await page.mouse.click(1200, 780);
      await page.waitForTimeout(700);
      const f = since(await frames(page), at);
      await speed(1);
      await page.locator('dialog[open]').waitFor({ state: 'detached' });
      assert.ok(f.length > 5, `${close}: seen leaving, ${f.length} frames`);
      // It may still come on for the moment the press takes to arrive; never in one leap to all of it.
      assert.ok(flash(f.map((x) => x.op)) < 0.3, `${close}: ${f.slice(0, 8).map((x) => x.op.toFixed(2)).join(' ')}`);
      assert.ok(Math.max(...f.map((x) => x.op)) < 0.95, `${close}: it was never all there`);
      assert.ok(flash(f.map((x) => x.dim)) < 0.3, `${close}, the dim: ${f.slice(0, 8).map((x) => x.dim.toFixed(2)).join(' ')}`);
    }
    await ctx.close();
  });

test('phone: a sheet caught by a finger, rising or settling back, goes on from where it is', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, cdp, speed } = await open({ ...devices['iPhone 15 Pro'] });
  const T = touch(cdp);
  /** A finger on the sheet where it is now, down 60 px in steps of 6. */
  const grab = async () => {
    const y = (await top(page, SHEET)) + 25;
    await T('touchStart', 200, y);
    for (let i = 1; i <= 10; i++) {
      await page.waitForTimeout(16);
      await T('touchMove', 200, y + i * 6);
    }
    await page.waitForTimeout(60);
    return y + 60;
  };
  await speed(0.1);
  await watch(page, SHEET, '::backdrop');
  await page.touchscreen.tap(...(await middle(settings(page))));
  await partway(page, SHEET, 0.12);
  let at = await now(page);
  let finger = await grab();
  let f = since(await frames(page), at);
  // It still comes up until the finger has moved; in one leap it was over 300 px.
  assert.ok(f[0].y > 200, `caught on its way up: ${f[0].y}`);
  assert.ok(flash(f.map((x) => -x.y)) < 200, `rising: ${f.map((x) => Math.round(x.y)).join(' ')}`);
  assert.ok(leap(f.map((x) => x.dim)) < 0.2, `its dim: ${f.map((x) => x.dim.toFixed(2)).join(' ')}`);

  // Let go near the top, it settles back; caught again on the way.
  const up = finger - ((await top(page, SHEET)) - 120);
  for (let y = finger - 20; y > up; y -= 20) {
    await page.waitForTimeout(16);
    await T('touchMove', 200, y);
  }
  await T('touchMove', 200, up);
  await page.waitForTimeout(120);
  const held = await top(page, SHEET);
  assert.ok(held > 40 && held < 210, `held short of a quarter: ${held}`);
  await T('touchEnd');
  await page.waitForTimeout(150);
  await watch(page, SHEET, '::backdrop');
  at = await now(page);
  finger = await grab();
  f = since(await frames(page), at);
  assert.ok(f[0].y > 20, `caught on its way back: ${f[0].y}`);
  assert.ok(flash(f.map((x) => -x.y)) < 40, `settling: ${f.map((x) => Math.round(x.y)).join(' ')}`);
  await T('touchEnd');
  await ctx.close();
});

test('phone: a sheet on its way out can be taken back, or thrown on', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, cdp, speed } = await open({ ...devices['iPhone 15 Pro'] });
  const T = touch(cdp);
  await page.touchscreen.tap(...(await middle(settings(page))));
  await page.locator(SHEET).waitFor();
  await page.waitForTimeout(700);
  const catchIt = async () => {
    await speed(0.1);
    await page.touchscreen.tap(...(await middle(page.locator(`${SHEET} .sheet-x`))));
    await page.waitForFunction((s) => document.querySelector(s)!.getBoundingClientRect().y > 150, SHEET);
    const y = (await top(page, SHEET)) + 60;
    await T('touchStart', 200, y);
    await page.waitForTimeout(300);
    const a = await top(page, SHEET);
    await page.waitForTimeout(200);
    assert.ok(Math.abs((await top(page, SHEET)) - a) < 1, 'held where the finger is');
    return y;
  };
  // Held and let go (a double tap on ✕): it goes on out, and what's under the finger isn't chosen.
  await catchIt();
  await T('touchEnd');
  await speed(1);
  await page.locator(SHEET).waitFor({ state: 'detached' });
  await settings(page).tap();
  await page.locator(SHEET).waitFor();
  await page.waitForTimeout(700);
  // Thrown up: back where it was, still a modal dialog with the keyboard in it.
  let y = await catchIt();
  for (let i = 1; i <= 6; i++) {
    await page.waitForTimeout(16);
    await T('touchMove', 200, y - i * 25);
  }
  await T('touchEnd');
  await speed(1);
  await page.waitForFunction((s) => document.querySelector(s)?.getBoundingClientRect().y === 0, SHEET);
  await page.waitForTimeout(500);
  assert.deepEqual(await page.evaluate((s) => ({ modal: !!document.querySelector(s)?.matches(':modal'), inside: !!document.activeElement?.closest(s), dim: getComputedStyle(document.querySelector(s)!, '::backdrop').opacity }), SHEET), { modal: true, inside: true, dim: '1' });
  // Thrown down: gone, and the page is the page's again.
  y = await catchIt();
  for (let i = 1; i <= 5; i++) {
    await page.waitForTimeout(16);
    await T('touchMove', 200, y + i * 25);
  }
  await T('touchEnd');
  await speed(1);
  await page.locator(SHEET).waitFor({ state: 'detached' });
  await settings(page).tap();
  await page.locator(SHEET).waitFor();
  await ctx.close();
});

// A late frame brings a finger's moves as one, and that one may be the whole swipe.
test('phone: a sheet pulled down in one late move goes as far as the finger, at rest or rising', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, cdp, speed } = await open({ ...devices['iPhone 15 Pro'] });
  const T = touch(cdp);
  const y = () => top(page, SHEET);
  await page.touchscreen.tap(...(await middle(settings(page))));
  await page.locator(SHEET).waitFor();
  await page.waitForTimeout(700);
  await T('touchStart', 200, (await y()) + 25);
  await T('touchMove', 200, (await y()) + 325);
  await page.waitForFunction((s) => document.querySelector(s)!.getBoundingClientRect().y > 0, SHEET);
  assert.ok(Math.abs((await y()) - 300) < 2, `at rest: under the finger, ${await y()}`);
  await T('touchEnd');
  await page.locator(SHEET).waitFor({ state: 'detached' });

  await speed(0.02);
  await page.touchscreen.tap(...(await middle(settings(page))));
  await partway(page, SHEET, 0.2);
  const from = await y();
  await T('touchStart', 200, from + 25);
  await T('touchMove', 200, from + 225);
  await page.waitForTimeout(150);
  const went = (await y()) - from;
  assert.ok(from > 20, `on its way up: ${from}`);
  // It came on a little while the touch was on its way; the finger's own threshold is 8.
  assert.ok(went > 150 && went < 202, `rising: as far as the finger, ${went}`);
  await T('touchEnd');
  await speed(1);
  await page.locator(SHEET).waitFor({ state: 'detached' });
  await ctx.close();
});

test('narrow: the sidebar pushed out in one late move goes as far as the finger, at rest or arriving', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, cdp, speed } = await open({ viewport: { width: 820, height: 1100 }, hasTouch: true, isMobile: true });
  const T = touch(cdp);
  const over = page.locator('.side-over');
  const shift = () => over.evaluate((e) => new DOMMatrix(getComputedStyle(e).transform).m41);
  const show = page.locator('[aria-label="Show sidebar"]');
  await show.tap();
  await over.waitFor();
  await page.waitForTimeout(700);
  await T('touchStart', 250, 500);
  await T('touchMove', 50, 500);
  await page.waitForTimeout(150);
  assert.ok(Math.abs((await shift()) + 200) < 2, `at rest: with the finger, ${await shift()}`);
  await T('touchEnd');
  await over.waitFor({ state: 'detached' });

  await speed(0.02);
  await show.tap();
  await partway(page, '.side-over', 0.2);
  const from = await shift();
  await T('touchStart', 60, 500);
  await T('touchMove', 0, 500);
  await page.waitForTimeout(150);
  const went = (await shift()) - from;
  assert.ok(from < -5, `on its way in: ${from}`);
  assert.ok(went < -30 && went > -62, `arriving: as far as the finger, ${went}`);
  await T('touchEnd');
  await ctx.close();
});

test('phone: a menu chosen from as it rises goes down from where it is', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, speed } = await open({ ...devices['iPhone 15 Pro'] });
  await page.locator('.row', { hasText: 'alpha' }).first().tap();
  const more = page.locator('[aria-label="More"]:visible').first();
  await more.waitFor();
  await page.waitForTimeout(900);
  await speed(0.1);
  await more.tap();
  await partway(page, '.action-sheet', 0.3);
  await watch(page, '.action-sheet', '.sheet-scrim');
  const at = await now(page);
  await page.locator('.action-sheet [role=menuitem]', { hasText: 'Rename' }).evaluate((e: HTMLElement) => e.click());
  await page.waitForTimeout(500);
  const f = since(await frames(page), at);
  assert.ok(f.length > 8, `still seen on its way down: ${f.length} frames`);
  assert.ok(leap(f.map((x) => x.y)) < 120, f.map((x) => Math.round(x.y)).join(' '));
  assert.ok(f.at(-1)!.y > f[1].y, 'going down');
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).matches('input') && !document.activeElement!.closest('[inert]')), true, 'the keyboard is in the name');
  await ctx.close();
});

test('narrow: the sidebar caught while it settles goes on from where it is', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, cdp, speed } = await open({ viewport: { width: 820, height: 1100 }, hasTouch: true, isMobile: true });
  const T = touch(cdp);
  await page.locator('[aria-label="Show sidebar"]').waitFor();
  await speed(0.1);
  await T('touchStart', 5, 500);
  for (let i = 1; i <= 8; i++) {
    await page.waitForTimeout(16);
    await T('touchMove', 5 + i * 20, 500);
  }
  await T('touchEnd');
  await page.waitForTimeout(150);
  await watch(page, '.side-over', '.side-scrim');
  const at = await now(page);
  await T('touchStart', 60, 500);
  for (let i = 1; i <= 6; i++) {
    await page.waitForTimeout(16);
    await T('touchMove', 60 - i * 5, 500);
  }
  await page.waitForTimeout(80);
  const f = since(await frames(page), at);
  assert.ok(f[0].x < -30, `caught on its way in: ${f[0].x}`);
  assert.ok(flash(f.map((x) => x.x)) < 60, f.map((x) => Math.round(x.x)).join(' '));
  assert.ok(leap(f.map((x) => x.dim)) < 0.2, f.map((x) => x.dim.toFixed(2)).join(' '));
  // Thrown out: shut.
  for (let i = 1; i <= 4; i++) {
    await page.waitForTimeout(16);
    await T('touchMove', 30 - i * 25, 500);
  }
  await T('touchEnd');
  await speed(1);
  await page.locator('.side-over').waitFor({ state: 'detached' });
  await ctx.close();
});
