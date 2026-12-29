// What opens is painted by its ground (web/styles.css .opens::before): each kind has its own fill, edge, shadow and glass, the
// ones a popover, a menu, a card and the message box have by themselves, wherever on the page it opens. And nothing in it is
// cut at its edge. Every button that opens one is pressed, on two disposable hosts.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { devices, type Browser, type BrowserContextOptions, type Locator, type Page } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, say, startBed } from '../fake-agents.ts';
import { chrome, reviewHost, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
const desktop: BrowserContextOptions = { viewport: { width: 1280, height: 860 } };
const phone: BrowserContextOptions = { ...devices['iPhone 15 Pro'], viewport: { width: 390, height: 844 } };

let host: ReviewHost;
let bed: Awaited<ReturnType<typeof startBed>>;
let uids: { claude: string; codex: string };
before(async () => {
  if (skip) return;
  host = await reviewHost(undefined, { agent: true, says: 'Two pull requests.\n\n- **#1 Gift cards** (at checkout). Paid in part or in full.\n- **#2 Emails:** they link to it.\n\nThe first is ready.' });
  // A layer of two files, which has a button to go from one to the other.
  await host.push(2, 'd.ts', 'export const d = 1;\n');
  bed = await startBed({ files: { roots: [host.ah.dir] } }, process.env.AH_UI_DIST ? { AH_DIST: process.env.AH_UI_DIST } : {});
  assert.equal((await http(bed, 'POST', '/api/subscriptions', { body: { name: 'Studio', baseUrl: 'http://127.0.0.1:9/v1', model: 'm', apiKey: 'made-up' } })).status, 200);
  uids = { claude: (await launch(bed, 'claude', bed.project, 'By Claude')).uid, codex: (await launch(bed, 'codex', bed.project, 'By Codex')).uid };
  await say(bed, uids.claude, 'Say something');
  await say(bed, uids.codex, 'Say something');
});
after(async () => {
  await host?.stop();
  if (bed) await cleanup(bed);
});

/** As a rule of its own has each: what the ground has is that, with the tokens as they are where it opened. */
const KINDS = {
  popover: 'background: var(--glass-fill); backdrop-filter: var(--glass-blur); box-shadow: var(--glass-elev-1);',
  menu: 'background: var(--glass-bar-fill); backdrop-filter: var(--glass-blur); box-shadow: var(--glass-elev-1);',
  card: 'background: var(--raised); border: 1px solid var(--line-2); box-shadow: var(--elev-2);',
  box: 'background: var(--fill); box-shadow: var(--edge), var(--lift);',
};
const painted = (frame: Locator) =>
  frame.evaluate((el, KINDS) => {
    const kind = el.matches('.ah-menu-popover') ? 'menu' : el.matches('.pull-card, .reaction-bar') ? 'card' : el.closest('.message-box') ? 'box' : 'popover';
    const probe = el.parentElement!.appendChild(document.createElement('i'));
    probe.style.cssText = `position: fixed; ${KINDS[kind]}`;
    const read = (s: CSSStyleDeclaration) => ({ fill: `${s.backgroundColor} ${s.backgroundImage}`, edge: parseFloat(s.borderTopWidth) && !/, 0\)$/.test(s.borderTopColor) ? `${s.borderTopWidth} ${s.borderTopColor}` : 'none', shadow: s.boxShadow, glass: s.backdropFilter });
    const own = getComputedStyle(el, '::before');
    const both = { is: read(own), as: read(getComputedStyle(probe)) };
    probe.remove();
    return { kind, ...both };
  }, KINDS);
