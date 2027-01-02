// What opens is one shape that grows out of what was pressed (web/styles.css .opens): its ground goes about 2 % past its
// place and back, what's in it stands still, and a line takes a press from the first moment, uncovered or not. What
// closes is gone at once. And an answer to a request lights up where it's pressed, and never moves (web/pressLight.ts).
// Real page → disposable host, stand-in agents. AH_SPRING_SHOTS=<dir> also writes each opening, 30 ms by 30 ms.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { devices, type Browser, type BrowserContextOptions, type Locator, type Page } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { ASKS } from './asks.ts';
import { chrome, reviewHost, shotsDir, type ReviewHost } from './reviewHost.ts';
import { omarchyVars, type OmarchyPalette } from '../../web/theme.ts';
import { contrast as apart } from '../../web/statusColors.ts';
import { DUR, EASE, spring, SPRINGS } from '../../web/motion.ts';

const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_SPRING_SHOTS');
const desktop: BrowserContextOptions = { viewport: { width: 1280, height: 860 } };
const phone: BrowserContextOptions = { ...devices['iPhone 15 Pro'], viewport: { width: 390, height: 844 } };
const T = { skip, timeout: 90_000 };
const SAYS = `Two pull requests since yesterday.

- **#1 Gift cards** (at checkout). Paid in part or in full.
- **#2 Emails:** they link to the new checkout.

The first is ready.`;

let host: ReviewHost;
before(async () => {
  if (skip) return;
  host = await reviewHost(undefined, { agent: true, says: SAYS });
});
after(() => host?.stop());

/** Till the part is here that lights an answer up: it comes with the menus, once the page is idle. */
async function whole(page: Page) {
  const part = await page.waitForFunction(() => performance.getEntriesByType('resource').find((e) => /\/AhMenuView-[^/]*\.js$/.test(e.name))?.name, null, { timeout: 20_000 });
  await page.evaluate(async (url) => void (await import(url!)), await part.jsonValue());
}

async function open(options: BrowserContextOptions, theme = 'dark') {
  const { ctx, page, errors } = await host.open(options, host.agentUid!, theme);
  await page.locator('.gui .msg').first().waitFor({ timeout: 20_000 });
  const box = page.getByRole('form', { name: 'Message composer' });
  await box.getByPlaceholder(/^Message/).waitFor();
  // What the box opens is fetched once the page is idle.
  await page.waitForTimeout(1200);
  await whole(page);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Animation.enable');
  /** 1 is full speed. */
  const speed = (playbackRate: number) => cdp.send('Animation.setPlaybackRate', { playbackRate });
  const press = (l: Locator) => (options === desktop ? l.click() : l.tap());
  return { ctx, page, errors, box, speed, press };
}
type Open = Awaited<ReturnType<typeof open>>;

type Look = { t: number; top: number; bottom: number; left: number; right: number; round: number; first: number[]; seen: string; wrong: string[]; cut: string[] };
/** Its way, stopped every 10 ms of it: where its ground is, how round, where its first line stands, and which lines a press on them doesn't reach. */
const way = (frame: Locator) =>
  frame.evaluate((el): Look[] => {
    const all = el.getAnimations({ subtree: true }).filter((a) => a.effect!.getComputedTiming().endTime !== Infinity);
    const end = Math.max(...all.map((a) => Number(a.effect!.getComputedTiming().endTime)));
    all.forEach((a) => a.pause());
    const rows = [...el.querySelectorAll<HTMLElement>('button, [role^="menuitem"], [role="option"], b')].filter((r) => r.offsetHeight > 8);
    const row = rows[0];
    // Every word in it, where it stands.
    const words: Array<[string, DOMRect]> = [];
    for (const all = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); all.nextNode(); ) {
      const range = document.createRange();
      range.selectNodeContents(all.currentNode);
      if (all.currentNode.textContent!.trim()) words.push([all.currentNode.textContent!, range.getBoundingClientRect()]);
    }
    return Array.from({ length: Math.ceil(end / 10) + 1 }, (_, i) => Math.min(i * 10, end - 0.01)).map((t) => {
      all.forEach((a) => (a.currentTime = t));
      const [f, g, r] = [el.getBoundingClientRect(), getComputedStyle(el, '::before'), row.getBoundingClientRect()];
      const inner = getComputedStyle([...el.children].find((part) => part.contains(row))!);
      const on = { top: f.top + parseFloat(g.top), bottom: f.bottom - parseFloat(g.bottom), left: f.left + parseFloat(g.left), right: f.right - parseFloat(g.right) };
      return {
        t,
        ...on,
        round: parseFloat(g.borderTopLeftRadius),
        first: [r.x, r.y, r.width, r.height],
        seen: `${inner.opacity} ${inner.transform} ${inner.scale} ${inner.filter}`,
        cut: words.filter(([, w]) => w.width > 1 && (w.left < on.left - 0.5 || w.right > on.right + 0.5)).map(([text]) => text),
        wrong: rows.flatMap((line) => {
          const b = line.getBoundingClientRect();
          const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
          const at = document.elementFromPoint(x, y);
          const scrolled = line.parentElement!.closest<HTMLElement>('.opens > *')!.getBoundingClientRect();
          if (y < scrolled.top || y > scrolled.bottom) return [];
          return line.contains(at) ? [] : [`${line.textContent}: ${at?.className}`];
        }),
      };
    });
  });

