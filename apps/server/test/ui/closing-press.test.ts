// The press that closes a menu does nothing else (web/closingPress.ts): real page → disposable host → an
// agent that asks one permission after another and writes down every key it gets. A menu is open, and the
// press lands on that request's Yes, a file, another agent, a layer's button: with a mouse, a finger, a pen.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type Locator, type Page } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { chrome, reviewHost } from './reviewHost.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
const AGENT = `#!/bin/bash
n=1
[ "$1" = quiet ] && { printf '\\033[2J\\033[H> \\n'; exec cat; }
while true; do
  printf '\\033[2J\\033[H Bash command\\n\\n   rm -rf build-%s\\n   Remove a build folder\\n\\n Do you want to proceed?\\n ❯ 1. Yes\\n   2. No\\n' $n
  IFS= read -rsn1 key
  printf '%s:%s\\n' $n "$key" >> "$1"
  n=$((n+1))
done
`;

let ah: Ah;
let browser: Browser;
let scratch: string;
let repo: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-closing-'));
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(ROOT, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  const bin = join(scratch, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), AGENT);
  chmodSync(join(bin, 'claude'), 0o755);
  repo = join(scratch, 'orbit');
  mkdirSync(repo);
  for (let i = 0; i < 40; i++) writeFileSync(join(repo, `file-${String(i).padStart(2, '0')}.txt`), 'x\n');
  const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  git('branch', 'atlas');
  const saved = { dist: process.env.AH_DIST, path: process.env.PATH };
  process.env.AH_DIST = dist;
  process.env.PATH = `${bin}:${process.env.PATH}`;
  try {
    ah = await startAh({ auth: { mode: 'off' }, files: { roots: [scratch] } });
  } finally {
    process.env.PATH = saved.path;
    if (saved.dist === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved.dist;
  }
  ah.tmux('new-session', '-d', '-s', 'it', '-n', 'zz-idle');
  browser = await chromium.launch({ executablePath: chrome });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

type Hand = 'mouse' | 'finger' | 'pen';

/** A press at a point, as this pointer makes one. */
async function press(page: Page, hand: Hand, x: number, y: number) {
  if (hand === 'finger') return page.touchscreen.tap(x, y);
  if (hand === 'mouse') return page.mouse.click(x, y);
  const cdp = await page.context().newCDPSession(page);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'] as const)
    await cdp.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen' });
  await cdp.detach();
}
const middle = async (what: Locator) => {
  const b = (await what.boundingBox())!;
  return [b.x + b.width / 2, b.y + b.height / 2] as const;
};
/** What a press at the middle of it would reach is it, not the menu over it. */
const uncovered = async (what: Locator) => {
  const [x, y] = await middle(what);
  assert.equal(await what.evaluate((el, p) => el.contains(document.elementFromPoint(p[0], p[1])), [x, y]), true, 'the menu leaves it uncovered');
  return [x, y] as const;
};

/** A session whose agent asks, in the repository, with its request standing. */
async function asking(name: string, phone = false) {
  const log = join(scratch, `${name}.log`);
  writeFileSync(log, '');
  ah.tmux('new-window', '-t', 'it', '-n', name, '-c', repo, `claude ${log}`);
  const row = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { name: string }) => w.name === name);
  await until(async () => !!(await row())?.askId, 20_000, 'its first prompt');
  const page = await (await browser.newContext(phone ? { ...devices['iPhone 15 Pro'] } : { viewport: { width: 1440, height: 900 }, hasTouch: true })).newPage();
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await page.goto(`http://localhost:${ah.port}/#${(await row()).uid}`, { waitUntil: 'domcontentloaded' });
  const yes = page.locator('.approval button:visible, .ask-banner button:visible').filter({ hasText: /^\s*(1\s*)?Yes\s*$/ }).first();
  await yes.waitFor({ timeout: 20_000 });
  await page.waitForTimeout(700);
  return { page, yes, answers: () => readFileSync(log, 'utf8').split('\n').filter(Boolean) };
}

for (const hand of ['mouse', 'finger', 'pen'] as const)
  test(`the branch picker, ${hand}: a press on a request's Yes closes the picker and answers nothing; the next one answers`, { skip, timeout: 60_000 }, async () => {
    const { page, yes, answers } = await asking(`zz-branch-${hand}`);
    const pill = page.getByRole('button', { name: /^Switch branch/ });
    const menu = page.locator('.popover');
    for (let i = 0; i < 2; i++) {
      await press(page, hand, ...(await middle(pill)));
      await menu.waitFor({ timeout: 5000 });
      await press(page, hand, ...(await uncovered(yes)));
      await until(async () => (await menu.count()) === 0, 3000, 'it closed');
      await page.waitForTimeout(900);
      assert.deepEqual(answers(), [], 'and that’s all it did');
    }
    // Its own button still closes it, and doesn't open it again.
    await press(page, hand, ...(await middle(pill)));
    await menu.waitFor({ timeout: 5000 });
    await press(page, hand, ...(await middle(pill)));
    await page.waitForTimeout(400);
    assert.equal(await menu.count(), 0);
    // With nothing open the first press answers.
    await press(page, hand, ...(await middle(yes)));
    await until(() => answers().length === 1, 5000, 'the press after it answers');
    await page.context().close();
  });

