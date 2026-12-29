// What takes you somewhere (the command palette, Search or jump, a page, the side panel) takes 90 ms on a computer, all of
// it, and a phone, an iPad and Reduce Motion keep theirs. Asked of the browser's own animations as they run.
//
// Real page → disposable host (tmux shells only, no agent) → Chromium. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { GO_MS } from '../../web/motion.ts';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';

let ah: Ah;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-go-'));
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
  ah.tmux('new-session', '-d', '-s', 'go', '-n', 'alpha');
  ah.tmux('new-window', '-t', 'go', '-n', 'bravo');
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** How long the longest of what `sel` runs takes, from the first frame that has it: delay and all. */
const longest = (page: Page, sel: string, act: () => Promise<unknown>) => {
  const seen = page.evaluate(
    (s) =>
      new Promise<number>((done) => {
        const until = performance.now() + 5000;
        const look = () => {
          const mine = document.getAnimations().filter((a) => {
            const e = a.effect as KeyframeEffect;
            // Going, the dialog's dim is drawn anew (letGo.ts) and starts its entry again, under the fade: not seen.
            if (s.endsWith(':going') && a instanceof CSSAnimation) return false;
            return s === 'change' ? !!e.pseudoElement?.startsWith('::view-transition') : !!e.target?.matches(s.replace(':going', ''));
          });
          if (mine.length) done(Math.round(Math.max(...mine.map((a) => Number(a.effect!.getComputedTiming().endTime)))));
          else if (performance.now() < until) requestAnimationFrame(look);
          else done(0); // nothing moved
        };
        look();
      }),
    sel,
  );
  return act().then(() => seen);
};

async function open(options: BrowserContextOptions) {
  const ctx = await browser.newContext(options);
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  await page.addInitScript(() => localStorage.setItem('ah.inbox.quiet', 'open'));
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  return { ctx, page };
}
const uidOf = (name: string) => until(async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { name: string }) => w.name === name)?.uid as string | undefined, 15_000, `${name} listed`) as Promise<string>;
const PALETTE = '.palette-tree';
const JUMP = '.switcher:not(.palette-tree)';

async function times(options: BrowserContextOptions) {
  const { ctx, page } = await open(options);
  const palette = await longest(page, PALETTE, () => page.keyboard.press('Control+Shift+P'));
  await page.waitForTimeout(500);
  // To the first row that has a level under it.
  while (!(await page.locator(`${PALETTE} .cmd-row.on.group`).count())) await page.keyboard.press('ArrowDown');
  const level = await longest(page, `${PALETTE} ul`, () => page.keyboard.press('Enter'));
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape'); // back a level
  await page.waitForTimeout(400);
  const closing = await longest(page, `${PALETTE}:going`, () => page.keyboard.press('Escape'));
  await page.locator(PALETTE).waitFor({ state: 'detached' });
  const jump = await longest(page, JUMP, () => page.keyboard.press('Control+Shift+K'));
  await page.waitForTimeout(400);
  const leaving = await longest(page, `${JUMP}:going`, () => page.keyboard.press('Escape'));
  await page.locator(JUMP).waitFor({ state: 'detached' });
  const change = await longest(page, 'change', () => page.evaluate(() => void (location.hash = '#jobs')));
  await page.waitForTimeout(500);
  await page.evaluate(() => void (location.hash = '#'));
  await page.locator('.row', { hasText: 'alpha' }).first().click();
  await page.locator('[aria-label="More"]:visible').first().waitFor();
  await page.waitForTimeout(600);
  const panel = await longest(page, '.side-panel', () => page.keyboard.press('Control+Shift+J'));
  await ctx.close();
  return { palette, level, closing, jump, leaving, change, panel };
}

test('computer: the palette, its levels, Search or jump, a page and the side panel each take 90 ms, start to end', { skip, timeout: 60_000 }, async () => {
  assert.deepEqual(await times({ viewport: { width: 1280, height: 800 } }), { palette: GO_MS, level: GO_MS, closing: GO_MS, jump: GO_MS, leaving: GO_MS, change: GO_MS, panel: GO_MS });
});

