// Which request a draft was written for (web/writtenFor.ts): kept with it, over a reload too.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const kept = new Map<string, string>();
Object.defineProperty(globalThis, 'sessionStorage', { value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) }, configurable: true });
const { OLD, forNow, forOf, keepFor, stillFor } = await import('../web/writtenFor.ts');
const asks = (askId: string) => ({ askId });

test('a draft goes with the request it was written for, and with no other', () => {
  const mine = forNow('1', asks('a'));
  assert.equal(stillFor(mine, asks('a')), true);
  assert.equal(stillFor(mine, asks('b')), false, 'the next one');
  // Written while it asked nothing: as before, held only as the request comes up (askGuard.ts).
  assert.equal(stillFor(forNow('1', { askId: null }), asks('a')), true);
  assert.equal(stillFor(OLD, asks('a')), false, 'nobody knows for which');
});

test('it is kept for its own words only, and goes with them', () => {
  keepFor('s1', forNow('1', asks('a')));
  keepFor('s2', forNow('no, the other file', asks('c')));
  assert.equal(forOf('s1', '1')?.ask, 'a');
  assert.equal(forOf('s1', '2'), undefined, 'other words');
  assert.equal(forOf('s2', 'no, the other file')?.ask, 'c');
  assert.doesNotMatch([...kept.values()].join(), /other file/, 'the words themselves are kept once, where drafts are');
  keepFor('s1', forNow('', asks('a')));
  assert.equal(forOf('s1', '1'), undefined, 'sent, or emptied');
  assert.equal(forOf('s2', 'no, the other file')?.ask, 'c');
  // One written while nothing was asked takes no place.
  keepFor('s3', forNow('hello', { askId: null }));
  assert.equal(forOf('s3', 'hello'), undefined);
});
