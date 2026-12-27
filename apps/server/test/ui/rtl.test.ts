// Hebrew and Arabic read right to left (web/bidi.ts): each block of a message in the direction of
// its first strong letter, its list markers and its quote's bar on that side, code left to right,
// and the box line by line. Real page → disposable host → a stand-in agent that answered in Hebrew
// and Arabic (test/ui/reviewHost.ts).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { devices, type Locator } from 'playwright-core';
import { http, until } from '../helpers.ts';
import { CARET } from './caretKeys.ts';
import { chrome, reviewHost, shotsDir, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_RTL_SHOTS');
let host: ReviewHost;

const ASKS = 'איפה התיקון? תסביר בקצרה, with an English line too.';
const SAYS = [
  '# סיכום התיקון',
  '',
  '`npm test` מריץ את כל הבדיקות, והתיקון נמצא ב־`server/feed.ts`. ראו [המדריך](https://example.com/guide).',
  '',
  'This English paragraph stays left to right.',
  '',
  '- פריט ראשון ברשימה',
  '- פריט שני עם `code` בתוכו',
  '- And a third one in English',
  '',
  '> ציטוט חשוב מהמשתמש',
  '',
  '```ts',
  'const greeting = "שלום עולם";',
  '```',
  '',
  '```',
  'שלום עולם',
  'שורה שנייה',
  '```',
  '',
  '| שם | ערך |',
  '| --- | --- |',
  '| גרסה | 2 |',
  '',
  'مرحبا، هذا نص عربي يُقرأ من اليمين إلى اليسار.',
].join('\n');

before(async () => {
  if (skip) return;
  host = await reviewHost(undefined, { agent: true, asks: ASKS, says: SAYS });
});

after(async () => {
  if (host) await host.stop();
});

const style = (l: Locator, ...keys: string[]) =>
  l.evaluate((el, ks) => {
    const s = getComputedStyle(el);
    return Object.fromEntries(ks.map((k) => [k, s.getPropertyValue(k)]));
  }, keys);

/** How far the text's first line sits from its block's left and right edges. */
const sides = (l: Locator) =>
  l.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    // Mixed directions make a line of several pieces: its first line is all of them at its top.
    const rects = [...range.getClientRects()];
    const line = rects.filter((r) => Math.abs(r.top - rects[0].top) < 4);
    const box = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return { left: Math.min(...line.map((r) => r.left)) - box.left - parseFloat(s.paddingLeft), right: box.right - parseFloat(s.paddingRight) - Math.max(...line.map((r) => r.right)) };
  });

