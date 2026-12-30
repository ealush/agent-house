// Any number of tabs, at http://localhost: a browser keeps six HTTP/1.1 connections to one
// address, all its tabs together, so streams held on them left none for a request (the third tab
// stayed empty, and later ones said the host was out of reach). A throwaway ah.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const TABS = 8;
const AGENT = fileURLToPath(new URL('../fixtures/transcript-agent.js', import.meta.url));

let ah: Ah;
let browser: Browser;
let ctx: BrowserContext;
let scratch: string;
const tabs: Page[] = [];

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-tabs-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({
      auth: { mode: 'off' },
      idleAfter: 1,
      presets: [{ id: 'claude', name: 'Tabs test', command: `exec ${process.execPath} ${AGENT}`, match: '^node$', feed: 'claude', models: [{ id: 'sonnet', name: 'Sonnet', args: [], isDefault: true }] }],
    });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  ah.tmux('new-session', '-d', '-s', 'it', '-n', 'zz-first');
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
  ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** Sessions side by side in one window, as the layout is kept for a tab. */
const beside = (uids: string[], direction = 'horizontal'): object => {
  if (uids.length === 1) return { type: 'session', sessionKey: uids[0] };
  const half = Math.ceil(uids.length / 2);
  const across = direction === 'horizontal' ? 'vertical' : 'horizontal';
  return { type: 'split', direction, ratio: 0.5, first: beside(uids.slice(0, half), across), second: beside(uids.slice(half), across) };
};

/** A small request from the page: how long it took, or null when it had no answer in 3 s. */
const ask = (page: Page) =>
  page.evaluate(() => {
    const t = performance.now();
    return Promise.race([fetch('/api/hello', { cache: 'no-store' }).then(() => performance.now() - t), new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
  });
const shows = (page: Page, name: string, ms = 6000) =>
  page.getByText(name).first().waitFor({ state: 'attached', timeout: ms }).then(() => true, () => false);

test(`${TABS} tabs each show the sessions, and a request from any of them is answered`, { skip, timeout: 120_000 }, async () => {
  const opened: boolean[] = [];
  for (let i = 0; i < TABS; i++) {
    const page = await ctx.newPage();
    tabs.push(page);
    await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'commit', timeout: 6000 }).catch(() => {});
    opened.push(await shows(page, 'zz-first'));
    if (!opened[i]) break;
  }
  assert.deepEqual(opened, Array(TABS).fill(true), 'every tab shows the sessions');
  const took = await Promise.all(tabs.map(ask));
  assert.ok(took.every((ms) => ms !== null), `answered in ms: ${took.map((ms) => (ms === null ? 'never' : Math.round(ms))).join(', ')}`);
});

test('a new session shows in every tab, and still does once some of them are gone', { skip, timeout: 60_000 }, async () => {
  ah.tmux('new-window', '-d', '-t', 'it', '-n', 'zz-second');
  assert.deepEqual(await Promise.all(tabs.map((p) => shows(p, 'zz-second'))), tabs.map(() => true));
  // The first ones, which any scheme with a leader would have made it.
  await tabs.shift()!.close();
  await tabs.shift()!.close();
  ah.tmux('new-window', '-d', '-t', 'it', '-n', 'zz-third');
  assert.deepEqual(await Promise.all(tabs.map((p) => shows(p, 'zz-third'))), tabs.map(() => true));
});

