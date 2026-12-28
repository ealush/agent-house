// New session's "Trust the folder automatically" (docs/spec/02-sessions.md, SES-2), on two real hosts,
// with an agent that opens on a folder-trust question (test/fixtures/move-picker.js, Codex's).
// AH_TRUST_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { http, signIn, until } from '../helpers.ts';
import { withHost } from '../fake-agents.ts';
import { startHouse, type House } from '../hosts-bed.ts';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = process.env.AH_TRUST_SHOTS;
const fixture = fileURLToPath(new URL('../fixtures/move-picker.js', import.meta.url));
const asks = { id: 'asks', name: 'Asker', command: `exec ${process.execPath} ${fixture}`, match: '^node$', trust: { pattern: 'Trust this folder\\? Codex can', accept: '^Trust and continue' } };

let house: House;
/** Your sign-in: only yours makes a project known. */
let cookie: string;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-trust-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    house = await withHost('desk', () => startHouse({ agents: [asks], auth: true }));
    cookie = await signIn(house.hub);
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  await browser?.close();
  await house?.close();
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** A device that last used the agent that asks, and what its New session sent. */
async function device(o: BrowserContextOptions = { viewport: { width: 1280, height: 860 } }) {
  const ctx = await browser.newContext(o);
  const [name, value] = cookie.split('=');
  await ctx.addCookies([{ name, value, url: `http://localhost:${house.hub.port}` }]);
  await ctx.addInitScript((at) => {
    localStorage.setItem('ah.lastCwd.desk', at);
    if (!localStorage.getItem('ah.lastPreset')) localStorage.setItem('ah.lastPreset', 'asks');
    localStorage.setItem('ah.view', 'gui');
  }, house.project);
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  const sent: Record<string, unknown>[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/windows') sent.push(r.postDataJSON());
  });
  return { page, sent };
}
const form = (page: Page) => page.locator('.new-session');
const box = (page: Page) => form(page).getByRole('checkbox', { name: 'Trust the folder automatically', exact: true });
const settled = (page: Page) => page.waitForFunction(() => document.querySelector<HTMLButtonElement>('.new-session .send-btn')?.disabled === false);
const agent = (page: Page, name: string) => form(page).getByRole('radio', { name, exact: true }).click();
async function openNew(page: Page) {
  // By way of nothing: only another fragment would leave the page, and what it holds, as it is.
  await page.goto('about:blank');
  await page.goto(`http://localhost:${house.hub.port}/#new`, { waitUntil: 'domcontentloaded' });
  await form(page).waitFor();
  await settled(page);
}
async function on(page: Page, name: string) {
  await form(page).locator('.ns-where > .popover-wrap:nth-child(2) > button').click();
  await form(page).locator('.picker').getByRole('button', { name: new RegExp(`^${name}`) }).click();
  await settled(page);
}
async function start(page: Page) {
  await form(page).getByRole('button', { name: /^Start/ }).click();
  await page.waitForFunction(() => /^#[\w-]{6,}$/.test(location.hash) && location.hash !== '#new');
  return page.evaluate(() => location.hash.slice(1));
}
/** What's on the page once its sheet has come up. */
async function picture(page: Page, name: string, viewport: { width: number; height: number }) {
  await page.setViewportSize(viewport);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: join(SHOTS!, `${name}.png`) });
}
type At = 'hub' | 'far';
const state = async (at: At) => (await http(house[at], 'GET', '/api/state', at === 'hub' ? { cookie } : {})).json();
const windowOf = async (at: At, uid: string) => (await state(at)).windows.find((w: { uid: string }) => w.uid === uid);
/** The agent's own screen, on the machine it runs on. */
const screen = async (uid: string, at: At) => {
  const w = await windowOf(at, uid);
  return w ? house[at].tmux('capture-pane', '-p', '-J', '-t', w.id) : '';
};
const trusted = (uid: string, at: At) => until(async () => (await screen(uid, at)).includes('TRUSTED'), 20_000, 'trusted by itself');
/** The question stands, and a while later still does. */
async function stillAsks(uid: string, at: At) {
  await until(async () => (await windowOf(at, uid))?.ask?.gate?.kind === 'trust', 20_000, 'asking');
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal((await windowOf(at, uid))?.ask?.gate?.kind, 'trust', 'nobody answered it');
  assert.doesNotMatch(await screen(uid, at), /TRUSTED/);
}

