// The page as a home-screen app that stays open for days: a deploy under it, the host out of
// reach, what the browser installs. A throwaway ah serving a build of the page, with one
// Claude-shaped stand-in agent (test/fixtures/transcript-agent.js) so there is a composer.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, connect, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContext, type BrowserContextOptions, type Page } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';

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
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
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
  // With its service worker, as an installed app has.
  const ctx = await browser.newContext({ serviceWorkers: 'allow', ...options });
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

test('words in a box the host doesn’t keep hold the reload of a page put down', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, loads } = await open();
  try {
    deploy('next-build');
    await visibility(page, 'visible');
    await page.getByText('ah was updated').waitFor({ timeout: 10_000 });
    // Any box: a new one counts without anyone having listed it (web/unsent.ts).
    await page.evaluate(() => document.body.append(Object.assign(document.createElement('textarea'), { id: 'mine' })));
    await page.locator('#mine').pressSequentially('not sent');
    await visibility(page, 'hidden');
    await page.waitForTimeout(2000);
    assert.equal(loads(), 1, 'no reload over them');
    // Saved where they stand (`data-saved`), they're nobody's to lose.
    await page.locator('#mine').evaluate((el) => (el.dataset.saved = 'not sent'));
    await visibility(page, 'visible');
    await visibility(page, 'hidden');
    await until(() => loads() === 2, 10_000, 'the reload once they’re saved');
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

/** Every connection this browser may have to the host, held: as tabs of an ah from before do, one stream each. */
async function hold(page: Page, n: number) {
  await page.goto(`http://localhost:${linkPort}/icon.svg`);
  await page.evaluate(async (n) => {
    const held = ((window as any).held = Array.from({ length: n }, () => new EventSource('/api/events')));
    await Promise.all(held.map((es) => new Promise((r) => (es.onopen = r))));
  }, n);
}

test('a tab the browser has no connection left for says that, not that the host is away', { skip, timeout: 90_000 }, async () => {
  const { ctx, page } = await installed();
  try {
    // Pages of a host from before /ws/live, where each stream takes a connection.
    await overHttp(ctx);
    await page.reload();
    await page.getByRole('form', { name: 'Message composer' }).waitFor();
    // The page in front has its state stream and its conversation's; these take the rest of the six.
    const holder = await ctx.newPage();
    await hold(holder, 4);
    const late = await ctx.newPage();
    await late.goto(`http://localhost:${linkPort}/`, { waitUntil: 'commit', timeout: 20_000 });
    await late.getByRole('heading', { name: 'No connection left for this tab' }).waitFor({ timeout: 25_000 });
    assert.equal(await late.getByText(/Can.t reach/).count(), 0);
    // One closed: this one opens by itself.
    await holder.close();
    await late.locator('.sidebar').waitFor({ timeout: 25_000 });
    // The host really gone, with another tab open: that's what it says.
    reachable(false);
    await late.reload({ waitUntil: 'commit' });
    await late.getByRole('heading', { name: /Can.t reach/ }).waitFor({ timeout: 25_000 });
    assert.equal(await late.getByText('No connection left').count(), 0);
    await page.getByRole('status').getByText("Can't reach").waitFor({ timeout: 15_000 });
  } finally {
    reachable(true);
    await ctx.close();
  }
});

/** Sessions side by side in one window, as the layout is kept for a tab. */
const beside = (uids: string[], direction = 'horizontal'): object => {
  if (uids.length === 1) return { type: 'session', sessionKey: uids[0] };
  const half = Math.ceil(uids.length / 2);
  const across = direction === 'horizontal' ? 'vertical' : 'horizontal';
  return { type: 'split', direction, ratio: 0.5, first: beside(uids.slice(0, half), across), second: beside(uids.slice(half), across) };
};

test('one tab whose own panes hold every connection says nothing can be sent, and to close a pane', { skip, timeout: 120_000 }, async () => {
  const made = await Promise.all([1, 2, 3, 4].map((n) => http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files`, label: `Pane ${n}` } })));
  const uids = [uid, ...made.map((r) => r.json().uid)];
  await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.filter((w: any) => uids.includes(w.uid) && w.harnessId).length === 5, 30_000, 'five sessions');
  for (const previous of browser.contexts()) await previous.close();
  const ctx = await browser.newContext({ viewport: { width: 2200, height: 1300 } });
  await ctx.addInitScript((layout) => {
    localStorage.setItem('ah.view', 'gui');
    if (!sessionStorage.getItem('ah.layout.v1')) sessionStorage.setItem('ah.layout.v1', layout);
  }, JSON.stringify(beside(uids)));
  // As with a host from before /ws/live: each pane's stream takes a connection.
  await overHttp(ctx);
  const page = await ctx.newPage();
  try {
    // On a slow device the panes take every connection before the page is idle: the menu's code has to be asked for ahead of them.
    await (await ctx.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: 8 });
    await page.goto(`http://localhost:${linkPort}/#${uids[0]}`, { waitUntil: 'commit' });
    const said = page.getByRole('status').locator('.reach').filter({ hasText: 'Nothing can be sent' });
    await said.waitFor({ timeout: 20_000 });
    assert.match(await said.innerText(), /Close a pane$/, 'there is no other tab to close');
    assert.equal(await page.getByText(/Can.t reach/).count(), 0);
    if (process.env.AH_UI_SHOTS) await page.screenshot({ path: join(process.env.AH_UI_SHOTS, 'five-panes.png'), clip: { x: 264, y: 0, width: 1936, height: 215 } });
    await page.locator('.ws-root > .pane[data-pane]').last().getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Split', exact: true }).click();
    await page.getByRole('menuitem', { name: /^Close pane/ }).click();
    await said.waitFor({ state: 'detached', timeout: 15_000 });
    assert.ok(await page.evaluate(() => fetch('/api/hello', { signal: AbortSignal.timeout(3000) }).then((r) => r.ok)), 'and a request is answered again');
  } finally {
    await ctx.close();
    for (const r of made) ah.tmux('kill-window', '-t', r.json().id);
  }
});

test('an open page that loses the host says so over what it last showed, and stops saying it once back', { skip, timeout: 90_000 }, async () => {
  for (const options of [{ viewport: { width: 1280, height: 900 } }, devices['iPhone 15 Pro']]) {
    const { ctx, page, loads } = await open(options);
    try {
      await page.locator('main').getByText('Ready.').first().waitFor();
      reachable(false);
      const said = page.getByRole('status').getByText(/Can.t reach|offline/);
      await page.getByRole('status').getByText("Can't reach").waitFor({ timeout: 15_000 });
      // What it last showed stays: the conversation is still there.
      assert.ok(await page.locator('main').getByText('Ready.').first().isVisible());
      // A page's code it hasn't loaded yet can't come either: that's no deploy, and no reload
      // (it would land on "Can't reach", the conversation gone).
      await page.evaluate(() => (location.hash = '#settings'));
      await page.waitForTimeout(3000);
      assert.equal(loads(), 1, 'no reload while the host is away');
      assert.ok(await page.getByRole('status').getByText("Can't reach").isVisible());
      reachable(true);
      await until(async () => (await said.count()) === 0, 20_000, 'the banner gone once back');
      // And what was asked for comes, without a reload.
      await page.locator('.page.settings').waitFor({ timeout: 15_000 });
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

/** The process the service worker runs in: the one a mark the worker itself makes is traced from. */
async function workerProcess(ctx: BrowserContext): Promise<number> {
  const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker', { timeout: 10_000 }));
  await browser.startTracing(undefined, { categories: ['blink.user_timing'] });
  await worker.evaluate(() => void performance.mark('ah:worker'));
  const { traceEvents } = JSON.parse((await browser.stopTracing()).toString()) as { traceEvents: { name: string; pid: number }[] };
  const pids = new Set(traceEvents.filter((e) => e.name === 'ah:worker').map((e) => e.pid));
  assert.equal(pids.size, 1, `one process is the worker's: ${[...pids]}`);
  return [...pids][0];
}

/** Whether every thread of a process is stopped (T): the name before the state may have spaces and brackets of its own. */
const still = (pid: number) => readdirSync(`/proc/${pid}/task`).every((t) => /^[Tt]$/.test(readFileSync(`/proc/${pid}/task/${t}/stat`, 'utf8').split(') ').at(-1)![0]!));

test('ah opens in a new page while its service worker can’t answer, as after a crash of the tab it lives in', { skip, timeout: 90_000 }, async () => {
  const { ctx } = await installed();
  const pid = await workerProcess(ctx);
  try {
    // What a crashed tab leaves while its process is still being taken down: a worker that's there, and silent.
    process.kill(pid, 'SIGSTOP');
    // kill() is back before it stands still, and until then it may answer.
    if (existsSync(`/proc/${pid}`)) await until(async () => still(pid), 5000, 'every thread of it stands still');
    const silent = await Promise.race([ctx.serviceWorkers()[0].evaluate(() => false), new Promise<true>((r) => setTimeout(() => r(true), 1500))]);
    assert.ok(silent, 'it is the worker that was stopped');
    const next = await ctx.newPage();
    await next.goto(`http://localhost:${linkPort}/#${uid}`, { waitUntil: 'commit', timeout: 10_000 });
    // The page, its scripts, and what the host says: none of them waits for the worker.
    await next.getByRole('form', { name: 'Message composer' }).waitFor({ timeout: 15_000 });
  } finally {
    process.kill(pid, 'SIGCONT');
    await ctx.close();
  }
});

test('the kept page is the last one the host served, whoever answered first', { skip, timeout: 90_000 }, async () => {
  const { ctx, page } = await installed();
  try {
    deploy('next-build');
    await page.reload({ waitUntil: 'load' });
    await until(() => page.evaluate(async () => (await (await caches.match('/'))!.text()).includes('content="next-build"')), 10_000, 'the new page kept');
  } finally {
    deploy();
    await ctx.close();
  }
});

test('a page that comes short is not kept over the whole one', { skip, timeout: 90_000 }, async () => {
  const { ctx, page } = await installed();
  try {
    // What the host sends is cut before its end, the headers as ever.
    writeFileSync(join(dist, 'index.html'), page0.slice(0, page0.indexOf('</head>')));
    await page.reload({ waitUntil: 'load' });
    await new Promise((r) => setTimeout(r, 1000));
    const kept = await page.evaluate(async () => (await caches.match('/'))!.text());
    assert.ok(kept.trimEnd().endsWith('</html>'), 'the whole page is still the kept one');
  } finally {
    deploy();
    await ctx.close();
  }
});

test('the service worker keeps the page and its files, never what /api says', { skip, timeout: 90_000 }, async () => {
  const { ctx, page } = await installed();
  try {
    // A conversation, the state, a draft: the page has asked for plenty under /api by now.
    await page.locator('main').getByText('Ready.').first().waitFor();
    const kept = await page.evaluate(async () => {
      const urls: string[] = [];
      for (const name of await caches.keys()) for (const r of await (await caches.open(name)).keys()) urls.push(new URL(r.url).pathname);
      return urls;
    });
    assert.ok(kept.includes('/'), 'the page');
    assert.ok(kept.some((u) => /^\/assets\/index-.+\.js$/.test(u)), 'its entry script');
    assert.ok(kept.some((u) => /^\/assets\/gui-.+\.css$/.test(u)), "a conversation's styles, which load apart");
    assert.deepEqual(kept.filter((u) => !(u === '/' || u.startsWith('/assets/'))), [], 'nothing else, /api least of all');
  } finally {
    await ctx.close();
  }
});

/** The conversation's stylesheet in the build, and whether an open page has its rules. */
const guiCss = () => join(dist, 'assets', readdirSync(join(dist, 'assets')).find((f) => /^gui-.+\.css$/.test(f))!);
const styled = (page: Page) => page.evaluate(() => [...document.styleSheets].some((s) => /\/gui-/.test(s.href ?? '') && s.cssRules.length > 100));

test('what the worker keeps of a build is whole, a file only fetched ahead too', { skip, timeout: 90_000 }, async () => {
  const { ctx, page } = await installed();
  try {
    // As after a deploy, with every name new: nothing kept yet, by the worker or by the browser.
    await page.evaluate(async () => {
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const r of await cache.keys()) if (new URL(r.url).pathname !== '/') await cache.delete(r);
      }
    });
    await (await ctx.newCDPSession(page)).send('Network.clearBrowserCache');
    await page.reload({ waitUntil: 'load' });
    await page.getByRole('form', { name: 'Message composer' }).waitFor({ timeout: 20_000 });
    const kept = () =>
      page.evaluate(async () => {
        const out: [string, number][] = [];
        for (const name of await caches.keys()) {
          const cache = await caches.open(name);
          for (const r of await cache.keys()) if (new URL(r.url).pathname !== '/') out.push([new URL(r.url).pathname, (await (await cache.match(r))!.arrayBuffer()).byteLength]);
        }
        return out;
      });
    await until(async () => (await kept()).some(([f]) => /\/gui-.+\.css$/.test(f)), 10_000, "the conversation's styles kept");
    const files = await kept();
    assert.ok(files.length > 20, `${files.length} files kept`);
    assert.deepEqual(files.filter(([f, bytes]) => bytes !== readFileSync(join(dist, f)).length), [], 'each as the build has it');
  } finally {
    await ctx.close();
  }
});

test('a stylesheet asked for while a build was writing it is whole on the next load', { skip, timeout: 90_000 }, async () => {
  const whole = readFileSync(guiCss());
  writeFileSync(guiCss(), '');
  const ctx = await browser.newContext({ serviceWorkers: 'allow', viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
    const asked = page.waitForResponse((r) => /\/gui-.+\.css$/.test(r.url()));
    await page.goto(`http://localhost:${linkPort}/#${uid}`, { waitUntil: 'load' });
    assert.equal((await asked).status(), 404, 'an empty style is answered as missing: the browser would keep it for a year');
    // For a missing part the page loads itself again, once (newBuild.ts): only then is it still.
    await page.waitForFunction(() => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).type === 'reload' && document.readyState === 'complete' && navigator.serviceWorker.ready.then(() => true), undefined, { timeout: 30_000 });
    writeFileSync(guiCss(), whole);
    await page.reload({ waitUntil: 'load' });
    await page.getByRole('form', { name: 'Message composer' }).waitFor({ timeout: 20_000 });
    await until(() => styled(page), 5_000, "the conversation's styles");
  } finally {
    writeFileSync(guiCss(), whole);
    await ctx.close();
  }
});

test('a broken stylesheet an earlier worker kept goes with that worker', { skip, timeout: 90_000 }, async () => {
  const whole = readFileSync(guiCss());
  const sw = join(dist, 'sw.js');
  const now = readFileSync(sw, 'utf8');
  const before = now.replace("'ah-assets-2'", "'ah-assets-1'");
  assert.ok(before !== now, 'the kept files moved to a store of their own');
  writeFileSync(sw, before);
  // Half a file: what a browser took for the whole one, for a year.
  writeFileSync(guiCss(), '.half{color:red}');
  const { ctx, page } = await installed();
  try {
    assert.equal(await styled(page), false);
    writeFileSync(guiCss(), whole);
    await page.reload({ waitUntil: 'load' });
    await page.getByRole('form', { name: 'Message composer' }).waitFor({ timeout: 20_000 });
    assert.equal(await styled(page), false, 'an ordinary reload keeps it: the fault this is about');
    writeFileSync(sw, now);
    await page.evaluate(async () => void (await (await navigator.serviceWorker.ready).update()));
    await until(() => page.evaluate(async () => (await caches.keys()).includes('ah-assets-2') && !(await caches.keys()).includes('ah-assets-1')), 20_000, 'the new worker');
    await page.reload({ waitUntil: 'load' });
    await page.getByRole('form', { name: 'Message composer' }).waitFor({ timeout: 20_000 });
    await until(() => styled(page), 5_000, "the conversation's styles");
  } finally {
    writeFileSync(sw, now);
    writeFileSync(guiCss(), whole);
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
    const prompt = page.getByRole('textbox', { name: /^(Message|Command)$/ });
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

/** The page's service worker, to play the browser's push events in. */
async function worker(ctx: import('playwright-core').BrowserContext) {
  return ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
}
type Shown = { title: string; body: string; tag: string; badge: string; actions: Array<{ action: string; title: string }>; data: any };
/**
 * What the worker shows, as it shows it, and each alert kept to tap: headless Chromium has no
 * screen to keep notifications on, and drops each about a second after it's shown. An alert is
 * logged once it's kept, so one the test sees shown is there to tap; one dropped before it could
 * be read back (a busy runner takes longer than that second) is shown again and read back.
 */
const record = (sw: import('playwright-core').Worker) =>
  sw.evaluate(() => {
    const g = self as any;
    if (g.shownLog) return;
    g.shownLog = [];
    g.kept = {};
    const reg = g.registration;
    const real = reg.showNotification.bind(reg);
    reg.showNotification = async (title: string, o: any = {}) => {
      let n;
      for (let i = 0; i < 5 && !n; i++) {
        await real(title, o);
        [n] = await reg.getNotifications({ tag: o.tag });
      }
      if (n) g.kept[o.tag] = n;
      g.shownLog.push({ title, body: o.body ?? '', tag: o.tag ?? '', badge: o.badge ?? '', actions: (o.actions ?? []).map((a: any) => ({ action: a.action, title: a.title })), data: o.data ?? null });
    };
  });
const shown = (sw: import('playwright-core').Worker) => sw.evaluate(() => (self as any).shownLog as Shown[]);
/** A push as the push service delivers it (server/push.ts's payload). */
const pushed = (sw: import('playwright-core').Worker, data: Record<string, unknown>) =>
  sw.evaluate((d) => {
    self.dispatchEvent(new (self as any).PushEvent('push', { data: JSON.stringify(d) }));
  }, data);
/** A tap on an alert, or on one of its buttons. */
const tapped = (sw: import('playwright-core').Worker, tag: string, action = '') =>
  sw.evaluate(({ tag, action }) => void self.dispatchEvent(new (self as any).NotificationEvent('notificationclick', { notification: (self as any).kept[tag], action })), { tag, action });
const ASK = { title: 'PWA test needs you', body: 'files · Wants to run rm -rf build', tag: '', url: '', badge: '1', event: 'waiting', uid: '', ask: 'ask-1' };

test('an alert Deny can answer has Deny and Approve…, and Android’s monochrome badge', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await installed();
  try {
    // Elsewhere than the session: an alert about the one on screen shows no banner (sw.js).
    await page.evaluate(() => (location.hash = ''));
    await ctx.grantPermissions(['notifications']);
    const sw = await worker(ctx);
    await record(sw);
    await pushed(sw, { ...ASK, tag: uid, url: `/#${uid}`, uid });
    await until(async () => (await shown(sw)).length === 1, 5000, 'the alert');
    const [n] = await shown(sw);
    assert.equal(n.title, 'PWA test needs you');
    assert.deepEqual(n.actions, [{ action: 'deny', title: 'Deny' }, { action: 'approve', title: 'Approve…' }]);
    assert.match(n.badge, /\/icon-badge-96\.png$/);
    const badge = await fetch(`http://localhost:${linkPort}/icon-badge-96.png`);
    assert.equal(badge.status, 200);
    // One a session can't answer with Approve or Deny (a question, a finished turn): no buttons.
    await pushed(sw, { title: 'Pick a name', body: '', tag: 'other', url: '/', event: 'waiting' });
    await until(async () => (await shown(sw)).length === 2, 5000, 'the second alert');
    assert.deepEqual((await shown(sw)).find((x) => x.tag === 'other')!.actions, []);
  } finally {
    await ctx.close();
  }
});

test('an alert goes by where you’re going, not by the page still drawn as you leave it', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await installed();
  try {
    await ctx.grantPermissions(['notifications']);
    const sw = await worker(ctx);
    await record(sw);
    // The browser takes its time to begin a move, as on a busy device.
    await page.evaluate(() => {
      const held = window as unknown as { begin: () => void };
      Object.assign(document, { startViewTransition: (land: () => void) => {
        const finished = new Promise<void>((done) => (held.begin = () => (land(), done())));
        return { ready: finished, finished, skipTransition() {} };
      } });
    });
    const drawn = page.getByRole('form', { name: 'Message composer' });
    const begin = () => page.evaluate(() => (window as unknown as { begin: () => void }).begin());
    await drawn.waitFor();
    const ask = async (title: string) => {
      await pushed(sw, { ...ASK, title, tag: uid, url: `/#${uid}`, uid });
      await new Promise((r) => setTimeout(r, 1000));
      return (await shown(sw)).filter((n) => n.title === title).length;
    };
    assert.equal(await ask('On screen'), 0, 'about the one you look at: no banner');
    await page.evaluate(() => (location.hash = ''));
    assert.equal(await ask('Leaving'), 1, 'you’re leaving it');
    assert.equal(await drawn.count(), 1, 'and it’s still drawn');
    await begin();
    await drawn.waitFor({ state: 'detached' });
    assert.equal(await ask('Left'), 1);
    await page.evaluate((uid) => (location.hash = uid), uid);
    assert.equal(await ask('Coming'), 0, 'you’re on your way to it');
    assert.equal(await drawn.count(), 0);
    await begin();
    await drawn.waitFor();
  } finally {
    await ctx.close();
  }
});

test('Deny answers on the host for the prompt the alert was about, and says so when it didn’t take', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await installed();
  try {
    // Elsewhere than the session: an alert about the one on screen shows no banner (sw.js).
    await page.evaluate(() => (location.hash = ''));
    await ctx.grantPermissions(['notifications']);
    const sw = await worker(ctx);
    await record(sw);
    const sent: Array<{ body: any; csrf: string | undefined }> = [];
    await ctx.route('**/api/sessions/*/answer', (route) => {
      sent.push({ body: route.request().postDataJSON(), csrf: route.request().headers()['x-ah'] });
      return route.fulfill({ status: 200, json: { ok: true } });
    });
    await pushed(sw, { ...ASK, tag: uid, url: `/#${uid}`, uid });
    await until(async () => (await shown(sw)).length === 1, 5000, 'the alert');
    await tapped(sw, uid, 'deny');
    await until(() => sent.length === 1, 5000, 'the answer');
    assert.deepEqual(sent[0], { body: { answer: 'deny', prompt: 'ask-1' }, csrf: '1' });
    await new Promise((r) => setTimeout(r, 500));
    assert.equal((await shown(sw)).length, 1, 'nothing more to say once it took');

    // To the real host now: this session asks nothing, so the host refuses that ask id. It got
    // past admission (signed in, same origin, X-AH) and said why, and the alert says it.
    await ctx.unroute('**/api/sessions/*/answer');
    await pushed(sw, { ...ASK, tag: uid, url: `/#${uid}`, uid, ask: 'stale' });
    await until(async () => (await shown(sw)).length === 2, 5000, 'the alert');
    await tapped(sw, uid, 'deny');
    await until(async () => (await shown(sw)).some((n) => n.title.startsWith("Couldn't deny")), 10_000, 'the refusal said');
    const said = (await shown(sw)).at(-1)!;
    assert.doesNotMatch(said.title, /forbidden|origin|csrf|sign|401|403/i, said.title);
    assert.deepEqual(said.actions, [], 'no second Deny on what said no');
  } finally {
    await ctx.close();
  }
});

test('Approve… opens ah on the session and answers nothing: approving needs the device unlocked', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await installed();
  try {
    await page.evaluate(() => (location.hash = ''));
    await ctx.grantPermissions(['notifications']);
    const sw = await worker(ctx);
    await record(sw);
    let answered = 0;
    await ctx.route('**/api/sessions/*/answer', (route) => (answered++, route.fulfill({ status: 200, json: { ok: true } })));
    await pushed(sw, { ...ASK, tag: uid, url: `/#${uid}`, uid });
    await until(async () => (await shown(sw)).length === 1, 5000, 'the alert');
    await tapped(sw, uid, 'approve');
    await page.waitForURL(new RegExp(`#${uid}$`), { timeout: 10_000 });
    await page.getByRole('form', { name: 'Message composer' }).waitFor();
    assert.equal(answered, 0);
  } finally {
    await ctx.close();
  }
});

test('a subscription the push service replaced is handed to the host with the old one’s settings', { skip, timeout: 60_000 }, async () => {
  const { ctx } = await installed();
  const sub = (endpoint: string) => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } });
  const status = async (endpoint: string) => (await http(ah, 'POST', '/api/push/status', { body: { endpoint } })).json().events;
  try {
    await http(ah, 'POST', '/api/push/subscribe', { body: { subscription: sub('https://push.example/old'), events: { waiting: true, done: true }, label: 'Pixel' } });
    const sw = await worker(ctx);
    await sw.evaluate((next) => {
      const e = new (self as any).ExtendableEvent('pushsubscriptionchange');
      Object.defineProperty(e, 'oldSubscription', { value: { endpoint: 'https://push.example/old', options: {} } });
      Object.defineProperty(e, 'newSubscription', { value: { endpoint: next.endpoint, toJSON: () => next } });
      self.dispatchEvent(e);
    }, sub('https://push.example/new'));
    await until(async () => !!(await status('https://push.example/new')), 10_000, 'the new subscription on the host');
    assert.deepEqual(await status('https://push.example/new'), { waiting: true, done: true });
    assert.equal(await status('https://push.example/old'), null);
  } finally {
    await http(ah, 'POST', '/api/push/unsubscribe', { body: { endpoint: 'https://push.example/new' } });
    await ctx.close();
  }
});