/** Opens it slowly enough to be looked at on its way. */
async function opened(on: Open, button: Locator, frame: Locator) {
  await on.speed(0.02);
  await on.press(button);
  await frame.waitFor();
  const seen = await way(frame);
  await on.speed(1);
  return seen;
}
const lastOf = <V>(all: V[]) => all[all.length - 1];
/** Its contents stand where they'll rest and look as they will from the first frame on, and take a press. */
function stands(seen: Look[], name: string) {
  for (const s of seen) {
    assert.ok(s.first.every((v, i) => Math.abs(v - lastOf(seen).first[i]) < 1), `${name}, ${s.t} ms: its first line is at ${s.first}, and ends at ${lastOf(seen).first}`);
    assert.equal(s.seen, '1 none none none', `${name}, ${s.t} ms: only uncovered`);
    assert.deepEqual(s.wrong, [], `${name}, ${s.t} ms: every line takes a press, uncovered or not`);
  }
  assert.ok(lastOf(seen).t <= 400, `${name}: there within 400 ms, not ${lastOf(seen).t}`);
  // To be read by 150 ms, and at rest by 340: no further from its place than a hair.
  const [from, rest, size] = [seen[0], lastOf(seen), (s: Look) => Math.sqrt((s.bottom - s.top) * (s.right - s.left))];
  const gone = (t: number) => (size(seen.find((s) => s.t >= t)!) - size(from)) / (size(rest) - size(from));
  assert.ok(gone(150) > 0.85 && Math.abs(gone(340) - 1) < 0.01, `${name}: ${gone(150)} of it at 150 ms, ${gone(340)} at 340`);
}
const passes = (part: number, name: string) => assert.ok(part >= 0.01 && part <= 0.04, `${name}: ${(100 * part).toFixed(1)} % past its place`);

async function film(on: Open, frame: Locator, name: string) {
  if (!shots) return;
  const clip = await frame.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.max(0, r.x - 24), y: Math.max(0, r.y - 60), width: Math.min(innerWidth, r.width + 48), height: r.height + 140 };
  });
  for (let t = 0; t <= 360; t += 30) {
    await frame.evaluate((el, t) => el.getAnimations({ subtree: true }).forEach((a) => (a.pause(), (a.currentTime = t))), t);
    await on.page.screenshot({ path: join(shots, `${name}-${String(t).padStart(3, '0')}.png`), clip });
  }
}

/** What's painted down a line on the screen, one color a CSS pixel. */
async function painted(page: Page, x: number, from: number, to: number): Promise<string[]> {
  const png = await page.screenshot();
  return page.evaluate(async ({ src, x, from, to }) => {
    const img = Object.assign(new Image(), { src });
    await img.decode();
    const at = img.width / innerWidth;
    const ink = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height }).getContext('2d')!;
    ink.drawImage(img, 0, 0);
    return Array.from({ length: Math.round(to - from) }, (_, i) => [...ink.getImageData(Math.round(x * at), Math.round((from + i + 0.5) * at), 1, 1).data].slice(0, 3).join(' '));
  }, { src: `data:image/png;base64,${png.toString('base64')}`, x, from, to });
}

for (const [name, options] of [['desktop', desktop], ['phone', phone]] as const)
  test(`${name}: what the box opens grows up out of its edge, a little past its place and back; what's in it stands still`, T, async () => {
    const on = await open(options);
    for (const [what, button] of [['+', on.box.getByRole('button', { name: 'Add to message' })], ['the settings', on.box.getByRole('button', { name: /^Session settings/ })]] as const) {
      if (!(await button.count())) continue;
      const box = (await on.box.boundingBox())!;
      const lid = on.box.locator('.popover.up');
      const seen = await opened(on, button, lid);
      stands(seen, what);
      const [first, rest] = [seen[0], lastOf(seen)];
      assert.ok(Math.abs(first.top - box.y) < 1, `${what} sets out from the box's edge: ${first.top}, ${box.y}`);
      const height = box.y - (await lid.boundingBox())!.y;
      passes((box.y - height - Math.min(...seen.map((s) => s.top))) / height, what);
      assert.ok(Math.abs(rest.top - (box.y - height)) < 3, `${what} rests at its place`);
      for (const s of seen) {
        // On the box, as wide, and never less round: its ground goes on behind it as far as the box's corners are round.
        assert.ok(s.bottom >= box.y + s.round - 0.5 && Math.abs(s.left - box.x) < 0.5 && Math.abs(s.right - box.x - box.width) < 0.5, `${what}, ${s.t} ms: ${JSON.stringify({ s, box })}`);
        assert.ok(s.round === 24 && s.bottom - s.top >= 24, `${what}, ${s.t} ms: round`);
      }
      // As it's painted, on its way: one color from under its corner down to the box's bottom line, at both sides.
      await lid.evaluate((el) => el.getAnimations({ subtree: true }).forEach((a) => (a.pause(), (a.currentTime = 80))));
      const top = Math.ceil(seen.find((s) => s.t === 80)!.top);
      for (const x of [box.x + 3, box.x + box.width - 3]) {
        const colors = [...new Set(await painted(on.page, x, top + 26, box.y + 26))];
        assert.equal(colors.length, 1, `${what}: nothing shows between it and the box at ${x}: ${colors}`);
      }
      await film(on, lid, `${name}-${what === '+' ? 'plus' : 'settings'}`);
      await on.page.keyboard.press('Escape');
      await lid.waitFor({ state: 'detached' });
    }
    assert.deepEqual(on.errors, []);
    await on.ctx.close();
  });

