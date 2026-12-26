// The owner's report (2026-12-26): "May have arrived. Check before sending again" on a message sent
// with Send Now. The stop ended a turn before its first word, and Claude Code put that turn's prompt
// back in its box, on a loaded machine only after its window read as idle: ah had found the box
// empty by then, and the two went in as one, run into each other, which ah couldn't tell for either.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { startAh, cleanup, http, until } from './helpers.ts';

const boxed = fileURLToPath(new URL('./fixtures/boxed-agent.js', import.meta.url));

/** A message in, and Send Now on the next before a word of answer: what the agent was given, and what ah shows as not sent after. */
async function sendNow(flags: string) {
  const ah = await startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    presets: [{ id: 'claude', name: 'Fixture', command: `exec ${process.execPath} ${boxed} --transcript --restore ${flags}`, match: '^node$', feed: 'claude' }],
  });
  try {
    const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files` } });
    assert.equal(created.status, 201, created.body);
    const { id, uid } = created.json();
    const window = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === uid);
    await until(async () => (await window())?.harnessId, 15000, 'its transcript adopted');
    await sleep(5500);
    const received = () => ah.tmux('capture-pane', '-pJ', '-t', id).match(/RECEIVED:.*/g)?.map((l) => l.trimEnd()) ?? [];
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'Paint the fence green.' } })).json().outcome, 'delivered');
    await until(() => received().length === 1, 10000, 'the agent took the first message');
    // Its turn runs on without a word, past what counts as just sent.
    await sleep(5500);
    const queued = (await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'Then water the plants' } })).json();
    assert.equal(queued.outcome, 'queued');
    const stopped = until(() => ah.tmux('show-options', '-wqv', '-t', id, '@ah-state').trim() === 'done', 20000, 'stopped').then(() => Date.now());
    const now = await http(ah, 'POST', `/api/sessions/${uid}/queue/${queued.queueId}/send-now`, {});
    assert.equal(now.status, 200, now.body);
    const took = Date.now() - (await stopped);
    await until(() => received().length > 1, 15000, 'the urgent message went in');
    // Its turn over, ah settles what became of it: there, or it can't tell.
    await until(async () => { const w = await window(); return w.unsent || (['idle', 'attention'].includes(w.status) && !w.delivering); }, 30000, 'settled');
    return { received: received(), took, unsent: (await window()).unsent, left: (await http(ah, 'GET', `/api/sessions/${uid}/queue`)).json().length };
  } finally {
    await cleanup(ah);
  }
}

for (const late of [0, 300, 1500]) {
  test(`a prompt handed back ${late} ms after its stop goes in with the urgent message, apart from it, once`, { timeout: 90_000 }, async () => {
    const { received, unsent, left } = await sendNow(`--late=${late}`);
    assert.deepEqual(received, ['RECEIVED:Paint the fence green.', 'RECEIVED:Paint the fence green.  Then water the plants']);
    assert.deepEqual([unsent, left], [0, 0], 'nothing shown as not sent, nothing owed');
  });
}

test('a stop that hands nothing back is not waited for: the conversation says so', { timeout: 90_000 }, async () => {
  const { received, took, unsent, left } = await sendNow('--keeps');
  assert.deepEqual(received, ['RECEIVED:Paint the fence green.', 'RECEIVED:Then water the plants']);
  assert.deepEqual([unsent, left], [0, 0]);
  assert.ok(took < 4500, `${took} ms from its stop to the end of Send Now: it didn't sit out the wait`);
});
