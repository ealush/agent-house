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
].join('\n');

before(async () => {
  if (skip) return;
  host = await reviewHost(undefined, { agent: true, says: SAYS });
});

after(async () => {
  if (host) await host.stop();
});

test('phone: a table whose columns don’t fit is a block per row, its first two cells on one line; one that fits stays a table', { skip, timeout: 120_000 }, async () => {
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
  assert.deepEqual(row.map((c) => c.name), ['none', 'none', 'none'], 'the column’s name isn’t repeated');
  assert.equal(await wide.getByRole('cell', { name: 'Refund is recorded before the provider confirms it' }).count(), 1);
  assert.equal(await wide.getByRole('columnheader', { name: 'Finding' }).count(), 1);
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
  const layout = () => page.evaluate(() => [...document.querySelectorAll('.gui-feed > *')].map((e) => Math.round(e.getBoundingClientRect().top)));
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
