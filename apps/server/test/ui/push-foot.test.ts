// A session pushed over a page with a tab bar on a phone: the bar goes with its page, under the session. Its glass used
// to stay where it was, over the session's message box, and blur it until the push was over.
//
// Looked at as painted: the push held a millisecond before its end, against the page once it's there. Real page →
// disposable host (stand-in agents) → Chromium. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser } from 'playwright-core';
import { cleanup } from '../helpers.ts';
import { launch, startBed } from '../fake-agents.ts';
import { chrome } from './reviewHost.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
let uid: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-foot-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  [ah, browser] = await Promise.all([startBed({}, { AH_DIST: dist }), chromium.launch({ executablePath: chrome })]);
  uid = (await launch(ah, 'claude', ah.project, 'First')).uid;
});
after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

async function phone(reducedMotion: 'reduce' | 'no-preference') {
  const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'], reducedMotion });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  // The session's own page is loaded before it's pushed: the push has it whole.
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'networkidle' });
  await page.locator('.composer textarea').waitFor();
  await page.evaluate(() => void (location.hash = '#'));
  await page.locator('.tabdock .tabbar').waitFor();
  await page.waitForFunction(() => !document.getAnimations().some((a) => (a.effect as KeyframeEffect).pseudoElement?.startsWith('::view-transition')));
  return { ctx, page, cdp: await ctx.newCDPSession(page) };
}

test('a session pushed in on a phone has its message box clear before the push is over', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, cdp } = await phone('no-preference');
  const bar = (await page.locator('.tabdock .tabbar').boundingBox())!;
  const foot = async () => (await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...bar, scale: 1 } })).data;
  await cdp.send('Animation.enable');
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.01 });
  // Tapped, as a person does: gone to by its address, the bar had no picture of its own to leave behind.
  await page.locator('.rows .row', { hasText: 'First' }).first().tap({ noWaitAfter: true });
  await page.waitForFunction(() => document.getAnimations().some((a) => (a.effect as KeyframeEffect).pseudoElement === '::view-transition-new(ah-main)'), null, { polling: 'raf' });
  await page.evaluate(async () => {
    for (const a of document.getAnimations()) {
      if (!(a.effect as KeyframeEffect).pseudoElement?.startsWith('::view-transition')) continue;
      a.pause();
      a.currentTime = Number(a.effect!.getComputedTiming().endTime) - 1;
    }
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  const held = await foot();
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 1 });
  await page.evaluate(() => document.getAnimations().forEach((a) => (a.effect as KeyframeEffect).pseudoElement?.startsWith('::view-transition') && a.finish()));
  await page.waitForFunction(() => !document.getAnimations().some((a) => (a.effect as KeyframeEffect).pseudoElement?.startsWith('::view-transition')));
  await page.locator('.composer textarea').waitFor();
  const there = await foot();
  const off = await page.evaluate(async (shots) => {
    const [a, b] = await Promise.all(
      shots.map(async (data) => {
        const img = new Image();
        img.src = `data:image/png;base64,${data}`;
        await img.decode();
        const c = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height }).getContext('2d')!;
        c.drawImage(img, 0, 0);
        return c.getImageData(0, 0, img.width, img.height).data;
      }),
    );
    let n = 0;
    for (let i = 0; i < a.length; i += 4) if (Math.max(...[0, 1, 2].map((k) => Math.abs(a[i + k] - b[i + k]))) > 24) n++;
    return (n / (a.length / 4)) * 100;
  }, [held, there]);
  if (process.env.AH_UI_SAY) console.log(`off by ${off.toFixed(2)} %`);
  assert.ok(off < 0.5, `${off.toFixed(1)} % of what stands where the tab bar was is drawn differently a millisecond before the end`);
  await ctx.close();
});

test('Reduce Motion: a session takes the page\'s place with nothing between', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await phone('reduce');
  const moved = await page.evaluate(
    (to) =>
      new Promise<number>((done) => {
        let seen = 0;
        let left = 30;
        const look = () => {
          seen += document.getAnimations().filter((a) => (a.effect as KeyframeEffect).pseudoElement?.startsWith('::view-transition')).length;
          if (left--) requestAnimationFrame(look);
          else done(seen);
        };
        location.hash = to;
        look();
      }),
    uid,
  );
  assert.equal(moved, 0);
  await page.locator('.composer textarea').waitFor();
  assert.equal(await page.locator('.tabdock').count(), 0);
  await ctx.close();
});
