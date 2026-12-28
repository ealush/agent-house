// Which question a reply ends in gets its answers under it (web/closingAsk.ts), held to the list of cases the app keeps too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { closingAsks } from '../web/closingAsk.ts';
import type { MdNode } from '../web/points.ts';

const { cases } = JSON.parse(readFileSync(new URL('../../../packages/protocol/closing-ask-cases.json', import.meta.url), 'utf8')) as { cases: { name: string; text: string; ask: { question: string; answers: string[] } | null }[] };

/** A reply as the page reads it, before it's drawn. */
function read(text: string): MdNode {
  let tree: MdNode | undefined;
  renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm, () => (t: MdNode) => void (tree = t)] as never, children: text }));
  return tree!;
}

for (const c of cases)
  test(`closing question: ${c.name}`, () => {
    const [ask, ...more] = closingAsks(read(c.text));
    // Several at once stay words (gui/ClosingAsk.tsx).
    assert.deepEqual(ask && !more.length && ask.item === undefined ? { question: ask.question, answers: ask.answers } : null, c.ask);
  });
