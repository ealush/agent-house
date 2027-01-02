// An answer never changes under a finger (docs/spec/03-attention.md): whatever comes, goes or grows round a
// request, a press at a point of the screen gives the answer that stood there, or none (web/still.ts). Pressed for
// real, at every point where the answer isn't the one that was there, as a finger already on its way does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { type Locator, type Page } from 'playwright-core';
import { withoutWorker } from './withoutWorker.ts';
import { skip, browser, type Times, type Status, type Change, TWO, ONE, said, open, LONGER, sees, pressedAfter, TRIES, opened, Late, inTime, givesNone, rest, touched, change, NOT_SENT, line, type Answer, answers, slid, until, push, watchFar, far, roomSays, needs, waits, ENGINES } from './stillBed.ts';

const HOSTS = { here: true, studio: true };
const TITLE = 'Rotate the API signing keys of every service, then check that yesterday’s still verify';
/** What comes, goes or grows round a request: from, to, and the line opened first. */
type Mover = [what: string, from: Change, to: Change, open?: string];
const INBOX: Mover[] = [
  ['another session asks, and sorts first', { sessions: { ...TWO, A: 'busy' } }, { sessions: TWO }],
  ['a pinned session asks', { sessions: { ...TWO, A: 'busy' } }, { sessions: TWO, pinned: 'A' }],
  ['the card above ends', { sessions: TWO }, { sessions: { ...TWO, A: 'busy' } }, 'C'],
  ['the card below ends', { sessions: TWO }, { sessions: ONE }, 'C'],
  ['a decision comes', {}, { decision: 'Deploy?' }],
  ['a notice comes', {}, { notices: ['The build is green'] }],
  ['a machine goes away', { hosts: HOSTS }, { hosts: { ...HOSTS, studio: false } }],
  ['a machine comes back', { hosts: { ...HOSTS, studio: false } }, { hosts: HOSTS }],
  ['its command is drawn longer', {}, { command: LONGER }],
  ['its title grows', {}, { title: TITLE }],
  ['the bar about an older server comes', {}, { old: true }],
  ['the bar about an older server goes', { old: true }, {}],
];
const SESSION: Mover[] = [
  ['the agent says more', {}, { says: 'One more thing before you answer. '.repeat(12) }],
  ['messages are queued', {}, { queue: ['Then tag it', 'And tell support'] }],
  ['the queue empties', { queue: ['Then tag it', 'And tell support'] }, {}],
  // One alone slides the next answer under the pointer, where two or more move past it.
  ['one message is queued', {}, { queue: ['Then tag it'] }],
  ['the one queued message goes', { queue: ['Then tag it'] }, {}],
  ['another session asks', {}, { sessions: TWO }],
  ['its command is drawn longer', {}, { command: LONGER }],
  ['a machine goes away', { hosts: HOSTS }, { hosts: { ...HOSTS, studio: false } }],
  ['the bar about an older server comes', {}, { old: true }],
];

