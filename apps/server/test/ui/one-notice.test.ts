// The cards for sessions you aren't looking at (web/Nudges.tsx): two or three take one card's room, fan out
// under a mouse, the keyboard or a tap, and are put away together. The real page on a disposable host; only what
// state its sessions are in is the test's (`turn`). AH_UI_SHOTS=<dir> keeps pictures.
import { SPENT_MS } from '../../web/spentKey.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type BrowserContextOptions, type Page } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { overHttp } from './overHttp.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = process.env.AH_UI_SHOTS;

let ah: Ah;
let browser: Browser;
let scratch: string;
let url: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-att-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  // A stand-in agent, named `claude` so ah detects it. It says nothing.
  const bin = join(scratch, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), '#!/bin/bash\nsleep 900\n');
  chmodSync(join(bin, 'claude'), 0o755);
  const saved = { dist: process.env.AH_DIST, path: process.env.PATH };
  process.env.AH_DIST = dist;
  process.env.PATH = `${bin}:${process.env.PATH}`;
  try {
    ah = await startAh({ auth: { mode: 'off' } });
  } finally {
    process.env.PATH = saved.path;
    if (saved.dist === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved.dist;
  }
  ah.tmux('new-session', '-d', '-s', 'it', '-n', 'zz-idle');
  url = `http://localhost:${ah.port}/`;
  browser = await chromium.launch({ executablePath: CHROME });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  for (const x of ['orbit', 'atlas', 'studio', 'harbour', 'meadow']) ah.tmux('new-window', '-d', '-t', 'it', '-n', x, 'claude');
  for (const x of ['orbit', 'atlas', 'studio', 'harbour', 'meadow']) await uidOf(x);
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const uidOf = async (name: string) => {
  let uid = '';
  await until(async () => (uid = (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.title === name || w.name === name)?.uid ?? ''), 20_000, name);
  return uid;
};
/** The page, its sessions' states steered by the test (`turn`): the host's own list with other words in it, and a clock that can go ahead. */
async function steered(options: BrowserContextOptions, hash = '') {
  const ctx = await browser.newContext(options);
  await overHttp(ctx);
  await ctx.addInitScript(() => {
    const w = window as any;
    const real = Date.now.bind(Date);
    w.ahead = 0;
    Date.now = () => real() + w.ahead;
    const Own = window.EventSource;
    const states: Record<string, string> = (w.states = {});
    let last = '';
    let host = '';
    const told = new Set<(e: MessageEvent) => void>();
    const list = (data: string) => {
      const s = JSON.parse(data);
      host ||= s.hostname;
      for (const x of s.windows ?? []) x.status = states[x.title] ?? 'idle';
      return JSON.stringify(s).replaceAll(JSON.stringify(host), '"house"');
    };
    const say = (data: string) => new MessageEvent('state', { data: list(data) });
    // The page asks for it by itself too, after its clock has jumped.
    const ask = window.fetch.bind(window);
    window.fetch = async (u, o) => {
      const r = await ask(u, o);
      return r.ok && /\/api\/state$/.test(String(u instanceof Request ? u.url : u)) ? new Response(list(await r.text()), r) : r;
    };
    w.EventSource = class extends Own {
      constructor(u: string | URL) {
        super(String(u).replace('?delta=1', ''));
      }
      addEventListener(type: string, fn: any, o?: any) {
        // After the whole list come the fields that changed, its sessions among them.
        if (type === 'patch')
          return super.addEventListener(type, (e: any) => {
            last = JSON.stringify({ ...JSON.parse(last), ...JSON.parse(e.data) });
            fn(new MessageEvent(type, { data: list(e.data) }));
          }, o);
        if (type !== 'state') return super.addEventListener(type, fn, o);
        told.add(fn);
        super.addEventListener(type, (e: any) => fn(say((last = e.data))), o);
      }
    };
    w.turn = (to: Record<string, string>, ahead = 0) => {
      w.ahead += ahead;
      Object.assign(states, to);
      for (const fn of told) fn(say(last));
    };
    localStorage.setItem('ah.view', 'gui');
  });
  const page = await ctx.newPage();
  await page.goto(url + hash, { waitUntil: 'domcontentloaded' });
  await page.getByText('zz-idle').first().waitFor({ state: 'attached', timeout: 20_000 });
  await page.waitForTimeout(1200);
  return { ctx, page };
}
const turn = (page: Page, to: Record<string, string>, ahead = 0) => page.evaluate(([to, ahead]) => (window as any).turn(to, ahead), [to, ahead] as const);
/** They work, stop, and have stayed done for a while; `needs` ask. One after the other, the last newest. */
async function finish(page: Page, names: string[], needs: string[] = []) {
  await turn(page, Object.fromEntries([...names, ...needs].map((x) => [x, 'busy'])), 200_000);
  for (const x of needs) await turn(page, { [x]: 'waiting' });
  for (const x of names) await turn(page, { [x]: 'attention' });
  // The page takes the last of it in before its clock goes on.
  await page.waitForTimeout(400);
  await turn(page, {}, 31_000);
}

const WIDE: BrowserContextOptions = { viewport: { width: 1280, height: 900 } };
const PHONE: BrowserContextOptions = { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true };
const cards = (page: Page) => page.locator('.nudge');
const card = (page: Page, name: string) => page.locator('.nudge', { hasText: name });
const names = (page: Page) => page.locator('.nudge-title').allInnerTexts();
const box = async (page: Page, what = '.nudge-stack') => (await page.locator(what).first().boundingBox())!;
const none = (page: Page) => page.locator('.nudge-stack').waitFor({ state: 'detached', timeout: 10_000 });
/** Everything there has stopped moving. */
const still = async (page: Page) => {
  await page.waitForTimeout(60);
  await page.locator('.nudge-stack').evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {}))));
};
const fanned = async (page: Page) => (await page.locator('.nudge-stack[data-fan]').count()) === 1;
/** The buttons in it as a screen reader has them: the browser's own tree, which leaves out what's `inert`. */
async function heard(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.nudge-stack' });
  const { nodes } = await cdp.send('Accessibility.queryAXTree', { nodeId, role: 'button' });
  await cdp.detach();
  return nodes.filter((n) => !n.ignored).map((n) => String(n.name?.value));
}
async function at(o: BrowserContextOptions, fn: (page: Page) => Promise<void>) {
  const { ctx, page } = await steered(o);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await fn(page);
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
}

