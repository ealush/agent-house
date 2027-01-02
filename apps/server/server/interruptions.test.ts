import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { causeOf, Interruptions, INTERRUPTED, lastStep, noteFor, stepOf, type Interrupted, type InterruptionDeps } from './interruptions.ts';
import { endingOf, endMark } from './ending.ts';
import { unwrapMessage } from './envelope.ts';
import { REVIVES } from './revive.ts';
import type { QueueItem } from './queue.ts';
import type { SessionRecord } from './registry.ts';

const dir = mkdtempSync(join(tmpdir(), 'ah-interrupt-'));
const alive = { pid: 100, gone: false, empty: false };

test('what cut a session off: the server, a restart, a closed window, or nothing (it just ended)', () => {
  const base = { startup: false, last: { pid: 100, at: 1000 }, server: alive, bootAt: 10, lastActivityAt: 900 };
  assert.equal(causeOf({ ...base, server: { pid: 0, gone: true, empty: false }, lastStatus: 'idle' }), 'tmux_server', 'no server: every session in it, idle too');
  assert.equal(causeOf({ ...base, server: { pid: 200, gone: false, empty: true }, lastStatus: 'attention' }), 'tmux_server', 'a new server replaced it');
  assert.equal(causeOf({ ...base, lastStatus: 'busy' }), 'window', 'its window closed mid-turn');
  assert.equal(causeOf({ ...base, lastStatus: 'waiting' }), 'window');
  assert.equal(causeOf({ ...base, lastStatus: 'idle' }), null, 'an idle window closed: someone closed it');
  // Found gone when ah starts.
  const start = { ...base, startup: true };
  assert.equal(causeOf({ ...start, bootAt: 1500, server: { pid: 300, gone: false, empty: true }, lastStatus: 'idle' }), 'host_restart', 'booted since ah last ticked');
  assert.equal(causeOf({ ...start, server: { pid: 300, gone: false, empty: false }, lastStatus: 'idle' }), 'tmux_server', 'another server than ah last saw');
  assert.equal(causeOf({ ...start, lastStatus: 'idle' }), null, 'same server, closed while ah was away');
  assert.equal(causeOf({ ...start, last: null, bootAt: 950, lastStatus: 'idle' }), 'host_restart', 'no record of the server: its last activity predates the boot');
  assert.equal(causeOf({ ...start, last: null, lastStatus: 'busy' }), 'window');
});

test('the note says what happened, when, and the last step; it asks to check before going on', () => {
  const i: Interrupted = { cause: 'tmux_server', at: 1_794_663_485, lastSeenAt: 1_794_663_484, incident: 'x', lastStatus: 'busy', midTurn: true };
  const note = noteFor(i, 'you called Bash ("npm test")');
  assert.match(note, /^This session was interrupted at \w{3} \w{3} \d\d \d{4} \d\d:\d\d:\d\d GMT[+-]\d{4}: the tmux server it ran in stopped while you were working/);
  assert.match(note, /The last step recorded: you called Bash \("npm test"\)\./);
  assert.match(note, /Check the state of whatever you were in the middle of/);
  assert.ok(!note.includes('\n'), 'one line');
  const away = noteFor({ ...i, cause: 'host_restart', lastSeenAt: i.at - 600, lastStatus: 'waiting' }, null);
  assert.match(away, /interrupted between .+ and .+: the host restarted while you were waiting for an answer/);
  assert.match(away, /If you still need the answer, ask again\.$/);
  assert.ok(!away.includes('last step'));
});