test('New session leaves a new project’s question to you once, then trusts it by itself unless you turn that off, which is remembered for that agent', { skip, timeout: 120_000 }, async () => {
  const { page, sent } = await device();
  await openNew(page);
  assert.equal(await box(page).isChecked(), true, 'on by default');
  assert.equal(await form(page).locator('label', { hasText: 'Trust the folder automatically' }).getAttribute('title'), 'When Asker asks whether to trust this folder, ah says yes for you in a project you’ve trusted before, and to its Space’s folder once you have. In a new one, you’re asked once.');
  await form(page).getByText('A new project asks you once.', { exact: true }).waitFor();
  if (SHOTS) for (const [kind, viewport] of [['desktop', { width: 1280, height: 860 }], ['phone', { width: 390, height: 844 }]] as const) {
    await picture(page, kind, viewport);
  }
  await page.setViewportSize({ width: 1280, height: 860 });
  // A project this machine has never seen: the question is yours, on its card, and asked once.
  await stillAsks(await start(page), 'hub');
  assert.equal(sent.at(-1)!.trust, true);
  const accept = page.getByRole('button', { name: /Trust and continue/ });
  await accept.waitFor();
  if (SHOTS) for (const [kind, viewport] of [['asks-desktop', { width: 1280, height: 860 }], ['asks-phone', { width: 390, height: 844 }]] as const) {
    await picture(page, kind, viewport);
  }
  await page.setViewportSize({ width: 1280, height: 860 });
  // An answer that has just moved under the pointer isn't pressed (web/ask.tsx).
  if (SHOTS) await page.waitForTimeout(1200);
  const asked = await page.evaluate(() => location.hash.slice(1));
  await accept.click();
  await trusted(asked, 'hub');

  await openNew(page);
  await trusted(await start(page), 'hub');
  assert.equal(sent.at(-1)!.trust, true);
  assert.doesNotMatch((await page.evaluate(() => localStorage.getItem('ah.launch.asks'))) ?? '', /trust/, 'stored only when it is off');

  await openNew(page);
  // Its words are its target too.
  await form(page).getByText('Trust the folder automatically', { exact: true }).click();
  assert.equal(await box(page).isChecked(), false);
  // Off before anything was started with it: it's off after a reload.
  await openNew(page);
  assert.equal(await box(page).isChecked(), false, 'remembered');
  const uid = await start(page);
  await stillAsks(uid, 'hub');
  assert.equal('trust' in sent.at(-1)!, false, 'nothing is sent when it is off');
  await openNew(page);
  assert.equal(await box(page).isChecked(), false, 'remembered after a start');
  await box(page).check();
  await openNew(page);
  assert.equal(await box(page).isChecked(), true);
  assert.doesNotMatch((await page.evaluate(() => localStorage.getItem('ah.launch.asks'))) ?? '', /trust/, 'on again leaves nothing behind');
  await page.context().close();
});

test('only an agent that asks has the checkbox: not a shell, nor one whose machine’s own never asks', { skip, timeout: 60_000 }, async () => {
  const { page, sent } = await device();
  // The far machine's Asker is one that doesn't ask.
  const said = async () => {
    const s = await state('hub');
    for (const h of s.executionHosts) if (h.kind !== 'local') for (const p of h.presets ?? []) delete p.trust;
    return s;
  };
  await page.route('**/api/state', async (r) => r.fulfill({ json: await said() }));
  // One whole state, then the stream ends: the page asks again by itself.
  await overHttp(page);
  await page.route('**/api/events*', async (r) => r.fulfill({ contentType: 'text/event-stream', body: `retry: 500\nevent: state\ndata: ${JSON.stringify(await said())}\n\n` }));
  await openNew(page);
  await on(page, 'desk');
  await box(page).waitFor();
  await agent(page, 'Shell');
  assert.equal(await box(page).count(), 0, 'a shell');
  await agent(page, 'Claude Code');
  assert.equal(await box(page).count(), 0, 'an agent that never asks');
  await agent(page, 'Asker');
  await box(page).waitFor();
  await on(page, 'far');
  assert.equal(await box(page).count(), 0, 'the machine picked counts');
  await start(page);
  assert.equal('trust' in sent.at(-1)!, false);
  await page.context().close();
});

test('on another machine it is that machine’s own: what you trusted here asks there, once', { skip, timeout: 90_000 }, async () => {
  const { page, sent } = await device();
  await openNew(page);
  await on(page, 'far');
  assert.equal(await box(page).isChecked(), true);
  const uid = await start(page);
  assert.deepEqual([sent.at(-1)!.trust, (sent.at(-1)!.placement as { hostId: string }).hostId], [true, house.farId]);
  await stillAsks(uid, 'far');
  await page.getByRole('button', { name: /Trust and continue/ }).click();
  await trusted(uid, 'far');
  await openNew(page);
  await on(page, 'far');
  await trusted(await start(page), 'far');
  await page.context().close();
});

test('another copy at the path of a project you trusted asks, and says that’s why', { skip, timeout: 90_000 }, async () => {
  const { page } = await device();
  await openNew(page);
  // The earlier tests' yes, or this one's own when it runs alone.
  const first = await start(page);
  await until(async () => (await screen(first, 'hub')).includes('TRUSTED') || (await windowOf('hub', first))?.ask?.gate?.kind === 'trust', 20_000, 'known, or asking');
  if (!(await screen(first, 'hub')).includes('TRUSTED')) await page.getByRole('button', { name: /Trust and continue/ }).click();
  await trusted(first, 'hub');
  assert.equal(await page.getByText('You trusted a project at this path before.').count(), 0);
  // The same files in a git folder of its own: a copy put there in its place.
  const git = join(house.project, '.git');
  renameSync(git, `${git}-first`);
  cpSync(`${git}-first`, git, { recursive: true });
  try {
    await openNew(page);
    const uid = await start(page);
    await stillAsks(uid, 'hub');
    await page.getByText('You trusted a project at this path before. This is another copy of it.', { exact: true }).waitFor();
    if (SHOTS) for (const [kind, viewport] of [['another-desktop', { width: 1280, height: 860 }], ['another-phone', { width: 390, height: 844 }]] as const) await picture(page, kind, viewport);
  } finally {
    rmSync(git, { recursive: true, force: true });
    renameSync(`${git}-first`, git);
  }
  await page.context().close();
});