test('an alert that’s done with goes: needing you once the session moved on, finished once it’s opened', { skip, timeout: 60_000 }, async () => {
  // The device's list of alerts, as the browser hands it to the page (a headless one keeps none).
  const ctx = await browser.newContext({ serviceWorkers: 'allow', viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript((uid) => {
    const closed: string[] = ((window as any).closedTags = []);
    const n = (tag: string, data: object) => ({ tag, data, close: () => closed.push(tag) });
    const list = [n(uid, { event: 'waiting', uid, ask: 'ask-1' }), n('fin', { event: 'done', uid }), n('elsewhere', { event: 'done' }), n('quiet', { event: 'waiting' }), n(uid + '-x', {})];
    navigator.serviceWorker.getRegistration = async () => ({ getNotifications: async () => list.filter((x) => !closed.includes(x.tag)) }) as any;
  }, uid);
  try {
    const page = await ctx.newPage();
    await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
    await page.goto(`http://localhost:${linkPort}/`, { waitUntil: 'load' });
    // This session isn't waiting (answered on another device, say), nor is 'quiet': theirs go.
    // A finished one stays until it's opened; one that isn't ah's kind stays.
    await until(async () => (await page.evaluate(() => (window as any).closedTags.join())) === `${uid},quiet`, 10_000, 'the stale needs-you alerts closed');
    await page.evaluate((uid) => (location.hash = uid), uid);
    await page.getByRole('form', { name: 'Message composer' }).waitFor();
    await until(async () => (await page.evaluate(() => (window as any).closedTags.join())) === `${uid},quiet,fin`, 10_000, 'its finished alert closed once opened');
    await page.evaluate(() => (location.hash = ''));
    await page.waitForTimeout(500);
    assert.deepEqual(await page.evaluate(() => (window as any).closedTags), [uid, 'quiet', 'fin'], 'a finished alert for a session not opened stays, and one not ah’s');
  } finally {
    await ctx.close();
  }
});

for (const [how, has] of [
  ['forgot this browser', null],
  ['has it with names, which it hides', { events: { waiting: true, done: true }, preview: 'full' }],
  ['has it as one it doesn’t know', { events: { waiting: true, done: false }, preview: 'private' }],
] as const)
test(`push on here, and the host ${how}: the page subscribes it again with what was chosen`, { skip, timeout: 60_000 }, async () => {
  const endpoint = 'https://push.example/forgotten';
  if (has) await http(ah, 'POST', '/api/push/subscribe', { body: { subscription: { endpoint, keys: { p256dh: 'p', auth: 'a' } }, ...has } });
  // The subscription hangs on the service worker's registration.
  const ctx = await browser.newContext({ serviceWorkers: 'allow', viewport: { width: 1280, height: 900 } });
  try {
    await ctx.grantPermissions(['notifications']);
    await ctx.addInitScript((endpoint) => {
      localStorage.setItem('ah.pushEvents', JSON.stringify({ waiting: true, done: true, preview: 'private' }));
      // The browser still holds its subscription (a headless one can't make a real one).
      const sub = { endpoint, toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }), unsubscribe: async () => true };
      PushManager.prototype.getSubscription = async () => sub as any;
    }, endpoint);
    const page = await ctx.newPage();
    await page.goto(`http://localhost:${linkPort}/`, { waitUntil: 'load' });
    const wants = { events: { waiting: true, done: true }, preview: 'private' };
    let said: object = {};
    await until(async () => isDeepStrictEqual((said = (await http(ah, 'POST', '/api/push/status', { body: { endpoint } })).json()), wants), 15_000, 'subscribed again as chosen').catch((e) => assert.deepEqual(said, wants, e.message));
  } finally {
    await http(ah, 'POST', '/api/push/unsubscribe', { body: { endpoint } });
    await ctx.close();
  }
});