test('the + menu, on a phone: a tap on what is under it only closes it', { skip, timeout: 60_000 }, async () => {
  ah.tmux('new-window', '-t', 'it', '-n', 'zz-plus', '-c', repo, 'claude quiet');
  const w = await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.find((x: { name: string }) => x.name === 'zz-plus'), 10_000, 'the session');
  const page = await (await browser.newContext({ ...devices['iPhone 15 Pro'] })).newPage();
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await page.goto(`http://localhost:${ah.port}/#${w.uid}`, { waitUntil: 'domcontentloaded' });
  const add = page.locator('.composer-add');
  await add.waitFor({ timeout: 20_000 });
  await add.tap();
  const menu = page.locator('.popover');
  await menu.waitFor({ timeout: 5000 });
  const more = page.locator('.session-head').getByRole('button', { name: 'More', exact: true });
  await press(page, 'finger', ...(await uncovered(more)));
  await until(async () => (await menu.count()) === 0, 3000, 'it closed');
  await page.waitForTimeout(800);
  assert.equal(await more.getAttribute('aria-expanded'), 'false', 'and opened nothing');
  await press(page, 'finger', ...(await middle(more)));
  await until(async () => (await more.getAttribute('aria-expanded')) === 'true', 3000, 'the next tap does');
  await page.context().close();
});

test('New session: closing the folder picker on another agent doesn’t choose that agent', { skip, timeout: 60_000 }, async () => {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, hasTouch: true })).newPage();
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'domcontentloaded' });
  await page.locator('.sidebar').getByRole('button', { name: /^New session/i }).first().click();
  const place = page.locator('.ns-place').first();
  await place.waitFor({ timeout: 20_000 });
  const tiles = page.locator('.ns-tile');
  const chosen = () => page.locator('.ns-tile[aria-checked=true]').allTextContents();
  const was = await chosen();
  for (const hand of ['mouse', 'finger', 'pen'] as const) {
    await place.click();
    const menu = page.locator('.popover');
    await menu.waitFor({ timeout: 5000 });
    const other = page.locator('.ns-tile[aria-checked=false]').first();
    assert.ok((await tiles.count()) > 1);
    await press(page, hand, ...(await uncovered(other)));
    await until(async () => (await menu.count()) === 0, 3000, 'it closed');
    await page.waitForTimeout(400);
    assert.deepEqual(await chosen(), was, hand);
  }
  await page.context().close();
});

test('Files: closing Go to… on a file opens nothing, and a finger that scrolls the files still scrolls them', { skip, timeout: 60_000 }, async () => {
  const { page } = await asking('zz-files');
  const files = page.locator('.fs-row .fs-name');
  const go = page.locator('button[title="Go to…"]');
  await page.evaluate(() => localStorage.setItem('ah.panel', 'files'));
  await page.reload();
  await go.waitFor({ timeout: 10_000 });
  await files.nth(5).waitFor({ timeout: 10_000 });
  const menu = page.locator('.popover');
  await go.click();
  await menu.waitFor();
  await press(page, 'mouse', ...(await uncovered(files.nth(8))));
  await until(async () => (await menu.count()) === 0, 3000, 'it closed');
  await page.waitForTimeout(400);
  assert.equal(await go.isVisible(), true, 'still the list of files');
  // A finger dragged from outside closes it as it goes down, and the list moves with it.
  await go.click();
  await menu.waitFor();
  const [x, y] = await middle(files.nth(9));
  const top = () => files.first().evaluate((el) => { for (let p = el.parentElement; p; p = p.parentElement) if (p.scrollHeight > p.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(p).overflowY)) return p.scrollTop; return -1; });
  assert.equal(await top(), 0);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
  for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - i * 15, id: 1 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  assert.equal(await menu.count(), 0, 'closed');
  await until(async () => (await top()) > 40, 3000, 'scrolled');
  // Nothing is left over: the next press is a press.
  await files.nth(12).click();
  await go.waitFor({ state: 'hidden', timeout: 5000 });
  await page.context().close();
});

test('Review: closing a layer’s menu on another layer stays on this one; Escape and the keys are as they were', { skip, timeout: 120_000 }, async () => {
  const host = await reviewHost();
  try {
    const { ctx, page } = await host.open({ viewport: { width: 1280, height: 900 }, hasTouch: true }, `review/${host.stackId}/2`);
    await page.locator('header.layer-head h2', { hasText: 'Add c' }).waitFor({ timeout: 20_000 });
    const layer = page.locator('button[title="Layer"]').first();
    const menu = page.locator('.popover');
    const url = page.url();
    const other = page.locator('.rail-row', { hasText: 'Add b' });
    for (const hand of ['mouse', 'finger', 'pen'] as const) {
      await layer.click();
      await menu.waitFor();
      await press(page, hand, ...(await uncovered(other)));
      await until(async () => (await menu.count()) === 0, 3000, 'it closed');
      await page.waitForTimeout(400);
      assert.equal(page.url(), url, hand);
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('title')), 'Layer', 'the keyboard is back on its button');
    }
    await page.keyboard.press('Enter');
    await menu.waitFor();
    await page.keyboard.press('Escape');
    await until(async () => (await menu.count()) === 0, 3000, 'Escape closes it');
    await press(page, 'mouse', ...(await middle(other)));
    await until(() => page.url() !== url, 5000, 'the next press goes there');
    await ctx.close();
  } finally {
    await host.stop();
  }
});