/** Whether something in it is seen out of each of its edges, as far as the room goes it's in (the workspace, a panel, a dialog): wherever the same beside it, as high, is. */
const reaches = (frame: Locator) =>
  frame.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const room = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    for (let up = el.parentElement; up; up = up.matches('dialog') ? null : up.parentElement) {
      if (getComputedStyle(up).overflow === 'visible') continue;
      const { left, top, right, bottom } = up.getBoundingClientRect();
      Object.assign(room, { left: Math.max(room.left, left), top: Math.max(room.top, top), right: Math.min(room.right, right), bottom: Math.min(room.bottom, bottom) });
    }
    // Not a menu's button for a screen reader, which is cut to nothing.
    const within = [...el.children].find((part) => part.clientHeight > 9)!;
    const dot = document.createElement('i');
    const seen = (by: Element, layer: string, x: number, y: number) => {
      by.append(dot);
      dot.style.cssText = `position: fixed; left: 0; top: 0; width: 10px; height: 10px; z-index: ${layer};`;
      const from = dot.getBoundingClientRect();
      Object.assign(dot.style, { left: `${x - 5 - from.left}px`, top: `${y - 5 - from.top}px` });
      return document.elementFromPoint(x, y) === dot;
    };
    const [x, y] = [(r.left + r.right) / 2, (r.top + r.bottom) / 2];
    const spots = [[x, room.top + 8], [x, room.bottom - 8], [room.left + 8, y], [room.right - 8, y]]
      .filter(([x, y], i) => [y < r.top - 8, y > r.bottom + 8, x < r.left - 8, x > r.right + 8][i] && seen(el.parentElement!, getComputedStyle(el).zIndex, x, y));
    const missed = spots.filter(([x, y]) => !seen(within, '1', x, y));
    dot.remove();
    return { of: spots.length, missed: missed.length };
  });

type Seen = { name: string; reach: { of: number; missed: number } } & Awaited<ReturnType<typeof painted>>;
async function looks(frame: Locator, name: string, seen: Seen[]) {
  await frame.waitFor({ timeout: 5000 });
  await until(() => frame.evaluate((el) => el.getAnimations({ subtree: true }).every((a) => a.playState !== 'running' || a.timeline !== document.timeline || a.effect!.getComputedTiming().endTime === Infinity)), 5000, `${name} is open`);
  seen.push({ name, reach: await reaches(frame), ...(await painted(frame)) });
}
/** Every button on the page that opens a popover, pressed, looked at and closed again. */
async function sweep(page: Page, seen: Seen[], tap = false) {
  const all = page.locator('.popover-wrap > button[aria-expanded]:not(:disabled):visible');
  await all.first().waitFor({ timeout: 20_000 });
  for (let i = 0; i < (await all.count()); i++) {
    const button = all.nth(i);
    const name = (await button.getAttribute('title')) || (await button.innerText()).trim();
    await (tap ? button.tap() : button.click());
    const frame = page.locator('.popover');
    // On a phone some are a sheet: it's no popover.
    if (await page.locator('.action-sheet').count()) {
      await page.keyboard.press('Escape');
      await page.locator('.action-sheet').waitFor({ state: 'detached' });
      continue;
    }
    await looks(frame, name, seen);
    await (tap ? button.tap() : button.click());
    await frame.waitFor({ state: 'detached' });
  }
}