for (const phone of [true, false]) for (const [where, movers] of [['the Inbox', INBOX], ['a session', SESSION]] as const) {
  for (const [what, from, to, line] of movers) test(`${phone ? 'phone' : 'desktop'}, ${where}, ${what}: a press gives the answer that stood there, or none`, { skip, timeout: 90_000 }, async () => {
    const start = async () => {
      const on = await open(phone, where === 'a session', from);
      if (line) await opened(on.page, line);
      // Somewhere else on the page, once: it's a page you've used.
      await touched(on.page, phone);
      await rest(on.page);
      return on;
    };
    let on = await start();
    const go = async (c: Change) => (on.go(c), await change(on.page, c));
    const before = await answers(on.page);
    assert.ok(before.length >= 3, 'there are answers to press');
    if (where === 'a session') assert.equal(await on.page.locator('.gui .approval .ask-option').count(), 3, 'in the session');
    await go(to);
    // The queue is asked for, and comes a moment later.
    await on.page.waitForTimeout(500);
    await rest(on.page);
    const points = slid(before, await answers(on.page));
    if (process.env.AH_UI_SAYS) console.log(`${phone ? 'phone' : 'desktop'}, ${where}, ${what}: ${points.map((p) => `${p.was} → ${p.is}`).join(', ') || 'nothing slides'}`);
    for (const wait of points.length ? [0, 150, 300] : []) for (const p of points) {
      for (let tries = 0; ; tries++) {
        await on.ctx.close();
        on = await start();
        await go(to);
        const { page, sent } = on;
        const at = () => page.evaluate(() => ({ ...(window as unknown as Times) }));
        await page.waitForFunction(([x, y, says]) => {
          const b = document.elementFromPoint(x as number, y as number)?.closest<HTMLElement>('.ask-option');
          return !!b && (/don't ask/.test(b.innerText) ? 2 : /No,/.test(b.innerText) ? 3 : 1) === says;
        }, [p.x, p.y, Number(p.is.at(-1))] as const, { polling: 'raf' });
        await page.waitForTimeout(wait);
        if (phone) await page.touchscreen.tap(p.x, p.y);
        else {
          await page.mouse.move(p.x, p.y);
          await page.mouse.down();
          const look = await page.evaluate(([x, y]) => {
            const b = document.elementFromPoint(x, y)!.closest('.ask-option')!;
            // (Its transform may be a glide's end: only a scale is a press.)
            return [new DOMMatrix(getComputedStyle(b).transform).a, b.hasAttribute('data-pressed')];
          }, [p.x, p.y] as const);
          if (!sent.length && (await at()).down - (await at()).moved < 380) assert.deepEqual(look, [1, false], 'nor does it look pressed');
          await page.mouse.up();
        }
        const t = await at();
        await page.waitForTimeout(150);
        // A busy machine pressed too late: by then it had stood there long enough.
        if (t.down - t.moved > 380) {
          assert.ok(tries < TRIES, `never pressed in time: ${Math.round(t.down - t.moved)} ms after it came there`);
          continue;
        }
        assert.deepEqual(sent, [], `${Math.round(t.down - t.moved)} ms after, pressed where ${p.was} was, over ${p.is}`);
        assert.equal(t.buzzes, 0, 'and nothing is felt');
        break;
      }
      if (wait || p !== points.at(-1)) continue;
      // Once it has stood there, the very same press is an answer.
      await rest(on.page);
      if (phone) await on.page.touchscreen.tap(p.x, p.y);
      else await on.page.mouse.click(p.x, p.y);
      await until(() => on.sent.length > 0, 'the next press is taken');
      assert.deepEqual(on.sent, [p.is]);
    }
    assert.deepEqual(on.errors, []);
    await on.ctx.close();
  });
}

for (const phone of [true, false]) for (const [where, movers] of [['the Inbox', INBOX], ['a session', SESSION]] as const) {
  for (const [what, from, to, line] of movers) test(`${phone ? 'phone' : 'desktop'}, ${where}, ${what}: the answers stay put, in every frame`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, errors, go } = await open(phone, where === 'a session', from);
    if (line) await opened(page, line);
    await touched(page, phone);
    await rest(page);
    const before = await answers(page);
    assert.ok(before.length >= 3, 'there are answers');
    await page.evaluate(() => {
      const t = window as unknown as { far: number };
      const all = () => new Map([...document.querySelectorAll<HTMLElement>('.ask-option')].map((b) => [`${b.closest('[data-need]')?.getAttribute('data-need')} ${b.innerText.replace(/again for.*/s, '')}`, b.getBoundingClientRect().y]));
      const first = all();
      t.far = 0;
      const look = () => {
        for (const [k, y] of all()) if (first.has(k) && first.get(k)! < innerHeight) t.far = Math.max(t.far, Math.abs(y - first.get(k)!));
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    go(to);
    await change(page, to);
    await page.waitForTimeout(900);
    const far = await page.evaluate(() => (window as unknown as { far: number }).far);
    if (process.env.AH_UI_SHOTS) await page.screenshot({ path: `${process.env.AH_UI_SHOTS}/${phone ? 'phone' : 'desktop'}-${where}-${what}.png`.replaceAll(' ', '-') });
    assert.ok(far <= 2, `moved by ${far} px`);
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}
const middle = async (page: Page, n: number) => {
  const a = (await answers(page))[n];
  return [a.x + 60, a.y + a.h / 2] as const;
};

for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: what doesn't take the answer from under the finger costs no press`, { skip, timeout: 90_000 }, async (t) => {
  const press = (page: Page, x: number, y: number) => (phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
  const each: Array<[string, (page: Page, sent: string[]) => Promise<string[]>]> = [
    ['it moved a little, and the finger is still on it', async (page) => {
      const [x, y] = await middle(page, 2);
      await push(page, 10);
      await press(page, x, y);
      return ['bbe90020 3'];
    }],
    ['it never stops moving, a little', async (page) => {
      const [x, y] = await middle(page, 2);
      await push(page, 0);
      await page.evaluate(() => void setInterval(() => { dispatchEvent(new WheelEvent('wheel')); const o = document.querySelector<HTMLElement>('.over')!; o.style.height = o.style.height === '0px' ? '8px' : '0px'; }, 60));
      await page.waitForTimeout(1200);
      await press(page, x, y);
      return ['bbe90020 3'];
    }],
    ['your own scroll brought it there, and it has stood there as long as anything else that moved', async (page, sent) => {
      // Far enough down to be scrolled to.
      if (!phone) await page.setViewportSize({ width: 1440, height: 420 });
      await push(page, phone ? 400 : 200);
      await rest(page);
      const first = () => page.evaluate(() => { const r = document.querySelector('.ask-option')!.getBoundingClientRect(); return { x: r.x + 60, y: r.y + r.height / 2 }; });
      const y = (await first()).y;
      const far = phone ? 300 : y - 200;
      assert.ok(far > 60, 'it has to be scrolled to');
      if (phone) {
        const cdp = await page.context().newCDPSession(page);
        const at = (type: string, y?: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: 200, y }] } as never);
        await at('touchStart', 700);
        for (let i = 1; i <= 12; i++) await at('touchMove', 700 - i * (far + 15) / 12);
        // Held still before it lifts: a fling would take the next tap to stop it.
        for (let i = 0; i < 6; i++) {
          await page.waitForTimeout(30);
          await at('touchMove', 700 - far - 15 - (i % 2));
        }
        await at('touchEnd');
      } else {
        await page.mouse.move(700, 200);
        await page.mouse.wheel(0, far);
      }
      await page.waitForFunction((to) => document.querySelector('.ask-option')!.getBoundingClientRect().y < to, y - far + 40, { polling: 'raf' });
      await page.waitForFunction(() => performance.now() - (window as unknown as Times).moved > 40, null, { polling: 'raf' });
      const b = await first();
      // Sooner it's refused: nobody can tell your scroll from the page's own.
      if (!phone) {
        await press(page, b.x, b.y);
        const t = await page.evaluate(() => ({ ...(window as unknown as Times) }));
        if (t.down - t.moved < 380) assert.deepEqual(sent, [], 'not yet');
      }
      await page.waitForFunction(() => performance.now() - (window as unknown as Times).moved > 450, null, { polling: 'raf' });
      assert.ok(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.ask-option'), b), 'it is there to press');
      await press(page, b.x, b.y);
      return ['bbe90020 1'];
    }],
    ['a key, whatever moved', async (page) => {
      await page.locator('.ask-option').nth(2).focus();
      await push(page, 60);
      await page.keyboard.press('Enter');
      return ['bbe90020 3'];
    }],
    ['a screen reader, whatever moved', async (page) => {
      await push(page, 60);
      await page.evaluate(() => document.querySelectorAll<HTMLElement>('.ask-option')[2].click());
      return ['bbe90020 3'];
    }],
  ];
  await Promise.all(each.map(([what, act]) => t.test(what, async () => {
    const { ctx, page, sent, errors } = await open(phone, false, {});
    await rest(page);
    const want = await act(page, sent);
    await until(() => sent.length > 0, 'answered');
    assert.deepEqual(sent, want);
    assert.deepEqual(errors, []);
    await ctx.close();
  })));
});

for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: whatever pushes the answers, a press on its way gives none, and the next one is taken`, { skip, timeout: 90_000 }, async () => {
  for (const wait of [0, 150, 300]) await inTime(async () => {
    const { ctx, page, sent } = await open(phone, false, {});
    await rest(page);
    const list = await answers(page);
    const [x, y] = await middle(page, 2);
    const press = () => (phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
    // (Last seen at its old place, the second answer.)
    await sees(page, `!!document.elementFromPoint(${x}, ${y})?.closest('.ask-option')?.innerText.includes('No,')`);
    await push(page, list[2].y - list[1].y);
    await page.waitForTimeout(wait);
    await press();
    await page.waitForTimeout(150);
    await givesNone(page, () => sent);
    assert.equal(await page.evaluate(() => (window as unknown as Times).buzzes), 0, 'and nothing is felt');
    await rest(page);
    await press();
    await until(() => sent.length > 0, 'the next press is taken');
    assert.deepEqual(sent, ['bbe90020 2']);
    await ctx.close();
  });
});

test('it is judged as the press comes down: moved under a held button it still answers, and what slid there does not', { skip, timeout: 60_000 }, async () => {
  for (const [by, want] of [[14, ['bbe90020 3']], [60, []]] as Array<[number, string[]]>) {
    const { ctx, page, sent } = await open(false, false, {});
    await rest(page);
    const [x, y] = await middle(page, 2);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await push(page, by);
    await page.mouse.up();
    await page.waitForTimeout(250);
    assert.deepEqual(sent, want, `moved by ${by} px`);
    await ctx.close();
  }
});

for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}, a session: while the agent goes on writing, an answer takes its press at once`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent } = await open(phone, true, {});
  await rest(page);
  const [x, y] = await middle(page, 2);
  await page.evaluate((entry) => {
    let seq = 99;
    setInterval(() => (window as unknown as { push: (type: string, data: unknown) => void }).push('append', { type: 'append', entries: [{ ...entry, seq: ++seq, id: String(seq) }], head: seq }), 70);
  }, said(99, 'assistant', 'And another line, long enough to take two of them on a phone. '));
  await page.waitForTimeout(900);
  if (phone) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  await until(() => sent.length > 0, 'answered');
  assert.deepEqual(sent, ['bbe90020 3']);
  await ctx.close();
});

