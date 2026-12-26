// What agents ask you and tell you, in the real page: a question answered with one of its options,
// in your own words, or closed; notices dismissed. The agents ask through their own MCP tools.
// AH_UI_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type Page } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, startBed, transcriptOf } from '../fake-agents.ts';
import { state, tool } from '../hosts-bed.ts';
import { stood } from './stood.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = process.env.AH_UI_SHOTS;

async function shot(page: Page, name: string) {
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
  browser = await chromium.launch({ executablePath: CHROME });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

const asks = async (uid: string, args: object) => {
  const { error, text } = await tool(ah, uid, 'ask_user', args as Record<string, unknown>);
  assert.equal(error, false, text);
};
const heard = (uid: string, what: string) => until(async () => (await transcriptOf(ah, uid))?.includes(what), 20_000, `the session told: ${what}`);

test('desktop: a question is answered with a click or in words, or closed, and the agent hears which', { skip, timeout: 120_000 }, async () => {
  const w = await launch(ah, 'claude', ah.project, 'Storage layer');
  await asks(w.uid, { question: 'Which database should the job queue use?', options: ['Postgres', 'SQLite'], context: 'Both pass the tests. I would take SQLite: one file, and nothing else to run.', timeoutMinutes: 240 });
  await asks(w.uid, { question: 'What should the package be called?' });
  await asks(w.uid, { question: 'Drop Node 22?', options: ['Yes', 'No', 'After the release'] });
  await until(async () => (await state(ah)).jobs.waiting.length === 3, 10_000, 'three waiting');

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  const card = (q: string) => page.locator('.card-decision', { hasText: q });
  const db = card('Which database');
  await db.waitFor();
  assert.match(await db.innerText(), /one file, and nothing else to run/);
  assert.match(await db.locator('.meta').innerText(), /^Storage layer$/, 'who asks');
  assert.match(await db.locator('.card-until').innerText(), /^until ./);
  assert.equal(await db.getByRole('button', { name: 'Go ahead' }).count(), 0, 'a question isn’t a go-ahead');
  await shot(page, 'ask-1-inbox.png');
  await db.getByRole('button', { name: 'SQLite' }).click();
  await db.waitFor({ state: 'detached' });
  await heard(w.uid, 'question=\\"Which database should the job queue use?\\"');
  assert.match((await transcriptOf(ah, w.uid))!, /\\nSQLite\\n<\/ah-message>/);

  const name = card('What should the package');
  assert.equal(await name.getByRole('button', { name: 'Answer' }).count(), 0, 'nothing to send yet');
  await name.getByRole('textbox', { name: /What should the package/ }).fill('ah-queue');
  await name.getByRole('button', { name: 'Answer' }).waitFor();
  await name.getByRole('textbox').press('Enter');
  await name.waitFor({ state: 'detached' });
  await heard(w.uid, 'ah-queue');

  // Answered on another device as you look at it: the card goes, and nothing is said twice.
  const drop = card('Drop Node 22?');
  await drop.getByRole('button', { name: 'Dismiss' }).click();
  await drop.waitFor({ state: 'detached' });
  await heard(w.uid, 'was closed without an answer');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: options and the answer fit; notices are read and dismissed, one or all', { skip, timeout: 120_000 }, async () => {
  const w = await launch(ah, 'codex', ah.project, 'Release notes');
  await asks(w.uid, { question: 'Publish the release notes now?', options: ['Publish now', 'Wait until the build is signed and notarized', 'Leave them out'] });
  for (const [text, level] of [['The nightly build is red: the signing certificate expired.', 'attention'], ['Release notes drafted in docs/release.md.', 'info'], ['Two dependencies were updated.', 'info']]) assert.equal((await tool(ah, w.uid, 'notify_user', { text, level })).error, false);
  await until(async () => (await state(ah)).notices.count === 3, 10_000, 'three notices');

  const ctx = await browser.newContext({ ...devices['iPhone 13'], defaultBrowserType: undefined } as object);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  const list = page.getByRole('region', { name: 'Notices' });
  await list.waitFor();
  assert.equal(await list.locator('.notice').count(), 3);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'nothing runs off the side');
  assert.match(await list.locator('.notice').first().innerText(), /nightly build is red/, 'what needs attention leads');
  assert.match(await page.locator('.card-decision .meta').innerText(), /Release notes/, 'who asks');
  await shot(page, 'ask-2-phone.png');
  await list.scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 600);
  await shot(page, 'ask-3-notices.png');
  await list.getByRole('button', { name: /Dismiss: The nightly/ }).click();
  await until(async () => (await state(ah)).notices.count === 2, 10_000, 'one dismissed');
  // One went, and that moved it.
  await stood(list.getByRole('button', { name: 'Dismiss all' }));
  await list.getByRole('button', { name: 'Dismiss all' }).click();
  await list.waitFor({ state: 'detached' });
  assert.equal((await state(ah)).notices.count, 0);
  // The notices went, and that moved it.
  await stood(page.locator('.card-decision').getByRole('button', { name: 'Leave them out' }));
  await page.locator('.card-decision').getByRole('button', { name: 'Leave them out' }).click();
  await heard(w.uid, 'Leave them out');
  assert.deepEqual(errors, []);
  await ctx.close();
});