/** A page whose browser has a share sheet (Linux Chromium has none): each share recorded, or refused with `refuse`. */
async function sharing(refuse?: string) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript((refuse) => {
    const shared: unknown[] = ((window as any).shared = []);
    (navigator as any).share = async (d: unknown) => {
      if (refuse) throw new DOMException('no', refuse);
      shared.push(d);
    };
  }, refuse ?? '');
  const page = await ctx.newPage();
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await page.goto(`http://localhost:${linkPort}/`, { waitUntil: 'load' });
  const row = page.locator('.side-session', { hasText: 'PWA test' }).first();
  await row.waitFor({ timeout: 15_000 });
  return { ctx, page, row };
}

test('a session’s link goes to the device’s share sheet, beside Copy Link', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, row } = await sharing();
  try {
    await row.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Share…' }).click();
    await until(async () => (await page.evaluate(() => (window as any).shared.length)) === 1, 5000, 'shared');
    assert.deepEqual(await page.evaluate(() => (window as any).shared[0]), { title: 'PWA test', url: `http://localhost:${linkPort}/#${uid}` });
  } finally {
    await ctx.close();
  }
  // A sheet that won't open: the link is copied instead, and said.
  const refused = await sharing('NotAllowedError');
  try {
    await refused.ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
    await refused.row.click({ button: 'right' });
    await refused.page.getByRole('menuitem', { name: 'Share…' }).click();
    await refused.page.locator('.toast-text', { hasText: "Couldn't share, so the link is copied" }).waitFor({ timeout: 5000 });
    assert.equal(await refused.page.evaluate(() => navigator.clipboard.readText()), `http://localhost:${linkPort}/#${uid}`);
  } finally {
    await refused.ctx.close();
  }
  // Put away without sharing: nothing said.
  const away = await sharing('AbortError');
  try {
    await away.row.click({ button: 'right' });
    await away.page.getByRole('menuitem', { name: 'Share…' }).click();
    await away.page.waitForTimeout(800);
    assert.equal(await away.page.locator('.toast').count(), 0);
  } finally {
    await away.ctx.close();
  }
});

