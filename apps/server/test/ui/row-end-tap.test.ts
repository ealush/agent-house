// A finger's tap on the last 40 px of a session's row in the sidebar opens it, the first time. The row's ··· used to come
// as the touch gave it focus, between the press and the lift: the finger lifted off another element, and nothing opened.
// Under a finger the ··· stands on the row you're on, or while its menu is open; the keyboard and a mouse have it as before.
//
// Real page → disposable host (tmux shells only, no agent) → Chromium and WebKit, their own taps. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit, type Browser } from 'playwright-core';
import { build } from 'vite';
import { cleanup, startAh, until, type Ah } from '../helpers.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p): p is string => !!p && existsSync(p));
const safari = [process.env.AH_WEBKIT, webkit.executablePath()].find((p): p is string => !!p && existsSync(p));

let dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';
let ah: Ah;
before(async () => {
  if (!chrome && !safari) return;
  if (!dist) await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: (dist = mkdtempSync(join(tmpdir(), 'ah-end-'))) } });
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({ auth: { mode: 'off' } });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  ah.tmux('new-session', '-d', '-s', 'rows', '-n', 'harbour');
  for (const name of ['lantern', 'orbit']) ah.tmux('new-window', '-d', '-t', 'rows', '-n', name);
});
after(async () => {
  if (ah) await cleanup(ah);
  if (dist && !process.env.AH_UI_DIST) rmSync(dist, { recursive: true, force: true });
});

for (const [name, engine, executablePath] of [['Chromium', chromium, chrome], ['WebKit', webkit, safari]] as const)
  test(`${name}: a tap on a sidebar row's end opens its session, and the ··· comes with it`, { skip: executablePath ? false : `no ${name}`, timeout: 90_000 }, async () => {
    const browser: Browser = withoutWorker(await engine.launch({ executablePath }));
    try {
      for (const [how, viewport] of [['held flat', { width: 1194, height: 834 }], ['held upright', { width: 834, height: 1194 }]] as const) {
        const ctx = await browser.newContext({ viewport, hasTouch: true, isMobile: true });
        const errors: string[] = [];
        // A page of its own for each tap: one loaded again at once has its files cut off, which WebKit calls an error.
        const fresh = async () => {
          const page = await ctx.newPage();
          page.setDefaultTimeout(10_000);
          page.on('pageerror', (e) => errors.push(e.message));
          await page.goto(`http://localhost:${ah.port}/`);
          return page;
        };
        let page = await fresh();
        const flat = how === 'held flat';
        const place = () => page.evaluate(() => location.hash);
        for (const [i, from] of [6, 20, 38, 60].entries()) {
          const says = `${how}, ${from} px from the row's end`;
          if (i) await page.close(), (page = await fresh());
          if (!flat) await page.getByRole('button', { name: 'Show sidebar' }).tap();
          const row = page.locator('.side-row').nth(i % 3);
          await row.waitFor();
          // It has slid in, and stands.
          await page.locator('.side-over').evaluateAll((all) => Promise.all(all.flatMap((e) => e.getAnimations().map((a) => a.finished.catch(() => {})))).then(() => undefined));
          assert.equal(await row.locator('.row-more').isVisible(), false, `${says}: no ··· on a row you're not on`);
          const r = (await row.boundingBox())!;
          await page.touchscreen.tap(r.x + r.width - from, r.y + r.height / 2);
          await until(async () => (await place()) !== '' || null, 3000, `${says}: the session it opens`);
          if (!flat) await page.locator('.side-over').waitFor({ state: 'detached' });
        }
        // The row you're on has its ···, and a tap there is the menu.
        if (!flat) await page.getByRole('button', { name: 'Show sidebar' }).tap();
        const on = page.locator('.side-row', { has: page.locator('.side-session.on') });
        const at = await place();
        await on.locator('.row-more').tap();
        await page.getByRole('menu').waitFor();
        assert.equal(await on.locator('.row-more').isVisible(), true, `${how}: its ··· stays while its menu is open`);
        assert.equal(await place(), at, `${how}: the ··· opens no session`);
        assert.deepEqual(errors, []);
        await ctx.close();
      }
      // A computer with a touch screen: a finger is served as on the tablet, and the mouse has the ··· on any row.
      const laptop = await browser.newContext({ viewport: { width: 1440, height: 900 }, hasTouch: true });
      const desk = await laptop.newPage();
      await desk.goto(`http://localhost:${ah.port}/`);
      const second = desk.locator('.side-row').nth(1);
      const box = (await second.boundingBox())!;
      await desk.touchscreen.tap(box.x + box.width - 20, box.y + box.height / 2);
      await until(async () => (await desk.evaluate(() => location.hash)) !== '' || null, 3000, 'a touch laptop: the session a tap opens');
      await second.locator('.row-more').waitFor();
      await desk.locator('.side-row').nth(2).hover();
      await desk.locator('.side-row').nth(2).locator('.row-more').waitFor();
      await laptop.close();
      // The keyboard, on the same tablet: Tab brings it, as on a computer.
      const ctx = await browser.newContext({ viewport: { width: 1194, height: 834 }, hasTouch: true, isMobile: true });
      const page = await ctx.newPage();
      await page.goto(`http://localhost:${ah.port}/`);
      const row = page.locator('.side-row').nth(1);
      await row.waitFor();
      await page.keyboard.press('Tab');
      await row.locator('.side-session').focus();
      assert.equal(await row.locator('.row-more').isVisible(), true, 'by the keyboard: on the row it is in');
      await ctx.close();
    } finally {
      await browser.close();
    }
  });