test('desktop: a menu, a pull request’s card and the reactions grow out of what was pressed too, and no word is cut off at a side', T, async () => {
  const on = await open(desktop);
  const { page } = on;
  const words = page.locator('.gui .msg.agent li.point').first();
  // How big each sets out; 0 is as wide as it gets, so that no word in it is cut off at a side on its way.
  const cases: Array<[string, Locator, Locator, [number, number], (() => Promise<void>)?]> = [
    ['menu', page.locator('.session-head').getByRole('button', { name: 'More', exact: true }), page.locator('.ah-menu-popover'), [0, 28]],
    ['card', page.locator('.gui a.pull-chip').first(), page.locator('.pull-card'), [0, 28]],
    ['reactions', page.locator('.block-acts').getByRole('button', { name: 'React' }), page.locator('.reaction-bar'), [46, 46], () => words.hover({ position: { x: 24, y: 8 } })],
  ];
  for (const [what, button, frame, start, ready] of cases) {
    await ready?.();
    const b = (await button.boundingBox())!;
    const seen = await opened(on, button, frame);
    stands(seen, what);
    const [first, rest] = [seen[0], lastOf(seen)];
    const [w, h] = [first.right - first.left, first.bottom - first.top];
    assert.ok(Math.abs(w - (start[0] || rest.right - rest.left)) < 1 && Math.abs(h - start[1]) < 1, `${what} sets out small: ${w} × ${h}`);
    if (!start[0]) for (const s of seen) assert.deepEqual(s.cut, [], `${what}, ${s.t} ms: cut off at a side`);
    // Beside what was pressed: no further from it than the gap between them.
    const away = Math.max(first.left - b.x - b.width, b.x - first.right, first.top - b.y - b.height, b.y - first.bottom);
    assert.ok(away <= 14, `${what} sets out at its button, ${away} px away`);
    const long = (s: Look) => (start[0] ? s.right - s.left : s.bottom - s.top);
    passes((Math.max(...seen.map(long)) - long(rest)) / (long(rest) - long(first)), what);
    await film(on, frame, `desktop-${what}`);
    await page.keyboard.press('Escape');
    await frame.waitFor({ state: 'detached' });
  }
  assert.deepEqual(on.errors, []);
  await on.ctx.close();
});

for (const [name, options] of [['desktop', desktop], ['phone', phone]] as const)
  test(`${name}: with Reduce Motion nothing moves, it fades in 120 ms`, T, async () => {
    const on = await open({ ...options, reducedMotion: 'reduce' });
    const lid = on.box.locator('.popover.up');
    await on.speed(0.02);
    await (name === 'phone' ? on.box.getByRole('button', { name: 'Add to message' }).tap() : on.box.getByRole('button', { name: 'Add to message' }).click());
    await lid.waitFor();
    const all = await lid.evaluate((el) => el.getAnimations({ subtree: true }).map((a) => [(a as CSSAnimation).animationName, Number(a.effect!.getComputedTiming().endTime)] as const));
    assert.deepEqual(all.filter(([, ms]) => ms > 1), [['send-fade', 120]]);
    const seen = await way(lid);
    const where = (s: Look) => [s.top, s.bottom, s.left, s.right, ...s.first];
    for (const s of seen) assert.ok(where(s).every((v, i) => Math.abs(v - where(seen[0])[i]) < 1), `${s.t} ms: ${where(s)}, from ${where(seen[0])}`);
    await on.ctx.close();
  });

for (const [name, options] of [['desktop', desktop], ['phone', phone]] as const)
  test(`${name}: a line still covered takes a press and a key at once; opened and closed fast it ends as pressed`, T, async () => {
    const on = await open(options);
    const add = on.box.getByRole('button', { name: 'Add to message' });
    const lid = on.box.locator('.popover.up');
    const words = on.box.getByRole('textbox', { name: 'Message', exact: true });
    const row = lid.getByRole('menuitem', { name: /Name a session/ });
    const hold = (t: number) => lid.evaluate((el, t) => el.getAnimations({ subtree: true }).forEach((a) => (a.pause(), (a.currentTime = t))), t);
    if (name === 'phone') await words.tap();
    await on.speed(0.02);
    await on.press(add);
    await lid.waitFor();
    await hold(10);
    const at = (await row.boundingBox())!;
    const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
    const tap = () => (name === 'phone' ? on.page.touchscreen.tap(x, y) : on.page.mouse.click(x, y));
    await tap();
    await until(async () => (await words.inputValue()) === '#', 3000, 'pressed');
    await words.fill('');
    await lid.waitFor({ state: 'detached' });
    if (name === 'desktop') {
      // By the keyboard it needn't be seen.
      await on.press(add);
      await lid.waitFor();
      await hold(10);
      await row.evaluate((el: HTMLElement) => el.focus());
      await on.page.keyboard.press('Enter');
      await until(async () => (await words.inputValue()) === '#', 3000, 'by its key');
      await words.fill('');
      await lid.waitFor({ state: 'detached' });
    }
    await on.speed(1);
    await on.page.waitForTimeout(400);
    const b = (await add.boundingBox())!;
    const quick = async (times: number) => {
      for (let i = 0; i < times; i++) await (name === 'phone' ? on.page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2) : on.page.mouse.click(b.x + b.width / 2, b.y + b.height / 2));
    };
    await quick(5);
    await on.page.waitForTimeout(700);
    assert.equal(await lid.count(), 1, 'five times: open');
    assert.equal(await add.getAttribute('aria-expanded'), 'true');
    const [ground, frame, box] = [await lid.evaluate((el) => parseFloat(getComputedStyle(el, '::before').top)), (await lid.boundingBox())!, (await on.box.boundingBox())!];
    assert.ok(Math.abs(ground) < 0.5 && Math.abs(frame.y + frame.height - box.y) < 1, 'all of it, on the box');
    await quick(1);
    await on.page.waitForTimeout(700);
    assert.equal(await on.box.locator('.popover.up').count(), 0, 'and once more: closed, nothing left of it');
    assert.deepEqual(on.errors, []);
    await on.ctx.close();
  });

