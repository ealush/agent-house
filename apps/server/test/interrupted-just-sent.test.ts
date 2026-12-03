// A window closed a moment after a message went in, before the agent's screen showed it
// working: ah showed it working (a send holds the session busy until the agent's next sign),
// so it was cut off mid-turn, and is an interruption to restore. The session's last status
// was read before that hold, so the close looked like one of an idle session and was
// forgotten. (The app's integration test, 2026-11-28: it closes the window the moment the
// host shows "working", and failed whenever that was the hold.)
//
// Closed sooner still, before ah's next pass read the window at all, it was forgotten too:
// the hold was put on at that pass, not as the message went in. A new agent's first message
// waits in its queue until its screen is up; the app's test closed the window the moment the
// queue let it go, and failed whenever ah hadn't passed over the window since (2026-12-03).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startAh, cleanup, http, until } from './helpers.ts';

const fixture = fileURLToPath(new URL('./fixtures/transcript-agent.js', import.meta.url));

const host = () =>
  startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    interruptions: { autoRestore: false },
    presets: [{ id: 'claude', name: 'Fixture', command: `exec ${process.execPath} ${fixture}`, match: '^node$', feed: 'claude' }],
  });

const interrupted = async (ah: Awaited<ReturnType<typeof host>>, uid: string) => {
  const item = await until(async () => (await http(ah, 'GET', '/api/state')).json().history.find((h: any) => h.ref === uid && h.interrupted), 10000, 'interrupted');
  assert.equal(item.interrupted.cause, 'window');
  assert.equal(item.interrupted.midTurn, true);
};

test('a window closed while a message just sent holds the session working is cut off mid-turn', { timeout: 60_000 }, async () => {
  const ah = await host();
  try {
    const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files` } });
    assert.equal(created.status, 201, created.body);
    const { id, uid } = created.json();
    const view = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
    await until(async () => (await view())?.harnessId && ['idle', 'attention'].includes((await view()).status), 15000, 'adopted, idle');
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'HUSH think it over' } })).json().outcome, 'delivered');
    await until(async () => (await view())?.status === 'busy', 4000, 'shown working');
    ah.tmux('kill-window', '-t', id);
    await interrupted(ah, uid);
  } finally {
    await cleanup(ah);
  }
});

test('a window closed as a message goes in, before ah reads the window again, is cut off mid-turn', { timeout: 60_000 }, async () => {
  const ah = await host();
  try {
    const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files` } });
    assert.equal(created.status, 201, created.body);
    const { id, uid } = created.json();
    const view = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
    await until(async () => (await view())?.harnessId && ['idle', 'attention'].includes((await view()).status), 15000, 'adopted, idle');
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'HUSH think it over' } })).json().outcome, 'delivered');
    ah.tmux('kill-window', '-t', id);
    await interrupted(ah, uid);
  } finally {
    await cleanup(ah);
  }
});

test('a window closed as its queue lets a message go, before ah reads the window again, is cut off mid-turn', { timeout: 60_000 }, async () => {
  const ah = await host();
  try {
    const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files` } });
    assert.equal(created.status, 201, created.body);
    const { id, uid } = created.json();
    // Its screen isn't up yet: the message waits in its queue, and goes in once it is.
    const sent = (await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'HUSH think it over' } })).json();
    assert.equal(sent.outcome, 'queued');
    await until(async () => !(await http(ah, 'GET', `/api/sessions/${uid}/queue`)).json().some((q: any) => q.id === sent.queueId), 20000, 'taken from the queue');
    ah.tmux('kill-window', '-t', id);
    await interrupted(ah, uid);
  } finally {
    await cleanup(ah);
  }
});