// Two are open, you answer the upper one and go on to the lower one, and only then is the upper one over. (With your hand still
// where it answered, the lower one comes up into its place: answer-taken.test.ts.)
for (const phone of [true, false]) for (const after of [900, 2000]) test(`${phone ? 'phone' : 'desktop'}: the upper of two answered, your hand on the lower one, and over ${after} ms later: that one stays put, and its answer is taken there`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent, go } = await open(phone, false, { sessions: TWO });
  await opened(page, 'C');
  await touched(page, phone);
  await rest(page);
  const press = async (which: string) => {
    const a = (await answers(page)).find((one) => one.says === which)!;
    await (phone ? page.touchscreen.tap(a.x + a.w / 2, a.y + a.h / 2) : page.mouse.click(a.x + a.w / 2, a.y + a.h / 2));
  };
  if (process.env.AH_UI_SHOTS) await page.screenshot({ path: `${process.env.AH_UI_SHOTS}/upper-${phone ? 'phone' : 'desktop'}-${after}-1-both.png` });
  // Its session is over before the host has said that it took the answer.
  let took = () => {};
  await page.route('**/choose', async (route) => {
    if (sent.length) return route.fallback();
    sent.push('bbe90020 1');
    await new Promise<void>((done) => (took = done));
    await route.fulfill({ json: {} }).catch(() => {});
  });
  await press('bbe90020 1');
  await until(() => sent.length === 1, 'the upper one is answered');
  await page.waitForTimeout(150);
  // On the lower one's command, where a press opens nothing.
  const lower = (await page.locator('.need-open').nth(1).locator('pre, code').first().boundingBox())!;
  await pressAt(page, phone, lower.x + lower.width / 2, lower.y + lower.height / 2);
  await page.waitForTimeout(after - 250);
  if (process.env.AH_UI_SHOTS) await page.screenshot({ path: `${process.env.AH_UI_SHOTS}/upper-${phone ? 'phone' : 'desktop'}-${after}-2-answered.png` });
  const title = () => page.evaluate(() => { const e = document.querySelector('.need-gone bdi') ?? document.querySelector('.need-open .card-title')!; const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().x; });
  const stood = await title();
  await watchFar(page);
  go({ sessions: { ...TWO, A: 'busy' } });
  await change(page, { sessions: { ...TWO, A: 'busy' } });
  await page.waitForFunction(() => document.querySelectorAll('.need-open').length === 1);
  took();
  await page.waitForTimeout(700);
  if (process.env.AH_UI_SHOTS) await page.screenshot({ path: `${process.env.AH_UI_SHOTS}/upper-${phone ? 'phone' : 'desktop'}-${after}-3-over.png` });
  assert.ok((await far(page)) <= 2, `moved by ${await far(page)} px`);
  assert.deepEqual(await roomSays(page), ['A · no longer needs you']);
  assert.ok(Math.abs((await title()) - stood) <= 1, `the line starts at ${await title()}, the title stood at ${stood}`);
  await press('bbe90022 1');
  await until(() => sent.length === 2, 'the lower one is answered');
  assert.deepEqual(sent, ['bbe90020 1', 'bbe90022 1']);
  await ctx.close();
});
const need = async (page: Page, title: string) => (await needs(page)).find((n) => n.title === title)!;

// The open ones are answered elsewhere, and the one below was only a line: it opened in the upper one's place, its Yes under the finger.
for (const phone of [true, false]) for (const names of ['ABC', 'ABCDE']) for (const [at, meanwhile] of [[0], [430], [900], [430, 'wheel'], [430, 'key']] as Array<[number, string?]>) test(`${phone ? 'phone' : 'desktop'}: the open one of ${names.length} ends elsewhere${meanwhile ? `, a ${meanwhile} as it goes` : ''}: a press where its Yes was, ${at} ms later, answers no other, and the next one opens where its line stood`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent, go } = await open(phone, false, waits(names));
  // Tall enough for the third one's line: at the very bottom the page scrolls to it (its own test, below).
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 1250 });
  await touched(page, phone);
  await rest(page);
  const yes = (await answers(page)).find((a) => a.says === 'bbe90020 1')!;
  const press = (a: Answer) => (phone ? page.touchscreen.tap(a.x + a.w / 2, a.y + a.h / 2) : page.mouse.click(a.x + a.w / 2, a.y + a.h / 2));
  const stood = await need(page, 'C');
  assert.equal(stood.open, false, 'a line until then');
  if (process.env.AH_UI_SHOTS) await page.screenshot({ path: `${process.env.AH_UI_SHOTS}/next-${phone ? 'phone' : 'desktop'}-${names}-1.png` });
  if (meanwhile) await page.evaluate((what) => void document.body.dispatchEvent(what === 'wheel' ? new WheelEvent('wheel', { bubbles: true }) : new KeyboardEvent('keydown', { key: 'Shift', bubbles: true })), meanwhile);
  const to = waits(names.slice(2));
  go(to);
  await change(page, to);
  await page.waitForFunction(() => ![...document.querySelectorAll('.need-open .card-title')].some((e) => (e as HTMLElement).innerText === 'A'));
  await page.waitForTimeout(at);
  await press(yes);
  // On a phone one that opens by itself takes no finger for its first 0.75 s.
  await page.waitForTimeout(phone ? 1000 : 700);
  assert.deepEqual(sent, [], 'the other one is answered');
  const now = await need(page, 'C');
  assert.equal(now.open, true, 'opened by itself');
  // A card's title stands a little lower in it than a line's.
  assert.ok(Math.abs(now.y - stood.y) <= 10, `its title is at ${now.y}, its line's was at ${stood.y}`);
  assert.deepEqual(await roomSays(page), ['A · no longer needs you B · no longer needs you']);
  if (process.env.AH_UI_SHOTS) await page.screenshot({ path: `${process.env.AH_UI_SHOTS}/next-${phone ? 'phone' : 'desktop'}-${names}-2.png` });
  await press((await answers(page)).find((a) => a.says === 'bbe90022 1')!);
  await until(() => sent.length === 1, 'a press on its own answer is taken');
  assert.deepEqual(sent, ['bbe90022 1']);
  await ctx.close();
});

