// New session puts the keyboard on the agent chosen, a frame after it's drawn. Already in its
// message box by then (a slow frame, a quick hand), the keyboard stays there: moved to the agent,
// what you type next goes nowhere. Untouched, it still starts on the agent. The frame is held
// back by hand here, the way a hung machine holds it. In every engine there is (AH_FIREFOX, AH_WEBKIT).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit, type BrowserContext, type Page } from 'playwright-core';
import { cleanup, startAh, type Ah } from '../helpers.ts';
import { chrome } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
const ENGINES = [['Chromium', chromium, chrome], ['Firefox', firefox, process.env.AH_FIREFOX], ['Safari', webkit, process.env.AH_WEBKIT]] as const;
let ah: Ah;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-focus-'));
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: [{ id: 'claude', name: 'Claude', command: `exec ${process.execPath} ${join(root, 'test/fixtures/transcript-agent.js')}`, match: '^node$', feed: 'claude' }] });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
});

after(async () => {
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** New session, its first frame still to come: nothing it asked a frame for has happened yet. */
async function openHeld(ctx: BrowserContext): Promise<Page> {
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    localStorage.setItem('ah.view', 'gui');
    const real = window.requestAnimationFrame.bind(window);
    const realCancel = window.cancelAnimationFrame.bind(window);
    let held = new Map();
    let next = 1_000_000;
    window.requestAnimationFrame = (cb) => {
      if (!held) return real(cb);
      const id = next++;
      held.set(id, cb);
      return id;
    };
    window.cancelAnimationFrame = (id) => {
      if (held && held.delete(id)) return;
      realCancel(id);
    };
    Object.assign(window, {
      releaseFrames: () => {
        const cbs = [...held.values()];
        held = null;
        for (const cb of cbs) real(cb);
      },
    });
  });
  await page.goto(`http://localhost:${ah.port}/#new`, { waitUntil: 'domcontentloaded' });
  await page.locator('#ns-prompt').waitFor({ timeout: 20_000 });
  return page;
}
const release = (page: Page) => page.evaluate(() => window.releaseFrames());

for (const [engine, kind, path] of ENGINES) {
  test(`${engine}: already in the message box when the first frame comes, the keyboard stays there`, { skip: path ? false : `no ${engine}`, timeout: 60_000 }, async (t) => {
    const browser = withoutWorker(await kind.launch({ executablePath: path }));
    t.after(() => browser.close());
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 } });
    const page = await openHeld(ctx);
    const box = page.locator('#ns-prompt');
    await box.focus();
    await page.keyboard.type('still here');
    await release(page);
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'ns-prompt', 'the frame took the keyboard out of the message box');
    await page.keyboard.type('!');
    assert.equal(await box.inputValue(), 'still here!');
    await ctx.close();
  });

  test(`${engine}: untouched, New session still starts on the agent chosen`, { skip: path ? false : `no ${engine}`, timeout: 60_000 }, async (t) => {
    const browser = withoutWorker(await kind.launch({ executablePath: path }));
    t.after(() => browser.close());
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 } });
    const page = await openHeld(ctx);
    await release(page);
    await page.locator('.ns-tile[data-autofocus]:focus').waitFor({ timeout: 10_000 });
    await ctx.close();
  });
}
