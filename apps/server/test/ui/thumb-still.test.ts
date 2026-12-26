// The highlight of what's chosen (web/Glide.tsx) slides when you choose something else, and only then. A control
// drawn with its choice already made, as the header's Chat | Terminal is at every switch of session, shows it in
// its place from the first frame: it used to fly in from past the window's edge, over what stands beside it.
//
// Real page → disposable host (stand-in agents) → Chromium. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { cleanup } from '../helpers.ts';
import { launch, startBed } from '../fake-agents.ts';
import { chrome } from './reviewHost.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
const uids: string[] = [];

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-thumb-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  [ah, browser] = await Promise.all([startBed({}, { AH_DIST: dist }), chromium.launch({ executablePath: chrome })]);
  for (const label of ['First', 'Second']) uids.push((await launch(ah, 'claude', ah.project, label)).uid);
});
after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const VIEWS = '.view-toggle.labels';
const settled = (page: Page) => page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect!.getComputedTiming().endTime === Infinity));

/** Goes to `uid`, and how far the highlight is from the view that's on, in each frame from the first that has the new header. */
const arriving = (page: Page, uid: string) =>
  page.evaluate(
    ([to, views]) =>
      new Promise<number[]>((done) => {
        const old = document.querySelector(views);
        const off: number[] = [];
        const look = () => {
          const box = document.querySelector(views);
          if (box && box !== old) {
            const thumb = box.querySelector('.glide')!.getBoundingClientRect();
            const on = box.querySelector("[aria-pressed='true']")!.getBoundingClientRect();
            off.push(Math.round(Math.max(Math.abs(thumb.left - on.left), Math.abs(thumb.top - on.top), Math.abs(thumb.width - on.width))));
          }
          if (off.length < 30) requestAnimationFrame(look);
          else done(off);
        };
        location.hash = to;
        look();
      }),
    [uid, VIEWS] as const,
  );

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`Chat | Terminal shows the view that's on from the first frame of every session (motion: ${reducedMotion})`, { skip, timeout: 60_000 }, async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion });
    const page = await ctx.newPage();
    page.setDefaultTimeout(15_000);
    await page.goto(`http://localhost:${ah.port}/#${uids[0]}`, { waitUntil: 'networkidle' });
    await page.locator(`${VIEWS} [aria-pressed='true']`).waitFor();
    // Ten times as long: whatever slides is seen sliding, on a busy machine too.
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Animation.enable');
    await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.1 });
    for (const uid of [uids[1], uids[0], uids[1]]) {
      assert.deepEqual((await arriving(page, uid)).filter((px) => px > 1), [], 'px away from its place, frame by frame');
      await settled(page);
    }
    await ctx.close();
  });
}

test('and it still slides to the other view when you choose it', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(`http://localhost:${ah.port}/#${uids[0]}`, { waitUntil: 'networkidle' });
  await page.locator(`${VIEWS} [aria-pressed='true']`).waitFor();
  await settled(page);
  const slides = page.waitForFunction((views) => document.getAnimations().some((a) => a instanceof CSSTransition && a.transitionProperty === 'transform' && (a.effect as KeyframeEffect).target?.matches(`${views} > .glide`)), VIEWS, { polling: 'raf' });
  await page.locator(`${VIEWS} [aria-pressed='false']`).click();
  await slides;
  await ctx.close();
});
