// The second half of answers-stand-still.test.ts, which takes longer than a shard of CI may (scripts/ui-shards.mjs): what lies over an answer and goes, and the room a card leaves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { type Page } from 'playwright-core';
import { stood } from './stood.ts';
import { withoutWorker } from './withoutWorker.ts';
import { skip, browser, type Times, type Status, type Change, ANSWERS, TWO, ONE, stateOf, open, LONGER, SETTLE, sees, pressedAfter, TRIES, opened, Late, inTime, givesNone, rest, touched, change, NOT_SENT, line, answers, slid, until, push, watchFar, far, roomSays, waits, ENGINES, own } from './stillBed.ts';

/** For a press that must be refused, and say so: it came while it still had to be. */
const early = async (page: Page) => {
  const ms = await pressedAfter(page);
  if (ms < SETTLE) return;
  await page.context().close();
  throw new Late(String(ms));
};
const NOT_CHANGED = 'Not changed: the page had just moved.';
/** Where everything that's seen stands: what holds nothing else, and has a size. */
const stands = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.card *, .approval *, .ask-banner *, .ns-trust *, section[aria-label="Notices"] *')].filter((e) => !e.children.length).map((e) => { const r = e.getBoundingClientRect(); return r.width * r.height ? [r.x, r.y, r.width, r.height].map((n) => Math.round(n * 10) / 10).join() : ''; }).join('|'));

// The room goes once you've scrolled it away, and nothing you see moves for that.
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: the room a card left goes when it's scrolled off the top, and nothing on the screen moves`, { skip, timeout: 60_000 }, async () => {
  const many = Object.fromEntries('EFGHIJKLMNOPQRST'.split('').map((n) => [n, 'busy'])) as Record<string, Status>;
  const { ctx, page, go } = await open(phone, false, { sessions: { ...TWO, ...many } });
  await opened(page, 'C');
  await touched(page, phone);
  await rest(page);
  go({ sessions: { ...TWO, ...many, A: 'busy' } });
  await change(page, { sessions: { ...TWO, ...many, A: 'busy' } });
  await page.waitForFunction(() => document.querySelectorAll('.need-open').length === 1);
  await page.waitForTimeout(700);
  assert.deepEqual(await roomSays(page), ['A · no longer needs you']);
  const over = () => page.evaluate(() => document.querySelector('.need-open')!.hasAttribute('data-stay-over'));
  // A little: it's still there to be seen, and stays.
  await page.mouse.move(phone ? 200 : 850, 400);
  await page.mouse.wheel(0, 40);
  await page.waitForTimeout(500);
  assert.equal(await over(), true, 'still in sight');
  const top = () => page.evaluate(() => { const card = document.querySelector('.need-open')!; let e = card.parentElement!; while (!(e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement!; return card.getBoundingClientRect().y - e.getBoundingClientRect().y; });
  for (let i = 0; i < 40 && (await top()) > -8; i++) (await page.mouse.wheel(0, 40), await page.waitForTimeout(30));
  assert.ok((await top()) <= -8, `scrolled off: ${await top()}`);
  await watchFar(page);
  await page.waitForFunction(() => !document.querySelector('.need-open')!.hasAttribute('data-stay-over'));
  await page.waitForTimeout(200);
  assert.ok((await far(page)) <= 2, `moved by ${await far(page)} px`);
  assert.ok((await top()) <= -6, 'still scrolled as far');
  // Back at the top there's no gap.
  await page.mouse.wheel(0, -4000);
  await page.waitForTimeout(500);
  const gap = await page.evaluate(() => document.querySelector('.need-open')!.getBoundingClientRect().y - document.querySelector('.section-label')!.getBoundingClientRect().bottom);
  assert.ok(gap < 40, `${Math.round(gap)} px over the card`);
  await ctx.close();
});

// Held in place, but not where the first unfinished drawing of the page had it: a session just opened has its request at the end.
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: a session just opened has its request right over the message box`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open(phone, true, {});
  await page.waitForTimeout(1000);
  const gap = await page.evaluate(() => document.querySelector('.composer')!.getBoundingClientRect().y - document.querySelector('.gui .approval')!.getBoundingClientRect().bottom);
  assert.ok(gap >= 0 && gap < 60, `${Math.round(gap)} px between them`);
  assert.equal(await page.evaluate(() => document.querySelectorAll('[data-stay-last]').length), 0, 'no empty room under it');
  await ctx.close();
});

/** What moves the answers does move them, as it still does while you scroll or type: else they'd be held where they are (web/stay.ts). */
const letMove = (page: Page) => page.evaluate(() => void setInterval(() => dispatchEvent(new WheelEvent('wheel')), 50));
/** The answer at a point: 1, 2 or 3, or 0. */
const AT = `(x, y) => { const b = document.elementFromPoint(x, y)?.closest('.ask-option'); return b ? (/don't ask/.test(b.innerText) ? 2 : /No,/.test(b.innerText) ? 3 : 1) : 0; }`;
for (const phone of [true, false]) {
  // Something over the list grows by `step` a frame until another answer is where the second stood; then the page may be `busy`.
  const creep = async (step: number, busy: number) => {
    for (let tries = 0; ; tries++) {
      const { ctx, page, sent } = await open(phone, false, {});
      await touched(page, phone);
      await letMove(page);
      await rest(page);
      const two = (await answers(page)).find((a) => a.says.endsWith(' 2'))!;
      const [x, y] = [two.x + 60, two.y + two.h / 2];
      await page.evaluate(({ x, y, step, busy, AT }) => new Promise<void>((done) => {
        const at = (0, eval)(AT) as (x: number, y: number) => number;
        const over = Object.assign(document.createElement('div'), { className: 'over' });
        document.querySelector('.inbox-lists')!.before(over);
        let height = 0;
        const grow = () => {
          over.style.height = `${(height += step)}px`;
          if (at(x, y) !== 1) return void requestAnimationFrame(grow);
          // Drawn, and seen: then the page has something else to do.
          requestAnimationFrame(() => setTimeout(() => {
            done();
            if (busy) setTimeout(() => { for (const end = performance.now() + busy; performance.now() < end; ); }, 40);
          }, 20));
        };
        requestAnimationFrame(grow);
      }), { x, y, step, busy, AT });
      if (busy) await page.waitForTimeout(60);
      if (phone) await page.touchscreen.tap(x, y);
      else await page.mouse.click(x, y);
      await page.waitForTimeout(200);
      const t = await page.evaluate(() => ({ ...(window as unknown as Times) }));
      const [after, late] = [Math.round(t.came - t.moved), Math.round(t.down - t.came)];
      await ctx.close();
      if (after < 380 && (!busy || late + after > 420)) return assert.deepEqual(sent, [], `pressed ${after} ms after another answer came there, heard ${late} ms later`);
      assert.ok(tries < 5, `pressed in time (${after} ms after, heard ${late} ms later)`);
    }
  };
  for (const step of [1, 2]) test(`${phone ? 'phone' : 'desktop'}: answers that creep, ${step} px a frame: a press where another slid gives none`, { skip, timeout: 60_000 }, () => creep(step, 0));
  for (const busy of [500, 800]) test(`${phone ? 'phone' : 'desktop'}: a page busy for ${busy} ms judges a press by when the finger came down`, { skip, timeout: 60_000 }, () => creep(60, busy));
}

// A finger that comes down on one thing and is lifted from another gives nothing, however long the other has stood by then.
const OTHER = './keys/remove.sh';
const HELD: Array<[string, { session?: boolean; from: Change; to: Change; over?: number; /** You answered it just before. */ twice?: boolean; on: number; sent: number }]> = [
  // Gone by itself, it leaves only room there: another's card comes up after your own answer. A browser gives no press when
  // what the finger came down on is gone, so this one holds without the guard too: it's here to stay that way.
  ['you answered it, its session ends, and another’s card comes there', { from: { sessions: TWO }, to: { sessions: { ...TWO, A: 'busy' } }, twice: true, on: 0, sent: 0 }],
  ['its session asks something else', { session: true, from: {}, to: { asks: '-next', command: OTHER }, on: 0, sent: 0 }],
  ['on plain words, and an answer comes there', { from: {}, to: {}, over: 60, on: 60, sent: 0 }],
  ['nothing changes', { from: {}, to: {}, on: 0, sent: 1 }],
];
for (const [what, c] of HELD) for (const held of [500, 1200]) test(`phone: a finger down for ${held} ms: ${what}: ${c.sent ? 'its answer is given' : 'none is'}`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent, go } = await open(true, !!c.session, c.from);
  await touched(page, true);
  if (c.over) await push(page, c.over);
  await rest(page);
  const one = (await answers(page)).find((a) => a.says.endsWith(' 1'))!;
  const [x, y] = [one.x + 60, one.y + one.h / 2 - c.on];
  const there = () => page.evaluate(({ x, y, AT }) => ((0, eval)(AT) as (x: number, y: number) => number)(x, y), { x, y, AT });
  assert.equal(await there(), c.on ? 0 : 1, 'what the finger comes down on');
  const cdp = await ctx.newCDPSession(page);
  if (c.twice) {
    await page.touchscreen.tap(x, y);
    await until(() => sent.length === 1, 'your own answer goes out');
    sent.length = 0;
    await page.waitForTimeout(300);
  }
  const from = Date.now();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  go(c.to);
  if (c.over) await push(page, 0);
  else await change(page, c.to);
  await page.waitForTimeout(Math.max(0, held - (Date.now() - from)));
  // A card that just came takes a moment before it feels a finger at all.
  for (const end = Date.now() + 5000; (await there()) !== 1; ) assert.ok(Date.now() < end, 'an answer is under it as it lifts');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(300);
  assert.equal(sent.length, c.sent, sent.join());
  await ctx.close();
});