for (const [where, o] of [['a window', WIDE], ['a phone', PHONE]] as const) {
  test(`${where}: three that finish take one card's room, say so, and go together`, { skip, timeout: 60_000 }, () =>
    at(o, async (page) => {
      await finish(page, ['orbit']);
      await cards(page).waitFor();
      await still(page);
      const one = (await box(page)).height;
      await none(page);
      await finish(page, ['orbit', 'atlas', 'studio']);
      await until(async () => (await cards(page).count()) === 3, 5000, 'three');
      await still(page);
      const three = (await box(page)).height;
      assert.ok(three > one && three <= one + 20, `one card is ${one} high, three are ${three}`);
      assert.match(await cards(page).first().innerText(), /3 finished/);
      await none(page);
    }));

  test(`${where}: × puts the whole stack away, and says nothing`, { skip, timeout: 60_000 }, () =>
    at(o, async (page) => {
      await finish(page, ['orbit', 'studio'], ['atlas']);
      await until(async () => (await cards(page).count()) === 3, 5000, 'three');
      // There long enough to be what's meant.
      await page.waitForTimeout(500);
      // Pressed where it stands, before a mouse on it has fanned them out.
      await cards(page).first().locator('.nudge-x').dispatchEvent('click', { detail: 1 });
      await page.waitForTimeout(500);
      assert.deepEqual([await names(page), await page.locator('.toast').allInnerTexts()], [[], []], 'none is left, and no toast');
    }));
}

test('one that needs you is in front of those that finished, and a third of them doesn’t push it out, but counts', { skip, timeout: 60_000 }, () =>
  at(WIDE, async (page) => {
    await finish(page, ['orbit', 'studio', 'harbour'], ['atlas']);
    await until(async () => (await cards(page).count()) === 3, 5000, 'three');
    assert.equal((await names(page))[0], 'atlas');
    assert.match(await cards(page).first().innerText(), /1 needs you\s*3 finished/);
  }));