/** All there is of anything that opens, copies too. */
const OPEN = '.opens, .popover, .ah-menu-popover, .pull-card, .reaction-bar';
for (const [name, options] of [['desktop', desktop], ['phone', phone]] as const)
  test(`${name}: what closes is gone at once, as it grows too, and the keyboard is back on its button; opened again in the same moment it's all there`, T, async () => {
    const on = await open(options);
    const { page } = on;
    const [plus, more] = [on.box.getByRole('button', { name: 'Add to message' }), page.locator('.session-head').getByRole('button', { name: 'More', exact: true })];
    // Tab first: till somebody acts, a session that has just opened takes the keyboard back to its message.
    if (name === 'desktop') await page.keyboard.press('Shift+Tab');
    /** By its key, and what's left two frames after. */
    const escape = async () => {
      const left = page.evaluate((s) => new Promise<number>((done) => addEventListener('keydown', () => requestAnimationFrame(() => requestAnimationFrame(() => done(document.querySelectorAll(s).length))), { once: true, capture: true })), OPEN);
      await page.evaluate(() => 0);
      await page.keyboard.press('Escape');
      return left;
    };
    // (A phone's menu is a sheet.)
    for (const [what, button, frame] of [['+', plus, '.message-box .popover.up'], ['More', more, '.ah-menu-popover']] as const) {
      if (what === 'More' && name === 'phone') continue;
      const lid = page.locator(frame);
      const there = async (when: string) => {
        await page.waitForTimeout(700);
        assert.equal(await lid.count(), 1, `${what}, ${when}: open, once`);
        assert.equal(await button.getAttribute('aria-expanded'), 'true');
        assert.ok(await lid.evaluate((el) => el.getAnimations({ subtree: true }).every((a) => a.playState !== 'running') && [el, ...el.children].every((e) => getComputedStyle(e).maskImage === 'none')), `${what}, ${when}: all of it`);
      };
      const keys = name === 'desktop';
      const opens = async () => {
        if (keys) await button.focus();
        await (keys ? page.keyboard.press('Enter') : button.tap());
        await lid.waitFor({ state: 'attached' });
      };
      for (const midway of [0, 80, 700]) {
        await opens();
        // As it grows, its movement stands still there: gone all the same, not once that is through.
        if (midway < 700) await lid.evaluate((el, t) => el.getAnimations({ subtree: true }).forEach((a) => (a.pause(), (a.currentTime = t))), midway);
        else await page.waitForTimeout(700);
        // (React Aria's menu hears keys a moment after it's there.)
        if (what === 'More') await page.waitForFunction((s) => !!document.activeElement?.closest(s), frame);
        assert.equal(await escape(), 0, `${what}, closed after ${midway} ms: nothing of it is left`);
        assert.equal(await button.getAttribute('aria-expanded'), 'false');
        if (keys) await until(() => button.evaluate((b) => b === document.activeElement), 1000, `${what}, after ${midway} ms: the keyboard on its button`);
        await opens();
        await there(`again after ${midway} ms`);
        assert.equal(await escape(), 0);
      }
      // In one breath: no picture is drawn between the two.
      const breath = (times: number) => button.evaluate((b: HTMLElement, times) => { for (let i = 0; i < times; i++) b.click(); }, times);
      if (what === '+') {
        await breath(3);
        await there('opened, closed, opened');
        await breath(3);
        await page.waitForTimeout(700);
        assert.equal(await page.locator(OPEN).count(), 0, 'closed, opened, closed');
      }
    }
    assert.deepEqual(on.errors, []);
    await on.ctx.close();
  });

test('desktop: a menu and the one it opened are gone at once, both, by a press outside and by a key each; so is one whose session you leave', T, async () => {
  const on = await open(desktop);
  const { page } = on;
  const more = page.locator('.session-head').getByRole('button', { name: 'More', exact: true });
  const menus = page.locator('.ah-menu-popover');
  // Tab first: till somebody acts, a session that has just opened takes the keyboard back to its message.
  await page.keyboard.press('Shift+Tab');
  for (const how of ['a press', 'keys'] as const) {
    await more.focus();
    await page.keyboard.press('Enter');
    await menus.waitFor();
    await page.waitForFunction(() => !!document.activeElement?.closest('.ah-menu-popover'));
    while (!(await page.evaluate(() => document.activeElement!.ariaHasPopup))) await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => !!document.activeElement?.closest('.ah-menu-popover[data-sub]'));
    assert.equal(await menus.count(), 2, 'a menu and the one it opened');
    await page.waitForTimeout(500);
    if (how === 'a press') await page.mouse.click(640, 400);
    else { await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); }
    await until(async () => (await page.locator(OPEN).count()) === 0, 200, `${how}: both gone`);
    await until(() => more.evaluate((b) => b === document.activeElement), 1000, `${how}: the keyboard on its button`);
  }
  await on.box.getByRole('button', { name: 'Add to message' }).click();
  await page.locator('.message-box .popover.up').waitFor();
  await page.evaluate(() => (location.hash = '#inbox'));
  await until(() => page.evaluate(() => !document.querySelector('.message-box')), 3000, 'the Inbox');
  assert.equal(await page.locator(OPEN).count(), 0);
  assert.deepEqual(on.errors, []);
  await on.ctx.close();
});