test('three tabs, each on its own conversation: a message sent from the first arrives', { skip, timeout: 120_000 }, async () => {
  const own = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await own.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  const pages: Page[] = [];
  const box = (p: Page) => p.getByRole('form', { name: 'Message composer' }).getByRole('textbox', { name: 'Message', exact: true });
  /** Typed and sent from the first tab, then looked for in the agent's own transcript, not only on the page. */
  const says = async (text: string) => {
    await pages[0].bringToFront();
    await box(pages[0]).fill(text);
    await pages[0].keyboard.press('Enter');
    await until(async () => (await http(ah, 'GET', `/api/sessions/${new URL(pages[0].url()).hash.slice(1)}/feed`)).body.includes(text), 8000, `"${text}" in the conversation`);
  };
  try {
    for (const label of ['zz-one', 'zz-two', 'zz-three']) {
      const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files`, label } });
      const uid = made.json().uid;
      await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid && w.harnessId && ['idle', 'attention'].includes(w.status)), 20_000, label);
      const page = await own.newPage();
      pages.push(page);
      await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'commit', timeout: 8000 });
      assert.ok(await page.locator('main').getByText('Ready.').first().waitFor({ timeout: 8000 }).then(() => true, () => false), `${label} shows its conversation`);
      if (pages.length === 1) await says('said while it was the only tab');
    }
    await says('said with three open');
  } finally {
    await own.close();
  }
});

test('five conversations side by side in one window: a request is still answered', { skip, timeout: 120_000 }, async () => {
  const made = await Promise.all([1, 2, 3, 4, 5].map((n) => http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files`, label: `zz-pane-${n}` } })));
  const uids = made.map((r) => r.json().uid);
  await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.filter((w: any) => uids.includes(w.uid) && w.harnessId).length === 5, 30_000, 'five sessions');
  const own = await browser.newContext({ viewport: { width: 2200, height: 1300 } });
  await own.addInitScript((layout) => (localStorage.setItem('ah.view', 'gui'), sessionStorage.setItem('ah.layout.v1', layout)), JSON.stringify(beside(uids)));
  try {
    const page = await own.newPage();
    await page.goto(`http://localhost:${ah.port}/#${uids[0]}`, { waitUntil: 'commit' });
    await until(async () => (await page.locator('.ws-root > .pane[data-pane]').filter({ hasText: 'Ready.' }).count()) === 5, 15_000, 'five conversations');
    const ms = await ask(page);
    assert.ok(ms !== null, 'answered within 3 s');
  } finally {
    await own.close();
  }
});

test('a page holds one WebSocket for all it listens to, and no event stream', { skip, timeout: 60_000 }, async () => {
  const own = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await own.newPage();
    const sockets: string[] = [];
    const streams: string[] = [];
    page.on('websocket', (w) => sockets.push(new URL(w.url()).pathname));
    page.on('request', (r) => r.resourceType() === 'eventsource' && streams.push(r.url()));
    await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'commit' });
    assert.ok(await shows(page, 'zz-first'));
    assert.deepEqual([sockets, streams], [['/ws/live'], []]);
  } finally {
    await own.close();
  }
});

test('a host from before it: the page goes on over event streams, and a new session still shows', { skip, timeout: 60_000 }, async () => {
  const own = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    // Refused for real, as an older host refuses an address it doesn't know, and not among its features.
    await own.addInitScript(() => {
      window.WebSocket = class extends WebSocket {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(String(url).replace('/ws/live', '/ws/unknown'), protocols);
        }
      };
    });
    await own.route('**/api/hello', async (r) => {
      const res = await r.fetch();
      const hello = await res.json();
      delete hello.features.live;
      await r.fulfill({ response: res, json: hello });
    });
    const page = await own.newPage();
    const streams: string[] = [];
    page.on('request', (r) => r.resourceType() === 'eventsource' && streams.push(new URL(r.url()).pathname));
    await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'commit' });
    assert.ok(await shows(page, 'zz-first'));
    await until(() => streams.includes('/api/events'), 5000, 'an event stream');
    ah.tmux('new-window', '-d', '-t', 'it', '-n', 'zz-older');
    assert.ok(await shows(page, 'zz-older'));
  } finally {
    await own.unrouteAll({ behavior: 'wait' });
    await own.close();
  }
});

test('the host is put back to one from before it while a page is open: the page goes on over event streams', { skip, timeout: 60_000 }, async () => {
  const own = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    // From `older` on: the connection is cut, and refused for real, as an older host refuses an address it doesn't know.
    await own.addInitScript(() => {
      const made: WebSocket[] = [];
      let older = false;
      Object.assign(window, { putBack: () => ((older = true), made.forEach((w) => w.close())) });
      window.WebSocket = class extends WebSocket {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(older ? String(url).replace('/ws/live', '/ws/unknown') : url, protocols);
          made.push(this);
        }
      };
    });
    let older = false;
    await own.route('**/api/hello', async (r) => {
      const res = await r.fetch();
      const hello = await res.json();
      if (older) delete hello.features.live;
      await r.fulfill({ response: res, json: hello });
    });
    const page = await own.newPage();
    const streams: string[] = [];
    page.on('request', (r) => r.resourceType() === 'eventsource' && streams.push(new URL(r.url()).pathname));
    await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'commit' });
    assert.ok(await shows(page, 'zz-first'));
    assert.deepEqual(streams, []);
    older = true;
    await page.evaluate(() => (window as unknown as { putBack: () => void }).putBack());
    await until(() => streams.includes('/api/events'), 10_000, 'an event stream');
    ah.tmux('new-window', '-d', '-t', 'it', '-n', 'zz-put-back');
    assert.ok(await shows(page, 'zz-put-back'));
  } finally {
    await own.unrouteAll({ behavior: 'wait' });
    await own.close();
  }
});

