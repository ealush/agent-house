// Quotes where you write them (web/message.ts), held to the list of cases the app keeps too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { backspace, fromText, insertQuote, removeQuote, toDraft, toText, words, type Caret, type Message, type Writing } from '../web/message.ts';
import { fromDraft, toParts, type DraftPart } from '../web/snippets.ts';

type Step = { quote?: string; type?: string; caret?: Caret; noCaret?: true; backspace?: true; remove?: number; undo?: true };
type Case = { name: string; start: Message; steps: Step[]; message: Message; caret: Caret; marked?: number; text: string };
type Draft = { name: string; chips: DraftPart[]; message: Message; text: string; parts: DraftPart[] };
const { cases, texts, drafts, oldDrafts } = JSON.parse(readFileSync(new URL('../../../packages/protocol/quotes-in-place-cases.json', import.meta.url), 'utf8')) as { cases: Case[]; texts: { name: string; text: string; message: Message }[]; drafts: Draft[]; oldDrafts: Draft[] };

const end = (m: Message): Caret => [m.length - 1, words(m, m.length - 1).length];
/** The words' own typing and deleting, as a text field does it. */
const edit = ({ message, caret: [p, at] }: Writing, typed: string, back = 0): Writing => {
  const text = words(message, p);
  const from = Math.max(0, at - back);
  return { message: message.map((x, i) => (i === p ? text.slice(0, from) + typed + text.slice(at) : x)), caret: [p, from + typed.length] };
};

for (const c of cases)
  test(`quotes in place: ${c.name}`, () => {
    let now: Writing = { message: c.start, caret: end(c.start) };
    const before: Writing[] = [];
    const to = (next: Writing) => {
      if (JSON.stringify(next.message) !== JSON.stringify(now.message)) before.push({ message: now.message, caret: now.caret });
      now = next;
    };
    for (const s of c.steps) {
      if (s.quote !== undefined) to(insertQuote(now, s.quote));
      else if (s.type !== undefined) to(edit(now, s.type));
      else if (s.caret) now = { message: now.message, caret: s.caret };
      else if (s.noCaret) now = { message: now.message, caret: end(now.message) };
      else if (s.backspace) to(backspace(now) ?? edit(now, '', 1));
      else if (s.remove !== undefined) to(removeQuote(now, s.remove));
      else if (s.undo) now = before.pop() ?? now;
      else assert.fail(`a step this side doesn't know: ${JSON.stringify(s)}`);
    }
    assert.deepEqual({ message: now.message, caret: now.caret, marked: now.marked, text: toText(now.message) }, { message: c.message, caret: c.caret, marked: c.marked, text: c.text });
    assert.equal(toText(fromText(c.text)), c.text, 'its draft comes back as it was sent');
  });

for (const t of texts)
  test(`a draft read back: ${t.name}`, () => {
    assert.deepEqual(fromText(t.text), t.message);
    assert.equal(toText(fromText(t.text)), t.text, 'opening it changes nothing');
  });

const opened = (d: Draft) => {
  const { snippets, words } = fromDraft(d.text, d.parts);
  return { chips: toParts(snippets), message: fromText(words) };
};
for (const d of drafts)
  test(`a draft kept and opened: ${d.name}`, () => {
    assert.deepEqual(toDraft(d.chips, d.message), { text: d.text, parts: d.parts });
    assert.deepEqual(opened(d), { chips: d.chips, message: d.message });
  });

for (const d of oldDrafts) test(`an earlier version's draft: ${d.name}`, () => assert.deepEqual(opened(d), { chips: d.chips, message: d.message }));

// Whatever stands in a draft, opening it never changes what it says.
test('any text at all is sent as it was, read back or not', () => {
  const bits = ['> A', '>', '> ', '>b', '```', '~~~', '', '', ' ', 'c', 'c  ', '  d', '> > e', '- > f'];
  let seed = 7;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  let quotes = 0;
  for (let i = 0; i < 20_000; i++) {
    const text = Array.from({ length: next(9) }, () => bits[next(bits.length)]).join('\n');
    const m = fromText(text);
    assert.equal(toText(m), text, JSON.stringify(text));
    if (m.length > 1) quotes++;
  }
  assert.ok(quotes > 500, `quotes were read in ${quotes}`);
});