test('phone: at 200 ms a finger takes a line of + where it stands: Actions, Previous message, Photos', T, async () => {
  // What "Previous message" brings back is what you sent.
  assert.equal((await http(host.ah, 'POST', `/api/sessions/${host.agentUid}/send`, { body: { text: 'The one before', enter: true } })).status, 200);
  const on = await open(phone);
  const { page } = on;
  await page.evaluate(() => {
    const w = window as unknown as { took: string[] };
    w.took = [];
    // (Photos then clicks its own file button.)
    addEventListener('click', (e) => void (e.isTrusted && w.took.push((e.target as Element).closest('[role="menuitem"]')?.textContent ?? '')), true);
  });
  const add = on.box.getByRole('button', { name: 'Add to message' });
  const lid = on.box.locator('.popover.up');
  const words = on.box.getByRole('textbox', { name: 'Message', exact: true });
  let photos = 0;
  page.on('filechooser', () => photos++);
  // (No key is pressed here: with a keyboard the menu says its shortcuts, and has no Photos.)
  const did: Array<[string, () => Promise<boolean>]> = [
    ['Photos', async () => photos === 1],
    ['Previous message', async () => (await words.inputValue()) === 'The one before'],
    ['Actions', async () => (await page.locator('dialog[open], .action-sheet').count()) > 0],
  ];
  for (const [line, done] of did) {
    await on.speed(0.02);
    await add.tap();
    await lid.waitFor();
    await lid.evaluate((el) => el.getAnimations({ subtree: true }).forEach((a) => (a.pause(), (a.currentTime = 200))));
    const b = (await lid.getByRole('menuitem', { name: line, exact: true }).boundingBox())!;
    await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
    assert.equal(await page.evaluate(() => (window as unknown as { took: string[] }).took.at(-1)), line, 'the line the finger took');
    await until(done, 3000, line);
    await on.speed(1);
    await lid.waitFor({ state: 'detached' });
    await page.waitForTimeout(400);
  }
  assert.deepEqual(on.errors, []);
  await on.ctx.close();
});

test('desktop: opened by a key, a menu shows its current line in every palette, by an edge where more contrast is asked for; no ring stands round the menu', T, async () => {
  const { palettes } = JSON.parse(readFileSync(new URL('../../../../packages/design/palettes.json', import.meta.url), 'utf8')) as { palettes: Array<OmarchyPalette & { id: string }> };
  for (const theme of ['dark', 'light'] as const) {
    const on = await open(desktop, theme);
    const { page } = on;
    // Tab first: till somebody acts, a session that has just opened takes the keyboard back to its message.
    await page.keyboard.press('Shift+Tab');
    await page.locator('.session-head').getByRole('button', { name: 'More', exact: true }).focus();
    await page.keyboard.press('Enter');
    const menu = page.locator('.ah-menu-popover > .menu');
    await menu.waitFor();
    await page.waitForTimeout(500);
    /** What's painted beside the words of a line, and at its very edge; and which lines have an edge. */
    const look = async () => {
      const at = await menu.evaluate((el) => {
        const lines = [...el.querySelectorAll<HTMLElement>('.ah-item')];
        const own = getComputedStyle(el);
        return { ring: own.outlineStyle !== 'none' && parseFloat(own.outlineWidth) > 0, edged: lines.map((l) => (getComputedStyle(l).outlineStyle === 'none' ? 0 : parseFloat(getComputedStyle(l).outlineWidth))), all: lines.slice(0, 3).map((l) => { const r = l.getBoundingClientRect(); return [r.x + 4, r.y + r.height / 2, r.x + 1] as const; }) };
      });
      const png = await page.screenshot();
      const colors = await page.evaluate(async ({ src, all }) => {
        const img = Object.assign(new Image(), { src });
        await img.decode();
        const k = img.width / innerWidth;
        const ink = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height }).getContext('2d')!;
        ink.drawImage(img, 0, 0);
        const hex = (x: number, y: number) => `#${[...ink.getImageData(Math.floor(x * k), Math.floor(y * k), 1, 1).data].slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('')}`;
        return all.map(([x, y, edge]) => ({ in: hex(x, y), edge: hex(edge, y) }));
      }, { src: `data:image/png;base64,${png.toString('base64')}`, all: at.all });
      return { ...at, colors };
    };
    const own = palettes.filter((p) => p.mode === theme);
    for (const [name, vars] of [[theme, {}], ...own.map((p) => [p.id, omarchyVars(p)])] as Array<[string, Record<string, string>]>) {
      await page.evaluate((vars) => { document.documentElement.removeAttribute('style'); for (const [k, v] of Object.entries(vars)) document.documentElement.style.setProperty(k, v); }, vars);
      // Each line beside itself: what's behind the menu shows through a little, and differs from line to line.
      const seen: Array<Record<string, Awaited<ReturnType<typeof look>>>> = [];
      for (const current of [0, 1]) {
        if (current) await page.keyboard.press('ArrowDown');
        seen[current] = {};
        for (const more of ['no-preference', 'more'] as const) {
          await page.emulateMedia({ contrast: more });
          seen[current][more] = await look();
        }
      }
      for (const current of [0, 1])
        for (const more of ['no-preference', 'more'] as const) {
          const { ring, edged, colors } = seen[current][more];
          const [is, not] = [colors[current], seen[1 - current][more].colors[current]];
          const says = `${name}, line ${current + 1}, contrast ${more}: ${JSON.stringify({ ring, edged: edged.slice(0, 3), is, not })}`;
          assert.equal(ring, false, says);
          assert.ok(apart(is.in, not.in) > 1.08, `it has a shade: ${apart(is.in, not.in).toFixed(2)}, ${says}`);
          assert.deepEqual(edged.map((w) => w > 0), edged.map((_, i) => more === 'more' && i === current), `and an edge where that's asked for: ${says}`);
          if (more === 'more') assert.ok(apart(is.edge, not.in) >= 3, `that can be seen: ${apart(is.edge, not.in).toFixed(2)}, ${says}`);
        }
      await page.emulateMedia({ contrast: 'no-preference' });
      await page.keyboard.press('ArrowUp');
    }
    // The system's colours leave no shade: the edge says it.
    await page.emulateMedia({ forcedColors: 'active' });
    const { ring, edged } = await look();
    assert.deepEqual([ring, edged.map((w) => w > 0)], [false, edged.map((_, i) => i === 0)], 'forced colours');
    assert.deepEqual(on.errors, []);
    await on.ctx.close();
  }
});

