// ah restarts, updated, under a page that's open and signed in: that page asks for its alerts again
// as it comes back, with no reload, and before it's told they stopped. No push service is asked here:
// this browser's keys are none, so an alert to it ends as it's sealed, which the host's log says.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright-core';
import { cleanup, signIn, startAh, until, type Ah } from '../helpers.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p) => p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';

let ah: Ah;
let browser: Browser;
let scratch: string;
before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-back-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  process.env.AH_DIST = dist;
  ah = await startAh();
  delete process.env.AH_DIST;
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
});
after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

test('an open page gets its alerts back as ah comes back updated, as it is shown, and by a tap on what it was told', { skip, timeout: 90_000 }, async () => {
  const endpoint = 'https://push.invalid/open';
  const file = join(ah.dir, 'state', 'ah', 'push.json');
  const kept = (): any => { try { return JSON.parse(readFileSync(file, 'utf8')).find((d: any) => d.subscription.endpoint === endpoint); } catch { return undefined; } };
  const [name, ...value] = (await signIn(ah, 'Chrome')).split('=');
  const ctx = await browser.newContext();
  try {
    await ctx.grantPermissions(['notifications']);
    await ctx.addCookies([{ name, value: value.join('='), url: `http://localhost:${ah.port}` }]);
    await ctx.addInitScript((endpoint) => {
      localStorage.setItem('ah.pushEvents', JSON.stringify({ waiting: true, done: true, preview: 'private' }));
      let on: unknown = null;
      PushManager.prototype.getSubscription = async () => on as any;
      PushManager.prototype.subscribe = async () => (on = { endpoint, toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }) }) as any;
    }, endpoint);
    const page = await ctx.newPage();
    let asked = 0;
    page.on('request', (r) => void (r.url().endsWith('/api/push/status') && asked++));
    await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'domcontentloaded' });
    const signedIn = (await until(() => kept()?.signIn && kept(), 15_000, 'alerts on')).signIn;
    await page.evaluate(() => ((window as any).same = true));

    // As an ah from before kept it: no word of whose it is.
    await ah.stop();
    writeFileSync(file, JSON.stringify(JSON.parse(readFileSync(file, 'utf8')).map(({ signIn: _, ...d }: any) => d)));
    process.env.AH_DIST = ah.env.AH_DIST;
    const updated = await ah.restart({ port: ah.port });
    delete process.env.AH_DIST;
    await until(() => kept()?.signIn === signedIn, 20_000, 'the open page’s again');
    assert.deepEqual([kept().events, kept().preview, kept().told], [{ waiting: true, done: true }, 'private', undefined]);
    assert.doesNotMatch(updated.log(), /push to .* failed/, 'nobody was told that alerts stopped');

    const more = async (what: string, does: () => Promise<unknown>) => {
      const was = asked;
      await does();
      await until(() => asked > was, 5000, `asked again: ${what}`);
    };
    await more('shown again', () => page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange'))));
    // The tap, as sw.js passes it on: in place.
    await more('tapped', async () => {
      const ok = await page.evaluate(() => new Promise((done) => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = (e) => done(e.data.ok);
        navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'ah:open', url: `${location.origin}/index.html#all` }, ports: [port2] }));
      }));
      assert.equal(ok, true);
    });
    assert.equal(await page.evaluate(() => (window as any).same), true, 'with no reload');

    // A page from before the update is loaded there by the tap (sw.js): its address is ah's own again.
    await page.goto(`http://localhost:${ah.port}/index.html#all`, { waitUntil: 'domcontentloaded' });
    await until(() => page.evaluate(() => location.pathname === '/'), 10_000, 'at /');
  } finally {
    await ctx.close();
  }
});