test('the last step: its last tool call with the argument that says what it did, else its words', async () => {
  const call = (name: string, args: Record<string, unknown>) => ({ seq: 1, id: '1', role: 'assistant' as const, step: 'llm_call' as const, at: 0, parts: [{ type: 'tool_call' as const, call: { id: 'c', name, args } }] });
  assert.equal(stepOf(call('Bash', { command: 'npm test\n  --watch', description: 'run' })), 'you called Bash ("npm test --watch")');
  assert.equal(stepOf(call('Edit', { file_path: '/a/b.ts', old_string: 'x' })), 'you called Edit ("/a/b.ts")');
  assert.equal(stepOf(call('Think', {})), 'you called Think');
  assert.equal(stepOf({ ...call('x', {}), parts: [{ type: 'text', text: 'Now I\'ll run the "migration" `step`' }] }), 'you wrote "Now I\'ll run the \'migration\' \'step\'"');
  assert.equal(stepOf({ ...call('x', {}), parts: [{ type: 'text', text: 'y'.repeat(400) }] })!.length, 'you wrote ""'.length + 160);

  const file = join(dir, 'claude.jsonl');
  const line = (content: unknown[], type = 'assistant') => JSON.stringify({ type, uuid: Math.random().toString(36), timestamp: new Date().toISOString(), message: { role: type, content } });
  writeFileSync(file, [line([{ type: 'text', text: 'hi' }], 'user'), line([{ type: 'text', text: 'Running the tests.' }]), line([{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }]), line([{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }], 'user'), '{"cut'].join('\n'));
  assert.equal(await lastStep(file, 'claude'), 'you called Bash ("npm test")');
  assert.equal(await lastStep(file, 'nope'), null);
  assert.equal(await lastStep(join(dir, 'missing.jsonl'), 'claude'), null);
});

type Bed = { records: Map<string, SessionRecord>; queues: Map<string, QueueItem[]>; resumed: string[]; settled: string[]; alerts: Array<{ title: string; body: string }>; server: { pid: number; gone: boolean; empty: boolean }; deps: InterruptionDeps };

function bed(file = join(dir, `rt-${Math.random()}.json`), bootAt = 10): Bed {
  const b = { records: new Map(), queues: new Map(), resumed: [], settled: [], alerts: [], server: { ...alive } } as unknown as Bed;
  b.deps = {
    record: (uid) => b.records.get(uid),
    records: () => [...b.records.values()],
    setMeta: (uid, key, value) => {
      const r = b.records.get(uid)!;
      if (value === undefined) delete r.meta[key];
      else r.meta[key] = value;
    },
    server: () => b.server,
    bootAt: () => bootAt,
    file,
    queue: {
      items: (uid) => [...(b.queues.get(uid) ?? [])],
      first: (uid, item) => b.queues.set(uid, [item, ...(b.queues.get(uid) ?? []).filter((q) => q.id !== item.id)]),
      clear: (uid, id) => b.queues.set(uid, (b.queues.get(uid) ?? []).filter((q) => q.id !== id)),
    },
    resume: async (uid) => {
      b.resumed.push(uid);
      const r = b.records.get(uid)!;
      r.lifecycle = 'starting';
      delete r.meta[INTERRUPTED];
      return { uid, windowId: `@${uid}`, resumed: true };
    },
    transcript: async () => null,
    settle: async (uid) => void b.settled.push(uid),
    alert: (p) => b.alerts.push(p),
    changed: () => {},
  };
  return b;
}

const rec = (id: string, extra: Partial<SessionRecord> = {}): SessionRecord => ({ id, host: 'h', harness: 'claude', harnessId: `conv-${id}`, cwd: '/p', title: id.toUpperCase(), status: 'idle', lifecycle: 'live', pendingResume: false, createdAt: 1, lastActivityAt: 1, exitCode: null, meta: {}, ...extra }) as SessionRecord;

/** What registry.reconcile does for a session found gone. */
function end(b: Bed, x: Interruptions, r: SessionRecord) {
  const last = r.status;
  r.lifecycle = 'ended';
  r.status = 'ended';
  x.ended(r, last);
}

test('a tmux server stopping interrupts every open session at once: one incident, one alert', async () => {
  const b = bed();
  const x = new Interruptions(b.deps);
  x.tick(); // ah's first look: the server it runs with
  for (const [id, status] of [['a', 'busy'], ['b', 'idle'], ['c', 'waiting'], ['d', 'busy']] as const) b.records.set(id, rec(id, { status }));
  b.records.get('d')!.meta['ah.endedBy'] = 'you';
  b.records.set('sh', rec('sh', { harness: 'shell', harnessId: undefined }));
  b.queues.set('b', [{ id: 'q1', text: 'your prompt', enter: true, at: 1 }]);
  b.server = { pid: 0, gone: true, empty: false };
  for (const r of [...b.records.values()]) end(b, x, r);
  x.tick();
  const list = x.list();
  assert.deepEqual(list.map((s) => [s.uid, s.cause, s.midTurn]), [['a', 'tmux_server', true], ['c', 'tmux_server', true], ['b', 'tmux_server', false]].sort((p, q) => Number(q[2]) - Number(p[2])), 'mid-turn first; ended by you and shells are not interrupted');
  assert.equal(new Set(list.map((s) => s.incident)).size, 1);
  assert.equal(list.find((s) => s.uid === 'b')!.queued, 1);
  assert.deepEqual(x.state(), { count: 3, midTurn: 2, incidents: [{ id: list[0].incident, cause: 'tmux_server', at: list[0].at, count: 3, midTurn: 2, reviving: false }] });
  assert.equal(b.alerts.length, 1);
  assert.deepEqual(b.alerts[0], { title: '3 sessions were interrupted', body: 'The tmux server stopped; 2 were working. Restore them in ah.', tag: `interrupted-${list[0].incident}`, url: '/#interrupted' });
  x.tick();
  assert.equal(b.alerts.length, 1, 'told once');
});

