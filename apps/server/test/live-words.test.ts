// Words as You Speak on the web, as the app's rules (DictationTests.swift): batches into the box at
// the caret and after each other, moving with what changes before them, replaced by the tidied
// words at the end unless you made them yours.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { change, insertAt, LiveSpan } from '../web/liveWords.ts';

test('the first batch goes in at the caret with a space when it needs one, the next after it', () => {
  const live = new LiveSpan();
  let box = live.place({ text: 'Look at this.', caret: 13 }, 'part one');
  assert.deepEqual(box, { text: 'Look at this. part one', caret: 22 });
  box = live.place(box, 'part two');
  assert.deepEqual(box, { text: 'Look at this. part one part two', caret: 31 });
  assert.deepEqual(live.finish(box, 'Part one, part two.'), { text: 'Look at this. Part one, part two.', caret: 33 });
});

test('mid-text: in at the caret, the rest after it; after a newline, no space', () => {
  assert.deepEqual(insertAt({ text: 'ab', caret: 1 }, 'X'), { text: 'a Xb', caret: 3, at: 2 });
  assert.deepEqual(insertAt({ text: 'a\n', caret: 2 }, 'X'), { text: 'a\nX', caret: 3, at: 2 });
  assert.deepEqual(insertAt({ text: '', caret: 0 }, 'X'), { text: 'X', caret: 1, at: 0 });
});

test('typing before what went in moves it; the tidied words still take its place', () => {
  const live = new LiveSpan();
  let box = live.place({ text: 'end', caret: 0 }, 'said');
  assert.equal(box.text, 'saidend');
  const typed = `Hi ${box.text}`;
  live.follow(box.text, typed);
  box = live.place({ text: typed, caret: 3 }, 'more');
  assert.equal(box.text, 'Hi said moreend');
  assert.deepEqual(live.finish(box, 'Said more.'), { text: 'Hi Said more.end', caret: 13 });
});

test('an edit inside what went in makes it yours: nothing replaces it, and the next batch goes in at the caret', () => {
  const live = new LiveSpan();
  const box = live.place({ text: '', caret: 0 }, 'part one');
  const edited = 'part 1';
  live.follow(box.text, edited);
  assert.equal(live.edited, true);
  const next = live.place({ text: edited, caret: edited.length }, 'part two');
  assert.equal(next.text, 'part 1 part two');
  assert.equal(live.finish(next, 'Part one, part two.'), null, 'kept as you left it');
});

test('taken back, what dictation put in goes with the space it put before it; yours stays', () => {
  const live = new LiveSpan();
  const box = live.place({ text: 'Keep this.', caret: 10 }, 'part one');
  assert.equal(box.text, 'Keep this. part one');
  assert.deepEqual(live.finish(box, ''), { text: 'Keep this.', caret: 10 });
  const spaced = new LiveSpan();
  const b = spaced.place({ text: 'Keep ', caret: 5 }, 'it');
  assert.deepEqual(spaced.finish(b, ''), { text: 'Keep ', caret: 5 }, 'your own space stays');
});

test('a draft that says the same isn’t the one taken back: the copy dictation put in is', () => {
  const live = new LiveSpan();
  const box = live.place({ text: 'Repeat.', caret: 0 }, 'Repeat.');
  assert.equal(box.text, 'Repeat.Repeat.');
  assert.deepEqual(live.finish(box, ''), { text: 'Repeat.', caret: 0 });
});

test('a change is found as early and as late as it could be', () => {
  assert.equal(change('same', 'same'), null);
  assert.deepEqual(change('Repeat.Repeat.', 'Repeat.'), { start: 0, oldEnd: 14, delta: -7 });
  assert.deepEqual(change('abc', 'abXc'), { start: 2, oldEnd: 2, delta: 1 });
});

test('tidied words that stand in the box: what you said takes their place as long as they are as they were', () => {
  const box = { text: 'Look: Part one. Then this.', caret: 0 };
  const tidy = LiveSpan.standing('Part one.', 6);
  const typed = `Please. ${box.text}`;
  tidy.follow(box.text, typed);
  assert.deepEqual(tidy.finish({ text: typed, caret: typed.length }, 'part, uh, one'), { text: 'Please. Look: part, uh, one Then this.', caret: 27 });
  const changed = typed.replace('one', 'two');
  tidy.follow(typed, changed);
  assert.equal(tidy.edited, true);
  assert.equal(tidy.finish({ text: changed, caret: 0 }, 'part, uh, one'), null, 'changed, they are yours');
});
