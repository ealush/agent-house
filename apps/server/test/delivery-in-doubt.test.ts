// A message ah typed that never reached the conversation, and a turn typed in the terminal that has
// all its words and says the opposite: "Do not merge PR 801" used to confirm "merge PR 801", which
// was then gone from everywhere. It's shown as not confirmed, and never typed again unasked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startAh, cleanup, http, until } from './helpers.ts';

const fixture = fileURLToPath(new URL('./fixtures/transcript-agent.js', import.meta.url));

test("another message with all its words doesn't confirm one that never arrived: it's yours to send again", { timeout: 90_000 }, async () => {
  const ah = await startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    presets: [{ id: 'claude', name: 'Fixture', command: `exec ${process.execPath} ${fixture}`, match: '^node$', feed: 'claude' }],
  });
  try {
    const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files` } });
    assert.equal(created.status, 201, created.body);
    const { id, uid } = created.json();
    const window = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
    await until(async () => { const w = await window(); return w?.harnessId && ['idle', 'attention'].includes(w.status); }, 15000, 'transcript adopted, idle');
    const received = () => ah.tmux('capture-pane', '-p', '-J', '-S', '-200', '-t', id).match(/RECEIVED:.*/g) ?? [];
    const text = 'LOST merge PR 801';
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } })).json().outcome, 'delivered');
    await until(() => received().includes(`RECEIVED:${text}`), 10000, 'typed in');
    ah.tmux('send-keys', '-t', id, '-l', `Do not ${text}`);
    ah.tmux('send-keys', '-t', id, 'Enter');
    await until(() => received().includes(`RECEIVED:Do not ${text}`), 10000, 'and the other one, by hand');
    await until(async () => (await window()).unsent === 1, 40000, 'shown as not confirmed');
    const listed = (await http(ah, 'GET', `/api/sessions/${uid}/queue?unsent=1`)).json();
    assert.deepEqual(listed.map((q: any) => [q.text, q.unsent, 'since' in q]), [[text, true, false]]);
    assert.equal((await window()).delivering, null, 'in one place');
    // Sent again at your word, not before.
    assert.equal(received().filter((l) => l === `RECEIVED:${text}`).length, 1);
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/queue/${listed[0].id}/send-now`, {})).status, 200);
    await until(() => received().filter((l) => l === `RECEIVED:${text}`).length === 2, 15000, 'typed again');
  } finally {
    await cleanup(ah);
  }
});