for (const [name, options] of [
  ['desktop', { viewport: { width: 1280, height: 900 } }],
  ['phone', devices['iPhone 13']],
] as const) {
  test(`${name}: an answer in Hebrew and Arabic reads right to left, block by block; code stays left to right`, { skip, timeout: 120_000 }, async () => {
    const { ctx, page, errors } = await host.open(options, host.agentUid!, 'light');
    const answer = page.locator('.msg').filter({ hasText: 'סיכום התיקון' }).last();
    await answer.waitFor({ timeout: 20_000 });
    const md = answer.locator('.md').first();

    const heading = md.locator('h3').first();
    assert.equal(await heading.getAttribute('dir'), 'rtl');
    // A Hebrew sentence that starts with code is still Hebrew; the code a run of its own.
    const hebrew = md.locator('p', { hasText: 'מריץ את כל הבדיקות' });
    assert.equal(await hebrew.getAttribute('dir'), 'rtl');
    assert.deepEqual(await style(hebrew, 'direction', 'text-align'), { direction: 'rtl', 'text-align': 'start' });
    const side = await sides(hebrew);
    assert.ok(side.right < 2 && side.left > 20, `right-aligned: ${JSON.stringify(side)}`);
    assert.equal(await hebrew.locator('code').first().getAttribute('dir'), 'auto');
    assert.equal((await style(hebrew.locator('code').first(), 'unicode-bidi'))['unicode-bidi'], 'isolate');
    assert.equal(await hebrew.locator('a').getAttribute('dir'), 'auto');

    const english = md.locator('p', { hasText: 'This English paragraph' });
    assert.equal((await style(english, 'direction')).direction, 'ltr');
    const left = await sides(english);
    assert.ok(left.left < 2, `left-aligned: ${JSON.stringify(left)}`);

    const arabic = md.locator('p', { hasText: 'مرحبا' });
    assert.equal((await style(arabic, 'direction')).direction, 'rtl');
    assert.ok((await sides(arabic)).right < 2, 'Arabic right-aligned');

    // The list's markers on the right: its room for them is on its right.
    const list = md.locator('ul').first();
    assert.equal((await style(list, 'direction')).direction, 'rtl');
    const pad = await style(list, 'padding-left', 'padding-right');
    assert.ok(parseFloat(pad['padding-right']) > 10 && parseFloat(pad['padding-left']) === 0, `list room: ${JSON.stringify(pad)}`);
    assert.equal(await list.locator('li').first().getAttribute('dir'), 'rtl');
    // An English item in it: left to right, with room on its left for its own marker.
    const english3 = list.locator('li', { hasText: 'And a third' });
    assert.equal((await style(english3, 'direction')).direction, 'ltr');
    assert.ok(parseFloat((await style(english3, 'margin-left'))['margin-left']) > 10, 'room for its marker');

    // The quote's bar on the right.
    const quote = md.locator('blockquote').first();
    assert.deepEqual(await style(quote, 'direction', 'border-right-width', 'border-left-width'), { direction: 'rtl', 'border-right-width': '3px', 'border-left-width': '0px' });

    // Code is left to right, its Hebrew string read in place; a plain-text fence in Hebrew isn't.
    const [code, plain] = [md.locator('pre', { hasText: 'const greeting' }), md.locator('pre', { hasText: 'שורה שנייה' })];
    assert.equal((await style(code, 'direction')).direction, 'ltr');
    assert.equal((await style(plain, 'direction')).direction, 'rtl');
    // Copy stays at the block's right either way.
    const copy = plain.locator('xpath=..').locator('.code-copy');
    assert.equal((await style(copy, 'right')).right, '4px');

    // A Hebrew table's columns run right to left.
    const table = md.locator('.md-table').first();
    assert.equal(await table.getAttribute('dir'), 'rtl');
    const [first, second] = [await md.locator('th').nth(0).boundingBox(), await md.locator('th').nth(1).boundingBox()];
    assert.ok(first && second && first.x > second.x, 'the first column on the right');

    // Your own message: on your side, its Hebrew right-aligned inside the bubble.
    const bubble = page.locator('.msg.user .bubble').first();
    await bubble.waitFor();
    const asked = bubble.locator('p').first();
    assert.equal(await asked.getAttribute('dir'), 'rtl');
    assert.ok((await sides(asked)).right < 2, 'the bubble’s Hebrew right-aligned');

    if (shots) {
      await page.locator('.msg.user').first().screenshot({ path: join(shots, `${name}-bubble.png`) });
      await answer.screenshot({ path: join(shots, `${name}-answer.png`) });
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test(`${name}: the box writes each line in its own direction, its chips and quote cards too`, { skip, timeout: 120_000 }, async () => {
    await http(host.ah, 'PUT', `/api/sessions/${host.agentUid}/draft`, { body: { text: '' } });
    const { ctx, page, errors } = await host.open(options, host.agentUid!, 'light');
    const box = page.locator('textarea').last();
    await box.waitFor({ timeout: 20_000 });
    assert.deepEqual(await style(box, 'unicode-bidi', 'text-align'), { 'unicode-bidi': 'plaintext', 'text-align': 'start' });
    // A chip (a pull request this host reviews) puts the layer over the box: it must write as the box does.
    await box.fill('שלום, תסתכלו על https://github.com/me/proj/pull/3 בבקשה\nAnd an English line under it');
    const layer = page.locator('.mention-layer');
    const chip = layer.locator('.mention-chip');
    await until(async () => (await chip.count()) === 1, 10_000, 'the chip');
    assert.deepEqual(await style(layer, 'unicode-bidi', 'text-align', 'direction'), await style(box, 'unicode-bidi', 'text-align', 'direction'));
    // The Hebrew line ends at the box's right, the English one starts at its left.
    const lines = await layer.evaluate((el) => {
      const s = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      const [left, right] = [box.left + parseFloat(s.paddingLeft), box.right - parseFloat(s.paddingRight)];
      const nodes = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());
      const rect = (n: Node, from: number, to: number) => {
        const r = document.createRange();
        r.setStart(n, from);
        r.setEnd(n, to);
        return r.getBoundingClientRect();
      };
      const first = nodes[0];
      const last = nodes.find((n) => n.textContent!.includes('And'))!;
      const shalom = rect(first, 0, 4);
      const english = rect(last, last.textContent!.indexOf('And'), last.textContent!.indexOf('And') + 3);
      return { hebrewRight: right - shalom.right, englishLeft: english.left - left };
    });
    assert.ok(lines.hebrewRight < 2, `Hebrew line at the right: ${JSON.stringify(lines)}`);
    assert.ok(lines.englishLeft < 2, `English line at the left: ${JSON.stringify(lines)}`);
    if (shots) await page.locator('.composer').last().screenshot({ path: join(shots, `${name}-box.png`) });

    // A quote of Hebrew words is a card of their direction: its bar and words on the right.
    await page.evaluate((uid) => window.dispatchEvent(new CustomEvent('ah:snippet', { detail: { uid, kind: 'quote', body: 'ציטוט מהתשובה של הסוכן' } })), host.agentUid!);
    const card = page.locator('.snippet.quote').first();
    await card.waitFor({ timeout: 10_000 });
    assert.equal(await card.getAttribute('dir'), 'rtl');
    const quoted = card.locator('.snippet-quoted');
    assert.equal((await style(quoted, 'direction')).direction, 'rtl');
    // Its words against the card's right, where its bar is.
    const at = await card.locator('.snippet-open').evaluate((el) => {
      const words = el.querySelector('.snippet-quoted')!;
      const range = document.createRange();
      range.selectNodeContents(words);
      const [text, box] = [range.getBoundingClientRect(), el.getBoundingClientRect()];
      return { left: text.left - box.left, right: box.right - text.right };
    });
    assert.ok(at.right < at.left, `the card's words on its right: ${JSON.stringify(at)}`);
    if (shots) await page.locator('.composer').last().screenshot({ path: join(shots, `${name}-box-quote.png`) });
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

test("the box's direction is the line the caret is in: typed, erased, arrowed between lines, selected; its hint and buttons stay where they were", { skip, timeout: 120_000 }, async () => {
  await http(host.ah, 'PUT', `/api/sessions/${host.agentUid}/draft`, { body: { text: '' } });
  const { ctx, page, errors } = await host.open({ viewport: { width: 1280, height: 900 } }, host.agentUid!, 'light');
  const box = page.locator('textarea').last();
  await box.waitFor({ timeout: 20_000 });
  await box.click();
  const dir = () => box.evaluate((el: HTMLTextAreaElement) => el.dir);
  /** The mic and the menu beside the box, the box itself, and its hint's direction. */
  const around = () =>
    page.locator('.composer').last().evaluate((el) => ({
      at: [...el.querySelectorAll('button')].filter((b) => /dictat|attach|add|voice|mic/i.test(b.getAttribute('aria-label') ?? '')).map((b) => Math.round(b.getBoundingClientRect().left)),
      box: Math.round(el.querySelector('textarea')!.getBoundingClientRect().left),
    }));
  const empty = await around();
  assert.ok(empty.at.length > 0, 'the buttons beside the box');
  assert.equal(await dir(), '', 'empty: the page\'s own');

  await page.keyboard.type('שלום');
  assert.equal(await dir(), 'rtl');
  assert.deepEqual((await around()).box, empty.box);
  await page.keyboard.type(' npm test');
  assert.equal(await dir(), 'rtl', 'English inside a Hebrew line');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('hello');
  assert.equal(await dir(), 'ltr', 'an English line under it');
  await page.keyboard.press('ArrowUp');
  assert.equal(await dir(), 'rtl', 'back up to the Hebrew one');
  await page.keyboard.press('ArrowDown');
  assert.equal(await dir(), 'ltr');
  assert.equal(await box.inputValue(), 'שלום npm test\nhello', 'the words are as they were typed');

  // A selection from one line to the other, its moving end in the Hebrew one, and erased.
  await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(4, el.value.length, 'backward'));
  await page.waitForFunction(() => document.activeElement?.getAttribute('dir') === 'rtl', null, { timeout: 5000 });
  await page.keyboard.press('Backspace');
  assert.equal(await box.inputValue(), 'שלום');
  assert.equal(await dir(), 'rtl');
  // In a Hebrew line the left arrow goes on, and the right one back.
  await page.keyboard.press(CARET.lineStart);
  await page.keyboard.press('ArrowLeft');
  assert.equal(await box.evaluate((el: HTMLTextAreaElement) => el.selectionStart), 1);
  await page.keyboard.press(CARET.lineEnd);
  for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace');
  assert.equal(await dir(), '');
  assert.deepEqual(await around(), empty, 'empty again: everything where it was');
  await page.keyboard.type('ok');
  assert.equal(await dir(), 'ltr', 'and English after it');
  assert.deepEqual(errors, []);
  await ctx.close();
});
