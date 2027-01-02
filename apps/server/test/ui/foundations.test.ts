// The web's design-system foundations in the real page (web parity, stack 3): what a finger,
// a keyboard and a screen reader get from the shared pieces (gesture.ts, motion.ts, and the
// components built on them), on a phone and a desktop viewport.
//
// Real page → disposable host (tmux shells only, no agent) → Chromium. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright-core';
import palettes from '../../../../packages/design/palettes.json' with { type: 'json' };
import { DEFAULT_PRESETS } from '../../server/config.ts';
import { ASKS } from './asks.ts';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { openLevel } from './menus.ts';
import { withoutWorker } from './withoutWorker.ts';
import { stood } from './stood.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';

// The agents this host has, and no others, whatever this machine has: thirteen, three rows on a phone.
// With a fourth row (every agent ah knows) the page is too short for all of it, and scrolls.
const PRESETS = DEFAULT_PRESETS.filter((p) => !['goose', 'droid', 'vibe'].includes(p.id));
const AGENTS = PRESETS.flatMap((p) => p.command.split(' ')[0] || []);

// A stand-in agent: named `claude` so ah detects it, drawing Claude's permission prompt.
const FAKE_CLAUDE = `#!/bin/bash
sleep "\${FAKE_DELAY:-0}"
${ASKS}draw() { printf '\\033[2J\\033[H'; edge; printf ' Bash command\\n\\n   rm -rf build\\n   Remove the build folder\\n\\n Do you want to proceed?\\n ❯ 1. Yes\\n   2. No\\n'; }
ask
printf '\\033[2J\\033[Hanswered\\n'
sleep 600
`;

let ah: Ah;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-fdn-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  const bin = join(scratch, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), FAKE_CLAUDE);
  chmodSync(join(bin, 'claude'), 0o755);
  // New session only offers them here.
  for (const name of AGENTS.filter((name) => name !== 'claude')) {
    writeFileSync(join(bin, name), '#!/bin/sh\nexit 1\n');
    chmodSync(join(bin, name), 0o755);
  }
  // Never the real GitHub from a test.
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(bin, 'gh'), 0o755);
  const saved = { dist: process.env.AH_DIST, path: process.env.PATH };
  process.env.AH_DIST = dist;
  process.env.PATH = `${bin}:${process.env.PATH}`;
  try {
    ah = await startAh({ auth: { mode: 'off' }, presets: PRESETS });
  } finally {
    process.env.PATH = saved.path;
    if (saved.dist === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved.dist;
  }
  ah.tmux('new-session', '-d', '-s', 'fdn', '-n', 'alpha');
  ah.tmux('new-window', '-t', 'fdn', '-n', 'bravo');
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** A page that records every script and console error, to be asserted empty. */
async function open(ctx: BrowserContext, hash = ''): Promise<{ page: Page; errors: string[] }> {
  const page = await ctx.newPage();
  // Every session's row, the quiet ones too (closed by default beside a sidebar: inbox-attention.test.ts).
  await page.addInitScript(() => localStorage.setItem('ah.inbox.quiet', 'open'));
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  await page.goto(`http://localhost:${ah.port}/${hash}`, { waitUntil: 'networkidle' });
  return { page, errors };
}

const phone = () => browser.newContext({ ...devices['iPhone 15 Pro'] });

/**
 * A finger along `path`, a frame apart unless a point says how long it took to get there
 * (`ms`): real touches through CDP, at real speed, each stamped with the time it says, so
 * what reads the finger's speed (from the events' own timeStamp) sees exactly that speed,
 * however busy the machine running the test is.
 */
async function finger(page: Page, cdp: CDPSession, path: Array<{ x: number; y: number; ms?: number }>) {
  const at = (p: { x: number; y: number }) => [{ x: p.x, y: p.y, id: 1 }];
  let t = await page.evaluate(() => (performance.timeOrigin + performance.now()) / 1000);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(path[0]), timestamp: t });
  for (const p of path.slice(1)) {
    await page.waitForTimeout(p.ms ?? 16);
    t += (p.ms ?? 16) / 1000;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(p), timestamp: t });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [], timestamp: t + 0.008 });
}

/** `n` points from `a` to `b`, each `ms` after the last. */
const line = (a: { x: number; y: number }, b: { x: number; y: number }, n: number, ms = 16) =>
  Array.from({ length: n }, (_, i) => ({ x: a.x + ((b.x - a.x) * (i + 1)) / n, y: a.y + ((b.y - a.y) * (i + 1)) / n, ms }));

/** Wait out every animation on the page that ends (a settle, a sheet's rise; not a spinner, not one scroll drives). */
const still = (page: Page) =>
  page.waitForFunction(
    () => !document.getAnimations().some((a) => a.playState === 'running' && a.timeline === document.timeline && Number(a.effect?.getComputedTiming().endTime) !== Infinity),
    null,
    { timeout: 5000 },
  );

/** Wait till the inbox's rows have stood in the same order and place for a second. */
const settled = (page: Page) =>
  page.waitForFunction(() => {
    const w = window as unknown as { stood?: { at: number; as: string } };
    const as = [...document.querySelectorAll('.swipe')].map((el) => `${el.textContent}@${Math.round(el.getBoundingClientRect().top)}`).join('|');
    if (w.stood?.as !== as) w.stood = { at: performance.now(), as };
    return performance.now() - w.stood.at > 1000;
  }, null, { timeout: 20_000 });

