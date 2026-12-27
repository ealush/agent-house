// Continue in, in the real page: the session menu's Continue in Codex shows what
// carries over before anything starts, then opens the Codex session, which says
// where it came from. Stand-in agents (test/fixtures/fake-harness.js).
// AH_UI_SHOTS=<dir> saves screenshots of each step.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright-core';
import { cleanup, until } from '../helpers.ts';
import { launch, say, startBed, windows } from '../fake-agents.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = process.env.AH_UI_SHOTS;
/** A screenshot once transitions have finished (the page fades between sessions). */
async function shot(page: import('playwright-core').Page, name: string) {
  if (!SHOTS) return;
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'), null, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(SHOTS, name) });
}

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

test('desktop: Continue in Codex previews what carries over, then opens a Codex session that says where it came from', { skip, timeout: 120_000 }, async () => {
  const claude = await launch(ah, 'claude', ah.project, 'Login fix');
  await say(ah, claude.uid, 'Fix the flaky login test in auth.spec.ts');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/#${claude.uid}`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'More' }).first().click();
  await page.getByRole('menuitem', { name: 'Continue in Codex' }).click();
  const dialog = page.locator('dialog[open]', { hasText: 'Continue in Codex' });
  await dialog.getByText('does not transfer').first().waitFor({ timeout: 8000 }).catch(async (err) => {
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'continue-0-failed.png') });
    throw new Error(`${err.message}\n${await page.locator('dialog[open]').innerText().catch(() => '(no dialog)')}`);
  });
  assert.match(await dialog.innerText(), /reconstructed from Claude Code's transcript/);
  await shot(page, 'continue-1-preview.png');
  await dialog.getByText("What doesn't carry over").click();
  await dialog.locator('.continue-limits li').first().waitFor();
  await shot(page, 'continue-2-limits.png');
  await dialog.getByRole('button', { name: 'Continue in Codex' }).click();
  const codex = await until(async () => (await windows(ah)).find((w) => w.agent === 'codex'), 15000, 'codex session');
  await page.waitForFunction((uid) => location.hash.endsWith(uid), codex.uid);
  // The header has where it works; where it came from is in its menu.
  const more = page.locator('.session-head').getByRole('button', { name: 'More' });
  const from = page.getByRole('menuitem', { name: /Continued from Claude Code/ });
  await page.locator('.session-head, header').filter({ hasText: 'Codex' }).first().waitFor().catch(() => {});
  await shot(page, 'continue-3-codex.png');
  await more.click();
  assert.match(await from.innerText(), /Login fix/);
  await from.click();
  await page.waitForFunction((uid) => location.hash.endsWith(uid), claude.uid);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: with an older host the page puts the conversation’s words together itself; a deploy that took that part away loads the new build, and says nothing false', { skip, timeout: 90_000 }, async () => {
  const claude = await launch(ah, 'claude', ah.project, 'Cache keys');
  await say(ah, claude.uid, 'Key the cache by user');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  // An older host has no such route.
  await ctx.route('**/api/portable/conversations/*/preview', (route) => route.fulfill({ status: 404, json: { error: 'Not found' } }));
  let gone = true;
  let asked = 0;
  await ctx.route('**/assets/handoff-*.js', (route) => (asked++, gone ? route.fulfill({ status: 404, body: 'Not found' }) : route.continue()));
  await page.goto(`http://localhost:${ah.port}/#${claude.uid}`, { waitUntil: 'networkidle' });
  let loads = 0;
  page.on('load', () => (loads++, (gone = false)));
  let told = '';
  await page.exposeFunction('told', (text: string) => void (told += text));
  await page.evaluate(() => new MutationObserver(() => /Couldn.t read/.test(document.body.innerText) && (window as any).told('Couldn’t read')).observe(document.body, { childList: true, subtree: true, characterData: true }));
  const pick = async () => {
    await page.getByRole('button', { name: 'More' }).first().click();
    await page.getByRole('menuitem', { name: 'Continue in Codex' }).click();
  };
  await pick();
  await until(async () => loads === 1, 15_000, 'the new build');
  assert.equal(asked, 1);
  assert.equal(told, '', 'nothing was wrong with the conversation');
  await pick();
  const prompt = page.locator('#ns-prompt');
  await until(async () => /Key the cache by user/.test(await prompt.inputValue().catch(() => '')), 15_000, 'New session, with its words');
  await ctx.close();
});

test('desktop: that part still missing right after such a reload: the page says a part of it is missing, not that the conversation couldn’t be read', { skip, timeout: 60_000 }, async () => {
  const claude = await launch(ah, 'claude', ah.project, 'Session keys');
  await say(ah, claude.uid, 'Key the sessions by host');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await ctx.route('**/api/portable/conversations/*/preview', (route) => route.fulfill({ status: 404, json: { error: 'Not found' } }));
  await ctx.route('**/assets/handoff-*.js', (route) => route.fulfill({ status: 404, body: 'Not found' }));
  await page.goto(`http://localhost:${ah.port}/#${claude.uid}`, { waitUntil: 'networkidle' });
  let loads = 0;
  page.on('load', () => loads++);
  const pick = async () => {
    await page.getByRole('button', { name: 'More' }).first().click();
    await page.getByRole('menuitem', { name: 'Continue in Codex' }).click();
  };
  await pick();
  await until(async () => loads === 1, 15_000, 'the new build');
  await pick();
  const said = page.locator('.toast', { hasText: 'Couldn’t continue in Codex' });
  await said.waitFor({ timeout: 10_000 });
  assert.match(await said.innerText(), /part of this page is missing/);
  assert.equal(await page.getByText(/Couldn.t read the conversation|can.t be reached/).count(), 0);
  assert.equal(loads, 1, 'not loaded again and again');

  // Its Reload asks first where words would be lost with the page, as the one for a new build does.
  await page.locator('.side-foot .new-btn').click();
  const words = page.locator('#ns-prompt');
  await words.fill('Give every host its own key');
  await said.getByRole('button', { name: 'Reload' }).click();
  const asks = page.locator('dialog[open]', { hasText: 'Reload anyway?' });
  await asks.waitFor({ timeout: 8000 });
  await asks.getByRole('button', { name: 'Keep writing' }).click();
  await asks.waitFor({ state: 'detached' });
  assert.equal(await words.inputValue(), 'Give every host its own key');
  assert.equal(loads, 1, 'no reload over them');
  await ctx.close();
});