// The apps show "ah is bringing them back" from this, and each one it gave up on with why.
test("an incident says whether ah is bringing it back, until it has given up on every session in it", () => {
  const b = bed();
  let reviving = true;
  b.deps.reviving = (incident) => reviving && incident.startsWith('tmux_server-');
  const x = new Interruptions(b.deps);
  x.tick();
  for (const id of ['a', 'b']) b.records.set(id, rec(id, { status: 'busy' }));
  b.server = { pid: 0, gone: true, empty: false };
  for (const r of [...b.records.values()]) end(b, x, r);
  x.tick();
  assert.equal(x.state().incidents[0].reviving, true);
  x.failed('a', 'claude: command not found');
  assert.equal(x.state().incidents[0].reviving, true, 'b is still to come');
  assert.equal(x.list().find((s) => s.uid === 'a')!.failed?.error, 'claude: command not found');
  x.failed('b', 'claude: command not found');
  assert.equal(x.state().incidents[0].reviving, false, 'given up on both: yours to restore');
  x.failed('a', 'x');
  reviving = false;
  assert.equal(x.state().incidents[0].reviving, false, 'auto-restore off (or halted): not being brought back');
});

test('an interruption older than keepHours is forgotten, as if dismissed; 0 keeps it', () => {
  const b = bed();
  let clock = 1_000_000;
  const realNow = Date.now;
  Date.now = () => clock * 1000;
  try {
    let hours = 12;
    b.deps.keepHours = () => hours;
    const x = new Interruptions(b.deps);
    x.tick();
    b.records.set('a', rec('a', { status: 'busy' }));
    b.records.set('b', rec('b', { status: 'idle' }));
    b.server = { pid: 0, gone: true, empty: false };
    for (const r of [...b.records.values()]) end(b, x, r);
    x.tick();
    const i = x.list().find((s) => s.uid === 'a')!;
    b.queues.set('a', [{ id: `interrupted-${i.at}`, text: 'note', enter: true, at: 1 }, { id: 'q1', text: 'mine', enter: true, at: 1 }]);
    clock += 12 * 3600 - 60;
    x.tick();
    assert.equal(x.list().length, 2, 'still within 12 hours');
    hours = 0;
    clock += 3600;
    x.tick();
    assert.equal(x.list().length, 2, '0: kept until you act');
    hours = 12;
    clock += 60;
    x.tick();
    assert.deepEqual(x.list(), [], 'forgotten');
    assert.deepEqual(x.state().incidents, []);
    assert.equal(b.records.get('a')!.meta[INTERRUPTED], undefined);
    assert.deepEqual(b.queues.get('a')!.map((q) => q.id), ['q1'], 'its unsent note goes, your prompt stays');
  } finally {
    Date.now = realNow;
  }
});

