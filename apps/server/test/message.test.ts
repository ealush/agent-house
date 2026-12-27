// Quotes where you write them (web/message.ts), held to the list of cases the app keeps too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { backspace, fromText, insertQuote, readAt, removeQuote, toDraft, toText, words, type Caret, type Message, type Writing } from '../web/message.ts';
import { inWords } from '../web/quotePlace.ts';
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

// Quotes load after the first screen: until then one goes in as its words. Wherever in the case they arrive, between
// any two keys, the message and its caret come out the same.
for (const c of cases.filter((c) => c.start.length === 1))
  test(`quotes that arrive late: ${c.name}`, () => {
    const steps = c.steps.flatMap((s): Step[] => (s.type ? [...s.type].map((type) => ({ type })) : [s]));
    const cards = (now: Writing, rest: Step[]) => rest.reduce((w, s) => (s.quote !== undefined ? insertQuote(w, s.quote) : s.type ? edit(w, s.type) : { message: w.message, caret: s.caret ?? end(w.message) }), now);
    const known = steps.findIndex((s) => s.quote === undefined && !s.type && !s.caret && !s.noCaret);
    const plain = known < 0 ? steps : steps.slice(0, known);
    const want = cards({ message: c.start, caret: end(c.start) }, plain);
    let box = { text: words(c.start, 0), caret: words(c.start, 0).length };
    for (let i = 0; i <= plain.length; i++) {
      // Nothing is read back before a quote is in it: "> " lines you type are yours.
      const at = plain.slice(0, i).some((s) => s.quote !== undefined) ? readAt(box.text, box.caret, true) : { message: [box.text], caret: [0, box.caret] as Caret };
      assert.deepEqual(cards(at, plain.slice(i)), want, `after ${i} steps: ${JSON.stringify(box)}`);
      const s = plain[i];
      // A caret put into a later stretch is a place in the cards' box, not in this one.
      if (!s || s.caret?.[0] || s.noCaret) break;
      if (s.quote !== undefined) box = inWords(box.text, box.caret, s.quote);
      else if (s.type) box = { text: box.text.slice(0, box.caret) + s.type + box.text.slice(box.caret), caret: box.caret + s.type.length };
      else box.caret = s.caret![1];
    }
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
