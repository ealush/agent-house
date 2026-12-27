// Two hosts in one page number their terminals alike: each has a window @1. The page keeps the terminal you just left
// for a few seconds, for the way back, and the other host's session of that number must never get it: its name over
// another machine's screen, and what's typed under it gone there. Two ah daemons on this machine, a real page.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { asOwner, cleanup, http, until, type Ah } from '../helpers.ts';
import { hostPair, type Pair } from '../fake-agents.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';

let p: Pair;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-ui-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    p = await hostPair();
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (p) {
    await cleanup(p.a);
    await cleanup(p.b);
  }
  rmSync(scratch, { recursive: true, force: true });
});

type Win = { uid: string; id: string; harnessId?: string | null };
const wins = async (ah: Ah): Promise<Win[]> => (await http(ah, 'GET', '/api/state', { ...(await asOwner(ah)) })).json().windows;
async function start(ah: Ah, cwd: string, label: string) {
  const made = await http(ah, 'POST', '/api/windows', { ...(await asOwner(ah)), body: { preset: 'claude', cwd, label } });
  assert.equal(made.status, 201, made.body);
  const { uid } = made.json() as { uid: string };
  return until(async () => (await wins(ah)).find((w) => w.uid === uid && w.harnessId), 15_000, `${label} up`);
}
/** What its agent has on its screen, on its own host. */
const screen = (ah: Ah, w: Win) => ah.tmux('capture-pane', '-p', '-J', '-S', '-', '-t', w.id);

async function go(page: Page, label: string, uid: string) {
  await page.locator('.side-session', { hasText: label }).click();
  await page.waitForFunction((uid) => location.hash.includes(uid), uid);
  await page.waitForFunction(() => document.activeElement?.classList.contains('xterm-helper-textarea'));
}

test('two hosts whose terminals have one number: each session shows its own, and what is typed in it goes to its agent', { skip, timeout: 90_000 }, async () => {
  const [here, there] = [await start(p.a, p.aBed.project, 'On this host'), await start(p.b, p.bCheckout, 'On the other')];
  assert.equal(here.id, there.id, 'one number');
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const opened: string[] = [];
  page.on('websocket', (ws) => void (/\/ws\/(@|%40)/.test(ws.url()) && opened.push(new URL(ws.url()).pathname)));
  await page.addInitScript(() => localStorage.setItem('ah.view', 'terminal'));
  await page.goto(`http://localhost:${p.a.port}/#${here.uid}`);
  await page.locator('.side-session', { hasText: 'On the other' }).waitFor();
  const shows = async (w: Win) => until(async () => (await page.locator('.xterm-rows').innerText()).includes(w.harnessId!.slice(0, 13)), 8000, `the screen of ${w === here ? 'this host' : 'the other'}`);
  const type = async (words: string) => {
    await page.keyboard.type(words);
    await page.keyboard.press('Enter');
  };
  await shows(here);

  await go(page, 'On the other', there.uid);
  await shows(there);
  await type('for the other');
  await until(async () => screen(p.b, there).includes('for the other'), 8000, 'it reaches the other host');

  // Back within the seconds it's kept: the same terminal, still connected.
  await go(page, 'On this host', here.uid);
  await shows(here);
  await type('for this one');
  await until(async () => screen(p.a, here).includes('for this one'), 8000, 'it reaches this host');

  assert.ok(!screen(p.a, here).includes('for the other'), 'nothing of the other’s here');
  assert.ok(!screen(p.b, there).includes('for this one'), 'nor of this one’s there');
  assert.equal(opened.length, 2, `one connection each: ${opened.join(', ')}`);
  assert.deepEqual(errors, []);
  await ctx.close();
});
