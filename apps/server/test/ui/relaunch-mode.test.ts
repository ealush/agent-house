// Real page → disposable host → a stand-in Codex whose YOLO only a relaunch reaches (as agy's
// is): picked while the agent works, the page asks to stop and relaunch, the host stops the turn,
// restarts the conversation in YOLO, and the agent is asked to carry on. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { bedDir, fakePresets, launch, say, transcriptOf, windows } from '../fake-agents.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p) => p && existsSync(p));
const skip = chrome ? false : 'no Chromium';
const shots = process.env.AH_RELAUNCH_MODE_SHOTS;
let ah: Ah & { project: string };
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-relaunch-mode-'));
  const dist = join(scratch, 'dist');
  execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const bed = bedDir();
  const presets = fakePresets(bed.bin).map((p) => (p.id === 'codex' ? { ...p, modes: [{ id: 'default', name: 'Ask' }, { id: 'yolo', name: 'YOLO', args: ['--yolo'], dangerous: true }] } : p));
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = Object.assign(await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets }, bed.dir), { project: bed.project });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  browser = await chromium.launch({ executablePath: chrome });
  if (shots) mkdirSync(shots, { recursive: true });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

test('YOLO picked while the agent works: stop and relaunch in it, and the agent carries on', { skip, timeout: 120_000 }, async () => {
  const s = await launch(ah, 'codex', ah.project);
  await say(ah, s.uid, 'hello');
  assert.equal((await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'SLOW 60000' } })).status, 200);
  await until(async () => (await windows(ah)).find((w) => w.uid === s.uid)?.status === 'busy', 15_000, 'working');

  const page = await (await browser.newContext({ ...devices['Desktop Chrome'], colorScheme: 'dark' })).newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await page.goto(`http://localhost:${ah.port}/#${s.uid}`, { waitUntil: 'domcontentloaded' });
  // The settings wait behind the box's grabber (the app's ComposerFloat).
  await page.getByRole('button', { name: 'Show session settings', exact: true }).click();
  await page.getByTitle('Permission level').click();
  await page.getByRole('button', { name: /YOLO/ }).click();
  // No mode cycle to try first: the relaunch's confirm, which says what happens to the turn under way.
  const dialog = page.getByRole('dialog').filter({ hasText: 'Stop and relaunch with YOLO mode?' });
  await dialog.waitFor({ timeout: 10_000 });
  assert.match((await dialog.textContent()) ?? '', /Codex stops what it's doing, restarts with the new setting and carries on/);
  if (shots) await page.waitForTimeout(600).then(() => page.screenshot({ path: join(shots, 'desktop-yolo-while-working.png') }));
  await dialog.getByRole('button', { name: 'Stop and relaunch' }).click();
  await page.locator('.toast', { hasText: 'Relaunched with YOLO mode' }).waitFor({ timeout: 30_000 });

  const back = await until(async () => (await windows(ah)).find((w) => w.harnessId === s.harnessId && w.uid !== s.uid && w.agent === 'codex'), 30_000, 'relaunched');
  assert.equal(back.launchMode, 'yolo');
  await until(async () => (await transcriptOf(ah, back.uid))?.includes('Got: I restarted you in YOLO mode, which stopped the step you were on'), 30_000, 'asked to carry on');
  if (shots) await page.screenshot({ path: join(shots, 'desktop-yolo-relaunched.png') });
  assert.deepEqual(errors, []);
});