test('phone: a row that changes place in the list while a finger swipes it stays with the finger', { skip, timeout: 60_000 }, async () => {
  const ctx = await phone();
  const { page, errors } = await open(ctx);
  const row = page.locator('.swipe', { hasText: 'alpha' }).first();
  await row.waitFor();
  await settled(page);
  const cdp = await ctx.newCDPSession(page);
  const box = (await row.boundingBox())!;
  const from = { x: box.x + box.width - 40, y: box.y + box.height / 2 };
  const shown = () => row.evaluate((el) => Math.round(-new DOMMatrix(getComputedStyle(el.querySelector('.swipe-front')!).transform).m41));
  const width = await row.evaluate((el) => el.querySelectorAll('.swipe-act').length * 76);
  // As the list does it when another session is the newer one: the row's own element goes elsewhere.
  await row.evaluate((el) => {
    addEventListener('pointermove', () => {
      const entry = el.closest('li')!;
      const other = entry.nextElementSibling ?? entry.previousElementSibling!;
      if (other === entry.nextElementSibling) other.after(entry);
      else other.before(entry);
    }, { once: true, capture: true });
  });
  await finger(page, cdp, [from, ...line(from, { x: from.x - 50, y: from.y }, 3)]);
  await still(page);
  assert.equal(await shown(), width, 'the flick opens it all the way');
  assert.equal(await page.locator('.swipe.open').count(), 1, 'and no other');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("phone: a quick flick opens a row's actions, and a flick back shuts them, wherever it's let go", { skip, timeout: 60_000 }, async () => {
  const ctx = await phone();
  const { page, errors } = await open(ctx);
  const row = page.locator('.swipe', { hasText: 'alpha' }).first();
  await row.waitFor();
  const cdp = await ctx.newCDPSession(page);
  // A host just started names its sessions as it goes, and its rows change places: this row once they stand.
  await settled(page);
  const box = (await row.boundingBox())!;
  const y = box.y + box.height / 2;
  const from = { x: box.x + box.width - 40, y };

  // A short flick: well short of half the actions, but thrown.
  await finger(page, cdp, [from, ...line(from, { x: from.x - 50, y }, 3)]);
  await still(page);
  assert.equal(await row.evaluate((el) => el.classList.contains('open')), true, 'a flick opens the actions');

  // Shut it, then drag it open slowly past half, and flick back a little.
  await page.locator('.page-head').tap();
  await page.waitForFunction((el) => !el.classList.contains('open'), await row.elementHandle());
  await still(page);
  const slow = line(from, { x: from.x - 130, y }, 13, 40);
  const back = line(slow.at(-1)!, { x: from.x - 95, y }, 3);
  await finger(page, cdp, [from, ...slow, ...back]);
  await still(page);
  assert.equal(await row.evaluate((el) => el.classList.contains('open')), false, 'flicked back past half: it shuts');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a sheet dragged down past a quarter and flicked back up stays up; a flick down from near the top puts it away', { skip, timeout: 60_000 }, async () => {
  const ctx = await phone();
  const { page, errors } = await open(ctx);
  const cdp = await ctx.newCDPSession(page);
  await page.locator('.tabbar').getByRole('button', { name: 'More' }).tap();
  await page.getByRole('menu', { name: 'More' }).getByRole('menuitem', { name: /^Commands/ }).tap();
  const sheet = page.locator('dialog.palette-tree');
  const bar = sheet.locator('.sheet-bar');
  await bar.waitFor();
  await still(page);
  const b = (await bar.boundingBox())!;
  const top = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  const height = (await sheet.boundingBox())!.height;

  // Slowly down a third of the way, then a flick back up.
  const down = line(top, { x: top.x, y: top.y + height / 3 }, 12, 40);
  await finger(page, cdp, [top, ...down, ...line(down.at(-1)!, { x: top.x, y: top.y + height / 3 - 40 }, 3)]);
  await still(page);
  assert.equal(await sheet.isVisible(), true, 'flicked back up: it stays');
  assert.equal(await sheet.evaluate((el) => (el as HTMLElement).style.transform), '', 'and settles all the way back');

  // A short flick down, not far at all: it goes.
  await finger(page, cdp, [top, ...line(top, { x: top.x, y: top.y + 60 }, 3)]);
  await sheet.waitFor({ state: 'detached', timeout: 5000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

/** Every vibrate() the page asks for, from the start: the pattern of each haptic it gives. */
async function feel(ctx: BrowserContext) {
  await ctx.addInitScript(() => {
    const w = window as unknown as { felt: unknown[] };
    w.felt = [];
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: (p: unknown) => (w.felt.push(p), true) });
  });
  return (page: Page) => page.evaluate(() => (window as unknown as { felt: unknown[] }).felt);
}

/** A stand-in Claude asking for permission (`delay` s after it starts), in a window of its own; resolves to its session's uid. */
async function asking(name: string, delay = 0) {
  ah.tmux('new-window', '-t', 'fdn', '-n', name, '-e', `FAKE_DELAY=${delay}`, 'claude');
  const w = await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.find((x: { name: string; status: string }) => x.name === name && x.status === 'waiting'), 20_000, `${name} waiting`);
  return w.uid as string;
}

test("phone: each haptic is the app's kind: a held row lifts (rigid), a full swipe's point ticks (threshold), a choice picks (selection)", { skip, timeout: 90_000 }, async () => {
  const ctx = await phone();
  const felt = await feel(ctx);
  const { page, errors } = await open(ctx);
  const cdp = await ctx.newCDPSession(page);
  const row = page.locator('.swipe', { hasText: 'bravo' }).first();
  await row.waitFor();
  const box = (await row.boundingBox())!;
  const y = box.y + box.height / 2;
  const from = { x: box.x + box.width - 30, y };

  // Slowly past the full swipe's point and back short of it: a tick each way, nothing run.
  const out = line(from, { x: box.x + 40, y }, 16, 30);
  await finger(page, cdp, [from, ...out, ...line(out.at(-1)!, { x: from.x - 100, y }, 10, 30)]);
  await still(page);
  assert.deepEqual(await felt(page), [14, 14], 'a threshold tick each way past the point');

  // Held: the row lifts into its menu.
  await page.locator('.page-head').tap();
  await still(page);
  const mid = { x: box.x + box.width / 2, y };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...mid, id: 1 }] });
  await page.locator('.press-menu').waitFor();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  assert.deepEqual((await felt(page)).slice(2), [12], 'the lift is rigid');
  await page.keyboard.press('Escape');
  await page.locator('.press-menu').waitFor({ state: 'detached' });

  // A permission prompt's choice, from its card in the inbox.
  await asking('ask-haptic');
  const card = page.locator('.ask-options').first();
  await card.waitFor({ timeout: 20_000 });
  // Its turning to needs-you, seen from the Inbox, may also be a nudge, felt as a warning as the app's is
  // (the same state change that draws the card); nothing else comes between the lift and the pick.
  await still(page);
  const before = await felt(page);
  assert.ok([0, 1].includes(before.length - 3) && before.slice(3).every((p) => JSON.stringify(p) === '[12,60,12]'), `only a nudge's warning before the pick: ${JSON.stringify(before.slice(3))}`);
  const yes = card.getByRole('button', { name: /Yes/ });
  // Brought into sight first: the browser's helper scrolls and presses in the same moment, which no finger does.
  await yes.scrollIntoViewIfNeeded();
  await stood(yes);
  await yes.tap();
  assert.deepEqual((await felt(page)).slice(before.length), [6], 'a choice picked is a selection');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: another session needing you is said aloud, through a region that was already there', { skip, timeout: 90_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  await page.locator('.side-session', { hasText: 'alpha' }).first().waitFor();
  await page.evaluate(() => {
    const w = window as unknown as { said: string[]; born: string[] };
    w.said = [];
    w.born = [];
    const live = '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"]';
    new MutationObserver((records) => {
      for (const r of records) {
        for (const n of r.addedNodes) if (n instanceof HTMLElement && n.matches(live) && n.textContent?.trim()) w.born.push(n.textContent.trim());
        const region = (r.target instanceof Element ? r.target : r.target.parentElement)?.closest(live);
        const words = region?.textContent?.trim();
        if (region && words && !(r.type === 'childList' && [...r.addedNodes].includes(region))) w.said.push(words);
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  // Seen working first, then asking: what changed is said, not what a page opened on.
  await asking('ask-spoken', 4);
  await page.waitForFunction(() => (window as unknown as { said: string[] }).said.some((t) => /needs you$/.test(t)), null, { timeout: 15_000 });
  const said = await page.evaluate(() => (window as unknown as { said: string[] }).said.filter((t) => /needs you$/.test(t)));
  assert.equal(said.length, 1, `said once: ${said.join(' | ')}`);
  assert.deepEqual(await page.evaluate(() => (window as unknown as { born: string[] }).born), []);
  assert.deepEqual(errors, []);
  await ctx.close();
});

/** The session's uid for a tmux window name. */
const uidOf = (name: string) => until(async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { name: string }) => w.name === name)?.uid as string | undefined, 15_000, `${name} listed`) as Promise<string>;

test("desktop: a failure is an error toast, not a dialog in your way: it's said at once, stays to be read, and × puts it away", { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx, `#${await uidOf('alpha')}`);
  await page.route('**/api/sessions/*/pin', (route) => route.abort('failed'));
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: /^Pin/ }).click();
  const failed = page.locator('.toast.error');
  await failed.waitFor();
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('dialog[open]')].some((d) => d.matches(':modal'))), false, 'no modal dialog');
  assert.match(await failed.innerText(), /Couldn't do that/);
  // Said assertively, through the alert region that was already there.
  await page.waitForFunction(() => /Couldn't do that/.test(document.querySelector('[data-announce="alert"]')?.textContent ?? ''));
  // Longer than a confirmation would stay.
  await page.waitForTimeout(5000);
  assert.equal(await failed.count(), 1, 'still there after 5 s');
  // × has the app's press, from the keyboard as from a finger: held while Space is.
  const x = failed.getByRole('button', { name: 'Dismiss' });
  await x.focus();
  await page.keyboard.down(' ');
  assert.equal(await x.getAttribute('data-pressed'), '', 'held while Space is down');
  await page.keyboard.up(' ');
  await failed.waitFor({ state: 'detached' });
  assert.deepEqual(errors.filter((e) => !e.includes('net::ERR_FAILED')), []);
  await ctx.close();
});

