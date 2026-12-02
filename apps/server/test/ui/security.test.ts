// Settings → Security in the real page (web/Security.tsx) against a host with sign-in on: the
// app's enrolled devices are listed and can be removed from a browser, asking first (a lost
// iPhone's key ends from a laptop). AH_UI_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { cleanup, http, signIn, startAh, until, type Ah } from '../helpers.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = process.env.AH_UI_SHOTS;

let ah: Ah;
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
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh();
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  browser = await chromium.launch({ executablePath: CHROME });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'), null, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(SHOTS, name), fullPage: true });
}

/** The app's device key and its enrollment with a host-issued code (as test/security/native.test.ts). */
async function enroll(label: string): Promise<{ token: string; deviceId: string }> {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url');
  const code = (await http(ah, 'POST', '/api/auth/code', { token: ah.localToken(), body: {} })).json().code;
  const opts = await http(ah, 'POST', '/api/auth/native/enroll/options', { origin: null, body: { code } });
  assert.equal(opts.status, 200, opts.body);
  const { challengeId, challenge, host } = opts.json();
  const msg = Buffer.from([`ah-native-enroll-v1`, challenge, host, point, label].join('\n'), 'utf8');
  const signature = sign('sha256', msg, { key: privateKey as KeyObject, dsaEncoding: 'der' }).toString('base64url');
  const res = await http(ah, 'POST', '/api/auth/native/enroll/verify', { origin: null, body: { challengeId, publicKey: point, label, signature } });
  assert.equal(res.status, 200, res.body);
  return res.json();
}

/** A browser signed in to the host (its session cookie). */
async function signedIn(options: BrowserContextOptions) {
  const [name, value] = (await signIn(ah, 'Laptop · Chrome')).split('=');
  const ctx = await browser.newContext(options);
  await ctx.addCookies([{ name, value, url: `http://localhost:${ah.port}` }]);
  return ctx;
}

test("desktop: the app's enrolled devices are listed in Security, and Remove asks first, then ends that device's sign-in", { skip, timeout: 90_000 }, async () => {
  const phone = await enroll('Test iPhone');
  await enroll('Test iPad');
  assert.equal((await http(ah, 'GET', '/api/state', { origin: null, token: phone.token })).status, 200);
  const ctx = await signedIn({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/#settings/security`, { waitUntil: 'networkidle' });

  const card = page.locator('.sec-card', { has: page.getByRole('heading', { name: 'Enrolled devices' }) });
  const row = card.locator('.sec-row', { hasText: 'Test iPhone' });
  await row.waitFor();
  await card.locator('.sec-row', { hasText: 'Test iPad' }).waitFor();
  assert.match(await row.locator('.sub').innerText(), /enrolled now · used now/);
  await shot(page, 'security-1-devices.png');

  // Asks first; Cancel leaves it.
  await row.getByRole('button', { name: 'Remove' }).click();
  const ask = page.getByRole('dialog').filter({ hasText: 'Remove Test iPhone?' });
  await ask.getByText('Every sign-in from that device ends and its key is deleted. It needs a new setup code to come back.').waitFor();
  await shot(page, 'security-2-remove.png');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await ask.waitFor({ state: 'detached' });
  assert.equal(await row.count(), 1);

  await row.getByRole('button', { name: 'Remove' }).click();
  await ask.getByRole('button', { name: 'Remove' }).click();
  await row.waitFor({ state: 'detached' });
  await until(async () => (await http(ah, 'GET', '/api/state', { origin: null, token: phone.token })).status === 401, 5000, "the iPhone's sign-in ended");
  assert.deepEqual(
    ((await http(ah, 'GET', '/api/auth/overview', { token: ah.localToken() })).json().devices as Array<{ label: string }>).map((d) => d.label),
    ['Test iPad'],
  );
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: Security lists the enrolled devices', { skip, timeout: 60_000 }, async () => {
  const ctx = await signedIn({ ...devices['iPhone 13'] });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#settings/security`, { waitUntil: 'networkidle' });
  await page.locator('.sec-card', { has: page.getByRole('heading', { name: 'Enrolled devices' }) }).locator('.sec-row', { hasText: 'Test iPad' }).waitFor();
  await shot(page, 'security-3-phone.png');
  await ctx.close();
});
