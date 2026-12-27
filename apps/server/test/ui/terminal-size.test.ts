// The size a terminal takes while its connection is still opening reaches the host once it's open: the first time, and
// after a reconnect. Unsent, the window kept another size than the page showed, and the host read a request off that
// window. Real page → disposable host → a real tmux window, with the socket's opening held back. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type WebSocketRoute } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { chrome } from './reviewHost.ts';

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
  const names = ['first', 'again', 'same'];
  for (const name of names) ah.tmux('new-window', '-d', '-t', 'it', '-n', name);
  await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.filter((w: { name: string }) => names.includes(w.name)).length === names.length, 20_000, 'the windows');
  browser = await chromium.launch({ executablePath: chrome });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** A session's terminal, whose sockets open when they're let: `asked`, the rows each asked for; `told`, the sizes sent on the last one. */
async function open(name: string) {
  const w = (await http(ah, 'GET', '/api/state')).json().windows.find((w: { name: string }) => w.name === name);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  const asked: number[] = [];
  let told: number[] = [];
  let release = () => {};
  let last: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/ws\/(?:%40|@)/, async (ws) => {
    asked.push(Number(new URL(ws.url()).searchParams.get('rows')));
    told = [];
    last = ws;
    await new Promise<void>((done) => (release = done));
    const host = ws.connectToServer();
    ws.onMessage((m) => {
      if (typeof m === 'string' && m.startsWith('{"t":"r"')) told.push(JSON.parse(m).r);
      host.send(m);
    });
  });
  await page.addInitScript(() => localStorage.setItem('ah.view', 'terminal'));
  await page.goto(`http://localhost:${ah.port}/#${w.uid}`, { waitUntil: 'domcontentloaded' });
  const asks = (n: number) => until(async () => asked.length === n, 15_000, `socket ${n}`);
  await asks(1);
  await page.waitForTimeout(500);
  return {
    ctx, page, asked, asks,
    told: () => told,
    lets: () => release(),
    drops: () => last!.close({ code: 1012 }),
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