// Gone by itself, its card leaves only room under the finger, however long that's held.
for (const held of [500, 1200]) test(`phone: a finger down for ${held} ms: its session ends elsewhere: nothing comes under it, and none is given`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent, go } = await open(true, false, waits('AC'));
  await touched(page, true);
  await rest(page);
  const yes = (await answers(page)).find((a) => a.says === 'bbe90020 1')!;
  const [x, y] = [yes.x + 60, yes.y + yes.h / 2];
  await page.evaluate(({ x, y }) => {
    const t = window as unknown as { under: string[] };
    t.under = [];
    const look = () => {
      const card = document.elementFromPoint(x, y)?.closest('.need-open, .need-line');
      const title = card?.querySelector<HTMLElement>('.card-title, .need-title')?.innerText ?? '';
      // The room over a card is the card's own, and nothing in it can be pressed.
      if (title && title !== 'A' && !document.elementFromPoint(x, y)!.closest('.need-gone')) t.under.push(title);
      requestAnimationFrame(look);
    };
    look();
  }, { x, y });
  const cdp = await ctx.newCDPSession(page);
  const from = Date.now();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  go(waits('C'));
  await change(page, waits('C'));
  await page.waitForFunction(() => (document.querySelector('.need-open .card-title') as HTMLElement | null)?.innerText === 'C');
  await page.waitForTimeout(Math.max(0, held - (Date.now() - from)));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(300);
  assert.deepEqual(await page.evaluate(() => [...new Set((window as unknown as { under: string[] }).under)]), [], 'nothing under it');
  assert.deepEqual(sent, []);
  assert.deepEqual(await roomSays(page), ['A · no longer needs you']);
  await ctx.close();
});

// What your own press brings, however long the host takes: another request waits 400 ms from when it's seen (its answer
// goes out at once), a question's next part counts from your press (nothing goes out before the look back), as askGuard.ts
// has it. This guard adds nothing to either, though the conversation scrolls to the new one as it's drawn.
for (const phone of [true, false]) for (const [what, from, to, sees, waits] of [
  ['another request', {}, { asks: '-next', command: LONGER }, 'check.sh', true],
  ['the next part', { part: 0 }, { part: 1 }, 'Part 2', false],
] as Array<[string, Change, Change, string, boolean]>) test(`${phone ? 'phone' : 'desktop'}: ${what}, late after your press, ${waits ? 'takes one once it has waited, and no later' : 'takes one at once'}`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent, go } = await open(phone, true, from, from.part === undefined ? undefined : { at: '#bbe90020', for: '.gui .approval .ask-row' });
  await touched(page, phone);
  await rest(page);
  const first = page.locator('.gui .approval').locator('.ask-option, .ask-row').first();
  await first.waitFor();
  // Once, and by its place: `tap()` and `click()` may scroll the page and try again at once, on what has just moved.
  const r = (await first.boundingBox())!;
  await (phone ? page.touchscreen.tap(r.x + r.width / 2, r.y + r.height / 2) : page.mouse.click(r.x + r.width / 2, r.y + r.height / 2));
  await until(() => sent.length === 1, 'the first press answers');
  await page.waitForTimeout(900);
  go(to);
  const taken = page.evaluate(({ sees, waits }) => new Promise<number>((done) => {
    let seen = 0;
    const look = () => {
      const card = document.querySelector('.gui .approval');
      if (!card?.textContent?.includes(sees)) return void requestAnimationFrame(look);
      seen ||= performance.now();
      // Held, or drawn only just now: the next frames.
      if ((waits && performance.now() - seen < 100) || card.querySelector('[data-new]') || card.closest('[data-new]') || performance.now() - seen < 60) return void requestAnimationFrame(look);
      const on = card.querySelector<HTMLElement>('.ask-option, .ask-row')!;
      const r = on.getBoundingClientRect();
      const at = { bubbles: true, cancelable: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, detail: 1 };
      const under = document.elementFromPoint(at.clientX, at.clientY)!;
      for (const k of ['pointerdown', 'pointerup', 'click']) under.dispatchEvent(new PointerEvent(k, at));
      done(performance.now() - seen);
    };
    look();
  }), { sees, waits });
  await change(page, to);
  const after = await taken;
  await until(() => sent.length === 2, `the press ${Math.round(after)} ms after it was seen is taken`);
  if (waits) assert.ok(after >= 380, `it waited: ${Math.round(after)} ms`);
  await ctx.close();
});

