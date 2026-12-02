// The page as a home-screen app that stays open for days: a deploy under it, the host out of
// reach, what the browser installs. A throwaway ah serving a build of the page, with one
// Claude-shaped stand-in agent (test/fixtures/transcript-agent.js) so there is a composer.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';

let ah: Ah;
let browser: Browser;
let scratch: string;
let dist: string;
let uid: string;
let page0: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-pwa-'));
  // Built here, never AH_UI_DIST: the tests below deploy over it.
  dist = join(scratch, 'dist');
  execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  page0 = readFileSync(join(dist, 'index.html'), 'utf8');
  const fixture = fileURLToPath(new URL('../fixtures/transcript-agent.js', import.meta.url));
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({
      auth: { mode: 'off' },
      idleAfter: 1,
      presets: [{ id: 'claude', name: 'PWA test', command: `exec ${process.execPath} ${fixture}`, match: '^node$', feed: 'claude', models: [{ id: 'sonnet', name: 'Sonnet', args: [], isDefault: true }] }],
    });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files`, label: 'PWA test' } });
  assert.equal(created.status, 201, created.body);
  uid = created.json().uid;
  await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid && w.harnessId && ['idle', 'attention'].includes(w.status)), 20_000, 'the stand-in agent');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** What a deploy does to the page: index.html names another build. Back to the first with none. */
function deploy(build?: string) {
  const html = build ? page0.replace(/<meta name="ah-build" content="[^"]*"/, `<meta name="ah-build" content="${build}"`) : page0;
  if (build) assert.notEqual(html, page0, 'the build names itself in index.html');
  writeFileSync(join(dist, 'index.html'), html);
}

/** The page at the session, its loads counted (the first, then every reload). */
async function open(options: BrowserContextOptions = { viewport: { width: 1280, height: 900 } }) {
  for (const previous of browser.contexts()) await previous.close();
  await http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text: '' } });
  const ctx = await browser.newContext(options);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let loads = 0;
  page.on('load', () => loads++);
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'load' });
  const input = page.getByRole('form', { name: 'Message composer' }).getByRole('textbox', { name: 'Message', exact: true });
  await input.waitFor();
  // The update offer loads just after the page (off the critical path): watching from then on.
  await page.locator('.update-live').waitFor({ state: 'attached' });
  return { ctx, page, input, errors, loads: () => loads };
}

/** The page put down or picked up again, as the browser tells it when the app is switched away from. */
const visibility = (page: Page, state: 'visible' | 'hidden') =>
  page.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
    Object.defineProperty(document, 'hidden', { value: state === 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);

test('a deploy under an open page offers Reload, and the reload keeps what was typed', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, input, errors, loads } = await open();
  await input.fill('half a thought, not sent');
  try {
    deploy('next-build');
    // Back to the page: it asks whether the host still serves its build.
    await visibility(page, 'visible');
    // Said in a live region, so a screen reader hears it.
    await page.getByRole('status').getByText('ah was updated').waitFor({ timeout: 10_000 });
    assert.equal(loads(), 1, 'nothing reloads under a page in front');
    await page.getByRole('status').getByRole('button', { name: 'Reload' }).click();
    await until(() => loads() === 2, 10_000, 'the reload');
    await input.waitFor();
    await until(async () => (await input.inputValue()) === 'half a thought, not sent', 10_000, 'the draft back in the box');
    // The new page is the build the host serves: nothing more to offer.
    await visibility(page, 'visible');
    await page.waitForTimeout(1500);
    assert.equal(await page.getByText('ah was updated').count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    deploy();
    await ctx.close();
  }
});

test('the host back after a drop (a deploy restarts it) is asked at once, with the page in front all along', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, loads, errors } = await open();
  try {
    deploy('next-build');
    await ctx.setOffline(true);
    await page.waitForTimeout(1500);
    await ctx.setOffline(false);
    await page.getByText('ah was updated').waitFor({ timeout: 15_000 });
    assert.equal(loads(), 1);
    // Later: the offer goes, nothing reloads under the page in front.
    await page.getByRole('button', { name: 'Later' }).click();
    assert.equal(await page.getByText('ah was updated').count(), 0);
    assert.equal(loads(), 1);
    assert.deepEqual(errors, []);
  } finally {
    deploy();
    await ctx.close();
  }
});

test('a page put down after a deploy reloads by itself, its draft saved first', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, input, errors, loads } = await open(devices['iPhone 15 Pro']);
  try {
    deploy('next-build');
    await visibility(page, 'visible');
    await page.getByText('ah was updated').waitFor({ timeout: 10_000 });
    // Typed after the offer, and put down before the box's own save is due.
    await input.fill('typed just before switching away');
    await visibility(page, 'hidden');
    await until(() => loads() === 2, 10_000, 'a reload while nobody looks');
    await input.waitFor();
    await until(async () => (await input.inputValue()) === 'typed just before switching away', 10_000, 'the draft back in the box');
    assert.deepEqual(errors, []);
  } finally {
    deploy();
    await ctx.close();
  }
});

test('an open dialog holds the reload until it closes: what it holds is nobody else’s', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, loads } = await open();
  try {
    deploy('next-build');
    await visibility(page, 'visible');
    await page.getByText('ah was updated').waitFor({ timeout: 10_000 });
    await page.evaluate(() => {
      const d = document.createElement('dialog');
      d.id = 'held';
      document.body.append(d);
      d.showModal();
    });
    await visibility(page, 'hidden');
    await page.waitForTimeout(2000);
    assert.equal(loads(), 1, 'no reload over an open dialog');
    await page.evaluate(() => (document.getElementById('held') as HTMLDialogElement).close());
    await visibility(page, 'visible');
    await visibility(page, 'hidden');
    await until(() => loads() === 2, 10_000, 'the reload once nothing is open');
  } finally {
    deploy();
    await ctx.close();
  }
});

test('a page whose build the host still serves offers nothing', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, loads, errors } = await open();
  await visibility(page, 'visible');
  await visibility(page, 'hidden');
  await visibility(page, 'visible');
  await page.waitForTimeout(1500);
  assert.equal(await page.getByText('ah was updated').count(), 0);
  assert.equal(loads(), 1);
  assert.deepEqual(errors, []);
  await ctx.close();
});
