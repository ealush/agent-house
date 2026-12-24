import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headsOf, mergeUpTo, planOf, planStackMerge } from '../web/review/stackMerge.ts';
import type { Gate, Layer, Stack } from '../web/reviewApi.ts';

const ok = (key: Gate['key']): Gate => ({ key, ok: true, label: key });
const no = (key: Gate['key'], detail: string): Gate => ({ key, ok: false, label: key, detail });
function layer(pr: number, head: string, base: string, extra: Partial<Layer> = {}, gates: Gate[] = []): Layer {
  const keys: Gate['key'][] = ['reviewed', 'findings', 'checks', 'mergeable', 'base', 'order'];
  const all = keys.map((k) => gates.find((g) => g.key === k) ?? ok(k));
  return { pr, role: `L${pr}`, state: 'open', headRef: head, baseRef: base, ghStack: null, ghPos: null, gates: all, ...extra } as Layer;
}
const stack = (layers: Layer[]) => ({ layers, trunk: 'main' }) as unknown as Stack;

test('a chain lands whole; layers on the one under them only need it to land first', () => {
  const p = planStackMerge(stack([layer(1, 'a', 'main'), layer(2, 'b', 'a', {}, [no('base', 'Targets a'), no('order', '#1 comes first')])]), 'merge');
  assert.deepEqual(p.lands.map((l) => l.pr), [1, 2]);
  assert.deepEqual(p.review, []);
  assert.equal(p.stop, null);
});

test('it stops at the first layer you haven\'t marked reviewed, as the app does; the ones above it wait', () => {
  const p = planStackMerge(stack([layer(1, 'a', 'main'), layer(2, 'b', 'a', { current: { headSha: 'bbbbbbbbbb' } } as Partial<Layer>, [no('reviewed', 'Not marked reviewed yet')]), layer(3, 'c', 'b')]), 'merge');
  assert.deepEqual(p.lands.map((l) => l.pr), [1]);
  assert.deepEqual(p.rows.map((r) => [r.layer.pr, r.state, r.why]), [[1, 'ready', null], [2, 'unreviewed', 'Not marked reviewed at bbbbbbb'], [3, 'waits', 'Waits for L2']]);
  assert.deepEqual(p.review, [], 'nothing is marked reviewed');
  assert.deepEqual(p.unreviewed.map((l) => l.pr), [2], 'what marking reviewed would let land');
});

test('marking reviewed as you merge is asked for: then what you haven\'t reviewed lands too, and is marked', () => {
  const p = planStackMerge(stack([layer(1, 'a', 'main'), layer(2, 'b', 'a', {}, [no('base', 'Targets a'), no('order', '#1 comes first'), no('reviewed', 'Not marked reviewed yet')])]), 'merge', { markReviewed: true });
  assert.deepEqual(p.lands.map((l) => l.pr), [1, 2]);
  assert.deepEqual(p.review.map((l) => l.pr), [2]);
  assert.equal(p.stop, null);
});

test('a held layer stops the merge there; the ones above it wait', () => {
  const p = planStackMerge(stack([layer(1, 'a', 'main'), layer(2, 'b', 'a', {}, [no('findings', '1 blocking')]), layer(3, 'c', 'b')]), 'merge');
  assert.deepEqual(p.lands.map((l) => l.pr), [1]);
  assert.deepEqual(p.rows.map((r) => [r.layer.pr, r.state, r.why]), [[1, 'ready', null], [2, 'held', '1 blocking'], [3, 'waits', 'Waits for L2']]);
});

test('a layer that targets something outside the stack is held', () => {
  const p = planStackMerge(stack([layer(1, 'a', 'release', {}, [no('base', 'Targets release')])]), 'merge');
  assert.equal(p.upTo, null);
  assert.equal(p.stop?.why, 'Targets release');
});

test('squash on a chain lands the bottom; the next needs a restack', () => {
  const p = planStackMerge(stack([layer(1, 'a', 'main'), layer(2, 'b', 'a', {}, [no('base', 'Targets a')])]), 'squash');
  assert.deepEqual(p.lands.map((l) => l.pr), [1]);
  assert.equal(p.stop?.state, 'restack');
});