test('a network that begins to refuse the connection and nothing else: a conversation goes on within 15 s, and is back on it once it may', { skip, timeout: 120_000 }, async () => {
  // Between page and host: a 502 for the connection, everything else goes through.
  const ends = new Set<net.Socket>();
  const live = new Set<net.Socket>();
  let refuses = false;
  let refused = 0;
  const between = net.createServer((page) => {
    ends.add(page);
    page.on('error', () => {});
    page.on('close', () => ends.delete(page));
    page.once('data', (first) => {
      const wants = first.toString('latin1').startsWith('GET /ws/live');
      if (wants && refuses) {
        refused++;
        return page.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      }
      if (wants) live.add(page);
      const host = net.connect(ah.port, '127.0.0.1');
      host.on('error', () => page.destroy());
      page.on('close', () => (live.delete(page), host.destroy()));
      host.write(first);
      page.pipe(host).pipe(page);
    });
  });
  await new Promise<void>((r) => between.listen(0, '127.0.0.1', r));
  const { port } = between.address() as net.AddressInfo;
  const own = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const { uid } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: join(ah.dir, 'files'), label: 'zz-refused' } })).json();
    // While it works, a message waits in its queue: that would time the agent, not the page.
    const ready = () => until(async () => (await http(ah, 'GET', '/api/state')).json().windows.some((w: any) => w.uid === uid && w.harnessId && ['idle', 'attention'].includes(w.status)), 20_000, 'ready');
    await ready();
    await own.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
    const page = await own.newPage();
    const streams: string[] = [];
    page.on('request', (r) => r.resourceType() === 'eventsource' && streams.push(new URL(r.url()).pathname));
    await page.goto(`http://localhost:${port}/#${uid}`, { waitUntil: 'commit' });
    const says = async (text: string, ms: number) => {
      assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } })).json().outcome, 'delivered');
      // In the conversation itself: the page's list, asked for now and then meanwhile, says the last words too.
      await page.locator('.gui .msg.user', { hasText: text }).first().waitFor({ timeout: ms });
    };
    await page.locator('main').getByText('Ready.').first().waitFor({ timeout: 15_000 });
    await says('before it', 10_000);
    assert.deepEqual([streams.length, live.size], [0, 1]);

    await ready();
    refuses = true;
    for (const s of live) s.destroy();
    const from = Date.now();
    await says('while it is refused', 15_000);
    if (process.env.AH_TELL) console.log(`refused: right after ${Date.now() - from} ms, ${refused} tries`);
    assert.ok(streams.some((p) => p.includes('/feed/')) && streams.includes('/api/events'), String(streams));
    const n = refused;
    await ready();
    await says('and on', 5000);
    assert.equal(refused, n, 'not tried again and again');

    await ready();
    refuses = false;
    streams.length = 0;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await until(() => live.size === 1, 5000, 'the connection');
    await says('on it again', 5000);
    assert.deepEqual(streams, [], 'no event stream since');

    // Another tab holds every connection the browser keeps to the host: a plain request waits behind them for good.
    await ready();
    const other = await own.newPage();
    await other.goto(`http://localhost:${port}/api/hello`);
    await other.evaluate(() => Object.assign(window, { held: Array.from({ length: 6 }, () => new EventSource('/api/events')) }));
    await until(async () => (await other.evaluate(() => (window as unknown as { held: EventSource[] }).held.filter((e) => e.readyState === 1).length)) === 6, 5000, 'six streams');
    assert.equal(await ask(page), null, 'no plain request gets through');
    for (const s of live) s.destroy();
    const cut = Date.now();
    await says('with every other connection taken', 8000);
    if (process.env.AH_TELL) console.log(`every connection taken: right after ${Date.now() - cut} ms`);
    assert.equal(live.size, 1);

    for (const text of ['before it', 'while it is refused', 'and on', 'on it again', 'with every other connection taken']) assert.equal(await page.locator('.gui .msg.user', { hasText: text }).count(), 1, `${text}: once`);
  } finally {
    await own.close();
    for (const s of ends) s.destroy();
    between.close();
  }
});