test('restoring: mid-turn ones first, told before their queued prompts; idle ones just resumed; once', async () => {
  const b = bed();
  const x = new Interruptions(b.deps);
  x.tick();
  b.records.set('a', rec('a', { status: 'busy' }));
  b.records.set('b', rec('b', { status: 'idle' }));
  b.queues.set('a', [{ id: 'q1', text: 'your prompt', enter: true, at: 1 }]);
  b.server = { pid: 0, gone: true, empty: false };
  for (const r of [...b.records.values()]) end(b, x, r);
  x.tick();
  const out = await x.restoreAll({});
  assert.deepEqual(b.resumed, ['a', 'b'], 'mid-turn first');
  assert.deepEqual(out.restored.map((r) => [r.uid, r.noted]), [['a', true], ['b', false]]);
  assert.deepEqual(b.queues.get('a')!.map((q) => q.id.startsWith('interrupted-') ? 'note' : q.id), ['note', 'q1'], 'the note goes before your prompt; your prompt is kept');
  const note = unwrapMessage(b.queues.get('a')![0].text)!;
  assert.deepEqual(note.from, { kind: 'event', event: 'interrupted', session: 'a', title: 'Agent House', by: 'ah' }, 'said by ah, not by you');
  assert.match(note.body, /^This session was interrupted/);
  assert.equal(b.queues.get('b'), undefined, 'nothing typed into a session that had finished');
  assert.deepEqual(b.settled, ['a', 'b'], 'recovery stops waiting on them');
  assert.deepEqual(x.list(), []);
  assert.deepEqual(await x.restoreAll({}), { restored: [], failed: [] }, 'again: nothing to do');
  await assert.rejects(x.restore('nope'), { code: 'not_found' });
  b.records.set('e', rec('e', { lifecycle: 'ended', status: 'ended' }));
  await assert.rejects(x.restore('e'), { code: 'not_interrupted', status: 409 });
});

test('a conversation that already runs under another id is not started again, and its card goes', async () => {
  const b = bed();
  const x = new Interruptions(b.deps);
  x.tick();
  b.records.set('old', rec('old', { status: 'busy', harnessId: 'conv' }));
  end(b, x, b.records.get('old')!);
  x.tick();
  const i = x.list()[0];
  b.deps.resume = async () => ({ uid: 'live', windowId: '@live', resumed: false });
  const out = await x.restore('old');
  assert.deepEqual([out.uid, out.windowId, out.resumed, out.noted], ['live', '@live', false, false]);
  assert.equal(b.records.get('old')!.meta[INTERRUPTED], undefined, 'the card goes: it already runs');
  assert.deepEqual(b.queues.get('old') ?? [], [], 'the note for the one that would have started is dropped');
  assert.deepEqual(b.settled, ['old']);
  assert.equal(i.midTurn, true);
  assert.deepEqual(x.list(), []);
});

test('a session that comes back as itself, without starting, is not told it was restarted', async () => {
  const b = bed();
  const x = new Interruptions(b.deps);
  x.tick();
  b.records.set('old', rec('old', { status: 'busy' }));
  b.queues.set('old', [{ id: 'yours', text: 'your prompt', enter: true, at: 1 }]);
  end(b, x, b.records.get('old')!);
  x.tick();
  b.deps.resume = async () => ({ uid: 'old', windowId: '@old', resumed: false });
  const out = await x.restore('old');
  assert.deepEqual([out.uid, out.resumed, out.noted], ['old', false, false]);
  assert.deepEqual(b.queues.get('old')?.map((q) => q.id), ['yours'], 'the note goes; the prompt stays');
  assert.equal(b.records.get('old')!.meta[INTERRUPTED], undefined);
  assert.deepEqual(x.list(), []);
});

test('a note that moved onto a session already running is taken off it', async () => {
  const b = bed();
  const x = new Interruptions(b.deps);
  x.tick();
  b.records.set('old', rec('old', { status: 'busy', harnessId: 'conv' }));
  b.queues.set('old', [{ id: 'yours', text: 'your prompt', enter: true, at: 1 }]);
  end(b, x, b.records.get('old')!);
  x.tick();
  b.deps.resume = async () => {
    b.queues.set('live', [...(b.queues.get('old') ?? [])]);
    b.queues.delete('old');
    return { uid: 'live', windowId: '@live', resumed: false };
  };
  const out = await x.restore('old');
  assert.equal(out.noted, false);
  assert.deepEqual(b.queues.get('live')?.map((q) => q.id), ['yours']);
  assert.equal(b.records.get('old')!.meta[INTERRUPTED], undefined);
});

