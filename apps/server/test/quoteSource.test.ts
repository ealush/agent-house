// Where a quote in your message is from (web/quoteSource.ts), by the list the app is tested against too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { comparable, sourceOf, type Source, type SourceMessage } from '../web/quoteSource.ts';

const list: { same: [string, string][]; cases: { name: string; quote: string; before: SourceMessage[]; goes: Source | null }[] } = JSON.parse(readFileSync(new URL('../../../packages/protocol/quote-cases.json', import.meta.url), 'utf8'));

test('what a quote is compared by: its words, not its Markdown', () => {
  for (const [written, drawn] of list.same) assert.equal(comparable(written), comparable(drawn), written);
});

for (const c of list.cases) test(`a quote's source: ${c.name}`, () => assert.deepEqual(sourceOf(c.quote, c.before), c.goes));

// A row quoted by itself on the web says its columns' names (tableRows.ts): not among the shared cases, the app quotes whole tables.
const table = (...rows: string[]) => ({ rows: ['Page Before After', ...rows.map((r) => r.replace(/ · (?:Before|After)/g, ''))], said: ['', ...rows] });
for (const [name, quote, before, goes] of [
  ['its row', 'GET /refunds · Before 380 · After 520', [{ by: 'agent', blocks: ['Some got slower.', table('GET /users · Before 820 · After 310', 'GET /refunds · Before 380 · After 520'), 'That is all.'] }], { message: 0, block: 1, row: 2 }],
  ['with Markdown in it', '`GET /_refunds_` · Before 380', [{ by: 'agent', blocks: [table('GET /_refunds_ · Before 380')] }], { message: 0, block: 0, row: 1 }],
  ['a short one', 'a · After 1', [{ by: 'agent', blocks: [table('a · After 1', 'b · After 1')] }], { message: 0, block: 0, row: 1 }],
  ['the nearest message that has it', 'Orders · Before 12', [{ by: 'agent', blocks: [table('Orders · Before 12')] }, { by: 'agent', blocks: [table('Emails · Before 3', 'Orders · Before 12')] }, { by: 'agent', blocks: [table('Orders · Before 14')] }], { message: 1, block: 0, row: 2 }],
  ['one that no longer says so', 'Orders · Before 12', [{ by: 'agent', blocks: [table('Orders · Before 14')] }], null],
] as [string, string, SourceMessage[], Source | null][]) test(`a quoted row's source: ${name}`, () => assert.deepEqual(sourceOf(quote, before), goes));
