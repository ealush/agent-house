// Which key presses may answer a question that just appeared (web/askGuard.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { change } from '../web/boxEdit.ts';
import { answered, answersAsk, bring, cameWith, caretMoved, chose, edited, goesOnFromChoice, justAnswered, landing, left, listen, mayAnswer, nameOf, nextAfterYours, notAnswered, PAUSE_MS, pointed, pressAt, pressed, readable, refused, REST_MS, restsUntil, sawAll, SETTLE_MS, TWICE_MS } from '../web/askGuard.ts';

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

test('an Enter that goes on with what brought you to a message box sends nothing; written, clicked or paused, it does', () => {
  const box = {} as Element;
  assert.equal(cameWith(box), false, 'you put the keyboard there yourself');
  pressed('Enter', 15_000);
  bring(box, 15_050);
  pressed('Enter', 15_110);
  assert.equal(cameWith(box), true, 'pressed twice');
  pressed('Enter', 15_200, true);
  assert.equal(cameWith(box), true, 'held down');
  edited(15_300);
  pressed('Enter', 15_400);
  assert.equal(cameWith(box), false, 'words written since are yours to send, however fast');
  bring(box, 15_500);
  pressed('Enter', 15_600);
  assert.equal(cameWith(box), true);
  pressed('Enter', 15_600 + PAUSE_MS + 1);
  assert.equal(cameWith(box), false, 'after a pause');
  bring(box, 17_000);
  pointed(17_100);
  pressed('Enter', 17_200);
  assert.equal(cameWith(box), false, 'clicked in it');
  pressed('Enter', 19_000);
  caretMoved('ArrowDown', box, 19_020);
  bring(box, 19_050);
  pressed('Enter', 19_100);
  assert.equal(cameWith(box), true, 'an arrow from before it came');
  caretMoved('End', box, 19_200, true);
  caretMoved('End', {}, 19_200);
  caretMoved('Escape', box, 19_200);
  pressed('Enter', 19_250);
  assert.equal(cameWith(box), true, 'a held key, one elsewhere, one that moves no caret');
  caretMoved('End', box, 19_300);
  pressed('Enter', 19_400);
  assert.equal(cameWith(box), false, 'the caret moved in it');
});

test('when the press you’re making was made: a finger’s as it came down, a key’s own whatever you wrote before it, a held one’s never', () => {
  pointed(30_000);
  assert.equal(pressAt(), 30_000);
  pressed('k', 31_000);
  pressed('Enter', 31_200);
  assert.equal(pressAt(), 31_200);
  pressed('Enter', 31_600, true);
  assert.equal(pressAt(), -Infinity);
  pressed('Enter', 31_900);
  assert.equal(pressAt(), 31_900);
});

