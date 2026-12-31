// A folder zip on a slow line, through the real host in every browser: WebKit
// refuses a framed answer that says DENY / frame-ancestors 'none' before it
// sees the attachment, so the archive answer alone says SAMEORIGIN / 'self'.
// The zip takes longer than the hidden frame's 30 s removal; it still lands whole.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, connect, type Socket } from 'node:net';
import { Transform } from 'node:stream';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit, type BrowserType } from 'playwright-core';
import { startAh, cleanup, http, until, type Ah } from '../helpers.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const agent = fileURLToPath(new URL('../fixtures/session-agent.js', import.meta.url));
const RATE = 1.5 * 1024 * 1024; // bytes a second, as Chief's disposable-host trial
const SIZE = 54 * 1024 * 1024;

let ah: Ah;
let proxy: ReturnType<typeof createServer>;
let port = 0;
let uid = '';
let scratch = '';
const browsers: Array<{ close(): Promise<void> }> = [];
const sockets = new Set<Socket>();

// The slow line: a connection is metered only once its answer is the zip.
const slow = () => {
  let free = Date.now();
  let on = false;
  return new Transform({
    transform(c: Buffer, _e, done) {
      if (/content-type: application\/zip/i.test(c.toString('latin1', 0, 3000))) on = true;
      free = Math.max(free, Date.now()) + (on ? (c.length / RATE) * 1000 : 0);
      setTimeout(() => done(null, c), Math.max(0, free - Date.now()));
    },
  });
};

before(async () => {
  let dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';
  if (!dist) {
    scratch = mkdtempSync(join(tmpdir(), 'ah-slowzip-'));
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  }
  process.env.AH_DIST = dist;
  ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: [{ id: 'claude', name: 'S', command: `exec ${process.execPath} ${agent}`, match: '^node$', feed: 'claude' }] });
  proxy = createServer((a) => {
    const b = connect(ah.port, '127.0.0.1');
    sockets.add(a); sockets.add(b);
    a.on('close', () => sockets.delete(a)); b.on('close', () => sockets.delete(b));
    a.pipe(b);
    b.pipe(slow()).pipe(a);
    a.on('error', () => b.destroy());
    b.on('error', () => a.destroy());
    a.on('close', () => b.destroy());
  }).listen(0, '127.0.0.1');
  await new Promise((r) => proxy.once('listening', r));
  port = (proxy.address() as { port: number }).port;
  const cwd = join(ah.dir, 'files', 'slow');
  mkdirSync(cwd, { recursive: true });
  uid = (await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd, label: 'slow' } })).json().uid;
  await until(async () => {
    const w = (await http(ah, 'GET', '/api/state')).json().windows.find((x: any) => x.uid === uid);
    return ['idle', 'attention'].includes(w?.status) && w?.harnessId;
  }, 20_000, 'ready');
  writeFileSync(join(cwd, 'big.bin'), randomBytes(SIZE));
});

after(async () => {
  for (const b of browsers) await b.close().catch(() => {});
  for (const s of sockets) s.destroy();
  proxy?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const engines: Array<[string, BrowserType, string | undefined]> = [
  ['Chromium', chromium, process.env.AH_CHROMIUM || chromium.executablePath()],
  ['WebKit', webkit, process.env.AH_WEBKIT || webkit.executablePath()],
  ['Firefox', firefox, process.env.AH_FIREFOX || firefox.executablePath()],
];

for (const [engine, type, executablePath] of engines) {
  test(`${engine}: a slow folder zip starts and lands whole past the frame's removal`, { skip: executablePath && existsSync(executablePath) ? false : `no ${engine}`, timeout: 150_000 }, async () => {
    const browser = await type.launch({ executablePath });
    browsers.push(browser);
    const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 }, acceptDownloads: true });
    const page = await ctx.newPage();
    page.setDefaultTimeout(15_000);
    const errors: string[] = [];
    page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('interactive-widget')) errors.push(m.text().slice(0, 200)); });
    page.on('pageerror', (e) => errors.push(`page: ${e.message}`));
    await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
    await page.goto(`http://localhost:${port}/#${uid}`, { waitUntil: 'domcontentloaded' });
    await page.locator('.gui .msg').first().waitFor({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Toggle panel' }).click();
    await page.locator('.side-panel').getByRole('tab', { name: 'Files' }).click();
    await page.getByRole('button', { name: 'This folder: more' }).click();
    await page.getByRole('menuitem', { name: 'Download folder' }).click();
    const press = page.locator('.folder-download-actions').getByRole('button', { name: 'Download', exact: true });
    await press.waitFor();
    const started = Date.now();
    const coming = page.waitForEvent('download', { timeout: 12_000 });
    await press.click();
    const download = await coming;
    assert.ok(Date.now() - started < 12_000, 'the download starts');
    assert.equal(download.suggestedFilename(), 'slow.zip');
    const path = await download.path();
    assert.ok(path, 'the download lands');
    assert.ok(Date.now() - started > 30_000, `the zip outlasts the frame (${Date.now() - started} ms)`);
    assert.ok(statSync(path).size > SIZE, 'the zip is whole');
    execFileSync('unzip', ['-t', path], { stdio: 'pipe' });
    assert.ok(page.url().endsWith(`#${uid}`), 'the page never left');
    await page.locator('.fs').getByText('big.bin').waitFor();
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}
