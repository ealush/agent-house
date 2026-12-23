import { test } from 'node:test';
import assert from 'node:assert/strict';
import { place } from '../web/tooltip.ts';

const view = { width: 1440, height: 900 };
const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height });

test("a sidebar item's tooltip stands beside it, never over the item above or below", () => {
  const item = box(18, 200, 244, 32);
  const at = place(item, 120, 28, true, view);
  assert.ok(at.left >= item.right, 'past the item');
  assert.equal(at.top + 14, item.top + 16, 'level with it');
  // At the window's right edge it takes the other side.
  const right = box(1300, 200, 130, 32);
  assert.ok(place(right, 120, 28, true, view).left + 120 <= right.left);
});

test('any other control has it above, or under it at the top of the page, inside the window', () => {
  assert.deepEqual(place(box(700, 400, 100, 32), 60, 28, false, view), { left: 720, top: 366 });
  assert.equal(place(box(700, 10, 100, 32), 60, 28, false, view).top, 48);
  assert.equal(place(box(1410, 400, 28, 32), 200, 28, false, view).left, 1236);
});
