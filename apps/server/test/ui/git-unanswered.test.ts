// git that doesn't answer (docs/spec/18-checkouts.md, CHK-1), in New session on a real host: nothing is started in the
// project's folder unasked, and both ways on are there. AH_GIT_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { withHost } from '../fake-agents.ts';
import { echoAgent, http, startAh, until, type Ah } from '../helpers.ts';
import { quietGit } from '../quietGit.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = process.env.AH_GIT_SHOTS;
const [DESKTOP, PHONE] = [{ width: 1280, height: 860 }, { width: 390, height: 844 }];

let ah: Ah;
let browser: Browser;
let scratch: string;
let git: ReturnType<typeof quietGit>;
let project: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-quiet-git-ui-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  process.env.AH_DIST = dist;
  git = quietGit(scratch);
  ah = await withHost('desk', () => startAh({ auth: { mode: 'off' }, presets: [{ id: 'claude', name: 'Claude Code', command: echoAgent(scratch, 'claude') }] }));
  project = git.repo(join(ah.dir, 'files', 'tide-tables'));
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  await browser?.close();
  git?.answers();
  await ah?.stop();
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

async function device() {
  const ctx = await browser.newContext({ viewport: DESKTOP });
  await ctx.addInitScript((at) => {
    localStorage.setItem('ah.lastCwd.desk', at);
    localStorage.setItem('ah.lastPreset', 'claude');
  }, project);
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  const sent: Record<string, unknown>[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/windows') sent.push(r.postDataJSON());
  });
  return { page, sent };
}
const form = (page: Page) => page.locator('.new-session');
async function openNew(page: Page, host = ah) {
  await page.goto('about:blank');
  await page.goto(`http://localhost:${host.port}/#new`, { waitUntil: 'domcontentloaded' });
  await form(page).waitFor();
  await page.waitForFunction(() => document.querySelector<HTMLButtonElement>('.new-session .send-btn')?.disabled === false);
}
const windows = async () => ((await http(ah, 'GET', '/api/state')).json().windows as Array<{ uid: string; cwd: string; session: string; index: number }>).filter((w) => !(w.session === '_harness' && w.index === 0));
const begun = (n: number) => until(async () => (await windows()).length === n, 15_000, `${n} started`);

test('a start that git doesn’t answer for says that nothing was started, and offers both ways on', { skip, timeout: 120_000 }, async () => {
  const { page, sent } = await device();
  await openNew(page);
  await form(page).getByRole('button', { name: /^Worktree Own/ }).waitFor();
  await form(page).getByRole('button', { name: /^Setup/ }).waitFor();
  const words = form(page).getByRole('textbox', { name: 'Message' });
  await words.fill('Count the tides');
  git.falls();
  await form(page).getByRole('button', { name: /^Start/ }).click();
  const said = form(page).getByRole('alert');
  await said.getByText('Git didn’t answer for this folder just now, so no checkout of its own could be made. Nothing was started: try again, or start in the folder itself.').waitFor();
  assert.deepEqual(await windows(), []);
  assert.equal(await words.inputValue(), 'Count the tides', 'your words are still there');
  if (SHOTS) for (const [name, size] of [['computer', DESKTOP], ['phone', PHONE]] as const) for (const look of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: look });
    await page.setViewportSize(size);
    await page.waitForTimeout(600);
    await page.screenshot({ path: join(SHOTS, `git-unanswered-${name}-${look}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize(DESKTOP);
  // Still nothing: the same again.
  await said.getByRole('button', { name: 'Try again' }).click();
  await until(() => sent.length === 2, 10_000, 'asked again');
  await said.getByRole('button', { name: 'Try again' }).and(page.locator(':enabled')).waitFor();
  assert.deepEqual(await windows(), []);
  // It answers by now: its own checkout.
  git.answers();
  await said.getByRole('button', { name: 'Try again' }).click();
  await begun(1);
  // The page knows it too: left before that, the next press asks for the same one again.
  await form(page).waitFor({ state: 'detached' });
  assert.match((await windows())[0].cwd, /\.worktrees/);

  // Silent before New session opened: that its folder couldn't be looked at is said, and gives way to what became of the start.
  git.falls();
  await openNew(page);
  await form(page).getByText('This folder couldn’t be looked at just now, so its project’s setup isn’t known.').waitFor();
  await form(page).getByRole('button', { name: /^Start/ }).click();
  await said.getByRole('button', { name: 'Start in the folder itself' }).waitFor();
  assert.equal(await form(page).getByRole('button', { name: 'Try again' }).count(), 1, 'said once, with one way to try again');
  // In the folder itself, at your own word.
  await said.getByRole('button', { name: 'Start in the folder itself' }).click();
  await begun(2);
  assert.deepEqual(sent.map((r) => r.worktree), [undefined, undefined, undefined, undefined, false]);
  assert.ok((await windows()).some((w) => w.cwd.endsWith('/files/tide-tables')), 'there');
  git.answers();
  await page.context().close();
});

test('a checkout you chose by hand is asked for also when the look at the folder failed', { skip, timeout: 120_000 }, async () => {
  git.answers();
  const { page, sent } = await device();
  await openNew(page);
  // Shared, and its own again: chosen now.
  for (const now of ['Own', 'Shared']) await form(page).getByRole('button', { name: `Worktree ${now}` }).click();
  await page.route('**/api/dir?*', (r) => r.abort());
  const other = git.repo(join(ah.dir, 'files', 'lamp-colors'));
  await form(page).locator('.ns-where > .popover-wrap:nth-child(1) > button').click();
  await form(page).getByLabel('Folder', { exact: true }).fill(other);
  await page.keyboard.press('Escape');
  await form(page).getByText('This folder couldn’t be looked at just now').waitFor();
  await form(page).getByRole('button', { name: /^Start/ }).click();
  await until(() => sent.length === 1, 10_000, 'asked for');
  assert.deepEqual([sent[0].cwd, sent[0].worktree], [other, true]);
  await page.context().close();
});

test('where sessions start in the folder itself, the switch says so, and your own word is sent', { skip, timeout: 120_000 }, async () => {
  git.answers();
  const off = await withHost('desk', () => startAh({ auth: { mode: 'off' }, checkouts: { autoIsolate: false }, presets: [{ id: 'claude', name: 'Claude Code', command: echoAgent(scratch, 'claude') }] }));
  const { page, sent } = await device();
  try {
    await page.addInitScript((at) => localStorage.setItem('ah.lastCwd.desk', at), git.repo(join(off.dir, 'files', 'harbor-map')));
    await openNew(page, off);
    await form(page).getByRole('button', { name: /^Worktree Shared/ }).waitFor();
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'git-shared-computer-light.png') });
    await form(page).getByRole('button', { name: /^Worktree Shared/ }).click();
    await form(page).getByRole('button', { name: /^Worktree Own/ }).waitFor();
    await form(page).getByRole('button', { name: /^Start/ }).click();
    await until(() => sent.length === 1, 10_000, 'asked for');
    assert.equal(sent[0].worktree, true);
  } finally {
    await page.context().close();
    await off.stop();
  }
});
