// The page as a home-screen app that stays open for days: a deploy under it, the host out of
// reach, what the browser installs. A throwaway ah serving a build of the page, with one
// Claude-shaped stand-in agent (test/fixtures/transcript-agent.js) so there is a composer.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, connect, type Server, type Socket } from 'node:net';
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
/** Between the browser and the host, as Tailscale is: cut, every connection drops and none connects. */
let link: Server;
let linkPort: number;
let linkUp = true;
const linked = new Set<Socket>();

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
  link = createServer((near) => {
    if (!linkUp) return near.destroy();
    const far = connect(ah.port, '127.0.0.1');
    for (const s of [near, far]) {
      linked.add(s);
      s.on('error', () => {});
      s.on('close', () => (linked.delete(s), near.destroy(), far.destroy()));
    }
    near.pipe(far).pipe(near);
  });
  await new Promise<void>((r) => link.listen(0, '127.0.0.1', r));
  linkPort = (link.address() as { port: number }).port;
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close();
  link?.close();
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
  await page.goto(`http://localhost:${linkPort}/#${uid}`, { waitUntil: 'load' });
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

/** The page with its service worker in charge and the app's first files kept, as after a first visit. */
async function installed(options: BrowserContextOptions = { viewport: { width: 1280, height: 900 } }) {
  const o = await open(options);
  await o.page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
  });
  // What the worker kept on install: the page, and the files it loads first.
  await until(() => o.page.evaluate(async () => (await caches.keys()).length > 0 && !!(await caches.match('/'))), 10_000, 'the page kept');
  return o;
}

/** The host out of reach (Tailscale down, the machine asleep) and back: every connection cut, none made. */
function reachable(up: boolean) {
  linkUp = up;
  if (!up) for (const s of linked) s.destroy();
}

test('a launch with the host out of reach opens ah’s own screen, and ah itself once the host answers', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, errors } = await installed(devices['iPhone 15 Pro']);
  try {
    reachable(false);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: /Can.t reach/ }).waitFor({ timeout: 15_000 });
    assert.ok(await page.getByRole('button', { name: 'Try again' }).isVisible());
    // Nothing the host would have said is on screen: nothing of it was kept.
    assert.equal(await page.getByText('PWA test').count(), 0);
    reachable(true);
    // Back on its own, where it was.
    await page.getByRole('form', { name: 'Message composer' }).waitFor({ timeout: 20_000 });
    assert.deepEqual(errors.filter((e) => !/Failed to fetch|ERR_INTERNET_DISCONNECTED|network/i.test(e)), []);
  } finally {
    reachable(true);
    await ctx.close();
  }
});

test('an open page that loses the host says so over what it last showed, and stops saying it once back', { skip, timeout: 90_000 }, async () => {
  for (const options of [{ viewport: { width: 1280, height: 900 } }, devices['iPhone 15 Pro']]) {
    const { ctx, page, loads } = await open(options);
    try {
      await page.getByText('Ready.').first().waitFor();
      reachable(false);
      const said = page.getByRole('status').getByText(/Can.t reach|offline/);
      await page.getByRole('status').getByText("Can't reach").waitFor({ timeout: 15_000 });
      // What it last showed stays: the conversation is still there.
      assert.ok(await page.getByText('Ready.').first().isVisible());
      // A page's code it hasn't loaded yet can't come either: that's no deploy, and no reload
      // (it would land on "Can't reach", the conversation gone).
      await page.evaluate(() => (location.hash = '#settings'));
      await page.waitForTimeout(3000);
      assert.equal(loads(), 1, 'no reload while the host is away');
      assert.ok(await page.getByRole('status').getByText("Can't reach").isVisible());
      reachable(true);
      await until(async () => (await said.count()) === 0, 20_000, 'the banner gone once back');
      // And what was asked for comes, without a reload.
      await page.locator('h1.page-title', { hasText: 'Settings' }).waitFor({ timeout: 15_000 });
      assert.equal(loads(), 1);
      await page.evaluate(() => (location.hash = '#' + location.hash.slice(1).replace('settings', '')));
      // The device itself offline says that instead.
      await ctx.setOffline(true);
      await page.getByRole('status').getByText('This device is offline').waitFor({ timeout: 10_000 });
      await ctx.setOffline(false);
      await until(async () => (await said.count()) === 0, 20_000, 'the banner gone once online');
    } finally {
      reachable(true);
      await ctx.setOffline(false);
      await ctx.close();
    }
  }
});

test('the service worker keeps the page and its files, never what /api says', { skip, timeout: 90_000 }, async () => {
  const { ctx, page } = await installed();
  try {
    // A conversation, the state, a draft: the page has asked for plenty under /api by now.
    await page.getByText('Ready.').first().waitFor();
    const kept = await page.evaluate(async () => {
      const urls: string[] = [];
      for (const name of await caches.keys()) for (const r of await (await caches.open(name)).keys()) urls.push(new URL(r.url).pathname);
      return urls;
    });
    assert.ok(kept.includes('/'), 'the page');
    assert.ok(kept.some((u) => /^\/assets\/index-.+\.js$/.test(u)), 'its entry script');
    assert.deepEqual(kept.filter((u) => !(u === '/' || u.startsWith('/assets/'))), [], 'nothing else, /api least of all');
  } finally {
    await ctx.close();
  }
});

/** The width and height a PNG says it is (its IHDR). */
const pngSize = (b: Buffer) => [b.readUInt32BE(16), b.readUInt32BE(20)];

