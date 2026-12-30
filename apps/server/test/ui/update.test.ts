// Settings → System → Version in the real page, after an update (serverUpdate 2): while its
// watchdog decides, the card waits and reads the version until it says; an update that
// didn't start and was undone says so, why, and what ah said; one that took says nothing
// more than the version. The update's record is written as the watchdog writes it
// (server/updateWatchdog.ts). Desktop and phone, light and dark. AH_UI_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { cleanup, until } from '../helpers.ts';
import { startBed } from '../fake-agents.ts';
import { writeRecord, type UpdatePlan, type UpdateRecord } from '../../server/updateWatchdog.ts';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = process.env.AH_UI_SHOTS;

let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;

const FROM = '758be3a73a5046827ae5d6d71e72b3aff81102a1';
const TO = '16c5e1f8f61d149330deb582fbdc1405847a3206';
// What a failed migration says, as the watchdog records it from the new server.
const P3018 =
  'the new server: prisma migrate deploy failed: Error: P3018\n\nA migration failed to apply. New migrations cannot be applied before the error is recovered from.\n\nMigration name: 29990101000000_broken\n\nDatabase error:\nno such table: Nowhere';
const LOG = "ahheal.service: Main process exited, code=exited, status=1/FAILURE\nahheal.service: Failed with result 'exit-code'.";

function record(change: Partial<UpdateRecord>) {
  const now = Date.now();
  writeRecord(join(ah.dir, 'state', 'ah', 'update.json'), { phase: 'restarting', from: FROM, to: TO, startedAt: now, at: now, plan: { from: FROM, to: TO } as UpdatePlan, ...change });
}

/** The page with the Version card in view (it's below the fold, in a pane of its own). */
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.locator('.sec-card', { has: page.getByRole('heading', { name: 'Version' }) }).scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'), null, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(SHOTS, name) });
}

async function open(options: BrowserContextOptions, theme: 'light' | 'dark' = 'light') {
  for (const previous of browser.contexts()) await previous.close();
  const ctx = await browser.newContext({ ...options, colorScheme: theme });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript((t) => (localStorage.setItem('ah.view', 'gui'), localStorage.setItem('ah.theme', t)), theme);
  await page.goto(`http://localhost:${ah.port}/#settings/system`, { waitUntil: 'domcontentloaded' });
  const card = page.locator('.sec-card', { has: page.getByRole('heading', { name: 'Version' }) });
  await card.waitFor();
  return { page, errors, card };
}

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-ui-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  ah = await startBed({}, { AH_DIST: dist, AH_USAGE: '0' });
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