/** Something of its own height comes over the message box, whatever it is: the conversation gets shorter, and scrolls itself to its end. */
const comesUnder = (page: Page) => page.evaluate(() => document.querySelector('.composer')!.before(Object.assign(document.createElement('div'), { style: 'flex: none; height: 60px' })));
for (const phone of [true, false]) for (const [what, act] of [
  ['as you type', (page) => page.evaluate(() => void document.querySelector('.composer textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })))],
  ['as you scroll somewhere else', (page) => page.evaluate(() => void document.querySelector('.composer')!.dispatchEvent(new WheelEvent('wheel', { deltaY: 40, bubbles: true })))],
  ['right after your own scroll', (page) => page.evaluate(() => void document.querySelector('.gui .gui-feed')!.dispatchEvent(new WheelEvent('wheel', { deltaY: 40, bubbles: true })))],
] as Array<[string, (page: Page) => Promise<unknown>]>) test(`${phone ? 'phone' : 'desktop'}: a line comes over the message box ${what}: a press where another answer slid gives none`, { skip, timeout: 60_000 }, async () => {
  const start = async () => {
    const on = await open(phone, true, {});
    await touched(on.page, phone);
    await letMove(on.page);
    await rest(on.page);
    return on;
  };
  let on = await start();
  const before = await answers(on.page);
  await comesUnder(on.page);
  await on.page.waitForTimeout(300);
  await rest(on.page);
  const [p] = slid(before, await answers(on.page));
  assert.ok(p, 'another answer slides there');
  for (let tries = 0; ; tries++) {
    await on.ctx.close();
    on = await start();
    const { page, sent } = on;
    await comesUnder(page);
    // All the while, until it has slid there and once more.
    const there = () => page.evaluate(([x, y]) => { const b = document.elementFromPoint(x, y)?.closest<HTMLElement>('.ask-option'); return b ? (/don't ask/.test(b.innerText) ? 2 : /No,/.test(b.innerText) ? 3 : 1) : 0; }, [p.x, p.y] as const);
    for (let i = 0; i < 400 && (await there()) !== Number(p.is.at(-1)); i++) await act(page);
    await act(page);
    if (phone) await page.touchscreen.tap(p.x, p.y);
    else await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(200);
    const t = await page.evaluate(() => ({ ...(window as unknown as Times) }));
    // On a slow machine it may come only once the answer has stood there: that one counts for nothing.
    if (t.down - t.moved < 380) {
      assert.deepEqual(sent, [], `pressed ${Math.round(t.down - t.moved)} ms after ${p.is} came where ${p.was} was`);
      break;
    }
    assert.ok(tries < 5, 'pressed in time');
  }
  await on.ctx.close();
});

// What people do most in a conversation: write, while the queue over the box grows or empties and the conversation follows its end.
for (const phone of [true, false]) for (const [what, from, to] of [['a message is queued', {}, { queue: ['Then tag it'] }], ['the queued message goes', { queue: ['Then tag it'] }, {}]] as Array<[string, Change, Change]>)
  for (const slow of [1, 6]) test(`${phone ? 'phone' : 'desktop'}${slow > 1 ? ', a slow one, a long answer coming in' : ''}: ${what} as you write: a press where another answer slid gives none`, { skip, timeout: 90_000 }, async () => {
    const start = async () => {
      const on = await open(phone, true, from);
      await touched(on.page, phone);
      await on.page.getByRole('textbox', { name: 'Message', exact: true }).focus();
      await letMove(on.page);
      await rest(on.page);
      return on;
    };
    // Lines enough to keep a slow page busy as the press comes.
    const says = slow > 1 ? `\`\`\`ts\n${Array.from({ length: 160 }, (_, i) => `export const key${i} = rotate('service-${i}', { keepFor: ${i} });`).join('\n')}\n\`\`\`\n\n| Service | Key |\n|---|---|\n${Array.from({ length: 60 }, (_, i) => `| orbit-${i} | ${i} |`).join('\n')}` : undefined;
    let on = await start();
    const before = await answers(on.page);
    on.go(to);
    await change(on.page, to);
    await on.page.waitForTimeout(500);
    await rest(on.page);
    const points = slid(before, await answers(on.page));
    assert.ok(points.length, 'another answer slides there');
    for (const p of points.slice(0, 2)) for (let tries = 0; ; tries++) {
      await on.ctx.close();
      on = await start();
      const { page, sent, ctx } = on;
      if (slow > 1) await (await ctx.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: slow });
      on.go(to);
      await change(page, to);
      const there = () => page.evaluate(({ x, y, AT }) => ((0, eval)(AT) as (x: number, y: number) => number)(x, y), { x: p.x, y: p.y, AT });
      // What was last drawn there: asked between two frames, a page tells where things will be, which nobody has seen.
      await page.evaluate(({ x, y, AT }) => {
        const t = window as unknown as { drawn: Array<[at: number, is: number]> };
        const at = (0, eval)(AT) as (x: number, y: number) => number;
        t.drawn = [];
        const look = () => (setTimeout(() => t.drawn.push([performance.now(), at(x, y)])), requestAnimationFrame(look));
        requestAnimationFrame(look);
      }, { x: p.x, y: p.y, AT });
      // One letter at a time: with 25 of them the message box takes a row more, and slides the answers back again.
      for (const end = Date.now() + 8000; (await there()) !== Number(p.is.at(-1)) && Date.now() < end; ) {
        await page.keyboard.press('a');
        await page.keyboard.press('Backspace');
      }
      await page.keyboard.press('a');
      if (says) void change(page, { ...to, says }).catch(() => {});
      if (phone) await page.touchscreen.tap(p.x, p.y);
      else await page.mouse.click(p.x, p.y);
      await page.waitForTimeout(300);
      const t = await page.evaluate(() => ({ ...(window as unknown as Times) }));
      if (process.env.AH_UI_SAYS) console.log(`WRITE ${what}: ${p.was} → ${p.is}, down ${Math.round(t.came - t.moved)} ms after, heard ${Math.round(t.down - t.came)} ms late, ${sent.length} sent`);
      const lay = await page.evaluate(() => { const t = window as unknown as Times & { drawn: Array<[number, number]> }; return t.drawn.filter(([at]) => at <= t.came).at(-1)?.[1]; });
      // The one that slid there is never given, and the one that lay there before only if it still did as the finger came down: then the press was for it, and is made again.
      if (lay === Number(p.was.at(-1))) assert.ok(sent.every((one) => one === p.was), `${sent} given, with ${p.was} under the finger`);
      // Too late on a slow machine: that one counts for nothing. (What moved after the press isn't what's judged.)
      else if (t.came - t.moved < 380) {
        assert.deepEqual(sent, [], `pressed ${Math.round(t.came - t.moved)} ms after ${p.is} came where ${p.was} was`);
        break;
      }
      assert.ok(tries < 8, 'pressed in time');
    }
    await on.ctx.close();
  });

// Two answers that say the same are still two: each session cut off has its own Restore.
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: another session's Restore comes where one's was: a press there restores neither`, { skip, timeout: 60_000 }, () => inTime(async () => {
  const [from, to]: Change[] = [{ sessions: { A: 'busy' }, cut: ['Orbit', 'Atlas', 'Studio'] }, { sessions: { A: 'busy' }, cut: ['Atlas', 'Studio'] }];
  const { ctx, page, go } = await open(phone, false, from, { at: '', for: '.interrupted-list .btn' });
  const back: string[] = [];
  page.on('request', (r) => void (r.url().endsWith('/restore') && back.push(decodeURIComponent(r.url().split('/').at(-2)!))));
  await touched(page, phone);
  await letMove(page);
  await page.waitForTimeout(900);
  const b = (await page.locator('.interrupted-list .btn').first().boundingBox())!;
  const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
  const press = () => (phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
  await sees(page, `!!document.elementFromPoint(${x}, ${y})?.closest('li')?.textContent.includes('Orbit')`);
  go(to);
  await change(page, to);
  await page.waitForFunction(() => document.querySelectorAll('.interrupted-list .btn').length === 2);
  assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('li')?.textContent?.includes('Atlas'), [x, y] as const), true, 'the next one stands there');
  await press();
  await page.waitForTimeout(150);
  await givesNone(page, () => back);
  await page.waitForTimeout(600);
  await press();
  await until(() => back.length === 1, 'the next press');
  assert.deepEqual(back, ['Atlas']);
  await ctx.close();
}));

// What lies over an answer and goes by itself leaves the finger on its way to it the answer below, which never moved.
const COVERS: Array<[string, (page: Page, at: { x: number; y: number }) => Promise<() => Promise<unknown>>]> = [
  ['a toast', async (page, at) => {
    await page.evaluate(({ x, y }) => {
      const e = Object.assign(document.createElement('section'), { className: 'still-over', textContent: 'Copied the link' });
      e.popover = 'manual';
      e.style.cssText = `position: fixed; inset: auto; left: ${x - 50}px; top: ${y - 20}px; width: 120px; height: 40px; margin: 0`;
      document.body.append(e);
      e.showPopover();
    }, at);
    return () => page.evaluate(() => document.querySelector('.still-over')!.remove());
  }],
  ['one of two toasts', async (page, at) => {
    await page.evaluate(({ x, y }) => {
      const e = Object.assign(document.createElement('section'), { className: 'still-over', innerHTML: '<div style="height: 60px">Copied</div><div style="height: 40px" class="second">Sent</div>' });
      e.popover = 'manual';
      e.style.cssText = `position: fixed; inset: auto; left: ${x - 50}px; top: ${y - 80}px; width: 120px; margin: 0; padding: 0; border: 0`;
      document.body.append(e);
      e.showPopover();
    }, at);
    return () => page.evaluate(() => document.querySelector('.still-over .second')!.remove());
  }],
  ['a sheet that slid in', async (page, at) => {
    await page.evaluate(({ x, y }) => {
      const e = Object.assign(document.createElement('section'), { className: 'still-over', textContent: 'Rename' });
      e.popover = 'manual';
      e.style.cssText = `position: fixed; inset: auto; left: ${x - 50}px; top: ${y - 60}px; width: 120px; height: 120px; margin: 0`;
      document.body.append(e);
      e.showPopover();
      e.animate([{ transform: 'translateY(400px)' }, { transform: 'none' }], 300);
    }, at);
    return () => page.evaluate(() => document.querySelector('.still-over')!.remove());
  }],
  ['a dialog', async (page, at) => {
    await page.evaluate(({ x, y }) => {
      const e = Object.assign(document.createElement('dialog'), { className: 'still-over', textContent: 'Rename' });
      e.style.cssText = `position: fixed; inset: auto; left: ${x - 50}px; top: ${y - 60}px; width: 120px; height: 120px; margin: 0; padding: 0`;
      document.body.append(e);
      e.showModal();
    }, at);
    return () => page.evaluate(() => document.querySelector<HTMLDialogElement>('.still-over')!.close());
  }],
];
for (const phone of [true, false]) for (const [what, lay] of COVERS) test(`${phone ? 'phone' : 'desktop'}: ${what} goes as the finger comes down: the answer under it isn't given`, { skip, timeout: 60_000 }, () => inTime(async () => {
  const { ctx, page, sent } = await open(phone, false, {});
  await touched(page, phone);
  await rest(page);
  const one = (await answers(page)).find((a) => a.says.endsWith(' 1'))!;
  const at = { x: one.x + 60, y: one.y + one.h / 2 };
  const there = () => page.evaluate(({ x, y, AT }) => ((0, eval)(AT) as (x: number, y: number) => number)(x, y), { ...at, AT });
  const press = () => (phone ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y));
  const go = await lay(page, at);
  await page.waitForTimeout(900);
  assert.equal(await there(), 0, 'it lies over the answer');
  await sees(page, `!document.elementFromPoint(${at.x}, ${at.y})?.closest('.ask-option')`);
  await go();
  assert.equal(await there(), 1, 'the answer is under the finger now');
  await press();
  await page.waitForTimeout(200);
  await givesNone(page, () => sent);
  await page.waitForTimeout(500);
  await press();
  await until(() => sent.length === 1, 'the next press');
  await ctx.close();
}));
for (const phone of [true, false]) for (const [how, gap, again] of [['at once', 120, true], ['at once', 300, true], ['fades', 330, true], ['slides', 200, true], ['at once', 60, false]] as Array<['at once' | 'fades' | 'slides', number, boolean]>)
  test(`${phone ? 'phone' : 'desktop'}: something over an answer goes ${how} by your press, ${again ? `the next one ${gap} ms later there gives none, nor a third` : 'and another answer you press right after is given'}`, { skip, timeout: 60_000 }, () => inTime(async () => {
    const { ctx, page, sent } = await open(phone, false, {});
    await touched(page, phone);
    await rest(page);
    const [one, , three] = await answers(page);
    const at = { x: one.x + 60, y: one.y + one.h / 2 };
    const then = again ? at : { x: three.x + 60, y: three.y + three.h / 2 };
    const press = (p: typeof at) => (phone ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y));
    await own(how)(page, at);
    await page.waitForTimeout(700);
    await sees(page, `!!document.elementFromPoint(${at.x}, ${at.y})?.closest('.still-own')`);
    const began = Date.now();
    await press(at);
    const first = await page.evaluate(() => (window as unknown as Times).came);
    await page.waitForTimeout(Math.max(0, gap - (Date.now() - began)));
    await press(then);
    if (!again) return void (await until(() => sent.length === 1, 'the other answer'), assert.deepEqual(sent, [three.says]), await ctx.close());
    if (how === 'at once') await press(at);
    await page.waitForTimeout(150);
    // (One that slid off is still on the page: since when it's gone isn't known, so it counts from that press.)
    await givesNone(page, () => sent, how === 'slides' ? Math.round((await page.evaluate(() => (window as unknown as Times).came)) - first) : undefined);
    await page.waitForTimeout(500);
    await press(at);
    await until(() => sent.length === 1, 'the next press');
    await ctx.close();
  }));