test('the mouse on it fans them out: the front one stays, the others stand free above it, nothing goes by itself; it folds as the mouse leaves, and on Escape', { skip, timeout: 60_000 }, () =>
  at(WIDE, async (page) => {
    await finish(page, ['orbit', 'studio'], ['atlas']);
    await until(async () => (await cards(page).count()) === 3, 5000, 'three');
    await still(page);
    const before = await box(page, '.nudge');
    await card(page, 'atlas').locator('.nudge-title').hover();
    await until(() => fanned(page), 3000, 'fanned');
    await still(page);
    assert.deepEqual(await box(page, '.nudge'), before, 'the front one is where it was');
    const tops = await cards(page).evaluateAll((all) => all.map((c) => c.getBoundingClientRect()).map((r) => [r.top, r.bottom]));
    assert.ok(tops[1][1] <= tops[0][0] && tops[2][1] <= tops[1][0], `one above the other: ${JSON.stringify(tops)}`);
    await page.waitForTimeout(5000);
    assert.equal(await cards(page).count(), 3, 'its time stands still');
    await page.keyboard.press('Escape');
    await until(async () => !(await fanned(page)), 3000, 'folded by Escape');
    await page.mouse.move(400, 300);
    await page.waitForTimeout(400);
    await card(page, 'atlas').locator('.nudge-title').hover();
    await until(() => fanned(page), 3000, 'fanned again');
    await page.mouse.move(400, 300);
    await until(async () => !(await fanned(page)), 3000, 'folded as the mouse left');
    await until(async () => (await cards(page).count()) === 1, 8000, 'the finished ones went');
    assert.deepEqual(await names(page), ['atlas'], 'the one that needs you stays');
  }));

for (const [name, options] of [['phone', PHONE], ['desktop', WIDE]] as const)
  test(`${name}: the one behind stands past the front one, by an edge you can see and tap`, { skip, timeout: 60_000 }, () =>
    at(options, async (page) => {
      await finish(page, ['orbit', 'studio']);
      await until(async () => (await cards(page).count()) === 2, 5000, 'two');
      await still(page);
      const past = await cards(page).evaluateAll((all) => {
        const [front, behind] = all.map((c) => c.getBoundingClientRect());
        return Math.max(front!.top - behind!.top, behind!.bottom - front!.bottom);
      });
      assert.ok(Math.abs(past - 9) < 1, `${past} px past it`);
    }));

test('Escape while they’re fanned out folds them and goes no further: the agent behind goes on; the next one stops it', { skip, timeout: 60_000 }, () =>
  at(WIDE, async (page) => {
    const orbit = await uidOf('orbit');
    const stops: string[] = [];
    page.on('request', (r) => { if (r.method() === 'POST' && r.url().includes(`/sessions/${orbit}/`) && !/\/(draft|seen|here)$/.test(r.url())) stops.push(r.url().split('/').pop()!); });
    await turn(page, { orbit: 'busy' });
    await page.evaluate((u) => void (location.hash = `${u}?view=gui`), orbit);
    const words = page.locator('.composer textarea');
    await words.waitFor({ timeout: 15_000 });
    await finish(page, ['studio'], ['atlas']);
    await turn(page, { orbit: 'busy' });
    await until(async () => (await cards(page).count()) === 2, 5000, 'two');
    await words.click();
    // The page has it at work: this key would stop it.
    await page.locator('.send-btn.stop').waitFor({ timeout: 5000 });
    await card(page, 'atlas').locator('.nudge-title').hover();
    await until(() => fanned(page), 3000, 'fanned');
    const before = stops.length;
    await page.keyboard.press('Escape');
    await until(async () => !(await fanned(page)), 3000, 'folded');
    await page.waitForTimeout(600);
    assert.deepEqual(stops.slice(before), [], 'the agent heard nothing of it');
    assert.ok(await words.evaluate((el) => el === document.activeElement), 'the keyboard is where it was');
    // One within a moment of the key that folded them would be its second press, and stops nothing (web/spentKey.ts).
    await page.waitForTimeout(SPENT_MS);
    await page.keyboard.press('Escape');
    await until(() => stops.length > before, 5000, 'the next one stops it');
  }));

test('only what needs you has the accent on Open; one that finished is outlined, alone and in front of a stack', { skip, timeout: 60_000 }, () =>
  at(WIDE, async (page) => {
    const looks = () => cards(page).evaluateAll((all) => all.map((c) => { const s = getComputedStyle(c.querySelector('.nudge-open')!); return s.backgroundColor === 'rgba(0, 0, 0, 0)' && s.boxShadow !== 'none' ? 'outlined' : 'filled'; }));
    await finish(page, ['orbit']);
    await cards(page).waitFor();
    assert.deepEqual(await looks(), ['outlined']);
    await none(page);
    await finish(page, ['orbit', 'studio']);
    await until(async () => (await cards(page).count()) === 2, 5000, 'two');
    assert.equal((await looks())[0], 'outlined');
    await turn(page, { atlas: 'busy' });
    await turn(page, { atlas: 'waiting' });
    await until(async () => (await names(page))[0] === 'atlas', 3000, 'atlas is in front');
    assert.equal((await looks())[0], 'filled');
  }));

