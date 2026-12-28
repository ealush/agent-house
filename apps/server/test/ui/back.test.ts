// One back gesture for every screen that has a Back (NAV-10, NAV-06), on a phone and an iPad, as
// iOS's navigation stacks have it: a finger dragged right from anywhere on the screen (not only
// the edge) takes it away, with the screen it came from under it, coming forward as it goes;
// short of halfway it settles back. A horizontal scroller, a field and the terminal keep their
// drags. Where ah has no Back (the Inbox), the edge is the browser's own: Safari's swipe works.
// A disposable Review host (reviewHost.ts) with a stand-in agent that has said something.
// AH_UI_SHOTS=<dir> saves screenshots mid-swipe.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { devices, type Page } from 'playwright-core';
import { http, until } from '../helpers.ts';
import { chrome, reviewHost, shotsDir, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = shotsDir('AH_UI_SHOTS');
const PHONE = devices['iPhone 15 Pro'];
const IPAD = devices['iPad Pro 11'];

let h: ReviewHost;

before(async () => {
  if (skip) return;
  h = await reviewHost((p) => p, { agent: true, says: 'The fix is in `c.ts`: it returns 1 now.' });
  await http(h.ah, 'PUT', `/api/notes/${randomUUID()}`, { body: { baseRevision: 0, writeId: randomUUID(), title: 'Release plan', markdown: '# Release plan\n\n- cut the branch', project: null } });
});

after(async () => {
  if (h) await h.stop();
});

/**
 * A finger on the screen through CDP, as iOS sends it: down at `from`, along to `to`, and (unless
 * `hold`) up. `during` runs with the finger still down at `to`.
 */
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, o: { steps?: number; during?: () => Promise<void> } = {}) {
  const cdp = await page.context().newCDPSession(page);
  const steps = o.steps ?? 12;
  const at = (p: { x: number; y: number }) => [{ x: p.x, y: p.y, id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(from) });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at({ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }) });
    await page.waitForTimeout(16);
  }
  if (o.during) await o.during();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

/** Past any opening transition, so a finger lands on what's drawn. */
const settled = (page: Page) => page.waitForFunction(() => !document.documentElement.dataset.vt && document.getAnimations().every((a) => a.playState !== 'running'), null, { timeout: 5000 }).catch(() => {});

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, name) });
}