test('desktop: toasts stack four at most, wait while the pointer is on them, and swipe away', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  await page.locator('.side-session', { hasText: 'alpha' }).first().waitFor();
  const say = (text: string) => page.evaluate((t) => window.dispatchEvent(new CustomEvent('ah:toast', { detail: t })), text);
  for (const n of [1, 2, 3, 4, 5]) await say(`Toast number ${n}`);
  const toasts = page.locator('.toast-stack .toast');
  await page.locator('.toast', { hasText: 'Toast number 5' }).waitFor();
  assert.deepEqual(await toasts.allInnerTexts(), ['Toast number 2', 'Toast number 3', 'Toast number 4', 'Toast number 5']);

  // Small, in the window's bottom corner.
  const stack = (await page.locator('.toast-stack').boundingBox())!;
  assert.equal(stack.width, 320);
  assert.equal(Math.round(stack.x + stack.width), 1424);
  assert.equal(Math.round(stack.y + stack.height), 884);

  // The pointer on them: none goes, however long it rests there.
  await page.locator('.toast', { hasText: 'Toast number 5' }).hover();
  await page.waitForTimeout(3500);
  assert.equal(await toasts.count(), 4, 'held while the pointer is on them');
  // Swiped sideways, one goes at once.
  const t = (await page.locator('.toast', { hasText: 'Toast number 3' }).boundingBox())!;
  await page.mouse.move(t.x + 20, t.y + t.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(t.x + 20 + i * 40, t.y + t.height / 2);
  await page.mouse.up();
  await page.locator('.toast', { hasText: 'Toast number 3' }).waitFor({ state: 'detached', timeout: 2000 });
  // Away from them, the rest go in their time.
  await page.mouse.move(10, 890);
  await page.locator('.toast-stack:not([data-paused])').waitFor({ timeout: 2000 });
  await toasts.first().waitFor({ state: 'detached', timeout: 10_000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});


test("desktop: the session's ··· menu is a menu: arrows, typeahead, Escape back to its button, and it stays open when the pointer leaves", { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx, `#${await uidOf('alpha')}`);
  const more = page.getByRole('button', { name: 'More', exact: true });
  await more.click();
  const menu = page.getByRole('menu', { name: 'More' });
  await menu.waitFor();
  // Items a screen reader hears as a menu's, the first one current.
  const items = menu.getByRole('menuitem');
  assert.ok((await items.count()) >= 5, 'menu items');
  await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'menuitem');
  assert.match(await page.evaluate(() => document.activeElement!.textContent!), /^Rename/);
  await page.keyboard.press('ArrowDown');
  assert.doesNotMatch(await page.evaluate(() => document.activeElement!.textContent!), /^Rename/, 'arrows move');
  // Typeahead: typing a name goes to it.
  await page.keyboard.type('Term');
  assert.match(await page.evaluate(() => document.activeElement!.textContent!), /^Terminate session/);
  // The pointer wandering off it closes nothing.
  const box = (await menu.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 20);
  await page.mouse.move(box.x - 200, box.y + box.height + 100, { steps: 5 });
  await page.waitForTimeout(300);
  assert.equal(await menu.isVisible(), true, 'still open with the pointer away');
  // Escape: closed, and focus is back on its button.
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'More', null, { timeout: 5000 });
  // Its items still act: Terminal's panel from the menu.
  await more.click();
  await openLevel(page, 'More');
  await page.getByRole('menuitem', { name: 'Scrollback as text' }).click();
  await menu.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("phone: the session's ··· menu is an action sheet of menu items near the thumb", { skip, timeout: 60_000 }, async () => {
  const ctx = await phone();
  const { page, errors } = await open(ctx, `#${await uidOf('alpha')}`);
  await page.getByRole('button', { name: 'More', exact: true }).tap();
  const sheet = page.locator('.action-sheet');
  await sheet.getByRole('menu', { name: 'More' }).waitFor();
  await sheet.getByRole('menuitem', { name: 'Rename' }).waitFor();
  const r = (await sheet.boundingBox())!;
  const tall = await page.evaluate(() => innerHeight);
  assert.ok(r.y + r.height > tall - 120, `at the bottom, near the thumb (${r.y + r.height} of ${tall})`);
  await sheet.getByRole('button', { name: 'Cancel' }).tap();
  await sheet.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: with React Aria's chunk out of reach, the ··· menu still opens as a plain menu, and React Aria takes over once it's back", { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  // A deploy took the chunk away within main.tsx's no-second-reload window: no reload saves it.
  await ctx.addInitScript(() => sessionStorage.setItem('ah.chunkReload', String(Date.now())));
  const blocked = (route: import('playwright-core').Route) => route.abort('internetdisconnected');
  await ctx.route('**/assets/AhMenuView-*.js', blocked);
  const { page, errors } = await open(ctx, `#${await uidOf('alpha')}`);
  const more = page.getByRole('button', { name: 'More', exact: true });
  await more.click();
  const menu = page.getByRole('menu', { name: 'More' });
  await menu.waitFor();
  assert.equal(await menu.locator('[data-rac]').count(), 0, 'the plain menu, not React Aria');
  await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'menuitem');
  assert.match(await page.evaluate(() => document.activeElement!.textContent!), /^Rename/);
  await page.keyboard.press('ArrowDown');
  assert.doesNotMatch(await page.evaluate(() => document.activeElement!.textContent!), /^Rename/, 'arrows move');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'More', null, { timeout: 5000 });
  // Its items act.
  await more.click();
  // The second level turns in place, and Escape there goes back to its line first.
  await openLevel(page, 'More');
  await page.keyboard.press('Escape');
  assert.match(await page.evaluate(() => document.activeElement!.textContent!), /^More/);
  await page.keyboard.press('ArrowRight');
  await menu.getByRole('menuitem', { name: 'Scrollback as text' }).click();
  await menu.waitFor({ state: 'detached' });
  await page.locator('dialog.capture').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('dialog.capture').waitFor({ state: 'detached' });
  // The chunk back (the device online again): the next menu is React Aria's.
  await ctx.unroute('**/assets/AhMenuView-*.js', blocked);
  await page.evaluate(() => dispatchEvent(new Event('online')));
  await more.click();
  await page.waitForFunction(() => !!document.querySelector('[role=menu] [data-rac]'), null, { timeout: 10_000 }).catch(async () => {
    // Asked again on its own a few seconds on.
    await page.keyboard.press('Escape');
    await page.waitForTimeout(5500);
    await more.click();
    await page.waitForFunction(() => !!document.querySelector('[role=menu] [data-rac]'), null, { timeout: 10_000 });
  });
  assert.deepEqual(errors.filter((e) => !/AhMenuView|Failed to fetch dynamically imported|net::ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(e)), []);
  await ctx.close();
});
/** The switcher (Search or jump), from its chord: a dialog with a field. */
async function switcher(page: Page) {
  await page.keyboard.press('Control+Shift+K');
  const dialog = page.locator('dialog[open]').first();
  await dialog.waitFor();
  return dialog;
}

