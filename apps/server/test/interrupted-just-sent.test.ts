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
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, say, startBed, windows } from './fake-agents.ts';
import { startAh, cleanup, http, until, type Ah } from './helpers.ts';

const fixture = fileURLToPath(new URL('./fixtures/transcript-agent.js', import.meta.url));

/** `go`: the agent shows its screen once this file is there. */
const host = (go = '') =>
  startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    interruptions: { autoRestore: false },
    presets: [{ id: 'claude', name: 'Fixture', command: `exec ${process.execPath} ${fixture}${go && ` --up-when=${go}`}`, match: '^node$', feed: 'claude' }],
  });

// Said by the pass after the one that was typing as the window closed: on a busy machine the two
// took up to 12 s (116 runs, none lost).
const interrupted = async (ah: Ah, uid: string) => {
  const item = await until(async () => (await http(ah, 'GET', '/api/state')).json().history.find((h: any) => h.ref === uid && h.interrupted), 30000, 'interrupted');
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

// ah's pass had the window in its list, then looked for its agent, gone by then: it read a window
// with no agent, so an idle one, and the close right after was forgotten. The window stays a
// moment past its agent here, so a pass always sees it like that.
test('a window whose agent a pass no longer finds, just after a message went in, is cut off mid-turn', { timeout: 60_000 }, async () => {
  const ah = await startBed();
  try {
    const s = await launch(ah, 'codex', ah.project);
    await say(ah, s.uid, 'hello');
    await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'CRASH' } });
    await until(async () => (await windows(ah)).some((w) => w.uid === s.uid && !w.agent && w.status !== 'busy'), 4500, 'read without its agent, idle');
    ah.tmux('kill-window', '-t', s.id);
    await interrupted(ah, s.uid);
  } finally {
    await cleanup(ah);
  }
});

// And however long the turn had run: held only for the moment after a send, one that had gone on
// longer was read as idle by such a pass, and forgotten.
test('a window whose agent a pass no longer finds, well into its turn, is cut off mid-turn', { timeout: 60_000 }, async () => {
  const ah = await startBed();
  try {
    const s = await launch(ah, 'codex', ah.project);
    await say(ah, s.uid, 'hello');
    const sent = Date.now();
    await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'CRASH 7000' } });
    await until(async () => (await windows(ah)).some((w) => w.uid === s.uid && w.agent && w.status === 'busy'), 5000, 'working');
    await until(async () => (await windows(ah)).some((w) => w.uid === s.uid && !w.agent && w.status !== 'busy'), 15000, 'read without its agent, idle');
    assert.ok(Date.now() - sent > 6000, 'past the moment a send holds it working');
    ah.tmux('kill-window', '-t', s.id);
    await interrupted(ah, s.uid);
  } finally {
    await cleanup(ah);
  }
});

test('a window closed as its queue lets a message go, before ah reads the window again, is cut off mid-turn', { timeout: 60_000 }, async () => {
  // The agent is up once the message is queued: on a busy machine it could be up before it.
  const go = join(mkdtempSync(join(tmpdir(), 'ah-it-')), 'go');
  const ah = await host(go);
  try {
    const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files` } });
    assert.equal(created.status, 201, created.body);
    const { id, uid } = created.json();
    // Its screen isn't up yet: the message waits in its queue, and goes in once it is.
    const sent = (await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'HUSH think it over' } })).json();
    assert.equal(sent.outcome, 'queued');
    writeFileSync(go, '');
    await until(async () => !(await http(ah, 'GET', `/api/sessions/${uid}/queue`)).json().some((q: any) => q.id === sent.queueId), 20000, 'taken from the queue');
    ah.tmux('kill-window', '-t', id);
    await interrupted(ah, uid);
  } finally {
    await cleanup(ah);
  }
});
