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
