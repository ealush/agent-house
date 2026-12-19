// Away to another session and straight back, quicker than the page draws the switch: the session in
// the address is the one on screen (a switch is drawn inside a view transition, a moment later).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright-core';
import { startAh, cleanup, http, sleep, type Ah } from '../helpers.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p) => p && existsSync(p));
const skip = chrome ? false : 'no Chromium';
let ah: Ah;
let browser: Browser;
let scratch: string;
const uids: string[] = [];

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-switch-'));
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({ auth: { mode: 'off' } });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  for (const label of ['first', 'second']) uids.push((await http(ah, 'POST', '/api/windows', { body: { preset: 'shell', cwd: `${ah.dir}/files`, label } })).json().uid);
  browser = await chromium.launch({ executablePath: chrome });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

for (const [how, pause] of [['at once', 0], ['a few ms later', 5]] as const) {
  test(`away and back ${how}: the session in the address is the one on screen`, { skip, timeout: 60_000 }, async () => {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    const [first, second] = uids;
    await page.goto(`http://localhost:${ah.port}/#${first}`);
    const on = page.locator('.side-session.on');
    await on.filter({ hasText: 'first' }).waitFor();
    const shown: string[] = [];
    for (let i = 0; i < 8; i++) {
      await page.evaluate(async ([to, back, pause]) => {
        location.hash = to as string;
        await new Promise((r) => setTimeout(r, pause as number));
        location.hash = back as string;
      }, [second, first, pause] as const);
      await sleep(600);
      shown.push((await on.allInnerTexts()).map((t) => /first|second/.exec(t)?.[0] ?? t).join());
    }
    assert.deepEqual(shown.filter((t) => t !== 'first'), [], `on screen after each: ${JSON.stringify(shown)}`);
    await page.context().close();
  });
}
