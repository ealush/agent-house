// What counts as read before a yes to it (web/readSoFar.ts); the app has the same rule and the same cases (ReadSoFarTests.swift).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goesOn, isRead, readOn, STANDS_MS, type ReadSoFar } from '../web/readSoFar.ts';

/** Looked at once for each: when, and what's in sight of something 400 tall then. */
const after = (...looks: [at: number, from: number, to: number, tall?: number][]) => looks.reduce<ReadSoFar | null>((was, [at, from, to, tall = 400]) => readOn(was, { from, to, tall }, at), null)!;

test('it’s read once all of it has stood in sight for a moment', () => {
  assert.equal(isRead(after([0, -50, 600])), false);
  assert.equal(goesOn(after([0, -50, 600])), 'all');
  assert.equal(isRead(after([0, -50, 600], [STANDS_MS - 1, -50, 600])), false);
  assert.equal(isRead(after([0, -50, 600], [STANDS_MS, -50, 600])), true);
});

test('where it stood until its page had its shape doesn’t count', () => {
  // In sight as it’s drawn, and pushed under the edge by what came above it.
  assert.equal(isRead(after([0, -50, 600], [16, -500, -50], [STANDS_MS, -500, -50], [STANDS_MS * 3, -500, -50])), false);
  // Or half of it.
  const half = after([0, -50, 600], [16, -300, 200], [STANDS_MS, -300, 200], [STANDS_MS * 3, -300, 200]);
  assert.equal(isRead(half), false);
  assert.equal(half.to, 176, 'less the words the edge cuts through');
  assert.equal(goesOn(half), null, 'and no more of it by staying there');
});

test('taller than the page it’s read in parts, from its beginning on', () => {
  const [first, on] = [[0, 0, 250], [STANDS_MS, 0, 250]] as const;
  assert.equal(isRead(after([...first], [...on], [400, 150, 400], [400 + STANDS_MS, 150, 400])), true);
  // From where the page went on to, a moment after it did: not after what was there before had its own.
  assert.equal(isRead(after([0, 0, 250], [200, 150, 400], [200 + STANDS_MS, 150, 400])), false, 'the first of it was gone too soon');
  assert.equal(isRead(after([...first], [...on], [310, 150, 400], [310 + STANDS_MS, 150, 400])), true);
  // Its end alone, or its end after a part that nobody saw.
  assert.equal(isRead(after([0, 150, 400], [STANDS_MS, 150, 400], [STANDS_MS * 2, 150, 400])), false);
  assert.equal(isRead(after([...first], [...on], [400, 240, 400], [400 + STANDS_MS, 240, 400])), false);
});

test('a scroll that goes on reads what stays long enough, and nothing it flies past', () => {
  const scroll = (rests: number) => after(...Array.from({ length: 140 }, (_, i): [number, number, number] => {
    const y = Math.min(150, Math.max(0, i - rests) * 2);
    return [i * 16, y, y + 250];
  }));
  assert.equal(isRead(scroll(STANDS_MS / 16 + 1)), true);
  assert.equal(isRead(scroll(0)), false, 'its first lines were gone at once');
  const flown = after(...Array.from({ length: 60 }, (_, i): [number, number, number, number] => [i * 16, i * 100, i * 100 + 250, 5750]));
  assert.ok(flown.to < 300, JSON.stringify(flown));
});

test('laid out anew it’s read anew', () => {
  assert.equal(isRead(after([0, 0, 250], [STANDS_MS, 0, 250], [400, 150, 500, 500], [400 + STANDS_MS, 150, 500, 500])), false);
  assert.equal(isRead(after([0, 0, 0, 0], [STANDS_MS, 0, 0, 0])), false, 'nothing is there to be read');
});