test('a start already under way under another id clears this card, and keeps the note only there', async () => {
  const b = bed();
  const x = new Interruptions(b.deps);
  x.tick();
  b.records.set('old', rec('old', { status: 'busy', harnessId: 'conv' }));
  end(b, x, b.records.get('old')!);
  x.tick();
  b.deps.resume = async () => {
    b.queues.set('sib', [...(b.queues.get('old') ?? [])]);
    b.queues.delete('old');
    return { uid: 'sib', windowId: '@sib', resumed: true };
  };
  const out = await x.restore('old');
  assert.deepEqual([out.uid, out.resumed, out.noted], ['sib', true, true]);
  assert.equal(b.queues.get('sib')?.length, 1);
  assert.equal(b.records.get('old')!.meta[INTERRUPTED], undefined);
  assert.deepEqual(x.list(), []);
});

test('a busy window closed after this life was ended on purpose is not an interruption', () => {
  const b = bed();
  const x = new Interruptions(b.deps);
  x.tick();
  const r = rec('old', { status: 'busy', meta: { 'ah.life': 'life1', 'ah.endedBy': { by: 'you', life: 'life1' } } });
  b.records.set('old', r);
  end(b, x, r);
  x.tick();
  assert.deepEqual(x.list(), []);
  assert.equal(b.alerts.length, 0);
});

test('a closed window is an interruption only mid-turn; dismissing forgets it and its note', async () => {
  const b = bed();
  const x = new Interruptions(b.deps);
  x.tick();
  b.records.set('a', rec('a', { status: 'busy' }));
  b.records.set('b', rec('b', { status: 'attention' }));
  for (const r of [...b.records.values()]) end(b, x, r);
  x.tick();
  assert.deepEqual(x.list().map((s) => [s.uid, s.cause]), [['a', 'window']]);
  assert.deepEqual(['a', 'b'].map((id) => endingOf(b.records.get(id), true)), ['cut', 'left']);
  assert.equal(b.alerts[0].body, 'Its window was closed; 1 was working. Restore it in ah.');
  const i = x.list()[0];
  b.queues.set('a', [{ id: `interrupted-${i.at}`, text: 'note', enter: true, at: 1 }, { id: 'q1', text: 'mine', enter: true, at: 1 }]);
  assert.equal(x.dismiss({ uids: ['a'] }), 1);
  assert.deepEqual(b.queues.get('a')!.map((q) => q.id), ['q1'], 'your prompt stays');
  assert.deepEqual(x.list(), []);
  assert.equal(b.records.get('a')!.meta[INTERRUPTED], undefined);
  // For recovery too it's an end now, as one closed at rest is (server/ending.ts).
  assert.deepEqual(['a', 'b'].map((id) => endingOf(b.records.get(id), true)), ['left', 'left']);
});

test('after ah restarts: a new tmux server or a reboot is told apart from sessions you closed', async () => {
  const file = join(dir, 'rt-restart.json');
  const before = bed(file);
  new Interruptions(before.deps).tick();
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).pid, 100, 'ah remembers its server');
  const at = JSON.parse(readFileSync(file, 'utf8')).at;

  // Same server: a session closed while ah was away isn't an interruption (unless mid-turn).
  const same = bed(file);
  const x1 = new Interruptions(same.deps);
  same.records.set('a', rec('a', { status: 'idle' }));
  end(same, x1, same.records.get('a')!);
  assert.deepEqual(x1.list(), []);

  // A new server: everything that was open in the old one.
  const fresh = bed(file);
  fresh.server = { pid: 555, gone: false, empty: true };
  const x2 = new Interruptions(fresh.deps);
  fresh.records.set('a', rec('a', { status: 'idle', lastActivityAt: at - 50 }));
  end(fresh, x2, fresh.records.get('a')!);
  assert.deepEqual(x2.list().map((s) => [s.cause, s.lastSeenAt]), [['tmux_server', at]], 'last seen when ah last ticked');

  // The host booted since ah last ticked.
  const boot = bed(file, at + 30);
  boot.server = { pid: 556, gone: false, empty: true };
  const x3 = new Interruptions(boot.deps);
  boot.records.set('a', rec('a', { status: 'busy' }));
  end(boot, x3, boot.records.get('a')!);
  x3.tick();
  assert.equal(x3.list()[0].cause, 'host_restart');
  assert.equal(boot.alerts[0].body, 'The host restarted; 1 was working. Restore it in ah.');
});

