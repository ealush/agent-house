// The first letter after the message box was emptied is in it: Safari lost it once the box's last line break
// had been deleted, as long as the empty box collapsed its spaces (styles.css, `:placeholder-shown`).
// In every engine there is (AH_FIREFOX, AH_WEBKIT).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { CARET } from './caretKeys.ts';
import { chrome } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
const NAMES = ['Tide table'];
let ah: Ah;
const ENGINES = [['Chromium', chromium, chrome], ['Firefox', firefox, process.env.AH_FIREFOX], ['Safari', webkit, process.env.AH_WEBKIT]] as const;
let scratch: string;
const uids: string[] = [];

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-letter-'));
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
  for (const label of NAMES) {
    const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files`, label } });
    assert.equal(made.status, 201, made.body);
    uids.push(made.json().uid);
  }
  await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.filter((w: { harnessId?: string; status: string }) => w.harnessId && ['idle', 'attention'].includes(w.status)).length === NAMES.length, 30_000, 'the stand-in agents');
});

after(async () => {
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

for (const [engine, kind, path] of ENGINES)
  test(`${engine}: a line break deleted, the box emptied, and the next word is whole`, { skip: path ? false : `no ${engine}`, timeout: 60_000 }, async (t) => {
    const browser = withoutWorker(await kind.launch({ executablePath: path }));
    t.after(() => browser.close());
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 } });
    await ctx.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
    for (const [where, hash, css] of [['a session', uids[0], '.composer textarea'], ['New session', 'new', '.ns-dock textarea']]) {
      const page = await ctx.newPage();
      await page.goto(`http://localhost:${ah.port}/#${hash}`, { waitUntil: 'domcontentloaded' });
      const box = page.locator(css).first();
      await box.waitFor({ timeout: 20_000 });
      // New session puts the keyboard on its chosen agent first, a frame after it's drawn.
      if (hash === 'new') await page.locator('.ns-tile:focus').waitFor();
      await box.focus();
      const got: string[] = [];
      for (const before of [['Shift+Enter', 'Backspace'], ['Shift+Enter', 'b', 'Backspace', 'Backspace'], []]) {
        await page.keyboard.type('a');
        for (const key of [...before, CARET.all, 'Backspace']) await page.keyboard.press(key);
        await page.keyboard.type('over');
        got.push(await box.inputValue());
        for (const key of [CARET.all, 'Backspace']) await page.keyboard.press(key);
      }
      assert.deepEqual(got, ['over', 'over', 'over'], where);
      await page.close();
    }
  });