test('a tap fans them out below the front one; × there puts away that one; a tap elsewhere folds', { skip, timeout: 60_000 }, () =>
  at(PHONE, async (page) => {
    await finish(page, ['orbit', 'studio'], ['atlas']);
    await until(async () => (await cards(page).count()) === 3, 5000, 'three');
    await still(page);
    const before = await box(page, '.nudge');
    await card(page, 'atlas').locator('.nudge-title').tap();
    await until(() => fanned(page), 3000, 'fanned');
    await still(page);
    assert.deepEqual(await box(page, '.nudge'), before, 'the front one is where it was');
    assert.ok((await card(page, 'studio').boundingBox())!.y >= before.y + before.height, 'below it');
    await card(page, 'studio').getByRole('button', { name: 'Dismiss' }).tap();
    await until(async () => (await cards(page).count()) === 2, 3000, 'that one');
    assert.deepEqual(await names(page), ['atlas', 'orbit']);
    await page.touchscreen.tap(200, 700);
    await until(async () => !(await fanned(page)), 3000, 'folded');
  }));

test('the keyboard in it fans them out, and Tab reaches every Open and ×', { skip, timeout: 60_000 }, () =>
  at(WIDE, async (page) => {
    await finish(page, ['orbit', 'studio'], ['atlas']);
    await until(async () => (await cards(page).count()) === 3, 5000, 'three');
    const more = page.getByRole('button', { name: /^atlas\. 1 needs you, 2 finished/ });
    assert.equal(await more.getAttribute('aria-expanded'), 'false');
    assert.deepEqual(await heard(page), ['atlas. 1 needs you, 2 finished. Show each', 'Open', 'Dismiss all 3'], 'folded, it’s one thing');
    await page.keyboard.press('Shift');
    await cards(page).first().getByRole('button', { name: 'Open' }).focus();
    await until(() => fanned(page), 3000, 'fanned');
    const reached: string[] = [];
    for (let i = 0; i < 6; i++) {
      reached.push(await page.evaluate(() => `${document.activeElement?.closest('.nudge')?.querySelector('.nudge-title')?.textContent} ${document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent}`));
      await page.keyboard.press('Tab');
    }
    assert.deepEqual(reached, ['atlas Open', 'atlas Dismiss', 'studio Open', 'studio Dismiss', 'orbit Open', 'orbit Dismiss']);
    assert.equal(await page.locator('.nudge-stack').getByRole('listitem').count(), 3);
    assert.deepEqual(await heard(page), ['Open', 'Dismiss', 'Open', 'Dismiss', 'Open', 'Dismiss']);
  }));

test('one that comes while they’re fanned out joins at the end and moves none', { skip, timeout: 60_000 }, () =>
  at(WIDE, async (page) => {
    await finish(page, ['orbit', 'studio'], ['atlas']);
    await until(async () => (await cards(page).count()) === 3, 5000, 'three');
    await card(page, 'atlas').locator('.nudge-title').hover();
    await until(() => fanned(page), 3000, 'fanned');
    await still(page);
    const places = () => cards(page).evaluateAll((all) => all.slice(0, 3).map((c) => [c.querySelector('.nudge-title')!.textContent, Math.round(c.getBoundingClientRect().top)]));
    const before = await places();
    await turn(page, { harbour: 'busy' });
    await turn(page, { harbour: 'waiting' });
    await until(async () => (await cards(page).count()) === 4, 3000, 'the fourth');
    await still(page);
    assert.deepEqual(await places(), before);
    await page.mouse.move(400, 300);
    await until(async () => (await names(page)).join() === 'harbour,atlas,studio', 5000, 'in order, and three, once folded');
  }));

