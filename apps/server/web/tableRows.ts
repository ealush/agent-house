// A table in an agent's reply: each row is one thing said, and is quoted by itself as a point is (points.ts), in
// words that make sense alone (packages/protocol/table-row-cases.json, the app's too). Drawn by gui/ReplyTable.tsx. Loaded with conversations.
import { words, type MdNode } from './points.ts';

/** A number as agents write them: a sign, a currency, one unit. The app reads a table's numbers by the same two. */
const NUMBER = /^[<>≤≥≈~±+−-]*\s?[$€£₪]?\d[\d.,:/\u00a0\u202f]*( of \d+)?\s?(%|×|x|k|K|M|B|ms|s|m|min|h|d|px|pt|KB|KiB|MB|MiB|GB|GiB)?$/;
/** No value: it doesn't stop a column from being numbers. */
const NOTHING = /^(|[-–—]|n\/a)$/;

const line = (text: string) => text.replace(/\u200b/g, '').replace(/\s+/g, ' ').trim();

/** A row in words: each cell after its column's name, the first without it. An empty cell isn't there, nor its name. */
export function rowWords(heads: string[], cells: string[]): string {
  return cells
    .flatMap((cell, i) => {
      const says = line(cell);
      return says ? [line(`${i ? (heads[i] ?? '') : ''} ${says}`)] : [];
    })
    .join(' · ');
}

/** The same, of a row as it's drawn. */
export function saidBy(row: Element): string {
  const texts = (all: Iterable<Element>) => Array.from(all, (cell) => cell.textContent ?? '');
  return rowWords(texts(row.closest('table')?.querySelectorAll('thead th') ?? []), texts(row.children));
}

/** Which columns are all numbers, with one at least. */
export function numbersIn(rows: string[][]): boolean[] {
  // A row may be shorter than the others.
  return Array.from({ length: Math.max(0, ...rows.map((r) => r.length)) }, (_, i) => {
    const cells = rows.map((r) => line(r[i] ?? ''));
    return cells.some((c) => NUMBER.test(c)) && cells.every((c) => NUMBER.test(c) || NOTHING.test(c));
  });
}

/** A remark plugin: a row's first cell gets the class `row-lead`, where its bullet stands, and each cell of a column of numbers `num`. */
export function remarkRows() {
  const visit = (node: MdNode) => {
    if (node.type !== 'table') return node.children?.forEach(visit);
    const rows = node.children ?? [];
    const numbers = numbersIn(rows.slice(1).map((r) => (r.children ?? []).map(words)));
    rows.forEach((row, r) =>
      row.children?.forEach((cell, i) => {
        const className = i ? (numbers[i] ? 'num' : '') : r ? 'row-lead' : '';
        if (className) cell.data = { ...cell.data, hProperties: { ...cell.data?.hProperties, className: [className] } };
      }),
    );
  };
  return visit;
}