test('where the browser can’t share there’s no Share item', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    await page.goto(`http://localhost:${linkPort}/`, { waitUntil: 'load' });
    const row = page.locator('.side-session', { hasText: 'PWA test' }).first();
    await row.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Copy link' }).waitFor();
    assert.equal(await page.getByRole('menuitem', { name: 'Share…' }).count(), 0);
  } finally {
    await ctx.close();
  }
});

test('the screen stays on while dictation listens, and lets go when it stops', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext(devices['iPhone 15 Pro']);
  await ctx.addInitScript(() => {
    const log: string[] = ((window as any).wake = []);
    const wakeLock = {
      request: async () => {
        log.push('on');
        const s = { released: false, release: async () => ((s.released = true), log.push('off')) };
        (window as any).sentinel = s;
        return s;
      },
    };
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: wakeLock });
    // Pressed before the host said who hears it, the page opens the microphone while it waits; a CI machine has none.
    navigator.mediaDevices.getUserMedia = async () => new MediaStream();
    // A recognizer that listens until stopped (the browser's own needs a microphone).
    (window as any).SpeechRecognition = class {
      onend: (() => void) | null = null;
      onresult = null;
      onerror = null;
      start() {}
      stop() {
        setTimeout(() => this.onend?.(), 10);
      }
    };
  });
  try {
    const page = await ctx.newPage();
    await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
    const told = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/voice');
    await page.goto(`http://localhost:${linkPort}/#${uid}`, { waitUntil: 'load' });
    const mic = page.getByRole('button', { name: 'Dictate' });
    await told;
    await mic.click();
    await until(async () => (await page.evaluate(() => (window as any).wake.join())) === 'on', 5000, 'the screen kept on');
    // Put away, the browser lets go of it; back, it's taken again.
    await page.evaluate(() => ((window as any).sentinel.released = true));
    await visibility(page, 'hidden');
    await visibility(page, 'visible');
    await until(async () => (await page.evaluate(() => (window as any).wake.join())) === 'on,on', 5000, 'taken again on the way back');
    await page.getByRole('button', { name: 'Stop dictation' }).click();
    await until(async () => (await page.evaluate(() => (window as any).wake.join())) === 'on,on,off', 5000, 'let go once it stopped');
  } finally {
    await ctx.close();
  }
});