test('squash in a GitHub stack lands it all: GitHub restacks its own', () => {
  const gh = (n: number) => ({ ghStack: 7, ghPos: n });
  const p = planStackMerge(stack([layer(1, 'a', 'main', gh(1)), layer(2, 'b', 'a', gh(2)), layer(3, 'c', 'b', gh(3))]), 'squash');
  assert.deepEqual(p.lands.map((l) => l.pr), [1, 2, 3]);
  assert.deepEqual(p.rows.map((r) => r.step), [1, 1, 1], 'one stack merge');
});

test('squash with a layer outside the GitHub stack: it needs a restack, the GitHub stack above it doesn\'t', () => {
  const gh = (n: number) => ({ ghStack: 7, ghPos: n });
  const p = planStackMerge(stack([layer(1, 'a', 'main', gh(1)), layer(5, 'o', 'a'), layer(2, 'b', 'a', gh(2))]), 'squash');
  assert.deepEqual(p.rows.map((r) => [r.layer.pr, r.state]), [[1, 'ready'], [5, 'restack'], [2, 'waits']]);
  const m = planStackMerge(stack([layer(1, 'a', 'main', gh(1)), layer(5, 'o', 'main'), layer(2, 'b', 'a', gh(2))]), 'squash');
  assert.deepEqual(m.lands.map((l) => l.pr), [1, 5, 2], 'one on the trunk already moves nothing');
});

test('merging only the next layer: it lands, and the rest stays in review', () => {
  const p = mergeUpTo(planStackMerge(stack([layer(1, 'a', 'main', {}, [no('reviewed', 'Not marked reviewed yet')]), layer(2, 'b', 'a', {}, [no('reviewed', 'Not marked reviewed yet')]), layer(3, 'c', 'b', {}, [no('findings', '1 blocking')])]), 'merge', { markReviewed: true }), 1);
  assert.deepEqual(p.lands.map((l) => l.pr), [1]);
  assert.equal(p.upTo?.pr, 1);
  assert.deepEqual(p.review.map((l) => l.pr), [1], 'only what lands is marked reviewed');
  assert.deepEqual(p.rows.map((r) => [r.layer.pr, r.state]), [[1, 'review'], [2, 'stays'], [3, 'stays']]);
  assert.equal(p.stop, null, 'a held layer above where it stops holds nothing');
});

test('stopping at a layer that cannot land changes nothing', () => {
  const p = planStackMerge(stack([layer(1, 'a', 'main'), layer(2, 'b', 'a', {}, [no('findings', '1 blocking')])]), 'merge');
  assert.equal(mergeUpTo(p, 2), p);
});

test('the merge names the head each layer is shown at, fetched or not', () => {
  const s = stack([layer(1, 'a', 'main', { headSha: 'newer', current: { headSha: 'shown' } } as Partial<Layer>), layer(2, 'b', 'a', { headSha: 'bbb', current: null } as Partial<Layer>)]);
  assert.deepEqual(headsOf(s.layers), { 1: 'shown', 2: 'bbb' });
});

test('what is sent as confirmed is what is listed: the layers that land, in order, at the heads shown', () => {
  const at = (sha: string) => ({ current: { headSha: sha } }) as Partial<Layer>;
  const p = planStackMerge(stack([layer(1, 'a', 'main', at('aaa')), layer(4, 'd', 'a', { headSha: 'ddd', current: null }), layer(2, 'b', 'a', at('bbb')), layer(3, 'c', 'b', at('ccc'), [no('findings', '1 blocking')])]), 'merge');
  assert.deepEqual(planOf(p.lands), [{ pr: 1, head: 'aaa' }, { pr: 4, head: 'ddd' }, { pr: 2, head: 'bbb' }]);
  assert.deepEqual(planOf(mergeUpTo(p, 4).lands), [{ pr: 1, head: 'aaa' }, { pr: 4, head: 'ddd' }]);
});
