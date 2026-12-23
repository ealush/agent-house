// A session's ··· menu and its sidebar row's: at most ten lines at first, the rest one step further by
// name, and nothing lost. On a phone the second level slides in the same sheet, with a way back.
// Stand-in agents (test/fake-agents.ts).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, say, startBed, windows } from '../fake-agents.ts';
import { menuEntries, openLevel } from './menus.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';

let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
let uid: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-ui-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  // A third agent, by a long name: with one other alone, Continue in has no level of its own.
  ah = await startBed({ more: [{ id: 'third', name: 'Third Assistant With a Long Name', command: process.execPath }] }, { AH_DIST: dist });
  browser = await chromium.launch({ executablePath: CHROME });
  uid = (await launch(ah, 'claude', ah.project, 'Many ways')).uid;
  await say(ah, uid, 'Say something');
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

async function open(opts: BrowserContextOptions) {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'networkidle' });
  await page.locator('.session-head').waitFor();
  return { ctx, page, errors };
}

const PANELS = ['Terminal', 'Diff', 'Files', 'Side chat', 'Queue', 'Snapshots', 'Preview', 'Stack'];
/** What the menu held when it was one long list, and holds still (what an install without a clone, a split or the app adds is left out). */
const KEPT = ['Rename session', 'Fork session…', 'Send to…', 'Pin', 'Move to Space…', 'Send later…', 'Usage…', 'Files', 'Side chat', 'Snapshots', 'Preview', 'Continue in Codex', 'Keep going after limits and crashes', 'Scrollback as text', 'Copy attach command', 'All commands…', 'Terminate session'];

