import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shareState, type State } from '../web/api.ts';
import { hostMerger } from '../web/hostMerge.ts';

const state = (hostname: string, windows: Array<Record<string, unknown>>, history: Array<Record<string, unknown>> = []): State =>
  ({ hostname, hosts: [{ name: hostname, self: true, online: true }], windows, history }) as unknown as State;

test('merged hosts: a patch keeps the tagged sessions it did not change, and their lists when none changed', () => {
  const merge = hostMerger();
  const a = state('box', [{ uid: 'a1', status: 'idle' }, { uid: 'b2', status: 'working', detail: 'tick 1' }], [{ ref: 'r1', at: 1, pinned: false }]);
  const mac = state('mac', [{ uid: 'm1', status: 'idle' }]);
  const one = merge(a, [['mac', mac]]);
  assert.deepEqual(one.windows.map((w) => [w.host, w.key]), [['box', 'a1'], ['box', 'b2'], ['mac', 'mac/m1']]);
  assert.equal(one.history[0].host, 'box');

  const b = shareState(a, state('box', [{ uid: 'a1', status: 'idle' }, { uid: 'b2', status: 'working', detail: 'tick 2' }], [{ ref: 'r1', at: 1, pinned: false }]));
  const two = merge(b, [['mac', mac]]);
  assert.equal(two.windows[0], one.windows[0], 'an unchanged session: the same tagged object');
  assert.notEqual(two.windows[1], one.windows[1], 'a changed session: a new one');
  assert.equal(two.windows[1].detail, 'tick 2');
  assert.equal(two.windows[2], one.windows[2], "a peer's unchanged session: the same tagged object");
  assert.equal(two.history, one.history, 'nothing changed in history: the same list');

  const three = merge(shareState(b, state('box', [{ uid: 'a1', status: 'idle' }, { uid: 'b2', status: 'working', detail: 'tick 2' }], [{ ref: 'r1', at: 1, pinned: false }])), [['mac', mac]]);
  assert.equal(three.windows, two.windows, 'a patch that changed no session keeps the list');
});

test('merged hosts: a host renamed (across a restart) tags its unchanged sessions with its new name', () => {
  const merge = hostMerger();
  const a = state('box', [{ uid: 'a1', status: 'idle' }], [{ ref: 'r1', at: 1, pinned: false }]);
  merge(a, []);
  // The same objects (nothing about the sessions changed), under the host's new name.
  const renamed = merge({ ...a, hostname: 'box2' }, []);
  assert.equal(renamed.windows[0].host, 'box2');
  assert.equal(renamed.history[0].host, 'box2');
  const mac = state('mac', [{ uid: 'm1', status: 'idle' }]);
  merge(a, [['mac', mac]]);
  assert.equal(merge(a, [['mac-mini', mac]]).windows[1].key, 'mac-mini/m1');
});