test('computer: a page\'s change has no empty moment between the old and the new, and never shows both plainly', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open({ viewport: { width: 1280, height: 800 } });
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Animation.enable');
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.01 });
  const started = page.waitForFunction(() => document.getAnimations().some((a) => (a.effect as KeyframeEffect).pseudoElement === '::view-transition-new(ah-main)'), null, { polling: 'raf' });
  await page.evaluate(() => void (location.hash = '#jobs'));
  await started;
  // Held, and set by hand: every 3 ms of it, whatever this machine is doing.
  const seen = await page.evaluate((whole) => {
    const change = document.getAnimations().filter((a) => (a.effect as KeyframeEffect).pseudoElement?.startsWith('::view-transition'));
    const shown = (half: string) => Number(getComputedStyle(document.documentElement, `::view-transition-${half}(ah-main)`).opacity);
    const at: Array<{ ms: number; old: number; new: number }> = [];
    for (let ms = 0; ms <= whole; ms += 3) {
      for (const a of change) {
        a.pause();
        a.currentTime = ms;
      }
      at.push({ ms, old: shown('old'), new: shown('new') });
    }
    return at;
  }, GO_MS);
  assert.deepEqual([seen[0].old, seen[0].new, seen.at(-1)!.old, seen.at(-1)!.new], [1, 0, 0, 1], 'from the old one to the new one');
  assert.deepEqual(seen.filter((s) => s.old + s.new < 0.4), [], 'something is there all the way');
  assert.deepEqual(seen.filter((s) => s.old > 0.5 && s.new > 0.5), [], 'and never two pages');
  await ctx.close();
});

/** A page whose motions take a hundred times as long, to be stopped and set by hand. */
async function slowed(options: BrowserContextOptions = { viewport: { width: 1280, height: 800 } }) {
  const { ctx, page } = await open(options);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Animation.enable');
  const rate = (playbackRate: number) => cdp.send('Animation.setPlaybackRate', { playbackRate });
  await rate(0.01);
  return { ctx, page, rate };
}
/** What moves in the sidebar now, once something does: `glide transform 90`. */
const moving = (page: Page) =>
  page
    .waitForFunction(
      () => {
        const all = document.getAnimations().filter((a) => (a.effect as KeyframeEffect).target?.closest('.sidebar') && Number(a.effect!.getComputedTiming().endTime) !== Infinity);
        return all.length ? all.map((a) => `${(a.effect as KeyframeEffect).target!.classList[0]} ${(a as CSSTransition).transitionProperty ?? a.id} ${Math.round(Number(a.effect!.getComputedTiming().endTime))}`) : null;
      },
      null,
      { polling: 'raf' },
    )
    .then((h) => h.jsonValue() as Promise<string[]>);
/** Everything in the sidebar held at `ms`; where its highlight and the row it's for are drawn then. */
const heldAt = (page: Page, ms: number) =>
  page.evaluate((at) => {
    for (const a of document.getAnimations()) {
      if (!(a.effect as KeyframeEffect).target?.closest('.sidebar')) continue;
      a.pause();
      a.currentTime = at;
    }
    return drawn();
    function drawn() {
      const lit = [...document.querySelectorAll('.sidebar .glide.shown')].at(-1)!;
      const row = document.querySelector('.sidebar :is(.nav-item, .side-session).on')!;
      return { lit: lit.getBoundingClientRect().top, row: row.getBoundingClientRect().top };
    }
  }, ms);
const settledOn = (page: Page) =>
  page.waitForFunction(() => {
    const lit = [...document.querySelectorAll('.sidebar .glide.shown')].at(-1);
    const row = document.querySelector('.sidebar :is(.nav-item, .side-session).on');
    return lit && row && Math.abs(lit.getBoundingClientRect().top - row.getBoundingClientRect().top) < 1;
  });

test("computer: the sidebar's highlight is part of the page's change, to another page and to a session", { skip, timeout: 60_000 }, async () => {
  for (const to of ['#jobs', `#${await uidOf('alpha')}`]) {
    const { ctx, page } = await slowed();
    await page.evaluate((h) => void (location.hash = h), to);
    const seen = await moving(page);
    assert.ok(seen.some((s) => s.startsWith('glide ')), `the highlight moves: ${seen}`);
    assert.deepEqual(seen.filter((s) => Number(s.split(' ').at(-1)) > GO_MS), [], 'and nothing beside it takes longer');
    await ctx.close();
  }
});

