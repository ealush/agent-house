// The page against the browser it runs in: what the host's headers let it use (the
// microphone, for dictation), an open tab outliving the build it loaded (a deploy took its
// chunks away), and a browser that makes no notification from a page (Android Chrome).
// A throwaway ah serving a build of the page; no agent runs, a stand-in draws a prompt.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright-core';
import { ASKS } from './asks.ts';
import { cleanup, startAh, type Ah, until } from '../helpers.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';

let ah: Ah;
let browser: Browser;
let scratch: string;
let url: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-ui-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  // A stand-in agent, named `claude` so ah detects it: a moment in, it asks for permission.
  const bin = join(scratch, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), `#!/bin/bash\nsleep 3\n${ASKS}draw() { printf '\\033[2J\\033[H'; edge; printf ' Bash command\\n\\n   rm -rf build\\n\\n Do you want to proceed?\\n ❯ 1. Yes\\n   2. No\\n'; }\nwhile true; do ask; done\n`);
  chmodSync(join(bin, 'claude'), 0o755);
  const saved = { dist: process.env.AH_DIST, path: process.env.PATH };
  process.env.AH_DIST = dist;
  process.env.PATH = `${bin}:${process.env.PATH}`;
  try {
    ah = await startAh({ auth: { mode: 'off' } });
  } finally {
    process.env.PATH = saved.path;
    if (saved.dist === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved.dist;
  }
  ah.tmux('new-session', '-d', '-s', 'it', '-n', 'zz-idle');
  url = `http://localhost:${ah.port}/`;
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

test('the page may use the microphone, so dictation can listen; the camera stays off', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const allowed = await page.evaluate(() => {
    const policy = (document as any).permissionsPolicy ?? (document as any).featurePolicy;
    return { microphone: policy.allowsFeature('microphone'), camera: policy.allowsFeature('camera') };
  });
  assert.deepEqual(allowed, { microphone: true, camera: false });
  await ctx.close();
});

/** Opens the page at `hash` and counts its loads (the first, then every reload). */
async function counting(hash: string) {
  // With the service worker, which loads a build's files for the page.
  const ctx = await browser.newContext({ serviceWorkers: 'allow' });
  const page = await ctx.newPage();
  let loads = 0;
  page.on('load', () => loads++);
  return { ctx, page, loads: () => loads, go: () => page.goto(url + hash, { waitUntil: 'load' }) };
}

test("a page whose chunk a deploy took away loads the new build once, and opens what was asked", { skip, timeout: 60_000 }, async () => {
  const { ctx, page, loads, go } = await counting('');
  // The tab's build had a Settings chunk the host no longer has; the reloaded page has its own.
  // On the context: the page's service worker (public/sw.js) asks the host for /assets/ itself.
  let documents = 0;
  let missed = 0;
  page.on('request', (r) => void (r.isNavigationRequest() && documents++));
  await ctx.route('**/assets/Settings-*.js', (route) => (documents < 2 ? (missed++, route.fulfill({ status: 404, body: 'Not found' })) : route.continue()));
  await go();
  await page.locator('h1.page-title', { hasText: 'Inbox' }).waitFor();
  // Fetched ahead of its first visit, it's missed already: nobody asked for it, so the page stays.
  await until(() => missed > 0, 10_000, 'the page fetched ahead');
  await page.waitForTimeout(1000);
  assert.equal(loads(), 1, 'no reload for a page nobody opened');
  // After this call has answered: the reload it leads to ends the page the call is made in.
  await page.evaluate(() => void setTimeout(() => (location.hash = '#settings'), 50));
  await page.locator('h1.page-title', { hasText: 'Settings' }).waitFor({ timeout: 15_000 });
  assert.equal(loads(), 2, 'one reload');
  assert.equal(await page.getByText('Something broke').count(), 0);
  await ctx.close();
});

test('a chunk still missing after that reload says so, and never reloads again', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, loads, go } = await counting('');
  await ctx.route('**/assets/Settings-*.js', (route) => route.fulfill({ status: 404, body: 'Not found' }));
  await go();
  await page.locator('h1.page-title', { hasText: 'Inbox' }).waitFor();
  // After this call has answered: the reload it leads to ends the page the call is made in.
  await page.evaluate(() => void setTimeout(() => (location.hash = '#settings'), 50));
  await page.getByText('Something broke').waitFor({ timeout: 15_000 });
  await page.waitForTimeout(3000);
  assert.equal(loads(), 2, 'one reload, no loop');
  await ctx.close();
});

test("a browser that makes no notification from a page (Android Chrome) gets it from the service worker, and the page doesn't break", { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ serviceWorkers: 'allow' });
  await ctx.addInitScript(() => {
    // As Android Chrome: notifications allowed, but only a service worker may show one.
    class PageNotification {
      static permission = 'granted';
      static requestPermission = async () => 'granted';
      constructor() {
        throw new TypeError("Failed to construct 'Notification': Illegal constructor. Use ServiceWorkerRegistration.showNotification() instead.");
      }
    }
    (window as any).Notification = PageNotification;
    // In the background: a page in front nudges instead of notifying (attention.ts).
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    const shown: Array<{ title: string; url: string }> = [];
    (window as any).shown = shown;
    navigator.serviceWorker.getRegistration = async () => ({ showNotification: async (title: string, o: { data?: { url?: string } }) => void shown.push({ title, url: o.data?.url ?? '' }) }) as any;
  });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.locator('h1.page-title', { hasText: 'Inbox' }).waitFor();
  await page.locator('.side-session', { hasText: 'zz-idle' }).first().waitFor({ timeout: 20_000 });
  ah.tmux('new-window', '-t', 'it', '-n', 'zz-asks', 'claude');
  await page.locator('.card-needs', { hasText: 'zz-asks' }).or(page.getByText('Something broke')).waitFor({ timeout: 30_000 });
  assert.equal(await page.getByText('Something broke').count(), 0, `the page broke: ${errors.join('; ')}`);
  await page.waitForFunction(() => (window as any).shown.length > 0, null, { timeout: 10_000 });
  const [shown] = await page.evaluate(() => (window as any).shown);
  assert.match(shown.title, /zz-asks needs you/);
  assert.match(shown.url, /^\/#[\w-]{4,40}$/, "its tap opens the session (sw.js)");
  assert.equal(await page.getByText('Something broke').count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});
