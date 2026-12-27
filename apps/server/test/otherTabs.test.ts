// A tab that can't get through asks the browser's others whether the host is there (web/otherTabs.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONNECTIONS, FRESH_MS, TabTalk } from '../web/otherTabs.ts';

let clock = 1_000_000;
const tab = (name: string) => new TabTalk(new BroadcastChannel(name), () => clock);

test('a tab hearing from the host says so to one that asks; one that heard nothing, or lost it, keeps quiet', async () => {
  const [asks, other] = [tab('t1'), tab('t1')];
  try {
    assert.equal(await asks.hostHeard(150), false, 'the other never heard the host');
    other.heard();
    assert.equal(await asks.hostHeard(2000), true);
    other.lost();
    assert.equal(await asks.hostHeard(150), false, 'it lost the host since');
  } finally {
    asks.close();
    other.close();
  }
});

test('what a tab heard counts only while it is fresh', async () => {
  const [asks, other] = [tab('t2'), tab('t2')];
  try {
    other.heard();
    clock += FRESH_MS + 1;
    assert.equal(await asks.hostHeard(150), false);
  } finally {
    asks.close();
    other.close();
  }
});

test('its own word is not another tab’s, and two that ask at once each get their answer', async () => {
  const [a, b, c] = [tab('t3'), tab('t3'), tab('t3')];
  try {
    a.heard();
    assert.equal(await a.hostHeard(150), false, 'alone in hearing it');
    assert.deepEqual(await Promise.all([b.hostHeard(2000), c.hostHeard(2000)]), [true, true]);
  } finally {
    for (const t of [a, b, c]) t.close();
  }
});

test('a browser without BroadcastChannel answers at once, from what this tab knows', async () => {
  const alone = new TabTalk(null);
  alone.heard();
  assert.equal(await alone.hostHeard(60_000), false);
  for (let i = 0; i < CONNECTIONS; i++) alone.hold({});
  assert.equal(await alone.full(60_000), 'here');
});

test('full: by one tab’s own streams, or by all the tabs’ together; and not once one is let go', async () => {
  const [a, b, c] = [tab('t4'), tab('t4'), tab('t4')];
  try {
    const mine = Array.from({ length: CONNECTIONS - 1 }, () => a.hold({}));
    assert.equal(await a.full(150), null, 'five streams: one connection left');
    const last = a.hold({});
    assert.equal(await a.full(150), 'here', 'one tab with five panes: no other tab to close');
    last();
    last();
    assert.equal(a.holds, CONNECTIONS - 1);
    const other = b.hold({});
    assert.equal(await a.full(2000), 'tabs');
    assert.equal(await b.full(2000), 'tabs');
    assert.equal(await c.full(2000), null, 'one that holds nothing has nothing to close');
    other();
    assert.equal(await a.full(150), null);
    for (const letGo of mine) letGo();
  } finally {
    for (const t of [a, b, c]) t.close();
  }
});
