// Which rows of a terminal are in sight under a request's card (web/terminalLook.ts); the app's TerminalRoomTests say the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TerminalLook } from '../web/terminalLook.ts';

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
