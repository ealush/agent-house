import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { toText, type Caret, type Message } from '../web/message.ts';
import { asMessage, caretAt, caretIn, full, mend, outside, show, shown, spots, withFiles } from '../web/quotesInBox.ts';

const { cases, texts } = JSON.parse(readFileSync(new URL('../../../packages/protocol/quotes-in-place-cases.json', import.meta.url), 'utf8')) as {
  cases: { name: string; message: Message; caret: Caret; text: string }[];
  texts: { name: string; text: string }[];
};
const long = 'The first paragraph of the plan, which is long enough to be cut in the box.\n\nAnd its second line.';
const box = show(['over', { quote: long }, 'under']);
const [spot] = spots(box);

for (const c of cases)
  test(`in the box: ${c.name}`, () => {
    const text = show(c.message);
    assert.deepEqual(asMessage(text), c.message, 'read back as it was put');
    assert.equal(full(text), c.text);
    assert.deepEqual(caretIn(text, caretAt(c.message, c.caret)), c.caret, 'the caret there and back');
  });
for (const t of texts) test(`put in the box and sent: ${t.name}`, () => assert.equal(full(shown(t.text)), t.text));

test('a quote stands as a few short lines, whole when sent; two that begin alike stay two', () => {
  assert.ok(box.split('\n').length <= 5 && box.split('\n').every((l) => l.length < 30), JSON.stringify(box));
  assert.equal(full(box), toText(['over', { quote: long }, 'under']));
  const two: Message = ['', { quote: `${long} One.` }, 'a', { quote: `${long} Two.` }, ''];
  assert.deepEqual(asMessage(show(two)), two);
  const short: Message = ['', { quote: 'Yes.' }, '>\n> mine'];
  assert.deepEqual(asMessage(show(short)), short, 'a ">" of yours right under a quote is yours');
});

test('a caret never stands in a quote, and a selection takes it whole', () => {
  const { start, end } = spot;
  assert.deepEqual(outside(box, start + 3, start + 3, false, true), [end + 1, end + 1], 'moving on: under it');
  assert.deepEqual(outside(box, end, end, false, false), [start - 1, start - 1], 'moving back: over it');
  assert.equal(outside(box, end + 1, end + 1, false, false), null);
  assert.deepEqual(outside(box, 0, start + 2, false, true), [0, end]);
  assert.deepEqual(outside(box, start + 2, box.length, true, false), [start, box.length]);
  const first = show(['', { quote: 'A' }, 'b']);
  assert.equal(outside(first, 0, 0, false, false), null, 'over a quote that begins the message you can still write');
});

test("the browser's own changes leave each quote whole, on its own line", () => {
  const { start, end } = spot;
  const typed = (at: number, put: string, to = at) => {
    const now = box.slice(0, at) + put + box.slice(to);
    const m = mend(box, now, at + put.length);
    return { said: full(m.text), rest: m.text.slice(m.caret) };
  };
  const q = toText(['', { quote: long }, '']);
  assert.deepEqual(typed(4, '!'), { said: `over!\n\n${q}\n\nunder`, rest: box.slice(4) });
  assert.deepEqual(typed(end + 1, 'x'), { said: `over\n\n${q}\n\nxunder`, rest: 'under' });
  assert.deepEqual(typed(start - 1, '', start), { said: `over\n\n${q}\n\nunder`, rest: box.slice(start - 1) }, 'its line break over it comes back');
  assert.deepEqual(typed(end, '', end + 1), { said: `over\n\n${q}\n\nunder`, rest: 'under' }, 'and the one under it');
  assert.deepEqual(typed(start + 4, 'dropped'), { said: `over\n\n${q}\n\ndropped\nunder`, rest: '\nunder' }, 'dropped into it: under it, on a line of its own');
  assert.equal(typed(start + 4, '', start + 6).said, 'over\n\nunder', 'cut into: gone whole');
  assert.equal(typed(2, 'new', box.length).said, 'ovnew');
  const first = show(['', { quote: 'A' }, 'b']);
  const m = mend(first, `x${first}`, 1);
  assert.deepEqual([full(m.text), m.caret], ['x\n\n> A\n\nb', 1], 'typed over a quote that begins the message');
});

test("files go where their chips are, never into a quote", () => {
  const file = (name: string) => ({ id: name.length, name, token: name, path: `/up/${name}` }) as never;
  const text = show(['see @a.png', { quote: '@bb.png is wrong' }, 'and @bb.png']);
  assert.equal(withFiles([file('a.png'), file('bb.png'), file('ccc.png')], text), '/up/ccc.png see /up/a.png\n\n> @bb.png is wrong\n\nand /up/bb.png');
  assert.equal(withFiles([file('ccc.png')], show(['', { quote: 'A' }, 'b'])), '/up/ccc.png\n\n> A\n\nb');
});
