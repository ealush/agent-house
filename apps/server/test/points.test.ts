// Which lists in a reply are points (web/points.ts), held to the list of cases the app keeps too; and what a table's row
// says by itself (web/tableRows.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { remarkBarePulls } from '../web/barePulls.ts';
import { pointsOf, remarkPoints, words } from '../web/points.ts';
import { numbersIn, remarkRows, rowWords } from '../web/tableRows.ts';

type Want = { lead: string; rest: string; apart: boolean; pull?: number };
type Case = { name: string; text: string; lists: { ordered: boolean; points: Want[] }[] };
const { cases } = JSON.parse(readFileSync(new URL('../../../packages/protocol/points-cases.json', import.meta.url), 'utf8')) as { cases: Case[] };

type Tree = Parameters<typeof pointsOf>[0];
const draw = (text: string, ...more: (() => (tree: Tree) => void)[]) =>
  renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm, remarkBarePulls('orbit/web'), ...more] as never, children: text }));
const line = (s: string) => s.replace(/\s+/g, ' ').trim();
/** What a reader hears: the page's words, tags aside. */
const heard = (html: string) => line(html.replace(/<[^>]+>/g, ' ')).replace(/ (?=[.,:)])/g, '').replace(/\( /g, '(');

for (const c of cases)
  test(`points: ${c.name}`, () => {
    let lists: Case['lists'] = [];
    draw(c.text, () => (tree) => {
      lists = (tree.children ?? []).flatMap((n) => {
        const points = pointsOf(n);
        if (!points) return [];
        const say = (l: Tree[]) => line(l.map(words).join(''));
        return [{ ordered: !!n.ordered, points: points.map((p) => ({ lead: say(p.lead), rest: say(p.rest), apart: p.apart, ...(p.pull ? { pull: p.pull.number } : {}) })) }];
      });
    });
    assert.deepEqual(lists, c.lists);

    const page = draw(c.text, remarkPoints);
    assert.equal(heard(page), heard(draw(c.text)), 'no word is lost, added or moved');
    assert.equal((page.match(/class="points"/g) ?? []).length, c.lists.length);
    const points = c.lists.flatMap((l) => l.points);
    assert.deepEqual([...page.matchAll(/<li class="point"(?: data-pull="orbit\/web#(\d+)")?>/g)].map((m) => (m[1] ? Number(m[1]) : undefined)), points.map((p) => p.pull));
    assert.equal((page.match(/class="point-rest"/g) ?? []).length, points.filter((p) => p.apart).length);
  });

test('points: another repository’s pull request, by its link, is that one’s', () => {
  const page = draw('- **[#7](https://github.com/orbit/docs/pull/7):** the guide.\n- **#7:** the page.', remarkPoints);
  assert.deepEqual([...page.matchAll(/data-pull="([^"]+)"/g)].map((m) => m[1]), ['orbit/docs#7', 'orbit/web#7']);
});

/** A table as it's drawn: its names, its rows' cells in the page's words, and each cell's class. */
function table(text: string) {
  const page = draw(text, remarkPoints, remarkRows);
  const cells = (tag: string, html: string) => [...html.matchAll(new RegExp(`<${tag}((?: [^>]*)?)>(.*?)</${tag}>`, 'gs'))].map((m) => ({ says: m[2].replace(/<[^>]+>/g, '').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&'), as: m[1].match(/class="([^"]+)"/)?.[1] ?? '' }));
  const [head, body = ''] = page.split('</thead>');
  const rows = [...body.matchAll(/<tr>(.*?)<\/tr>/gs)].map((m) => cells('td', m[1]));
  return { page, heads: cells('th', head), rows, says: rows.map((r) => rowWords(cells('th', head).map((c) => c.says), r.map((c) => c.says))) };
}

for (const [name, text, says] of [
  ['numbers as written, after their names', '| p95, ms | Before | After |\n|---|---:|---:|\n| `GET /refunds` | 380 | **520** |\n| `GET /users` | 1,204.50 | <1 ms |', ['GET /refunds · Before 380 · After 520', 'GET /users · Before 1,204.50 · After <1 ms']],
  ['an empty cell isn’t there, nor its name; a dash is said', '| Case | Before | Now |\n|---|---|---|\n| Two presses | | One refund |\n| No answer | Said done | — |\n| | Said done | |', ['Two presses · Now One refund', 'No answer · Before Said done · Now —', 'Before Said done']],
  ['code, a link and a pull request: their words', '| Case | Runs | See | In |\n|---|---|---|---|\n| **Two** presses | `refund(a <b> _c_)` | [the notes](https://example.com/a) | #109 |', ['Two presses · Runs refund(a <b> _c_) · See the notes · In #109']],
  ['a column without a name', '| Case | |\n|---|---|\n| Two presses | One refund |', ['Two presses · One refund']],
  ['no names at all', '| | |\n|---|---|\n| Two presses | One refund |', ['Two presses · One refund']],
  ['a row with fewer cells', '| Case | Before | Now |\n|---|---|---|\n| One | Two |', ['One · Before Two']],
  ['one column', '| Page |\n|---|\n| Orders |', ['Orders']],
  ['right to left', '| עמוד | מצב | ms |\n|---|---|---|\n| הזמנות | נטען פעמיים | 590 |', ['הזמנות · מצב נטען פעמיים · ms 590']],
] as const)
  test(`a table’s row: ${name}`, () => {
    const drawn = table(text);
    assert.deepEqual(drawn.says, says);
    assert.equal(heard(drawn.page), heard(draw(text)), 'no word is lost, added or moved');
    // Its bullet stands in its first cell, whatever that says.
    for (const row of drawn.rows) assert.deepEqual(row.map((c) => c.as === 'row-lead'), row.map((_, i) => i === 0));
  });

test('a table’s row is nothing when its cells are', () => assert.equal(rowWords(['Case', 'Now'], ['', ' ']), ''));

test('a column is numbers when each of its cells is one, or none', () => {
  const column = (...cells: string[]) => numbersIn(cells.map((c) => [c]))[0];
  for (const cells of [['820', '1,204.5', '−4%'], ['193.6 KiB', '+1.3 %'], ['20 of 20'], ['53/53', '—', ''], ['04:10'], ['€12', '~3 s']]) assert.equal(column(...cells), true, cells.join(' | '));
  for (const cells of [['#109'], ['', '—'], ['820', 'slow'], ['Step 2'], ['2 rows'], ['v1.2']]) assert.equal(column(...cells), false, cells.join(' | '));
  assert.deepEqual(numbersIn([]), []);
  // Its name stands over them; the first column is what a row is about, numbers or not.
  const { heads, rows } = table('| Status | Means | Seen |\n|---|---|---|\n| 404 | No such page | 12 |\n| 500 | It broke | 3 |');
  assert.deepEqual(heads.map((c) => c.as), ['', '', 'num']);
  assert.deepEqual(rows.map((r) => r.map((c) => c.as)), [['row-lead', '', 'num'], ['row-lead', '', 'num']]);
});

test('a table inside a list or a quote has rows too, and points stay points', () => {
  const page = draw('- **One:** a.\n- **Two:** b.\n\n> | Page | ms |\n> |---|---|\n> | Orders | 12 |', remarkPoints, remarkRows);
  assert.match(page, /<ul class="points"/);
  assert.match(page, /<blockquote>[\s\S]*<td class="row-lead">Orders<\/td>\s*<td class="num">12<\/td>/);
});
