import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effectiveYours, markYours, personState, withYoursMeta, YOURS_KEY } from './yours.ts';

test('yours is the first time a person started, wrote to, or answered a session, and never moves', () => {
  const meta: Record<string, unknown> = {};
  assert.equal(withYoursMeta(false, meta, 100)[YOURS_KEY], undefined, 'a Chief, job, token, or claimed sender does not make it yours');
  assert.equal(withYoursMeta(true, meta, 100)[YOURS_KEY], 100);
  assert.equal(withYoursMeta(true, { [YOURS_KEY]: 100 }, 200)[YOURS_KEY], 100, 'later words do not move it');
  assert.equal(withYoursMeta(true, { [YOURS_KEY]: '100' }, 200)[YOURS_KEY], 200, 'a value ah did not write is not a record');

  const records = new Map([['w', { meta: {} as Record<string, unknown> }]]);
  const registry = {
    get: (uid: string) => records.get(uid),
    setMeta: (uid: string, key: string, value: unknown) => void (records.get(uid)!.meta[key] = value),
  };
  assert.equal(markYours(registry, 'w', 300), 300);
  assert.equal(markYours(registry, 'w', 400), 300);
  assert.equal(markYours(registry, 'gone', 400), undefined);
});

test('a session from before the record counts from when the person last wrote in its conversation', () => {
  assert.equal(effectiveYours(undefined, { reply: { userAt: 123_456 } }), 123);
  assert.equal(effectiveYours(100, { reply: { userAt: 123_456 } }), 100, 'the record is first once it exists');
  assert.equal(effectiveYours(undefined, { reply: null }), undefined);
  assert.equal(effectiveYours('100', { reply: { userAt: Number.NaN } }), undefined);
});

test("the person's copy leaves the Chief out of a session that is yours, and touches nothing else", () => {
  const mine = { yours: 100, chief: 'chief', supervision: { role: 'worker', managedBy: 'chief', muteAlerts: true } };
  const theirs = { chief: 'chief', supervision: { role: 'worker', managedBy: 'chief', muteAlerts: true } };
  const legacy = { reply: { userAt: 123_456 }, supervision: { managedBy: 'chief' } };
  const state = { windows: [mine, theirs, legacy] };
  const copy = personState(state);
  assert.deepEqual(copy.windows[0], { yours: 100, chief: 'chief', supervision: { role: 'worker', muteAlerts: true } });
  assert.equal(copy.windows[1], theirs, 'not yours: the same window, Chief and all');
  assert.deepEqual(copy.windows[2], { reply: { userAt: 123_456 }, yours: 123, chief: 'chief' }, 'from before the record, by when the person last wrote');
  assert.equal(mine.supervision.managedBy, 'chief', 'the shared state keeps the real field');
  assert.equal(personState({ windows: [theirs] }).windows[0], theirs);
});