test('the master-password field offers this device’s passkey in its autofill', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(() => {
    const asked: string[] = ((window as any).asked = []);
    (PublicKeyCredential as any).isConditionalMediationAvailable = async () => true;
    navigator.credentials.get = (o: any) => (asked.push(String(o?.mediation)), new Promise(() => {}));
  });
  // A host that asks this device to sign in (its own sign-in is tested on the server).
  await ctx.route('**/api/auth/status', (r) => r.fulfill({ json: { enabled: true, enrolled: true, authenticated: false, password: true } }));
  let options = 0;
  await ctx.route('**/api/auth/login/options', (r) => (options++, r.fulfill({ json: { challengeId: 'c1', options: { challenge: 'Y2hhbGxlbmdlLWNoYWxsZW5nZQ', rpId: 'localhost', allowCredentials: [], userVerification: 'preferred', timeout: 60000 } } })));
  try {
    const page = await ctx.newPage();
    await page.goto(`http://localhost:${linkPort}/`, { waitUntil: 'load' });
    await page.getByRole('button', { name: 'Unlock with passkey' }).waitFor();
    assert.equal(options, 0, 'nothing asked before the field is there');
    await page.getByRole('button', { name: 'Use master password' }).click();
    const field = page.getByPlaceholder('Master password');
    assert.equal(await field.getAttribute('autocomplete'), 'current-password webauthn');
    await until(async () => (await page.evaluate(() => (window as any).asked.join())) === 'conditional', 5000, 'the passkey offered in autofill');
    assert.equal(options, 1);
  } finally {
    await ctx.close();
  }
});