// ---------- answers

const AGENT = `#!/bin/bash
${ASKS}n=1
draw() {
  printf '\\033[2J\\033[H'; edge
  printf ' Bash command\\n\\n   rm -rf build-%s\\n   Remove a build folder\\n\\n Do you want to proceed?\\n ❯ 1. Yes\\n   2. No\\n' $n
}
while true; do ask; n=$((n+1)); done
`;
let ah: Ah;
let scratch: string;
/** A host with one session that asks, and asks again once it's answered. */
async function asking(): Promise<string> {
  if (!ah) {
    scratch = mkdtempSync(join(tmpdir(), 'ah-springs-'));
    const bin = join(scratch, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'claude'), AGENT);
    chmodSync(join(bin, 'claude'), 0o755);
    let dist = process.env.AH_UI_DIST;
    if (!dist) {
      const root = join(import.meta.dirname, '../..');
      execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', (dist = join(scratch, 'dist')), '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
    }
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
    ah.tmux('new-session', '-d', '-s', 'it', '-n', 'asks', '-c', scratch, 'claude');
  }
  const row = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { name: string }) => w.name === 'asks');
  await until(async () => !!(await row())?.askId, 20_000, 'its request');
  return (await row()).uid;
}
after(async () => {
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const light = (rgb: number[]) => {
  const [r, g, b] = rgb.map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: number[], b: number[]) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);

for (const [name, options] of [['desktop', desktop], ['phone', phone]] as const)
  for (const theme of ['dark', 'light'] as const)
    test(`${name}, ${theme}: an answer lights up from where it's pressed, stays where it is, and its words stay clear`, T, async () => {
      const uid = await asking();
      const ctx = await (host.browser as Browser).newContext({ ...options, colorScheme: theme });
      const page = await ctx.newPage();
      await page.addInitScript((theme) => { localStorage.setItem('ah.view', 'gui'); localStorage.setItem('ah.theme', theme); }, theme);
      for (const [where, hash, card] of [['the session', `#${uid}`, '.approval'], ['the Inbox', '#inbox', '.card-needs']] as const) {
        await page.goto(`http://localhost:${ah.port}/${hash}`, { waitUntil: 'domcontentloaded' });
        const answers = page.locator(`${card} .ask-option:visible, ${card} .btn:visible`);
        await answers.filter({ hasText: 'Yes' }).first().waitFor({ timeout: 20_000 });
        await page.waitForTimeout(900);
        await whole(page);
        const cdp = await ctx.newCDPSession(page);
        await cdp.send('Animation.enable');
        for (let i = 0; i < (await answers.count()); i++) {
          const on = answers.nth(i);
          const b = (await on.boundingBox())!;
          const [x, y] = [b.x + 7, b.y + b.height / 2];
          // Every frame's box, from before the press to after the light has gone.
          await on.evaluate((el) => {
            const seen = ((window as any).seen = [] as string[]);
            const look = () => {
              const r = el.getBoundingClientRect();
              seen.push([r.x, r.y, r.width, r.height].join(' '));
              if ((window as any).seen === seen) requestAnimationFrame(look);
            };
            look();
          });
          await page.mouse.move(x, y);
          await page.mouse.down();
          const lit = await on.evaluate((el) => {
            const a = el.getAnimations({ subtree: true }).find((a) => (a.effect as KeyframeEffect).pseudoElement === '::after');
            if (!a) return null;
            const s = getComputedStyle(el, '::after');
            return { ms: a.effect!.getComputedTiming().endTime, catches: s.pointerEvents, frames: (a.effect as KeyframeEffect).getKeyframes().map((f) => f.backgroundPosition) };
          });
          assert.ok(lit, `${where}, answer ${i + 1} is lit`);
          assert.deepEqual([lit.ms, lit.catches], [400, 'none']);
          const [px, py] = String(lit.frames[0]).split(' ').map(parseFloat);
          assert.ok(Math.abs(px - 7) <= 2 && Math.abs(py - b.height / 2) <= 2, `from where it was pressed: ${lit.frames[0]}`);
          await page.waitForTimeout(500);
          // Off it before it's let go: nothing is answered.
          await page.mouse.move(x, 2);
          await page.mouse.up();
          await page.waitForTimeout(300);
          const seen = await page.evaluate(() => { const s = (window as any).seen as string[]; (window as any).seen = null; return [...new Set(s)]; });
          assert.equal(seen.length, 1, `${where}, answer ${i + 1} stands still: ${seen}`);
          // And its edge, which tells it from its card, stays as it was.
          const edge = async () => (await painted(page, b.x + 0.2, y, y + 1))[0];
          const line = await edge();
          // Under its words, at every step: the ground beside them against their color.
          await on.evaluate((el, [x, y]) => {
            el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, isPrimary: true, pointerType: 'mouse', button: 0, clientX: x, clientY: y }));
            el.getAnimations({ subtree: true }).forEach((a) => a.pause());
          }, [x, y] as const);
          const words = await on.evaluate((el) => (getComputedStyle(el.querySelector('.ask-label') ?? el).color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number));
          const grounds = new Set<string>();
          for (const t of [0, 60, 120, 200, 280, 360]) {
            await on.evaluate((el, t) => el.getAnimations({ subtree: true }).forEach((a) => (a.currentTime = t)), t);
            const ground = (await painted(page, x + 1, y, y + 1))[0].split(' ').map(Number);
            grounds.add(String(ground));
            const r = contrast(words, ground);
            assert.ok(r >= 4.5, `${where}, answer ${i + 1}, ${t} ms: ${r.toFixed(2)}:1, ${words} on ${ground}`);
            assert.equal(await edge(), line, `${where}, answer ${i + 1}, ${t} ms: its edge`);
            if (shots && t % 60 === 0) await page.screenshot({ path: join(shots, `answer-${name}-${theme}-${card.slice(1)}-${i}-${String(t).padStart(3, '0')}.png`), clip: { x: Math.max(0, b.x - 20), y: b.y - 20, width: Math.min(b.width + 40, 390), height: b.height + 40 } });
          }
          assert.ok(grounds.size > 2, `${where}, answer ${i + 1}: there's a light under its words to read them on: ${[...grounds].join(' | ')}`);
          await on.evaluate((el) => el.getAnimations({ subtree: true }).forEach((a) => a.cancel()));
        }
      }
      await ctx.close();
    });