test('dismissed while its restore reads where it stopped: it stays dismissed, nothing resumes', async () => {
  const b = bed();
  const x = new Interruptions(b.deps);
  x.tick();
  b.records.set('a', rec('a', { status: 'busy' }));
  b.server = { pid: 0, gone: true, empty: false };
  end(b, x, b.records.get('a')!);
  x.tick();
  // The note's last step is being read when you dismiss it.
  let read!: () => void;
  b.deps.transcript = () => new Promise((r) => (read = () => r(null)));
  const restoring = x.restore('a', { by: 'ah', incident: x.list()[0].incident });
  await new Promise((r) => setImmediate(r));
  assert.equal(x.dismiss({ uids: ['a'] }), 1);
  read();
  await assert.rejects(restoring, { code: 'not_interrupted', status: 409 });
  assert.deepEqual(b.resumed, [], 'not resumed after all');
  assert.equal(b.queues.get('a'), undefined, 'and no note left behind');
});

// Codex's second review: dismissed after the resume began getting its checkout and Space ready
// (past the check above), it still started.
test('dismissed while its resume gets ready: it stays dismissed, nothing starts', async () => {
  const b = bed();
  const x = new Interruptions(b.deps);
  x.tick();
  b.records.set('a', rec('a'));
  b.server = { pid: 0, gone: true, empty: false };
  end(b, x, b.records.get('a')!);
  x.tick();
  let ready!: () => void;
  const started: string[] = [];
  b.deps.resume = async (uid, stillWanted) => {
    // Its checkout and Space being made ready, then the launch.
    await new Promise<void>((r) => (ready = r));
    stillWanted?.();
    started.push(uid);
    return { uid, windowId: `@${uid}`, resumed: true };
  };
  const restoring = x.restore('a', { by: 'ah', incident: x.list()[0].incident });
  await new Promise((r) => setImmediate(r));
  assert.equal(x.dismiss({ uids: ['a'] }), 1);
  ready();
  await assert.rejects(restoring, { code: 'not_interrupted', status: 409 });
  assert.deepEqual(started, [], 'nothing started');
});

test("brought back by ah and its agent didn't start: interrupted again as it was, with why", () => {
  const b = bed();
  const x = new Interruptions(b.deps);
  const was = { cause: 'tmux_server' as const, at: 5, lastSeenAt: 4, incident: 'tmux_server-5', lastStatus: 'busy', midTurn: true };
  b.records.set('a', rec('a', { lifecycle: 'ended', status: 'ended' }));
  x.notStarted('a', was, "its agent didn't start");
  assert.deepEqual(x.list().map((s) => [s.uid, s.incident, s.midTurn, s.failed?.error]), [['a', 'tmux_server-5', true, "its agent didn't start"]]);
});

test('one ah stopped itself for a move that was cut off is yours to restore: told once, never as ended by you, never brought back by ah', () => {
  const b = bed();
  const x = new Interruptions(b.deps);
  x.tick();
  b.records.set('a', rec('a', { lifecycle: 'ended', status: 'ended', meta: { 'ah.endedBy': 'you' } }));
  b.records.set('runs', rec('runs'));
  for (const id of ['a', 'a', 'runs', 'nobody']) x.cutOff(id, 1000);
  x.tick();
  const [i, ...more] = x.list();
  assert.deepEqual([i.uid, i.cause, i.midTurn, i.lastSeenAt, more.length], ['a', 'window', false, 1000, 0]);
  assert.ok(Date.now() / 1000 - i.at < 60, 'from when it’s told: it’s kept as long as any other');
  assert.equal(b.records.get('a')!.meta['ah.endedBy'], undefined);
  assert.equal(b.alerts.length, 1);
  assert.equal(REVIVES.has(i.cause), false);
});

test('its agent didn’t start as ah brought it back: interrupted again, unless it was ended meanwhile', () => {
  const b = bed();
  const x = new Interruptions(b.deps);
  for (const id of ['a', 'b']) b.records.set(id, rec(id, { lifecycle: 'ended' }));
  b.records.get('b')!.meta['ah.endedBy'] = endMark(b.records.get('b'), 'you');
  for (const id of ['a', 'b']) x.notStarted(id, { cause: 'tmux_server', at: 1, lastSeenAt: 1, incident: 'x', lastStatus: 'idle', midTurn: false }, 'it may be missing');
  assert.deepEqual(['a', 'b'].map((id) => endingOf(b.records.get(id), true)), ['cut', 'left']);
  assert.deepEqual(x.list().map((r) => r.uid), ['a']);
});