test('the manifest installs as an app: its own id, a maskable icon, shortcuts, a share target, one window', { skip, timeout: 60_000 }, async () => {
  const res = await fetch(`http://localhost:${linkPort}/manifest.webmanifest`);
  assert.equal(res.headers.get('content-type'), 'application/manifest+json');
  const m = await res.json();
  assert.equal(m.id, '/');
  assert.equal(m.scope, '/');
  assert.equal(m.start_url, '/');
  assert.ok(m.description);
  assert.deepEqual(m.launch_handler, { client_mode: ['focus-existing', 'auto'] });
  // Every icon is there, the size it says, and one is Android's and Chrome's own shape.
  for (const icon of m.icons) {
    const file = await fetch(`http://localhost:${linkPort}${icon.src}`);
    assert.equal(file.status, 200, icon.src);
    if (icon.type === 'image/png') assert.deepEqual(pngSize(Buffer.from(await file.arrayBuffer())), icon.sizes.split('x').map(Number), icon.src);
  }
  assert.ok(m.icons.some((i: any) => i.purpose === 'maskable' && i.sizes === '512x512'));
  assert.ok(m.icons.some((i: any) => i.sizes === '192x192' && i.type === 'image/png'));
  assert.deepEqual(m.shortcuts.map((s: any) => [s.name, s.url]), [['New session', '/#new'], ['Search', '/#search'], ['Inbox', '/'], ['Review', '/#review']]);
  assert.deepEqual(m.share_target, { action: '/share', method: 'GET', enctype: 'application/x-www-form-urlencoded', params: { title: 'title', text: 'text', url: 'url' } });

  // As Chromium reads it, nothing in the way of installing (in a profile of its own: nothing installs incognito).
  const ctx = await chromium.launchPersistentContext(join(scratch, 'profile'), { executablePath: CHROME });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${linkPort}/`, { waitUntil: 'load' });
  const cdp = await ctx.newCDPSession(page);
  const read = await cdp.send('Page.getAppManifest');
  assert.deepEqual(read.errors, []);
  let why: unknown = null;
  await until(async () => ((why = (await cdp.send('Page.getInstallabilityErrors')).installabilityErrors ?? []) as unknown[]).length === 0, 10_000, 'installable').catch((e) => {
    throw new Error(`${e.message}: ${JSON.stringify(why)}`);
  });
  await ctx.close();
});

test('the New session shortcut opens New session', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext(devices['iPhone 15 Pro']);
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${linkPort}/#new`, { waitUntil: 'load' });
  await page.getByRole('heading', { name: 'New session' }).waitFor({ timeout: 15_000 });
  await ctx.close();
});

test('something shared to ah (Android’s share sheet) starts a session or becomes a note', { skip, timeout: 90_000 }, async () => {
  const shared = `http://localhost:${linkPort}/share?title=${encodeURIComponent('Flaky test')}&text=${encodeURIComponent('It fails one run in five')}&url=${encodeURIComponent('https://example.com/run/42')}`;
  for (const options of [devices['Pixel 7'], { viewport: { width: 1280, height: 900 } }]) {
    const ctx = await browser.newContext(options);
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(shared, { waitUntil: 'load' });
    const sheet = page.getByRole('dialog', { name: 'Shared to ah' });
    await sheet.waitFor({ timeout: 15_000 });
    assert.match(await sheet.innerText(), /It fails one run in five/);
    // The address is ah's own again: a reload doesn't share it twice.
    assert.equal(new URL(page.url()).pathname, '/');
    await sheet.getByRole('button', { name: 'New session' }).click();
    const prompt = page.getByRole('textbox', { name: 'Prompt' });
    await prompt.waitFor();
    assert.equal(await prompt.inputValue(), 'Flaky test\n\nIt fails one run in five\n\nhttps://example.com/run/42');
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(shared, { waitUntil: 'load' });
  await page.getByRole('dialog', { name: 'Shared to ah' }).getByRole('button', { name: 'Note' }).click();
  await page.waitForURL(/#notes\/[\w-]+/);
  await until(async () => (await page.locator('.note-editor textarea').first().inputValue().catch(() => '')).includes('It fails one run in five'), 10_000, 'the note');
  await ctx.close();
});

test('the app already open takes a launch (a shortcut, a share) in its own window', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  // As Chromium hands an installed app's launch to the window it focuses (launch_handler focus-existing).
  await page.addInitScript(() => {
    Object.defineProperty(window, 'launchQueue', { configurable: true, value: { setConsumer: (f: (p: { targetURL: string }) => void) => ((window as any).launch = f) } });
  });
  await page.goto(`http://localhost:${linkPort}/`, { waitUntil: 'load' });
  await page.getByRole('heading', { name: 'Inbox' }).first().waitFor();
  await page.evaluate((u) => (window as any).launch({ targetURL: u }), `http://localhost:${linkPort}/#new`);
  await page.getByRole('heading', { name: 'New session' }).waitFor({ timeout: 10_000 });
  await page.getByRole('button', { name: 'Back' }).first().click();
  await page.evaluate((u) => (window as any).launch({ targetURL: u }), `http://localhost:${linkPort}/share?text=${encodeURIComponent('from the share sheet')}`);
  await page.getByRole('dialog', { name: 'Shared to ah' }).getByText('from the share sheet').waitFor({ timeout: 10_000 });
  await ctx.close();
});