for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: a line at the very bottom opens there: as much scroll as its question needs, and its answers are still out of reach`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, go } = await open(phone, false, waits('ABCDE'));
  await touched(page, phone);
  const end = () => page.evaluate(() => document.querySelector('.tabdock')?.getBoundingClientRect().y ?? innerHeight);
  await page.evaluate((end) => {
    dispatchEvent(new WheelEvent('wheel'));
    const line = document.querySelector<HTMLElement>('.need-line')!;
    line.closest('.page')!.prepend(Object.assign(document.createElement('div'), { style: `flex: none; height: ${end - 2 - line.getBoundingClientRect().bottom}px` }));
  }, await end());
  await rest(page);
  await page.waitForTimeout(700);
  assert.ok((await need(page, 'C')).y > (await end()) - 60, 'at the bottom');
  go(waits('CDE'));
  await change(page, waits('CDE'));
  await page.waitForTimeout(700);
  const now = await need(page, 'C');
  assert.ok(now.open && now.y > 0, 'open, its title in sight');
  assert.ok(Math.abs(now.answers! - (await end())) <= 14, `its answers begin at ${now.answers}, what's seen ends at ${await end()}`);
  await ctx.close();
});

/** Every kind of request, its answer pressed in its card: what it asks, and the button. */
const OWN: Array<[string, Change, string]> = [
  ['a choice', {}, '.ask-option'],
  ['Approve', { ask: { kind: 'command', text: 'Bash command\n\n  ./keys/rotate.sh\n\nDo you want to proceed?' } }, '.btn.primary'],
  ['the last question of a form', { part: 2 }, '[data-row]'],
  ['cut-off sessions', { interrupted: true }, '.btn.primary'],
];
for (const phone of [true, false]) for (const [what, asks, button] of OWN) test(`${phone ? 'phone' : 'desktop'}: ${what} answered by you: the next one comes up into its place, and a second press there gives none`, { skip, timeout: 60_000 }, () => inTime(async () => {
  const cut = !!asks.interrupted;
  const { ctx, page, sent, go } = await open(phone, false, { ...waits(cut ? 'C' : 'ACD'), ...asks }, { at: '', for: '.need-open .btn.primary, .need-open .ask-option, .need-open [data-row]' });
  let posts = 0;
  page.on('request', (r) => void (r.method() === 'POST' && /\/(choose|answer|questions|interruptions?|restore)\b/.test(r.url()) && posts++));
  await touched(page, phone);
  await rest(page);
  const first = await page.evaluate(() => (document.querySelector('.need-open .card-title') as HTMLElement).innerText);
  const at = (await page.locator(`.need-open ${button}`).first().boundingBox())!;
  const press = () => (phone ? page.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2) : page.mouse.click(at.x + at.width / 2, at.y + at.height / 2));
  const stood = await need(page, first);
  // (Its card can go as the host takes the answer: watched from before the press.)
  await sees(page, `[...document.querySelectorAll('.need-open .card-title')].some((e) => e.innerText === ${JSON.stringify(first)})`);
  await press();
  await until(() => posts > 0, 'answered');
  await page.waitForTimeout(600);
  sent.length = 0;
  const to = waits(cut ? 'C' : 'CD');
  go(to);
  await change(page, to);
  await page.waitForFunction(() => (document.querySelector('.need-open .card-title') as HTMLElement | null)?.innerText === 'C');
  await press();
  await page.waitForTimeout(100);
  // The next one takes none for a second.
  const ms = await pressedAfter(page);
  if (ms >= 1000) {
    await ctx.close();
    throw new Late(String(ms));
  }
  assert.deepEqual(sent, [], `pressed ${ms} ms after`);
  await page.waitForTimeout(500);
  const now = await need(page, 'C');
  assert.ok(now.open && Math.abs(now.y - stood.y) <= 2, `its title is at ${now.y}, the answered one's was at ${stood.y}`);
  assert.deepEqual(await roomSays(page), []);
  await ctx.close();
}));

// Nobody has read the next one within a second: a second, impatient press is still for the one you answered.
for (const phone of [true, false]) for (const gap of [450, 650, 900, 1150]) test(`${phone ? 'phone' : 'desktop'}: pressed again ${gap} ms after the next card came up into the place of the one you answered: ${gap < 1000 ? 'not sent, and it says so' : 'its answer is given'}`, { skip, timeout: 60_000 }, () => inTime(async () => {
  const { ctx, page, sent, go } = await open(phone, false, waits('AC'));
  await touched(page, phone);
  await rest(page);
  const yes = (await answers(page)).find((a) => a.says === 'bbe90020 1')!;
  const press = () => (phone ? page.touchscreen.tap(yes.x + yes.w / 2, yes.y + yes.h / 2) : page.mouse.click(yes.x + yes.w / 2, yes.y + yes.h / 2));
  // (Its card goes as the host takes the answer: watched from before the press.)
  await sees(page, `[...document.querySelectorAll('.need-open .card-title')].some((e) => e.innerText === 'A')`);
  await press();
  await until(() => sent.length === 1, 'answered');
  go(waits('C'));
  await change(page, waits('C'));
  await page.waitForFunction((gap) => performance.now() - (window as unknown as Times).last >= gap, gap, { polling: 'raf' });
  await press();
  await page.waitForTimeout(250);
  const ms = await pressedAfter(page);
  if (gap < 1000 && ms >= 1000) {
    await ctx.close();
    throw new Late(String(ms));
  }
  assert.deepEqual(sent.slice(1), gap < 1000 ? [] : ['bbe90022 1'], `pressed ${ms} ms after`);
  const { says, over, heard } = await line(page);
  assert.deepEqual([says.length, over, heard], gap < 1000 ? [1, [], [NOT_SENT]] : [0, [], []]);
  if (process.env.AH_UI_SHOTS && gap === 650) await page.screenshot({ path: `${process.env.AH_UI_SHOTS}/again-${phone ? 'phone' : 'desktop'}.png` });
  // And the next one is taken, once it may be.
  if (gap < 1000) {
    await page.waitForTimeout(1100);
    await press();
    await until(() => sent.length === 2, 'taken after a second');
    assert.equal(sent[1], 'bbe90022 1');
  }
  await ctx.close();
}));

