// How a conversation is laid out: one column for the words and the box, nothing that moves on hover, and
// a table that never cuts a column off, on a phone or a desktop.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { devices } from 'playwright-core';
import { chrome, reviewHost, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
let host: ReviewHost;

const SAYS = [
  'Two findings:',
  '',
  '| Severity | File | Finding |',
  '| --- | --- | --- |',
  '| High | ledger.ts:88 | Refund is recorded before the provider confirms it |',
  '| Low | payments.ts:12 | Unused import of `Currency` |',
  '',
  'And the count:',
  '',
  '| Check | n |',
  '| --- | --- |',
  '| p95 | 9 |',
  '',
  'What to do:',
  '',
  '| Endpoint | State | | Who answers for it until the next release is out | p95 |',
  '| --- | --- | --- | --- | ---: |',
  '| Users list | Slow | https://example.com/users/list | The team that owns the sign-in pages | 412 ms |',
  '| Sign-in | | noted | Ada | |',
  '',
  'ובעברית:',
  '',
  '| דף | מצב | מה לעשות |',
  '| --- | --- | --- |',
  '| רשימת המשתמשים | איטי | לשמור את הדף הראשון למשך שלושים שניות ואז למדוד שוב |',
  '| כניסה | תקין | כלום |',
].join('\n');

before(async () => {
  if (skip) return;
  host = await reviewHost(undefined, { agent: true, says: SAYS });
});

after(async () => {
  if (host) await host.stop();
});

test('phone: a table whose columns don’t fit is a block per row, its first two cells on one line, each after its column’s name; one that fits stays a table', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open(devices['iPhone 13'], host.agentUid!, 'dark');
  const [wide, small] = [page.locator('.gui .md-table').nth(0), page.locator('.gui .md-table').nth(1)];
  await small.waitFor({ timeout: 20_000 });
  assert.match(String(await wide.getAttribute('class')), /stacked/);
  assert.doesNotMatch(String(await small.getAttribute('class')), /stacked/);
  // Nothing of it is past the edge, and it's still a table to a screen reader.
  const { over, labels } = await wide.evaluate((el) => {
    const right = el.getBoundingClientRect().right;
    const cells = [...el.querySelectorAll('td')];
    return { over: cells.filter((c) => c.getBoundingClientRect().right > right + 1 || c.scrollWidth > c.clientWidth + 1).length, labels: cells.slice(0, 3).map((c) => c.dataset.label) };
  });
  assert.equal(over, 0, 'no cell is cut off');
  assert.deepEqual(labels, ['Severity', 'File', 'Finding']);
  const row = await wide.locator('tbody tr').first().evaluate((tr) => [...tr.children].map((c) => {
    const b = c.getBoundingClientRect();
    return { top: b.top, bottom: b.bottom, left: Math.round(b.left), name: getComputedStyle(c, '::before').content };
  }));
  assert.ok(row[1].top < row[0].bottom && row[1].left > row[0].left, 'the first two on one line');
  assert.ok(row[2].top >= row[0].bottom && row[2].left === row[0].left, 'the rest under them, from the same edge');
  assert.deepEqual(row.map((c) => c.name.split(' / ')[0]), ['none', '"File"', '"Finding"'], 'each but the row’s heading after its column’s name');
  assert.equal(await wide.getByRole('cell', { name: 'Refund is recorded before the provider confirms it' }).count(), 1);
  assert.equal(await wide.getByRole('columnheader', { name: 'Finding' }).count(), 1);
  // Where the name stands: beside the value where both fit on a line, else over it; none for an empty cell or a column without one.
  const names = (nth: number) => page.locator('.gui .md-table').nth(nth).evaluate((el) => [...el.querySelectorAll('tbody tr')].map((tr) => [...tr.children].slice(1).map((td) => {
    const [value, box] = [td.querySelector('.cell')?.getBoundingClientRect(), td.getBoundingClientRect()];
    if (!value) return box.height ? 'an empty line' : 'not there';
    if (getComputedStyle(td, '::before').content === 'none') return 'no name';
    if (value.top > box.top + 10) return 'over';
    // The name is at the line's start: the room before the value there.
    const rtl = getComputedStyle(td).direction === 'rtl';
    return (rtl ? box.right - value.right : value.left - box.left) > 10 ? (rtl ? 'right of it' : 'left of it') : 'nowhere';
  })));
  assert.deepEqual(await names(2), [['left of it', 'no name', 'over', 'left of it'], ['not there', 'no name', 'left of it', 'not there']]);
  assert.deepEqual(await names(3), [['right of it', 'over'], ['right of it', 'right of it']], 'right to left');
  // Heard once: the name is the column's, not the cell's words again.
  assert.equal(await wide.getByRole('cell', { name: 'ledger.ts:88', exact: true }).count(), 1);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: the words and the box share both edges; a message’s actions and time show without moving anything', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, host.agentUid!, 'dark');
  const answer = page.locator('.gui-feed > .msg.agent').last();
  await answer.locator('.md-table').first().waitFor({ timeout: 20_000 });
  const edges = await page.evaluate(() => {
    const at = (q: string) => {
      const r = document.querySelector(q)!.getBoundingClientRect();
      return [Math.round(r.left), Math.round(r.right)];
    };
    return { words: at('.msg.agent .turn'), box: at('.session-main .composer'), table: document.querySelector('.md-table')!.className };
  });
  assert.deepEqual(edges.words, edges.box, 'one column');
  assert.ok(edges.words[1] - edges.words[0] <= 760, 'a line of prose wide');
  assert.doesNotMatch(edges.table, /stacked/);
  // Code in a table's smaller words is still 12 px: nothing you read is under that.
  const code = await answer.locator('.md-table code').first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  assert.ok(code >= 12, `code in a table: ${code}px`);
  // Where each stands from the first: anything the stand-in's terminal prints makes the host say "Working" for a second or two,
  // and that line moves all of them together, by itself (seen once in this row).
  const layout = () => page.evaluate(() => {
    const all = [...document.querySelectorAll('.gui-feed > :not(.working)')].map((e) => e.getBoundingClientRect());
    return all.map((r) => [Math.round(r.top - all[0].top), Math.round(r.height)]);
  });
  const yours = page.locator('.gui-feed > .msg.user').first();
  await page.mouse.move(5, 5);
  assert.equal(await yours.locator('.msg-time').isVisible(), false, 'at rest, no time under your message');
  const before = await layout();
  await yours.locator('.bubble').hover();
  assert.equal(await yours.locator('.msg-time').isVisible(), true);
  assert.equal(await yours.getByRole('button', { name: 'More for this message' }).isVisible(), true);
  assert.deepEqual(await layout(), before, 'nothing moved');
  assert.deepEqual(errors, []);
  await ctx.close();
});
