// The size a terminal takes while its connection is still opening reaches the host once it's open: the first time, and
// after a reconnect. Unsent, the window kept another size than the page showed, and the host read a request off that
// window. Real page → disposable host → a real tmux window, with the socket's opening held back. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type WebSocketRoute } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { chrome } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
let ah: Ah;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-term-size-'));
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({ auth: { mode: 'off' } });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  ah.tmux('new-session', '-d', '-s', 'it', '-n', 'idle', '-x', '120', '-y', '60');
  const names = ['first', 'again', 'same', 'late', 'wide', 'phone', 'next'];
  for (const name of names) ah.tmux('new-window', '-d', '-t', 'it', '-n', name);
  await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.filter((w: { name: string }) => names.includes(w.name)).length === names.length, 20_000, 'the windows');
  // Without the terminal's font on this computer, as most devices are: the page's own has to come.
  const fonts = join(scratch, 'fonts.conf');
  writeFileSync(fonts, `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig><include ignore_missing="yes">/etc/fonts/fonts.conf</include><selectfont><rejectfont><glob>*JetBrains*</glob></rejectfont></selectfont></fontconfig>`);
  browser = withoutWorker(await chromium.launch({ executablePath: chrome, env: { ...process.env, FONTCONFIG_FILE: fonts } }));
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** A session's terminal, whose sockets open when they're let: `asked`, the rows each asked for; `told`, the sizes sent on the last one. */
async function open(name: string, options: BrowserContextOptions = { viewport: { width: 1280, height: 800 } }, fontAfter = 0) {
  const w = (await http(ah, 'GET', '/api/state')).json().windows.find((w: { name: string }) => w.name === name);
  const ctx = await browser.newContext(options);
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  const asked: number[] = [];
  let told: number[] = [];
  /** The same with their columns, and what the last socket asked for. */
  let sizes: string[] = [];
  let wants = '';
  let release = () => {};
  let last: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/ws\/(?:%40|@)/, async (ws) => {
    const { cols, rows } = Object.fromEntries(new URL(ws.url()).searchParams);
    asked.push(Number(rows));
    wants = `${cols}x${rows}`;
    [told, sizes] = [[], []];
    last = ws;
    await new Promise<void>((done) => (release = done));
    const host = ws.connectToServer();
    ws.onMessage((m) => {
      if (typeof m === 'string' && m.startsWith('{"t":"r"')) {
        const { c, r } = JSON.parse(m);
        told.push(r);
        sizes.push(`${c}x${r}`);
      }
      host.send(m);
    });
  });
  await page.addInitScript(() => localStorage.setItem('ah.view', 'terminal'));
  if (fontAfter) await page.route(/jetbrains[^/]*\.woff2/, async (r) => (await new Promise((done) => setTimeout(done, fontAfter)), r.continue()));
  await page.goto(`http://localhost:${ah.port}/#${w.uid}`, { waitUntil: 'domcontentloaded' });
  const asks = (n: number) => until(async () => asked.length === n, 15_000, `socket ${n}`);
  await asks(1);
  await page.waitForTimeout(500);
  return {
    ctx, page, asked, asks,
    told: () => told,
    sizes: () => sizes,
    wants: () => wants,
    lets: () => release(),
    drops: () => last!.close({ code: 1012 }),
    /** Another session, opened in the same page. */
    goes: async (to: string) => {
      const uid = (await http(ah, 'GET', '/api/state')).json().windows.find((w: { name: string }) => w.name === to).uid;
      await page.evaluate((uid) => void (location.hash = uid), uid);
    },
    /** How high a row is drawn, and how far the last one lies under the edge of its room. */
    lies: () => page.evaluate(() => {
      const el = [...document.querySelectorAll('.term-live')].find((e) => (e as HTMLElement).offsetWidth)!;
      const rows = el.querySelectorAll('.xterm-rows > div');
      const last = rows[rows.length - 1].getBoundingClientRect();
      return { rows: rows.length, high: last.height, under: Math.max(0, last.bottom - el.getBoundingClientRect().bottom) };
    }),
    /** The rows the page draws, and the rows the host's window has. */
    rows: async () => ({ page: await page.locator('.xterm-rows > div').count(), host: Number(ah.tmux('display-message', '-p', '-t', w.id, '#{window_height}')) }),
  };
}

test('a size taken while the socket opens is told once it has opened', { skip, timeout: 60_000 }, async () => {
  const t = await open('first');
  await t.page.setViewportSize({ width: 1280, height: 600 });
  await t.page.waitForTimeout(300);
  t.lets();
  await t.page.waitForTimeout(1200);
  const { page, host } = await t.rows();
  assert.ok(page < t.asked[0], `another size than the socket asked for: ${page} rows, ${t.asked[0]}`);
  assert.equal(host, page, "the window's rows are the page's");
  assert.deepEqual(t.told(), [page], 'said once');
  await t.ctx.close();
});