test('desktop: the card waits while the watchdog decides, then says the update was undone and why', { skip, timeout: 60_000 }, async () => {
  // Watched by a live process: this one.
  record({ phase: 'restarting', watchdog: process.pid });
  const { page, errors, card } = await open({ viewport: { width: 1440, height: 1000 } });
  await card.getByText('Updating to 16c5e1f8: waiting for the new server to start…').waitFor();
  assert.equal(await card.getByRole('button', { name: 'Check for updates' }).isDisabled(), true, 'no second update while it decides');
  await shot(page, 'update-waiting-desktop-light.png');

  // The new server's migrations failed; the watchdog went back.
  record({ phase: 'rolled_back', reason: P3018, log: LOG });
  const warn = card.locator('.warn');
  await until(() => warn.isVisible(), 8000, 'the card read how it went');
  const said = await warn.innerText();
  assert.match(said, /The update to 16c5e1f8 didn't start, so ah went back to 758be3a7, which runs again\./);
  assert.match(said, /Why: the new server: prisma migrate deploy failed: Error: P3018$/, 'the gist, not all of it');
  assert.equal(await card.getByRole('button', { name: 'Check for updates' }).isDisabled(), false, 'the next update may go');
  await card.getByText('What it said').click();
  const pre = card.locator('.update-why pre');
  await until(() => pre.isVisible(), 3000, 'the details open');
  const details = await pre.innerText();
  assert.match(details, /no such table: Nowhere/);
  assert.match(details, /status=1\/FAILURE/, "and the end of ah's log");
  await shot(page, 'update-rolled-back-desktop-light.png');
  assert.deepEqual(errors, []);
});

test('desktop dark and phone: rolled back, and a rollback that didn’t finish', { skip, timeout: 60_000 }, async () => {
  record({ phase: 'rolled_back', reason: P3018, log: LOG });
  const dark = await open({ viewport: { width: 1440, height: 1000 } }, 'dark');
  await dark.card.locator('.warn').waitFor();
  await dark.card.getByText('What it said').click();
  await shot(dark.page, 'update-rolled-back-desktop-dark.png');

  record({ phase: 'rollback_failed', reason: "the new server: it didn't answer within 180s; then building 758be3a7 again: pnpm build: ERR_PNPM_NO_LOCKFILE", log: LOG });
  const phone = await open({ ...devices['iPhone 15 Pro'] }, 'dark');
  await phone.card.locator('.warn').waitFor();
  const said = await phone.card.locator('.warn').innerText();
  assert.match(said, /didn't start, and going back to 758be3a7 didn't finish either/);
  assert.match(said, /ERR_PNPM_NO_LOCKFILE$/);
  assert.equal(await phone.card.locator('.hint code').innerText(), 'journalctl --user -u ah', 'where to look on the host');
  await shot(phone.page, 'update-rollback-failed-phone-dark.png');
  const width = await phone.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(width <= 0, 'no sideways scroll on a phone');
  assert.deepEqual([...dark.errors, ...phone.errors], []);
});

test('an update that took, or a watchdog gone before it said', { skip, timeout: 60_000 }, async () => {
  record({ phase: 'updated' });
  let { card } = await open({ viewport: { width: 1440, height: 1000 } });
  await card.getByRole('button', { name: 'Check for updates' }).waitFor();
  assert.equal(await card.locator('.warn, .panel-msg').count(), 0, 'nothing more than the version');

  // A dead pid (the machine restarted under it): interrupted, and nothing to wait for.
  record({ phase: 'restarting', watchdog: 2 ** 22 + 12345 });
  ({ card } = await open({ viewport: { width: 1440, height: 1000 } }));
  await card.locator('.warn').waitFor();
  assert.match(await card.locator('.warn').innerText(), /The update to 16c5e1f8 was interrupted before it said whether the new server started\./);
  assert.equal(await card.getByRole('button', { name: 'Check for updates' }).isDisabled(), false);
});

test("a page newer than the server running it (rebuilt, not restarted) says so with Restart; an up-to-date one says nothing", { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  // Its one session is quiet, so the Inbox says that nothing needs you.
  await page.getByText('Nothing needs you.', { exact: true }).waitFor();
  assert.equal(await page.locator('.stale-banner').count(), 0, 'the same build as the server: nothing to say');
  await ctx.close();

  // The server still running an older build: it announces fewer features than the page knows.
  const older = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await overHttp(older);
  await older.route('**/api/events**', (r) => r.abort());
  await older.route('**/api/state', async (r) => {
    const res = await r.fetch();
    const body = await res.json();
    delete body.features.messageFrom;
    await r.fulfill({ response: res, json: body });
  });
  const stale = await older.newPage();
  await stale.goto(`http://localhost:${ah.port}/`, { waitUntil: 'domcontentloaded' });
  const banner = stale.locator('.stale-banner');
  await banner.waitFor({ timeout: 20_000 });
  assert.match(await banner.innerText(), /newer than the running ah server/);
  await banner.getByRole('button', { name: 'Restart' }).waitFor();
  await older.unrouteAll({ behavior: 'wait' });
  await older.close();
});

/** A hub's Version (houseUpdate 1): this server's own answer, with joined machines as `change` says. */
async function asHub(page: Page, change: (v: Record<string, unknown>) => Record<string, unknown>) {
  await page.route('**/api/system/version', async (r) => {
    const res = await r.fetch();
    await r.fulfill({ response: res, json: change(await res.json()) });
  });
}

const machine = (o: Record<string, unknown>) => ({ id: `h-${o.name}`, online: true, os: 'darwin', commit: TO, version: TO.slice(0, 8), updates: true, update: null, ...o });
const outcome = (phase: string, reason: string | null = null, code: string | null = null) => ({ phase, at: Date.now(), reason, code });

test("a hub's Version: each other machine, the commit it runs, and how its part of the House update went", { skip, timeout: 60_000 }, async () => {
  record({ phase: 'updated' });
  for (const [options, theme, name] of [[{ viewport: { width: 1440, height: 1000 } }, 'light', 'desktop-light'], [{ ...devices['iPhone 15 Pro'] }, 'dark', 'phone-dark']] as const) {
    for (const previous of browser.contexts()) await previous.close();
    const ctx = await browser.newContext({ ...options, colorScheme: theme });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await asHub(page, (v) => ({
      ...v,
      house: { to: TO, startedAt: Date.now(), hub: 'updated' },
      hosts: [
        machine({ name: 'studio', update: outcome('updated') }),
        machine({ name: 'mini', commit: FROM, version: FROM.slice(0, 8), update: outcome('rolled_back', P3018, 'rolled_back') }),
        machine({ name: 'pi', commit: null, version: 'a1b2c3d', os: 'linux', update: outcome('by_hand', 'Its ah is from before a House could update it: run ah update there once, and Version covers it after that.', 'unsupported_on_host') }),
        machine({ name: 'laptop', online: false, commit: FROM, version: FROM.slice(0, 8), update: outcome('waiting') }),
        machine({ name: 'server', commit: FROM, updates: false, update: outcome('refused', "This host's own config keeps its hub from updating it (updatesFromHub: false): update it there by hand.", 'updates_refused') }),
      ],
    }));
    await page.addInitScript((t) => (localStorage.setItem('ah.view', 'gui'), localStorage.setItem('ah.theme', t)), theme);
    await page.goto(`http://localhost:${ah.port}/#settings/system`, { waitUntil: 'domcontentloaded' });
    const card = page.locator('.sec-card', { has: page.getByRole('heading', { name: 'Version' }) });
    const row = (n: string) => card.locator('.house-machine', { has: page.locator('.house-machine-name', { hasText: n }) });
    await row('studio').waitFor();
    assert.match(await row('studio').innerText(), /16c5e1f8[\s\S]*Updated to 16c5e1f8\./);
    const mini = await row('mini').innerText();
    assert.match(mini, /758be3a7[\s\S]*Its new server didn’t start, so it went back to 758be3a7\. Why: the new server: prisma migrate deploy failed: Error: P3018/);
    assert.doesNotMatch(mini, /no such table/, 'the gist, the rest behind What it said');
    await row('mini').getByText('What it said').click();
    const pre = row('mini').locator('pre');
    await until(() => pre.isVisible(), 3000, 'the details open');
    assert.match(await pre.innerText(), /no such table: Nowhere/);
    assert.match(await row('pi').innerText(), /a1b2c3d[\s\S]*run ah update there once/);
    assert.match(await row('laptop').innerText(), /· away[\s\S]*Away: it updates when it’s back\./);
    assert.match(await row('server').innerText(), /updated by hand only[\s\S]*Refused: This host's own config keeps its hub from updating it/);
    // Nothing is still on its way: nothing to wait for, and the next update may go.
    assert.equal(await card.getByRole('button', { name: 'Check for updates' }).isDisabled(), false);
    await shot(page, `house-machines-${name}.png`);
    const width = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(width <= 0, 'no sideways scroll');
    assert.deepEqual(errors, []);
    await page.unrouteAll({ behavior: 'wait' });
    await ctx.close();
  }
});

test('a hub up to date with machines behind it: Update every machine asks for the House, and the card follows each one', { skip, timeout: 60_000 }, async () => {
  record({ phase: 'updated' });
  for (const previous of browser.contexts()) await previous.close();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  let stage: 'before' | 'asked' | 'done' = 'before';
  let runs = '';
  await asHub(page, (v) => {
    runs = (v.running as { commit: string }).commit;
    const studio = stage === 'before' ? machine({ name: 'studio', commit: FROM }) : machine({ name: 'studio', commit: stage === 'done' ? runs : FROM, update: outcome(stage === 'done' ? 'updated' : 'asked') });
    return { ...v, house: stage === 'before' ? null : { to: runs, startedAt: Date.now(), hub: 'updated' }, hosts: [studio] };
  });
  const asked: unknown[] = [];
  await page.route('**/api/system/update', async (r) => {
    const body = r.request().postDataJSON();
    if (body.check) return r.fulfill({ json: { current: {}, running: { commit: runs }, target: { commit: runs, committedAt: '2026-12-21T12:00:00Z', subject: 'x' }, behind: 0, missing: [] } });
    asked.push(body);
    stage = 'asked';
    return r.fulfill({ json: { ok: true, updated: false, from: runs, to: runs, restarting: false } });
  });
  await page.addInitScript(() => (localStorage.setItem('ah.view', 'gui'), localStorage.setItem('ah.theme', 'light')));
  await page.goto(`http://localhost:${ah.port}/#settings/system`, { waitUntil: 'domcontentloaded' });
  const card = page.locator('.sec-card', { has: page.getByRole('heading', { name: 'Version' }) });
  await card.locator('.house-machine').waitFor();
  assert.match(await card.locator('.house-machine').innerText(), /Behind\./);
  await card.getByRole('button', { name: 'Check for updates' }).click();
  await card.getByText('Up to date with GitHub; one other machine is behind it.').waitFor();
  await card.getByRole('button', { name: 'Update every machine' }).click();
  const dialog = page.getByRole('dialog');
  assert.match(await dialog.innerText(), /the other machine updates to the same commit, each from its own GitHub/);
  await dialog.getByRole('button', { name: 'Update every machine' }).click();
  await card.getByText('Asked to update: installing and building…').waitFor();
  assert.deepEqual(asked, [{ house: true }]);
  assert.equal(await card.getByRole('button', { name: 'Check for updates' }).isDisabled(), true, 'no second update while one is on its way');
  stage = 'done';
  await card.getByText(`Updated to ${runs.slice(0, 8)}.`).waitFor({ timeout: 10_000 });
  assert.equal(await card.getByRole('button', { name: 'Check for updates' }).isDisabled(), false);
  await shot(page, 'house-update-followed-desktop-light.png');
  await page.unrouteAll({ behavior: 'wait' });
  await ctx.close();
});