test('five that finish are three cards that say five; fanned out the rest is a line that goes to the Inbox, and the stack with it', { skip, timeout: 60_000 }, () =>
  at(WIDE, async (page) => {
    await page.evaluate(() => void (location.hash = 'settings'));
    await finish(page, ['orbit', 'atlas', 'studio', 'harbour', 'meadow']);
    await until(async () => (await cards(page).count()) === 3, 5000, 'three cards');
    await still(page);
    assert.match(await cards(page).first().innerText(), /5 finished/);
    assert.deepEqual(await heard(page), ['meadow. 5 finished. Show each', 'Open', 'Dismiss all 5']);
    const front = await box(page, '.nudge');
    const folded = await box(page);
    assert.ok(folded.height <= front.height + 20, `folded, the line takes no room: ${folded.height}`);
    await card(page, 'meadow').locator('.nudge-title').hover();
    await until(() => fanned(page), 3000, 'fanned');
    await still(page);
    assert.deepEqual(await names(page), ['meadow', 'harbour', 'studio']);
    assert.equal((await box(page, '.nudge')).y, front.y, 'the front one stays');
    const more = page.getByRole('button', { name: '2 more in the Inbox' });
    const [line, last, all] = [(await more.boundingBox())!, (await cards(page).nth(2).boundingBox())!, await box(page)];
    assert.ok(line.y + line.height <= last.y && line.y >= all.y - 1, 'past the last card, in the stack');
    assert.equal((await heard(page)).at(-1), '2 more in the Inbox');
    // One put away: the next takes the end, and the line counts on.
    await cards(page).nth(1).getByRole('button', { name: 'Dismiss' }).click();
    await until(async () => (await names(page)).join() === 'meadow,studio,atlas', 3000, 'the next one joins at the end');
    await page.getByRole('button', { name: '1 more in the Inbox' }).click();
    await none(page);
    assert.match(await page.evaluate(() => location.hash), /^(#(inbox)?)?$/);
    await page.locator('h1, h2', { hasText: 'Inbox' }).first().waitFor();
  }));

test('× on the stack takes every one it counts; one that comes as you press stays', { skip, timeout: 60_000 }, () =>
  at(PHONE, async (page) => {
    await finish(page, ['orbit', 'atlas', 'studio', 'meadow']);
    await until(async () => (await cards(page).count()) === 3, 5000, 'three cards, for four');
    await turn(page, { harbour: 'busy' });
    await page.waitForTimeout(600);
    const x = (await cards(page).first().locator('.nudge-x').boundingBox())!;
    // It lands just before the finger does.
    await turn(page, { harbour: 'waiting' });
    await until(async () => (await names(page))[0] === 'harbour', 2000, 'harbour is in front');
    await page.touchscreen.tap(x.x + x.width / 2, x.y + x.height / 2);
    await page.waitForTimeout(600);
    assert.deepEqual(await names(page), ['harbour'], 'the four that stood there went, and it stays');
    assert.equal(await page.locator('.nudge-stack').evaluate((el) => (el as HTMLElement).style.transform), '');
    await page.touchscreen.tap(x.x + x.width / 2, x.y + x.height / 2);
    await none(page);
  }));

test('a swipe on the stack takes what stood there as the finger came down', { skip, timeout: 60_000 }, () =>
  at(PHONE, async (page) => {
    await finish(page, ['orbit', 'atlas']);
    await until(async () => (await cards(page).count()) === 2, 5000, 'two');
    await turn(page, { harbour: 'busy' });
    await page.waitForTimeout(600);
    const f = await box(page, '.nudge');
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: f.x + 90 + x, y: f.y + 20 }] });
    await touch('touchStart');
    for (const x of [20, 60, 110]) await touch('touchMove', x);
    await turn(page, { harbour: 'waiting' });
    await until(async () => (await names(page))[0] === 'harbour', 2000, 'harbour came');
    for (const x of [160, 210, 260]) await touch('touchMove', x);
    await touch('touchEnd');
    await page.waitForTimeout(900);
    assert.deepEqual(await names(page), ['harbour']);
    assert.ok(Math.abs((await box(page, '.nudge')).x - f.x) < 1, 'in its place');
  }));