// Only an answer that gets there makes it yours: opening, ticking or selecting something in the card is none.
type On = { page: Page; phone: boolean; sent: string[] };
const pressAt = (page: Page, phone: boolean, x: number, y: number) => (phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
const NONE: Array<[string, Change, (on: On) => Promise<void>, boolean?]> = [
  ['its command pressed', {}, async ({ page, phone }) => {
    const b = (await page.locator('.need-open pre, .need-open code').first().boundingBox())!;
    await pressAt(page, phone, b.x + 20, b.y + b.height / 2);
  }],
  ['Show terminal text pressed', {}, ({ page }) => page.locator('.need-open summary').first().click(), false],
  ['its title pressed, and back', {}, async ({ page }) => {
    await page.locator('.need-open .card-title').first().click();
    await page.locator('.gui .approval, .ask-banner').first().waitFor();
    await page.goBack();
    await page.locator('.need-open .ask-option').first().waitFor();
    await rest(page);
  }],
  ['an answer pressed that was refused', {}, async ({ page, phone, sent }) => {
    const first = (await answers(page)).find((a) => a.says === 'bbe90020 1')!;
    await page.evaluate(() => {
      dispatchEvent(new WheelEvent('wheel'));
      document.querySelector('.need-open')!.closest('.page')!.prepend(Object.assign(document.createElement('div'), { style: 'flex: none; height: 90px' }));
    });
    await page.waitForFunction((y) => document.querySelector('.need-open .ask-option')!.getBoundingClientRect().y > y + 60, first.y, { polling: 'raf' });
    await pressAt(page, phone, first.x + 60, first.y + 90 + first.h / 2);
    await page.waitForTimeout(100);
    assert.deepEqual([sent, (await line(page)).says.length], [[], 1], 'refused, and says so');
  }],
  ['an answer pressed that never got there', {}, async ({ page, phone }) => {
    await page.route('**/choose', (r) => r.abort());
    const first = (await answers(page)).find((a) => a.says === 'bbe90020 1')!;
    await pressAt(page, phone, first.x + 60, first.y + first.h / 2);
  }],
  ['a step of a form answered, with more to come', { part: 0 }, async ({ page, sent }) => {
    await page.locator('.need-open [data-row]').first().click();
    const next = page.locator('.need-open button[type="submit"]').first();
    if (await next.count()) await next.click();
    await until(() => sent.length === 1, 'the step is sent');
    sent.length = 0;
  }],
];
for (const phone of [true, false]) for (const [what, asks, act, only] of NONE) if (only === undefined || only === phone) test(`${phone ? 'phone' : 'desktop'}: ${what} is no answer: it ends elsewhere right after, and the next one opens where its line stood`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent, go } = await open(phone, false, { ...waits('AC'), ...asks }, { at: '', for: '.need-open .ask-option, .need-open [data-row]' });
  await touched(page, phone);
  await rest(page);
  // (A's own: the first card there is, until it goes.)
  const first = page.locator('.need-open').first().locator('.ask-option, [data-row]').first();
  let was = (await first.boundingBox())!;
  await act({ page, phone, sent });
  await page.waitForTimeout(900);
  // A step that's sent takes its choices with it, and what's below comes up.
  const there = !!(await first.count());
  // (The other card's answers may stand there by now, and take a press: what's pressed is A's own place.)
  was = (await (there ? first : page.locator('.need-open .card-title').first()).boundingBox())!;
  const stood = await need(page, 'C');
  go(waits('C'));
  await change(page, waits('C'));
  await page.waitForFunction(() => (document.querySelector('.need-open .card-title') as HTMLElement | null)?.innerText === 'C');
  await page.waitForTimeout(500);
  await pressAt(page, phone, was.x + 60, was.y + was.height / 2);
  await page.waitForTimeout(300);
  assert.deepEqual(sent, [], 'a press where its first answer was');
  const now = await need(page, 'C');
  // From the very bottom the page scrolls for its question: never down.
  assert.ok(now.open && now.y <= stood.y + 10 && (there ? now.y > was.y + was.height : now.y > stood.y - 10), `its title is at ${now.y}, its line's was at ${stood.y}`);
  assert.deepEqual(await roomSays(page), ['A · no longer needs you']);
  await ctx.close();
});

// Opened, it would reach down to where the one that went had its answers.
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: only lines over the open one that ends elsewhere: they stay lines till you open one`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent, go } = await open(phone, false, waits('ABCD'));
  await page.locator('.need-line').nth(1).click();
  await touched(page, phone);
  await rest(page);
  for (const names of ['CD', 'C']) {
    go(waits(names));
    await change(page, waits(names));
    await page.waitForTimeout(700);
  }
  assert.deepEqual((await needs(page)).map((n) => [n.title, n.open]), [['C', false]]);
  // Whatever is drawn next, and whoever else asks.
  go(waits('CE'));
  await change(page, waits('CE'));
  await page.waitForFunction(() => document.querySelectorAll('.need-line, .need-open').length === 2);
  await page.waitForTimeout(300);
  assert.deepEqual((await needs(page)).map((n) => [n.title, n.open]), [['C', false], ['E', false]]);
  await page.locator('.need-line').first().click();
  await page.waitForTimeout(500);
  assert.deepEqual((await needs(page)).map((n) => [n.title, n.open]), [['C', true], ['E', false]]);
  assert.deepEqual(sent, []);
  await ctx.close();
});

// A short page has nothing to scroll back: there the room comes under it, whatever pushed.
for (const [name, engine, path] of ENGINES) for (const size of [{ width: 390, height: 844 }, { width: 430, height: 932 }, { width: 1240, height: 900 }, { width: 1920, height: 1080 }]) test(`${size.width} wide, ${name}: something comes over the list of a page too short to scroll, and no answer moves`, { skip: skip || (path === undefined && `no ${name}`), timeout: 60_000 }, async (t) => {
  const by = engine ? withoutWorker(await engine.launch(path ? { executablePath: path } : {})) : browser;
  if (engine) t.after(() => by.close());
  // (Firefox has no phone of its own: its window is as narrow.)
  const phone = size.width < 600 && name !== 'Firefox';
  const { ctx, page } = await open(phone, false, { sessions: { ...ONE } }, undefined, by);
  await page.setViewportSize(size);
  await touched(page, phone);
  await rest(page);
  const stood = await answers(page);
  assert.equal(stood.length, 3);
  for (const height of [68, 300]) {
    // By each frame as it's drawn, for half a second. (No hand of yours: as a line or a bar of the page's own comes.)
    const drawn = await page.evaluate((height) => new Promise<number[]>((done) => requestAnimationFrame((from) => {
      const y = () => document.querySelector('.need-open .ask-option')!.getBoundingClientRect().y;
      const was = y();
      const off: number[] = [];
      document.querySelector('.inbox-lists')!.before(Object.assign(document.createElement('div'), { style: `height: ${height}px` }));
      const look = (now: number) => setTimeout(() => (off.push(Math.round(Math.abs(y() - was))), now - from < 500 ? requestAnimationFrame(look) : done(off)));
      look(from);
    })), height);
    assert.ok(drawn.length > 3, `${drawn.length} frames`);
    assert.ok(Math.max(...drawn) <= 1, `${height} px came, and frame by frame the answers were off by ${drawn}`);
    const now = await answers(page);
    assert.deepEqual(now.map((a) => a.says), stood.map((a) => a.says));
    assert.ok(now.every((a, i) => Math.abs(a.y - stood[i]!.y) <= 1), `${now.map((a) => a.y)}, they stood at ${stood.map((a) => a.y)}`);
  }
  await ctx.close();
});

// What a crash cut off is told by a part of the page of its own, which may come late: only its first line stands there till then.
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: the card about sessions cut off gets its answers late, and those under it stay`, { skip, timeout: 60_000 }, async () => {
  const cut = { cut: ['Orbit', 'Atlas', 'Studio'] };
  const { ctx, page, go, errors } = await open(phone, false, { ...cut, late: 'InterruptedCard' });
  await touched(page, phone);
  await rest(page);
  const card = page.locator('.need-open .card-interrupted');
  assert.equal((await card.innerText()).trim(), '3 sessions were interrupted');
  assert.equal(await card.locator('button').count(), 0);
  const [stood, height] = [await answers(page), (await card.boundingBox())!.height];
  assert.equal(stood.length, 3, 'the request under it');
  // By each frame as it's drawn, until half a second after.
  const drawn = page.evaluate(() => new Promise<number[]>((done) => {
    const y = () => document.querySelector('.need-open .ask-option')!.getBoundingClientRect().y;
    const [was, off] = [y(), [] as number[]];
    let from = 0;
    const look = (now: number) => setTimeout(() => {
      off.push(Math.round(Math.abs(y() - was)));
      if (!from && document.querySelector('.card-interrupted .btn')) from = now;
      if (from && now - from > 500) done(off);
      else requestAnimationFrame(look);
    });
    requestAnimationFrame(look);
  }));
  go(cut);
  assert.ok(Math.max(...(await drawn)) <= 1, `frame by frame the answers were off by ${await drawn}`);
  assert.ok((await card.boundingBox())!.height > height + 100, 'it grew');
  assert.equal(await card.getByRole('button', { name: 'Restore', exact: true }).count(), 3);
  assert.equal(await card.getByRole('button', { name: 'Restore all' }).count(), 1);
  assert.deepEqual(errors, []);
  await ctx.close();
});

