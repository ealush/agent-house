// Send now into a list ah doesn't know: the notice, and the queue panel, say the prompt is in
// its terminal and carry a way there; the message stays queued. In every engine there is
// (AH_FIREFOX, AH_WEBKIT).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit, type Page } from 'playwright-core';
import { cleanup, http, sleep, startAh, until, type Ah } from '../helpers.ts';
import { DEFAULT_PRESETS } from '../../server/config.ts';
import { chrome } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixture = fileURLToPath(new URL('../fixtures/asks-first.js', import.meta.url));
const UNKNOWN = { asks: ['Orbit has a new home for its notes.', ''], rows: ['Move them now', 'Keep them here'], foot: 'enter to go on' };
const ENGINES = [['Chromium', chromium, chrome], ['Firefox', firefox, process.env.AH_FIREFOX], ['Safari', webkit, process.env.AH_WEBKIT]] as const;
let ah: Ah;
let scratch: string;
let made = 0;

before(async () => {
  if (!chrome) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-terminal-'));
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const claude = DEFAULT_PRESETS.find((p) => p.id === 'claude')!;
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: [{ ...claude, command: `exec ${process.execPath} ${fixture}`, match: '^node$', catalog: undefined }] }, dir);
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
});

after(async () => {
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** A session whose terminal asks a list ah doesn't know, one message waiting for it. */
async function waiting() {
  const cwd = join(ah.dir, 'files', `orbit-${++made}`);
  mkdirSync(cwd);
  writeFileSync(join(cwd, 'asks.json'), JSON.stringify(UNKNOWN));
  const res = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd } });
  assert.equal(res.status, 201, res.body);
  const { id, uid } = res.json();
  await until(() => ah.tmux('capture-pane', '-p', '-t', id).includes(UNKNOWN.rows[1]), 20_000, 'its list is up');
  // Past the time a new agent is given to start.
  await sleep(8000);
  const sent = await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'Add a test for it' } });
  assert.equal(sent.json().outcome, 'queued', sent.body);
  await until(async () => {
    const w = (await http(ah, 'GET', '/api/state')).json().windows.find((x: any) => x.uid === uid);
    return w?.queueHeld?.reason === 'terminal' && !w.ask;
  }, 15_000, 'it waits for its terminal, no card');
  return { id, uid, queueId: sent.json().queueId as string };
}

const stillQueued = async (uid: string, queueId: string) =>
  assert.deepEqual((await http(ah, 'GET', `/api/sessions/${uid}/queue?unsent=1`)).json().map((q: any) => q.id), [queueId], 'the message is still queued');

const terminalShown = async (page: Page) => {
  await page.locator('.xterm').first().waitFor({ timeout: 15_000 });
  await until(async () => (await page.locator('.xterm').first().innerText()).includes('Orbit has a new home'), 15_000, 'its terminal, with the list');
};

for (const [engine, kind, path] of ENGINES)
  test(`${engine}: send now into a list ah doesn't know: the notice and the queue panel offer its terminal`, { skip: path ? false : `no ${engine}`, timeout: 180_000 }, async (t) => {
    const browser = withoutWorker(await kind.launch({ executablePath: path }));
    t.after(() => browser.close());
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 } });
    const errors: string[] = [];

    // The notice: the tray's bolt, and the toast it answers with.
    const notice = await waiting();
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
    await page.goto(`http://localhost:${ah.port}/#${notice.uid}`, { waitUntil: 'domcontentloaded' });
    await page.locator('button.queue-fold').click();
    await page.getByRole('button', { name: 'Send this now', exact: true }).click();
    const toast = page.locator('.toast').filter({ hasText: 'can’t show here' });
    await toast.waitFor({ timeout: 15_000 });
    await toast.getByRole('button', { name: 'Show terminal', exact: true }).click();
    await terminalShown(page);
    await stillQueued(notice.uid, notice.queueId);
    await page.close();

    // The queue panel: its own Send now, its error with the way there beside it.
    const panel = await waiting();
    const there = await ctx.newPage();
    there.on('pageerror', (e) => errors.push(e.message));
    await there.addInitScript(() => localStorage.setItem('ah.view', 'terminal'));
    await there.goto(`http://localhost:${ah.port}/#${panel.uid}`, { waitUntil: 'domcontentloaded' });
    await there.getByRole('button', { name: 'Toggle panel' }).click();
    await there.locator('.side-panel').getByRole('tab', { name: /^Queue/ }).click();
    const queuePanel = there.locator('.queue-panel');
    await queuePanel.getByRole('button', { name: 'Send now', exact: true }).click();
    const alert = queuePanel.getByRole('alert');
    await alert.waitFor({ timeout: 15_000 });
    assert.match(await alert.innerText(), /can’t show here: answer it in the terminal first/);
    await alert.getByRole('button', { name: 'Show terminal', exact: true }).click();
    await terminalShown(there);
    await stillQueued(panel.uid, panel.queueId);
    assert.deepEqual(errors, []);
    await ctx.close();
  });
