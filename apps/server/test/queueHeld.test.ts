import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heldLine, waited } from '../web/queueHeld.ts';

test('how long a queue has waited, in a few characters', () => {
  assert.equal(waited(5), '1 min');
  assert.equal(waited(14 * 60 + 59), '14 min');
  assert.equal(waited(2 * 3600 + 120), '2 h');
  assert.equal(waited(47 * 3600), '47 h');
  assert.equal(waited(3 * 86400), '3 d');
});

test('the tray says what its queue waits for, and for how long once that’s a minute', () => {
  const now = 10_000;
  assert.equal(heldLine(null, now), 'Sent one by one when this turn ends', 'an older host says nothing: the turn');
  assert.equal(heldLine({ reason: 'working', since: now - 30 }, now), 'Sent one by one when this turn ends');
  assert.equal(heldLine({ reason: 'prompt', since: now - 600 }, now), 'Waited 10 min · Sent once you answer it');
  assert.equal(heldLine({ reason: 'agent-gone', since: now - 7200 }, now), 'Waited 2 h · Its agent isn’t running: resume it to send');
  assert.equal(heldLine({ reason: 'box', since: now - 10_800 }, now), 'Waited 3 h · Sent once the text in its terminal’s box is sent or cleared');
  assert.equal(heldLine({ reason: 'covered', since: now - 700 }, now), 'Waited 11 min · Close what’s open in its terminal (Esc), then it goes');
  assert.equal(heldLine({ reason: 'covered', since: now, by: 'nvim' }, now), 'Close nvim in its terminal, then it goes');
  assert.equal(heldLine({ reason: 'unsaved', since: now }, now), 'ah can’t save right now: sent once it can');
  assert.equal(heldLine({ reason: 'unread', since: now - 20 }, now), 'ah can’t read its terminal yet: sent within a minute');
  assert.equal(heldLine({ reason: 'terminal', since: now - 700 }, now), 'Waited 11 min · Its terminal may be asking something: look there');
  assert.equal(heldLine({ reason: 'limit', since: now - 7200 }, now), 'Waited 2 h · Sent once its usage limit resets');
  assert.equal(heldLine({ reason: 'something-new', since: now }, now), 'Sent one by one when this turn ends', 'a reason this page doesn’t know');
});
