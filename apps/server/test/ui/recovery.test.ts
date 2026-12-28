// Recovery in the real page: a rate-limited session says it's limited and until when;
// switching on "Keep going after limits and crashes" from its menu schedules it to go
// on at the reset. AH_UI_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Locator, type Page } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, startBed, windows } from '../fake-agents.ts';
import { openLevel } from './menus.ts';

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
  ah = await startBed({ recovery: { auto: false, jitterSeconds: 0 } }, { AH_DIST: dist });
  browser = await chromium.launch({ executablePath: CHROME });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

test('desktop: a limited session says until when; switching recovery on schedules it', { skip, timeout: 120_000 }, async () => {
  const s = await launch(ah, 'claude', ah.project, 'Long task');
  await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'RATELIMIT 900' } });
  await until(async () => (await windows(ah)).find((w) => w.uid === s.uid)?.recovery?.state === 'waiting_capacity', 15000, 'limited');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/#${s.uid}`, { waitUntil: 'networkidle' });
  const pill = page.locator('.session-line .pill', { hasText: '↻' });
  await pill.waitFor();
  assert.match(await pill.innerText(), /limited until/);
  await shot(page, 'recovery-1-limited.png');
  await page.getByRole('button', { name: 'More' }).first().click();
  await openLevel(page, 'More');
  await page.getByRole('menuitemcheckbox', { name: /Keep going after limits/ }).click();
  await page.locator('.session-line .pill', { hasText: 'going on at' }).waitFor();
  await shot(page, 'recovery-2-scheduled.png');
  assert.equal((await http(ah, 'GET', `/api/sessions/${s.uid}/recovery`)).json().auto, true);
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const [name, options] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]] as const)
test(`${name}: what’s queued at the limit says it goes in at the reset, in the box’s one line, and Send now still sends it`, { skip, timeout: 120_000 }, async () => {
  const s = await launch(ah, 'claude', ah.project, `Queued at a limit, ${name}`);
  const send = (text: string) => http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text } });
  const view = async () => (await windows(ah)).find((w) => w.uid === s.uid);
  await send('SLOW 2500');
  await until(async () => (await view())?.status === 'busy', 15_000, 'working');
  await send('RATELIMIT 900');
  await send('then update the changelog');
  await until(async () => (await view())?.queueHeld?.reason === 'limit', 30_000, 'held at its limit');
  const ctx = await browser.newContext(options);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await page.goto(`http://localhost:${ah.port}/#${s.uid}`, { waitUntil: 'networkidle' });
  const press = (l: Locator) => (name === 'phone' ? l.tap() : l.click());
  const line = page.locator('.composer .queue-tray:not(.waiting) > .queue-fold');
  await line.waitFor({ timeout: 15_000 });
  assert.match((await line.innerText()).replace(/\s+/g, ' '), /^Next then update the changelog Sent once its usage limit resets/);
  // All of it can be read: neither line is cut at its end, and it stays inside the box.
  assert.deepEqual(await line.evaluate((el) => {
    const box = el.closest('.composer')!.getBoundingClientRect();
    return [...el.querySelectorAll<HTMLElement>('.queue-words, .queue-line')].map((w) => w.scrollWidth <= w.clientWidth + 1 && w.getBoundingClientRect().right <= box.right && w.getBoundingClientRect().left >= box.left);
  }), [true, true]);
  await shot(page, `queue-1-at-a-limit-${name}.png`);
  await press(line);
  await press(page.getByRole('list', { name: 'Queued messages' }).getByRole('button', { name: 'Send this now', exact: true }).first());
  await until(async () => !(await view())?.queued, 15_000, 'your word sends it');
  await page.getByText('Sent once its usage limit resets').first().waitFor({ state: 'detached', timeout: 15_000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('ended on purpose at its limit, its page says why it stays ended and what still waits in it', { skip, timeout: 120_000 }, async () => {
  const s = await launch(ah, 'claude', ah.project, 'Ended task');
  await http(ah, 'POST', `/api/sessions/${s.uid}/recovery`, { body: { auto: true } });
  await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'RATELIMIT 900' } });
  await until(async () => (await windows(ah)).find((w) => w.uid === s.uid)?.recovery?.state === 'scheduled', 15000, 'limited');
  const waits = (n: number) => until(async () => (await windows(ah)).find((w) => w.uid === s.uid)?.queued === n, 10000, `${n} waiting`);
  await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'Then the tests' } });
  await waits(1);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#${s.uid}`, { waitUntil: 'networkidle' });
  await http(ah, 'POST', `/api/sessions/${s.uid}/terminate`);
  const note = page.locator('.ended-session .interrupted-note');
  await note.waitFor({ timeout: 15000 });
  assert.equal(await note.innerText(), 'Keep going is on, but this session was ended on purpose, so it stays ended. A message still waits in it, and goes in after you resume.');
  await shot(page, 'recovery-ended.png');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(500);
  await shot(page, 'recovery-ended-phone.png');
  await ctx.close();
  // One with nothing left in it says nothing of the kind.
  const plain = await launch(ah, 'claude', ah.project, 'Plain');
  await http(ah, 'POST', `/api/sessions/${plain.uid}/terminate`);
  const quiet = await (await browser.newContext()).newPage();
  await quiet.goto(`http://localhost:${ah.port}/#${plain.uid}`, { waitUntil: 'networkidle' });
  await quiet.locator('.ended-session').waitFor({ timeout: 15000 });
  await quiet.waitForTimeout(1000);
  assert.equal(await quiet.locator('.ended-session .interrupted-note').count(), 0);
  await quiet.context().close();
});