// Another session's card lies over the answers where there's little room, and goes when that one is answered elsewhere.
for (const wait of [0, 150, 300]) test(`phone, the keyboard up: another session's card over an answer goes, a press meant for it ${wait} ms later gives none`, { skip, timeout: 60_000 }, () => inTime(async () => {
  const queue = ['Then tag it', 'And tell support'];
  const [from, asks, to]: Change[] = [{ sessions: { A: 'waiting', C: 'busy' }, queue }, { sessions: { A: 'waiting', C: 'waiting' }, queue }, { sessions: { A: 'waiting', C: 'busy' }, queue }];
  const { ctx, page, sent, go } = await open(true, true, from);
  await touched(page, true);
  await page.setViewportSize({ width: 393, height: 480 });
  await rest(page);
  go(asks);
  await change(page, asks);
  await page.locator('.nudge').waitFor();
  await page.waitForTimeout(900);
  // Where the card lies over an answer.
  const at = await page.evaluate(() => {
    const r = document.querySelector('.nudge')!.getBoundingClientRect();
    for (let y = r.y + 4; y < r.bottom; y += 4) for (let x = r.right - 12; x > r.x; x -= 12) {
      const all = document.elementsFromPoint(x, y);
      if (all[0]?.closest('.nudge') && all.some((e) => e.closest('.ask-option'))) return { x, y };
    }
    return null;
  });
  assert.ok(at, 'the card lies over an answer');
  await sees(page, `!document.elementFromPoint(${at.x}, ${at.y})?.closest('.ask-option')`);
  go(to);
  await change(page, to);
  await page.waitForFunction(({ x, y }) => document.elementFromPoint(x, y)?.closest('.ask-option'), at, { polling: 'raf' });
  await page.waitForTimeout(wait);
  await page.touchscreen.tap(at.x, at.y);
  await page.waitForTimeout(200);
  await givesNone(page, () => sent);
  await page.waitForTimeout(500);
  await page.touchscreen.tap(at.x, at.y);
  await until(() => sent.length === 1, 'the next press');
  await ctx.close();
}));

// The same with what's really there: the list of sessions over the message box.
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: a suggestion pressed twice puts it in the message once, and answers nothing`, { skip, timeout: 60_000 }, () => inTime(async () => {
  const { ctx, page, sent } = await open(phone, true, { sessions: { A: 'waiting', B: 'busy', C: 'idle', D: 'idle', E: 'idle', F: 'idle' } });
  await touched(page, phone);
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await box.click();
  await page.keyboard.type('#');
  await page.locator('.suggest [role="option"]').first().waitFor();
  await page.waitForTimeout(700);
  // A point where a suggestion lies over an answer.
  const at = await page.evaluate(() => {
    for (const o of document.querySelectorAll('.suggest [role="option"]')) {
      const r = o.getBoundingClientRect();
      for (let y = r.y + 4; y < r.bottom; y += 6) for (let x = r.x + 20; x < r.right; x += 40) {
        const all = document.elementsFromPoint(x, y);
        if (o.contains(all[0]) && all.some((e) => e.closest('.ask-option'))) return { x, y };
      }
    }
    return null;
  });
  assert.ok(at, 'a suggestion lies over an answer');
  const press = () => (phone ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y));
  await sees(page, `!!document.querySelector('.suggest')`);
  await press();
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.suggest').count(), 0, 'the first puts it away');
  const there = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.ask-option'), at);
  await press();
  await page.waitForTimeout(200);
  if (process.env.AH_UI_SAYS) console.log(`SUGGEST ${phone ? 'phone' : 'desktop'}: an answer under the second press: ${there}`);
  await givesNone(page, () => sent);
  await ctx.close();
}));

// Whatever can lie over a request, by every way out it has: a press where it was, once it's out of sight, answers nothing.
// (One that covers nothing but itself has no ground beside it: there you press the answer you see.)
type Way = 'Escape' | 'Back' | 'swiped down' | 'typing on' | { press: string; says?: string[] };
const messagesMenu = async (page: Page, phone: boolean) => {
  // On desktop it opens at its message: the last one stands right over the card.
  const m = (await page.locator(phone ? '.gui-feed .bubble' : '.gui-feed .msg.agent').last().boundingBox())!;
  await (phone ? page.touchscreen.tap(m.x + 40, m.y + 20) : page.mouse.click(m.x + 60, m.y + 20, { button: 'right' }));
};
const suggest = async (page: Page, _: boolean, n: number) => {
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await box.click();
  await box.fill('');
  // Closed by Escape, the list stays shut for the same words.
  await page.keyboard.type(`${'so '.repeat(n)}#`);
};
const settings = (page: Page) => page.locator('.composer-options-btn').first().click();
const waysOut = async (page: Page) => page.locator('.ask-way-out').first().click();
/** With words in the box already: a line that puts others in its place moves nothing over it. */
const withWords = async (page: Page) => {
  const words = page.getByRole('textbox', { name: 'Message', exact: true }).first();
  if (!(await words.inputValue())) await words.fill('Half a thought');
  await page.locator('.composer-add').first().click();
};
const LIES: Array<[what: string, on: string, phones: boolean[], open: (page: Page, phone: boolean, n: number) => Promise<unknown>, ways: Array<[way: string, how: Way, phones?: boolean]>]> = [
  ['the suggestions', '.suggest', [true, false], suggest, [['one of them', { press: '.suggest [role="option"]' }], ['Escape', 'Escape'], ['typing on', 'typing on']]],
  ['the message box’s menu', '.popover', [true, false], withWords, [['one of its lines', { press: '.popover [role="menuitem"]', says: ['Attach', 'Photos', 'Previous'] }], ['Escape', 'Escape']]],
  ['a message’s menu', '.action-sheet, .sheet-scrim, .ah-menu', [true, false], messagesMenu, [
    ['its Copy', { press: '.ah-item', says: ['Copy'] }], ['the ground beside it', { press: '.sheet-scrim' }, true], ['Escape', 'Escape'], ['Back', 'Back', true], ['a swipe down', 'swiped down', true],
  ]],
  ['the session’s settings', '.composer-options', [true, false], settings, [['Escape', 'Escape']]],
  ['what waits', '.queue-rows', [true, false], (page) => page.locator('button.queue-fold').click(), [['Escape', 'Escape'], ['typing on', 'typing on']]],
  // (On desktop it opens under the answers, over none.)
  ['the other ways to answer', '.action-sheet, .sheet-scrim, .ah-menu', [true], waysOut, [['the ground beside it', { press: '.sheet-scrim' }], ['a swipe down', 'swiped down']]],
];
for (const [what, on, phones, opens, ways] of LIES) for (const phone of phones) for (const [way, how, only] of ways) if (only === undefined || only === phone) test(`${phone ? 'phone' : 'desktop'}: ${what} over an answer, closed by ${way}: a press where it was gives none`, { skip, timeout: 90_000 }, async () => {
  const { ctx, page, sent } = await open(phone, true, { sessions: { A: 'waiting', B: 'busy', C: 'idle', D: 'idle', E: 'idle', F: 'idle' }, ...(what === 'what waits' && { queue: ['Then tag it', 'And tell support', 'Then the docs', 'Then the site', 'And the notes'] }) });
  await touched(page, phone);
  if (how === 'Back') {
    await page.evaluate(() => (location.hash = ''));
    await page.locator('.need-open .ask-option').first().waitFor();
    await page.evaluate(() => (location.hash = '#bbe90020'));
    await page.locator('.gui .approval .ask-option').first().waitFor();
    await page.locator('.gui .gui-feed .msg.agent').first().waitFor();
  }
  const press = (at: { x: number; y: number }) => (phone ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y));
  const seen: string[] = [];
  // On a phone too it's the words that have the keyboard.
  if (how === 'typing on') await page.locator('.composer textarea').focus();
  let last = { x: 0, y: 0 };
  let n = 0;
  // Counted from when no trace of it is left, a copy that slides off included.
  for (const wait of how === 'Back' ? [150] : [0, 150, 300]) for (let tries = 1; ; tries++) {
    await rest(page);
    await opens(page, phone, n++);
    await page.locator(on).first().waitFor();
    await page.waitForTimeout(600);
    const at = await page.evaluate(({ on, how }) => {
      const over = typeof how === 'object' ? how : { press: on, says: undefined };
      for (const b of document.querySelectorAll<HTMLElement>('.gui .ask-option')) {
        const r = b.getBoundingClientRect();
        // (Its round corners aren't the answer's. Never more than half its height is drawn.)
        const round = Math.min(parseFloat(getComputedStyle(b).borderTopLeftRadius), r.height / 2);
        for (let y = r.y + 4; y < r.bottom; y += 6) for (let x = r.x + 12; x < r.right; x += 24) {
          if (Math.min(x - r.x, r.right - x) < round && Math.min(y - r.y, r.bottom - y) < round) continue;
          const top = document.elementFromPoint(x, y)?.closest<HTMLElement>(over.press);
          if (top && (!over.says || over.says.some((w) => top.innerText.trim().startsWith(w)))) return { x, y };
        }
      }
      return null;
    }, { on, how });
    assert.ok(at, 'it lies over an answer');
    last = at;
    await sees(page, `[...document.querySelectorAll(${JSON.stringify(on)})].some((e) => { const r = e.getBoundingClientRect(); return r.width * r.height > 0; })`);
    if (how === 'Escape') await page.keyboard.press('Escape');
    else if (how === 'Back') await page.goBack();
    else if (how === 'typing on') await page.keyboard.type('zzz');
    else if (how === 'swiped down') {
      const cdp = await ctx.newCDPSession(page);
      const box = (await page.locator('.action-sheet, dialog[open]').first().boundingBox())!;
      const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: box.x + box.width / 2, y }] });
      await touch('touchStart', box.y + 16);
      for (let i = 1; i <= 10; i++) await touch('touchMove', box.y + 16 + i * 30);
      await touch('touchEnd');
    } else await press(at);
    await page.waitForFunction((on) => ![...document.querySelectorAll(on)].some((e) => { const r = e.getBoundingClientRect(); return r.width * r.height > 0; }), on, { polling: 'raf' });
    await page.waitForTimeout(wait);
    seen.push(await page.evaluate(({ x, y }) => (document.elementFromPoint(x, y)?.closest('.ask-option') ? 'answer' : 'other'), at));
    await press(at);
    await page.waitForTimeout(200);
    const ms = await pressedAfter(page);
    if (process.env.AH_UI_SAYS) console.log(`TIME ${phone ? 'phone' : 'desktop'} | ${what} | ${way} | asked ${wait}, came ${ms} ms after it was last seen, ${sent.length} sent`);
    if (ms < SETTLE) {
      assert.deepEqual(sent, [], `pressed ${ms} ms after it was last seen there`);
      await page.waitForTimeout(500);
      break;
    }
    assert.ok(tries < TRIES, `never pressed in time: ${ms} ms after it was last seen there, asked for ${wait}`);
    seen.pop();
    // (Given, its card takes no other for 4 s.)
    await page.waitForTimeout(sent.length ? 4300 : 500);
    sent.length = 0;
  }
  if (process.env.AH_UI_SAYS) console.log(`LIES ${phone ? 'phone' : 'desktop'} | ${what} | ${way} | under the press: ${seen.join(', ')}`);
  if (how !== 'Back') {
    assert.ok(seen.includes('answer'), 'an answer was there to be given');
    await press(last);
    await until(() => sent.length === 1, 'the next press');
  }
  await ctx.close();
});