test('desktop: a selection dragged out of a dialog\'s field onto the backdrop leaves it, and its words, open', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  await page.locator('.side-session', { hasText: 'alpha' }).first().waitFor();
  const dialog = await switcher(page);
  // Words typed, then selected by a drag that ends out on the backdrop.
  const field = dialog.locator('input').first();
  await field.fill('Keep these words');
  const f = (await field.boundingBox())!;
  const d = (await dialog.boundingBox())!;
  await page.mouse.move(f.x + f.width - 8, f.y + f.height / 2);
  await page.mouse.down();
  await page.mouse.move(d.x + d.width + 60, d.y + d.height + 40, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  assert.equal(await dialog.isVisible(), true, 'still open');
  assert.equal(await field.inputValue(), 'Keep these words');
  // A real press on the backdrop still closes it.
  await page.mouse.click(d.x + d.width + 60, d.y + 20);
  await dialog.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: every dialog has a name: its own, or its heading\'s', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  await page.locator('.side-session', { hasText: 'alpha' }).first().waitFor();
  const named = () =>
    page.evaluate(() => {
      const d = document.querySelector('dialog[open]')!;
      const by = d.getAttribute('aria-labelledby');
      return d.getAttribute('aria-label') ?? (by ? (document.getElementById(by)?.textContent ?? '') : '');
    });
  // One that says it itself (the switcher), one named by its heading (Keyboard shortcuts).
  await switcher(page);
  assert.equal(await named(), 'Search or jump');
  await page.keyboard.press('Escape');
  await page.locator('dialog[open]').waitFor({ state: 'detached' });
  await page.locator('.page-head').click();
  await page.keyboard.press('Control+Shift+Slash');
  await page.locator('dialog[open]').waitFor();
  assert.equal(await named(), 'Keyboard shortcuts');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: Escape plays a dialog out before it goes; under Reduce Motion it fades in and out without moving', { skip, timeout: 60_000 }, async () => {
  for (const reduce of [false, true]) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: reduce ? 'reduce' : 'no-preference' });
    const { page, errors } = await open(ctx);
    await page.locator('.side-session', { hasText: 'alpha' }).first().waitFor();
    const dialog = await switcher(page);
    if (reduce) {
      const anim = await dialog.evaluate((d) => ({ name: getComputedStyle(d).animationName, ms: parseFloat(getComputedStyle(d).animationDuration) * 1000 }));
      assert.deepEqual(anim, { name: 'fade-in', ms: 150 }, 'a fade, not a 1 ms jump');
    }
    await page.waitForTimeout(400);
    await page.keyboard.press('Escape');
    const leaving = await page.evaluate(() =>
      document
        .querySelector('dialog[open]')
        ?.getAnimations()
        .map((a) => Object.keys((a.effect as KeyframeEffect).getKeyframes()[1]).filter((k) => !['offset', 'easing', 'composite', 'computedOffset'].includes(k)).sort().join('+')),
    );
    assert.deepEqual(leaving, [reduce ? 'opacity' : 'opacity+transform'], `${reduce ? 'reduced' : 'full'}: an exit plays`);
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test("desktop: the sidebar row's and the inbox title's menus are menus: named, items, opened on the current choice, closed by Escape back to their row or button", { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  // A sidebar row's ···.
  const more = page.getByRole('button', { name: 'Actions for alpha' });
  await page.locator('.side-row', { hasText: 'alpha' }).first().hover();
  await more.click();
  const rowMenu = page.getByRole('menu', { name: 'Actions for alpha' });
  await rowMenu.waitFor();
  assert.ok((await rowMenu.getByRole('menuitem').count()) >= 5);
  await page.waitForFunction(() => document.activeElement?.textContent === 'Open');
  await page.mouse.move(700, 700);
  await page.waitForTimeout(300);
  assert.equal(await rowMenu.isVisible(), true, 'still open with the pointer away');
  await page.keyboard.press('Escape');
  await rowMenu.waitFor({ state: 'detached' });
  // Back on its row (its ··· shows again with focus there).
  await page.waitForFunction(() => document.activeElement?.closest('.side-row')?.textContent?.includes('alpha') ?? false);
  // The inbox title's: a choice of radio items, opened on the current one.
  await page.locator('button.title-pick').click();
  const pick = page.getByRole('menu', { name: 'Show sessions from' });
  await pick.waitFor();
  const all = pick.getByRole('menuitemradio', { name: 'All sessions' });
  assert.equal(await all.getAttribute('aria-checked'), 'true');
  await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'menuitemradio' && document.activeElement.getAttribute('aria-checked') === 'true');
  await page.keyboard.press('Escape');
  await pick.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: a session's mark says its status in words, and it's working that pulses, not needing you", { skip, timeout: 90_000 }, async () => {
  ah.tmux('new-window', '-t', 'fdn', '-n', 'busy-dot', "bash -c 'i=0; while true; do i=$((i+1)); echo tick $i; sleep 0.4; done'");
  await asking('ask-dot', 3);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  const row = (name: string) => page.locator('.side-row', { hasText: name }).locator('.side-session');
  await row('busy-dot').locator('.dot.busy').waitFor({ timeout: 20_000 });
  await row('ask-dot').locator('.need-label').waitFor({ timeout: 20_000 });
  // A screen reader hears the status with the name (a colour says nothing to one).
  assert.match((await row('busy-dot').getAttribute('aria-label')) ?? (await row('busy-dot').innerText()), /working/);
  assert.match(await row('ask-dot').innerText(), /Needs you/);
  // Working pulses; needs you is still (its pink and its word carry it), as in the app.
  const moving = (sel: string) => page.evaluate((s) => document.querySelector(s)!.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length, sel);
  assert.ok((await moving('.side-row:has(.dot.busy) .dot.busy')) > 0, 'working pulses');
  assert.equal(await moving('.side-row:has(.need-label) .need-label'), 0, 'needs you is still');
  // The title comes before the label: with no room for both, the words become a round "?", and a
  // screen reader still hears them.
  const ends = () => row('ask-dot').evaluate((r) => {
    const [name, word, mark] = ['.name', '.need-word', '.need-mark'].map((s) => r.querySelector<HTMLElement>(s)!);
    return { cut: name.scrollWidth > name.clientWidth, words: word.offsetWidth > 20, mark: mark.offsetWidth, slot: mark.parentElement!.offsetWidth };
  });
  assert.deepEqual({ ...(await ends()), slot: 0 }, { cut: false, words: true, mark: 0, slot: 0 }, 'room for both');
  ah.tmux('rename-window', '-t', 'fdn:ask-dot', 'ask-dot with far more to say than a row has room for');
  await row('far more to say').waitFor({ timeout: 20_000 });
  assert.deepEqual(await ends(), { cut: true, words: false, mark: 16, slot: 16 }, 'cut only once the label is as small as it gets');
  assert.match(await row('ask-dot').ariaSnapshot(), /Needs you/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: Worktrees opens at its height, and its list comes into it', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const { page, errors } = await open(ctx, '#inbox');
  let come = () => {};
  const held = new Promise<void>((done) => { come = done; });
  await page.route('**/api/checkouts**', async (route) => { await held; await route.continue(); });
  await page.locator('.side-foot').getByRole('button', { name: 'Worktrees' }).click();
  const dialog = page.locator('.worktrees-dialog[open]');
  await dialog.waitFor();
  const height = () => dialog.evaluate(async (e) => {
    await Promise.allSettled(e.getAnimations().map((a) => a.finished));
    return (e as HTMLElement).offsetHeight;
  });
  const before = await height();
  const came = page.waitForResponse((r) => r.url().includes('/api/checkouts'));
  come();
  await (await came).finished();
  await dialog.locator('.wt-body section, .wt-body .empty-state').first().waitFor();
  assert.equal(await height(), before);
  assert.ok(before > 600, `${before} high`);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: something loading shows nothing for a beat, then its shape, not a word', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx, `#${await uidOf('alpha')}`);
  // The session's preview panel, its answer slow to come.
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route('**/api/sessions/*/preview', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    await held;
    await route.continue();
  });
  // Timed in the page as each is drawn: asked from here, a busy machine's answer comes after the beat.
  await page.evaluate(() => {
    const drawn: { panel?: number; loading?: number; word?: number } = ((window as any).drawn = {});
    const see = () => {
      const panel = document.querySelector('.preview-panel');
      if (panel) drawn.panel ??= performance.now();
      if (document.querySelector('.loading')) drawn.loading ??= performance.now();
      if (panel?.textContent?.includes('Loading…')) drawn.word ??= performance.now();
    };
    new MutationObserver(see).observe(document.body, { childList: true, subtree: true, characterData: true });
    see();
  });
  // The session has the key once it's drawn, and on a busy machine the network is quiet before that.
  await page.locator('[aria-label="More"]:visible').first().waitFor();
  await page.keyboard.press('Control+Alt+6');
  await page.locator('.preview-panel').waitFor();
  await page.locator('.loading .skeleton').waitFor({ timeout: 3000 });
  const drawn = await page.evaluate(() => (window as any).drawn as { panel: number; loading: number; word?: number });
  assert.ok(drawn.loading - drawn.panel >= 300, `nothing for a beat: it came ${Math.round(drawn.loading - drawn.panel)} ms after the panel`);
  assert.ok(drawn.word === undefined || drawn.word >= drawn.loading, 'no word flashed before it');
  assert.equal(await page.locator('.loading[role="status"]').count(), 1, 'said once, for a screen reader');
  release();
  assert.deepEqual(errors, []);
  await ctx.close();
});

/** What a screen reader is told about a combobox: its role, its list, and the option current now. */
const comboState = (page: Page) =>
  page.evaluate(() => {
    const input = document.activeElement as HTMLElement;
    const list = document.getElementById(input.getAttribute('aria-controls') ?? '');
    const current = document.getElementById(input.getAttribute('aria-activedescendant') ?? '');
    return {
      role: input.getAttribute('role'),
      expanded: input.getAttribute('aria-expanded'),
      list: list?.getAttribute('role') ?? null,
      current: current?.getAttribute('role') === 'option' && current.getAttribute('aria-selected') === 'true' && list?.contains(current) ? current.textContent : null,
    };
  });

test('desktop: the switcher and the command palette are comboboxes: the current option is read as the arrows move, Enter picks, Escape closes and focus comes back', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  // From the inbox: a row has focus (no terminal there to take it on its own).
  const { page, errors } = await open(ctx);
  const row = page.locator('.side-session', { hasText: 'alpha' }).first();
  await row.focus();
  // The switcher.
  await page.keyboard.press('Control+Shift+K');
  await page.locator('dialog.switcher[open] input').waitFor();
  const first = await comboState(page);
  assert.deepEqual({ role: first.role, expanded: first.expanded, list: first.list }, { role: 'combobox', expanded: 'true', list: 'listbox' });
  assert.ok(first.current, 'an option is current');
  await page.keyboard.press('ArrowDown');
  const second = await comboState(page);
  assert.ok(second.current && second.current !== first.current, `the current option moved: ${first.current} → ${second.current}`);
  await page.keyboard.press('Escape');
  await page.locator('dialog.switcher').waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.activeElement?.matches('.side-session') && document.activeElement.textContent?.includes('alpha'), null, { timeout: 5000 });
  // Enter picks: bravo, typed for.
  await page.keyboard.press('Control+Shift+K');
  await page.locator('dialog.switcher[open] input').fill('bravo');
  await page.waitForFunction(() => /bravo/.test(document.getElementById(document.activeElement?.getAttribute('aria-activedescendant') ?? '')?.textContent ?? ''));
  await page.keyboard.press('Enter');
  await page.locator('dialog.switcher').waitFor({ state: 'detached' });
  await page.waitForFunction((uid) => location.hash.includes(uid), await uidOf('bravo'));
  // The command palette.
  await page.keyboard.press('Control+Shift+P');
  await page.locator('dialog.palette-tree[open] input').waitFor();
  await page.waitForFunction(() => !!document.getElementById(document.activeElement?.getAttribute('aria-activedescendant') ?? ''));
  const p1 = await comboState(page);
  assert.deepEqual({ role: p1.role, list: p1.list }, { role: 'combobox', list: 'listbox' });
  await page.keyboard.press('ArrowDown');
  const p2 = await comboState(page);
  assert.ok(p2.current && p2.current !== p1.current, 'the palette\'s current option moved');
  await page.keyboard.press('Escape');
  await page.locator('dialog.palette-tree').waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a level of the command palette opened with the mouse keeps the keyboard: typing searches it, Escape goes back one', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await page.keyboard.press('Control+Shift+P');
  const palette = page.locator('dialog.palette-tree[open]');
  const field = palette.locator('input');
  const top = palette.locator('.cmd-row.group');
  await top.first().waitFor();
  const focused = () => page.evaluate(() => document.activeElement?.tagName);
  await top.first().click();
  await palette.locator('.palette-crumbs').waitFor();
  assert.equal(await focused(), 'INPUT', 'the field has the keyboard again');
  await page.keyboard.type('zz');
  assert.equal(await field.inputValue(), 'zz', 'typing searches the level');
  await page.keyboard.press('Escape');
  assert.equal(await field.inputValue(), '', 'Escape clears the search first');
  await page.keyboard.press('Escape');
  await palette.locator('.palette-crumbs').waitFor({ state: 'detached' });
  assert.equal(await palette.count(), 1, 'then goes back a level, with the palette open');
  // Back by the mouse as well: the trail goes from under it.
  await top.first().click();
  await palette.locator('.palette-crumbs button').first().click();
  await palette.locator('.palette-crumbs').waitFor({ state: 'detached' });
  assert.equal(await focused(), 'INPUT', 'and after the way back');
  await ctx.close();
});

