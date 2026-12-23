import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heldLayout, placeOf, type Placed } from '../web/inboxLayout.ts';

const at = (...list: [string, Placed['place']][]) => list.map(([key, place]) => ({ key, place }));

test('the Inbox leads with what needs you, works or finished unseen; the rest is quiet', () => {
  assert.deepEqual((['waiting', 'busy', 'attention', 'idle'] as const).map((status) => placeOf({ status, agent: 'claude', limit: null })), ['needs', 'working', 'finished', 'quiet']);
  assert.equal(placeOf({ status: 'attention', agent: 'claude', limit: 'Weekly limit · resets Mon' }), 'quiet', 'stopped on a limit is not finished');
  const away = { id: 'M', name: 'mac', online: false, lastSeenAt: null };
  const on = (status: 'busy' | 'idle') => placeOf({ status, agent: 'claude', limit: null, runsOn: away });
  assert.deepEqual([on('busy'), on('idle')], ['working', 'quiet'], 'at work when its machine went away: not folded out of sight');
});

test('while you choose from the lists, rows keep their place and only an answered card leaves', () => {
  const shown = at(['ask', 'needs'], ['a', 'working'], ['b', 'working'], ['c', 'quiet']);
  // b now asks, a finished, c started, `ask` was answered, `new` appeared.
  const now = at(['b', 'needs'], ['ask', 'working'], ['c', 'working'], ['a', 'finished'], ['new', 'quiet']);
  assert.deepEqual(heldLayout(shown, now), at(['ask', 'working'], ['a', 'working'], ['b', 'working'], ['c', 'quiet'], ['new', 'quiet']));
});

test('a session that ended leaves a held list', () => {
  assert.deepEqual(heldLayout(at(['a', 'working'], ['b', 'quiet']), at(['b', 'quiet'])), at(['b', 'quiet']));
});
