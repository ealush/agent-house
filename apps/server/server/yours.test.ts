import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effectiveYours, markYours, withYoursMeta, YOURS_KEY } from './yours.ts';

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