test('phone: a finger that goes on to scroll from an answer lights none, and what it lit by resting goes out; a tap lights it', T, async () => {
  const uid = await asking();
  const ctx = await (host.browser as Browser).newContext(phone);
  for (const [where, hash, card] of [['the session', `#${uid}`, '.approval'], ['the Inbox', '#inbox', '.card-needs']] as const) {
    const page = await ctx.newPage();
    await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
    await page.goto(`http://localhost:${ah.port}/${hash}`, { waitUntil: 'domcontentloaded' });
    const yes = page.locator(`${card} .ask-option:visible, ${card} .btn:visible`).filter({ hasText: 'Yes' }).first();
    await yes.waitFor({ timeout: 20_000 });
    await page.waitForTimeout(900);
    await whole(page);
    await page.evaluate(() => {
      const [w, animate] = [window as unknown as { lit: Animation[] }, Element.prototype.animate];
      w.lit = [];
      Element.prototype.animate = function (frames, how) {
        const a = animate.call(this, frames, how);
        if (typeof how === 'object' && how.pseudoElement === '::after') w.lit.push(a);
        return a;
      };
    });
    /** Every light since the page came, and how it is now: gone out is 'idle'. */
    const lit = () => page.evaluate(() => (window as unknown as { lit: Animation[] }).lit.map((a) => a.playState));
    const cdp = await ctx.newCDPSession(page);
    const middle = async () => { const b = (await yes.boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2] as const; };
    const finger = (type: string, x = 0, y = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] } as never);
    for (const [how, rests, lights] of [['at once', 0, []], ['after resting on it', 160, ['idle']]] as const) {
      const [x, y] = await middle();
      await finger('touchStart', x, y);
      await page.waitForTimeout(rests);
      if (rests) assert.deepEqual(await lit(), ['running'], `${where}, ${how}: it's held down`);
      for (let i = 1; i <= 12; i++) await finger('touchMove', x, y - i * 12);
      assert.deepEqual(await lit(), lights, `${where}, a finger that scrolls ${how}`);
      await finger('touchEnd');
      await page.waitForTimeout(300);
      assert.deepEqual(await lit(), lights, `${where}, lifted, having scrolled ${how}`);
      assert.ok(await yes.isVisible(), 'and nothing is answered');
    }
    await page.waitForTimeout(700);
    await yes.scrollIntoViewIfNeeded();
    // The Inbox's only: this one answers.
    if (where === 'the Inbox') {
      await page.touchscreen.tap(...(await middle()));
      await until(async () => (await lit()).length === 2, 3000, 'a tap lights it');
    }
    await page.close();
  }
  await ctx.close();
});

