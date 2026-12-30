// Locking ah deletes what's written on this device (web/auth.ts signOut): handed to the host first, and
// what the host couldn't take is only deleted once you say so. Real page → disposable host, which says
// here that sign-in is on. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { chrome } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
let ah: Ah;
let browser: Browser;
let scratch: string;
let uid: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-lock-'));
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: [{ id: 'claude', name: 'Claude', command: `exec ${process.execPath} ${join(root, 'test/fixtures/transcript-agent.js')}`, match: '^node$', feed: 'claude' }] });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files`, label: 'Tide table' } });
  assert.equal(made.status, 201, made.body);
  uid = made.json().uid;
  await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.some((w: { uid: string; harnessId?: string }) => w.uid === uid && w.harnessId), 20_000, 'the stand-in agent');
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

test('Lock now: words the host has go without a question; words it could not take are asked about first', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  let locked = 0;
  await page.route('**/api/auth/overview', async (r) => { const res = await r.fetch(); await r.fulfill({ response: res, json: { ...(await res.json()), enabled: true } }); });
  await page.route('**/api/auth/logout', (r) => (locked++, r.fulfill({ json: { ok: true } })));
  const kept = () => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('ah.words.')).length);
  const write = async (text: string) => {
    await page.goto(`http://localhost:${ah.port}/#${uid}`);
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
    await page.evaluate(() => void (location.hash = '#settings/security'));
    await page.getByRole('button', { name: 'Lock now' }).click();
  };
  const question = page.getByRole('dialog').filter({ hasText: 'Delete what you haven’t sent?' });

  // The host out of reach for it.
  await page.route('**/api/sessions/*/draft', (r) => (r.request().method() === 'PUT' ? r.abort('internetdisconnected') : r.continue()));
  await write('only on this device');
  await question.waitFor();
  assert.match(await question.innerText(), /A message or draft is only on this device/);
  await question.getByRole('button', { name: 'Cancel' }).click();
  await question.waitFor({ state: 'detached' });
  assert.equal(locked, 0, 'not locked');
  assert.equal(await kept(), 1, 'nor deleted');
  await page.getByRole('button', { name: 'Lock now' }).click();
  await question.getByRole('button', { name: 'Delete and Lock' }).click();
  await until(async () => locked === 1, 8000, 'locked');
  assert.equal(await kept(), 0, 'deleted');

  // Reachable: it's handed over, and nothing is asked.
  await page.unroute('**/api/sessions/*/draft');
  await page.reload();
  await write('the host has these');
  await until(async () => locked === 2, 8000, 'locked without a question');
  assert.equal(await question.count(), 0);
  assert.equal(await kept(), 0);
  assert.equal((await http(ah, 'GET', `/api/sessions/${uid}/draft`)).json().draft.text, 'the host has these');
  await page.unrouteAll({ behavior: 'wait' });
  await ctx.close();
});
