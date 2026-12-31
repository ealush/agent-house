// Settings → Security, System and Appearance in the real page (web/Security.tsx, System.tsx,
// Appearance.tsx) against a host with sign-in on: the app's enrolled devices are listed and can
// be removed from a browser, asking first (a lost iPhone's key ends from a laptop); API tokens
// are made (their secret shown once) and revoked; signing a device out asks; a setup code copies,
// says how long it lasts and goes when it expires; a failed rebuild shows its build's output; a
// theme change animates. AH_UI_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { asOwner, cleanup, http, signIn, startAh, until, type Ah } from '../helpers.ts';
import { enrollPasskey, signInWith } from '../passkey.ts';
import { withoutWorker } from './withoutWorker.ts';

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
  const saved = { dist: process.env.AH_DIST, rebuild: process.env.AH_REBUILD_CMD };
  process.env.AH_DIST = dist;
  // Rebuild and restart, stubbed: a build that breaks, saying why on stderr.
  process.env.AH_REBUILD_CMD = 'echo "src/App.tsx(12,3): error TS2304: Cannot find name \'oops\'." >&2; exit 2';
  try {
    ah = await startAh();
  } finally {
    for (const [k, v] of [['AH_DIST', saved.dist], ['AH_REBUILD_CMD', saved.rebuild]] as const) (v === undefined ? delete process.env[k] : (process.env[k] = v));
  }
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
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

