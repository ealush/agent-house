// A dialog on its way out has let go of the page, whichever way it was closed (web/letGo.ts): a click
// reaches what's behind it, its own key opens it again, and one press never does two things.
//
// Real page → disposable host (tmux shells only, no agent) → Chromium. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Locator, type Page } from 'playwright-core';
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
  scratch = mkdtempSync(join(tmpdir(), 'ah-closing-'));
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
  ah.tmux('new-session', '-d', '-s', 'closing', '-n', 'alpha');
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const middle = async (l: Locator) => {
  const b = (await l.boundingBox())!;
  return [b.x + b.width / 2, b.y + b.height / 2] as const;
};
const DIALOG = 'dialog.switcher';
/** The palette, all the way in; its way out then takes over a second, so the next press is inside it. */
async function open() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8_000);
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  const jobs = await middle(page.locator('.nav-item', { hasText: 'Jobs' }));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Animation.enable');
  const speed = (playbackRate: number) => cdp.send('Animation.setPlaybackRate', { playbackRate });
  const show = async (key = 'Control+Shift+P') => {
    await speed(1);
    await page.keyboard.press(key);
    await page.locator(DIALOG).waitFor();
    await page.waitForTimeout(400);
    await speed(0.1);
  };
  await show();
  return { ctx, page, jobs, show, speed };
}
const going = (page: Page) => page.waitForFunction((s) => document.querySelector(s)?.getAnimations().some((a) => a.playState === 'running'), DIALOG, { polling: 'raf' });

test('a click behind a dialog closed with the mouse goes where it was aimed; the click that closed it does nothing there', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, jobs, show } = await open();
  // On Jobs, dimmed behind it: this one closes the dialog, no more.
  await page.mouse.click(...jobs);
  await going(page);
  assert.equal(await page.evaluate(() => location.hash), '', 'one press, one thing');
  await page.mouse.click(jobs[0] + 40, jobs[1]);
  await page.waitForFunction(() => location.hash === '#jobs');
  assert.equal(await page.locator(DIALOG).count(), 1, 'while it was still going');
  await page.locator(DIALOG).waitFor({ state: 'detached' });
  // The second of a double click was meant for the dialog as well.
  await page.locator('.nav-item', { hasText: 'Notes' }).click();
  await page.waitForFunction(() => location.hash === '#notes');
  await page.waitForTimeout(500);
  await show();
  await page.mouse.dblclick(...jobs);
  await page.locator(DIALOG).waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => location.hash), '#notes');
  await ctx.close();
});

for (const [name, key] of [['the palette', 'Control+Shift+P'], ['the switcher', 'Control+Shift+K']] as const)
  test(`${name}'s key pressed right after Escape opens it again`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, show, speed } = await open();
    await page.keyboard.press('Escape');
    await page.locator(DIALOG).waitFor({ state: 'detached' });
    await show(key);
    await page.keyboard.press('Escape');
    await going(page);
    await page.keyboard.press(key);
    await speed(1);
    await page.waitForTimeout(700);
    assert.equal(await page.locator(`${DIALOG}:modal`).count(), 1, 'open');
    assert.equal(await page.locator(DIALOG).count(), 1, 'one of it');
    assert.equal(await page.evaluate((s) => !!document.activeElement?.closest(s), DIALOG), true, 'with the keyboard');
    // Pressed while it's open, it still closes it, and Escape still only closes.
    await page.keyboard.press('Escape');
    await page.locator(DIALOG).waitFor({ state: 'detached' });
    await ctx.close();
  });

test('Cancel plays a dialog out as Escape does', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, speed } = await open();
  await page.keyboard.press('Escape');
  await page.locator(DIALOG).waitFor({ state: 'detached' });
  await speed(1);
  await page.keyboard.press('Control+Shift+?');
  const dialog = page.locator('dialog.keymap-dialog');
  await dialog.waitFor();
  await page.waitForTimeout(400);
  await speed(0.1);
  await dialog.locator('.desk-close').click();
  await page.waitForTimeout(200);
  assert.equal(await dialog.evaluate((d) => d.getAnimations().some((a) => a.playState === 'running')), true, 'still going');
  await dialog.waitFor({ state: 'detached' });
  await ctx.close();
});
