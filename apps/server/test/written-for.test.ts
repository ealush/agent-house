// Which request a draft was written for (web/writtenFor.ts): kept with it, over a reload too.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const kept = new Map<string, string>();
Object.defineProperty(globalThis, 'sessionStorage', { value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) }, configurable: true });
const { OLD, forNow, forOf, keepFor, stillFor } = await import('../web/writtenFor.ts');
const asks = (askId: string, lastAskAt?: number) => ({ askId, lastAskAt });

test('a draft goes with the request it was written for, however it is called by now', () => {
  const mine = forNow('1', asks('a', 10));
  assert.equal(stillFor(mine, asks('a', 10)), true);
  assert.equal(stillFor(mine, asks('b', 11)), false, 'the next one');
  // Its hook told of it later: another id, and nothing was asked since.
  assert.equal(stillFor(mine, asks('b', 10)), true);
  // A host that doesn't say when.
  assert.equal(stillFor(forNow('1', asks('a')), asks('b')), false);
  // Written while it asked nothing: as before, held only as the request comes up (askGuard.ts).
  assert.equal(stillFor(forNow('1', { askId: null }), asks('a', 10)), true);
  assert.equal(stillFor(OLD, asks('a', 10)), false, 'nobody knows for which');
});

test('it is kept for its own words only, and goes with them', () => {
  keepFor('s1', forNow('1', asks('a', 10)));
  keepFor('s2', forNow('no, the other file', asks('c', 12)));
  assert.equal(forOf('s1', '1')?.ask, 'a');
  assert.equal(forOf('s1', '2'), undefined, 'other words');
  assert.equal(forOf('s2', 'no, the other file')?.ask, 'c');
  assert.doesNotMatch([...kept.values()].join(), /other file/, 'the words themselves are kept once, where drafts are');
  keepFor('s1', forNow('', asks('a', 10)));
  assert.equal(forOf('s1', '1'), undefined, 'sent, or emptied');
  assert.equal(forOf('s2', 'no, the other file')?.ask, 'c');
  // One written while nothing was asked takes no place.
  keepFor('s3', forNow('hello', { askId: null }));
  assert.equal(forOf('s3', 'hello'), undefined);
});