// The list stands on the box: one fewer in it, and where its first line was there's an answer; the last one gone, it closes, and
// there's one too. (On desktop its ✕ lies beside them.)
const taken = async (queue: string[]) => {
  const { ctx, page, sent } = await open(true, true, { sessions: { A: 'waiting', B: 'busy', C: 'idle', D: 'idle', E: 'idle', F: 'idle' }, queue });
  await touched(page, true);
  await rest(page);
  // (One line on the box is under the answers, until you read further up.)
  if (queue.length === 1) await page.mouse.move(195, 300), await page.mouse.wheel(0, -160);
  await rest(page);
  await page.locator('button.queue-fold').tap();
  await page.locator('.queue-rows > li').nth(queue.length - 1).waitFor();
  await page.waitForTimeout(600);
  const at = await page.evaluate(() => {
    const r = document.querySelector('.queue-rows [aria-label=Remove]')!.getBoundingClientRect();
    const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
    return [...document.querySelectorAll('.gui .ask-option')].some((b) => { const a = b.getBoundingClientRect(); return x > a.x && x < a.right && y > a.y + 4 && y < a.bottom - 4; }) ? { x, y } : null;
  });
  assert.ok(at, 'it lies over an answer');
  const there = `!!document.elementFromPoint(${at.x}, ${at.y})?.closest('.queue-rows')`;
  await sees(page, there);
  const press = () => page.touchscreen.tap(at.x, at.y);
  await press();
  await page.waitForFunction((there) => !(0, eval)(there), there, { polling: 'raf' });
  return { ctx, page, sent, press, answer: () => page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.ask-option'), at) };
};
for (const wait of [0, 150, 300]) test(`phone: the last of what waits gone by its ✕, over an answer: a press where it was, ${wait} ms after, gives none, and one later does`, { skip, timeout: 90_000 }, () => inTime(async () => {
  const { ctx, page, sent, press, answer } = await taken(['Then tag it']);
  await page.waitForTimeout(wait);
  assert.ok(await answer(), 'an answer is there now');
  await press();
  await page.waitForTimeout(300);
  await givesNone(page, () => sent);
  await page.waitForTimeout(700);
  await press();
  await until(() => sent.length === 1, 'the next press');
  await ctx.close();
}));
for (const wait of [0, 1000]) test(`phone: one of what waits gone by its ✕, an answer where it was: a press there ${wait} ms after closes the list and gives none, the next one gives it`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent, press, answer } = await taken(['Then tag it', 'And tell support', 'Then the docs', 'Then the site', 'And the notes']);
  await page.waitForTimeout(wait);
  assert.ok(await answer(), 'an answer is there now');
  assert.equal(await page.locator('.queue-rows > li').count(), 4, 'the list is still open');
  await press();
  await page.locator('.queue-rows').waitFor({ state: 'detached' });
  await page.waitForTimeout(800);
  assert.deepEqual(sent, [], 'beside what is open a press only closes it');
  await press();
  await until(() => sent.length === 1, 'the next press');
  await ctx.close();
});

// What fades slowly is still seen, though a press goes through it: what's under it isn't what you aim at.
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: something over an answer fades for a second: a press meanwhile gives none, nor one right after`, { skip, timeout: 60_000 }, () => inTime(async () => {
  const { ctx, page, sent } = await open(phone, true, {});
  await touched(page, phone);
  await rest(page);
  const at = await page.evaluate(() => { const r = document.querySelector('.gui .ask-option')!.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await page.evaluate(({ x, y }) => {
    const e = Object.assign(document.createElement('div'), { className: 'still-over', role: 'menu' });
    e.style.cssText = `position: fixed; z-index: 9999; left: ${x - 60}px; top: ${y - 60}px; width: 120px; height: 120px; background: gray`;
    document.body.append(e);
  }, at);
  await page.waitForTimeout(700);
  await sees(page, `!!document.querySelector('.still-over')`);
  await page.evaluate(() => {
    const e = document.querySelector<HTMLElement>('.still-over')!;
    e.inert = true;
    e.style.pointerEvents = 'none';
    void e.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 1000, fill: 'forwards' }).finished.then(() => e.remove());
  });
  const press = () => (phone ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y));
  await page.waitForTimeout(600);
  assert.equal(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.ask-option') && !!document.querySelector('.still-over'), at), true, 'the press goes through it to the answer');
  await press();
  await givesNone(page, () => sent);
  await page.waitForFunction(() => !document.querySelector('.still-over'), null, { polling: 'raf' });
  await page.waitForTimeout(200);
  await press();
  await page.waitForTimeout(200);
  await givesNone(page, () => sent);
  await page.waitForTimeout(500);
  await press();
  await until(() => sent.length === 1, 'the next press');
  await ctx.close();
}));

// A press that isn't taken says so in its card: for a while, or until the next press.
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: a refused press says so, moves nothing, and goes by itself or with the next press`, { skip, timeout: 60_000 }, () => inTime(async () => {
  const { ctx, page, sent } = await open(phone, true, {});
  await touched(page, phone);
  const said = () => line(page).then((l) => l.says.length + l.heard.length);
  // Something lay over the first answer, and has just gone.
  const refused = async () => {
    await rest(page);
    const at = await page.evaluate(() => {
      const r = document.querySelector('.gui .ask-option')!.getBoundingClientRect();
      const e = Object.assign(document.createElement('div'), { className: 'still-over', role: 'menu' });
      e.style.cssText = `position: fixed; z-index: 9999; left: ${r.x}px; top: ${r.y}px; width: 160px; height: ${r.height}px; background: gray`;
      document.body.append(e);
      return { x: r.x + 80, y: r.y + r.height / 2 };
    });
    await page.waitForTimeout(700);
    await sees(page, `!!document.querySelector('.still-over')`);
    await page.evaluate(() => document.querySelector('.still-over')!.remove());
    await page.waitForTimeout(50);
    const press = () => (phone ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y));
    await press();
    await early(page);
    await page.locator('[data-not-sent]').first().waitFor({ state: 'attached' });
    return press;
  };
  assert.equal(await said(), 0);
  const was = await stands(page);
  await refused();
  await page.waitForTimeout(3000);
  assert.deepEqual((await line(page)).heard, [NOT_SENT], 'three seconds on it is still there');
  assert.equal(await stands(page), was);
  await until(async () => (await said()) === 0, 'it goes by itself');
  assert.equal(await stands(page), was);
  const press = await refused();
  // Another session's request is nothing to it.
  await change(page, { sessions: { A: 'waiting', B: 'waiting' } });
  await page.waitForTimeout(600);
  assert.equal(await said(), 2, 'still said');
  assert.deepEqual(sent, []);
  await rest(page);
  await press();
  await until(() => sent.length === 1, 'the next press is taken');
  assert.equal(await said(), 0, 'and takes it away');
  await ctx.close();
}));