test('desktop: where there can be no passkey, the setup page says why once, and offers no field for a code', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  // By its number: a passkey belongs to a name.
  await page.goto(`http://127.0.0.1:${ah.port}/`);
  await page.getByRole('heading', { level: 1, name: /Set up ah|Add this device/ }).waitFor({ timeout: 20_000 });
  assert.equal(await page.getByText('Passkeys need a name, not an IP.').count(), 1);
  assert.equal(await page.getByRole('textbox').count(), 0);
  await shot(page, 'setup-no-passkey.png');
  // By its name, the code goes in and makes one.
  await page.goto(`http://localhost:${ah.port}/`);
  await page.getByRole('textbox', { name: 'Setup code' }).fill('abcde-fghij');
  assert.equal(await page.getByRole('button', { name: 'Create a passkey' }).isEnabled(), true);
  await ctx.close();
});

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
    ((await http(ah, 'GET', '/api/auth/overview', { ...(await asOwner(ah)) })).json().devices as Array<{ label: string }>).map((d) => d.label),
    ['Test iPad'],
  );
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('Removing a passkey says how many sign-ins end, ends them, and signs this device out when it’s its own', { skip, timeout: 120_000 }, async () => {
  // Another way in: the last one can't be removed.
  await enrollPasskey(ah, 'Kept');
  for (const [form, options] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['phone', { ...devices['iPhone 13'] }]] as const) {
    const lost = await enrollPasskey(ah, `Lost laptop ${form}`);
    const again = await signInWith(ah, lost.passkey, `Lost laptop ${form}`);
    const own = await enrollPasskey(ah, `This one ${form}`);
    const [name, value] = own.cookie.split('=');
    const ctx = await browser.newContext(options);
    await ctx.addCookies([{ name, value, url: `http://localhost:${ah.port}` }]);
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    await page.goto(`http://localhost:${ah.port}/#settings/security`, { waitUntil: 'networkidle' });
    const card = page.locator('.sec-card', { has: page.getByRole('heading', { name: 'Passkeys', exact: true }) });
    const row = (label: string) => card.locator('.sec-row', { hasText: label });
    const ask = page.getByRole('dialog').filter({ hasText: 'Remove passkey' });

    await row('Lost laptop').getByRole('button', { name: 'Remove' }).click();
    await ask.getByText('It can no longer be used to sign in. 2 sign-ins made with it end now.', { exact: true }).waitFor();
    assert.equal(await ask.getByRole('checkbox').count(), 0);
    await shot(page, `passkey-${form}-1-lost.png`);
    await ask.getByRole('button', { name: 'Cancel' }).click();
    await ask.waitFor({ state: 'detached' });
    assert.equal((await http(ah, 'GET', '/api/state', { cookie: again })).status, 200, 'cancelled: nothing ended');
    await row('Lost laptop').getByRole('button', { name: 'Remove' }).click();
    await ask.getByRole('button', { name: 'Remove' }).click();
    await page.getByText(`Removed Lost laptop ${form}. 2 sign-ins ended.`).waitFor();
    for (const cookie of [lost.cookie, again]) assert.equal((await http(ah, 'GET', '/api/state', { cookie })).status, 401);

    // One that may be another passkey's: said, with its own box, off until ticked.
    const asked: string[] = [];
    await page.route('**/api/auth/overview', async (r) => {
      const o = await (await r.fetch()).json();
      const mine = o.passkeys.find((p: any) => p.label === `This one ${form}`);
      o.sessions.push({ ...o.sessions[0], id: 'old', label: 'Old laptop', current: false, madeWith: [mine.id, 'another'] });
      return r.fulfill({ json: o });
    });
    await page.route('**/api/auth/passkeys/**', (r) => {
      asked.push(new URL(r.request().url()).search);
      return r.fulfill({ status: 500, json: { error: 'not now' } });
    });
    await row('This one').getByRole('button', { name: 'Remove' }).click();
    const box = ask.getByRole('checkbox', { name: 'Sign that one out too' });
    assert.equal(await box.isChecked(), false);
    await shot(page, `passkey-${form}-2-unsure.png`);
    await box.check();
    await ask.getByRole('button', { name: 'Remove' }).click();
    await page.getByText('not now').waitFor();
    assert.deepEqual(asked, ['?unsure=1']);
    await page.unrouteAll({ behavior: 'wait' });

    // Its own: it says so, and is at the lock screen after it.
    await row('This one').getByRole('button', { name: 'Remove' }).click();
    await ask.getByText('This device is signed in with it, and is signed out.').waitFor();
    await shot(page, `passkey-${form}-3-own.png`);
    await ask.getByRole('button', { name: 'Remove' }).click();
    await page.getByRole('button', { name: /Unlock/ }).first().waitFor();
    await shot(page, `passkey-${form}-4-locked.png`);
    assert.equal((await http(ah, 'GET', '/api/state', { cookie: own.cookie })).status, 401);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('Trusted folders: one line while there are none; each with its folder, since when and the device; Remove asks first', { skip, timeout: 60_000 }, async () => {
  for (const [form, options] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['phone', { ...devices['iPhone 13'] }]] as const) {
    const ctx = await signedIn(options);
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    const at = Math.floor(Date.now() / 1000);
    let trusted = [
      { kind: 'project', name: 'garden', path: '/home/me/code/garden', shortPath: '~/code/garden', at, how: 'yes', by: 'Laptop · Chrome' },
      { kind: 'space', name: 'Shop', path: '/home/me/spaces/Shop', shortPath: '~/spaces/Shop', at, how: 'yes', by: null },
      { kind: 'project', name: 'kitchen', path: '/home/me/code/kitchen', shortPath: '~/code/kitchen', at, how: 'before', by: null, away: true },
    ];
    const asked: unknown[] = [];
    const real = await ctx.request.get(`http://localhost:${ah.port}/api/trust`);
    assert.deepEqual((await real.json()).trusted, []);
    await page.goto(`http://localhost:${ah.port}/#settings/security`, { waitUntil: 'networkidle' });
    const card = page.locator('.sec-card', { has: page.getByRole('heading', { name: 'Trusted folders' }) });
    await card.getByText(/^None on .*\. Say yes when an agent asks/).waitFor();
    assert.equal(await card.locator('.sec-row').count(), 0);

    await page.route('**/api/trust', async (r) => {
      if (r.request().method() === 'DELETE') {
        const body = r.request().postDataJSON();
        asked.push(body);
        trusted = trusted.filter((t) => t.path !== body.path);
        return r.fulfill({ json: { forgotten: [] } });
      }
      return r.fulfill({ json: { host: 'desk', trusted } });
    });
    await page.reload({ waitUntil: 'networkidle' });
    const row = card.locator('.sec-row', { hasText: 'garden' });
    await row.getByText('trusted just now on Laptop · Chrome').waitFor();
    await card.locator('.sec-row', { hasText: 'Shop' }).getByText('Space', { exact: true }).waitFor();
    await card.locator('.sec-row', { hasText: 'kitchen' }).getByText('known from earlier work · just now').waitFor();
    // One another project has the path of now is still listed, to be taken back.
    await card.locator('.sec-row', { hasText: 'kitchen' }).getByText('~/code/kitchen · not at this path now', { exact: true }).waitFor();
    assert.equal(await card.getByText('not at this path now').count(), 1);
    assert.equal(await card.getByRole('button', { name: 'Stop trusting kitchen' }).count(), 1);
    // Without a pointer over it.
    for (const b of await card.getByRole('button').all()) assert.equal(await b.evaluate((el) => getComputedStyle(el).opacity), '1');
    await card.scrollIntoViewIfNeeded();
    await shot(page, `security-trusted-${form}.png`);
    await row.getByRole('button', { name: 'Stop trusting garden' }).click();
    const ask = page.getByRole('dialog').filter({ hasText: 'Stop trusting garden?' });
    await ask.getByText(/an agent that keeps your yes itself may not ask again/).waitFor();
    await shot(page, `security-trusted-remove-${form}.png`);
    assert.deepEqual(asked, [], 'not before you say so');
    await ask.getByRole('button', { name: 'Remove' }).click();
    await row.waitFor({ state: 'detached' });
    assert.deepEqual(asked, [{ path: '/home/me/code/garden', kind: 'project' }]);
    assert.equal(await card.locator('.sec-row').count(), 2);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('phone: Security lists the enrolled devices', { skip, timeout: 60_000 }, async () => {
  const ctx = await signedIn({ ...devices['iPhone 13'] });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#settings/security`, { waitUntil: 'networkidle' });
  await page.locator('.sec-card', { has: page.getByRole('heading', { name: 'Enrolled devices' }) }).locator('.sec-row', { hasText: 'Test iPad' }).waitFor();
  await shot(page, 'security-3-phone.png');
  await ctx.close();
});

test("phone: Security shows what follows the devices only once it knows them, so nothing it shows moves or is guessed", { skip, timeout: 60_000 }, async () => {
  const ctx = await signedIn({ ...devices['iPhone 13'] });
  const page = await ctx.newPage();
  let answer = () => {};
  const held = new Promise<void>((r) => (answer = r));
  await page.route('**/api/auth/overview', async (route) => (await held, route.continue()));
  await page.goto(`http://localhost:${ah.port}/#settings/security`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: 'This device' }).waitFor();
  const cards = () => page.locator('.security .sec-card h2').allInnerTexts();
  assert.deepEqual(await cards(), ['This device']);
  assert.equal(await page.getByText('Not set.').count(), 0, 'no word on a password it has not asked about');
  answer();
  await page.getByRole('heading', { name: 'Add a device' }).waitFor();
  assert.deepEqual((await cards()).slice(0, 4), ['This device', 'Signed-in devices', 'Enrolled devices', 'Add a device']);
  await ctx.close();
});

test('phone: an app left only its alerts says so, with the day they end, and signing it out says what stops', { skip, timeout: 60_000 }, async () => {
  const ctx = await signedIn({ ...devices['iPhone 13'] });
  const page = await ctx.newPage();
  await page.route('**/api/auth/overview', async (r) => {
    const o = await (await r.fetch()).json();
    o.sessions.unshift({ ...o.sessions[0], id: 'idle', label: 'Old iPhone', via: 'native', current: false, native: true, alertsOnly: true, expiresAt: new Date(2031, 4, 9, 12).getTime() });
    return r.fulfill({ json: o });
  });
  await page.goto(`http://localhost:${ah.port}/#settings/security`, { waitUntil: 'networkidle' });
  const row = page.locator('.sec-row', { hasText: 'Old iPhone' });
  await row.getByText(/^alerts only, until (9 May|May 9) · last seen /).waitFor();
  assert.equal(await page.getByText(/alerts only/).count(), 1, 'nobody else');
  await shot(page, 'security-4-alerts-only.png');
  await row.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('dialog').getByText('Its alerts stop now.', { exact: true }).waitFor();
  await page.unrouteAll({ behavior: 'wait' });
  await ctx.close();
});

test('desktop: an API token is made with its name and its secret shown once; Revoke and Sign out ask first', { skip, timeout: 90_000 }, async () => {
  const other = await signIn(ah, 'Old phone · Safari');
  const ctx = await signedIn({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/#settings/security`, { waitUntil: 'networkidle' });

  const tokens = page.locator('.sec-card', { has: page.getByRole('heading', { name: 'API tokens' }) });
  // None yet: a line of its own among the other ways in, not a card saying there's none.
  assert.equal(await tokens.count(), 0);
  await page.getByRole('button', { name: 'New token…' }).click();
  const ask = page.getByRole('dialog').filter({ hasText: 'New API token' });
  await ask.getByRole('textbox').fill('backup script');
  await ask.getByRole('button', { name: 'Make token' }).click();
  const made = tokens.locator('.new-token');
  await made.getByText('“backup script” is ready').waitFor();
  const secret = (await made.locator('code').innerText()).trim();
  assert.match(secret, /^[\w-]{20,}$/);
  await made.getByRole('button', { name: 'Copy' }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), secret);
  await shot(page, 'security-4-token.png');
  await made.getByRole('button', { name: 'Done' }).click();
  await made.waitFor({ state: 'detached' });
  assert.equal(await page.getByText(secret).count(), 0, 'shown once');
  const row = tokens.locator('.sec-row', { hasText: 'backup script' });
  await row.getByRole('button', { name: 'Revoke' }).click();
  const revoke = page.getByRole('dialog').filter({ hasText: 'Revoke “backup script”?' });
  await revoke.getByText('Anything still using it is refused from now on.').waitFor();
  await revoke.getByRole('button', { name: 'Revoke' }).click();
  await row.waitFor({ state: 'detached' });

  // Sign out another device: asked first.
  const signedInRow = page.locator('.sec-card', { has: page.getByRole('heading', { name: 'Signed-in devices' }) }).locator('.sec-row', { hasText: 'Old phone · Safari' });
  await signedInRow.getByRole('button', { name: 'Sign out' }).click();
  const out = page.getByRole('dialog').filter({ hasText: 'Sign out Old phone · Safari?' });
  await out.getByText('That sign-in ends now').waitFor();
  await out.getByRole('button', { name: 'Sign Out' }).click();
  await signedInRow.waitFor({ state: 'detached' });
  assert.equal((await http(ah, 'GET', '/api/state', { cookie: other })).status, 401);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a setup code copies, says how long it lasts, gives way to a new one, and goes when it expires', { skip, timeout: 60_000 }, async () => {
  const ctx = await signedIn({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  await page.clock.install();
  await page.goto(`http://localhost:${ah.port}/#settings/security`, { waitUntil: 'networkidle' });
  const card = page.locator('.sec-card', { has: page.getByRole('heading', { name: 'Add a device' }) });
  await card.getByRole('button', { name: 'Create setup code' }).click();
  const code = (await card.locator('.big-code').innerText()).trim();
  await card.getByText(/Valid for 10 minutes, once/).waitFor();
  await card.getByRole('button', { name: 'Copy the code' }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), code);
  await card.getByRole('button', { name: 'New code' }).click();
  await until(async () => (await card.locator('.big-code').innerText()).trim() !== code, 5000, 'a new code');
  await shot(page, 'security-5-code.png');
  await page.clock.fastForward('10:30');
  await card.getByRole('button', { name: 'Create setup code' }).waitFor();
  assert.equal(await card.locator('.big-code').count(), 0, 'an expired code is gone');
  await ctx.close();
});

test('desktop: a rebuild that fails shows its build output, not just a word', { skip, timeout: 60_000 }, async () => {
  const ctx = await signedIn({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#settings/system`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Rebuild and restart' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Rebuild and restart' }).click();
  const log = page.locator('.build-log');
  await log.waitFor();
  assert.match(await log.innerText(), /error TS2304: Cannot find name 'oops'/);
  await page.getByText("The build failed; the server wasn't restarted.").waitFor();
  await shot(page, 'system-1-build-failed.png');
  await ctx.close();
});

for (const reduce of [false, true]) {
  test(`desktop: switching the theme ${reduce ? 'with reduced motion is instant' : 'animates (a view transition)'}`, { skip, timeout: 60_000 }, async () => {
    const ctx = await signedIn({ viewport: { width: 1440, height: 900 }, reducedMotion: reduce ? 'reduce' : 'no-preference' });
    await ctx.addInitScript(() => {
      const w = window as unknown as { transitions: number };
      w.transitions = 0;
      const real = Document.prototype.startViewTransition;
      if (real) Document.prototype.startViewTransition = function (this: Document, arg: never) {
        w.transitions++;
        return real.call(this, arg);
      } as typeof real;
    });
    const page = await ctx.newPage();
    await page.goto(`http://localhost:${ah.port}/#settings/appearance`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: /^Theme: / }).click();
    await page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: 'Dark', exact: true }).click();
    await until(() => page.evaluate(() => document.documentElement.dataset.theme === 'dark'), 3000, 'dark');
    assert.equal(await page.evaluate(() => (window as unknown as { transitions: number }).transitions), reduce ? 0 : 1);
    await ctx.close();
  });
}
