// A Space's tasks and their last check, in the real page against a real host: one said to be done
// whose check failed says so, isn't struck out, stands on top and counts as open; a check says how
// it went, when, and that it was reported. AH_UI_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser } from 'playwright-core';
import { cleanup, http } from '../helpers.ts';
import { startBed } from '../fake-agents.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = process.env.AH_UI_SHOTS;

let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-ui-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  ah = await startBed({}, { AH_DIST: dist });
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

const PHONE = { ...devices['iPhone 13'], viewport: { width: 390, height: 844 } };
for (const [name, space, options] of [
  ['desktop', 'Orbit', { viewport: { width: 1280, height: 800 } }],
  ['phone', 'Atlas', PHONE],
] as const) {
  test(`${name}: a task said to be done whose check failed isn’t settled, until one passes`, { skip, timeout: 120_000 }, async () => {
    assert.equal((await http(ah, 'POST', '/api/spaces', { body: { name: space } })).status, 201);
    const now = Math.floor(Date.now() / 1000);
    const check = (exitCode: number, ago: number) => ({ at: now - ago, command: 'pnpm test', exitCode, ok: exitCode === 0 });
    const ids: Record<string, string> = {};
    for (const [title, priority, status, lastVerify] of [
      ['Write the changelog', 1, 'in_progress', null],
      ['Fix the search field on small screens', 2, 'done', check(0, 720)],
      ['Move the settings page to the new layout', 3, 'done', check(1, 300)],
      ['Try the old importer', 3, 'cancelled', check(1, 7200)],
    ] as const) {
      const r = await http(ah, 'POST', '/api/fleet/tasks', { body: { title, priority, space } });
      ids[title] = r.json().id;
      const set = await http(ah, 'PATCH', `/api/fleet/tasks/${ids[title]}`, { body: { status, ...(lastVerify ? { lastVerify } : {}) } });
      assert.equal(set.status, 200, set.body);
    }
    const ctx = await browser.newContext(options);
    try {
      const page = await ctx.newPage();
      await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
      await page.locator('button.title-pick').click();
      await page.getByRole('menuitemradio', { name: new RegExp(space) }).click();
      await page.getByRole('button', { name: `${space} Space` }).click();
      await page.getByRole('menuitem', { name: 'Tasks' }).click();
      const tasks = page.locator('dialog.space-tool-sheet[open]');
      const rows = tasks.locator('.space-task-row');
      await rows.nth(3).waitFor();
      if (SHOTS) {
        for (const colorScheme of ['light', 'dark'] as const) {
          await page.emulateMedia({ colorScheme });
          await page.waitForTimeout(400);
          await tasks.screenshot({ path: join(SHOTS, `task-check-${name}-${colorScheme}.png`) });
        }
      }

      const title = 'Move the settings page to the new layout';
      assert.deepEqual(await rows.locator('.name').allTextContents(), [title, 'Write the changelog', 'Fix the search field on small screens', 'Try the old importer'], 'on top, the least urgent as it is');
      await tasks.getByRole('heading', { name: `${space} · Tasks (2 open)` }).waitFor();
      const failed = rows.filter({ hasText: title });
      const line = (row: typeof rows) => row.locator('.name').evaluate((e) => getComputedStyle(e).textDecorationLine);
      assert.equal(await line(failed), 'none', 'not struck out');
      await failed.getByText('Check failed (exit 1), reported 5m ago').waitFor();
      const passed = rows.filter({ hasText: 'Fix the search field' });
      assert.equal(await line(passed), 'line-through');
      await passed.getByText('Check passed, reported 12m ago').waitFor();
      assert.equal(await line(rows.filter({ hasText: 'old importer' })), 'line-through', 'cancelled is over, whatever its check said');

      // Its state says both, whole and on the screen, and still opens the states with Done as the one it has.
      const state = failed.getByRole('button', { name: `${title}: Says done, check failed` });
      const box = (await state.boundingBox())!;
      assert.equal(await state.locator('svg').evaluate((e) => Math.round(e.getBoundingClientRect().width)), 14, 'its chevron whole');
      assert.ok(box.x >= 0 && box.x + box.width <= options.viewport.width, `in view (${box.x}+${box.width})`);
      assert.equal(await state.evaluate((e) => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1), false, 'not cut');
      assert.equal(await tasks.locator('.space-tool-body').evaluate((e) => e.scrollWidth - e.clientWidth), 0, 'nothing to scroll sideways');
      await state.click();
      assert.equal(await page.getByRole('menuitemradio', { name: 'Done' }).getAttribute('aria-checked'), 'true');
      await page.keyboard.press('Escape');

      // Checked again, and it passes: done like any other.
      assert.equal((await http(ah, 'PATCH', `/api/fleet/tasks/${ids[title]}`, { body: { lastVerify: check(0, 0) } })).status, 200);
      await failed.getByRole('button', { name: `${title}: Done` }).waitFor();
      await failed.getByText('Check passed, reported just now').waitFor();
      assert.equal(await line(failed), 'line-through');
      await tasks.getByRole('heading', { name: `${space} · Tasks (1 open)` }).waitFor();
    } finally {
      await ctx.close();
    }
  });
}
