// The conversation says a session is working for as long as it is, by itself: its row, its clock and
// the box agree on every frame, through a long step, a page reload and a connection gone silent,
// and agents it started in the background are said as that. Codex, whose hook only says a turn ended.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { codexHost, startCodexAh } from '../codexHost.ts';
import { cleanup, sleep, type Ah } from '../helpers.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p) => p && existsSync(p));
const skip = chrome ? false : 'no Chromium';
const shots = process.env.AH_WORKING_SHOTS;
let ah: Ah;
let host: ReturnType<typeof codexHost>;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-working-'));
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const saved = { AH_DIST: process.env.AH_DIST, AH_PING_MS: process.env.AH_PING_MS };
  Object.assign(process.env, { AH_DIST: dist, AH_PING_MS: '1000' });
  try {
    ah = await startCodexAh();
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  host = codexHost(ah);
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
  if (shots) mkdirSync(shots, { recursive: true });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

async function open(uid: string, port = ah.port): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  // Every frame: the row's words, and whether the box says a turn runs.
  await page.addInitScript(() => {
    localStorage.setItem('ah.view', 'gui');
    const seen: string[] = ((window as any).seen = []);
    const look = () => {
      const box = document.querySelector('form[aria-label="Message composer"] textarea') as HTMLTextAreaElement | null;
      if (box) {
        const row = (document.querySelector('.gui .working-label') as HTMLElement | null)?.textContent ?? '';
        const now = `${row} | ${/^Add to the queue/.test(box.placeholder) ? 'queues' : 'sends'}`;
        if (seen.at(-1) !== now) seen.push(now);
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  await page.goto(`http://localhost:${port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('form', { name: 'Message composer' }).waitFor();
  await page.locator('.msg.user').first().waitFor();
  return page;
}
const seen = (page: Page) => page.evaluate(() => (window as any).seen as string[]);
const row = (page: Page) => page.locator('.gui .working-label');
const seconds = (label: string) => label.replace('Working · ', '').split(':').reduce((t, p) => t * 60 + parseInt(p, 10), 0);

/** The row and the box agreed on every frame, and the clock never went back. */
function agreed(frames: string[], from = 0) {
  let last = from;
  for (const f of frames) {
    const [label, box] = f.split(' | ');
    assert.equal(box, label.startsWith('Working · ') ? 'queues' : 'sends', `the row and the box disagree: ${JSON.stringify(frames)}`);
    if (!label.startsWith('Working · ')) continue;
    assert.ok(seconds(label) >= last, `the clock went back: ${JSON.stringify(frames)}`);
    last = seconds(label);
  }
  return last;
}

describe('working', { concurrency: true }, () => {
  test('from the send to the end of the turn: one row, one clock, a box that agrees, nobody touching it', { skip, timeout: 90_000 }, async () => {
    const uid = await host.secondTurn();
    const page = await open(uid);
    const box = page.getByRole('form', { name: 'Message composer' }).getByRole('textbox');
    // From the press itself, not from the host's word: it hasn't even been asked yet.
    let ask = () => {};
    const shown = new Promise<void>((r) => (ask = r));
    await page.route('**/send', async (route) => {
      await shown;
      await route.continue();
    });
    await box.fill('slow 16');
    await box.press('Enter');
    await row(page).waitFor({ timeout: 4000 });
    ask();
    await page.getByRole('button', { name: 'Stop', exact: false }).first().waitFor({ timeout: 3000 });
    await sleep(8000);
    assert.match(await row(page).innerText(), /^Working · ([7-9]|1\d)s$/);
    if (shots) await page.screenshot({ path: join(shots, 'working.png') });
    const before = agreed(await seen(page));
    // A page opened in the middle counts from the turn's start, not from its own.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await row(page).waitFor();
    assert.ok(seconds(await row(page).innerText()) >= before, 'it starts over');
    await page.locator('.turn-footer').first().waitFor();
    assert.equal(await page.locator('.turn-footer').count(), 1, "only the first turn's");
    await row(page).waitFor({ state: 'detached', timeout: 20_000 });
    await page.getByRole('group', { name: /^The agent took 1[5-9]s/ }).waitFor({ timeout: 3000 });
    const frames = (await seen(page)).filter((f, i) => i || !f.startsWith(' |'));
    agreed(frames.slice(1), before);
    assert.equal(frames.filter((f, i) => f.startsWith('Working') && !frames[i - 1]?.startsWith('Working')).length, 1, `it came and went: ${JSON.stringify(frames)}`);
  });

  test("its turn over, a subagent still at work: said as background work, the box sends, and no Done yet", { skip, timeout: 90_000 }, async () => {
    const uid = await host.secondTurn();
    const page = await open(uid);
    await host.send(uid, 'delegate 16 2');
    const background = page.getByText('Working in the background · 1 subagent', { exact: true });
    await background.waitFor({ timeout: 25_000 });
    assert.equal(await page.locator('.turn-footer').count(), 1, "only the first turn's");
    assert.equal(await page.getByRole('button', { name: 'Stop', exact: true }).count(), 0, 'no turn to stop');
    if (shots) await page.screenshot({ path: join(shots, 'background.png') });
    await background.waitFor({ state: 'detached', timeout: 25_000 });
    await page.locator('.turn-footer').nth(1).waitFor({ timeout: 3000 });
    agreed(await seen(page));
  });

  test('a connection that went silent without closing is opened again, and the page catches up', { skip, timeout: 90_000 }, async () => {
    const uid = await host.secondTurn();
    // What a tunnel that went away does: nothing more is carried, nobody is told.
    let silent = false;
    const pairs: [Socket, Socket][] = [];
    const proxy = createServer((down) => {
      const up = connect(ah.port, '127.0.0.1');
      const born = silent;
      pairs.push([down, up]);
      down.on('data', (d) => (silent && !born ? null : up.write(d)));
      up.on('data', (d) => (silent && !born ? null : down.write(d)));
      for (const [a, b] of [[down, up], [up, down]]) a.on('error', () => {}).on('close', () => b.destroy());
    });
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
    try {
      const page = await open(uid, (proxy.address() as { port: number }).port);
      await sleep(2500);
      silent = true;
      await host.send(uid, 'slow 14');
      await row(page).waitFor({ timeout: 10_000 });
      await row(page).waitFor({ state: 'detached', timeout: 25_000 });
    } finally {
      for (const [a, b] of pairs) (a.destroy(), b.destroy());
      proxy.close();
    }
  });
});