test('an Enter that goes on with the one that chose where you are is not for the terminal there', () => {
  const enter = (at: number, repeating = false) => {
    pressed('Enter', at, repeating);
    return goesOnFromChoice();
  };
  /** Enter chooses in a dialog, which gives the keyboard up as it goes. */
  const choose = () => {
    const at = performance.now();
    pressed('Enter', at);
    chose();
    left();
    return at;
  };
  let at = choose();
  assert.equal(enter(at + 110), true, 'pressed twice');
  assert.equal(enter(at + 500), true, 'and again, with no pause between');
  assert.equal(enter(at + 500 + PAUSE_MS + 1), false, 'after a pause');
  at = choose();
  for (let t = 0; t < 1500; t += 50) assert.equal(enter(at + 400 + t, true), true, 'held down');
  for (const key of ['s', 'ArrowDown', 'Escape', 'Tab', 'Process', 'F1']) {
    at = choose();
    pressed(key, at + 60);
    assert.equal(enter(at + 120), false, `${key} came between: this Enter is meant for it`);
  }
  at = choose();
  pressed('Shift', at + 60);
  assert.equal(enter(at + 120), true, 'Shift alone does nothing');
  at = choose();
  edited(at + 60);
  assert.equal(enter(at + 120), false, 'words dictated or pasted');
  at = choose();
  pointed(at + 60);
  assert.equal(enter(at + 120), false, 'clicked in it');
  pressed('Enter', at + 5000);
  left();
  assert.equal(enter(at + 5060), false, 'a dialog that closed with nothing chosen');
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

test('a key answers only what has stood long enough to be read; a pointer has its own rule', () => {
  for (const [key, from] of [['1', 5_000_000], ['Enter', 5_100_000], [' ', 5_200_000]] as const) {
    pressed('ArrowDown', from);
    pressed(key, from + 40);
    assert.equal(readable(from), false, `${key}, 40 ms after it came`);
    pressed(key, from + 300);
    assert.equal(readable(from), false, `${key}, pressed again too early`);
    pressed(key, from + 300 + PAUSE_MS + 1);
    assert.equal(readable(from), true, `${key}, after a pause`);
  }
  pressed('1', 5_300_000 + SETTLE_MS);
  assert.equal(readable(5_300_000), true, 'just long enough');
  assert.equal(readable(-Infinity), true, 'nothing is asked');
  pointed(5_400_000);
  assert.equal(readable(5_399_990), true);
  // On Send, under an answer in words, it's not on the request: that has to have stood too.
  assert.equal(readable(5_399_990, SETTLE_MS, true), false, 'Send, just after it came');
  assert.equal(readable(5_400_000 - SETTLE_MS, SETTLE_MS, true), true, 'Send, once it could be read');
  assert.equal(readable(5_399_400, 1000, true), false, 'Send, on what it asks next after your answer');
});

test('the same key pressed again and again counts by each press: the first after 0.4 s is taken', () => {
  let from = 6_000_000;
  for (const [key, chord] of [['2', ''], ['Enter', '^⌥'], ['Enter', ''], [' ', '']] as const) for (const every of [250, 450, 550]) {
    from += 100_000;
    const taken: number[] = [];
    for (let t = 100; t < 5000; t += every) {
      pressed(key, from + t, false, chord);
      if (readable(from) && mayAnswer(from)) taken.push(t);
    }
    const first = [100, 100 + every, 100 + 2 * every].find((t) => t >= SETTLE_MS);
    assert.equal(taken[0], first, `${chord}${key} every ${every} ms`);
  }
});

test('anything else in the burst and it is words, however long they go on', () => {
  // (Each from a clean start: a press of the pointer ends what was typed.)
  const says = (from: number, words: string, every: number, start = 100) => (pointed(from - 10_000), [...words]).map((k, i) => (pressed(k, from + start + i * every), readable(from) && mayAnswer(from))).includes(true);
  for (const every of [60, 120, 180, 240, 300, 500]) assert.equal(says(6_900_000 + every * 1000, 'Take 2 of them', every), false, `every ${every} ms`);
  // The second 2 of "22 things" may come after the 0.4 s: as fast as one writes it, it's in doubt and refused.
  for (const every of [60, 120, 180, TWICE_MS - 1]) for (const start of [100, 200, 300, 390]) assert.equal(says(7_500_000 + every * 1000 + start * 10, '22 things', every, start), false, `22 things, ${start} ms, every ${every} ms`);
  const more: Array<[string, () => void]> = [
    ['another chord of it', () => (pressed('Enter', 8_000_100), pressed('Enter', 8_000_500, false, '^⌥'))],
    ['something typed or pasted between', () => (pressed('2', 8_000_100), edited(8_000_200), pressed('2', 8_000_500))],
    ["a phone's keyboard, which names no letter", () => (pressed('Unidentified', 8_000_100), pressed('Unidentified', 8_000_500))],
  ];
  for (const [what, press] of more) {
    pointed(7_990_000);
    press();
    assert.equal(readable(8_000_000), false, what);
  }
});

test('begun on the last request, a key pressed again and again never answers the next; held down, it is no new press', () => {
  pointed(8_990_000);
  for (let t = 9_000_000; t < 9_003_000; t += 300) pressed('2', t);
  assert.equal(readable(9_001_000) && mayAnswer(9_001_000), false);
  pressed('2', 9_100_100);
  for (let t = 9_100_600; t < 9_103_000; t += 30) {
    pressed('2', t, true);
    assert.equal(readable(9_100_000), false, 'its repeats');
  }
  pressed('2', 9_103_050);
  assert.equal(readable(9_100_000), false, 'let go and pressed again at once');
  pointed(9_200_000);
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

/** A page that hears events at times of its own, and what was pressed on it. */
function pageAt() {
  const page = new EventTarget();
  listen(page);
  const send = (type: string, at: number, props: object = {}) => {
    const e = new Event(type);
    Object.defineProperty(e, 'timeStamp', { value: at });
    page.dispatchEvent(Object.assign(e, props));
  };
  const key = (k: string, at: number, more: object = {}) => send('keydown', at, { key: k, repeat: false, ...more });
  return { send, key, up: (k: string, at: number) => send('keyup', at, { key: k }), edit: (at: number, inputType: string) => send('input', at, { inputType }) };
}

test('any change to what is written is part of the typing: deleting, composing, pasting, a phone keyboard', () => {
  const { key, edit } = pageAt();
  let t = 1_000_000;
  for (const [what, change] of [
    ['Delete', (at: number) => key('Delete', at)],
    ['composing, by its keys', (at: number) => key('Process', at)],
    ['composing, by its key 229', (at: number) => key('a', at, { isComposing: true })],
    ["a phone's keyboard, by its keys", (at: number) => key('Unidentified', at)],
    ['composing, with no key at all', (at: number) => edit(at, 'insertCompositionText')],
    ['a word cut from the menu', (at: number) => edit(at, 'deleteByCut')],
    ['dictation', (at: number) => edit(at, 'insertText')],
  ] as const) {
    t += 100_000;
    for (let i = 0; i < 6; i++) change(t + i * 200);
    key('Enter', t + 1200);
    assert.equal(mayAnswer(t + 700), false, `${what}: the question came while it was going on`);
    key('Enter', t + 1200 + PAUSE_MS + 1);
    assert.equal(mayAnswer(t + 700), true, `${what}: pressed again, after a pause`);
  }
});

test('what a finger on Send changes on its way (a word being composed is finished) is part of that press', () => {
  const { send, edit } = pageAt();
  const t = 2_000_000;
  send('pointerdown', t);
  edit(t + 5, 'insertCompositionText');
  send('pointerup', t + 80);
  send('click', t + 81);
  assert.equal(mayAnswer(t - 100), true, 'aimed at what was there');
  assert.equal(mayAnswer(t + 2), false, 'replaced under the finger');
});

test('Space let go is the press it began as, however long it was held and whatever came in between', () => {
  const { send, key, up } = pageAt();
  let t = 3_000_000;
  const release = (at: number) => (up(' ', at), send('click', at));
  key(' ', t);
  release(t + 700);
  assert.equal(mayAnswer(t + 300), false, 'the next question came while it was down');
  assert.equal(mayAnswer(t - 300), true, 'the same question all along: a slow press is a press');
  t += 100_000;
  key(' ', t);
  for (let i = 500; i <= 1500; i += 33) key(' ', t + i, { repeat: true });
  release(t + 1520);
  assert.equal(mayAnswer(t + 800), false, 'held and repeating');
  t += 100_000;
  key(' ', t);
  key('a', t + 900);
  release(t + 1000);
  assert.equal(mayAnswer(t + 500), false, 'another key in between is not its beginning');
});

test("a screen reader's press is a new one, right after a key too; Enter's click is Enter's", () => {
  const { send, key, up } = pageAt();
  let t = 4_000_000;
  key('ArrowDown', t);
  key('b', t + 100);
  up('b', t + 150);
  send('click', t + 400);
  assert.equal(mayAnswer(t + 200), true, 'read, then pressed');
  t += 100_000;
  key('a', t);
  key('Enter', t + 400);
  send('click', t + 401);
  assert.equal(mayAnswer(t + 200), false, 'the click a key makes is as old as its burst');
  up('Enter', t + 450);
  send('click', t + 450 + PAUSE_MS);
  assert.equal(mayAnswer(t + 900), true, 'long after it was let go');
});

test('a key right after the Escape that left a dialog answers nothing where the keyboard went; after a pause it does', () => {
  const shown = performance.now() - 5000;
  left();
  const landed = landing();
  for (const key of ['Enter', ' ', '1']) {
    pressed(key, performance.now() + 40);
    assert.equal(mayAnswer(shown, landed, landed), false, `${key} right after`);
  }
  assert.equal(mayAnswer(shown), true, 'what never lost its place, a message in the box, is as it was');
  pressed('Enter', performance.now() + 40 + PAUSE_MS + 1);
  assert.equal(mayAnswer(shown, landed, landed), true, 'after a pause');
});

test('which messages a waiting agent would take as its answer', () => {
  const ask = (x: object) => ({ kind: 'command', text: '', ...x }) as never;
  const rows = ask({ options: [{ key: '1', label: 'Yes' }, { key: 'y', label: 'Always' }, { key: 'nav:2', label: 'No' }] });
  for (const t of ['1', ' Y ', '3']) assert.equal(answersAsk(rows, t), true, t);
  for (const t of ['2', '1.', 'yes', 'also run the tests']) assert.equal(answersAsk(rows, t), false, t);
  assert.equal(answersAsk(ask({}), 'anything'), true, 'a prompt read as words');
  assert.equal(answersAsk(ask({ kind: 'choice', questions: [] }), 'anything'), false, 'a form of its own');
});

test('a sign-in is the same one while its words move, and another with another code; a prompt is what the host calls it', () => {
  const signin = (text: string, code: string, askId: string) => nameOf({ ask: { kind: 'screen', text, gate: { kind: 'signin', code } }, askId });
  assert.equal(signin('Waiting for approval..', 'AB-1', 'x'), signin('Waiting for approval...', 'AB-1', 'y'));
  assert.notEqual(signin('Waiting for approval...', 'AB-1', 'x'), signin('Waiting for approval...', 'CD-2', 'x'));
  const from = (label: string) => nameOf({ ask: { kind: 'screen', text: 'Sign in', gate: { kind: 'signin' }, options: [{ key: '1', label }] }, askId: 'x' });
  assert.notEqual(from('Sign in with ChatGPT'), from('Sign in with GitHub'), 'another provider');
  assert.equal(nameOf({ ask: { kind: 'permission', text: 'Run it?' }, askId: 'z' }), 'z');
  assert.equal(nameOf({ ask: { kind: 'screen', text: 'Trust this folder?', gate: { kind: 'trust' } }, askId: 't' }), 't');
  assert.notEqual(nameOf({ ask: { kind: 'command', text: 'Run it?', unseen: true }, askId: 'z' }), 'z', 'its yes comes back once all of it is in sight: not under a finger already on its way');
  assert.equal(nameOf(undefined), null);
});

test('after a refused answer, what the session asks instead rests, from when it is first seen; nothing else does', () => {
  const asks = (key: string, askId: string | undefined) => ({ key, askId, ask: askId ? { kind: 'command', text: 'Run it?' } : undefined }) as any;
  assert.equal(restsUntil(asks('a', 'one'), 1000), -Infinity, 'nothing was refused');
  refused(asks('a', 'one'), 1000);
  assert.equal(restsUntil(asks('a', 'one'), 1050), -Infinity, 'the one refused, still there: pressed again, it is refused again');
  assert.equal(restsUntil(asks('a', undefined), 1060), -Infinity, 'a card that just goes');
  assert.equal(restsUntil(asks('b', 'two'), 1070), -Infinity, 'another session');
  assert.equal(restsUntil(asks('a', 'two'), 1100), 1100 + REST_MS);
  assert.equal(restsUntil(asks('a', 'two'), 1900), 1100 + REST_MS, 'looked at again, it rests no longer for it');
  assert.equal(restsUntil(asks('a', 'three'), 2000), 1100 + REST_MS, 'nor one after it');
  // A press that began while it rested is not for it either, however long it goes on.
  pointed(2000);
  assert.equal(mayAnswer(restsUntil(asks('a', 'two'))), false);
  pointed(1100 + REST_MS + 1);
  assert.equal(mayAnswer(restsUntil(asks('a', 'two'))), true);
  refused(asks('c', 'one'), 1000);
  assert.equal(restsUntil(asks('c', 'two'), 12_000), -Infinity, 'one the agent came to much later took nothing’s place');
});

test('a refusal is forgotten once its session was seen asking nothing, but not before an impatient second press is over', () => {
  const asks = (key: string, askId: string | undefined) => ({ key, askId, ask: askId ? { kind: 'command', text: 'Run it?' } : undefined }) as any;
  sawAll([asks('e', undefined)]);
  refused(asks('e', 'one'), 1000);
  sawAll([asks('e', undefined)]);
  assert.equal(restsUntil(asks('e', 'two'), 1300), 1000 + REST_MS, 'right after: two seconds from the refusal');
  assert.equal(restsUntil(asks('e', 'two'), 2900), 1000 + REST_MS);
  refused(asks('e', 'two'), 10_000);
  sawAll([asks('e', undefined)]);
  assert.equal(restsUntil(asks('e', 'three'), 13_000), -Infinity, 'a new one, not one in its place');
  refused(asks('e', 'three'), 20_000);
  sawAll([]);
  assert.equal(restsUntil(asks('e', 'four'), 23_000), -Infinity, 'a session that has gone asks nothing');
  // Its card never left the screen: what takes its place rests, however late the page hears of it.
  refused(asks('e', 'four'), 30_000);
  sawAll([asks('e', 'four'), asks('f', undefined)]);
  assert.equal(restsUntil(asks('e', 'five'), 33_000), 33_000 + REST_MS);
  sawAll([asks('e', 'five')]);
  assert.equal(restsUntil(asks('e', 'five'), 33_500), 33_000 + REST_MS);
});

test('what a session asks next after your answer is known by its name, whenever it comes in the place of that one, and for 5 s if the card went', () => {
  const asks = (uid: string, askId: string | null, more = {}) => ({ uid, key: uid, askId, ask: askId ? { kind: 'command', text: 'Run it?' } : undefined, ...more }) as any;
  const one = asks('n', 'one');
  assert.equal(nextAfterYours(asks('n', 'two'), one, 1000), false, 'you answered nothing');
  answered(one, 1000);
  assert.equal(nextAfterYours(one, one, 1050), false, 'the one you answered, still there');
  assert.equal(nextAfterYours(asks('n', null), one, 1050), false, 'nothing is asked');
  assert.equal(nextAfterYours(asks('m', 'two'), undefined, 1050), false, 'another session');
  assert.equal(nextAfterYours(asks('n', 'two'), one, 1050), true, 'the next request');
  assert.equal(nextAfterYours(asks('n', 'two'), undefined, 5900), true, 'its card had gone');
  assert.equal(nextAfterYours(asks('n', 'two'), undefined, 6100), false, 'gone for long: it is new');
  assert.equal(nextAfterYours(asks('n', 'two'), one, 60_000), true, 'on a slow line the one you answered stood there all along');
  const part = (answered: number) => asks('n', `part ${answered}`, { turnSince: 5, ask: { kind: 'choice', text: 'Which?', dialog: { question: 'Which?', options: [], multiSelect: false, total: 3, answered } } });
  answered(part(0), 70_000);
  assert.equal(nextAfterYours(part(1), part(0), 70_100), false, 'the next part of your question counts from your press');
  assert.equal(nextAfterYours(asks('n', 'look back'), part(0), 70_100), true);
  notAnswered('n');
  assert.equal(nextAfterYours(asks('n', 'later'), part(0), 70_200), false, 'the host refused it: no answer');
  // A question an agent put to you itself (ah ask) has no request.
  answered({ uid: 'q' }, 1000);
  assert.deepEqual([justAnswered('q', 5900), justAnswered('q', 6100), justAnswered('r', 1000), justAnswered(undefined, 1000)], [true, false, false, false]);
});

test('a key is held for as long as its request rests, and the same key pressed on and on counts by each press', () => {
  pointed(20_000_000);
  pressed('1', 20_000_100 + 700);
  assert.deepEqual([readable(20_000_100), readable(20_000_100, 1000)], [true, false]);
  pressed('1', 20_000_100 + 1050);
  assert.equal(readable(20_000_100, 1000), true);
});

test("what the page writes into the box for a press isn't yours: the key that asked for it still sends nothing, held or pressed again", () => {
  const { key, edit } = pageAt();
  // After every other time in here.
  const at = 90_000_000;
  const box = { value: '', focus: () => bring(box as never, at + 5), setSelectionRange() {} };
  const { document } = globalThis;
  // As the browser does it: the edit is told of while it's made.
  Object.assign(globalThis, { document: { get activeElement() { return box; }, execCommand: (_: string, __: boolean, words: string) => ((box.value = words), edit(at + 6, 'insertText'), true) } });
  try {
    key('Enter', at);
    change(box as never, 'Yes', 3, () => {});
  } finally {
    Object.assign(globalThis, { document });
  }
  assert.equal(box.value, 'Yes');
  key('Enter', at + 400, { repeat: true });
  assert.equal(cameWith(box as never), true, 'held');
  key('Enter', at + 600);
  assert.equal(cameWith(box as never), true, 'pressed again');
  edit(at + 700, 'insertText');
  key('Enter', at + 800);
  assert.equal(cameWith(box as never), false, 'you wrote on: yours to send');
});
