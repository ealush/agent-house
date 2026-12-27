// Which questions at a reply's end have their answers in them (web/closingAsk.ts), and that drawing them changes no word.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { closingAsks, type PlacedAsk } from '../web/closingAsk.ts';
import type { MdNode } from '../web/points.ts';

const read = (text: string) => {
  let found: PlacedAsk[] = [];
  renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm, () => (tree: MdNode) => void (found = closingAsks(tree))] as never, children: text }));
  return found;
};

for (const [text, question, answers] of [
  ['The guide is done.\n\nShould I merge #109 now?', 'Should I merge #109 now?', ['Yes', 'No']],
  ['All green. Do you want me to delete the old branch?', 'Do you want me to delete the old branch?', ['Yes', 'No']],
  ['Postgres or Redis?', 'Postgres or Redis?', ['Postgres', 'Redis']],
  ['Which first: the tests, the docs or the app?', 'Which first: the tests, the docs or the app?', ['The tests', 'The docs', 'The app']],
  ['Should I merge it now, or wait for the review?', 'Should I merge it now, or wait for the review?', ['Merge it now', 'Wait for the review']],
  ['Should it ship before or after the sale?', 'Should it ship before or after the sale?', ['Before', 'After']],
  ["I'd keep it a week. Agree?", "I'd keep it a week. Agree?", ['Yes', 'No']],
] as const) test(`buttons: ${text.replace(/\n+/g, ' ')}`, () => assert.deepEqual(read(text).map(({ question, answers }) => ({ question, answers })), [{ question, answers: [...answers] }]));

for (const text of [
  'What should the limit be?', 'Can you tell me which host it was?', 'Anything else?', 'Is it slow? Should I look into it?', 'Should I merge it now or wait for the review and then do the other two?',
  'Should I merge it?\n\nIt is green.', '```\nShould I merge it?\n```', '> Should I merge it?', 'It is done.', '',
]) test(`none: ${text.replace(/\n+/g, ' ')}`, () => assert.deepEqual(read(text), []));