test('computer: another page picked while the highlight slides: it goes on from where it is', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, rate } = await slowed();
  await page.evaluate(() => void (location.hash = '#jobs'));
  await moving(page);
  const before = await heldAt(page, 20);
  assert.ok(before.row - before.lit > 10, `still on its way: ${JSON.stringify(before)}`);
  await page.evaluate(() => void (location.hash = '#review'));
  await page.waitForFunction(() => document.querySelector('.sidebar .nav-item.on')?.textContent?.includes('Review'));
  const after = await heldAt(page, 0);
  assert.ok(Math.abs(after.lit - before.lit) < 2, `it leapt from ${before.lit} to ${after.lit}`);
  await page.evaluate(() => document.getAnimations().forEach((a) => a.play()));
  await rate(1);
  await settledOn(page);
  await ctx.close();
});

test('computer: a list that moves under the highlight takes it along, beside its row', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, rate } = await slowed();
  await rate(1);
  await page.evaluate((h) => void (location.hash = h), `#${await uidOf('alpha')}`);
  await settledOn(page);
  // The order's standing still (new shells are still changing places), and every row is there.
  await page.waitForFunction(() => {
    const w = window as unknown as { stood?: { at: number; as: string } };
    const names = [...document.querySelectorAll('.sidebar .side-session')].map((e) => e.textContent!.replace(/\d+\w$/, ''));
    const as = names.join('|');
    if (w.stood?.as !== as) w.stood = { at: performance.now(), as };
    return /alpha/.test(as) && /bravo/.test(as) && performance.now() - w.stood.at > 1000;
  });
  // What moves the row that's on, wherever it stands: under bravo, it goes to the top itself; over it, bravo goes over it.
  const names = await page.locator('.sidebar .side-session').allTextContents();
  const uid = await uidOf(names.findIndex((n) => n.includes('alpha')) > names.findIndex((n) => n.includes('bravo')) ? 'alpha' : 'bravo');
  await rate(0.01);
  assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/pin`, { body: { pinned: true } })).status, 200);
  const seen = await moving(page);
  // One spring for both (--spring-smooth): in another time, the highlight would leave its row on the way.
  assert.ok(seen.includes('glide transform 300'), `the list's time, not the page's: ${seen}`);
  const rows = seen.filter((m) => m.includes(' flip '));
  assert.ok(rows.length && rows.every((m) => m.endsWith(' 300')), `the rows in the same time: ${seen}`);
  const half = await heldAt(page, 45);
  assert.ok(Math.abs(half.lit - half.row) < 8, `beside its row on the way: ${JSON.stringify(half)}`);
  await page.evaluate(() => document.getAnimations().forEach((a) => a.play()));
  await rate(1);
  await settledOn(page);
  await ctx.close();
});

test('iPad: each keeps its time', { skip, timeout: 60_000 }, async () => {
  assert.deepEqual(await times({ ...devices['iPad Pro 11 landscape'] }), { palette: 200, level: 200, closing: 150, jump: 200, leaving: 150, change: 250, panel: 200 });
});

test('phone: a page keeps its time, and so does the palette', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open({ ...devices['iPhone 15 Pro'] });
  assert.equal(await longest(page, 'change', () => page.evaluate(() => void (location.hash = '#jobs'))), 250);
  await page.waitForTimeout(500);
  assert.ok((await longest(page, PALETTE, () => page.keyboard.press('Control+Shift+P'))) > 200, 'a sheet rising');
  await ctx.close();
});

test('Reduce Motion on a computer: a fade in and out, as it was, and no page change shown', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  assert.equal(await longest(page, PALETTE, () => page.keyboard.press('Control+Shift+P')), 150);
  await page.waitForTimeout(400);
  assert.equal(await longest(page, PALETTE, () => page.keyboard.press('Escape')), 150);
  await ctx.close();
});