// What the open one leaves is given to nobody, also not to one that wasn't there yet: it comes under that place, at once or
// soon after, and where the gone one's answers were nothing answers it at any time.
/** What comes after A, each so long after the one before; the one that opens, with what its first answer sends; what the room says. */
const COMES: Array<[what: string, steps: Array<[wait: number, to: Change]>, opens: string, gives: string, says: string]> = [
  ['another session asks in the same moment', [[0, waits('D')]], 'D', 'bbe90023 1', 'A · no longer needs you'],
  ...[100, 600, 2000].map((ms): (typeof COMES)[number] => [`another session asks ${ms} ms later`, [[0, waits('')], [ms, waits('D')]], 'D', 'bbe90023 1', 'A · no longer needs you']),
  ['three ask in the same moment', [[0, waits('DEF')]], 'D', 'bbe90023 1', 'A · no longer needs you'],
  ['its own session asks something else in the same moment', [[0, { ...waits('A'), asks: '-next', command: LONGER }]], 'A', 'bbe90020 1', 'A · asks something else now'],
  ['its own session asks something else 300 ms later', [[0, waits('')], [300, { ...waits('A'), asks: '-next', command: LONGER }]], 'A', 'bbe90020 1', 'A · asks something else now'],
  ['a job asks in the same moment', [[0, { ...waits(''), decision: 'Deploy?' }]], 'Deploy?', '', 'A · no longer needs you'],
  ['a review comes in the same moment', [[0, { ...waits(''), review: 'Sign in twice' }]], 'Sign in twice', '', 'A · no longer needs you'],
  ['another session asks, ends too, and a third asks', [[0, waits('D')], [700, waits('E')]], 'E', 'bbe90024 1', 'D · no longer needs you'],
];
for (const [name, engine, path] of ENGINES) for (const phone of name === 'Firefox' ? [false] : [true, false]) for (const [what, steps, opens, gives, says] of COMES) if (!engine || COMES[0]![0] === what) test(`${phone ? 'phone' : 'desktop'}, ${name}: the only request ends elsewhere, ${what}: it opens under the gone one's place, which stays bare`, { skip: skip || (engine && !existsSync(path || engine.executablePath()) ? `no ${name}` : false), timeout: 60_000 }, async (t) => {
  const by = engine ? withoutWorker(await engine.launch(path ? { executablePath: path } : {})) : browser;
  if (engine) t.after(() => by.close());
  const { ctx, page, errors, sent, go } = await open(phone, false, waits('A'), undefined, by);
  await touched(page, phone);
  await rest(page);
  const were = await answers(page);
  const yes = were.find((a) => a.says === 'bbe90020 1')!;
  const place = (await page.locator('.need-open').boundingBox())!;
  const asked = await page.locator('.need-open').getAttribute('data-asks');
  for (const [wait, to] of steps) {
    await page.waitForTimeout(wait);
    go(to);
    await change(page, to);
  }
  await page.waitForFunction(({ opens, asked }) => [...document.querySelectorAll<HTMLElement>('.need-open')].some((e) => e.dataset.asks !== asked && e.querySelector<HTMLElement>('.card-title')?.innerText === opens), { opens, asked });
  // At any time, not only while a new request takes no press anyway.
  for (const wait of [100, 500, 800]) {
    await page.waitForTimeout(wait);
    await pressAt(page, phone, yes.x + 60, yes.y + yes.h / 2);
  }
  await page.waitForTimeout(150);
  assert.deepEqual(sent, [], 'nothing answers where the gone one was');
  assert.equal(await page.locator('.need-open').count(), 1);
  const on = page.locator('.need-open');
  const head = (await on.locator('.card-title').boundingBox())!;
  assert.ok(head.y + head.height <= 900 && head.y >= 0, `its title is on the screen: ${head.y}`);
  if (steps.length < 2 || steps[0]![1].sessions!.D !== 'waiting') assert.ok(head.y >= place.y + place.height, `under the gone card's end: ${head.y}, ${place.y + place.height}`);
  assert.deepEqual(await roomSays(page), [says]);
  if (process.env.AH_UI_SHOTS && !engine) await page.screenshot({ path: `${process.env.AH_UI_SHOTS}/bare-${phone ? 'phone' : 'desktop'}-${what.replace(/\W+/g, '-')}.png` });
  // The new one is answered where it is, and stays there until then.
  if (gives) {
    // A phone's tabs lie over the page's end.
    await on.locator('.ask-option').first().evaluate((e) => e.scrollIntoView({ block: 'center' }));
    await rest(page);
    const mine = (await answers(page)).find((a) => a.says === gives)!;
    await pressAt(page, phone, mine.x + 60, mine.y + mine.h / 2);
    await until(() => sent.length === 1, 'its own answer is taken');
    assert.deepEqual(sent, [gives]);
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("a review that's a line tells a layer you never reviewed from one that changed since", { skip, timeout: 60_000 }, async () => {
  for (const [never, says] of [[true, "Pushed fixes · you haven't reviewed this layer yet"], [false, 'Updated since your review']] as const) {
    const { ctx, page, errors } = await open(false, false, { ...waits('AB'), review: 'Sign in twice', never });
    const line = page.locator('.need-line', { hasText: 'Sign in twice' });
    await line.waitFor();
    assert.equal((await line.locator('.need-ask').innerText()).trim(), says);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: the room over one that came as the open one went goes when it's scrolled off the top, and nothing on the screen moves`, { skip, timeout: 60_000 }, async () => {
  const many = Object.fromEntries('EFGHIJKLMNOPQRSTUVWXYZ'.split('').map((n) => [n, 'busy'])) as Record<string, Status>;
  const to: Change = { sessions: { A: 'busy', B: 'busy', C: 'busy', D: 'waiting', ...many } };
  const { ctx, page, go } = await open(phone, false, { sessions: { ...to.sessions, A: 'waiting', D: 'busy' } });
  await touched(page, phone);
  await rest(page);
  go(to);
  await change(page, to);
  const card = page.locator('.need-open', { hasText: 'D' });
  await card.waitFor();
  await page.waitForTimeout(1000);
  const room = () => page.evaluate(() => parseFloat(document.querySelector<HTMLElement>('.need-open')!.style.getPropertyValue('--stay-over')) || 0);
  assert.ok((await room()) > 100, 'room over it');
  const y = async () => Math.round((await card.locator('.ask-option').first().boundingBox())!.y);
  const before = await y();
  const by = await page.evaluate(() => {
    const e = document.querySelector<HTMLElement>('.need-open')!;
    let box = e.parentElement!;
    while (!(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement!;
    const need = Math.ceil(e.getBoundingClientRect().top - box.getBoundingClientRect().top) + 8;
    const from = box.scrollTop;
    box.scrollTop += need;
    return box.scrollTop - from;
  });
  assert.equal(await y(), before - by, 'it moved with the scroll');
  await page.waitForTimeout(500);
  assert.equal(await room(), 0, 'the room has gone');
  assert.ok(Math.abs((await y()) - (before - by)) <= 1, 'and nothing you see moved for it');
  await ctx.close();
});

for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: two open, and the upper one's session asks something else in the same moment: a line, and the lower one stays where it is`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, sent, go } = await open(phone, false, waits('AC'));
  await opened(page, 'C');
  await touched(page, phone);
  await rest(page);
  const yes = (await answers(page)).find((a) => a.says === 'bbe90020 1')!;
  const lower = await need(page, 'C');
  const to: Change = { ...waits('AC'), asks: '-next', command: LONGER };
  go(to);
  await change(page, to);
  for (const wait of [150, 500, 800]) {
    await page.waitForTimeout(wait);
    await pressAt(page, phone, yes.x + 60, yes.y + yes.h / 2);
  }
  await page.waitForTimeout(150);
  assert.deepEqual(sent, [], 'nothing answers where the gone one was');
  assert.deepEqual((await needs(page)).map((n) => [n.title, n.open]), [['A', false], ['C', true]]);
  assert.ok(Math.abs((await need(page, 'C')).y - lower.y) <= 1, 'the lower one has not moved');
  assert.deepEqual(errors, []);
  await ctx.close();
});

// A card that stood open before, with an older request, is a line like any other.
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: two that stood open ask again later: the line of the second opens at a press`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, sent, go } = await open(phone, false, waits('AC'));
  const press = (on: Locator) => (phone ? on.tap() : on.click());
  await page.waitForFunction(() => document.querySelectorAll('.need-open').length === 2);
  await page.waitForTimeout(300);
  for (const to of [waits(''), { ...waits('AC'), anew: '-later' }]) {
    go(to);
    await change(page, to);
    await page.waitForTimeout(700);
  }
  assert.deepEqual((await needs(page)).map((n) => [n.title, n.open]), [['A', true], ['C', false]]);
  await press(page.locator('.need-line'));
  await page.waitForTimeout(500);
  assert.deepEqual((await needs(page)).map((n) => [n.title, n.open]), [['A', true], ['C', true]]);
  assert.deepEqual(sent, []);
  assert.deepEqual(errors, []);
  await ctx.close();
});
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: two open, the upper one goes for a moment and comes back asking something else: a line, and nothing answers where it was`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, sent, go } = await open(phone, false, waits('AC'));
  await opened(page, 'C');
  await touched(page, phone);
  await rest(page);
  const yes = (await answers(page)).find((a) => a.says === 'bbe90020 1')!;
  const lower = await need(page, 'C');
  for (const [wait, to] of [[0, waits('C')], [300, { ...waits('AC'), asks: '-next' }]] as Array<[number, Change]>) {
    await page.waitForTimeout(wait);
    go(to);
    await change(page, to);
  }
  for (const wait of [150, 500, 800]) {
    await page.waitForTimeout(wait);
    await pressAt(page, phone, yes.x + 60, yes.y + yes.h / 2);
  }
  await page.waitForTimeout(150);
  assert.deepEqual(sent, [], 'nothing answers where the gone one was');
  assert.deepEqual((await needs(page)).map((n) => [n.title, n.open]), [['C', true], ['A', false]]);
  assert.ok(Math.abs((await need(page, 'C')).y - lower.y) <= 1, 'the lower one has not moved');
  assert.deepEqual(errors, []);
  await ctx.close();
});

// Your own answers: the next part of your question comes back where it was, and another session's request, however soon after, waits its second.
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: between two parts of a question you're answering the card goes and comes back: in its own place`, { skip, timeout: 60_000 }, async () => {
  const first: Change = { ...waits('A'), part: 0 };
  const { ctx, page, go } = await open(phone, false, first, { at: '', for: '.need-open .ask-row' });
  await touched(page, phone);
  await rest(page);
  const title = page.locator('.need-open .card-title');
  const y = (await title.boundingBox())!.y;
  await page.locator('.need-open .ask-row').first().click();
  for (const [wait, to] of [[200, { ...waits(''), part: 0 }], [500, { ...waits('A'), part: 1 }]] as Array<[number, Change]>) {
    await page.waitForTimeout(wait);
    go(to);
    await change(page, to);
  }
  await page.locator('.need-open', { hasText: 'Part 2' }).waitFor();
  await page.waitForTimeout(300);
  assert.ok(Math.abs((await title.boundingBox())!.y - y) <= 1, 'where part 1 was');
  assert.deepEqual(await roomSays(page), []);
  await ctx.close();
});
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: you answer the only one, and another asks 300 ms after it went: a second press there isn't sent for a second, and it says so`, { skip, timeout: 60_000 }, () => inTime(async () => {
  const { ctx, page, sent, go } = await open(phone, false, waits('A'));
  await touched(page, phone);
  await rest(page);
  const yes = (await answers(page)).find((a) => a.says === 'bbe90020 1')!;
  const press = () => pressAt(page, phone, yes.x + 60, yes.y + yes.h / 2);
  await press();
  await until(() => sent.length === 1, 'answered');
  go(waits(''));
  await change(page, waits(''));
  await page.waitForTimeout(300);
  await sees(page, `!document.querySelector('.need-open')`);
  go(waits('D'));
  await change(page, waits('D'));
  await page.waitForFunction(() => performance.now() - (window as unknown as Times).last >= 600, null, { polling: 'raf' });
  await press();
  await page.waitForTimeout(150);
  const ms = await pressedAfter(page);
  if (ms >= 1000) {
    await ctx.close();
    throw new Late(String(ms));
  }
  assert.deepEqual(sent.slice(1), [], `pressed ${ms} ms after`);
  assert.deepEqual((await line(page)).heard, [NOT_SENT]);
  await page.waitForTimeout(1100);
  await press();
  await until(() => sent.length === 2, 'taken after a second');
  assert.equal(sent[1], 'bbe90023 1');
  await ctx.close();
}));

