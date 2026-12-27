// What a row of a reply's table says by itself, and which columns are numbers (web/tableRows.ts), held to the list of
// cases the app keeps too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { words, type MdNode } from '../web/points.ts';
import { remarkRows, rowWords } from '../web/tableRows.ts';

const rows = JSON.parse(readFileSync(new URL('../../../packages/protocol/table-row-cases.json', import.meta.url), 'utf8'));

/** A reply as the page reads it, before it's drawn. */
function read(text: string): MdNode {
  let tree: MdNode | undefined;
  renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm, remarkRows, () => (t: MdNode) => void (tree = t)] as never, children: text }));
  return tree!;
}

for (const c of rows.cases as { name: string; text: string; rows: string[]; numbers: number[] }[])
  test(`table's row: ${c.name}`, () => {
    const [heads, ...body] = read(c.text).children![0].children!.map((r) => r.children!);
    // Drawn, a row has as many cells as there are columns.
    assert.deepEqual(body.map((r) => rowWords(heads.map(words), r.slice(0, heads.length).map(words))), c.rows);
    const numbers = (r: MdNode[]) => r.flatMap((cell, i) => (String(cell.data?.hProperties?.className ?? '').split(',').includes('num') ? [i] : []));
    for (const r of [heads, ...body]) assert.deepEqual(numbers(r), c.numbers.filter((i) => i < r.length), 'its numbers');
  });

test('table’s row: the page tells a number, and what stands for none, as the app does', () => {
  const src = readFileSync(new URL('../web/tableRows.ts', import.meta.url), 'utf8');
  assert.ok(src.includes(`const NUMBER = /${rows.number}/;`));
  assert.ok(src.includes(`const NOTHING = /${rows.nothing.replaceAll('/', '\\/')}/;`));
});