/** A foldable open like a book (iPhone Duo's inner screen, 951×669 pt): a hinge `mask` px wide at `at`, as Chromium emulates one. */
async function folded(o: { at?: number; mask?: number; vertical?: boolean; init?: (page: Page) => Promise<void> } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 951, height: 669 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 });
  const page = await ctx.newPage();
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await o.init?.(page);
  const cdp = await ctx.newCDPSession(page);
  const fold = async (on: boolean) => {
    // As DevTools emulates a foldable: the hinge is part of the screen's metrics, the posture folded.
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 951,
      height: 669,
      deviceScaleFactor: 3,
      mobile: true,
      ...(on ? { displayFeature: { orientation: o.vertical === false ? 'horizontal' : 'vertical', offset: o.at ?? 475, maskLength: o.mask ?? 0 }, devicePosture: { type: 'folded' } } : { devicePosture: { type: 'continuous' } }),
    } as any);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  };
  await fold(true);
  await page.goto(`http://localhost:${linkPort}/#${uid}`, { waitUntil: 'load' });
  await page.getByRole('form', { name: 'Message composer' }).first().waitFor();
  const box = async (sel: string) => {
    const b = await page.locator(sel).first().boundingBox();
    return b && { left: Math.round(b.x), right: Math.round(b.x + b.width) };
  };
  return { ctx, page, fold, box };
}