test("the session's menu shows at most ten lines, the destructive one last, and every action is still in it", { skip, timeout: 90_000 }, async () => {
  for (const opts of [{ viewport: { width: 1440, height: 900 } }, { ...devices['iPhone 15 Pro'] }]) {
    const { ctx, page, errors } = await open(opts);
    const phone = !!(opts as BrowserContextOptions).hasTouch;
    const more = page.getByRole('button', { name: 'More', exact: true }).first();
    await (phone ? more.tap() : more.click());
    await page.getByRole('menu', { name: 'More' }).waitFor();
    const { first, behind, all } = await menuEntries(page);
    assert.ok(first.length <= 10, `${first.length} at the first level: ${first}`);
    assert.deepEqual(first.slice(0, 4), ['Rename session', 'Fork session…', 'Send to…', 'Pin'], 'the frequent ones first');
    assert.equal(first.at(-1), 'Terminate session');
    assert.equal(await page.locator('[role=menu] > :nth-last-child(2)').last().getAttribute('role'), 'separator', 'and apart');
    for (const item of KEPT) assert.ok(all.includes(item), `${item} is in it: ${all}`);
    assert.equal(new Set(all).size, all.length, `each once: ${all}`);
    assert.ok(behind['Continue in'].includes('Continue in Third Assistant With a Long Name'));
    assert.ok(behind['Open panel'].every((p) => PANELS.includes(p)), `the panels: ${behind['Open panel']}`);
    if (!phone) assert.deepEqual(behind.Split.slice(0, 2), ['Split right', 'Split below']);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('desktop: a second level opens and closes from the keyboard, and Escape there keeps the first', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open({ viewport: { width: 1440, height: 900 } });
  await page.getByRole('button', { name: 'More', exact: true }).first().click();
  const on = (text: RegExp) => page.waitForFunction((t) => new RegExp(t).test(document.activeElement?.textContent ?? ''), text.source, { timeout: 5000 });
  const menus = (n: number) => page.waitForFunction((c) => document.querySelectorAll('[role=menu]').length === c, n, { timeout: 5000 });
  await on(/^Rename/);
  await page.keyboard.type('Open');
  await on(/^Open panel/);
  assert.equal(await page.evaluate(() => document.activeElement!.getAttribute('aria-haspopup')), 'menu', 'a screen reader hears that there is more');
  await page.keyboard.press('ArrowRight');
  await menus(2);
  // At the window's right end the level opens to the left, and the arrow points there.
  const side = await page.evaluate(() => {
    const [one, two] = [...document.querySelectorAll('[role=menu]')].map((m) => m.getBoundingClientRect());
    return { opens: two.left < one.left ? 'left' : 'right', arrow: getComputedStyle(document.querySelector('[role=menuitem][data-sub] > svg:last-child')!).scale === '-1 1' ? 'left' : 'right' };
  });
  assert.deepEqual(side, { opens: 'left', arrow: 'left' });
  await on(/^(Terminal|Diff|Files)/);
  await page.keyboard.press('ArrowLeft');
  await menus(1);
  await on(/^Open panel/);
  await page.keyboard.press('Enter');
  await menus(2);
  await page.keyboard.type('Fil');
  await on(/^Files/);
  await page.keyboard.press('Enter');
  await menus(0);
  await page.getByRole('button', { name: 'Close panel', exact: true }).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a second level slides in the same sheet; its first line goes back to where you were', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open({ ...devices['iPhone 15 Pro'] });
  await page.getByRole('button', { name: 'More', exact: true }).first().tap();
  const sheet = page.locator('.action-sheet');
  await sheet.getByRole('menuitem', { name: 'Rename session' }).waitFor();
  await openLevel(page, 'Continue in');
  assert.equal(await page.locator('.action-sheet').count(), 1, 'the same sheet');
  assert.equal(await sheet.getByRole('menuitem', { name: 'Rename session' }).count(), 0);
  // The agents by their whole names, a thumb's height each.
  const codex = sheet.getByRole('menuitem', { name: 'Continue in Codex' });
  for (const name of ['Codex', 'Third Assistant With a Long Name']) assert.equal(await sheet.getByText(name, { exact: true }).evaluate((e) => e.scrollWidth <= e.clientWidth && e.getBoundingClientRect().width > 0), true, `${name} is whole`);
  assert.ok((await codex.boundingBox())!.height >= 48);
  // The sheet keeps its height, so the way back is in one place whatever is under it.
  const top = async () => Math.round((await sheet.locator('.menu-back').boundingBox())!.y);
  await page.waitForFunction(() => document.getAnimations().every((x) => x.playState !== 'running'));
  const at = await top();
  await sheet.getByRole('menuitem', { name: 'Back from Continue in' }).tap();
  await sheet.getByRole('menuitem', { name: 'Rename session' }).waitFor();
  // On the line it came from, not on the first.
  await page.waitForFunction(() => document.activeElement?.textContent?.startsWith('Continue in'), null, { timeout: 5000 });
  await openLevel(page, 'Open panel');
  await page.waitForFunction(() => document.getAnimations().every((x) => x.playState !== 'running'));
  assert.equal(await top(), at);
  await sheet.locator('.menu-back').tap();
  // A hardware keyboard's Escape: back first, then away.
  await openLevel(page, 'More');
  await page.keyboard.press('Escape');
  await sheet.getByRole('menuitem', { name: 'Rename session' }).waitFor();
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a finger after a mouse lands on the line it aims at: a menu keeps its rows\' height', { skip, timeout: 60_000 }, async () => {
  for (const [device, opts] of [['phone', devices['iPhone 15 Pro']], ['tablet', { viewport: { width: 1180, height: 820 }, isMobile: true, hasTouch: true }]] as const) {
    const { ctx, page, errors } = await open({ ...opts });
    await page.getByRole('button', { name: 'More', exact: true }).first().click();
    const line = page.getByRole('menuitem', { name: 'Continue in' });
    await line.waitFor();
    await page.waitForFunction(() => document.getAnimations().every((x) => x.playState !== 'running'));
    const box = (await line.boundingBox())!;
    assert.ok(box.height >= 44, `${device}: a finger's height after a click too (${box.height})`);
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await page.getByRole('menuitem', { name: 'Continue in Codex' }).waitFor({ timeout: 5000 });
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

/** The host knows a device shows this session, so a page opened from now on has it in its first menu: one that comes later is there the next time. */
const shownElsewhere = (uid: string) => until(async () => ((await windows(ah)).find((w) => w.uid === uid)?.devices ?? []).length > 0, 10_000, 'the host knows the other device is there');

test('a menu keeps its lines where they stood when it opened: one that comes meanwhile is there the next time', { skip, timeout: 90_000 }, async () => {
  for (const [device, opts] of [['phone', devices['iPhone 15 Pro']], ['tablet', { viewport: { width: 1180, height: 820 }, isMobile: true, hasTouch: true }]] as const) {
    const parent = (await launch(ah, 'claude', ah.project, `Forked on a ${device}`)).uid;
    await say(ah, parent, 'Say something');
    // Another device has it open too: the menu says so in a heading above its lines.
    const other = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await (await other.newPage()).goto(`http://localhost:${ah.port}/#${parent}`, { waitUntil: 'networkidle' });
    await shownElsewhere(parent);
    const ctx = await browser.newContext({ ...opts });
    const page = await ctx.newPage();
    // When the page has been told of the fork: nothing it shows says so.
    await page.addInitScript(() => {
      const parse = JSON.parse;
      JSON.parse = (text, reviver) => {
        if (/"forks":1\b/.test(text)) (window as unknown as { told: boolean }).told = true;
        return parse(text, reviver);
      };
    });
    await page.goto(`http://localhost:${ah.port}/#${parent}`, { waitUntil: 'networkidle' });
    const more = page.getByRole('button', { name: 'More', exact: true }).first();
    await more.tap();
    const into = page.getByRole('menuitem', { name: 'Continue in' });
    await into.waitFor();
    await page.locator('.menu-section-label', { hasText: 'Also open on' }).waitFor();
    const still = () => page.waitForFunction(() => document.getAnimations().every((x) => x.playState !== 'running'));
    await still();
    const lines = () => page.locator('[role=menu]').first().evaluate((m) => [...m.querySelectorAll<HTMLElement>('[role^=menuitem]')].map((e) => `${e.innerText.split('\n')[0]} at ${Math.round(e.getBoundingClientRect().top)}`));
    const stood = await lines();
    assert.ok(!stood.some((l) => l.startsWith('Forks')), `${stood}`);
    const box = (await into.boundingBox())!;
    // That device closes it, and the session is forked: a line above goes, and one comes.
    await other.close();
    await until(async () => ((await windows(ah)).find((w) => w.uid === parent)?.devices ?? []).length < 2, 10_000, 'the host knows the other device left');
    const forked = await http(ah, 'POST', `/api/sessions/${parent}/fork`, { body: { name: `A copy on a ${device}` } });
    assert.ok(forked.status < 300, forked.body);
    await page.waitForFunction(() => (window as unknown as { told?: boolean }).told, null, { timeout: 10_000 });
    await page.evaluate(() => new Promise((f) => requestAnimationFrame(() => requestAnimationFrame(f))));
    assert.deepEqual(await lines(), stood, `${device}: nothing moved`);
    // Nor when the page settles around the button, scrolls, or the keyboard goes.
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('.session-head')!.style.marginTop = '26px';
      document.querySelector('.session-body')!.dispatchEvent(new Event('scroll', { bubbles: true }));
      visualViewport!.dispatchEvent(new Event('resize'));
      visualViewport!.dispatchEvent(new Event('scroll'));
    });
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: size.width, height: size.height + 40 });
    await page.evaluate(() => new Promise((f) => requestAnimationFrame(() => requestAnimationFrame(f))));
    if (device === 'tablet') assert.deepEqual(await lines(), stood, 'the menu stands where it stood');
    await page.setViewportSize(size);
    await page.evaluate(() => new Promise((f) => requestAnimationFrame(() => requestAnimationFrame(f))));
    // The finger that was on its way to a line lands on that line.
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await page.getByRole('menuitem', { name: 'Continue in Codex' }).waitFor({ timeout: 5000 });
    await page.reload({ waitUntil: 'networkidle' });
    await more.tap();
    await into.waitFor();
    // A phone has it in the menu, on whichever level; a wider screen may have it in the session's header instead.
    if (device === 'phone') assert.ok((await menuEntries(page)).all.includes('Forks'), 'phone: there the next time');
    else assert.ok((await lines()).some((l) => l.startsWith('Forks')) || (await page.getByRole('button', { name: /^Forks/ }).isVisible()), 'tablet: there the next time');
    await ctx.close();
  }
});

test('desktop: an open second level stays open, and in its place, when a heading above the first goes', { skip, timeout: 60_000 }, async () => {
  const parent = (await launch(ah, 'claude', ah.project, 'Open in two places')).uid;
  const url = `http://localhost:${ah.port}/#${parent}`;
  const other = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await (await other.newPage()).goto(url, { waitUntil: 'networkidle' });
  await shownElsewhere(parent);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  // When the page has been told that nobody else has it open: a menu that holds still doesn't say so.
  await page.addInitScript((uid) => {
    const parse = JSON.parse;
    JSON.parse = (text, reviver) => {
      const got = parse(text, reviver);
      const all = JSON.stringify(got)?.includes(uid) ? [got] : [];
      for (let at = all.pop(); at; at = all.pop()) {
        if (at.uid === uid && Array.isArray(at.devices)) (window as unknown as { alone: boolean }).alone = at.devices.length < 2;
        for (const v of Object.values(at)) if (v && typeof v === 'object') all.push(v);
      }
      return got;
    };
  }, parent);
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.locator('.session-head').getByRole('button', { name: 'More', exact: true }).click();
  await page.locator('.menu-section-label', { hasText: 'Also open on' }).waitFor();
  await openLevel(page, 'More');
  const last = page.getByRole('menuitem', { name: /^All commands/ });
  await last.waitFor();
  await page.waitForFunction(() => document.getAnimations().every((x) => x.playState !== 'running' || x.timeline !== document.timeline || x.effect?.getComputedTiming().endTime === Infinity));
  const lines = () => page.locator('[role=menu]').evaluateAll((menus) => menus.map((m) => [...m.querySelectorAll<HTMLElement>('[role^=menuitem]')].map((e) => `${e.innerText.split('\n')[0]} at ${Math.round(e.getBoundingClientRect().top)}`)));
  const stood = await lines();
  assert.equal(stood.length, 2, 'both levels are open');
  const box = (await last.boundingBox())!;
  await other.close();
  await until(async () => ((await windows(ah)).find((w) => w.uid === parent)?.devices ?? []).length < 2, 10_000, 'the host knows the other device left');
  await page.waitForFunction(() => (window as unknown as { alone?: boolean }).alone, null, { timeout: 10_000 });
  await page.evaluate(() => new Promise((f) => requestAnimationFrame(() => requestAnimationFrame(f))));
  // A level that closes does so a moment after the one before it moved.
  await page.waitForTimeout(300);
  assert.deepEqual(await lines(), stood, 'both levels, every line where it stood');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.locator('dialog.commands').waitFor({ timeout: 5000 });
  await ctx.close();
});

test("a sidebar row's menu has the same shape", { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open({ viewport: { width: 1440, height: 900 } });
  await page.locator('.side-row', { hasText: 'Many ways' }).first().click({ button: 'right' });
  await page.getByRole('menu', { name: 'Actions for Many ways' }).waitFor();
  const side = (await page.locator('.sidebar').boundingBox())!;
  assert.ok((await page.getByRole('menu', { name: 'Actions for Many ways' }).boundingBox())!.x >= side.x + side.width, 'beside the sidebar: it covers no other session');
  const { first, all } = await menuEntries(page);
  assert.ok(first.length <= 10, `${first}`);
  assert.deepEqual(first.slice(0, 5), ['Open', 'Rename session', 'Fork session…', 'Send to…', 'Pin']);
  assert.deepEqual([first.length, all.length], [9, 9], 'nine lines fit: nothing is a step further');
  assert.equal(first.at(-1), 'Terminate session');
  for (const item of ['Terminal', 'Open in new tab', 'Copy link']) assert.ok(all.includes(item), `${item}: ${all}`);
  assert.deepEqual(errors, []);
  await ctx.close();
});