// On the cards that have no small line of their own for it, it's still the only thing to read where it stands.
const BARE: Array<[string, Change, string]> = [
  ['a command nobody described', { ask: { kind: 'command', text: 'Bash command\n\n  ./keys/rotate.sh\n\nDo you want to proceed?', options: ANSWERS } }, '.card-kind'],
  ['a question in parts', { part: 0 }, '.ask-progress'],
];
for (const phone of [true, false]) for (const [what, change, where] of BARE) test(`${phone ? 'phone' : 'desktop'}, ${what}: the words a refused press leaves stand over no others`, { skip, timeout: 60_000 }, () => inTime(async () => {
  const { ctx, page, sent } = await open(phone, false, change, { at: '', for: '.need-open .ask-row, .need-open .ask-option' });
  await touched(page, phone);
  await rest(page);
  const at = await page.evaluate(() => {
    const r = document.querySelector('.need-open :is(.ask-row, .ask-option)')!.getBoundingClientRect();
    const e = Object.assign(document.createElement('div'), { className: 'still-over', role: 'menu' });
    e.style.cssText = `position: fixed; z-index: 9999; left: ${r.x}px; top: ${r.y}px; width: ${r.width}px; height: ${r.height}px; background: gray`;
    document.body.append(e);
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.waitForTimeout(700);
  await sees(page, `!!document.querySelector('.still-over')`);
  await page.evaluate(() => document.querySelector('.still-over')!.remove());
  await page.waitForTimeout(50);
  await (phone ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y));
  await early(page);
  await page.locator(`${where}[data-not-sent="over"]`).waitFor();
  assert.deepEqual((await line(page)).over, []);
  assert.deepEqual(sent, []);
  await ctx.close();
}));

// What it stands over can still be pressed: here the session's name, there's no other line over that question.
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: under the words a refused press leaves, the session's name still opens it`, { skip, timeout: 60_000 }, () => inTime(async () => {
  const { ctx, page, sent } = await open(phone, false, { ask: { kind: 'approval', text: 'May I go on?' } }, { at: '', for: '.need-open button' });
  await touched(page, phone);
  await rest(page);
  const at = await page.evaluate(() => {
    const r = [...document.querySelectorAll<HTMLElement>('.need-open button')].find((e) => e.textContent!.includes('Approve'))!.getBoundingClientRect();
    const e = Object.assign(document.createElement('div'), { className: 'still-over', role: 'menu' });
    e.style.cssText = `position: fixed; z-index: 9999; left: ${r.x}px; top: ${r.y}px; width: ${r.width}px; height: ${r.height}px; background: gray`;
    document.body.append(e);
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.waitForTimeout(700);
  await sees(page, `!!document.querySelector('.still-over')`);
  await page.evaluate(() => document.querySelector('.still-over')!.remove());
  await page.waitForTimeout(50);
  const press = (x: number, y: number) => (phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
  await press(at.x, at.y);
  await early(page);
  await page.locator('.card-head[data-not-sent="over"]').waitFor();
  assert.deepEqual((await line(page)).over, []);
  const name = (await page.locator('.need-open .card-title').first().boundingBox())!;
  await press(name.x + 6, name.y + name.height / 2);
  await page.waitForFunction(() => location.hash.includes('bbe90020'));
  assert.deepEqual(sent, []);
  await ctx.close();
}));

test('phone: a finger that scrolls from an answer that only just moved is told nothing', { skip, timeout: 60_000 }, () => inTime(async () => {
  const { ctx, page, sent, go } = await open(true, true, { queue: ['Then run the tests'] });
  await touched(page, true);
  await letMove(page);
  await rest(page);
  await page.evaluate(() => {
    const w = window as unknown as { told: number; missed: number; went: number };
    Object.assign(w, { told: 0, missed: 0, went: 0 });
    new MutationObserver((all) => all.forEach((m) => (m.attributeName === 'data-missed' ? w.missed++ : w.told++))).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-missed', 'data-not-sent'] });
    addEventListener('scroll', (e) => (w.went = (e.target as Element).scrollTop), true);
  });
  const card = () => page.evaluate(() => document.querySelectorAll('.gui .ask-option')[1]!.getBoundingClientRect().y);
  const was = await card();
  await sees(page, `document.querySelectorAll('.gui .ask-option')[1]?.getBoundingClientRect().y === ${was}`);
  go({});
  await change(page, {});
  // It moves in two steps (about 12 px, then about 100): at the first, the finger would still be on the same answer, which the guard rightly takes, so wait for the second.
  for (let i = 0; i < 200 && Math.abs((await card()) - was) <= 40; i++) await page.waitForTimeout(5);
  const at = await page.evaluate(() => { const r = document.querySelectorAll('.gui .ask-option')[1]!.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  const cdp = await ctx.newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: at.x, y }] });
  await touch('touchStart', at.y);
  const from = await page.evaluate(() => (window as unknown as { went: number }).went);
  for (let i = 1; i <= 8; i++) await touch('touchMove', at.y + i * 15);
  await touch('touchEnd');
  await page.waitForTimeout(500);
  const saw = await page.evaluate(() => { const w = window as unknown as { told: number; missed: number; went: number }; return { told: w.told, missed: w.missed, went: w.went }; });
  if (!saw.missed) await early(page);
  assert.ok(saw.missed > 0, 'the guard held that finger');
  assert.ok(Math.abs(saw.went - from) > 40, `the conversation scrolled (${from} to ${saw.went})`);
  assert.equal(saw.told, 0);
  assert.deepEqual(sent, []);
  await ctx.close();
}));

// A press that gives no answer changes nothing: the keyboard stays where it was, and the next space or Enter is the
// message's, however much later. (Safari gives a pressed button no focus, but takes it from the message.)
for (const [name, engine, path] of ENGINES) for (const phone of name === 'Firefox' ? [false] : [true, false]) test(`${phone ? 'phone' : 'desktop'}, ${name}: typing on after a press that gave nothing goes on in the message, and answers nothing`, { skip: skip || (engine && !existsSync(path || engine.executablePath()) ? `no ${name}` : false), timeout: 60_000 }, () => inTime(async () => {
  const by = engine ? withoutWorker(await engine.launch(path ? { executablePath: path } : {})) : browser;
  const { ctx, page, sent } = await open(phone, true, {}, undefined, by);
  await touched(page, phone);
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await box.click();
  await page.keyboard.type('Then');
  await rest(page);
  const at = await page.evaluate(() => { const r = document.querySelector('.gui .ask-option')!.getBoundingClientRect(); return { x: r.x + 80, y: r.y + r.height / 2, w: r.width, h: r.height, x0: r.x, y0: r.y }; });
  const press = () => (phone ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y));
  let says = 'Then';
  const goesOn = async (word: string, wait: number, after: string) => {
    await page.waitForTimeout(wait);
    await page.keyboard.type(word, { delay: 20 });
    says += word;
    await page.waitForTimeout(100);
    assert.deepEqual(sent, [], `${after}, ${wait} ms later`);
    assert.equal(await box.inputValue(), says, `${after}, ${wait} ms later`);
  };
  for (const wait of [0, 300, 1000, 3000]) {
    // Something lay over it, and has just gone.
    await page.evaluate(({ x0, y0, w, h }) => {
      const e = Object.assign(document.createElement('div'), { className: 'still-over' });
      e.setAttribute('role', 'menu');
      e.style.cssText = `position: fixed; z-index: 9999; left: ${x0}px; top: ${y0}px; width: ${w}px; height: ${h}px; background: gray`;
      document.body.append(e);
    }, at);
    await page.waitForTimeout(600);
    await sees(page, `!!document.querySelector('.still-over')`);
    await page.evaluate(() => document.querySelector('.still-over')!.remove());
    await page.waitForTimeout(50);
    await press();
    await givesNone(page, () => sent).catch(async (e) => { if (engine) await by.close(); throw e; });
    await goesOn(' so', wait, 'refused');
  }
  await rest(page);
  if (!phone) {
    // Taken as it came down, but lifted beside it.
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x, at.y0 - 60, { steps: 4 });
    await page.mouse.up();
    await goesOn(' on', 300, 'slid off');
  }
  // Enter as well: the message goes its own way, or gets another line, and no answer is given.
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  assert.deepEqual(sent, [], 'Enter');
  // Who comes to an answer by the keyboard gives it by the keyboard.
  await page.locator('.gui .ask-option').first().focus();
  await page.waitForTimeout(700);
  await page.keyboard.press('Space');
  await until(() => sent.length === 1, 'the key on it');
  await ctx.close();
  if (engine) await by.close();
}));

