// Which key presses may answer a question that just appeared (web/askGuard.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answersAsk, listen, mayAnswer, pointed, pressed, PAUSE_MS } from '../web/askGuard.ts';

test('a burst of keys that began before the question never answers it; one after a pause does', () => {
  pressed('1', 1000);
  assert.equal(mayAnswer(900), true, 'shown before it was pressed');
  pressed('1', 1250);
  assert.equal(mayAnswer(1100), false, 'pressed twice, the next question in between');
  for (let t = 1300; t < 4000; t += 50) pressed('1', t, true);
  assert.equal(mayAnswer(1100), false, 'held down');
  assert.equal(mayAnswer(900), false, 'a held key answers once, by its first press');
  pressed('1', 4000 + PAUSE_MS);
  assert.equal(mayAnswer(1100), true, 'pressed again, later');
});

test('Enter and Space answer only where the keyboard already was; a digit names its choice', () => {
  pressed('Enter', 10_000);
  assert.equal(mayAnswer(9000, 9000, 9500), true);
  pressed('Enter', 10_200);
  assert.equal(mayAnswer(9000, 9000, 10_100), false, 'focus moved on under it');
  pressed('2', 10_400);
  assert.equal(mayAnswer(9000, 9000, 10_300), true, 'digits through a form on screen all along');
  assert.equal(mayAnswer(9000, 10_300), false, 'being typed elsewhere as the keyboard came to the card');
});

test('words being typed are a burst too; arrows are not; a press of the pointer is always meant', () => {
  for (const [i, k] of [...'fix it 1'].entries()) pressed(k, 20_000 + i * 200);
  pressed('Enter', 21_600);
  assert.equal(mayAnswer(21_000), false);
  pressed('ArrowDown', 30_000);
  pressed('Enter', 30_100);
  assert.equal(mayAnswer(29_900, 29_900, 30_000), true);
  pointed(30_200);
  assert.equal(mayAnswer(30_150), true);
  assert.equal(mayAnswer(30_150, 30_210), true, 'pressing a choice brings the keyboard to its card, just after');
  assert.equal(mayAnswer(30_250), false, 'replaced under the finger');
});

test('a repeating key never starts a burst, however late its first repeat comes', () => {
  pressed('1', 40_000);
  pressed('1', 40_000 + PAUSE_MS + 100, true);
  pressed('1', 40_000 + PAUSE_MS + 150);
  assert.equal(mayAnswer(40_300), false, 'a keyboard slow to repeat: still the first press');
  // Held since before the page listened, or through a press of the pointer: older than any question.
  pointed(50_000);
  pressed('1', 50_100, true);
  pressed('1', 50_150);
  assert.equal(mayAnswer(49_000), false);
  pressed('1', 50_150 + PAUSE_MS + 1);
  assert.equal(mayAnswer(50_200), true, 'let go, then pressed again');
});

test("a press that ended without a click leaves the next click its own: a screen reader's", async () => {
  const page = new EventTarget();
  listen(page);
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const send = (...types: string[]) => types.forEach((t) => page.dispatchEvent(new Event(t)));
  const shown = async () => {
    await wait(20);
    const at = performance.now();
    await wait(20);
    return at;
  };
  for (const [what, ...ends] of [['a scroll', 'pointercancel'], ['a drag or words selected', 'pointerup']]) {
    send('pointerdown', ...ends);
    await wait(450);
    const at = await shown();
    send('click');
    assert.equal(mayAnswer(at), true, `after ${what}`);
  }
  // The click that belongs to a press is as old as the press, however slowly it's let go.
  send('pointerdown');
  const at = await shown();
  send('pointerup', 'click');
  assert.equal(mayAnswer(at), false, 'replaced under the finger');
});

test('which messages a waiting agent would take as its answer', () => {
  const ask = (x: object) => ({ kind: 'command', text: '', ...x }) as never;
  const rows = ask({ options: [{ key: '1', label: 'Yes' }, { key: 'y', label: 'Always' }, { key: 'nav:2', label: 'No' }] });
  for (const t of ['1', ' Y ', '3']) assert.equal(answersAsk(rows, t), true, t);
  for (const t of ['2', '1.', 'yes', 'also run the tests']) assert.equal(answersAsk(rows, t), false, t);
  assert.equal(answersAsk(ask({}), 'anything'), true, 'a prompt read as words');
  assert.equal(answersAsk(ask({ kind: 'choice', questions: [] }), 'anything'), false, 'a form of its own');
});