test('phone: a level of the command palette opened by touch keeps the focus in the sheet, and the keyboard down', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'] });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await page.keyboard.press('Control+Shift+P');
  const palette = page.locator('dialog.palette-tree[open]');
  await palette.locator('.cmd-row.group').first().tap();
  await palette.locator('.palette-crumbs').waitFor({ state: 'attached' });
  assert.equal(await page.evaluate(() => document.activeElement?.matches('dialog.palette-tree')), true, 'the sheet itself, not its field');
  await ctx.close();
});

test('desktop: the tab says where you are, a page has one h1, a row of tabs is one Tab stop, and a control\'s title shows to the keyboard', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  await page.locator('h1.page-title', { hasText: 'Inbox' }).waitFor();
  await page.waitForFunction(() => /(^|\) )Inbox · ah$/.test(document.title));
  assert.equal(await page.locator('h1').count(), 1, 'the inbox: one h1');
  // A row of tabs (a Space's Sessions, Notes) is one stop: Tab goes in on the chosen one, Tab again goes past it.
  assert.equal((await http(ah, 'POST', '/api/spaces', { body: { name: 'Tabs', projects: [] } })).status, 201);
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('button.title-pick').click();
  await page.getByRole('menuitemradio', { name: 'Tabs' }).click();
  const tabs = page.getByRole('tablist', { name: 'Tabs: sessions or notes' });
  await tabs.getByRole('tab').first().focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-selected')), 'true', 'in on the chosen tab');
  await page.keyboard.press('Tab');
  assert.notEqual(await page.evaluate(() => document.activeElement?.closest('[role="tablist"]')?.getAttribute('aria-label') ?? null), 'Tabs: sessions or notes', 'one Tab and it is past the row');
  // A session: its title in the tab, and its own h1 for a screen reader.
  await page.evaluate((uid) => (location.hash = uid), await uidOf('alpha'));
  await page.waitForFunction(() => /(^|\) )alpha · ah$/.test(document.title));
  assert.deepEqual(await page.locator('h1').allTextContents(), ['alpha']);
  // An icon button's title, reached with the keyboard: shown at once, and still its name.
  // As someone arriving does: the session gives its terminal the keyboard, then their first
  // key is theirs (until then the session keeps claiming it, and would take it back from More).
  await page.waitForFunction(() => !!document.activeElement?.closest('.xterm'));
  await page.keyboard.press('Shift');
  const more = page.getByRole('button', { name: 'More', exact: true });
  await more.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  const tip = page.locator('.tooltip[role="tooltip"]');
  await tip.waitFor();
  assert.equal(await tip.innerText(), 'More');
  assert.equal(await more.getAttribute('aria-label'), 'More', 'still named while the tooltip shows');
  // Something new under a mouse that lies still (a terminal draws) isn't the mouse moving: the tooltip stays.
  await page.evaluate(() => document.body.append(Object.assign(document.createElement('div'), { id: 'arrives', style: 'position:fixed;inset:0;z-index:9999' })));
  await page.waitForFunction(() => document.querySelector('#arrives')!.matches(':hover'));
  assert.equal(await tip.isVisible(), true, 'the mouse did not move');
  await page.evaluate(() => document.querySelector('#arrives')!.remove());
  await page.keyboard.press('Escape');
  await tip.waitFor({ state: 'hidden' });
  assert.equal(await more.getAttribute('title'), 'More', 'its title back');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('iPad: the sidebar opened with a finger shows no tooltip, with a key it does', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPad Pro 11'], viewport: { width: 820, height: 1180 } });
  const { page, errors } = await open(ctx);
  const tip = page.locator('.tooltip[role="tooltip"]');
  const inside = () => page.waitForFunction(() => !!document.activeElement?.closest('.sidebar'));
  await page.getByRole('button', { name: 'Show sidebar' }).tap();
  await inside();
  assert.equal(await tip.isVisible(), false, 'a finger');
  await page.keyboard.press('Escape');
  const show = page.getByRole('button', { name: 'Show sidebar' });
  await show.waitFor();
  await show.focus();
  await page.keyboard.press('Enter');
  await inside();
  await tip.waitFor({ timeout: 5000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

/** Every text field on the page (the terminal's hidden one too) under 16px: iOS zooms the page into those as they take focus. */
const smallFields = (page: Page, where: string) =>
  page.evaluate((w) => {
    const sel = 'input:not([type="checkbox"], [type="radio"], [type="range"], [type="hidden"], [type="file"], [type="button"], [type="submit"], [type="color"]), textarea, select, [contenteditable="true"]';
    const all = [...document.querySelectorAll<HTMLElement>(sel)];
    (window as unknown as { fieldsSeen: number }).fieldsSeen = ((window as unknown as { fieldsSeen?: number }).fieldsSeen ?? 0) + all.length;
    return all.filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16).map((el) => `${w}: ${el.tagName.toLowerCase()}.${[...el.classList].join('.')} ${getComputedStyle(el).fontSize}`);
  }, where);

test('phone: the page can be pinch-zoomed, and no text field is small enough for iOS to zoom into as it takes focus', { skip, timeout: 90_000 }, async () => {
  const ctx = await phone();
  const { page, errors } = await open(ctx);
  const viewport = await page.locator('meta[name="viewport"]').getAttribute('content');
  assert.doesNotMatch(viewport ?? '', /maximum-scale|user-scalable\s*=\s*(no|0)/, 'zoom is the reader\'s (WCAG 1.4.4)');
  const small: string[] = [];
  await page.locator('.rows .row:visible').first().waitFor();
  small.push(...(await smallFields(page, 'inbox')));
  // Two fingers zoom anywhere: a surface that leaves panning to the page leaves pinching too.
  const noPinch = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('*')].filter((el) => /pan-/.test(getComputedStyle(el).touchAction) && !/pinch-zoom/.test(getComputedStyle(el).touchAction)).map((el) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} ${getComputedStyle(el).touchAction}`),
  );
  assert.deepEqual(noPinch, [], 'a pan-only surface stops a pinch');
  await page.goto(`http://localhost:${ah.port}/#${await uidOf('alpha')}`, { waitUntil: 'networkidle' });
  await page.locator('.xterm').first().waitFor();
  small.push(...(await smallFields(page, 'session')));
  for (const hash of ['settings', 'notes', 'review']) {
    await page.goto(`http://localhost:${ah.port}/#${hash}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(500);
    small.push(...(await smallFields(page, hash)));
  }
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /^New session/ }).first().tap();
  await page.locator('#ns-prompt, .ns-screen').first().waitFor();
  small.push(...(await smallFields(page, 'new session')));
  assert.ok((await page.evaluate(() => (window as unknown as { fieldsSeen: number }).fieldsSeen)) >= 2, 'fields were there to look at');
  assert.deepEqual(small, []);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('New session: who, where and how stay centered on the box, within 720 px; starting it moves nothing', { skip, timeout: 90_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page } = await open(ctx);
  await page.locator('.side-session', { hasText: 'alpha' }).first().waitFor();
  await page.keyboard.press('Control+Shift+Enter');
  const box = page.locator('#ns-prompt');
  await box.waitFor();
  const at = (q: string) => page.locator(q).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width) }; });
  const prompt = await at('.ns-prompt');
  const mid = prompt.left + prompt.width / 2;
  for (const q of ['.ns-agents', '.ns-where', '.ns-settings']) {
    const r = await at(q);
    assert.ok(Math.abs(r.left + r.width / 2 - mid) <= 2, `${q} centered on the box`);
    assert.ok(r.left >= prompt.left - 1, `${q} inside the column`);
  }
  assert.ok(prompt.width <= 720);
  assert.equal(await page.locator('.ns-screen').getByText(/is ready/).count(), 0);
  // A start that fails gives the words back, where they were.
  let fail!: () => void;
  const held = new Promise<void>((r) => (fail = r));
  await page.route('**/api/windows', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await held;
    await route.abort();
  });
  await box.fill('Look into the slow test');
  const before = await at('.ns-prompt');
  await page.locator('.ns-screen').getByRole('button', { name: /^Start / }).click();
  await page.locator('.ns-first', { hasText: 'Look into the slow test' }).waitFor();
  await page.locator('.ns-stage').getByText(/^Starting /).waitFor();
  assert.deepEqual(await at('.ns-prompt'), before, 'the box stays');
  fail();
  await page.locator('.ns-stage').waitFor({ state: 'detached' });
  assert.equal(await box.isVisible(), true);
  assert.equal(await box.inputValue(), 'Look into the slow test');
  await ctx.close();
});

test('New session: what the host says of the folder and its Spaces after the page is drawn moves nothing', { skip, timeout: 90_000 }, async () => {
  // With a Space on the host the settings take a second line once "Worktree" is among them.
  assert.equal((await http(ah, 'POST', '/api/spaces', { body: { name: 'Second line', projects: [] } })).status, 201);
  const repo = join(scratch, 'lone-repo'), plain = join(scratch, 'plain-folder');
  mkdirSync(plain);
  execFileSync('git', ['-c', 'init.defaultBranch=main', 'init', '-q', repo]);
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'one']);
  // Where a session works already, a repository nothing here has worked in, and a folder that is none.
  for (const { folder, tree } of [{ folder: null, tree: true }, { folder: repo, tree: true }, { folder: plain, tree: false }]) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    if (folder) await ctx.addInitScript(([host, folder]) => localStorage.setItem(`ah.lastCwd.${host}`, folder), [(await http(ah, 'GET', '/api/state')).json().hostname, folder] as const);
    const { page, errors } = await open(ctx);
    await page.locator('.side-session', { hasText: 'alpha' }).first().waitFor();
    let answer!: () => void;
    const held = new Promise<void>((r) => (answer = r));
    let asked = 0;
    for (const what of ['**/api/dir?*', '**/api/spaces']) await page.route(what, async (route) => (asked++, await held, route.continue()));
    await page.keyboard.press('Control+Shift+Enter');
    await page.locator('#ns-prompt').waitFor();
    if (folder) assert.equal(await page.locator('.ns-place-name').first().innerText(), folder.split('/').pop());
    await until(() => asked >= 2, 10_000, 'both asked');
    const box = () => page.locator('.ns-prompt').evaluate((el) => el.getBoundingClientRect().top);
    const drawn = await box();
    const said = Promise.all([page.waitForResponse('**/api/dir?*'), page.waitForResponse('**/api/spaces')]);
    answer();
    await said;
    await still(page);
    const setting = page.locator('.ns-settings').getByRole('button', { name: /^Worktree/ });
    if (tree) await setting.waitFor();
    else assert.equal(await setting.count(), 0, 'no worktree of a folder that is no repository');
    assert.equal(await box(), drawn, `${folder ?? 'where a session works'}: the box stays`);
    if (tree) assert.ok((await page.locator('.ns-settings').evaluate((el) => el.getBoundingClientRect().height)) > 40, 'two lines, so it could have moved');
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test("phone: New session's words, past a line, take the box's whole width over its buttons", { skip, timeout: 60_000 }, async () => {
  const ctx = await phone();
  const { page, errors } = await open(ctx);
  await page.locator('.rows .row:visible').first().waitFor();
  await page.getByRole('button', { name: /^New session/ }).first().tap();
  const words = page.locator('#ns-prompt');
  await words.waitFor();
  const box = () => page.evaluate(() => {
    const [box, words, actions] = ['.ns-prompt', '#ns-prompt', '.ns-prompt .composer-actions'].map((q) => document.querySelector(q)!.getBoundingClientRect());
    return { wide: words.width / box.width, over: words.bottom <= actions.top + 1 };
  });
  await words.fill('Hello');
  assert.equal((await box()).over, false, 'one line stands beside the buttons');
  await words.fill('Move the sign-in rate limits into a table so an owner can change them, and keep the defaults for everyone who never did.');
  const long = await box();
  assert.ok(long.over && long.wide > 0.85, `the words are over the buttons, as wide as the box: ${JSON.stringify(long)}`);
  await words.fill('Hi');
  assert.equal((await box()).over, true, 'it stays that way while there are words');
  await words.fill('');
  assert.equal((await box()).over, false);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: New session shows every agent and every setting with nothing off the side, and choosing an agent moves none of them', { skip, timeout: 60_000 }, async () => {
  const ctx = await phone();
  const { page, errors } = await open(ctx);
  await page.locator('.rows .row:visible').first().waitFor();
  await page.getByRole('button', { name: /^New session/ }).first().tap();
  await page.locator('.ns-set').first().waitFor();
  await page.locator('.ns-tile').nth(4).waitFor();
  await still(page);
  const off = await page.locator('.ns-tile, .ns-set').evaluateAll((all) => all.filter((el) => { const r = el.getBoundingClientRect(); return r.left < 12 || r.right > innerWidth - 12; }).map((el) => el.textContent));
  assert.deepEqual(off, [], 'all of them within the page');
  // With no swipe to find one: each is what a finger lands on, over the box, in Safari with its bars too.
  const hidden = () => page.locator('.ns-tile, .ns-set:not(.held), .ns-place, .ns-trust').evaluateAll((all) => all.filter((el) => {
    const r = el.getBoundingClientRect();
    return !el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) || r.bottom > document.querySelector('.ns-dock')!.getBoundingClientRect().top;
  }).map((el) => el.textContent));
  assert.equal(await page.locator('.ns-tile').count(), AGENTS.length + 1, 'as many agents as there are, and the shell');
  assert.deepEqual(await hidden(), [], 'every agent and every setting is in sight at rest');
  const agents = page.locator('.ns-tile');
  const places = () => agents.evaluateAll((all) => all.map((el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((n) => Math.round(n)).join(' '); }));
  const before = await places();
  for (const i of [1, 2]) {
    await agents.nth(i).tap();
    await page.waitForFunction((n) => document.querySelectorAll('.ns-tile')[n]!.getAttribute('aria-checked') === 'true', i);
    assert.deepEqual(await places(), before, 'heavier, not wider');
  }
  // A mark's edge is one you can see, and a stronger one for who asks for more contrast.
  const edge = () => page.locator('.ns-tile:not(.on) .chip').first().evaluate((el) => {
    const c = document.createElement('canvas').getContext('2d')!;
    const at = (color: string) => ((c.fillStyle = color), c.fillRect(0, 0, 1, 1), [...c.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((n) => n / 255).map((n) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4)).reduce((sum, n, i) => sum + n * [0.2126, 0.7152, 0.0722][i]!, 0));
    const [line, ground] = [getComputedStyle(el).borderTopColor, getComputedStyle(el).backgroundColor].map(at);
    return (Math.max(line!, ground!) + 0.05) / (Math.min(line!, ground!) + 0.05);
  });
  const usual = await edge();
  assert.ok(usual >= 3, `its edge is ${usual.toFixed(1)}:1`);
  await page.emulateMedia({ contrast: 'more' });
  assert.ok((await edge()) > usual + 2, 'stronger with more contrast');
  await page.emulateMedia({ contrast: null });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: over the keyboard New session keeps its settings, and its agents are one line that says there are more', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'], viewport: { width: 393, height: 852 } });
  // Safari's keyboard: only the visual viewport is shorter.
  await ctx.addInitScript(() => {
    let k = 0;
    const vv = new EventTarget();
    Object.defineProperties(vv, { height: { get: () => innerHeight - k }, width: { get: () => innerWidth }, offsetTop: { get: () => 0 }, offsetLeft: { get: () => 0 }, pageTop: { get: () => scrollY }, scale: { get: () => 1 } });
    Object.defineProperty(window, 'visualViewport', { value: vv });
    (window as unknown as { keyboard: (h: number) => void }).keyboard = (h) => ((k = h), vv.dispatchEvent(new Event('resize')));
  });
  const { page, errors } = await open(ctx);
  const keyboard = (h: number) => page.evaluate((h) => (window as unknown as { keyboard: (h: number) => void }).keyboard(h), h);
  await page.locator('.rows .row:visible').first().waitFor();
  await page.getByRole('button', { name: /^New session/ }).first().tap();
  await page.locator('.ns-tile').nth(4).waitFor();
  await page.locator('.ns-set').first().waitFor();
  const line = page.locator('.ns-agents-box');
  const rows = () => page.locator('.ns-tile').evaluateAll((all) => new Set(all.map((el) => Math.round(el.getBoundingClientRect().top))).size);
  assert.ok((await rows()) > 1, 'in rows at rest');
  assert.equal(await line.getAttribute('data-after'), null);
  await page.locator('#ns-prompt').tap();
  await keyboard(336);
  await page.locator('html[data-keyboard]').waitFor({ state: 'attached' });
  await page.locator('.ns-agents-box[data-after]').waitFor();
  await still(page);
  assert.equal(await rows(), 1, 'one line over the keyboard');
  assert.equal(await line.getAttribute('data-before'), null, 'nothing before the first');
  const cut = await page.locator('.ns-tile .chip').evaluateAll((all) => all.some((el) => { const r = el.getBoundingClientRect(); return r.left < innerWidth - 20 && r.right > innerWidth - 12; }));
  assert.ok(cut, 'the mark at the edge is cut');
  const hidden = await page.locator('.ns-tile.on, .ns-set:not(.held), .ns-place, .ns-trust').evaluateAll((all) => all.filter((el) => {
    const r = el.getBoundingClientRect();
    return r.left < 0 || r.right > innerWidth || !el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  }).map((el) => el.textContent));
  assert.deepEqual(hidden, [], 'the picked agent and every setting are in sight');
  // The last one picked: it comes into sight, and the other end says there's more.
  await page.locator('.ns-tile', { hasText: 'Shell' }).evaluate((el: HTMLElement) => el.click());
  await page.locator('.ns-agents-box[data-before]:not([data-after])').waitFor();
  const shell = (await page.locator('.ns-tile', { hasText: 'Shell' }).boundingBox())!;
  assert.ok(shell.x >= 0 && shell.x + shell.width <= 393, 'picked, it is in sight');
  await keyboard(0);
  await page.locator('html:not([data-keyboard])').waitFor({ state: 'attached' });
  await page.locator('.ns-agents-box:not([data-before]):not([data-after])').waitFor();
  assert.ok((await rows()) > 1, 'in rows again');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: New session's first message and a note are composers too: @ completes a file there, the box points at the current choice, and each has a mic", { skip, timeout: 90_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  // A browser that listens (Chromium has webkitSpeechRecognition; a headless one may not say so).
  await ctx.addInitScript(() => {
    const w = window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown };
    if (!w.SpeechRecognition && !w.webkitSpeechRecognition) w.webkitSpeechRecognition = class {};
  });
  const { page, errors } = await open(ctx);
  await page.locator('.side-session', { hasText: 'alpha' }).first().waitFor();
  await page.keyboard.press('Control+Shift+Enter');
  const box = page.locator('#ns-prompt');
  await box.waitFor();
  // @ in the folder it will run in: one of the host's (files.roots), with a file to find.
  writeFileSync(join(ah.dir, 'files', 'package-notes.md'), '# notes\n');
  await page.locator('.ns-place').click();
  const folder = page.getByLabel('Folder', { exact: true });
  await folder.fill(join(ah.dir, 'files'));
  await folder.press('Enter');
  await box.click();
  await box.pressSequentially('Read @packa');
  const list = page.getByRole('listbox', { name: 'Files' });
  await list.waitFor({ timeout: 10_000 });
  const current = () => page.evaluate(() => {
    const b = document.querySelector('#ns-prompt')!;
    const id = b.getAttribute('aria-activedescendant');
    const el = id ? document.getElementById(id) : null;
    return el?.getAttribute('role') === 'option' && el.getAttribute('aria-selected') === 'true' && document.getElementById(b.getAttribute('aria-controls') ?? '')?.contains(el) ? el.textContent : null;
  });
  assert.match((await current()) ?? '', /package/, 'the box points at the current choice');
  await page.keyboard.press('Tab');
  await list.waitFor({ state: 'detached' });
  assert.match(await box.inputValue(), /^Read @package-notes\.md/);
  await page.locator('.ns-prompt').getByRole('button', { name: 'Dictate' }).waitFor();
  await page.keyboard.press('Escape');
  // A note's box.
  await page.goto(`http://localhost:${ah.port}/#notes`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /^New note/ }).first().click();
  const note = page.getByRole('textbox', { name: 'Note' });
  await note.waitFor();
  assert.equal(await note.getAttribute('aria-autocomplete'), 'list');
  await page.locator('.note-input').getByRole('button', { name: 'Dictate' }).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: text follows the reader's text size: 14px at the browser's default, and the type tokens and icons scale with their setting", { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  await page.locator('.side-session', { hasText: 'alpha' }).first().waitFor();
  const sizes = () =>
    page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.fontSize = 'var(--type-13)';
      document.body.append(probe);
      // An icon drawn at 18 (icons.tsx), not one a stylesheet sizes in its place.
      const icon = [...document.querySelectorAll<SVGElement>('.sidebar svg[width="18"]')].find((el) => el.getBoundingClientRect().width > 0)!;
      const out = { root: getComputedStyle(document.documentElement).fontSize, body: getComputedStyle(document.body).fontSize, token13: getComputedStyle(probe).fontSize, icon18: icon.getBoundingClientRect().width };
      probe.remove();
      return out;
    });
  assert.deepEqual(await sizes(), { root: '14px', body: '14px', token13: '13px', icon18: 18 }, 'as before at the default');
  // The reader's browser set to larger text (20px for 16px).
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Page.setFontSizes', { fontSizes: { standard: 20 } });
  await page.reload({ waitUntil: 'networkidle' });
  assert.deepEqual(await sizes(), { root: '17.5px', body: '17.5px', token13: '16.25px', icon18: 22.5 }, 'grown with the reader\'s setting, icons too');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("text at twice the size: no line lies on the next, every box holds its words, and nothing leaves the page", { skip, timeout: 120_000 }, async () => {
  // A request to run a command, in the Inbox.
  await asking('ask-large', 0);
  // What reads wrong on the page: lines closer than their letters are tall, words out of the box
  // drawn round them, and buttons past the edge.
  const wrong = (page: Page) =>
    page.evaluate(() => {
      const found = new Set<string>();
      const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = texts.nextNode(); n; n = texts.nextNode()) {
        const el = n.parentElement!;
        const words = n.textContent!.trim();
        const style = getComputedStyle(el);
        if (!words || style.visibility === 'hidden' || el.closest('.sr-only, .xterm, textarea, [aria-hidden="true"]')) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        const lines = [...range.getClientRects()].filter((r) => r.width > 1);
        if (!lines.length) continue;
        const size = parseFloat(style.fontSize);
        const middle = (r: DOMRect) => (r.top + r.bottom) / 2;
        for (let i = 1; i < lines.length; i++) {
          const apart = middle(lines[i]) - middle(lines[i - 1]);
          if (apart > 2 && apart < size * 1.1) found.add(`lines ${Math.round(apart)} px apart in ${size} px text: ${words.slice(0, 40)}`);
        }
        const box = el.closest('button, .badge, .need-word, .need-mark, .card-title');
        if (box && getComputedStyle(box).display !== 'inline') {
          const b = box.getBoundingClientRect();
          if (b.width > 1 && (middle(lines[0]) - size * 0.4 < b.top - 1 || middle(lines[0]) + size * 0.4 > b.bottom + 1)) found.add(`${size} px words in a box ${Math.round(b.height)} px tall: ${words.slice(0, 40)}`);
        }
      }
      for (const b of document.querySelectorAll('button')) {
        const r = b.getBoundingClientRect();
        if (r.width && r.right > innerWidth + 1 && getComputedStyle(b).visibility !== 'hidden') found.add(`off the page: ${b.ariaLabel ?? b.textContent}`);
      }
      return [...found];
    });
  for (const [name, context] of [
    ['phone', { ...devices['iPhone 15 Pro'] }],
    ['desktop', { viewport: { width: 1440, height: 900 } }],
  ] as const) {
    const ctx = await browser.newContext(context);
    const { page, errors } = await open(ctx);
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
    await page.reload({ waitUntil: 'networkidle' });
    // Its own card: the rows before left others that ask, and the first of all stand open.
    const [line, card] = [page.locator('.need-line', { hasText: 'ask-large' }), page.locator('.card-needs', { hasText: 'ask-large' })];
    await line.or(card).first().waitFor();
    if (await line.count()) await line.click();
    await card.locator('.ask-command', { hasText: 'rm -rf build' }).waitFor();
    await still(page);
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize), '28px', 'the text is at twice its size');
    assert.deepEqual(await wrong(page), [], `${name}, Inbox`);
    // What a request asks about is all there: one line has nothing behind "Show all".
    assert.equal(await page.getByRole('button', { name: 'Show all' }).count(), 0, name);
    if (name === 'desktop') {
      const side = (await page.locator('.sidebar').boundingBox())!;
      for (const label of ['New session', 'Worktrees', 'Settings']) {
        const b = (await page.locator('.side-foot').getByRole('button', { name: label }).boundingBox())!;
        assert.ok(b.x >= side.x && b.x + b.width <= side.x + side.width, `${label} is inside the sidebar: ${JSON.stringify(b)}`);
      }
    }
    await page.goto(`http://localhost:${ah.port}/#settings`);
    await page.getByRole('button', { name: /^Notifications/ }).waitFor();
    await still(page);
    assert.deepEqual(await wrong(page), [], `${name}, Settings`);
    if (name === 'phone') {
      const apart = await page.evaluate(() => {
        const value = document.querySelector('.ios-value')!.getBoundingClientRect();
        const label = document.querySelector('.ios-value')!.parentElement!.querySelector('.ios-label')!.getBoundingClientRect();
        return { under: Math.round(value.top - label.bottom), beside: Math.round(value.left - label.right) };
      });
      assert.ok(apart.under >= -1 || apart.beside >= 0, `the theme's name is beside or under its label: ${JSON.stringify(apart)}`);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test("desktop: Appearance has the app's palettes: picking one repaints the page and the terminal in it, and it's there again after a reload", { skip, timeout: 60_000 }, async () => {
  // With the service worker, which the reload's first paint goes through.
  const ctx = await browser.newContext({ serviceWorkers: 'allow', viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx, '#settings/appearance');
  const group = page.getByRole('radiogroup', { name: 'Theme' });
  // Under their row, on a press.
  const themes = page.getByRole('button', { name: /^Theme: / });
  await themes.waitFor();
  assert.equal((await themes.textContent())?.trim(), 'Agent House · System', "ah's own to begin with");
  assert.equal(await group.count(), 0, 'folded');
  await themes.click();
  // ah's own three, then the app's fifteen, in its order (packages/design/palettes.json); no Omarchy on this host.
  const names = await group.getByRole('radio').allTextContents();
  assert.equal(names.length, 18);
  assert.deepEqual(names.slice(0, 4), ['System', 'Dark', 'Light', 'Tokyo Night']);
  await group.getByRole('radio', { name: 'Everforest' }).click();
  const painted = () =>
    page.evaluate(() => {
      const s = getComputedStyle(document.documentElement);
      return { theme: document.documentElement.dataset.theme, bg: s.getPropertyValue('--bg').trim(), limited: s.getPropertyValue('--limited').trim(), term: s.getPropertyValue('--term-bg').trim() };
    });
  // Everforest, mapped as the app maps it: background, amber from its yellow, the terminal on its background
  // (a frame after the pick, inside its cross-fade: Appearance.tsx).
  const everforest = { theme: 'dark', bg: '#2d353b', limited: '#dbbc7f', term: '#2d353b' };
  await until(async () => JSON.stringify(await painted()) === JSON.stringify(everforest), 3000, 'Everforest painted');
  assert.deepEqual(await painted(), everforest);
  // The cross-fade's end: while it plays the page takes no clicks (a view transition), so the next pick waits for it.
  const faded = () => page.waitForFunction(() => !document.getAnimations().some((a) => ((a.effect as KeyframeEffect | null)?.pseudoElement ?? '').startsWith('::view-transition')), null, { timeout: 3000 });
  await faded();
  assert.equal(await group.getByRole('radio', { name: 'Everforest' }).getAttribute('aria-checked'), 'true');
  await group.getByRole('radio', { name: 'Everforest', checked: true }).waitFor();
  // A light one turns the page light.
  await group.getByRole('radio', { name: 'Catppuccin Latte' }).click();
  await until(async () => (await painted()).theme === 'light', 3000, 'light');
  await faded();
  await group.getByRole('radio', { name: 'Everforest' }).click();
  // Kept at once (the fade only paints it): the reload finds it saved.
  assert.equal(await group.getByRole('radio', { name: 'Everforest' }).evaluate(() => JSON.parse(localStorage.getItem('ah.palette') ?? 'null')?.name ?? localStorage.getItem('ah.palette')), 'Everforest');
  // The first paint after a reload is already the palette's (theme-boot.js), and it stays. 'commit' comes before the
  // parser has run that script (blocking, in the head, through the service worker): nothing paints before the head is
  // through, and <body> is there only then.
  await page.reload({ waitUntil: 'commit' });
  await page.waitForFunction(() => document.body !== null, null, { polling: 10 });
  assert.equal(await page.evaluate(() => document.documentElement.style.background), 'rgb(45, 53, 59)');
  await page.waitForLoadState('networkidle');
  assert.deepEqual(await painted(), { theme: 'dark', bg: '#2d353b', limited: '#dbbc7f', term: '#2d353b' });
  assert.equal((await themes.textContent())?.trim(), 'Everforest', 'the row names the one in use');
  // Back to ah's own: nothing of the palette is left on the page.
  await themes.click();
  await group.getByRole('radio', { name: 'Dark', exact: true }).click();
  await until(async () => (await painted()).bg !== '#2d353b', 3000, "ah's own");
  assert.equal((await themes.textContent())?.trim(), 'Agent House · Dark');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('Appearance: what a device chose before is still worn and named, and exactly one theme is marked', { skip, timeout: 90_000 }, async () => {
  // The host has an Omarchy theme, as the desktop leaves it.
  const omarchy = join(ah.dir, 'home/.local/state/omarchy/current');
  mkdirSync(join(omarchy, 'theme'), { recursive: true });
  writeFileSync(join(omarchy, 'theme.name'), 'test-night\n');
  writeFileSync(join(omarchy, 'theme/colors.toml'), 'mode = "dark"\nbackground = "#102030"\nforeground = "#c0d0e0"\naccent = "#40a0ff"\ngreen = "#50c060"\nred = "#e05060"\n');
  const nord = JSON.stringify(palettes.palettes.find((p) => p.id === 'nord'));
  // A palette ah no longer carries, from an older version: its colours are kept with the choice.
  const old = JSON.stringify({ ...JSON.parse(nord), id: 'retired', name: 'Retired', colors: { ...JSON.parse(nord).colors, background: '#203040' } });
  const cases: { stored: Record<string, string>; says: string; marked: string; bg?: string; theme: string }[] = [
    { stored: {}, says: 'Agent House · System', marked: 'System', theme: 'light' },
    { stored: { 'ah.theme': 'dark' }, says: 'Agent House · Dark', marked: 'Dark', theme: 'dark' },
    { stored: { 'ah.theme': 'light' }, says: 'Agent House · Light', marked: 'Light', theme: 'light' },
    // A palette picked once stays in storage after going back to ah's own: it isn't the one in use.
    { stored: { 'ah.theme': 'light', 'ah.palette': nord }, says: 'Agent House · Light', marked: 'Light', theme: 'light' },
    { stored: { 'ah.theme': 'palette', 'ah.palette': nord }, says: 'Nord', marked: 'Nord', bg: '#2e3440', theme: 'dark' },
    { stored: { 'ah.theme': 'palette', 'ah.palette': old }, says: 'Retired', marked: 'Retired', bg: '#203040', theme: 'dark' },
    { stored: { 'ah.theme': 'palette' }, says: 'Agent House · System', marked: 'System', theme: 'light' },
    { stored: { 'ah.theme': 'omarchy' }, says: 'Omarchy', marked: 'Omarchy', bg: '#102030', theme: 'dark' },
  ];
  for (const c of cases) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    await ctx.addInitScript((s) => Object.entries(s).forEach(([k, v]) => localStorage.setItem(k, v)), c.stored);
    const { page, errors } = await open(ctx, '#settings/appearance');
    const row = page.getByRole('button', { name: /^Theme: / });
    assert.equal((await row.textContent())?.trim(), c.says);
    await row.click();
    const group = page.getByRole('radiogroup', { name: 'Theme' });
    await group.getByRole('radio', { name: 'Omarchy' }).waitFor();
    assert.deepEqual(await group.locator('[aria-checked="true"]').allTextContents(), [c.marked], `${c.says}: exactly one`);
    const bg = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
    if (c.bg) await until(async () => (await bg()) === c.bg, 5000, `${c.says} painted`);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), c.theme, c.says);
    // The host's theme can be picked from any other, and then it's the one.
    if (c.marked === 'Nord') {
      await group.getByRole('radio', { name: 'Omarchy' }).click();
      await until(async () => (await bg()) === '#102030', 3000, "the host's theme");
      assert.deepEqual(await group.locator('[aria-checked="true"]').allTextContents(), ['Omarchy']);
      assert.equal((await row.textContent())?.trim(), 'Omarchy');
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  rmSync(omarchy, { recursive: true });
});