// With the keyboard on an answer, a press that isn't taken still takes the ring away: the keyboard goes with it.
for (const [name, engine, path] of ENGINES) for (const phone of name === 'Firefox' ? [false] : [true, false]) for (const where of ['a session', 'the Inbox']) test(`${phone ? 'phone' : 'desktop'}, ${name}, ${where}: with the keyboard on an answer, a press that wasn't taken leaves no key to give it`, { skip: skip || (engine && !existsSync(path || engine.executablePath()) ? `no ${name}` : false), timeout: 60_000 }, (t) => inTime(async () => {
  const by = engine ? withoutWorker(await engine.launch(path ? { executablePath: path } : {})) : browser;
  if (engine) t.after(() => by.close());
  const { ctx, page, sent } = await open(phone, where === 'a session', {}, undefined, by);
  await touched(page, phone);
  await page.waitForTimeout(1200);
  const answer = page.locator(where === 'a session' ? '.gui .ask-option' : '.need-open .ask-option');
  for (const wait of [0, 700]) {
    await answer.first().focus();
    await page.keyboard.press('ArrowDown');
    assert.equal(await answer.nth(1).evaluate((e) => e === document.activeElement && getComputedStyle(e).outlineStyle), 'solid', 'on the second, with its ring');
    await rest(page);
    const at = (await answer.first().boundingBox())!;
    await page.evaluate(({ x, y, width, height }) => {
      const e = Object.assign(document.createElement('div'), { className: 'still-over' });
      e.setAttribute('role', 'menu');
      e.style.cssText = `position: fixed; z-index: 9999; left: ${x}px; top: ${y}px; width: ${width}px; height: ${height}px; background: gray`;
      document.body.append(e);
    }, at);
    await page.waitForTimeout(600);
    await sees(page, `!!document.querySelector('.still-over')`);
    await page.evaluate(() => document.querySelector('.still-over')!.remove());
    await page.waitForTimeout(50);
    await (phone ? page.touchscreen.tap(at.x + 80, at.y + at.height / 2) : page.mouse.click(at.x + 80, at.y + at.height / 2));
    await givesNone(page, () => sent);
    await page.waitForTimeout(wait);
    assert.equal(await page.evaluate(() => document.activeElement!.closest('.ask-option')?.textContent ?? null), null, 'the keyboard is on no answer');
    await page.keyboard.type(' 2 so', { delay: 15 });
    await page.waitForTimeout(700);
    await page.keyboard.type('2 ', { delay: 15 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    assert.deepEqual(sent, [], `${wait} ms later`);
  }
  await answer.first().focus();
  await page.waitForTimeout(700);
  await page.keyboard.press('Space');
  await until(() => sent.length === 1, 'the key on it');
  await ctx.close();
}));

// Putting things away asks for no care: one after another, as fast as you press, each time where the first one's × was.
for (const phone of [true, false]) for (const gap of [150, 250]) test(`${phone ? 'phone' : 'desktop'}: five notices dismissed one after another, ${gap} ms apart, all go`, { skip, timeout: 60_000 }, async () => {
  const five = ['The build is green', 'The notes are drafted', 'Two packages were updated', 'The tests take 40 s less', 'The site is published'];
  const { ctx, page, go } = await open(phone, false, { sessions: { A: 'busy' }, notices: five }, { at: '', for: '.notice .icon-btn' });
  let left = five;
  await page.route('**/api/notices/dismiss', async (route) => {
    const { ids } = route.request().postDataJSON() as { ids: string[] };
    left = left.filter((n) => !ids.includes(n));
    const to: Change = { sessions: { A: 'busy' }, notices: left };
    go(to);
    await route.fulfill({ json: { dismissed: ids.length } });
    await change(page, to);
  });
  await touched(page, phone);
  await page.waitForTimeout(900);
  const b = (await page.locator('.notice .icon-btn').first().boundingBox())!;
  const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
  const began = Date.now();
  for (let i = 0; i < 5; i++) {
    await page.waitForTimeout(Math.max(0, i * gap - (Date.now() - began)));
    if (phone) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
  }
  await page.waitForTimeout(400);
  if (process.env.AH_UI_SAYS) console.log(`TIDY ${phone ? 'phone' : 'desktop'} ${gap} ms: ${5 - left.length} of 5 in ${Date.now() - began - 400} ms`);
  assert.deepEqual(left, []);
  await ctx.close();
});

test('the trust checkbox, moved a little, is still pressed by its words', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open(false, false, { sessions: { A: 'busy' } }, { at: '#new', for: '.ns-trust input' });
  await touched(page, false);
  await page.waitForTimeout(800);
  const row = page.locator('.ns-trust');
  const box = row.locator('input');
  const was = await box.isChecked();
  const b = (await row.boundingBox())!;
  await row.evaluate((e) => {
    const over = e.previousElementSibling as HTMLElement;
    over.style.paddingBottom = `${parseFloat(getComputedStyle(over).paddingBottom) + 6}px`;
  });
  await page.waitForTimeout(60);
  const [x, y] = [b.x + b.width / 2, b.y + b.height / 2 + 2];
  assert.equal(Math.round((await row.boundingBox())!.y - b.y), 6, 'it moved a little');
  assert.ok(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.ns-trust') && !document.elementFromPoint(x, y)!.matches('input'), [x, y] as const), 'its words are under the pointer');
  await page.mouse.click(x, y);
  await page.waitForTimeout(100);
  assert.equal(await box.isChecked(), !was);
  await ctx.close();
});

for (const phone of [true, false]) for (const [what, from, to, line, want] of [
  ['a card that glided up', { sessions: TWO }, { sessions: { ...TWO, A: 'busy' } }, 'C', 'bbe90022 1'],
  ['a card that glided in', { sessions: { A: 'idle', B: 'busy' } }, { sessions: { A: 'waiting', B: 'busy' } }, undefined, 'bbe90020 1'],
] as Array<[string, Change, Change, string | undefined, string]>) test(`${phone ? 'phone' : 'desktop'}: ${what} takes the first press once it has stood there`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent, go } = await open(phone, false, from, line ? undefined : { at: '', for: '.rows .row' });
  if (line) await opened(page, line);
  await touched(page, phone);
  await page.waitForTimeout(800);
  go(to);
  await change(page, to);
  const yes = page.locator(`[data-need*="${want.split(' ')[0]}"] .ask-option`).first();
  // On a phone one that comes in by itself takes no finger for its first 0.75 s.
  await stood(yes, phone && !line ? 800 : 450);
  const at = (await yes.boundingBox())!;
  // At its place, not on the element: the browser's helper would wait or try again by itself.
  if (phone) await page.touchscreen.tap(at.x + 60, at.y + at.height / 2);
  else await page.mouse.click(at.x + 60, at.y + at.height / 2);
  await until(() => sent.length > 0, 'the first press is taken');
  assert.deepEqual(sent, [want]);
  await ctx.close();
});

const PLACES: Array<[what: string, state: Change, at: string, on: string, view?: 'gui' | 'terminal', then?: Change]> = [
  ['a decision in the Inbox', { sessions: { A: 'busy' }, decision: 'Deploy?' }, '', '.need-open .card-decision .ask-option'],
  ['sessions that were interrupted', { sessions: { A: 'busy' }, interrupted: true }, '', '.need-open .card-interrupted .btn'],
  ['a decision in Jobs', { sessions: { A: 'busy' }, decision: 'Deploy?' }, '#jobs', '.jobs-page .card-decision .ask-option'],
  ['every notice at once', { sessions: { A: 'busy' }, notices: ['The build is green', 'The notes are drafted'] }, '', '.notices-clear'],
  ['the bar under the terminal', {}, '#bbe90020', '.ask-banner .ask-option', 'terminal'],
  ['the trust checkbox', { sessions: { A: 'busy' } }, '#new', '.ns-trust input'],
];
for (const phone of [true, false]) for (const [what, state, at, on, view, then] of PLACES) test(`${phone ? 'phone' : 'desktop'}, ${what}: only a press meant for it`, { skip, timeout: 60_000 }, () => inTime(async () => {
  const { ctx, page, go } = await open(phone, false, state, { at, for: then ? '.gui .gui-feed .msg.agent' : on, view });
  await page.waitForTimeout(500);
  if (then) {
    go(then);
    await change(page, then);
    await page.locator(on).first().waitFor();
  }
  await page.waitForTimeout(900);
  // What reaches the control itself, and where it is once something its own height has come over its card.
  const p = await page.evaluate((on) => {
    const el = document.querySelector<HTMLElement>(on)!;
    const t = window as unknown as { hits: number };
    t.hits = 0;
    el.addEventListener('click', (e) => {
      t.hits++;
      e.preventDefault();
      e.stopPropagation();
    });
    // High up, with room for it to move down.
    el.style.scrollMarginTop = '140px';
    el.scrollIntoView({ block: 'start' });
    const card = el.closest<HTMLElement>('.card, .ask-panel, .ask-banner, .ns-trust, section[aria-label="Notices"]')!;
    // As if by your own hand, or it would be taken back (web/stay.ts).
    dispatchEvent(new WheelEvent('wheel'));
    const over = document.createElement('div');
    over.style.cssText = `flex:none;height:${el.offsetHeight + 24}px`;
    // The bar under the terminal stands on the foot of the page: what comes under it lifts it.
    const lies = el.getBoundingClientRect().y;
    // (It's last seen at its old place right here.)
    (window as unknown as Times).last = performance.now();
    card.before(over);
    if (Math.abs(el.getBoundingClientRect().y - lies) < 2) card.after(over);
    const was = el.getBoundingClientRect();
    return { x: was.x + was.width / 2, y: was.y + was.height / 2 };
  }, on);
  const hits = () => page.evaluate(() => (window as unknown as { hits: number }).hits);
  const press = () => (phone ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y));
  // (A finger has the box's whole row: its label lies over it.)
  assert.ok(await page.evaluate(({ p, on }) => { const there = document.elementFromPoint(p.x, p.y); return !!there && (!!there.closest(on) || !!there.closest('label')?.querySelector(on)); }, { p, on }), 'it is there to press');
  const stood = await stands(page);
  await press();
  const given = await hits();
  await givesNone(page, () => Array(given).fill('hit'));
  // It says so, over no answer, and nothing moves for it.
  await page.waitForTimeout(150);
  const told = await line(page);
  const words = at === '#new' ? NOT_CHANGED : NOT_SENT;
  assert.deepEqual({ ...told, says: told.says.length }, { says: 1, over: [], heard: [words] });
  assert.ok(told.says[0]!.includes(words), told.says[0]);
  assert.equal(await stands(page), stood);
  await page.waitForTimeout(550);
  await press();
  assert.equal(await hits(), 1, 'it has stood there');
  await ctx.close();
}));