test("desktop: until the part that lights it is here an answer goes just the same; from then on it lights up", T, async () => {
  const uid = await asking();
  const ctx = await host.browser.newContext(desktop);
  const page = await ctx.newPage();
  let come = () => {};
  const held = new Promise<void>((r) => (come = r));
  let asked = 0;
  // pressLight.ts comes with the menus.
  await page.route(/\/AhMenuView-[^/]*\.js$/, async (route) => (asked++, await held, route.continue()));
  await page.addInitScript(() => {
    localStorage.setItem('ah.view', 'gui');
    const [w, animate] = [window as unknown as { lit: number }, Element.prototype.animate];
    w.lit = 0;
    Element.prototype.animate = function (frames, how) {
      if (typeof how === 'object' && how.pseudoElement === '::after') w.lit++;
      return animate.call(this, frames, how);
    };
  });
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  const yes = page.locator('.approval .ask-option').first();
  const now = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === uid)?.askId as string | undefined;
  const answers = async () => {
    await yes.waitFor({ timeout: 20_000 });
    await page.waitForTimeout(900);
    const was = await now();
    await yes.click();
    await until(async () => { const is = await now(); return is !== undefined && is !== was; }, 10_000, 'answered, and it asks again');
    return page.evaluate(() => (window as unknown as { lit: number }).lit);
  };
  await yes.waitFor({ timeout: 20_000 });
  await until(() => asked > 0, 10_000, 'the page asks for the part');
  assert.equal(await answers(), 0, 'without a light');
  come();
  await whole(page);
  assert.equal(await answers(), 1, 'with one');
  await ctx.close();
});

test('desktop: by a key it lights up from its middle, and the answer goes at once', T, async () => {
  const uid = await asking();
  const ctx = await host.browser.newContext(desktop);
  const page = await ctx.newPage();
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  const yes = page.locator('.approval .ask-option').first();
  await yes.waitFor({ timeout: 20_000 });
  await page.waitForTimeout(900);
  await whole(page);
  await yes.focus();
  const b = (await yes.boundingBox())!;
  await yes.evaluate((el) => {
    const w = window as any;
    addEventListener('keydown', () => (w.down = performance.now()), true);
    const fetch = window.fetch;
    window.fetch = (...a) => (/choose|answer/.test(String(a[0] instanceof Request ? a[0].url : a[0])) && (w.sent ??= performance.now()), fetch(...a));
    addEventListener('click', () => (w.lit = (el.getAnimations({ subtree: true }).find((a) => (a.effect as KeyframeEffect).pseudoElement === '::after')?.effect as KeyframeEffect)?.getKeyframes()[0].backgroundPosition));
  });
  await page.keyboard.press('Enter');
  await until(() => page.evaluate(() => !!(window as any).sent), 5000, 'answered');
  const { lit, waited } = await page.evaluate(() => { const w = window as any; return { lit: w.lit, waited: w.sent - w.down }; });
  const [px, py] = String(lit).split(' ').map(parseFloat);
  assert.ok(Math.abs(px - b.width / 2) <= 2 && Math.abs(py - b.height / 2) <= 2, `from its middle: ${lit}`);
  assert.ok(waited < 100, `sent ${waited} ms after the key`);
  await ctx.close();
});

test('desktop: a row of the sidebar and the highlight behind it move on one spring; a row of the Inbox moves as it did', T, async () => {
  const { ctx, page, errors } = await host.open(desktop, host.agentUid!, 'dark');
  /** What moved, by where it is: how each row went, and what its highlight takes. */
  const watch = () =>
    page.evaluate(() => {
      const w = window as unknown as { went: Record<string, string[]> };
      w.went = { sidebar: [], highlight: [], inbox: [] };
      const look = () => {
        for (const a of document.getAnimations()) {
          const effect = a.effect as KeyframeEffect;
          const { duration, easing } = effect.getTiming();
          const el = effect.target as HTMLElement;
          // Not a new row: that one fades in.
          const moves = a.id === 'flip' && effect.getKeyframes()[0].opacity === undefined;
          const where = moves ? (el.closest('.sidebar') ? 'sidebar' : 'inbox') : a instanceof CSSTransition && a.transitionProperty === 'transform' && el.matches('.sidebar .side-glide') ? 'highlight' : '';
          const how = `${duration} ms, ${easing}`;
          if (where && !w.went[where].includes(how)) w.went[where].push(how);
        }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
  const went = () => page.evaluate(() => (window as unknown as { went: Record<string, string[]> }).went);
  await page.locator('.sidebar .side-session.on').waitFor({ timeout: 20_000 });
  await page.waitForTimeout(1200);
  await watch();
  // A Space more, above the sessions: they go down, the one you're in with its highlight.
  assert.equal((await http(host.ah, 'POST', '/api/spaces', { body: { name: 'Attic' } })).status, 201);
  await page.locator('.sidebar .side-space-btn', { hasText: 'Attic' }).waitFor();
  await page.waitForTimeout(600);
  const side = await went();
  assert.equal(side.sidebar.length, 1, JSON.stringify(side));
  assert.match(side.sidebar[0], new RegExp(`^${spring(SPRINGS.smooth).duration} ms, linear\\(`));
  assert.deepEqual(side.highlight, side.sidebar, 'the highlight keeps with its row');
  // The Inbox's rows are left alone: they keep the curve and the time it had.
  await page.evaluate(() => (location.hash = '#inbox'));
  // (They are on the page while the sidebar is away.)
  await page.getByRole('button', { name: 'Hide sidebar' }).click();
  await page.locator('.inbox-lists [data-flip]').first().waitFor();
  await page.waitForTimeout(1200);
  await watch();
  const { cwd } = (await http(host.ah, 'GET', '/api/state')).json().windows[0];
  assert.equal((await http(host.ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd, label: 'Newer' } })).status, 201);
  await until(async () => (await went()).inbox.length > 0, 10_000, 'a row of the Inbox moves');
  assert.deepEqual((await went()).inbox, [`${DUR.tile} ms, ${EASE}`]);
  assert.deepEqual(errors, []);
  await ctx.close();
});