test('and so is one taken while it opens again', { skip, timeout: 60_000 }, async () => {
  const t = await open('again');
  t.lets();
  await t.page.waitForTimeout(1000);
  t.drops();
  await t.asks(2);
  await t.page.setViewportSize({ width: 1280, height: 600 });
  await t.page.waitForTimeout(300);
  t.lets();
  await t.page.waitForTimeout(1200);
  const { page, host } = await t.rows();
  assert.ok(page < t.asked[1]);
  assert.equal(host, page, "the window's rows are the page's");
  assert.deepEqual(t.told(), [page], 'said once');
  await t.ctx.close();
});

test("what the host was told already isn't told again", { skip, timeout: 60_000 }, async () => {
  const t = await open('same');
  t.lets();
  await t.page.waitForTimeout(1000);
  assert.deepEqual(t.told(), [], 'the socket asked for it');
  await t.page.setViewportSize({ width: 1280, height: 600 });
  await until(async () => t.told().length === 1, 5000, 'a real change');
  await t.page.setViewportSize({ width: 1280, height: 602 });
  await t.page.waitForTimeout(400);
  const { page, host } = await t.rows();
  assert.deepEqual(t.told(), [page]);
  assert.equal(host, page);
  await t.ctx.close();
});

/** A phone's row is a part of a pixel more or less, as xterm shares the room out among them. */
const asHigh = (now: { high: number }, was: { high: number }) => assert.ok(Math.abs(now.high - was.high) < 0.1, `a row is ${now.high} px high, and was ${was.high}`);
/** The last row is on the screen. */
const inSight = (t: { under: number }, when: string) => assert.ok(t.under < 1, `${when}: ${t.under} px of the last row under the edge`);

for (const [name, options, small] of [['wide', { viewport: { width: 1280, height: 800 } }, { width: 1280, height: 600 }], ['phone', devices['iPhone 13'], { width: 390, height: 420 }]] as const)
  test(`${name}: the terminal is opened with the rows of the font it's drawn in, and so is the next one; another size of the letters or the window keeps the last row on the screen`, { skip, timeout: 60_000 }, async () => {
    const t = await open(name, options);
    t.lets();
    await t.page.waitForTimeout(800);
    const first = await t.lies();
    inSight(first, 'opened');
    assert.deepEqual([t.asked, t.told()], [[first.rows], []], 'the socket asked for them, and nothing was told after');
    // Its letters were measured in the font it's drawn in: they don't grow with the next size.
    const size = t.page.viewportSize()!;
    await t.page.setViewportSize(small);
    await t.page.waitForTimeout(500);
    const less = await t.lies();
    asHigh(less, first);
    inSight(less, 'a smaller window');
    assert.deepEqual(t.told(), [less.rows], 'told once');
    assert.equal((await t.rows()).host, less.rows, "the window's rows are the page's");
    await t.page.setViewportSize(size);
    await t.page.waitForTimeout(500);
    const back = await t.lies();
    asHigh(back, first);
    assert.deepEqual([back.rows, t.told()], [first.rows, [less.rows, first.rows]]);
    // The font is there already.
    await t.goes('next');
    await t.asks(2);
    t.lets();
    await t.page.waitForTimeout(800);
    const next = await t.lies();
    asHigh(next, first);
    assert.deepEqual([next.rows, t.asked[1], t.told()], [first.rows, first.rows, []]);
    // Two fingers apart: larger letters.
    await t.page.evaluate(() => {
      const el = [...document.querySelectorAll('.term-live')].find((e) => (e as HTMLElement).offsetWidth)!;
      const say = (type: string, apart: number) => el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: apart ? [{ clientX: 100, clientY: 100 }, { clientX: 100 + apart, clientY: 100 }] : [] }));
      say('touchstart', 100), say('touchmove', 150), say('touchend', 0);
    });
    await t.page.waitForTimeout(500);
    const large = await t.lies();
    assert.ok(large.high > first.high && large.rows < first.rows, `${large.high} px, ${large.rows} rows`);
    inSight(large, 'larger letters');
    await t.page.setViewportSize(small);
    await t.page.waitForTimeout(500);
    const after = await t.lies();
    asHigh(after, large);
    inSight(after, 'larger letters in a smaller window');
    assert.deepEqual(t.told(), [large.rows, after.rows], 'each told once');
    await t.ctx.close();
  });

test('a font that comes after the terminal has opened: its rows are counted again by it, once', { skip, timeout: 60_000 }, async () => {
  const t = await open('late', undefined, 2500);
  t.lets();
  await t.page.waitForTimeout(300);
  const loaded = () => t.page.evaluate(() => [...document.fonts].some((f) => /JetBrains/.test(f.family) && f.status === 'loaded'));
  assert.equal(await loaded(), false, 'it opened without');
  await until(loaded, 10_000, 'the font');
  await t.page.waitForTimeout(500);
  const came = await t.lies();
  inSight(came, 'the font came');
  assert.ok(t.sizes().length <= 1 && t.sizes()[0] !== t.wants(), `asked for ${t.wants()}, then said ${t.sizes().join(', ') || 'nothing'}`);
  assert.equal((await t.rows()).host, came.rows, "the window's rows are the page's");
  await t.page.setViewportSize({ width: 1280, height: 600 });
  await t.page.waitForTimeout(500);
  const after = await t.lies();
  asHigh(after, came);
  inSight(after, 'a smaller window');
  assert.equal((await t.rows()).host, after.rows, "the window's rows are the page's");
  await t.ctx.close();
});
