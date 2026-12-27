// Which rows of a terminal are in sight under a request's card (web/terminalLook.ts); the app's TerminalRoomTests say the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardRoom, rowsEnd, TerminalLook } from '../web/terminalLook.ts';

test('the last words stand over the card', () => {
  const look = new TerminalLook();
  look.stand(null, 30);
  assert.equal(look.up, 0);
  look.stand(12, 30);
  assert.equal(look.up, 18);
  look.stand(12, 9);
  assert.equal(look.up, 0, "what's there fits over it: nothing moves");
});

test('a scroll shows the rows out of sight first, and then the history', () => {
  const look = new TerminalLook();
  assert.equal(look.drag(3), 3, 'all of it the host’s without a card');
  look.stand(12, 30);
  assert.equal(look.goes(-1), false, 'at the end already');
  assert.equal(look.drag(10), 0);
  assert.equal(look.up, 8);
  look.stand(10, 31);
  assert.equal(look.up, 8, "another card's height, or more words, doesn't take the place you went to");
  assert.equal(look.drag(11), 3);
  assert.equal(look.up, 0);
  assert.equal(look.goes(1), false);
  assert.equal(look.drag(-25), -4);
  assert.equal(look.up, 21);
  look.stand(10, 33);
  assert.equal(look.up, 23, 'at the end again it follows what comes');
  look.drag(5);
  look.stand(null, 33);
  assert.equal(look.up, 0);
  look.stand(10, 33);
  assert.equal(look.up, 23, 'the next card starts at the end');
});

test('typing goes back to the last words', () => {
  const look = new TerminalLook();
  look.stand(12, 30);
  look.drag(10);
  look.settle();
  assert.equal(look.up, 18);
});

test("a terminal's words end before its blank rows, and before what tmux fills a smaller window's screen up with", () => {
  const end = (...rows: string[]) => rowsEnd(rows.length, (at) => rows[at]);
  assert.equal(end('one', 'two', '', ''), 2);
  assert.equal(end('one', 'two', '───┘····', '········', '········'), 2);
  assert.equal(end('one     │····', '        │····', '────────┘····', '·············'), 1, 'narrower too');
  assert.equal(end('one     │····', '        │····'), 1, 'narrower, and as high');
  assert.equal(end('one', '·····', 'two'), 3, "an agent's own dots stay");
  assert.equal(end('one', '└─────┘'), 2, 'and its boxes');
  assert.equal(end('', ''), 0);
});

test("a card gives way in this order: its command, its heading, the terminal's rows; without room for the command's beginning there's no yes", () => {
  const card = { rows: 36, heading: 60, kept: 80, one: 50, all: 150, line: 20, words: 160, open: false };
  const at = (room: number, more = {}) => cardRoom({ ...card, ...more, room });
  assert.deepEqual(at(600), { command: 274, free: 36 }, 'all of it fits');
  assert.deepEqual(at(426), { command: 100, free: 36 });
  assert.deepEqual(at(366), { command: 40, free: 36 }, 'two lines');
  assert.deepEqual(at(306), { command: 40, free: 36 }, 'the heading scrolls away');
  assert.deepEqual(at(280), { command: 40, free: 10 });
  assert.deepEqual(at(200), { command: 40, free: 0 }, 'the answers scroll');
  assert.deepEqual(at(170), { command: 40, free: 0 });
  assert.equal(at(169), null);
  assert.deepEqual(at(150, { words: 20 }), { command: 20, free: 0 }, 'one line needs no two');
  assert.deepEqual(at(300, { open: true }), { command: 170, free: 0 }, 'opened, it has all but the first answer’s room');
});