// Your answer counts for the card that went by it, not for what comes there after.
for (const phone of [true, false]) for (const after of [500, 900]) test(`${phone ? 'phone' : 'desktop'}: you answered, it asked on, and 2 s later asks something else by itself: a press ${after} ms after where its answer was gives none`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, sent, go } = await open(phone, false, waits('A'));
  await touched(page, phone);
  await rest(page);
  const yes = (await answers(page)).find((a) => a.says === 'bbe90020 1')!;
  const press = () => pressAt(page, phone, yes.x + 60, yes.y + yes.h / 2);
  await press();
  await until(() => sent.length === 1, 'answered');
  for (const asks of ['-second', '-third']) {
    const to = { ...waits('A'), asks };
    go(to);
    await change(page, to);
    if (asks === '-second') await page.waitForTimeout(2000);
  }
  await page.waitForTimeout(after);
  await press();
  await page.waitForTimeout(200);
  assert.deepEqual(sent.slice(1), []);
  assert.deepEqual(errors, []);
  await ctx.close();
});

// The room is for a hand on its way. It closes while none can be on its way to an answer, never by the time under a finger, and no page rests with a hole.
const GOES: Array<[string, Change]> = [['has gone', { sessions: { ...TWO, A: 'busy' } }], ['asks something else', { ...waits('AC'), asks: '-next', command: LONGER }]];
const SHUTS: Array<[what: string, phone: boolean, does: (page: Page) => Promise<unknown>]> = [
  ['a tap beside the list', true, async (page) => { const t = (await page.locator('h1.page-title button').boundingBox())!; await page.touchscreen.tap(t.x + t.width + 40, t.y + t.height / 2); }],
  ['the page hidden and back', true, (page) => page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')))],
  ['a press beside the list', false, (page) => page.mouse.click(700, 20)],
  ['the mouse off the list', false, (page) => page.mouse.move(60, 600)],
];
const OVER = "!!document.querySelector('.need-open[data-stay-over]')";
/** C is open under the room A left. */
const withRoom = async (phone: boolean, to: Change) => {
  const all = await open(phone, false, waits('AC'));
  const { page, go } = all;
  await opened(page, 'C');
  await touched(page, phone);
  if (!phone) await page.mouse.move(600, 500);
  await rest(page);
  go(to);
  await change(page, to);
  await page.waitForFunction(OVER);
  return all;
};
for (const [what, to] of GOES) for (const [by, phone, does] of SHUTS) test(`the upper one ${what}: the room it left closes by ${by}, not by the time, and no hole is left`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await withRoom(phone, to);
  const shot = async (which: string) => void (process.env.AH_UI_SHOTS && by.startsWith('a ') && (await page.screenshot({ path: join(process.env.AH_UI_SHOTS, `inbox-${which}-${phone ? 'phone' : 'desktop'}-${what.replaceAll(' ', '-')}.png`) })));
  await watchFar(page);
  await page.waitForTimeout(8000);
  assert.equal(await page.evaluate(OVER), true, 'it stays');
  assert.ok((await far(page)) <= 1, `and no answer moved: ${await far(page)} px`);
  await shot('room');
  const from = await page.evaluate(() => performance.now());
  await does(page);
  await page.waitForFunction(`!${OVER}`, null, { polling: 'raf', timeout: 5000 });
  const took = await page.evaluate((from) => performance.now() - from, from);
  if (by === 'the mouse off the list') assert.ok(took > 900 && took < 3500, `${Math.round(took)} ms after it left`);
  await rest(page);
  const gap = await page.evaluate(() => Math.min(...[...document.querySelectorAll('.need-line, .need-open > .card')].map((e) => e.getBoundingClientRect().top)) - document.querySelector('.inbox-lists .section-label')!.getBoundingClientRect().bottom);
  assert.ok(gap < 32, `no hole under the heading: ${gap} px`);
  assert.deepEqual(await roomSays(page), []);
  await shot('room-closed');
  assert.deepEqual(errors, []);
  await ctx.close();
});
// What glides up carries the No past where the Yes was. A press there gives the Yes while it's still there, or nothing.
for (const [by, phone, does] of SHUTS) for (const wait of [0, 120, 300]) test(`the room closes by ${by}: a press ${wait} ms later where the Yes was never gives another answer`, { skip, timeout: 60_000 }, async () => {
  await inTime(async () => {
    const { ctx, page, sent } = await withRoom(phone, GOES[0]![1]);
    const yes = (await answers(page)).find((a) => a.says === 'bbe90022 1')!;
    const [x, y] = [yes.x + 60, yes.y + yes.h / 2];
    const no = (await answers(page)).find((a) => a.says === 'bbe90022 3')!;
    const room = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.need-open[data-stay-over]')!).getPropertyValue('--stay-over')));
    assert.ok(room > no.y - yes.y, `the No goes past there: ${room} px up, ${no.y - yes.y} px under the Yes`);
    await sees(page, OVER);
    await does(page);
    await page.waitForFunction(`!${OVER}`, null, { polling: 'raf', timeout: 9000 });
    await page.waitForTimeout(wait);
    await (phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
    await page.waitForTimeout(150);
    if (sent[0] !== 'bbe90022 1') await givesNone(page, () => sent);
    await ctx.close();
  });
});