test('a foldable open like a book: the sidebar is the left page, the session the right one', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, fold, box } = await folded({ mask: 6 });
  try {
    assert.equal(await page.evaluate(() => (window as any).viewport?.segments?.length), 2, 'Chromium reports two segments');
    const side = (await box('.app > .sidebar'))!;
    const main = (await box('.app > .main'))!;
    assert.ok(side, 'the sidebar is docked, not slid over');
    assert.ok(side.right <= 475 && side.right >= 475 - 16, `the sidebar ends at the fold: ${JSON.stringify(side)}`);
    assert.ok(main.left >= 481 && main.left <= 481 + 2, `the session starts past the hinge: ${JSON.stringify(main)}`);
    // Laid flat (no fold): as on any screen this size, the sidebar slides over.
    await fold(false);
    await until(async () => (await page.locator('.app > .sidebar').count()) === 0, 5000, 'the sidebar back to sliding over');
    await fold(true);
    await page.locator('.app > .sidebar').waitFor({ timeout: 5000 });
  } finally {
    await ctx.close();
  }
});

test('a foldable, sidebar hidden: two panes side by side divide at the fold; their saved split stays', { skip, timeout: 60_000 }, async () => {
  // A saved split whose panes fit flat too (each at least the 300px a pane keeps, layout.ts MIN_PANE).
  const layout = { type: 'split', direction: 'horizontal', ratio: 0.4, first: { type: 'session', sessionKey: uid }, second: { type: 'session', sessionKey: uid } };
  const { ctx, page, fold } = await folded({
    init: (page) => page.addInitScript((layout) => (localStorage.setItem('ah.layout.v1', JSON.stringify(layout)), localStorage.setItem('ah.side', '0')), layout),
  });
  try {
    const divider = page.getByRole('separator').first();
    await divider.waitFor({ timeout: 10_000 });
    const at = async () => {
      const b = (await divider.boundingBox())!;
      return Math.round(b.x + b.width / 2);
    };
    await until(async () => Math.abs((await at()) - 475) <= 3, 5000, 'the divider on the fold');
    assert.equal(JSON.parse((await page.evaluate(() => localStorage.getItem('ah.layout.v1')))!).ratio, 0.4, 'what was saved is kept for an unfolded screen');
    await fold(false);
    // Where the saved ratio puts it across the workspace, once the screen is flat.
    const flat = async () => {
      const ws = (await page.locator('.workspace').first().boundingBox())!;
      return Math.abs((await at()) - (ws.x + 0.4 * ws.width)) <= 4;
    };
    await until(flat, 5000, 'back to the saved split, flat');
  } finally {
    await ctx.close();
  }
});

test('a foldable held like a laptop: panes one above the other divide at the fold', { skip, timeout: 60_000 }, async () => {
  const layout = { type: 'split', direction: 'vertical', ratio: 0.7, first: { type: 'session', sessionKey: uid }, second: { type: 'session', sessionKey: uid } };
  const { ctx, page } = await folded({
    vertical: false,
    at: 330,
    init: (page) => page.addInitScript((layout) => (localStorage.setItem('ah.layout.v1', JSON.stringify(layout)), localStorage.setItem('ah.side', '0')), layout),
  });
  try {
    const divider = page.getByRole('separator').first();
    await divider.waitFor({ timeout: 10_000 });
    await until(async () => {
      const b = (await divider.boundingBox())!;
      return Math.abs(Math.round(b.y + b.height / 2) - 330) <= 3;
    }, 5000, 'the divider on the fold');
  } finally {
    await ctx.close();
  }
});