test('a card that goes under the mouse leaves nothing behind: later the keyboard’s stack folds, and goes by itself', { skip, timeout: 60_000 }, () =>
  at(WIDE, async (page) => {
    await turn(page, { atlas: 'busy' });
    await turn(page, { atlas: 'waiting' });
    await cards(page).waitFor();
    await still(page);
    await card(page, 'atlas').locator('.nudge-title').hover();
    await page.waitForTimeout(200);
    // Answered elsewhere, the mouse still there.
    await turn(page, { atlas: 'busy' });
    await none(page);
    await page.mouse.move(400, 300);
    await finish(page, ['orbit', 'studio']);
    await until(async () => (await cards(page).count()) === 2, 5000, 'two');
    await page.keyboard.press('Shift');
    await cards(page).first().getByRole('button', { name: 'Open' }).focus();
    await until(() => fanned(page), 3000, 'fanned');
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await until(async () => !(await fanned(page)), 3000, 'folded');
    await none(page);
  }));

test('a press on Open as another card takes the front opens neither; a moment later it opens the one you read', { skip, timeout: 60_000 }, () =>
  at(PHONE, async (page) => {
    await turn(page, { atlas: 'busy', orbit: 'busy' });
    await turn(page, { atlas: 'waiting' });
    await cards(page).waitFor();
    await page.waitForTimeout(600);
    const open = (await cards(page).first().getByRole('button', { name: 'Open' }).boundingBox())!;
    const hash = () => page.evaluate(() => location.hash);
    const before = await hash();
    await turn(page, { orbit: 'waiting' });
    await until(async () => (await names(page))[0] === 'orbit', 2000, 'orbit is in front');
    await page.touchscreen.tap(open.x + open.width / 2, open.y + open.height / 2);
    await page.waitForTimeout(200);
    assert.equal(await hash(), before, 'meant for the one before');
    await page.waitForTimeout(500);
    await page.touchscreen.tap(open.x + open.width / 2, open.y + open.height / 2);
    await until(async () => (await hash()) !== before, 3000, 'opened');
    assert.ok((await hash()).includes(await uidOf('orbit')), 'the one in front');
  }));

test('with Reduce Motion they are fanned out at once, without sliding', { skip, timeout: 60_000 }, () =>
  at({ ...WIDE, reducedMotion: 'reduce' }, async (page) => {
    await finish(page, ['orbit', 'studio'], ['atlas']);
    await until(async () => (await cards(page).count()) === 3, 5000, 'three');
    await card(page, 'atlas').locator('.nudge-title').hover();
    await until(() => fanned(page), 3000, 'fanned');
    assert.equal(await page.locator('.nudge-stack').evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition && ['translate', 'scale'].includes(a.transitionProperty)).length), 0);
  }));

for (const [where, o] of [['a window', WIDE], ['a phone', PHONE]] as const)
  test(`${where}: a worker's finish is its supervisor's to hear, and isn't counted; that it needs you is told, and with nobody over it its finish is too`, { skip, timeout: 60_000 }, async () => {
    /** Set, and in the list the page gets. */
    const supervise = async (name: string, by: Record<string, unknown>) => {
      const uid = await uidOf(name);
      assert.equal((await http(ah, 'PUT', `/api/sessions/${uid}/supervision`, { body: by })).status, 200);
      const listed = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid).supervision ?? {};
      await until(async () => ((has) => Object.entries(by).every(([k, v]) => (has[k] ?? null) === v))(await listed()), 10_000, `${name} supervised`);
    };
    const chief = await uidOf('atlas');
    try {
      await supervise('atlas', { role: 'chief' });
      for (const x of ['orbit', 'studio', 'meadow']) await supervise(x, { role: 'worker', managedBy: chief, muteAlerts: true });
      await at(o, async (page) => {
        await finish(page, ['orbit', 'studio', 'atlas', 'harbour'], ['meadow']);
        await cards(page).first().waitFor();
        await still(page);
        if (SHOTS) await page.screenshot({ path: join(SHOTS, `workers-${where.replace('a ', '')}.png`) });
        const [front, ...others] = await names(page);
        assert.deepEqual([front, ...others.sort()], ['meadow', 'atlas', 'harbour'], 'a worker that needs you, the supervisor itself, and one with none');
        assert.match(await cards(page).first().innerText(), /1 needs you\s*2 finished/);
      });
      await supervise('orbit', { managedBy: null });
      await at(o, async (page) => {
        await finish(page, ['orbit', 'studio']);
        await cards(page).first().waitFor();
        assert.deepEqual(await names(page), ['orbit']);
      });
    } finally {
      for (const x of ['orbit', 'studio', 'meadow', 'atlas']) await supervise(x, { role: null, managedBy: null, muteAlerts: null });
    }
  });