for (const theme of ['dark', 'light'] as const)
  test(`${theme}: each thing that opens has the fill, the edge, the shadow and the glass of its kind, and nothing in it is cut`, { skip, timeout: 240_000 }, async () => {
    const seen: Seen[] = [];
    const errors: string[] = [];
    const at = async (options: BrowserContextOptions, hash: string, panel?: string) => {
      const page = await (await (host.browser as Browser).newContext({ ...options, colorScheme: theme })).newPage();
      page.on('pageerror', (e) => errors.push(e.message));
      await page.addInitScript(([theme, panel]) => { localStorage.setItem('ah.view', 'gui'); localStorage.setItem('ah.theme', theme!); if (panel) localStorage.setItem('ah.panel', panel); }, [theme, panel]);
      await page.goto(`http://localhost:${bed.port}/#${hash}`, { waitUntil: 'domcontentloaded' });
      return page;
    };
    const dialogOf = async (page: Page, line: RegExp) => {
      await page.locator('.session-head').getByRole('button', { name: 'More', exact: true }).click();
      await page.getByRole('menuitem', { name: line }).click();
      await page.locator('dialog[open] .popover-wrap').first().waitFor({ timeout: 10_000 });
    };

    // A session: its branch, what stands on the message box, the panels' own, a chat's subscription.
    for (const panel of ['files', 'chat']) {
      const page = await at(desktop, uids.codex, panel);
      await page.locator(panel === 'files' ? 'button[title="Go to…"]' : '.sub-picker button').waitFor({ timeout: 20_000 });
      await sweep(page, seen);
      await page.context().close();
    }
    const small = await at(phone, uids.codex);
    await sweep(small, seen, true);
    await small.context().close();
    // The dialogs: a new session, a fork, on in another agent.
    const page = await at(desktop, uids.codex);
    await page.locator('.sidebar').getByRole('button', { name: /^New session/i }).first().click();
    await page.locator('.ns-place').first().waitFor({ timeout: 20_000 });
    for (const [i, name] of (await page.locator('.ns-place').allInnerTexts()).entries()) {
      await page.locator('.ns-place').nth(i).click();
      await looks(page.locator('.ns-where .popover'), `New session: ${name.split(' ')[0]}`, seen);
      await page.locator('.ns-place').nth(i).click();
      await page.locator('.popover').waitFor({ state: 'detached' });
    }
    await page.context().close();
    for (const [uid, line] of [[uids.codex, /^Fork session/], [uids.claude, /^Continue in Codex/]] as const) {
      const page = await at(desktop, uid);
      await dialogOf(page, line);
      const button = page.locator('dialog[open] .popover-wrap > button').first();
      await button.click();
      await looks(page.locator('dialog[open] .popover'), `${line.source.slice(1)}: Model`, seen);
      await page.context().close();
    }

    // Review: a stack, a layer of it, and one on a phone.
    for (const [options, hash] of [[desktop, ''], [desktop, '/2'], [phone, '/2']] as const) {
      const { ctx, page, errors: told } = await host.open(options, `review/${host.stackId}${hash}`, theme);
      await page.locator(hash ? 'header.layer-head h2' : '.popover-wrap').first().waitFor({ timeout: 20_000 });
      await page.waitForTimeout(800);
      if (await page.locator('.popover-wrap > button[aria-expanded]:not(:disabled):visible').count()) await sweep(page, seen, options === phone);
      errors.push(...told);
      await ctx.close();
    }
    // Menus, a pull request's card, the reactions.
    const { ctx, page: talk, errors: told } = await host.open(desktop, host.agentUid!, theme);
    await talk.locator('.gui a.pull-chip').first().waitFor({ timeout: 20_000 });
    await talk.waitForTimeout(1200);
    const point = talk.locator('.gui .msg.agent li.point').first();
    for (const [name, button, frame, ready] of [
      ['More', talk.locator('.session-head').getByRole('button', { name: 'More', exact: true }), '.ah-menu-popover'],
      ['its card', talk.locator('.gui a.pull-chip').first(), '.pull-card'],
      ['React', talk.locator('.block-acts').getByRole('button', { name: 'React' }), '.reaction-bar', () => point.hover({ position: { x: 24, y: 8 } })],
    ] as Array<[string, Locator, string, (() => Promise<void>)?]>) {
      await ready?.();
      await button.click();
      await looks(talk.locator(`${frame}`), name, seen);
      await talk.keyboard.press('Escape');
      await talk.locator(frame).waitFor({ state: 'detached' });
    }
    await ctx.close();

    assert.deepEqual(seen.filter((s) => !isDeepStrictEqual(s.is, s.as)).map(({ name, kind, is, as }) => ({ name, kind, is, as })), [], 'each is painted as its kind is');
    assert.deepEqual(seen.filter((s) => s.reach.missed).map((s) => s.name), [], 'what reaches out of it is seen');
    assert.deepEqual(seen.filter((s) => !s.reach.of).map((s) => s.name), [], 'and was looked for');
    const names = [...new Set(seen.map((s) => s.name.split(/[·,:(]/)[0]!.trim()))].sort();
    for (const name of ['Switch branch', 'Go to…', 'More panels', 'Add to message', 'Model', 'Chat subscription', 'New session', 'Fork session', 'Continue in Codex', 'What the diff shows', 'Layer', 'Jump to a file', 'Layers in this stack', 'More for the stack', 'More', 'its card', 'React'])
      assert.ok(names.includes(name), `${name} was opened: ${names.join(' | ')}`);
    assert.deepEqual(errors, []);
  });