// You answer, and what the same session asks next stands on the very spot: whichever comes first, the reply to your answer
// or the word of the next request, and whether the card goes in between or not, a press meant for the first gives nothing for a second.
const BAR = { at: '#bbe90020', for: '.ask-banner .ask-option', view: 'terminal' };
const ASKED: Array<[where: string, open: Parameters<typeof open>[3], first: Change]> = [
  ['the Inbox', undefined, {}],
  ['the conversation', { at: '#bbe90020', for: '.gui .approval .ask-option' }, {}],
  ['a conversation with a queue', { at: '#bbe90020', for: '.gui .approval .ask-option' }, { queue: ['Then tag it', 'And tell support'] }],
  ['under the terminal', BAR, {}],
];
for (const phone of [true, false]) for (const [where, other, first] of ASKED) for (const [order, told, reply, gap] of [
  ['the reply first', 90, 0, false], ['the next request first', 60, 1700, false], ['its card gone in between', 60, 0, true],
] as Array<[string, number, number, boolean]>) for (const by of phone ? ['finger'] : ['mouse', 'digit'])
  test(`${phone ? 'phone' : 'desktop'}, ${where}, ${by}, ${order}: pressed again on the spot, what the session asks next gets no answer for a second, then it does`, { skip, timeout: 60_000 }, () => inTime(async () => {
    const { ctx, page, errors, go } = await open(phone, false, first, other);
    await touched(page, phone);
    await rest(page);
    const given: string[] = [];
    await page.route(/\/choose$/, async (route) => {
      given.push(route.request().postDataJSON().prompt);
      await new Promise((r) => setTimeout(r, given.length > 1 ? 0 : reply));
      await route.fulfill({ json: {} }).catch(() => {});
    });
    const next: Change = { ...first, asks: ' next', command: './keys/drop.sh' };
    // In the page, by its own clock: when each request was drawn, and when each press came down.
    await page.evaluate(({ told, gap, busy, next }) => {
      const t = Object.assign(window as unknown as Times & { push: (type: string, data: unknown) => void }, { stands: 0, presses: [] as number[] });
      const press = (e: Event) => {
        t.presses.push(e.timeStamp);
        if (t.presses.length > 1) return;
        if (gap) setTimeout(() => t.push('state', busy), told);
        setTimeout(() => t.push('state', next), told + (gap ? 120 : 0));
      };
      addEventListener('pointerdown', press, true);
      addEventListener('keydown', press, true);
      const look = () => {
        const on = document.querySelector('.need-open, .approval, .ask-banner');
        if (!on?.textContent?.includes('drop.sh')) return void requestAnimationFrame(look);
        requestAnimationFrame(() => (t.stands = performance.now()));
      };
      look();
    }, { told, gap, busy: stateOf({ ...first, sessions: { ...ONE, A: 'busy' } }), next: stateOf(next) });
    go(next);
    const one = (await answers(page))[0]!;
    const at = { x: one.x + Math.min(60, one.w / 2), y: one.y + one.h / 2 };
    const press = () => (by === 'finger' ? page.touchscreen.tap(at.x, at.y) : by === 'mouse' ? page.mouse.click(at.x, at.y) : page.keyboard.press('1'));
    if (by === 'digit') await page.locator(where === 'the Inbox' ? '.need-open .card-title' : '.ask-panel').first().focus();
    await page.waitForTimeout(700);
    const t = () => page.evaluate(() => { const { stands, presses } = window as unknown as { stands: number; presses: number[] }; return { stands, presses }; });
    const began = Date.now();
    await press();
    // (A digit sooner than 0.6 s after the last goes on with that one, whatever stands there.)
    for (const ms of by === 'digit' ? [800] : [520, 700, 950]) {
      await page.waitForTimeout(Math.max(0, began + ms - Date.now()));
      await press();
    }
    const seen = await t();
    const stood = seen.presses.slice(1).map((p) => Math.round(p - seen.stands));
    if (!seen.stands || stood.some((ms) => ms > 990)) {
      await ctx.close();
      throw new Late(stood.join(' '));
    }
    await page.waitForTimeout(100);
    assert.deepEqual(given, ['ask-A'], `pressed again as it had stood for ${stood.join(', ')} ms`);
    await page.waitForFunction((until) => performance.now() > until, seen.stands + 1100);
    await page.waitForTimeout(by === 'digit' ? 700 : 450);
    const now = (await answers(page))[0]!;
    if (by === 'digit') await page.locator(where === 'the Inbox' ? '.need-open .card-title' : '.ask-panel').first().focus();
    await page.waitForTimeout(50);
    const before = given.length;
    if (by === 'finger') await page.touchscreen.tap(now.x + 60, now.y + now.h / 2);
    else if (by === 'mouse') await page.mouse.click(now.x + 60, now.y + now.h / 2);
    else await page.keyboard.press('1');
    await until(() => given.length === before + 1, 'then it takes one');
    assert.equal(given.at(-1), 'ask-A next');
    assert.deepEqual(errors, []);
    await ctx.close();
  }));

// The same by the keyboard, which is on no answer then: after a pause it opens the quiet row it's on again, and answers nothing that has come into view since.
for (const key of ['Enter', 'Space']) for (const who of ['another session', 'the same session']) for (const ms of [10, 300, 590])
  test(`desktop, the Inbox: ${key} answers, ${who} asks ${ms} ms later, and ${key} again after a pause gives that no answer for a second`, { skip, timeout: 60_000 }, () => inTime(async () => {
    const { ctx, page, errors, go } = await open(false, false, {});
    await touched(page, false);
    await rest(page);
    const given: string[] = [];
    await page.route(/\/choose$/, async (route) => {
      given.push(route.request().postDataJSON().prompt);
      await route.fulfill({ json: {} }).catch(() => {});
    });
    const same = who === 'the same session';
    const next: Change = same ? { asks: ' next' } : { sessions: { ...ONE, A: 'busy', D: 'waiting' } };
    const asked = same ? 'ask-A next' : 'ask-D';
    // In the page, by its own clock: each press, where the keyboard was then, and since when the new request was in view.
    await page.evaluate(({ ms, next, asked }) => {
      const t = Object.assign(window as unknown as { push: (type: string, data: unknown) => void }, { view: 0, keys: [] as Array<{ at: number; row: boolean }> });
      addEventListener('keydown', (e) => {
        t.keys.push({ at: e.timeStamp, row: !!document.activeElement?.matches('a.row, a.side-session') });
        if (t.keys.length === 1) setTimeout(() => t.push('state', next), ms);
      }, true);
      const look = () => {
        if (!document.querySelector(`.need-open[data-asks^="${asked}"]`)) return void requestAnimationFrame(look);
        t.view = performance.now();
      };
      look();
    }, { ms, next: stateOf(next), asked });
    const seen = () => page.evaluate(() => { const { view, keys } = window as unknown as { view: number; keys: Array<{ at: number; row: boolean }> }; return { view, keys }; });
    await page.locator('.need-open .ask-option').first().focus();
    await page.waitForTimeout(700);
    go(next);
    const began = Date.now();
    await page.keyboard.press(key);
    await page.waitForTimeout(Math.max(0, began + 612 - Date.now()));
    await page.keyboard.press(key);
    await page.waitForTimeout(200);
    const { view, keys } = await seen();
    const [first, second] = keys as [typeof keys[0], typeof keys[0]];
    const pause = second.at - first.at;
    // Too soon it goes on with the first; too late the new request may be answered.
    if (pause <= 600 || pause > 990) {
      await ctx.close();
      throw new Late(String(Math.round(pause)));
    }
    const told = `${key} again after ${Math.round(pause)} ms, the request in view for ${view ? Math.round(second.at - view) : 'no'} ms`;
    if (process.env.AH_UI_SAYS) console.log(`TIME ${told}, on a row: ${second.row}, ${given.join()}`);
    assert.deepEqual(given, ['ask-A'], told);
    if (!same) assert.ok(second.row, 'the keyboard is on the row of the session you answered');
    // Space presses no link.
    assert.equal(new URL(page.url()).hash, second.row && key === 'Enter' ? '#bbe90020' : '', told);
    if (!new URL(page.url()).hash) {
      const answer = page.locator(`.need-open[data-asks^="${asked}"]:not([inert]) .ask-option`).first();
      await answer.waitFor();
      await answer.focus();
      await page.waitForTimeout(700);
      await page.keyboard.press(key);
      await until(() => given.length === 2, 'then it takes one');
      assert.equal(given[1], asked);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  }));