test('phone: a session goes back with a swipe from the middle of the screen, the Inbox under it', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, errors } = await h.open(PHONE, h.agentUid!);
  await page.locator('main.main .session-head').waitFor();
  await page.locator('main.main').getByText('The fix is in').first().waitFor({ timeout: 20_000 });
  await settled(page);
  const { width, height } = page.viewportSize()!;
  // Short of halfway, slowly: it settles back.
  await drag(page, { x: width * 0.3, y: height * 0.5 }, { x: width * 0.45, y: height * 0.5 }, { steps: 20 });
  await page.waitForTimeout(600);
  assert.equal(await page.locator('main.main .session-head').count(), 1, 'a short drag settles back');
  assert.equal(await page.evaluate(() => location.hash), `#${h.agentUid}`);
  // Past halfway: the Inbox is under it as it goes, and it lands there.
  await drag(page, { x: width * 0.3, y: height * 0.5 }, { x: width * 0.85, y: height * 0.5 }, {
    during: async () => {
      assert.equal(await page.locator('.under .rows .row').count() > 0, true, 'the Inbox shows under the session');
      await shot(page, 'back-phone-session-mid.png');
    },
  });
  await page.waitForFunction(() => location.hash === '');
  await page.locator('main.main .rows .row').first().waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a drag on something that scrolls sideways scrolls it, and never goes back', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await h.open(PHONE, h.agentUid!);
  await page.locator('main.main .session-head').waitFor();
  await page.locator('main.main').getByText('The fix is in').first().waitFor({ timeout: 20_000 });
  await settled(page);
  // A wide code block, scrolled along: a drag right on it brings its start back.
  const box = await page.evaluate(() => {
    const at = document.querySelector('main.main .session-head')!.parentElement!;
    const wide = document.createElement('pre');
    wide.id = 'wide';
    wide.style.cssText = 'position:absolute;left:0;right:0;top:200px;height:120px;overflow-x:auto;z-index:50;background:#ccc;margin:0';
    wide.textContent = 'x'.repeat(400);
    at.append(wide);
    wide.scrollLeft = 200;
    const r = wide.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  await drag(page, { x: box.x + box.w * 0.2, y: box.y + box.h / 2 }, { x: box.x + box.w * 0.9, y: box.y + box.h / 2 });
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => location.hash), `#${h.agentUid}`, 'still in the session');
  assert.equal(await page.locator('main.main .session-head').count(), 1);
  assert.equal(await page.evaluate(() => (document.getElementById('wide') as HTMLElement).style.transform), '');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a swipe right on a reply quotes it and the page stays, however far it goes; from the edge, over the same reply, it goes back', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, errors } = await h.open(PHONE, h.agentUid!);
  await page.locator('main.main .session-head').waitFor();
  const reply = page.locator('main.main .gui-feed .msg.agent p').filter({ hasText: 'The fix is in' }).first();
  await reply.waitFor({ timeout: 20_000 });
  await settled(page);
  const { width } = page.viewportSize()!;
  const box = (await reply.boundingBox())!, y = box.y + box.height / 2;
  const moved = () => page.evaluate(() => [document.querySelector<HTMLElement>('main.main')!.style.transform, document.querySelectorAll('.under-snap').length]);
  await drag(page, { x: 60, y }, { x: width * 0.95, y }, { during: async () => {
    assert.equal(await reply.evaluate((el) => el.classList.contains('swiping')), true, 'the words go with the finger');
    assert.deepEqual(await moved(), ['', 0], 'and nothing else');
    await shot(page, 'back-phone-quote-mid.png');
  } });
  await page.locator('.composer .snippet.quote').waitFor();
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => location.hash), `#${h.agentUid}`, 'still in the session');
  // Let go, a message holds no finger any more.
  assert.equal(await page.locator('[data-own-drag]').count(), 0);
  const again = (await reply.boundingBox())!;
  await drag(page, { x: 12, y: again.y + again.height / 2 }, { x: width * 0.85, y: again.y + again.height / 2 });
  await page.waitForFunction(() => location.hash === '');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("phone: a drag that starts on the box's chips moves the chip, and never goes back", { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await h.open(PHONE, h.agentUid!);
  await page.locator('main.main .session-head').waitFor();
  await page.locator('main.main').getByText('The fix is in').first().waitFor({ timeout: 20_000 });
  await settled(page);
  // A chip in the layer the box draws its words and chips in (MentionLayer.tsx), dragged along the text: made here
  // inside the conversation so nothing covers it (a real one needs a file in a Space). The layer lets touches
  // through to what's under it; its chips take them.
  const box = await page.evaluate(() => {
    const layer = document.createElement('div');
    layer.className = 'mention-layer';
    layer.style.cssText = 'position:relative;height:60px;margin:8px 20px';
    const chip = document.createElement('span');
    chip.className = 'mention-chip';
    chip.textContent = '@notes.md';
    chip.style.cssText = 'display:block;width:100%;height:100%;pointer-events:auto;background:#ddd';
    layer.append(chip);
    document.querySelector('main.main .gui-feed')!.prepend(layer);
    layer.scrollIntoView({ block: 'center' });
    const r = layer.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  const at = { x: box.x + 20, y: box.y + box.h / 2 };
  assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.className, at), 'mention-chip', 'the finger lands on a chip');
  await drag(page, at, { x: box.x + box.w - 10, y: box.y + box.h / 2 });
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => location.hash), `#${h.agentUid}`, 'still in the session');
  assert.equal(await page.evaluate(() => (document.querySelector('main.main') as HTMLElement).style.transform), '', 'the session never moved');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a note goes back to Notes with a swipe, the list under it as it goes', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await h.open(PHONE, 'notes');
  await page.locator('.note-row', { hasText: 'Release plan' }).first().click();
  await page.getByRole('textbox', { name: 'Note', exact: true }).waitFor();
  await settled(page);
  const { width, height } = page.viewportSize()!;
  await drag(page, { x: width * 0.25, y: height * 0.6 }, { x: width * 0.85, y: height * 0.6 }, {
    during: async () => {
      // What it came from, as it was: the list, a picture of it that can't be pressed or read.
      const under = page.locator('.under-snap');
      assert.equal(await under.count(), 1, 'the list shows under the note');
      assert.equal(await under.locator('.note-row', { hasText: 'Release plan' }).count() > 0, true);
      assert.equal(await under.evaluate((el) => (el as HTMLElement).inert && el.getAttribute('aria-hidden') === 'true'), true);
      await shot(page, 'back-phone-note-mid.png');
    },
  });
  await page.locator('h1.page-title', { hasText: 'Notes' }).waitFor();
  await until(async () => (await page.locator('.under-snap').count()) === 0, 3000, 'the picture goes once the list is back');
  assert.equal(await page.evaluate(() => location.hash), '#notes');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('iPad: New session goes back with a swipe, to the page it was opened over (on a phone it is a sheet that drags down)', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await h.open(IPAD, '');
  await page.locator('.rows .row').first().waitFor();
  await page.evaluate(() => (location.hash = 'new'));
  const screen = page.locator('.ns-screen');
  await screen.waitFor();
  await settled(page);
  // Over its header (its fields keep their drags).
  const head = (await screen.locator('.ns-head').boundingBox())!;
  const y = head.y + head.height / 2;
  await drag(page, { x: head.x + head.width * 0.3, y }, { x: head.x + head.width * 0.9, y });
  await screen.waitFor({ state: 'detached' });
  await page.locator('main.main .rows .row').first().waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("iPad: a stack's layer goes back to the stack with a swipe", { skip, timeout: 90_000 }, async () => {
  const { ctx, page, errors } = await h.open(IPAD, `review/${h.stackId}`);
  // From the stack's overview, as a finger goes there.
  await page.locator('main.main').getByText('Add c').first().waitFor({ timeout: 20_000 });
  await page.locator('main.main').getByText('Add c').first().tap();
  const back = page.locator('main.main [data-back]');
  await back.first().waitFor({ timeout: 20_000 });
  await settled(page);
  const main = (await page.locator('main.main').boundingBox())!;
  await drag(page, { x: main.x + main.width * 0.3, y: main.y + main.height * 0.3 }, { x: main.x + main.width * 0.9, y: main.y + main.height * 0.3 }, {
    during: async () => {
      assert.equal(await page.locator('.under-snap').getByText('Document c').count() > 0, true, 'the stack shows under the layer');
      await shot(page, 'back-ipad-layer-mid.png');
    },
  });
  await until(async () => !(await page.evaluate(() => location.hash)).endsWith('/2'), 5000, 'back on the stack');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("phone: where ah has no Back the screen's edge is the browser's own swipe; where it has, ah's", { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await h.open(PHONE, '');
  await page.locator('.rows .row').first().waitFor();
  await page.evaluate(() => {
    const w = window as unknown as { kept_: boolean[] };
    w.kept_ = [];
    addEventListener('touchstart', (e) => w.kept_.push(e.defaultPrevented));
  });
  const kept = () => page.evaluate(() => (window as unknown as { kept_: boolean[] }).kept_.splice(0));
  const cdp = await ctx.newCDPSession(page);
  const touch = async (x: number, y: number) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  };
  const { width } = page.viewportSize()!;
  // The Inbox has no Back: Safari's own swipe (back, and forward from the right) is left alone.
  await touch(6, 500);
  await touch(width - 6, 500);
  assert.deepEqual(await kept(), [false, false]);
  // A session has: the left edge is ah's swipe, the right still the browser's.
  await page.locator('.rows .row', { hasText: 'Fixer' }).first().tap();
  await page.locator('main.main .session-head').waitFor();
  await settled(page);
  await kept();
  await touch(6, 500);
  await touch(width - 6, 500);
  assert.deepEqual(await kept(), [true, false]);
  assert.deepEqual(errors, []);
  await ctx.close();
});
