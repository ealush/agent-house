// The scheduler's pure parts: cron in time zones across DST, and the run policy.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { parseCron, nextRun, wallClock, checkZone, CronError } from './jobs/cron.ts';

const at = (iso: string) => Date.parse(iso);
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

test('cron: fields, lists, ranges, steps, names and aliases', () => {
  const c = parseCron('*/15 9-17 * * mon-fri');
  assert.deepEqual([...c.minute], [0, 15, 30, 45]);
  assert.deepEqual([...c.dow].sort(), [1, 2, 3, 4, 5]);
  assert.deepEqual([...parseCron('@daily').hour], [0]);
  assert.deepEqual([...parseCron('0 0 * * 7').dow], [0], '7 is Sunday too');
  assert.deepEqual([...parseCron('0 0 1 jan,jul *').month], [1, 7]);
  for (const bad of ['* * * *', '60 * * * *', '0 0 32 * *', '*/0 * * * *', '5-2 * * * *']) assert.throws(() => parseCron(bad), CronError, bad);
  assert.throws(() => checkZone('Mars/Olympus'), CronError);
});

test('cron: every morning at 9 in a time zone, and day-of-month OR day-of-week', () => {
  const c = parseCron('0 9 * * *');
  assert.equal(iso(nextRun(c, 'Asia/Jerusalem', at('2026-11-14T08:00:00Z'))), '2026-11-15T07:00:00.000Z');
  assert.equal(iso(nextRun(c, 'UTC', at('2026-11-14T08:59:00Z'))), '2026-11-14T09:00:00.000Z');
  // 1st of the month or a Monday: 2026-12-01 is a Tuesday, the Monday before is the 30th.
  assert.equal(iso(nextRun(parseCron('0 0 1 * mon'), 'UTC', at('2026-11-28T12:00:00Z'))), '2026-11-30T00:00:00.000Z');
});

test('cron across DST: a skipped wall time is skipped, a repeated one runs once, hourly runs every real hour', () => {
  const ny = 'America/New_York';
  // 2027-03-14: 02:00 → 03:00. "30 2" doesn't exist that day.
  assert.equal(iso(nextRun(parseCron('30 2 * * *'), ny, at('2027-03-13T12:00:00Z'))), '2027-03-15T06:30:00.000Z');
  // "0 9" stays 9am local on both sides of the change (UTC moves by an hour).
  assert.equal(wallClock(nextRun(parseCron('0 9 * * *'), ny, at('2027-03-13T15:00:00Z'))!, ny).hour, 9);
  assert.equal(iso(nextRun(parseCron('0 9 * * *'), ny, at('2027-03-13T15:00:00Z'))), '2027-03-14T13:00:00.000Z');
  // 2026-11-01: 02:00 → 01:00. "30 1" happens twice; it runs at the first.
  const first = nextRun(parseCron('30 1 * * *'), ny, at('2026-11-01T04:00:00Z'))!;
  assert.equal(iso(first), '2026-11-01T05:30:00.000Z');
  assert.equal(iso(nextRun(parseCron('30 1 * * *'), ny, first)), '2026-11-02T06:30:00.000Z', 'not again an hour later');
  const h1 = nextRun(parseCron('@hourly'), ny, at('2026-11-01T05:30:00Z'))!;
  assert.equal(iso(h1), '2026-11-01T06:00:00.000Z', 'the repeated 1 o’clock hour is a real hour');
});

// ---------- the scheduler on a real database, with stand-in sessions and a clock we move

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'node:test';
import { ensureMigrated, getDb } from './db.ts';
import { recallPlain } from './envelope.ts';
import { ADAPTERS } from './feed/feed.ts';
import { linesFor } from './feed/landed.ts';
import type { Entry, Part } from './feed/schema.ts';
import { brokenOff, follow, seek, type Following, type Place, type Went } from './jobs/turn.ts';
import { Scheduler, type SchedulerDeps } from './jobs/scheduler.ts';
import { readRequest, type WindowView } from './sessions.ts';
import { beginsOn, screenLines } from './choices.ts';
import type { GateRead } from './agentgate.ts';

type FakeSession = { uid: string; status: WindowView['status']; queue: string[]; transcript: Array<{ role: 'user' | 'assistant' | 'call' | 'tool' | 'cut' | 'error' | 'end'; text: string; at: number; from?: Entry['from'] }>; ended?: boolean; /** Its agent isn't in its window. */ gone?: boolean; /** Its conversation is another file by now. */ moved?: boolean; /** The session has gone on in another conversation than the one its messages went into. */ left?: boolean; recovery?: WindowView['recovery']; box?: string; /** Where its queue saw each message land; without, it knows of none that it was typed in elsewhere. */ stands?: Map<string, number> };

/** One message in a stand-in conversation, as a session's host reads it (jobs/transcript.ts). */
function ownIn(s: FakeSession, from: number, own: NonNullable<Parameters<SchedulerDeps['readTranscript']>[2]>, waits = s.queue.includes(own.id)) {
  const turn = s.stands?.get(own.id);
  const place: Place = waits ? 'waits' : turn !== undefined ? { file: 'conversation', turn } : s.stands ? null : 'typed';
  const o = seek(own, place);
  if (!o) return null;
  let f: Following = { own: null };
  s.transcript.forEach((e, i) => {
    if (o.at === undefined && i < from) return;
    const part: Part =
      e.role === 'cut' ? { type: 'notice', kind: 'interrupted', text: e.text }
      : e.role === 'call' ? { type: 'tool_call', call: { id: e.text, name: 'Bash', args: {} } }
      : e.role === 'tool' ? { type: 'tool_result', result: { callId: e.text, text: 'ok', isError: false } }
      : { type: 'text', text: e.text };
    const none = e.role === 'end';
    const role = e.role === 'cut' || none ? 'system' : e.role === 'error' || e.role === 'call' ? 'assistant' : e.role;
    f = follow(f, { role: role as Entry['role'], parts: none ? [] : [part], at: e.at, ...(e.from ? { from: e.from } : {}) }, i, o, e.role === 'error' ? 'failed' : none ? 'over' : null);
  });
  if (o.gone !== undefined && s.transcript.length >= o.gone) f = brokenOff(f);
  return f.own;
}

async function bed(limits = { maxConcurrent: 3, maxLaunchesPerHour: 20, maxRetriesPerMinute: 10 }) {
  const dir = mkdtempSync(join(tmpdir(), 'ah-jobs-'));
  const path = join(dir, 'ah.db');
  await ensureMigrated(path);
  const db = getDb(path);
  const sessions = new Map<string, FakeSession>();
  const sent: Array<{ uid: string; text: string; id: string; from?: unknown }> = [];
  const launched: string[] = [];
  const alerts: string[] = [];
  let next = 0;
  /** What an agent does with a message: it arrives, and it answers (unless told otherwise). */
  let behave: (s: FakeSession, text: string) => void = (s, text) => {
    s.transcript.push({ role: 'user', text, at: Date.now() }, { role: 'assistant', text: `Got: ${text.split('\n')[0]}`, at: Date.now() });
  };
  const deps: SchedulerDeps = {
    launch: async (o) => {
      launched.push(o.uid);
      const s: FakeSession = { uid: o.uid, status: 'idle', queue: [], transcript: [] };
      sessions.set(o.uid, s);
      sent.push({ uid: o.uid, text: o.prompt, id: o.id });
      behave(s, o.prompt);
    },
    send: async (target, text, id, _actor, from) => {
      const s = sessions.get(target)!;
      sent.push({ uid: target, text, id, ...(from !== 'owner' ? { from } : {}) });
      behave(s, text);
      return { outcome: 'delivered', uid: target };
    },
    resolveTarget: async (ref) => (sessions.has(ref) ? ref : null),
    checkLaunch: async (_p, sel) => ({ dangerous: sel.mode === 'yolo' }),
    record: (uid) => (sessions.has(uid) ? ({ id: uid, lifecycle: sessions.get(uid)!.ended ? 'ended' : 'live', endedAt: sessions.get(uid)!.ended ? Math.floor(Date.now() / 1000) : undefined } as never) : undefined),
    freshUid: () => `u${++next}`,
    queueIds: (uid) => sessions.get(uid)?.queue ?? [],
    went: (uid, id) => (sessions.get(uid)?.queue.includes(id) ? 'waits' : sent.some((x) => x.uid === uid && x.id === id) ? 'sent' : 'none'),
    readTranscript: async (uid, from, own) => {
      const s = sessions.get(uid);
      if (!s) return null;
      const found = own && ownIn(s, from, own);
      if (own) return { size: s.transcript.length, user: [], replies: [], own: found && s.moved ? { ...found, moved: true } : found!, ...(s.gone ? { gone: true as const } : {}) };
      const all = s.transcript.slice(Math.min(from, s.transcript.length));
      return { size: s.transcript.length, user: all.filter((e) => e.role === 'user').map((e) => e.text), replies: all.filter((e) => e.role === 'assistant').map((e) => ({ text: e.text, at: e.at })) };
    },
    inputBox: async (uid) => sessions.get(uid)?.box ?? '',
    alert: (p) => alerts.push(p.title),
    changed: () => {},
    limits: () => limits,
  };
  const windows = (): WindowView[] => [...sessions.values()].filter((s) => !s.ended).map((s) => ({ uid: s.uid, status: s.status, activity: 0, ...(s.recovery ? { recovery: s.recovery } : {}) }) as WindowView);
  const sched = new Scheduler(db, deps);
  /** Passes until nothing changes (a run's steps settle over a few passes). */
  const settle = async (s = sched) => {
    for (let i = 0; i < 8; i++) {
      await s.tick(windows());
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  return { db, sched, deps, sessions, sent, launched, alerts, settle, windows, setBehave: (f: typeof behave) => (behave = f) };
}

const launchAction = { kind: 'launch', preset: 'claude', cwd: '/w', prompt: 'Run the nightly report' };

test('scheduler: a session started without its project’s setup, nobody there to answer for it, says so in the run', async () => {
  const b = await bed();
  const { record } = b.deps;
  b.deps.record = (uid) => { const r = record(uid); return r && ({ ...r, meta: { 'ah.setup': { without: 'ask' } } } as never); };
  const job = await b.sched.create({ name: 'Nightly', action: launchAction, trigger: { kind: 'manual' }, createdBy: 'device:Mac' });
  await b.sched.runNow(job.id);
  await b.settle();
  const [run] = (await b.sched.get(job.id)).runs;
  assert.deepEqual([run.state, (run.outcome as { withoutSetup?: string }).withoutSetup], ['succeeded', 'ask']);
});

test('scheduler: a one-time job launches once, finishes when the agent answers, and is done', async () => {
  const b = await bed();
  const job = await b.sched.create({ name: 'Report', action: launchAction, trigger: { kind: 'at', at: Math.floor(Date.now() / 1000) - 1 }, createdBy: 'device:Mac' });
  await b.settle();
  const out = await b.sched.get(job.id);
  assert.equal(out.state, 'done');
  assert.equal(out.runs.length, 1);
  assert.equal(out.runs[0].state, 'succeeded');
  assert.equal(out.runs[0].outcome.reply, 'Got: Run the nightly report');
  assert.ok(out.runs[0].delivery.observedAt && out.runs[0].delivery.finishedAt);
  assert.equal(b.launched.length, 1);
  await b.settle();
  assert.equal(b.launched.length, 1, 'never twice');
});

test('scheduler: a recurring schedule runs per slot, catches up once after downtime, and stops at maxRuns', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-16T06:00:00Z') });
  const b = await bed();
  const job = await b.sched.create({ name: 'Morning', action: launchAction, trigger: { kind: 'cron', expr: '0 9 * * *', tz: 'Asia/Jerusalem' }, policy: { maxRuns: 2 }, createdBy: 'device:Mac' });
  assert.equal(job.nextRunAt, Date.parse('2026-11-16T07:00:00Z') / 1000);
  t.mock.timers.setTime(Date.parse('2026-11-16T07:00:30Z'));
  await b.settle();
  assert.equal((await b.sched.get(job.id)).runs.length, 1);
  // Three days down: the missed mornings run once, not three times.
  t.mock.timers.setTime(Date.parse('2026-11-19T12:00:00Z'));
  await b.settle();
  const out = await b.sched.get(job.id);
  assert.equal(out.runs.length, 2);
  assert.equal(out.nextRunAt, null, 'maxRuns reached');
  assert.equal(out.state, 'done');
  mock.timers.reset();
});

test('scheduler: duplicate triggers and a second worker on the same database never double a run', async () => {
  const b = await bed();
  const job = await b.sched.create({ name: 'Once', action: launchAction, trigger: { kind: 'at', at: Math.floor(Date.now() / 1000) - 1 }, createdBy: 'device:Mac' });
  const other = new Scheduler(b.db, b.deps);
  await Promise.all([b.sched.tick(b.windows()), other.tick(b.windows()), b.sched.tick(b.windows()), other.tick(b.windows())]);
  await b.settle();
  await b.settle(other);
  assert.equal((await b.sched.get(job.id)).runs.length, 1);
  assert.equal(b.launched.length, 1);
});

test('scheduler: dependents run after success, are skipped after failure, and retries are bounded', async () => {
  const b = await bed();
  b.setBehave((s, text) => void s.transcript.push({ role: 'user', text, at: Date.now() }, { role: 'assistant', text: `Got: ${text}`, at: Date.now() }));
  const { launch } = b.deps;
  b.deps.launch = async (o) => {
    if (o.prompt.includes('FAIL')) throw new Error('claude can’t be started');
    return launch(o);
  };
  const impl = await b.sched.create({ name: 'Implement', action: { ...launchAction, prompt: 'Build it' }, trigger: { kind: 'manual' }, createdBy: 'device:Mac' });
  const review = await b.sched.create({ name: 'Review', action: { kind: 'launch', preset: 'claude', cwd: '/w', prompt: 'Review what {{trigger.session}} did' }, trigger: { kind: 'after', job: impl.id, on: 'success' }, createdBy: 'device:Mac' });
  await b.sched.runNow(impl.id);
  await b.settle();
  const r = await b.sched.get(review.id);
  assert.equal(r.runs.length, 1);
  assert.equal(r.runs[0].state, 'succeeded');
  assert.match(b.sent.at(-1)!.text, /^Review what u1 did$/, 'templated with the upstream session, as data');

  const flaky = await b.sched.create({ name: 'Flaky', action: { ...launchAction, prompt: 'FAIL please' }, trigger: { kind: 'manual' }, policy: { retries: 2, backoffSeconds: 0 }, createdBy: 'device:Mac' });
  const after = await b.sched.create({ name: 'After flaky', action: launchAction, trigger: { kind: 'after', job: flaky.id, on: 'success' }, createdBy: 'device:Mac' });
  await b.sched.runNow(flaky.id);
  for (let i = 0; i < 4; i++) await b.settle();
  const f = await b.sched.get(flaky.id);
  assert.deepEqual(f.runs.map((x) => [x.attempt, x.state]).reverse(), [[1, 'failed'], [2, 'failed'], [3, 'failed']], 'one try and two retries, no more');
  assert.equal(f.state, 'scheduled', 'a manual job can be run again');
  const skipped = (await b.sched.get(after.id)).runs;
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].state, 'skipped');
  assert.match(skipped[0].outcome.skippedBecause!, /failed/);
});

test('scheduler: limits hold runs back instead of dropping them; cancel stops what is pending', async () => {
  const b = await bed({ maxConcurrent: 1, maxLaunchesPerHour: 2, maxRetriesPerMinute: 10 });
  b.setBehave((s, text) => s.transcript.push({ role: 'user', text, at: Date.now() })); // takes it, never answers
  const jobs = [];
  for (let i = 0; i < 4; i++) jobs.push(await b.sched.create({ name: `J${i}`, action: { ...launchAction, prompt: `job ${i}` }, trigger: { kind: 'manual' }, createdBy: 'device:Mac' }));
  for (const j of jobs) await b.sched.runNow(j.id);
  await b.settle();
  assert.equal(b.launched.length, 1, 'one at a time');
  await b.sched.cancel(jobs[3].id);
  assert.equal((await b.sched.get(jobs[3].id)).runs[0].state, 'cancelled');
  for (const s of b.sessions.values()) s.transcript.push({ role: 'assistant', text: 'done', at: Date.now() });
  await b.settle();
  assert.equal(b.launched.length, 2, 'the next one, within the hourly launch cap');
  for (const s of b.sessions.values()) s.transcript.push({ role: 'assistant', text: 'done', at: Date.now() });
  await b.settle();
  assert.equal(b.launched.length, 2, 'the cap holds the third back');
  assert.equal((await b.sched.get(jobs[2].id)).runs[0].state, 'eligible', 'held, not dropped');
});

test('scheduler: a run whose session waits for you gives up its place, and has it back once you answer', async () => {
  const b = await bed();
  b.setBehave((s, text) => s.transcript.push({ role: 'user', text, at: Date.now() })); // takes it, never answers
  const start = async (name: string) => (await b.sched.runNow((await b.sched.create({ name, action: { ...launchAction, prompt: name }, trigger: { kind: 'manual' }, createdBy: 'device:Mac' })).id)).id;
  const now = (status: FakeSession['status'], ...uids: string[]) => uids.forEach((uid) => (b.sessions.get(uid)!.status = status));
  for (const name of ['one', 'two', 'three']) await start(name);
  await b.settle();
  const asking = [...b.launched];
  now('busy', ...asking);
  const fourth = await start('four');
  await b.settle();
  assert.equal(b.launched.length, 3, 'three at work, and no more');

  now('waiting', ...asking); // each asks for a yes, and you're away
  await b.settle();
  assert.equal((await b.sched.run(fourth)).state, 'running', 'it holds up nothing');
  assert.equal(b.launched.length, 4);

  now('busy', ...b.launched); // you're back, and said yes to all three
  const fifth = await start('five');
  await b.settle();
  assert.equal((await b.sched.run(fifth)).state, 'eligible', 'four at work: the next waits its turn');
  for (const uid of b.launched.slice(0, 2)) {
    now('idle', uid);
    b.sessions.get(uid)!.transcript.push({ role: 'assistant', text: 'done', at: Date.now() });
  }
  await b.settle();
  assert.equal((await b.sched.run(fifth)).state, 'running');
});

test('scheduler: a job that repeats and asks each time doesn’t pile up sessions while you’re away, and still holds up nobody else', async () => {
  const b = await bed();
  b.setBehave((s, text) => {
    s.transcript.push({ role: 'user', text, at: Date.now() });
    s.status = 'waiting';
  });
  const job = async (name: string) => (await b.sched.create({ name, action: { ...launchAction, prompt: name }, trigger: { kind: 'manual' }, createdBy: 'device:Mac' })).id;
  const watch = await job('watch');
  for (let i = 0; i < 6; i++) {
    await b.sched.runNow(watch);
    await b.settle();
  }
  assert.equal(b.launched.length, 3, 'its own runs that wait count for it');
  const other = await b.sched.runNow(await job('other'));
  await b.settle();
  assert.equal((await b.sched.run(other.id)).state, 'running');

  // One answered: its next run has the place.
  const [first] = b.launched;
  Object.assign(b.sessions.get(first)!, { status: 'idle' });
  b.sessions.get(first)!.transcript.push({ role: 'assistant', text: 'done', at: Date.now() });
  await b.settle();
  assert.equal(b.launched.length, 5);
});

/** One run at work, holding the only place, and `waiting` more behind it, oldest first (at 100, 101, …). */
async function fullBed(waiting: number) {
  const b = await bed({ maxConcurrent: 1, maxLaunchesPerHour: 100, maxRetriesPerMinute: 10 });
  b.setBehave((s, text) => s.transcript.push({ role: 'user', text, at: Date.now() })); // takes it, never answers
  const order = async (id: string, at: number) => void (await b.db.jobRun.update({ where: { id }, data: { scheduledFor: at } }));
  const run = async (name: string, action: Record<string, unknown>) => b.sched.runNow((await b.sched.create({ name, action, trigger: { kind: 'manual' }, createdBy: 'device:Mac' })).id);
  await run('At work', { ...launchAction, prompt: 'at work' });
  await b.settle();
  const held: string[] = [];
  for (let i = 0; i < waiting; i++) {
    const r = await run(`Held ${i}`, { ...launchAction, prompt: `held ${i}` });
    await order(r.id, 100 + i);
    held.push(r.id);
  }
  const stateOf = async (id: string) => (await b.sched.run(id)).state;
  return { ...b, order, run, held, stateOf };
}

/** The same run `n` times over, all of one second. */
async function copies(b: Awaited<ReturnType<typeof bed>>, id: string, n: number, attempt: number) {
  const run = await b.db.jobRun.update({ where: { id }, data: { scheduledFor: 100, attempt } });
  await b.db.jobRun.createMany({ data: Array.from({ length: n - 1 }, (_, i) => ({ ...run, id: `${id}-${i}`, seq: 1000 + i, idempotencyKey: `${id}-${i}` })) });
}

for (const why of ['its own sessions wait for you', 'it is paused', 'its agent is at its limit', 'another holds its key', 'too many tries again in a minute'] as const)
  test(`scheduler: however many runs of a job can't start (${why}), the next job's does`, async () => {
    const b = await bed({ maxConcurrent: 3, maxLaunchesPerHour: 20, maxRetriesPerMinute: 0 });
    b.setBehave((s, text) => {
      s.transcript.push({ role: 'user', text, at: Date.now() });
      s.status = 'waiting';
    });
    b.deps.capacity = async (agent) => (why === 'its agent is at its limit' && agent === 'claude' ? { until: 4_000_000_000, why: 'weekly limit' } : null);
    const policy = why === 'another holds its key' ? { concurrencyKey: 'repo' } : {};
    const job = async (name: string, preset: string, policy = {}) => (await b.sched.create({ name, action: { ...launchAction, preset, prompt: name }, trigger: { kind: 'manual' }, policy, createdBy: 'device:Mac' })).id;
    if (why === 'another holds its key') {
      await b.sched.runNow(await job('holder', 'claude', policy));
      await b.settle();
    }
    const many = await job('many', 'claude', policy);
    for (let i = 0; i < 3 && why === 'its own sessions wait for you'; i++) {
      await b.sched.runNow(many);
      await b.settle();
    }
    await copies(b, (await b.sched.runNow(many)).id, 120, why === 'too many tries again in a minute' ? 2 : 1);
    if (why === 'it is paused') await b.sched.pause(many);
    const before = b.launched.length;
    const next = await b.sched.runNow(await job('next', 'codex'));
    await b.settle();
    assert.equal((await b.sched.run(next.id)).state, 'running');
    assert.equal(b.launched.length, before + 1, 'and only that one');
  });

/** What's said of a pass that failed, while `run` goes. */
async function complaints(run: () => Promise<unknown>): Promise<string[]> {
  const said: string[] = [];
  const real = console.error;
  console.error = (...a: unknown[]) => void said.push(a.map(String).join(' '));
  try {
    await run();
  } finally {
    console.error = real;
  }
  return said;
}

// A question to the database takes a thousand or so values, and one that names them all fails for good.
for (const [what, jobs, tried] of [['2,000 jobs wait, a run each', 2000, false], ['2,000 runs of one second were tried before', 1, true]] as const)
  test(`scheduler: ${what}: a message that takes no place goes, and what finishes makes room for the oldest`, async () => {
    const b = await fullBed(1);
    const held = await b.db.jobRun.findUniqueOrThrow({ where: { id: b.held[0] } });
    const job = await b.db.job.findUniqueOrThrow({ where: { id: held.jobId } });
    const some = Array.from({ length: 2000 }, (_, i) => i);
    if (jobs > 1) await b.db.job.createMany({ data: some.map((i) => ({ ...job, id: `j${i}` })) });
    await b.db.jobRun.createMany({ data: some.map((i) => ({ ...held, id: `r${i}`, jobId: jobs > 1 ? `j${i}` : job.id, seq: 1000 + i, idempotencyKey: `r${i}`, scheduledFor: 100, ...(tried ? { deliveryJson: '{"dispatchingAt":1}' } : {}) })) });
    b.sessions.set('w1', { uid: 'w1', status: 'idle', queue: [], transcript: [] });
    const told = await b.sched.runNow((await b.sched.create({ name: 'Tell', action: { kind: 'send', target: 'w1', text: 'last in line' }, trigger: { kind: 'manual' }, policy: { until: 'delivered' }, createdBy: 'device:Mac' })).id);
    const said = await complaints(async () => {
      await b.settle();
      assert.deepEqual(b.sent.filter((x) => x.uid === 'w1').map((x) => x.text), ['last in line']);
      assert.equal(await b.stateOf(told.id), 'succeeded');
      assert.equal(b.launched.length, 1, 'the limit still holds the others');
      const [first] = b.sessions.values();
      first.transcript.push({ role: 'assistant', text: 'done', at: Date.now() });
      await b.settle();
      assert.deepEqual([await b.db.jobRun.count({ where: { state: 'succeeded', sessionUid: first.uid } }), b.launched.length], [1, 2]);
      const at = await b.db.jobRun.findMany({ where: { state: 'running' } });
      assert.deepEqual(at.map((r) => r.id), [held.id], 'of one second, the one that came first');
    });
    assert.deepEqual(said, []);
  });

test('scheduler: a job paused, changed or cancelled while a pass looks up its agent’s limit starts nothing of what it was', async () => {
  const b = await bed({ maxConcurrent: 9, maxLaunchesPerHour: 20, maxRetriesPerMinute: 10 });
  const made = new Map<string, { job: string; run: string }>();
  for (const name of ['first', 'paused', 'changed', 'cancelled', 'last']) {
    const job = (await b.sched.create({ name, action: { ...launchAction, prompt: name }, trigger: { kind: 'manual' }, createdBy: 'device:Mac' })).id;
    made.set(name, { job, run: (await b.sched.runNow(job)).id });
  }
  let answer!: (none: null) => void;
  const answered = new Promise<null>((go) => (answer = go));
  let pass!: Promise<void>;
  await new Promise<void>((asked) => {
    b.deps.capacity = () => (asked(), answered);
    pass = b.sched.tick(b.windows());
  });
  await b.sched.pause(made.get('paused')!.job);
  await b.sched.update(made.get('changed')!.job, { by: 'device:Mac', action: { ...launchAction, prompt: 'changed since' } });
  await b.sched.cancel(made.get('cancelled')!.job);
  answer(null);
  await pass;
  await b.settle();
  assert.deepEqual(b.sent.map((x) => x.text), ['first', 'last', 'changed since'], 'the changed one says what it says now');
  assert.equal((await b.sched.run(made.get('paused')!.run)).state, 'eligible');
  await b.sched.resume(made.get('paused')!.job);
  await b.settle();
  assert.equal(b.sent.at(-1)!.text, 'paused', 'and it goes once it’s resumed');
});

test('scheduler: starts that fail hold up nothing else, and are said once', async () => {
  const b = await bed({ maxConcurrent: 1, maxLaunchesPerHour: 20, maxRetriesPerMinute: 10 });
  const tell = async (target: string) => {
    b.sessions.set(target, { uid: target, status: 'idle', queue: [], transcript: [] });
    return (await b.sched.runNow((await b.sched.create({ name: target, action: { kind: 'send', target, text: `to ${target}` }, trigger: { kind: 'manual' }, policy: { until: 'delivered' }, createdBy: 'device:Mac' })).id)).id;
  };
  b.setBehave((s, text) => void s.transcript.push({ role: 'user', text, at: Date.now() }));
  const work = await b.sched.runNow((await b.sched.create({ name: 'work', action: launchAction, trigger: { kind: 'manual' }, createdBy: 'device:Mac' })).id);
  await b.settle();
  const state = async (id: string) => (await b.sched.run(id)).state;

  // One that can't even be looked at.
  b.deps.harnessOf = (uid) => { if (uid === 'broken') throw new Error('no such agent'); return null; };
  const broken = await tell('broken');
  const behind = await tell('behind');
  const said = await complaints(b.settle);
  assert.deepEqual([await state(broken), await state(behind)], ['eligible', 'succeeded']);
  assert.equal(said.length, 1, said.join('\n'));
  assert.match(said[0], /no such agent/);

  // None of them can.
  await b.db.$executeRawUnsafe(`CREATE TRIGGER full BEFORE UPDATE ON JobRun WHEN NEW.state = 'running' AND OLD.state = 'eligible' BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
  b.deps.harnessOf = () => null;
  const more = await complaints(async () => {
    [...b.sessions.values()][0].transcript.push({ role: 'assistant', text: 'All done', at: Date.now() });
    await b.settle();
  });
  assert.equal(await state(work.id), 'succeeded', 'what finished is seen');
  assert.equal(more.length, 1, more.join('\n'));
  await b.db.$executeRawUnsafe('DROP TRIGGER full');
  assert.deepEqual(await complaints(b.settle), []);
  assert.equal(await state(broken), 'succeeded', 'and it goes once it can');
});

const question = { kind: 'decide', title: 'Ship it?', then: { kind: 'launch', preset: 'claude', cwd: '/w', prompt: 'ship it' } };

for (const waiting of [1, 60])
  test(`scheduler: a question reaches you at once with ${waiting} ordinary run${waiting > 1 ? 's' : ''} waiting ahead of it`, async () => {
    const b = await fullBed(waiting);
    const asked = await b.run('Question', question);
    await b.order(asked.id, 1000);
    await b.settle();
    assert.equal(await b.stateOf(asked.id), 'waiting', 'it is yours to answer');
    assert.equal(b.alerts.length, 1);
    assert.equal(b.launched.length, 1, 'the limit still holds the others');

    // The others go on as they did, one at a time.
    for (const s of b.sessions.values()) s.transcript.push({ role: 'assistant', text: 'done', at: Date.now() });
    await b.settle();
    assert.deepEqual(b.sent.map((x) => x.text), ['at work', 'held 0'], 'oldest first');
  });

test('scheduler: your answer goes back to the session that asked, whatever waits ahead of it', async () => {
  const b = await fullBed(60);
  b.sessions.set('w1', { uid: 'w1', status: 'idle', queue: [], transcript: [] });
  const { run } = await b.sched.ask({ question: 'Which database?', options: ['Postgres', 'SQLite'], createdBy: 'session:w1' });
  await b.sched.decide(run.id, { choice: 'SQLite' });
  await b.settle();
  assert.deepEqual(b.sent.filter((x) => x.uid === 'w1').map((x) => x.text.includes('SQLite')), [true]);
  assert.equal(b.launched.length, 1, 'the limit still holds the others');
});

test('scheduler: a decision waits for you; approving runs its follow-up, declining stops', async () => {
  const b = await bed();
  b.sessions.set('impl', { uid: 'impl', status: 'idle', queue: [], transcript: [] });
  const ask = await b.sched.create({ name: 'Findings', action: { kind: 'decide', title: 'Send the review to the implementer?', body: 'Reviewer said: X is wrong', then: { kind: 'send', target: 'impl', text: 'Address these: X is wrong' } }, trigger: { kind: 'manual' }, createdBy: 'device:Mac' });
  const run = await b.sched.runNow(ask.id);
  await b.settle();
  assert.equal((await b.sched.run(run.id)).state, 'waiting');
  assert.equal((await b.sched.get(ask.id)).state, 'waiting');
  assert.equal(b.sched.state().waiting[0].title, 'Send the review to the implementer?');
  assert.ok(b.alerts.some((a) => a.startsWith('Decide:')), 'your devices are told');
  await b.sched.decide(run.id, { approve: true });
  await b.settle();
  assert.equal((await b.sched.run(run.id)).state, 'succeeded');
  assert.equal(b.sent.at(-1)!.text, 'Address these: X is wrong');
  const no = await b.sched.runNow(ask.id);
  await b.settle();
  await b.sched.decide(no.id, { approve: false, note: 'not now' });
  assert.equal((await b.sched.run(no.id)).state, 'cancelled');
  assert.equal(b.sent.filter((x) => x.uid === 'impl').length, 1, 'declined: nothing sent');
  await assert.rejects(b.sched.create({ name: 'x', action: { ...launchAction, mode: 'yolo' }, trigger: { kind: 'manual' }, createdBy: 'device:Mac' }), /allowDangerous/);
});

test('scheduler: a question is answered once, with one of its options or in words, and its follow-up quotes the answer', async () => {
  const b = await bed();
  b.sessions.set('impl', { uid: 'impl', status: 'idle', queue: [], transcript: [] });
  const put = async (action: object) => {
    const job = await b.sched.create({ name: 'Ask', action: { kind: 'decide', title: 'Which database?', then: { kind: 'send', target: 'impl', text: 'Use: {{answer}}' }, ...action }, trigger: { kind: 'manual' }, createdBy: 'device:Mac' });
    const run = await b.sched.runNow(job.id);
    await b.settle();
    return run.id;
  };
  const one = await put({ options: ['Postgres', 'SQLite'] });
  assert.deepEqual(b.sched.state().waiting.map((w) => [w.options, w.freeText]), [[['Postgres', 'SQLite'], undefined]]);
  // An app from before options says only go ahead, which is no answer; neither is what wasn't offered.
  await assert.rejects(b.sched.decide(one, { approve: true }), { code: 'choice_required' });
  await assert.rejects(b.sched.decide(one, { choice: 'Oracle' }), { code: 'unknown_choice' });
  await assert.rejects(b.sched.decide(one, { text: 'whatever you like' }), { code: 'choice_required' });
  await assert.rejects(b.sched.decide(one, {}), { code: 'invalid_decision' });
  assert.equal((await b.sched.run(one)).state, 'waiting', 'still yours to answer');
  // Two devices at once: one answer, told once.
  const both = await Promise.allSettled([b.sched.decide(one, { choice: 'Postgres', note: 'v16 {{trigger.reply}}' }), b.sched.decide(one, { choice: 'SQLite' })]);
  assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal((both.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason.code, 'not_waiting');
  await b.settle();
  const out = await b.sched.run(one);
  assert.deepEqual([out.state, out.outcome.decision], ['succeeded', 'answered']);
  assert.equal(b.sent.length, 1);
  assert.equal(b.sent[0].text, out.outcome.choice === 'Postgres' ? 'Use: Postgres\nv16 {{trigger.reply}}' : 'Use: SQLite', 'the answer is data: nothing in it is filled in');

  const two = await put({ freeText: true });
  await b.sched.decide(two, { text: '  the one we have  ' });
  await b.settle();
  assert.equal(b.sent.at(-1)!.text, 'Use: the one we have');
  // Go or stop still takes only that.
  const plain = await put({ then: undefined });
  await assert.rejects(b.sched.decide(plain, { choice: 'Postgres' }), { code: 'invalid_decision' });
  for (const options of [['one'], ['a', 'b', 'c', 'd', 'e'], ['a', 'A'], ['a', ''], ['a', 'x'.repeat(61)], ['a', 'b\nc'], 'ab']) await assert.rejects(put({ options }), { code: 'invalid_action' }, JSON.stringify(options));
});

test('scheduler: a decision expires only when it says so, and its follow-up has its own time from your answer', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-21T00:00:00Z') });
  const b = await bed();
  b.sessions.set('impl', { uid: 'impl', status: 'busy', queue: [], transcript: [] });
  const put = async (action: object) => {
    const job = await b.sched.create({ name: 'Ask', action: { kind: 'decide', title: 'Ship it?', then: { kind: 'send', target: 'impl', text: 'go' }, ...action }, trigger: { kind: 'manual' }, createdBy: 'device:Mac' });
    const run = await b.sched.runNow(job.id);
    await b.settle();
    return run.id;
  };
  const short = await put({ expiresSeconds: 3600 });
  const long = await put({});
  assert.deepEqual(b.sched.state().waiting.map((w) => w.expiresAt).filter(Boolean), [Date.parse('2026-12-21T01:00:00Z') / 1000]);
  t.mock.timers.setTime(Date.parse('2026-12-21T09:00:00Z'));
  // Answered late, before a pass noticed: it had expired all the same.
  await assert.rejects(b.sched.decide(short, { approve: true }), { code: 'not_waiting' });
  assert.deepEqual([(await b.sched.run(short)).state, (await b.sched.run(short)).outcome.decision], ['cancelled', 'expired']);
  const swept = await put({ expiresSeconds: 60 });
  t.mock.timers.setTime(Date.parse('2026-12-21T09:05:00Z'));
  await b.settle();
  assert.equal((await b.sched.run(swept)).outcome.decision, 'expired', 'a pass ends it');
  // Nine hours asleep isn't the follow-up's six gone.
  await b.sched.decide(long, { approve: true });
  await b.settle();
  assert.equal((await b.sched.run(long)).state, 'running', 'still at work on it');
  b.sessions.get('impl')!.status = 'idle';
  await b.settle();
  assert.equal((await b.sched.run(long)).state, 'succeeded');
  assert.deepEqual(b.sent.map((s) => s.text), ['go'], 'nothing for the ones that expired');
});

test('scheduler: a session’s question is told back to it once, and never into a prompt it has up', async () => {
  const b = await bed({ maxConcurrent: 0, maxLaunchesPerHour: 0, maxRetriesPerMinute: 0 });
  const s: FakeSession = { uid: 'w1', status: 'busy', queue: [], transcript: [] };
  b.sessions.set('w1', s);
  b.setBehave(() => {});
  const heard: string[] = [];
  b.deps.asked = (uid, q) => heard.push(`${uid}: ${q.title}`);
  const ask = { question: 'Which {{answer}} database?', context: 'I lean to {{trigger.reply}}', options: ['Postgres', 'SQLite'], createdBy: 'session:w1' };
  const { run, existed } = await b.sched.ask(ask);
  assert.deepEqual([run.state, existed], ['waiting', false]);
  const [shown] = b.sched.state().waiting;
  assert.deepEqual([shown.runId, shown.title, shown.body, shown.options, shown.freeText, shown.from?.uid], [run.id, ask.question, ask.context, ask.options, true, 'w1'], 'yours at once, word for word');
  assert.deepEqual([b.alerts.length, heard], [1, ['w1: Which {{answer}} database?']]);
  b.deps.titleOf = () => 'Storage layer';
  await b.settle();
  assert.equal(b.sched.state().waiting[0].from?.title, 'Storage layer', 'called what the lists call it');
  // Asked again (a retry, a compacted agent): the same one.
  assert.deepEqual(await b.sched.ask(ask).then((r) => [r.run.id, r.existed]), [run.id, true]);
  assert.equal(b.alerts.length, 1);

  // Your answer waits for its prompt to go; it isn't the prompt's.
  s.status = 'waiting';
  await b.sched.decide(run.id, { choice: 'SQLite', note: 'one file' }, true);
  await assert.rejects(b.sched.decide(run.id, { text: 'no, Postgres' }), { code: 'not_waiting' });
  await b.settle();
  assert.deepEqual([b.sent.length, b.sched.state().waiting.length], [0, 0]);
  // Until it has it, the state says what you answered, as its conversation will.
  assert.deepEqual(b.sched.state().over.map(({ at: _, ...o }) => o), [{ runId: run.id, uid: 'w1', text: 'SQLite\n\nNote: one file', from: { kind: 'answer', question: 'Which {{answer}} database?', run: run.id, session: 'w1', title: 'Agent House', by: 'ah' } }]);
  // …nor is it when the prompt came up as it was being said.
  s.status = 'busy';
  const send = b.deps.send;
  let refused = 0;
  b.deps.send = async () => { refused++; throw Object.assign(new Error('a session cannot answer its own waiting prompt'), { status: 403, code: 'self_control_denied' }); };
  await b.db.jobRun.update({ where: { id: run.id }, data: { scheduledFor: 0 } });
  await b.settle();
  assert.deepEqual([refused, (await b.sched.run(run.id)).state], [1, 'eligible']);
  b.deps.send = send;
  await b.db.jobRun.update({ where: { id: run.id }, data: { scheduledFor: 0 } });
  await b.settle();
  assert.deepEqual(b.sent, [{ uid: 'w1', id: run.id, text: 'SQLite\n\nNote: one file', from: { kind: 'answer', question: 'Which {{answer}} database?', run: run.id, session: 'w1', title: 'Agent House', by: 'ah' } }], 'even with nothing else allowed to run');
  const out = await b.sched.run(run.id);
  assert.deepEqual([out.state, out.outcome.answer], ['succeeded', 'SQLite'], 'told is done, though the session is still at work');
  assert.deepEqual(b.sched.state().over.map((o) => o.runId), [run.id], 'it may still be in its queue: the feed says when it isn’t');
  assert.deepEqual([(await b.sched.get(run.jobId)).state, (await b.sched.list()).length], ['done', 0], 'and it isn’t left among the jobs');
});

test('scheduler: a question nobody answers, one you close, one taken back, and one whose session ended', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-21T00:00:00Z') });
  const b = await bed();
  for (const uid of ['w1', 'w2']) b.sessions.set(uid, { uid, status: 'idle', queue: [], transcript: [] });
  const over = new Set<string>();
  b.deps.over = (uid) => over.has(uid);
  const ask = async (uid: string, question: string, expiresSeconds?: number) => (await b.sched.ask({ question, expiresSeconds, createdBy: `session:${uid}` })).run.id;
  const late = await ask('w1', 'Late?', 600);
  const closed = await ask('w1', 'Closed?');
  await b.sched.decide(closed, { approve: false });
  await b.settle();
  t.mock.timers.setTime(Date.parse('2026-12-21T00:10:00Z'));
  await b.settle();
  assert.deepEqual(b.sent.map((x) => x.text.split('.')[0]), ['Your question "Closed?" was closed without an answer', 'Your question "Late?" got no answer in the time you gave it']);
  const ofAh = { kind: 'event', session: 'w1', title: 'Agent House', by: 'ah' };
  assert.deepEqual(b.sent.map((x) => x.from), [{ ...ofAh, event: 'closed', question: 'Closed?', run: closed }, { ...ofAh, event: 'expired', question: 'Late?', run: late }], 'ah’s word, not an answer of yours');
  const back = await ask('w1', 'Back?');
  assert.equal((await b.sched.withdraw(back)).state, 'cancelled');
  await assert.rejects(b.sched.withdraw(back), { code: 'not_waiting' });
  await assert.rejects(b.sched.decide(back, { text: 'x' }), { code: 'not_waiting' });
  const orphan = await ask('w2', 'Orphan?', 600);
  over.add('w2');
  await b.settle();
  assert.deepEqual([(await b.sched.run(orphan)).state, (await b.sched.run(orphan)).outcome.skippedBecause], ['cancelled', 'the session that asked has ended']);
  assert.deepEqual([b.sent.length, b.sched.state().waiting.length], [2, 0], 'nobody is told of either');
  const gone = (uid: string, run: string, question: string) => ({ runId: run, uid, at: Date.parse('2026-12-21T00:10:00Z') / 1000, text: 'It was taken back before you answered.', from: { ...ofAh, session: uid, event: 'withdrawn', question, run } });
  assert.deepEqual(b.sched.state().over.filter((o) => o.from.event === 'withdrawn').toSorted((x, y) => x.uid.localeCompare(y.uid)), [gone('w1', back, 'Back?'), gone('w2', orphan, 'Orphan?')], 'their conversations on your devices say it');
  t.mock.timers.setTime(Date.parse('2026-12-22T00:10:01Z'));
  await b.settle();
  assert.deepEqual(b.sched.state().over, [], 'for a day');
  // As many as anyone could answer, and a relaunched session still hears its own.
  for (let i = 0; i < 10; i++) await ask('w1', `Q${i}?`);
  await assert.rejects(ask('w1', 'One more?'), { code: 'too_many_questions' });
  const q0 = b.sched.state().waiting.find((w) => w.title === 'Q0?')!.runId;
  b.sessions.set('w9', { uid: 'w9', status: 'idle', queue: [], transcript: [] });
  await b.sched.rekey('w1', 'w9');
  await b.sched.decide(q0, { text: 'yes' });
  // ah stopped with the answer given and nothing said yet: the next one says it.
  await b.db.jobRun.update({ where: { id: q0 }, data: { state: 'running', owner: 'gone' } });
  await b.settle(new Scheduler(b.db, b.deps));
  assert.deepEqual([b.sent.at(-1)!.uid, b.sent.at(-1)!.id], ['w9', q0]);
});

test('scheduler: an answer is never typed into a shell, which would run it', async () => {
  const b = await bed();
  b.sessions.set('sh', { uid: 'sh', status: 'idle', queue: [], transcript: [] });
  b.deps.record = () => ({ id: 'sh', lifecycle: 'live', harness: 'shell' }) as never;
  await assert.rejects(b.sched.ask({ question: 'Which?', createdBy: 'session:sh' }), { code: 'not_an_agent' });
  const job = await b.sched.create({ name: 'Q', action: { kind: 'decide', title: 'Which?', freeText: true }, trigger: { kind: 'manual' }, createdBy: 'session:sh' });
  const run = await b.sched.runNow(job.id);
  await b.settle();
  await b.sched.decide(run.id, { text: 'rm -rf .' });
  await b.settle();
  assert.deepEqual([(await b.sched.run(run.id)).state, b.sent.length], ['succeeded', 0]);
});

test('scheduler: a muted session’s question or decision is in the Inbox at once, and held from your devices', async () => {
  const b = await bed();
  b.sessions.set('w1', { uid: 'w1', status: 'idle', queue: [], transcript: [] });
  b.deps.muted = (uid) => uid === 'w1';
  const { run } = await b.sched.ask({ question: 'Which?', createdBy: 'session:w1' });
  const job = await b.sched.create({ name: 'Plain', action: { kind: 'decide', title: 'Ship?' }, trigger: { kind: 'manual' }, createdBy: 'session:w1' });
  await b.sched.runNow(job.id);
  await b.sched.ask({ question: 'Yours?', createdBy: 'device:Mac' });
  // From a call that named no session, with no one signed in: it says so.
  await b.sched.ask({ question: 'Whose?', createdBy: 'local' });
  await b.settle();
  assert.deepEqual([b.sched.state().waiting.length, b.alerts], [4, ['Decide: Yours?', 'Sender unknown: Whose?']]);
  assert.deepEqual(b.sched.state().waiting.map((w) => w.unknown), [undefined, undefined, undefined, true]);
  // Kept across a restart; answered while held, there's nothing left to say.
  const later = new Scheduler(b.db, b.deps);
  const held = await later.heldAlerts();
  assert.deepEqual(held.map((h) => [h.uid, h.what]), [['w1', 'question'], ['w1', 'question']]);
  await later.decide(run.id, { text: 'that one' });
  const [asked, plain] = held[0].alert.title.includes('Which') ? held : [held[1], held[0]];
  assert.deepEqual([await asked.told(), await plain.told()], [false, true]);
  assert.equal((await later.heldAlerts()).length, 0);
});

test('scheduler: questions asked at once: the same one is one, and the limit counts them all', async () => {
  const b = await bed();
  b.sessions.set('w1', { uid: 'w1', status: 'busy', queue: [], transcript: [] });
  const ask = (question: string) => b.sched.ask({ question, createdBy: 'session:w1' });
  const both = await Promise.all([ask('Which?'), ask('Which?')]);
  assert.deepEqual([both[0].run.id === both[1].run.id, both.map((x) => x.existed), b.alerts.length], [true, [false, true], 1]);
  const more = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => ask(`Q${i}?`)));
  assert.equal(more.filter((r) => r.status === 'fulfilled').length, 9);
  assert.ok(more.every((r) => r.status === 'fulfilled' || r.reason.code === 'too_many_questions'));
  assert.equal(b.sched.state().waiting.length, 10);
});

test('scheduler: a muted session’s question is held from the moment it exists: a crash right after loses no alert', async () => {
  const b = await bed();
  b.sessions.set('w1', { uid: 'w1', status: 'busy', queue: [], transcript: [] });
  b.deps.muted = () => true;
  await b.db.$executeRawUnsafe("CREATE TRIGGER crash BEFORE UPDATE ON JobRun BEGIN SELECT RAISE(ABORT, 'stopped'); END");
  await b.sched.ask({ question: 'Which?', createdBy: 'session:w1' }).catch(() => {});
  await b.db.$executeRawUnsafe('DROP TRIGGER crash');
  assert.equal((await new Scheduler(b.db, b.deps).heldAlerts()).length, 1);
});

test('scheduler: an answer whose machine went quiet, and whose session has a prompt up by then, still waits for it', async () => {
  const b = await bed();
  b.sessions.set('w1', { uid: 'w1', status: 'busy', queue: [], transcript: [] });
  b.deps.away = () => true;
  const ids: string[] = [];
  let say: string | null = 'host_lost';
  const send = b.deps.send;
  b.deps.send = async (uid, text, id, ...rest) => {
    ids.push(id);
    if (say) throw Object.assign(new Error(say), { status: say === 'host_lost' ? 504 : 403, code: say });
    return send(uid, text, id, ...rest);
  };
  const { run } = await b.sched.ask({ question: 'Which?', createdBy: 'session:w1' });
  await b.sched.decide(run.id, { text: 'that one' });
  await b.settle();
  assert.deepEqual([(await b.sched.run(run.id)).state, ids.length], ['running', 1], 'it may have been told: asked about, not told anew');
  say = 'self_control_denied';
  const kept = (await b.db.jobRun.findUniqueOrThrow({ where: { id: run.id } })).deliveryJson;
  await b.db.jobRun.update({ where: { id: run.id }, data: { deliveryJson: JSON.stringify({ ...JSON.parse(kept), unsureAt: 0 }) } });
  await b.settle();
  assert.deepEqual([(await b.sched.run(run.id)).state, ids.length], ['eligible', 2]);
  say = null;
  await b.db.jobRun.update({ where: { id: run.id }, data: { scheduledFor: 0 } });
  await b.settle();
  assert.equal((await b.sched.run(run.id)).state, 'succeeded');
  assert.deepEqual([ids, b.sent.length], [[run.id, run.id, run.id], 1], 'the same message each time');
});

test('scheduler: after a crash the evidence decides: relaunch what never started, keep watching what arrived, ask about the rest', async () => {
  const b = await bed();
  const mk = async (name: string, action: object) => b.sched.create({ name, action, trigger: { kind: 'manual' }, createdBy: 'device:Mac' });
  b.sessions.set('x', { uid: 'x', status: 'busy', queue: [], transcript: [] });
  b.sessions.set('y', { uid: 'y', status: 'idle', queue: [], transcript: [] });
  // Four runs a dead process held, at different points.
  const never = await mk('never launched', launchAction);
  const queued = await mk('queued', { kind: 'send', target: 'x', text: 'queued text' });
  const lost = await mk('maybe typed', { kind: 'send', target: 'y', text: 'lost text' });
  const fresh = await mk('not started', launchAction);
  const hold = async (job: string, data: Record<string, unknown>) => {
    const r = await b.sched.runNow(job);
    await b.db.jobRun.update({ where: { id: r.id }, data: { state: 'running', owner: 'dead', ...data } });
    return r.id;
  };
  const r1 = await hold(never.id, { sessionUid: 'u77', deliveryJson: JSON.stringify({ dispatchingAt: 1, mark: 0 }) });
  const r2 = await hold(queued.id, { sessionUid: 'x', deliveryJson: JSON.stringify({ dispatchingAt: 1, mark: 0, text: 'queued text' }) });
  b.sessions.get('x')!.queue.push(r2);
  const r3 = await hold(lost.id, { sessionUid: 'y', deliveryJson: JSON.stringify({ dispatchingAt: 1, mark: 0, text: 'lost text' }) });
  const r4 = await hold(fresh.id, {});
  const restarted = new Scheduler(b.db, b.deps);
  const out = await restarted.reconcile(b.windows());
  assert.deepEqual(out, { resumed: 1, requeued: 2, uncertain: 1 });
  assert.equal((await restarted.run(r1)).state, 'eligible', 'its session never existed: launch it');
  assert.equal((await restarted.run(r2)).state, 'running', 'in the queue: on its way');
  assert.equal((await restarted.run(r3)).state, 'uncertain', 'maybe typed: never re-sent on a guess');
  assert.equal((await restarted.run(r4)).state, 'eligible');
  assert.equal(b.sent.length, 0, 'reconciling sent nothing');
  await restarted.resolveUncertain(r3, { resend: true });
  for (let i = 0; i < 8; i++) await restarted.tick(b.windows());
  assert.equal(b.sent.filter((s) => s.text === 'lost text').length, 1, 'sent again once, at your word');
});

test('scheduler: work for an agent at a stated limit waits for the reset (no other provider), then goes', async () => {
  const b = await bed();
  let until: number | null = Math.floor(Date.now() / 1000) + 3600;
  b.deps.capacity = async (h) => (h === 'claude' && until ? { until, why: 'session limit' } : null);
  const job = await b.sched.create({ name: 'Held', action: launchAction, trigger: { kind: 'manual' }, createdBy: 'device:Mac' });
  const run = await b.sched.runNow(job.id);
  await b.settle();
  assert.equal(b.launched.length, 0, 'not launched into a known limit');
  const held = await b.sched.run(run.id);
  assert.equal(held.state, 'eligible');
  assert.match(held.error!, /waiting for claude's limit to reset/);
  until = null;
  await b.settle();
  assert.equal(b.launched.length, 1, 'goes once the limit is gone');
  assert.equal((await b.sched.run(run.id)).error, null);
});

test('scheduler: every interval heartbeats fire periodically, catch up once, skip when busy or ended', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-16T06:00:00Z') });
  const b = await bed();
  b.sessions.set('cos', { uid: 'cos', status: 'idle', queue: [], transcript: [] });
  await assert.rejects(() => b.sched.create({ name: 'Too fast', action: { kind: 'send', target: 'cos', text: 'ping' }, trigger: { kind: 'every', seconds: 5 }, createdBy: 'device:Mac' }), /between 10/);
  const job = await b.sched.create({
    name: 'Heartbeat',
    action: { kind: 'send', target: 'cos', text: 'Heartbeat check' },
    trigger: { kind: 'every', seconds: 60 },
    policy: { skipIfBusy: true, ifLive: true, maxRuns: 4 },
    createdBy: 'device:Mac',
  });
  assert.equal(job.nextRunAt, Date.parse('2026-11-16T06:01:00Z') / 1000);

  // First beat while idle: sends.
  t.mock.timers.setTime(Date.parse('2026-11-16T06:01:05Z'));
  await b.settle();
  assert.equal(b.sent.length, 1);

  // Second beat while busy: skipped cleanly, job stays scheduled.
  b.sessions.get('cos')!.status = 'busy';
  t.mock.timers.setTime(Date.parse('2026-11-16T06:02:10Z'));
  await b.settle();
  assert.equal(b.sent.length, 1, 'skipped while busy');
  assert.equal((await b.sched.get(job.id)).runs[0].state, 'skipped');
  assert.equal((await b.sched.get(job.id)).state, 'scheduled');

  // Third beat while ended: skipped cleanly, never resurrects.
  b.sessions.get('cos')!.ended = true;
  t.mock.timers.setTime(Date.parse('2026-11-16T06:10:00Z'));
  await b.settle();
  assert.equal(b.sent.length, 1, 'skipped while ended (and missed beats coalesce to one)');
  assert.equal((await b.sched.get(job.id)).runs[0].outcome.skippedBecause, 'target session is not running');

  // Fourth beat back idle: hits maxRuns and marks job done.
  b.sessions.get('cos')!.ended = false;
  b.sessions.get('cos')!.status = 'idle';
  t.mock.timers.setTime(Date.parse('2026-11-16T06:11:05Z'));
  await b.settle();
  assert.equal(b.sent.length, 2);
  assert.equal((await b.sched.get(job.id)).state, 'done');
  mock.timers.reset();
});

test('scheduler: fleet session trigger watches any waiting session, excludes target, fills templates and repeats', async () => {
  const b = await bed();
  b.sessions.set('cos', { uid: 'cos', status: 'idle', queue: [], transcript: [] });
  b.sessions.set('w1', { uid: 'w1', status: 'idle', queue: [], transcript: [] });
  let w1Ask: WindowView['ask'] = null;
  let w1AskId: string | null = null;
  const customWindows = (): WindowView[] =>
    [...b.sessions.values()]
      .filter((s) => !s.ended)
      .map((s) => ({
        uid: s.uid,
        title: s.uid === 'w1' ? 'Worker One' : 'Chief',
        name: s.uid,
        agent: s.uid === 'w1' ? 'codex' : 'claude',
        status: s.status,
        activity: 0,
        ask: s.uid === 'w1' ? w1Ask : null,
        askId: s.uid === 'w1' ? w1AskId : null,
        answerable: s.uid === 'w1' && !!w1Ask,
      }) as WindowView);

  const settleCustom = async () => {
    for (let i = 0; i < 6; i++) {
      await b.sched.tick(customWindows());
      await new Promise((r) => setTimeout(r, 5));
    }
  };

  const watch = await b.sched.create({
    name: 'Fleet prompts',
    action: { kind: 'send', target: 'cos', text: 'Event={{trigger.event}} Session={{trigger.session}} Title={{trigger.title}} Agent={{trigger.agent}} Ask={{trigger.ask}}' },
    trigger: { kind: 'session', uid: '*', on: 'waiting', repeat: true },
    createdBy: 'device:Mac',
  });

  // Target itself going waiting must NOT trigger itself.
  b.sessions.get('cos')!.status = 'waiting';
  await settleCustom();
  assert.equal(b.sent.length, 0);
  b.sessions.get('cos')!.status = 'idle';

  // Worker enters waiting with prompt 1: wakes Chief once.
  b.sessions.get('w1')!.status = 'waiting';
  w1Ask = { kind: 'command', text: 'rm -rf dist' };
  w1AskId = 'ask-aaa';
  await settleCustom();
  await settleCustom();
  assert.equal(b.sent.length, 1);
  assert.equal(b.sent[0].uid, 'cos');
  assert.equal(b.sent[0].text, 'Event=waiting Session=w1 Title=Worker One Agent=codex Ask=rm -rf dist');
  assert.equal((await b.sched.get(watch.id)).state, 'scheduled', 'repeating watch stays scheduled');

  // New distinct prompt on worker wakes Chief again.
  w1Ask = { kind: 'command', text: 'git push --force' };
  w1AskId = 'ask-bbb';
  await settleCustom();
  assert.equal(b.sent.length, 2);
  assert.match(b.sent[1].text, /git push --force/);
});

test('scheduler: countdown ticks on the same parsed permission prompt wake the manager only once', async () => {
  for (const uid of ['*', 'worker']) {
    const b = await bed();
    b.sessions.set('manager', { uid: 'manager', status: 'idle', queue: [], transcript: [] });
    b.sessions.set('worker', { uid: 'worker', status: 'waiting', queue: [], transcript: [] });
    const watch = await b.sched.create({
      name: 'Worker waiting',
      action: { kind: 'send', target: 'manager', text: '{{trigger.event}}: {{trigger.ask}}' },
      trigger: { kind: 'session', uid, on: 'waiting', repeat: true },
      createdBy: 'device:Mac',
    });
    const asks = (countdown: string, command = 'sleep 112') => [
      '─'.repeat(60),
      ' Bash command',
      '╌'.repeat(60),
      ` ${command}`,
      '╌'.repeat(60),
      ` Claude Code will automatically deny this request in ${countdown}, to avoid blocking progress`,
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. No',
      ' Esc to cancel',
    ];
    const show = async (lines: string[]) => {
      const screen = screenLines(lines.join('\n'), 40, 60);
      const { ask, askId } = readRequest({ screen, agent: 'claude', begins: beginsOn({ id: 'claude' }, screen), gate: null, hook: null, asked: null });
      assert.equal(ask.options?.length, 2);
      const windows = b.windows().map((w) => w.uid === 'worker' ? { ...w, ask, askId } : w);
      for (let i = 0; i < 8; i++) {
        await b.sched.tick(windows);
        await new Promise((r) => setTimeout(r, 5));
      }
      return askId;
    };
    const first = await show(asks('1:52'));
    assert.equal(await show(asks('1:48')), first, 'countdown does not identify a new prompt');
    assert.equal(b.sent.length, 1, `${uid}: one manager wake`);
    assert.equal((await b.sched.get(watch.id)).runs.length, 1, 'one waiting event recorded');
    assert.notEqual(await show(asks('1:48', 'sleep 108')), first, 'another command is a new prompt');
    assert.equal(b.sent.length, 2, 'the new prompt still wakes the manager');
  }
});

test('scheduler: a turn too quick to be seen at work is told when its background task wakes it; an old reply read late is not', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-02T08:00:00Z') });
  try {
    for (const uid of ['*', 'worker']) {
      for (const seen of ['settled with it', 'never in between'] as const) {
        const b = await bed();
        b.sessions.set('manager', { uid: 'manager', status: 'idle', queue: [], transcript: [] });
        b.sessions.set('worker', { uid: 'worker', status: 'idle', queue: [], transcript: [] });
        let reply: WindowView['reply'] = null;
        const windows = () => b.windows().map((w) => (w.uid === 'worker' ? { ...w, feed: 'claude', reply } : w));
        const told = () => b.sent.filter((s) => s.uid === 'manager').map((s) => s.text);
        await b.sched.create({ name: 'Worker finished', action: { kind: 'send', target: 'manager', text: '{{trigger.reply}}' }, trigger: { kind: 'session', uid, on: 'idle', repeat: true }, createdBy: 'device:Mac' });
        const pass = async (n = 1) => {
          for (let i = 0; i < n; i++) {
            await b.sched.tick(windows());
            await new Promise((r) => setTimeout(r, 5));
          }
        };
        const wake = async () => {
          b.sessions.get('worker')!.status = 'busy';
          await pass();
          t.mock.timers.setTime(Date.now() + 3000);
          b.sessions.get('worker')!.status = 'idle';
          await pass(4);
        };
        await pass(2);
        // What it said before anyone watched, read only now: old news, and a quiet wake adds none.
        reply = { role: 'assistant', text: 'From last week', at: Date.now() - 7 * 86_400_000 };
        await pass();
        reply = { role: 'assistant', text: 'From yesterday', at: Date.now() - 86_400_000 };
        await pass();
        await wake();
        assert.deepEqual(told(), [], `${uid}: an old reply`);
        // A whole turn between two passes; the next thing seen is its background task at work.
        t.mock.timers.setTime(Date.now() + 5000);
        reply = { role: 'assistant', text: 'Got it', at: Date.now() };
        if (seen === 'settled with it') await pass(2);
        await wake();
        assert.deepEqual(told(), ['Got it'], `${uid}, ${seen}`);
        await wake();
        assert.deepEqual(told(), ['Got it'], `${uid}, ${seen}: once`);
      }
    }
  } finally {
    t.mock.timers.reset();
  }
});

test("scheduler: what a session said before it was its Chief's is old news; what it says after is told", async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-02T08:00:00Z') });
  try {
    const b = await bed();
    b.sessions.set('manager', { uid: 'manager', status: 'idle', queue: [], transcript: [] });
    b.sessions.set('worker', { uid: 'worker', status: 'idle', queue: [], transcript: [] });
    let managedBy: string | null = null;
    let reply: WindowView['reply'] = null;
    const windows = () => b.windows().map((w) => (w.uid === 'worker' ? { ...w, feed: 'claude', reply, supervision: managedBy ? { managedBy } : undefined } : w) as WindowView);
    const told = () => b.sent.filter((s) => s.uid === 'manager').map((s) => s.text);
    await b.sched.create({ name: 'Worker finished', action: { kind: 'send', target: 'manager', text: '{{trigger.reply}}' }, trigger: { kind: 'session', uid: '*', managedBy: 'manager', on: 'idle', repeat: true }, createdBy: 'device:Mac' });
    const pass = async (n = 1) => {
      for (let i = 0; i < n; i++) {
        await b.sched.tick(windows());
        await new Promise((r) => setTimeout(r, 5));
      }
    };
    const wake = async () => {
      b.sessions.get('worker')!.status = 'busy';
      await pass();
      t.mock.timers.setTime(Date.now() + 3000);
      b.sessions.get('worker')!.status = 'idle';
      await pass(4);
    };
    const says = (text: string) => {
      t.mock.timers.setTime(Date.now() + 5000);
      reply = { role: 'assistant', text, at: Date.now() };
    };
    says('Before the Chief');
    await pass(2);
    says('Still nobody to tell');
    await pass(2);
    t.mock.timers.setTime(Date.now() + 5000);
    managedBy = 'manager';
    await pass(2);
    await wake();
    assert.deepEqual(told(), [], 'taken on, then woken with nothing said');
    says('For the Chief');
    await wake();
    assert.deepEqual(told(), ['For the Chief']);
    // Let go of while it works, and taken back once that's over.
    b.sessions.get('worker')!.status = 'busy';
    await pass();
    managedBy = null;
    says('To somebody else');
    b.sessions.get('worker')!.status = 'idle';
    await pass(2);
    managedBy = 'manager';
    await pass(2);
    await wake();
    assert.deepEqual(told(), ['For the Chief'], 'what it said meanwhile');
  } finally {
    t.mock.timers.reset();
  }
});

test('scheduler: a turn that ends on the reply it started with (a background wake) is no idle event; a new reply is', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-02T08:00:00Z') });
  try {
    for (const uid of ['*', 'worker']) {
      const b = await bed();
      b.sessions.set('manager', { uid: 'manager', status: 'idle', queue: [], transcript: [] });
      b.sessions.set('worker', { uid: 'worker', status: 'idle', queue: [], transcript: [] });
      let reply: WindowView['reply'] = null;
      const windows = () => b.windows().map((w) => (w.uid === 'worker' ? { ...w, feed: 'claude', reply } : w));
      const watch = await b.sched.create({
        name: 'Worker finished',
        action: { kind: 'send', target: 'manager', text: 'Finished. Latest reply: {{trigger.reply}}' },
        trigger: { kind: 'session', uid, on: 'idle', repeat: true },
        createdBy: 'device:Mac',
      });
      /** A turn: working for a few seconds, then settled with `said` as its last message. */
      const turn = async (said: WindowView['reply']) => {
        b.sessions.get('worker')!.status = 'busy';
        for (let i = 0; i < 2; i++) await b.sched.tick(windows());
        t.mock.timers.setTime(Date.now() + 3000);
        reply = said;
        b.sessions.get('worker')!.status = 'idle';
        for (let i = 0; i < 4; i++) {
          await b.sched.tick(windows());
          await new Promise((r) => setTimeout(r, 5));
        }
      };
      const at = Date.now();
      await turn({ role: 'assistant', text: 'Opened #380; watching its checks.', at });
      assert.deepEqual(b.sent.filter((s) => s.uid === 'manager').map((s) => s.text), ['Finished. Latest reply: Opened #380; watching its checks.']);
      // Its background task wakes it twice; it works and settles with nothing new said.
      await turn({ role: 'assistant', text: 'Opened #380; watching its checks.', at });
      await turn({ role: 'assistant', text: 'Opened #380; watching its checks.', at });
      assert.equal(b.sent.filter((s) => s.uid === 'manager').length, 1, `${uid}: one event for one reply`);
      assert.equal((await b.sched.get(watch.id)).runs.length, 1, `${uid}: no run recorded for a wake`);
      // It says something: news again, even in the same words at a later time.
      await turn({ role: 'assistant', text: 'Checks are green.', at: at + 20_000 });
      await turn({ role: 'assistant', text: 'Checks are green.', at: at + 40_000 });
      assert.deepEqual(b.sent.filter((s) => s.uid === 'manager').map((s) => s.text).slice(1), ['Finished. Latest reply: Checks are green.', 'Finished. Latest reply: Checks are green.']);
      // What it said unknown (no transcript read): every turn end is still reported.
      await turn(null);
      await turn(null);
      assert.equal(b.sent.filter((s) => s.uid === 'manager').length, 5, `${uid}: unknown is reported`);
    }
  } finally {
    t.mock.timers.reset();
  }
});

test("scheduler: a sign-in screen's spinner turning wakes the manager once", async () => {
  for (const uid of ['*', 'worker']) {
    const b = await bed();
    b.sessions.set('manager', { uid: 'manager', status: 'idle', queue: [], transcript: [] });
    b.sessions.set('worker', { uid: 'worker', status: 'waiting', queue: [], transcript: [] });
    const watch = await b.sched.create({
      name: 'Worker waiting',
      action: { kind: 'send', target: 'manager', text: '{{trigger.event}}: {{trigger.ask}}' },
      trigger: { kind: 'session', uid, on: 'waiting', repeat: true },
      createdBy: 'device:Mac',
    });
    const show = async (frame: string) => {
      const lines = ['Welcome to the Antigravity CLI. You are currently not signed in.', `${frame}  Signing in...`];
      const gate: GateRead = { gate: { kind: 'signin' }, text: lines.join('\n') };
      const { ask, askId } = readRequest({ screen: screenLines(lines.join('\n'), 40, 60), agent: 'gemini', begins: null, gate, hook: null, asked: null });
      const windows = b.windows().map((w) => (w.uid === 'worker' ? { ...w, agent: 'gemini', ask, askId } : w));
      for (let i = 0; i < 4; i++) {
        await b.sched.tick(windows);
        await new Promise((r) => setTimeout(r, 5));
      }
      return askId;
    };
    const first = await show('⣟');
    assert.equal(await show('⣽'), first, 'the next frame is the same prompt');
    await show('⣻');
    assert.equal(b.sent.length, 1, `${uid}: one manager wake`);
    assert.equal((await b.sched.get(watch.id)).runs.length, 1, 'one waiting event recorded');
  }
});

test("scheduler: the same 'finished' about a session isn't told its manager again with nothing said there since (Claude, Gemini)", async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-02T10:00:00Z') });
  try {
    for (const agent of ['claude', 'gemini']) {
      const b = await bed();
      b.sessions.set('manager', { uid: 'manager', status: 'idle', queue: [], transcript: [] });
      b.sessions.set('worker', { uid: 'worker', status: 'idle', queue: [], transcript: [] });
      // Gemini pausing for its own subagents: what it said, unread (null), or read and unchanged.
      let reply: WindowView['reply'] = null;
      const windows = () => b.windows().map((w) => (w.uid === 'worker' ? { ...w, agent, feed: agent, reply } : w));
      const settle = async () => {
        for (let i = 0; i < 6; i++) {
          await b.sched.tick(windows());
          await new Promise((r) => setTimeout(r, 5));
        }
      };
      // As the Chief's own watch has it (system-made, about the worker), run by hand here.
      const job = await b.sched.create({
        name: 'Chief watch finished',
        action: { kind: 'send', target: 'manager', text: 'Finished its turn.', about: 'worker', event: 'idle' },
        trigger: { kind: 'manual' },
        policy: { until: 'delivered' },
        createdBy: 'system:chief:manager',
      });
      const told = () => b.sent.filter((x) => x.uid === 'manager').length;
      const tell = async () => {
        t.mock.timers.setTime(Date.now() + 1000);
        await b.sched.runNow(job.id);
        await settle();
      };
      await tell();
      assert.equal(told(), 1, `${agent}: told once`);
      await tell();
      await tell();
      assert.equal(told(), 1, `${agent}: the same again, nothing said since: not told again`);
      const runs = (await b.sched.get(job.id)).runs;
      assert.deepEqual(runs.map((r) => r.state).sort(), ['skipped', 'skipped', 'succeeded']);
      assert.match(runs.find((r) => r.state === 'skipped')!.outcome.skippedBecause!, /same event/);
      // It says something: told again, even in the same words.
      reply = { role: 'assistant', text: 'Waiting on my subagents.', at: Date.now() };
      await tell();
      assert.equal(told(), 2, `${agent}: something said since`);
      await tell();
      assert.equal(told(), 2, `${agent}: and once`);
      // What it says can't be read: a repeat is held back a while, never for good.
      reply = null;
      await tell();
      assert.equal(told(), 3, `${agent}: unread now, which is a change`);
      await tell();
      assert.equal(told(), 3);
      t.mock.timers.setTime(Date.now() + 11 * 60_000);
      await tell();
      assert.equal(told(), 4, `${agent}: past the hold, told again`);
    }
  } finally {
    t.mock.timers.reset();
  }
});

test('scheduler: non-transcript harnesses settle cleanly without hanging on readTranscript', async () => {
  const b = await bed();
  b.sessions.set('shell1', { uid: 'shell1', status: 'idle', queue: [], transcript: [] });
  b.deps.hasTranscript = () => false;
  b.deps.readTranscript = async () => null;
  b.setBehave(() => {}); // No transcript written at all.

  const job = await b.sched.create({
    name: 'Shell wake',
    action: { kind: 'send', target: 'shell1', text: 'echo hello' },
    trigger: { kind: 'manual' },
    policy: { until: 'delivered' },
    createdBy: 'device:Mac',
  });
  const run = await b.sched.runNow(job.id);
  await b.settle();
  assert.equal((await b.sched.run(run.id)).state, 'succeeded');
});

test('scheduler: stalled trigger fires when a busy session makes no screen progress past afterSeconds', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-16T08:00:00Z') });
  try {
    const b = await bed();
    b.sessions.set('cos', { uid: 'cos', status: 'idle', queue: [], transcript: [] });
    b.sessions.set('w1', { uid: 'w1', status: 'busy', queue: [], transcript: [] });
    let busySince = Math.floor(Date.now() / 1000);
    let contentAt = busySince;

    const customWindows = (): WindowView[] =>
      [...b.sessions.values()].map((s) => ({
        uid: s.uid,
        title: s.uid === 'w1' ? 'Worker One' : 'Chief',
        name: s.uid,
        agent: 'claude',
        status: s.status,
        activity: contentAt,
        busySince: s.uid === 'w1' && s.status === 'busy' ? busySince : null,
        contentAt: s.uid === 'w1' ? contentAt : Math.floor(Date.now() / 1000),
      }) as WindowView);

    const settleCustom = async () => {
      for (let i = 0; i < 5; i++) {
        await b.sched.tick(customWindows());
        await new Promise((r) => setTimeout(r, 5));
      }
    };

    const job = await b.sched.create({
      name: 'Stall watchdog',
      action: { kind: 'send', target: 'cos', text: 'Stalled {{trigger.session}} for {{trigger.stalledSeconds}}s ({{trigger.event}})' },
      trigger: { kind: 'session', uid: '*', on: 'stalled', afterSeconds: 120, repeat: true },
      createdBy: 'device:Mac',
    });

    // At +90s: not stalled yet.
    t.mock.timers.setTime(Date.parse('2026-11-16T08:01:30Z'));
    await settleCustom();
    assert.equal(b.sent.length, 0);

    // At +130s with no screen progress: fires once.
    t.mock.timers.setTime(Date.parse('2026-11-16T08:02:10Z'));
    await settleCustom();
    await settleCustom();
    assert.equal(b.sent.length, 1);
    assert.match(b.sent[0].text, /^Stalled w1 for 130s \(stalled\)$/);
    assert.equal((await b.sched.get(job.id)).state, 'scheduled');

    // Screen advances → resets stall; later stalls again → fires a second time.
    contentAt = Math.floor(Date.now() / 1000);
    t.mock.timers.setTime(Date.parse('2026-11-16T08:04:30Z'));
    await settleCustom();
    assert.equal(b.sent.length, 2);
  } finally {
    t.mock.timers.reset();
  }
});

test('scheduler: overlap trigger fires when active checkouts edit the same file(s)', async () => {
  const b = await bed();
  b.sessions.set('cos', { uid: 'cos', status: 'idle', queue: [], transcript: [] });
  let currentOverlaps: Array<{ repoRoot: string; repoName: string; key: string; sessions: string[]; files: string[] }> = [];
  b.deps.overlaps = async () => currentOverlaps;

  const job = await b.sched.create({
    name: 'Overlap watch',
    action: { kind: 'send', target: 'cos', text: 'Overlap in {{trigger.repo}} between {{trigger.sessions}} on {{trigger.files}}' },
    trigger: { kind: 'overlap', repo: 'agent-house', repeat: true },
    createdBy: 'device:Mac',
  });

  // Different repo doesn't trigger.
  currentOverlaps = [{ repoRoot: '/code/other', repoName: 'other', key: 'ck1:ck2', sessions: ['w1', 'w2'], files: ['a.ts'] }];
  await b.settle();
  assert.equal(b.sent.length, 0);

  // Matching repo triggers once for this file set.
  currentOverlaps = [{ repoRoot: '/code/agent-house', repoName: 'agent-house', key: 'ck3:ck4', sessions: ['w1', 'w2'], files: ['server/core.ts', 'bin/cli.js'] }];
  await b.settle();
  await b.settle();
  assert.equal(b.sent.length, 1);
  assert.equal(b.sent[0].text, 'Overlap in agent-house between w1, w2 on server/core.ts, bin/cli.js');
  assert.equal((await b.sched.get(job.id)).state, 'scheduled');

  // Adding another overlapping file fires again.
  currentOverlaps = [{ repoRoot: '/code/agent-house', repoName: 'agent-house', key: 'ck3:ck4', sessions: ['w1', 'w2'], files: ['server/core.ts', 'bin/cli.js', 'server/main.ts'] }];
  await b.settle();
  assert.equal(b.sent.length, 2);
});

test('scheduler: Space-scoped session event trigger isolates Spaces and cancelByOwner cleans up ended Chiefs', async () => {
  const b = await bed();
  b.sessions.set('cos', { uid: 'cos', status: 'idle', queue: [], transcript: [] });
  b.sessions.set('w-in', { uid: 'w-in', status: 'idle', queue: [], transcript: [] });
  b.sessions.set('w-out', { uid: 'w-out', status: 'idle', queue: [], transcript: [] });

  const customWindows = (): WindowView[] =>
    [...b.sessions.values()].map((s) => ({
      uid: s.uid,
      title: s.uid,
      name: s.uid,
      agent: 'claude',
      status: s.status,
      space: s.uid === 'w-out' ? 'OtherSpace' : 'LaunchOps',
      project: s.uid === 'w-out' ? 'OtherSpace' : 'LaunchOps',
      activity: 1,
      ask: s.status === 'waiting' ? { kind: 'command', text: 'npm test' } : null,
      askId: s.status === 'waiting' ? `ask-${s.uid}` : null,
      answerable: s.status === 'waiting',
    }) as WindowView);

  const settleCustom = async () => {
    for (let i = 0; i < 6; i++) {
      await b.sched.tick(customWindows());
      await new Promise((r) => setTimeout(r, 5));
    }
  };

  const watch = await b.sched.create({
    name: 'Chief watch waiting (LaunchOps)',
    action: { kind: 'send', target: 'cos', text: 'Waiting {{trigger.session}}' },
    trigger: { kind: 'session', uid: '*', space: 'LaunchOps', on: 'waiting', repeat: true, exclude: ['cos'] },
    policy: { ifLive: true, until: 'delivered' },
    createdBy: 'system:chief:cos',
  });

  // Worker in OtherSpace going waiting must NOT wake LaunchOps Chief.
  b.sessions.get('w-out')!.status = 'waiting';
  await settleCustom();
  assert.equal(b.sent.length, 0);

  // Worker in LaunchOps going waiting DOES wake LaunchOps Chief.
  b.sessions.get('w-in')!.status = 'waiting';
  await settleCustom();
  assert.equal(b.sent.length, 1);
  assert.equal(b.sent[0].uid, 'cos');
  assert.equal(b.sent[0].text, 'Waiting w-in');

  // Cancelling by owner cleanly cancels Chief's auto-subscribed watch.
  const cancelled = await b.sched.cancelByOwner('system:chief:cos');
  assert.equal(cancelled, 1);
  assert.equal((await b.sched.get(watch.id)).state, 'cancelled');
});

test('scheduler: excludeRoles prevents two-Chief wake loops and skips waking a Chief waiting on a prompt', async () => {
  const b = await bed();
  b.sessions.set('cos-a', { uid: 'cos-a', status: 'idle', queue: [], transcript: [] });
  b.sessions.set('cos-b', { uid: 'cos-b', status: 'idle', queue: [], transcript: [] });
  b.sessions.set('w-a', { uid: 'w-a', status: 'idle', queue: [], transcript: [] });

  const customWindows = (): WindowView[] =>
    [...b.sessions.values()].map((s) => ({
      uid: s.uid,
      title: s.uid,
      name: s.uid,
      agent: 'claude',
      status: s.status,
      space: 'LaunchOps',
      project: 'LaunchOps',
      supervision:
        s.uid === 'w-a'
          ? { role: 'worker', managedBy: 'cos-a', space: 'LaunchOps' }
          : { role: 'chief', space: 'LaunchOps' },
      activity: 1,
      ask: s.status === 'waiting' ? { kind: 'command', text: 'npm test' } : null,
      askId: s.status === 'waiting' ? `ask-${s.uid}` : null,
      answerable: s.status === 'waiting',
    }) as WindowView);

  const settleCustom = async () => {
    for (let i = 0; i < 6; i++) {
      await b.sched.tick(customWindows());
      await new Promise((r) => setTimeout(r, 5));
    }
  };

  await b.sched.create({
    name: 'Chief A waiting watch',
    action: { kind: 'send', target: 'cos-a', text: 'Waiting {{trigger.session}}' },
    trigger: { kind: 'session', uid: '*', space: 'LaunchOps', on: 'waiting', repeat: true, exclude: ['cos-a'], excludeRoles: ['chief'] },
    policy: { ifLive: true, skipIfBusy: true, until: 'delivered' },
    createdBy: 'system:chief:cos-a',
  });

  // Chief B going waiting must NOT wake Chief A (excludeRoles: ['chief']).
  b.sessions.get('cos-b')!.status = 'waiting';
  await settleCustom();
  assert.equal(b.sent.length, 0);
  b.sessions.get('cos-b')!.status = 'idle';

  // If Chief A itself is waiting on a prompt, worker waiting skips cleanly instead of typing into Chief A's prompt.
  b.sessions.get('cos-a')!.status = 'waiting';
  b.sessions.get('w-a')!.status = 'waiting';
  await settleCustom();
  assert.equal(b.sent.length, 0);
});

/** A Space with a Chief and its workers, as the Chief's own watches see it (server/main.ts ensureChiefSubscriptions). */
async function chiefBed() {
  // Room for every run at once: the test looks at all that wait in each pass, where the host looks at the oldest first.
  const b = await bed({ maxConcurrent: 20, maxLaunchesPerHour: 20, maxRetriesPerMinute: 10 });
  const add = (uid: string) => b.sessions.set(uid, { uid, status: 'idle', queue: [], transcript: [] });
  for (const uid of ['chief', 'w1', 'w2']) add(uid);
  const asks = new Map<string, string>();
  const replies = new Map<string, { text: string; at: number }>();
  const windows = (): WindowView[] =>
    [...b.sessions.values()].map((s) => ({
      uid: s.uid,
      title: s.uid,
      name: s.uid,
      agent: 'claude',
      feed: 'claude',
      status: s.status,
      space: 'Ops',
      supervision: s.uid === 'chief' ? { role: 'chief', space: 'Ops' } : { role: 'worker', managedBy: 'chief', space: 'Ops' },
      activity: 1,
      queued: s.queue.length,
      ask: s.status === 'waiting' ? { kind: 'command', text: asks.get(s.uid) ?? 'npm test' } : null,
      askId: s.status === 'waiting' ? `ask-${asks.get(s.uid) ?? s.uid}` : null,
      answerable: s.status === 'waiting',
      reply: replies.has(s.uid) ? { role: 'assistant', ...replies.get(s.uid)! } : null,
    }) as WindowView);
  /** Passes until it settles; what waits is looked at again at once rather than in five seconds. */
  const settle = async () => {
    for (let i = 0; i < 8; i++) {
      await b.db.jobRun.updateMany({ where: { state: 'eligible' }, data: { scheduledFor: 1 } });
      await b.sched.tick(windows());
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const policy = { ifLive: true, waitIfBusy: true, until: 'delivered' };
  const watch = (on: 'waiting' | 'idle', text: string) =>
    b.sched.create({ name: `Chief watch ${on}`, action: { kind: 'send', target: 'chief', text, about: '{{trigger.session}}', event: on }, trigger: { kind: 'session', uid: '*', space: 'Ops', managedBy: 'chief', on, repeat: true, exclude: ['chief'], excludeRoles: ['chief'] }, policy, createdBy: 'system:chief:chief' });
  const runs = async (jobId: string) =>
    (await b.db.jobRun.findMany({ where: { jobId }, orderBy: { seq: 'asc' } })).map((r) => [r.state, (JSON.parse(r.outcomeJson || '{}') as { skippedBecause?: string }).skippedBecause ?? r.error ?? ''].filter(Boolean).join(': '));
  const told = () => b.sent.filter((x) => x.uid === 'chief').map((x) => x.text);
  const set = (uid: string, status: FakeSession['status']) => (b.sessions.get(uid)!.status = status);
  return { ...b, add, asks, replies, windows, settle, watch, runs, told, set };
}

test('scheduler: a worker that waits while its Chief is at work is told to the Chief, in its queue, never dropped', async () => {
  const b = await chiefBed();
  const watch = await b.watch('waiting', 'Waiting: {{trigger.ask}}');
  await b.settle();
  // As a real send does to a session at work: it waits in its queue for the turn's end.
  b.deps.send = async (target, text, id) => {
    const s = b.sessions.get(target)!;
    b.sent.push({ uid: target, text, id });
    if (s.status === 'busy') s.queue.push(id);
    return { outcome: s.status === 'busy' ? 'queued' : 'delivered', uid: target };
  };
  b.set('chief', 'busy');
  b.set('w1', 'waiting');
  await b.settle();
  assert.deepEqual(b.told(), ['Waiting: npm test'], 'sent on, for the queue to hold');
  // A second worker, with the first still queued there: told too (skipIfBusy dropped it for the queue alone).
  b.set('w2', 'waiting');
  await b.settle();
  assert.deepEqual(b.told(), ['Waiting: npm test', 'Waiting: npm test']);
  assert.deepEqual((await b.runs(watch.id)).filter((r) => r.startsWith('skipped')), []);
});

test('scheduler: a worker that waits while its Chief is at a prompt is told once the prompt is gone, and never typed into it', async () => {
  const b = await chiefBed();
  const watch = await b.watch('waiting', 'Waiting: {{trigger.ask}}');
  await b.settle();
  b.set('chief', 'waiting');
  b.set('w1', 'waiting');
  await b.settle();
  assert.deepEqual(b.told(), [], 'words typed at a prompt could answer it');
  assert.deepEqual(await b.runs(watch.id), ['eligible: waiting for chief to be past its prompt']);
  b.set('chief', 'idle');
  await b.settle();
  assert.deepEqual(b.told(), ['Waiting: npm test']);
  assert.deepEqual(await b.runs(watch.id), ['succeeded']);
  await b.settle();
  assert.equal(b.told().length, 1, 'once');
  // The policy by itself, on a job of your own: the same, with neither ifLive nor skipIfBusy beside it.
  b.set('chief', 'waiting');
  const own = await b.sched.create({ name: 'Mine', action: { kind: 'send', target: 'chief', text: 'Mine' }, trigger: { kind: 'manual' }, policy: { waitIfBusy: true, until: 'delivered' }, createdBy: 'device:Mac' });
  await b.sched.runNow(own.id);
  await b.settle();
  assert.equal(b.told().length, 1, 'never typed at a prompt');
  b.set('chief', 'idle');
  await b.settle();
  assert.deepEqual(b.told().slice(1), ['Mine']);
});

test('scheduler: what waited for a Chief and is no longer so by then isn’t told', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-21T22:00:00Z') });
  t.after(() => t.mock.timers.reset());
  const chief = await chiefBed();
  // Each step a few seconds on: a turn is one that took two at least.
  const b = { ...chief, settle: async () => (t.mock.timers.setTime(Date.now() + 3000), chief.settle()) };
  const says = (uid: string, text: string) => b.replies.set(uid, { text, at: Date.now() });
  const waiting = await b.watch('waiting', 'Waiting: {{trigger.ask}}');
  const finished = await b.watch('idle', 'Finished: {{trigger.reply}}');
  await b.settle();
  b.set('chief', 'waiting');
  // w1 asks, and you answer it yourself before the Chief is free.
  b.set('w1', 'waiting');
  await b.settle();
  b.set('w1', 'busy');
  await b.settle();
  // w2 asks one thing, is answered, and asks another: the second is the news.
  b.set('w2', 'waiting');
  await b.settle();
  b.asks.set('w2', 'rm -rf build');
  await b.settle();
  // w1 finishes, goes on (you wrote to it), and finishes again: the last finish is the news.
  says('w1', 'First pass done');
  b.set('w1', 'idle');
  await b.settle();
  b.set('w1', 'busy');
  await b.settle();
  says('w1', 'Second pass done');
  b.set('w1', 'idle');
  await b.settle();
  assert.deepEqual(b.told(), [], 'nothing while the Chief is at its prompt');
  b.set('chief', 'idle');
  await b.settle();
  assert.deepEqual(b.told().sort(), ['Finished: Second pass done', 'Waiting: rm -rf build']);
  // w1's: answered. w2's first: its second tells of w2 now.
  assert.deepEqual(await b.runs(waiting.id), ['skipped: the prompt it told of is gone', 'skipped: a later event tells of the same session', 'succeeded']);
  assert.deepEqual((await b.runs(finished.id)).sort(), ['skipped: a later event tells of the same session', 'succeeded']);
});

/** Chiefs with workers of their own, and a message queue as a session's real one is (server/queue.ts): a newer event about a session takes the older one's turn, and nobody tells its run. */
async function busyBed(t: TestContext, limits = { maxConcurrent: 3, maxLaunchesPerHour: 20, maxRetriesPerMinute: 10 }) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-25T03:00:00Z') });
  t.after(() => t.mock.timers.reset());
  const b = await bed(limits);
  const bossOf = new Map<string, string>();
  const asks = new Map<string, string>();
  const replies = new Map<string, { text: string; at: number }>();
  const queued = new Map<string, Array<{ id: string; text: string; about: string | null }>>();
  const queueOf = (uid: string) => queued.get(uid) ?? queued.set(uid, []).get(uid)!;
  const add = (uid: string, boss?: string) => {
    b.sessions.set(uid, { uid, status: 'idle', queue: [], transcript: [] });
    if (boss) bossOf.set(uid, boss);
  };
  const takes = (uid: string, text: string) => b.sessions.get(uid)!.transcript.push({ role: 'user', text, at: Date.now() });
  b.deps.queueIds = (uid) => queueOf(uid).map((q) => q.id);
  b.deps.unqueue = (uid, id) => {
    const at = queueOf(uid).findIndex((q) => q.id === id);
    if (at >= 0) queueOf(uid).splice(at, 1);
    return at >= 0;
  };
  b.deps.send = async (uid, text, id, _actor, from) => {
    b.sent.push({ uid, text, id });
    if (b.sessions.get(uid)!.status !== 'busy') return takes(uid, text), { outcome: 'delivered', uid };
    const e = from as { kind?: string; session?: string; event?: string } | undefined;
    const about = e?.kind === 'event' ? `${e.session} ${e.event}` : null;
    const old = about ? queueOf(uid).findIndex((q) => q.about === about) : -1;
    if (old >= 0) queueOf(uid)[old] = { id, text, about };
    else queueOf(uid).push({ id, text, about });
    return { outcome: 'queued', uid };
  };
  const windows = (): WindowView[] =>
    [...b.sessions.values()].map((s) => ({
      uid: s.uid, title: s.uid, name: s.uid, agent: 'claude', feed: 'claude', status: s.status, space: 'Ops', activity: 1, queued: queueOf(s.uid).length,
      supervision: bossOf.has(s.uid) ? { role: 'worker', managedBy: bossOf.get(s.uid), space: 'Ops' } : { role: 'chief', space: 'Ops' },
      ask: s.status === 'waiting' ? { kind: 'command', text: asks.get(s.uid) ?? 'npm test' } : null, askId: s.status === 'waiting' ? `ask-${asks.get(s.uid) ?? s.uid}` : null, answerable: s.status === 'waiting',
      reply: replies.has(s.uid) ? { role: 'assistant', ...replies.get(s.uid)! } : null,
    }) as WindowView);
  /** `passes`, three seconds apart. */
  const go = async (passes = 6, sched = b.sched) => {
    for (let i = 0; i < passes; i++) {
      t.mock.timers.setTime(Date.now() + 3000);
      await sched.tick(windows());
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const set = (uid: string, status: FakeSession['status'], ask?: string) => {
    if (ask) asks.set(uid, ask);
    b.sessions.get(uid)!.status = status;
  };
  /** A turn of `uid` that ends on `reply`. */
  const turn = async (uid: string, reply: string) => {
    set(uid, 'busy');
    await go(2);
    replies.set(uid, { text: reply, at: Date.now() });
    set(uid, 'idle');
    await go(2);
  };
  /** Its turn's end: it takes the first of its queue. */
  const takeNext = (uid: string) => {
    const next = queueOf(uid).shift();
    if (next) takes(uid, next.text);
    return next?.text ?? null;
  };
  const watch = (chief: string, on: 'waiting' | 'idle') =>
    b.sched.create({ name: `Chief watch ${on}`, action: { kind: 'send', target: chief, text: on === 'idle' ? 'Finished: {{trigger.reply}}' : 'Waiting: {{trigger.ask}}', about: '{{trigger.session}}', event: on }, trigger: { kind: 'session', uid: '*', space: 'Ops', managedBy: chief, on, repeat: true, exclude: [chief], excludeRoles: ['chief'] }, policy: { ifLive: true, waitIfBusy: true, until: 'delivered' }, createdBy: `system:chief:${chief}` });
  const runs = async (jobId: string) =>
    (await b.db.jobRun.findMany({ where: { jobId }, orderBy: { seq: 'asc' } })).map((r) => [r.state, (JSON.parse(r.outcomeJson || '{}') as { skippedBecause?: string }).skippedBecause ?? r.error ?? ''].filter(Boolean).join(': '));
  return { ...b, add, windows, go, set, turn, takeNext, watch, runs, replies, queue: (uid: string) => queueOf(uid).map((q) => q.text), took: (uid: string) => b.sessions.get(uid)!.transcript.filter((e) => e.role === 'user').map((e) => e.text) };
}
const LATER = 'skipped: a later event tells of the same session';

test('scheduler: a Chief at work with five workers waiting holds up nobody: not another Chief’s worker, nor your own Run now', async (t) => {
  const b = await busyBed(t);
  for (const uid of ['one', 'two']) b.add(uid);
  for (let i = 1; i <= 5; i++) b.add(`w${i}`, 'one');
  b.add('theirs', 'two');
  await b.watch('one', 'waiting');
  await b.watch('two', 'waiting');
  await b.go(2);
  b.set('one', 'busy');
  for (let i = 1; i <= 5; i++) b.set(`w${i}`, 'waiting', `step ${i}`);
  await b.go();
  assert.deepEqual(b.queue('one'), [1, 2, 3, 4, 5].map((i) => `Waiting: step ${i}`), 'each in its queue');
  b.set('theirs', 'waiting', 'deploy');
  const mine = await b.sched.runNow((await b.sched.create({ name: 'Mine', action: launchAction, trigger: { kind: 'manual' }, createdBy: 'device:Phone' })).id);
  await b.go(2);
  assert.deepEqual(b.took('two'), ['Waiting: deploy']);
  assert.notEqual((await b.sched.run(mine.id)).state, 'eligible', 'yours started');
  assert.equal(b.launched.length, 1);
});

test('scheduler: a message of yours for a session at work takes no place while it waits there; one it’s working on does, and so does a start', async (t) => {
  const b = await busyBed(t, { maxConcurrent: 1, maxLaunchesPerHour: 20, maxRetriesPerMinute: 10 });
  b.setBehave(() => {}); // starts, never answers
  for (const uid of ['a', 'c']) b.add(uid);
  b.set('a', 'busy');
  const send = async (target: string, text: string) => (await b.sched.runNow((await b.sched.create({ name: text, action: { kind: 'send', target, text }, trigger: { kind: 'manual' }, createdBy: 'device:Phone' })).id)).id;
  const state = async (id: string) => (await b.sched.run(id)).state;
  const first = await send('a', 'first');
  await b.go(2);
  assert.deepEqual([await state(first), b.queue('a')], ['running', ['first']]);
  const second = await send('c', 'second');
  await b.go(2);
  assert.deepEqual(b.took('c'), ['second'], 'not held up by a');
  // c is on it now, to be watched to its end: the one place.
  const start = (await b.sched.runNow((await b.sched.create({ name: 'Start', action: launchAction, trigger: { kind: 'manual' }, createdBy: 'device:Phone' })).id)).id;
  await b.go(2);
  assert.deepEqual([await state(second), await state(start), b.launched.length], ['running', 'eligible', 0]);
  b.sessions.get('c')!.transcript.push({ role: 'assistant', text: 'done', at: Date.now() });
  await b.go(3);
  assert.deepEqual([await state(second), await state(start), b.launched.length], ['succeeded', 'running', 1]);
});

test('scheduler: a worker that finishes four times while its Chief works is told of once, with its latest reply; the others are kept as skipped', async (t) => {
  const b = await busyBed(t);
  b.add('one');
  b.add('w1', 'one');
  const watch = await b.watch('one', 'idle');
  await b.go(2);
  b.set('one', 'busy');
  for (let i = 1; i <= 4; i++) await b.turn('w1', `pass ${i}`);
  await b.go(12);
  assert.deepEqual(b.queue('one'), ['Finished: pass 4']);
  assert.deepEqual((await b.runs(watch.id)).map((r) => r.replace(/: the session it told of.*/, '')), [LATER, LATER, LATER, 'running']);
  // It said more of the same turn meanwhile (its last words were read late): that is what's told.
  b.replies.set('w1', { text: 'pass 4, whole', at: Date.now() });
  await b.go();
  assert.deepEqual(b.queue('one'), ['Finished: pass 4, whole']);
  assert.equal(b.takeNext('one'), 'Finished: pass 4, whole');
  await b.go();
  assert.deepEqual((await b.runs(watch.id)).slice(-2), [LATER, 'succeeded']);
  assert.equal((await b.db.jobRun.count({ where: { state: { in: ['eligible', 'running'] } } })), 0, 'nothing is left waiting');
});

test('scheduler: told as it is by then: not of a finish when it works again, nor of a question answered; and a finish that stands is told after all', async (t) => {
  const b = await busyBed(t);
  b.add('one');
  for (const uid of ['w1', 'w2', 'w3']) b.add(uid, 'one');
  const finished = await b.watch('one', 'idle');
  const waiting = await b.watch('one', 'waiting');
  await b.go(2);
  b.set('one', 'busy');
  await b.turn('w1', 'half of it');
  await b.turn('w3', 'all of it');
  b.set('w2', 'waiting', 'rm build');
  await b.go();
  assert.deepEqual(b.queue('one').sort(), ['Finished: all of it', 'Finished: half of it', 'Waiting: rm build']);
  b.set('w1', 'busy');
  b.set('w2', 'busy');
  await b.go();
  assert.deepEqual(b.queue('one'), ['Finished: all of it'], 'the two that are no longer so are out of its queue');
  assert.deepEqual(await b.runs(waiting.id), ['skipped: the prompt it told of is gone']);
  assert.ok((await b.runs(finished.id)).includes('eligible: the session it told of is at work again'), `${await b.runs(finished.id)}`);
  // w1 was only woken by its own background task, and says nothing new: what it finished stands.
  b.set('w1', 'idle');
  await b.go();
  assert.deepEqual(b.queue('one'), ['Finished: all of it', 'Finished: half of it']);
});

test('scheduler: the first start after an update with 60 notices waiting tells the latest of each worker, and yours are all kept', async (t) => {
  const b = await busyBed(t);
  b.add('one');
  for (const uid of ['w1', 'w2', 'w3']) b.add(uid, 'one');
  const finished = await b.watch('one', 'idle');
  const waiting = await b.watch('one', 'waiting');
  // Your own watch, made the same way: every one of its events is told.
  const mine = await b.sched.create({ name: 'Mine', action: { kind: 'send', target: 'one', text: 'Mine: {{trigger.reply}}' }, trigger: { kind: 'session', uid: 'w1', on: 'idle', repeat: true }, policy: { until: 'delivered' }, createdBy: 'device:Phone' });
  const at = Math.floor(Date.now() / 1000) - 10_000;
  let n = 0;
  const run = (jobId: string, uid: string, kind: string, text: string, o: Record<string, unknown> = {}) =>
    b.db.jobRun.create({ data: { id: `jr-${String(++n).padStart(8, '0')}`, jobId, seq: n, idempotencyKey: `k${n}`, triggeredBy: `session:${uid}`, state: 'eligible', scheduledFor: at + n, createdAt: at + n, outcomeJson: JSON.stringify({ event: { kind, uid, title: uid, agent: 'claude', ...(kind === 'idle' ? { reply: text } : { ask: text, askId: `ask-${text}` }) } }), ...o } });
  // Three hold the places, their messages replaced in the queue long ago; the rest wait behind them.
  for (let i = 0; i < 3; i++) await run(finished.id, 'w1', 'idle', `old ${i}`, { state: 'running', owner: 'before', startedAt: at, sessionUid: 'one', deliveryJson: JSON.stringify({ dispatchingAt: at, acceptedAt: at, queuedAt: at, outcome: 'queued', mark: 0, text: `Finished: old ${i}` }) });
  for (let i = 1; i <= 26; i++) for (const uid of ['w1', 'w2']) await run(finished.id, uid, 'idle', `${uid} pass ${i}`);
  await run(waiting.id, 'w3', 'waiting', 'answered since');
  for (let i = 1; i <= 4; i++) await run(mine.id, 'w1', 'idle', `m${i}`);
  b.set('one', 'busy');
  for (const uid of ['w1', 'w2']) b.replies.set(uid, { text: `${uid} pass 26`, at: Date.now() });
  const next = new Scheduler(b.db, b.deps);
  await b.go(20, next);
  assert.deepEqual(b.queue('one').sort(), ['Finished: w1 pass 26', 'Finished: w2 pass 26', 'Mine: m1', 'Mine: m2', 'Mine: m3', 'Mine: m4']);
  assert.equal(b.sent.length, 6, 'nothing else was ever sent');
  const by = await b.db.jobRun.groupBy({ by: ['state'], _count: true });
  assert.deepEqual(Object.fromEntries(by.map((g) => [g.state, g._count])), { running: 6, skipped: n - 6 });
  assert.deepEqual(await b.runs(waiting.id), ['skipped: the prompt it told of is gone']);
});

test('scheduler: after a restart a worker on a machine not heard from yet is still told of once it is', async (t) => {
  const b = await busyBed(t);
  b.add('one');
  b.add('far', 'one');
  const waiting = await b.watch('one', 'waiting');
  b.deps.away = (uid) => uid === 'far';
  await b.go(2);
  b.set('one', 'waiting', 'a prompt of its own');
  b.set('far', 'waiting', 'push');
  await b.go();
  const far = b.sessions.get('far')!;
  b.sessions.delete('far');
  b.set('one', 'idle');
  const next = new Scheduler(b.db, b.deps);
  await b.go(6, next);
  assert.deepEqual(b.took('one'), [], 'not known to be so');
  b.sessions.set('far', far);
  await b.go(6, next);
  assert.deepEqual(b.took('one'), ['Waiting: push']);
  assert.deepEqual(await b.runs(waiting.id), ['succeeded']);
});

test('scheduler: a Chief hears of its own workers’ prompts only: not another Chief’s workers’, not a session nobody supervises', async () => {
  const b = await chiefBed();
  await b.watch('waiting', 'Waiting: {{trigger.session}}');
  for (const uid of ['theirs', 'nobodys']) b.add(uid);
  const windows = () => b.windows().map((w) => (w.uid === 'theirs' ? { ...w, supervision: { role: 'worker', managedBy: 'other-chief', space: 'Ops' } } : w.uid === 'nobodys' ? { ...w, supervision: undefined } : w) as WindowView);
  const settle = async () => {
    for (let i = 0; i < 6; i++) {
      await b.sched.tick(windows());
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  await settle();
  for (const uid of ['theirs', 'nobodys']) b.set(uid, 'waiting');
  await settle();
  assert.deepEqual(b.told(), []);
  b.set('w1', 'waiting');
  await settle();
  assert.deepEqual(b.told(), ['Waiting: w1']);
});

test('scheduler: a start another machine never answered for is asked about as the same run, never started as a new one', async () => {
  const b = await bed();
  const asked: string[] = [];
  let say: 'lost' | 'away' | 'broken' | 'never' | 'started' = 'lost';
  const error = (code: string) => Object.assign(new Error(`mac: ${code}`), { code });
  const real = b.deps.launch;
  b.deps.away = (uid) => b.sessions.has(uid);
  b.deps.launch = async (o) => {
    asked.push(o.id);
    if (say === 'lost') throw error('launch_uncertain');
    if (say === 'away') throw error('host_unavailable');
    if (say === 'broken') throw new Error('database is locked');
    if (say === 'never') { b.sessions.delete(o.uid); throw error('host_unavailable'); }
    return real(o);
  };
  const go = async (name: string) => (await b.sched.runNow((await b.sched.create({ name, action: { ...launchAction, hostId: 'mac' }, trigger: { kind: 'manual' }, policy: { retries: 1, backoffSeconds: 0 }, createdBy: 'device:Mac' })).id)).id;
  const later = async (id: string) => {
    const d = JSON.parse((await b.db.jobRun.findUniqueOrThrow({ where: { id } })).deliveryJson);
    await b.db.jobRun.update({ where: { id }, data: { deliveryJson: JSON.stringify({ ...d, unsureAt: 1 }) } });
    await b.settle();
  };
  const run = await go('lost');
  await b.settle();
  assert.equal((await b.sched.run(run)).state, 'running');
  say = 'away';
  await later(run);
  assert.equal((await b.sched.run(run)).error, 'mac: host_unavailable', 'still away: still not known');
  say = 'broken';
  await later(run);
  assert.equal((await b.sched.run(run)).state, 'running', 'this ah couldn’t ask: that’s no answer');
  say = 'started';
  await later(run);
  assert.deepEqual([(await b.sched.run(run)).state, (await b.sched.run(run)).error], ['succeeded', null]);
  assert.deepEqual([new Set(asked).size, b.launched.length], [1, 1], 'one name throughout');

  // Nobody ever says: yours to decide, not a new start.
  say = 'lost';
  asked.length = 0;
  const silent = await go('silent');
  await b.settle();
  await b.db.jobRun.update({ where: { id: silent }, data: { startedAt: 1 } });
  await later(silent);
  assert.equal((await b.sched.run(silent)).state, 'uncertain');
  assert.deepEqual([...new Set(asked)], [silent]);

  // It says it never did: that's a failure like any other, and the next try is a new run.
  asked.length = 0;
  say = 'never';
  await go('never');
  await b.settle();
  assert.equal(new Set(asked).size, 2);
});

// Reported in review (2026-12-20): the job was edited while the first answer was out, and the same
// run then said the new words to another session.
test('scheduler: a job changed while a run is out is changed for its next run; this one asks for what it asked', async () => {
  const b = await bed();
  const error = (code: string) => Object.assign(new Error(`mac: ${code}`), { code });
  const asked: Array<{ id: string; to: string; text: string; hostId?: string; name?: string }> = [];
  let lost = true;
  const { launch, send } = b.deps;
  b.deps.away = (uid) => b.sessions.has(uid);
  b.deps.launch = async (o) => {
    asked.push({ id: o.id, to: o.uid, text: o.prompt, hostId: o.hostId, name: o.name });
    if (lost) throw error('launch_uncertain');
    return launch(o);
  };
  b.deps.send = async (uid, text, id, actor, by) => {
    asked.push({ id, to: uid, text });
    if (lost) throw error('host_lost');
    return send(uid, text, id, actor, by);
  };
  for (const uid of ['A', 'B']) b.sessions.set(uid, { uid, status: 'idle', queue: [], transcript: [] });
  const manual = (name: string, action: object) => b.sched.create({ name, action, trigger: { kind: 'manual' }, policy: { retries: 2, backoffSeconds: 0 }, createdBy: 'device:Mac' });
  const soon = async (id: string, s = b.sched) => {
    const d = JSON.parse((await b.db.jobRun.findUniqueOrThrow({ where: { id } })).deliveryJson);
    await b.db.jobRun.update({ where: { id }, data: { deliveryJson: JSON.stringify({ ...d, unsureAt: 1 }) } });
    await b.settle(s);
  };

  // A message, edited to another session and other words, with what it quotes changed too.
  const quoted = await manual('Quoted', { kind: 'send', target: 'B', text: 'first' });
  lost = false;
  await b.sched.runNow(quoted.id);
  await b.settle();
  lost = true;
  asked.length = 0;
  const tell = await manual('Tell', { kind: 'send', target: 'A', text: `Original {{job:${quoted.id}.reply}}` });
  const told = (await b.sched.runNow(tell.id)).id;
  await b.settle();
  assert.equal(await b.sched.unanswered('A'), true);
  await b.sched.update(tell.id, { by: 'device:Mac', action: { kind: 'send', target: 'B', text: 'Next' } });
  await b.sched.update(quoted.id, { by: 'device:Mac', action: { kind: 'send', target: 'B', text: 'second' } });
  lost = false;
  await b.sched.runNow(quoted.id);
  await b.settle();
  await soon(told);
  const mine = asked.filter((x) => x.id === told);
  assert.ok(mine.length > 1);
  assert.deepEqual([...new Set(mine.map((x) => `${x.to}: ${x.text}`))], ['A: Original Got: first']);
  assert.deepEqual([(await b.sched.run(told)).state, await b.sched.unanswered('A')], ['succeeded', false]);
  assert.equal('asked' in (await b.sched.run(told)).delivery, false, 'ah’s own note, not part of the answer');
  await b.sched.runNow(tell.id);
  await b.settle();
  assert.deepEqual(b.sent.slice(-1).map((x) => [x.uid, x.text]), [['B', 'Next']], 'its next run is the new one');

  // A start, its job edited into something else altogether, and ah restarted.
  lost = true;
  asked.length = 0;
  const make = await manual('Make', { ...launchAction, hostId: 'mac' });
  const made = (await b.sched.runNow(make.id)).id;
  await b.settle();
  await b.sched.update(make.id, { by: 'device:Mac', name: 'Other', action: { kind: 'send', target: 'B', text: 'Other' } });
  const restarted = new Scheduler(b.db, b.deps);
  await restarted.reconcile(b.windows());
  lost = false;
  await soon(made, restarted);
  const starts = asked.filter((x) => x.id === made);
  assert.ok(starts.length > 1);
  assert.deepEqual([...new Set(starts.map((x) => JSON.stringify({ ...x, id: '' })))], [JSON.stringify({ id: '', to: starts[0].to, text: launchAction.prompt, hostId: 'mac', name: 'Make' })]);
  assert.equal((await restarted.run(made)).state, 'succeeded', 'and its own words are what is looked for there');

  // Never answered, and you say to send it again: that message, not the job's new one.
  lost = true;
  const gone = await manual('Gone', { kind: 'send', target: 'A', text: 'This one' });
  const silent = (await b.sched.runNow(gone.id)).id;
  await b.settle();
  await b.sched.update(gone.id, { by: 'device:Mac', action: { kind: 'send', target: 'B', text: 'Not this' } });
  await b.db.jobRun.update({ where: { id: silent }, data: { startedAt: 1 } });
  await soon(silent);
  assert.equal((await b.sched.run(silent)).state, 'uncertain');
  lost = false;
  await b.sched.resolveUncertain(silent, { resend: true });
  await b.settle();
  assert.deepEqual(b.sent.slice(-1).map((x) => [x.uid, x.text]), [['A', 'This one']]);
});

test('scheduler: a job edited while the session it started is at work is still seen to finish, and not started again', async () => {
  const b = await bed();
  let finish = () => {};
  b.setBehave((s, text) => {
    s.status = 'busy';
    finish = () => void (s.transcript.push({ role: 'user', text, at: Date.now() }, { role: 'assistant', text: 'All good', at: Date.now() }), (s.status = 'idle'));
  });
  const job = await b.sched.create({ name: 'Nightly', action: launchAction, trigger: { kind: 'manual' }, policy: { retries: 2, backoffSeconds: 0 }, createdBy: 'device:Mac' });
  const run = (await b.sched.runNow(job.id)).id;
  await b.settle();
  await b.sched.update(job.id, { by: 'device:Mac', action: { ...launchAction, prompt: 'Something else' } });
  finish();
  await b.settle();
  const r = await b.sched.run(run);
  assert.deepEqual([r.state, r.outcome.reply, b.launched.length], ['succeeded', 'All good', 1]);
});

test('scheduler: what was done and couldn’t be written down is written later, not done again', async () => {
  const b = await bed();
  let locked = false;
  const self = b.sched as unknown as { setRun: (id: string, data: { deliveryJson?: string }) => Promise<unknown> };
  const real = self.setRun.bind(b.sched);
  // Only the note that it was accepted is refused, so a failure could be written.
  self.setRun = async (id, data) => { if (locked && data.deliveryJson?.includes('"acceptedAt"')) throw new Error('database is locked'); return real(id, data); };
  b.sessions.set('A', { uid: 'A', status: 'idle', queue: [], transcript: [] });
  const runs: string[] = [];
  const warn = console.warn;
  console.warn = () => {};
  for (const action of [launchAction, { kind: 'send', target: 'A', text: 'Only once' }]) {
    locked = true;
    const job = await b.sched.create({ name: 'n', action, trigger: { kind: 'manual' }, policy: { retries: 3, backoffSeconds: 0 }, createdBy: 'device:Mac' });
    runs.push((await b.sched.runNow(job.id)).id);
    await b.settle();
    assert.equal((await b.sched.run(runs.at(-1)!)).state, 'running');
    locked = false;
    await b.settle();
    assert.equal((await b.sched.get(job.id)).runs.length, 1);
  }
  console.warn = warn;
  assert.deepEqual(await Promise.all(runs.map(async (r) => (await b.sched.run(r)).state)), ['succeeded', 'succeeded']);
  assert.deepEqual([b.launched.length, b.sent.map((x) => x.text)], [1, [launchAction.prompt, 'Only once']]);
});

test('scheduler: your yes is to what the decision put to you, whatever the job says by then', async () => {
  const b = await bed();
  const started: string[] = [];
  const { launch } = b.deps;
  b.deps.launch = async (o) => (started.push(`${o.hostId ?? 'here'}: ${o.prompt}`), launch(o));
  const on = (hostId: string | undefined, prompt: string) => ({ ...launchAction, prompt, ...(hostId ? { hostId } : {}) });
  const job = await b.sched.create({ name: 'Start there', action: { kind: 'decide', title: 'Start A on the Mac?', then: on('mac', 'A') }, trigger: { kind: 'manual' }, createdBy: 'device:Mac' });
  const run = await b.sched.runNow(job.id);
  await b.settle();
  await b.sched.update(job.id, { by: 'device:Mac', action: { kind: 'decide', title: 'Start B here?', then: on(undefined, 'B') } });
  // After a restart too.
  const later = new Scheduler(b.db, b.deps);
  await b.settle(later);
  assert.deepEqual(later.state().waiting.map((w) => w.title), ['Start A on the Mac?']);
  await later.decide(run.id, { approve: true });
  await b.settle(later);
  assert.deepEqual([started, (await later.run(run.id)).state], [['mac: A'], 'succeeded']);
  const next = await later.runNow(job.id);
  await b.settle(later);
  await later.decide(next.id, { approve: true });
  assert.equal(started.at(-1), 'here: B', 'the next one is what the job says now');

  // A message that was to go to a session started again since goes to it as it is now.
  for (const uid of ['old', 'new']) b.sessions.set(uid, { uid, status: 'idle', queue: [], transcript: [] });
  const send = await later.create({ name: 'Tell it', action: { kind: 'decide', title: 'Tell it?', then: { kind: 'send', target: 'old', text: 'go' } }, trigger: { kind: 'manual' }, createdBy: 'device:Mac' });
  const tell = await later.runNow(send.id);
  await b.settle(later);
  await later.rekey('old', 'new');
  await later.decide(tell.id, { approve: true });
  assert.deepEqual(b.sent.at(-1), { uid: 'new', text: 'go', id: tell.id });
});

test('scheduler: work for another machine can’t be started here by an older ah, and this machine by its own id is none', async () => {
  const b = await bed();
  b.deps.self = () => 'hub';
  const make = (action: object) => b.sched.create({ name: 'n', action, trigger: { kind: 'manual' }, createdBy: 'device:Mac' });
  const there = { ...launchAction, hostId: 'mac' };
  for (const [action, kind] of [[there, 'launch-on'], [{ kind: 'decide', title: 'Go?', then: there }, 'launch-on'], [{ ...launchAction, hostId: 'hub' }, 'launch']] as const) {
    const job = await make(action);
    const kept = JSON.parse((await b.db.job.findUniqueOrThrow({ where: { id: job.id } })).actionJson);
    const run = kept.then ?? kept;
    assert.equal(run.kind, kind);
    // An older ah takes what isn't a launch for a message, to that session.
    if (kind === 'launch-on') assert.equal(await b.deps.resolveTarget(run.target), null);
    const { hostId, ...plain } = launchAction as { hostId?: string };
    assert.deepEqual((await b.sched.get(job.id)).action, kind === 'launch' ? plain : action, 'as it was asked for');
    assert.equal((await b.sched.update(job.id, { by: 'device:Mac', name: 'm' })).name, 'm');
  }
});

test('scheduler: a start that never reached the other machine is tried again as a new one', async () => {
  const b = await bed();
  const asked: string[] = [];
  const { launch } = b.deps;
  b.deps.away = (uid) => b.sessions.has(uid);
  b.deps.launch = async (o) => {
    asked.push(o.id);
    if (asked.length === 1) throw Object.assign(new Error('stopped answering'), { code: 'launch_uncertain', status: 504 });
    if (asked.length === 2) throw Object.assign(new Error('it never reached mac'), { code: 'never_started', status: 503 });
    return launch(o);
  };
  const job = await b.sched.create({ name: 'There', action: { ...launchAction, hostId: 'mac' }, trigger: { kind: 'manual' }, policy: { retries: 1, backoffSeconds: 0 }, createdBy: 'device:Mac' });
  const run = await b.sched.runNow(job.id);
  await b.settle();
  const row = await b.db.jobRun.findUniqueOrThrow({ where: { id: run.id } });
  await b.db.jobRun.update({ where: { id: run.id }, data: { deliveryJson: JSON.stringify({ ...JSON.parse(row.deliveryJson), unsureAt: 1 }) } });
  await b.settle();
  assert.equal((await b.sched.run(run.id)).state, 'failed');
  assert.deepEqual([asked[0] === asked[1], asked[2] !== asked[0], b.launched.length, (await b.sched.get(job.id)).lastRun!.state], [true, true, 1, 'succeeded']);
});

test('scheduler: messages waiting on another machine keep a session busy, and one of them isn’t delivered yet', async () => {
  const b = await bed();
  b.sessions.set('far', { uid: 'far', status: 'idle', queue: [], transcript: [] });
  b.deps.hasTranscript = () => false;
  b.deps.readTranscript = async () => null;
  let queued = 1;
  const pass = async () => {
    for (let i = 0; i < 8; i++) {
      await b.sched.tick(b.windows().map((w) => ({ ...w, queued, host: { id: 'mac', name: 'mac', online: true, lastSeenAt: 0 } })));
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const make = (policy: object) => b.sched.create({ name: 'n', action: { kind: 'send', target: 'far', text: 'x' }, trigger: { kind: 'manual' }, policy, createdBy: 'device:Mac' });
  const skipped = await b.sched.runNow((await make({ skipIfBusy: true })).id);
  await pass();
  assert.equal((await b.sched.run(skipped.id)).state, 'skipped');
  const sent = await b.sched.runNow((await make({ until: 'delivered' })).id);
  await pass();
  assert.equal((await b.sched.run(sent.id)).state, 'running', 'still waiting there');
  queued = 0;
  await pass();
  assert.equal((await b.sched.run(sent.id)).state, 'succeeded');
});

test('scheduler: what a Chief is to be told while its machine is away is told once it’s back', async () => {
  const b = await bed();
  for (const uid of ['chief', 'worker']) b.sessions.set(uid, { uid, status: 'idle', queue: [], transcript: [] });
  const { send } = b.deps;
  let away = true;
  b.deps.away = (uid) => uid === 'chief';
  b.deps.send = async (...a) => {
    if (away) throw Object.assign(new Error('mac is unavailable. Nothing was sent.'), { code: 'host_unavailable', status: 503 });
    return send(...a);
  };
  const wake = await b.sched.create({ name: 'Wakes', action: { kind: 'send', target: 'chief', text: 'worker ended' }, trigger: { kind: 'session', uid: 'worker', on: 'ended' }, policy: { ifLive: true, skipIfBusy: true }, createdBy: 'system:chief:chief' });
  await b.settle();
  b.sessions.get('worker')!.ended = true;
  await b.settle();
  const run = async () => (await b.sched.get(wake.id)).lastRun!;
  assert.deepEqual([(await run()).state, (await run()).error], ['eligible', 'mac is unavailable. Nothing was sent.']);
  const soon = async () => void (await b.db.jobRun.updateMany({ data: { scheduledFor: 1 } }));
  // Changed while it waits: that's for its next run (found in review: it went to the new session, in the new words).
  const told = await b.sched.create({ name: 'Tells', action: { kind: 'send', target: 'chief', text: 'Original' }, trigger: { kind: 'manual' }, createdBy: 'device:Mac' });
  await b.sched.runNow(told.id);
  await b.settle();
  assert.equal((await b.sched.get(told.id)).lastRun!.state, 'eligible');
  await b.sched.update(told.id, { by: 'device:Mac', action: { kind: 'send', target: 'worker', text: 'Next' } });
  away = false;
  const at = (await run()).scheduledFor - Math.floor(Date.now() / 1000);
  assert.ok(at > 5, 'not asked of it all the time');
  await soon();
  await b.settle();
  assert.deepEqual([(await run()).state, b.sent.map((x) => `${x.uid}: ${x.text}`).sort()], ['succeeded', ['chief: Original', 'chief: worker ended']]);

  // A schedule's is for its time: the next one comes.
  away = true;
  const beat = await b.sched.create({ name: 'Beat', action: { kind: 'send', target: 'chief', text: 'tick' }, trigger: { kind: 'every', seconds: 60 }, createdBy: 'device:Mac' });
  await b.db.job.update({ where: { id: beat.id }, data: { nextRunAt: 1 } });
  await b.settle();
  assert.equal((await b.sched.get(beat.id)).lastRun!.state, 'failed');
});

test('scheduler: what a session set to be said to itself is ah’s word; to another session, or a job of yours, it isn’t', async () => {
  const b = await bed();
  for (const uid of ['w1', 'w2']) b.sessions.set(uid, { uid, status: 'idle', queue: [], transcript: [] });
  const say = async (createdBy: string, target: string, text: string) => {
    const job = await b.sched.create({ name: text, action: { kind: 'send', target, text }, trigger: { kind: 'manual' }, createdBy });
    await b.sched.runNow(job.id);
    await b.settle();
    return b.sent.find((x) => x.text === text)?.from;
  };
  assert.deepEqual(await say('session:w1', 'w1', 'Look at the build'), { kind: 'event', event: 'scheduled', session: 'w1', title: 'Agent House', by: 'ah' });
  assert.deepEqual(await say('session:w1', 'w2', 'Look at mine'), { kind: 'message', session: 'w1' }, 'that session’s message');
  assert.equal(await say('device:Mac', 'w1', 'Every morning: triage'), undefined, 'your own words');
  // Whoever last changed what it says is whose words they are; its name or its times changed, they stay.
  const reworded = async (createdBy: string, by: string, text: string) => {
    const job = await b.sched.create({ name: text, action: { kind: 'send', target: 'w1', text: 'Before' }, trigger: { kind: 'manual' }, createdBy });
    await b.sched.update(job.id, { by, action: { kind: 'send', target: 'w1', text } });
    await b.sched.update(job.id, { by: 'device:Mac', name: 'Renamed' });
    assert.deepEqual(await b.sched.madeBy(job.id), { createdBy, wordsBy: by });
    await b.sched.runNow(job.id);
    await b.settle();
    return b.sent.find((x) => x.text === text)?.from as { kind?: string; event?: string; by?: string; session?: string } | undefined;
  };
  assert.equal((await reworded('device:Mac', 'local', 'Reworded by nobody known'))?.event, 'unknown');
  assert.equal((await reworded('session:w1', 'token:script', 'A reminder reworded'))?.event, 'unknown', 'never as ah’s own word');
  assert.deepEqual(await reworded('session:w1', 'session:w2', 'Reworded by another'), { kind: 'message', session: 'w2' });
  assert.equal(await reworded('session:w1', 'device:Mac', 'Reworded by you'), undefined);
  // What follows a decision of yours says so, and which.
  const job = await b.sched.create({ name: 'Ship', action: { kind: 'decide', title: 'Ship it?', then: { kind: 'send', target: 'w1', text: 'Go: ship it' } }, trigger: { kind: 'manual' }, createdBy: 'session:w1' });
  await b.sched.runNow(job.id);
  await b.settle();
  const run = b.sched.state().waiting[0].runId;
  await b.sched.decide(run, { approve: true }, true);
  await b.settle();
  assert.deepEqual(b.sent.find((x) => x.text === 'Go: ship it')?.from, { kind: 'event', event: 'decided', question: 'Ship it?', run, session: 'w1', title: 'Agent House', by: 'ah' });
  // …and one by nobody ah can name doesn't say it was yours.
  await b.sched.runNow(job.id);
  await b.settle();
  const other = b.sched.state().waiting[0].runId;
  b.sent.length = 0;
  await b.sched.decide(other, { approve: true });
  await b.settle();
  assert.equal((b.sent.find((x) => x.text === 'Go: ship it')?.from as { event?: string } | undefined)?.event, 'answered');
});

test('scheduler: an answer told in plain words before ah signed them is known by its run, and only by it', async () => {
  const b = await bed();
  b.sessions.set('w1', { uid: 'w1', status: 'idle', queue: [], transcript: [] });
  const { run } = await b.sched.ask({ question: 'Which database?', options: ['Postgres', 'SQLite'], createdBy: 'session:w1' });
  await b.sched.decide(run.id, { choice: 'SQLite', note: 'one file' });
  await b.settle();
  // As main at 433d3458b kept and typed it.
  const said = `[ah] The user answered your question ${run.id} ("Which database?"): SQLite\nThey added: one file`;
  const row = await b.db.jobRun.findUniqueOrThrow({ where: { id: run.id } });
  const kept = JSON.parse(row.deliveryJson);
  delete kept.asked.from;
  kept.asked.action.text = said;
  await b.db.jobRun.update({ where: { id: run.id }, data: { deliveryJson: JSON.stringify(kept) } });
  const line = (text: string) => ADAPTERS.claude({ type: 'user', uuid: 'u', timestamp: '2026-12-01T10:00:00Z', message: { role: 'user', content: text } }, 1)!;
  assert.equal(line(said).from, undefined, 'until it’s looked up');
  recallPlain(await b.sched.toldPlainly());
  const entry = line(said);
  // Kept from before ah knew who decided: it isn't said to be yours.
  assert.deepEqual([entry.from, entry.parts], [{ kind: 'event', event: 'answered', question: 'Which database?', run: run.id, session: 'w1', title: 'Agent House', by: 'ah' }, [{ type: 'text', text: 'SQLite\n\nNote: one file' }]]);
  // Still queued as ah was updated, it's found where it went in, and not typed again.
  assert.deepEqual(linesFor(said), [run.id, 'SQLite', 'Note:onefile']);
  for (const other of [said.replace('SQLite', 'Postgres'), said.replace(run.id, 'jr-00000000'), `${said}\nAnd one more thing`]) assert.equal(line(other).from, undefined, other);
});

// ---------- a try that ends before its message is seen to arrive

type Waiting = { retries?: number; timeout?: number; away?: boolean; /** An older ah there, that doesn't say how far a message got. */ older?: boolean; noTranscript?: boolean };
/**
 * A session at work, with a queue as ah's is: what's sent waits in its list, is typed in, and is in the conversation
 * a while after. It holds an id once and types it once (queue.test.ts, and test/started-not-finished on a real host).
 */
async function waitingBed(t: TestContext, o: Waiting = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-27T06:00:00Z') });
  t.after(() => t.mock.timers.reset());
  const b = await bed();
  const s: FakeSession = { uid: 'one', status: 'busy', queue: [], transcript: [] };
  b.sessions.set('one', s);
  const words = new Map<string, string>();
  const typed = new Map<string, number>();
  const heard: string[] = [];
  const known = (id: string) => s.queue.includes(id) || typed.has(id) || heard.includes(id);
  b.deps.send = async (target, text, id) => {
    if (!known(id)) {
      words.set(id, text);
      s.queue.push(id);
    }
    s.ended = false;
    return { outcome: s.queue.includes(id) ? 'queued' : 'delivered', uid: target };
  };
  // Of another machine's queue only how many wait is known.
  b.deps.queueIds = (uid) => (o.away ? [] : (b.sessions.get(uid)?.queue ?? []));
  b.deps.waits = (uid, id) => !o.away && uid === 'one' && (s.queue.includes(id) || typed.has(id));
  b.deps.away = (uid) => !!o.away && uid === 'one';
  // Its own machine says how far a message got.
  const went = (id: string): Went => (s.queue.includes(id) ? 'waits' : !typed.has(id) && !heard.includes(id) ? 'none' : s.left ? 'moved' : 'sent');
  b.deps.went = (uid, id) => (o.away || uid !== 'one' ? 'none' : went(id));
  const { readTranscript } = b.deps;
  if (o.away && !o.older) b.deps.readTranscript = async (uid, from, own) => ((t) => t && (own && uid === 'one' ? { ...t, went: went(own.id) } : t))(await readTranscript(uid, from, own));
  s.stands = new Map();
  b.deps.unqueue = (uid, id) => {
    const q = b.deps.queueIds(uid);
    if (!q.includes(id)) return false;
    q.splice(q.indexOf(id), 1);
    return true;
  };
  if (o.noTranscript) b.deps.hasTranscript = () => false;
  const windows = (): WindowView[] => b.windows().map((w) => (w.uid === 'one' ? ({ ...w, queued: s.queue.length, ...(o.away ? { host: { id: 'mac', name: 'mac' } } : {}) } as WindowView) : w));
  let sched = b.sched;
  /** The conversation has message `id` now. */
  const lands = (id: string) => {
    heard.push(id);
    s.stands!.set(id, s.transcript.push({ role: 'user', text: words.get(id)!, at: Date.now() }) - 1);
  };
  /** Time goes on, a pass a second: what was typed in is in the conversation once its time has come, and answered at once. */
  const go = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      t.mock.timers.setTime(Date.now() + 1000);
      for (const [id, due] of typed) {
        if (Date.now() < due) continue;
        typed.delete(id);
        lands(id);
        s.transcript.push({ role: 'assistant', text: 'Done', at: Date.now() });
        s.status = 'idle';
      }
      await sched.tick(windows());
      await sched.tick(windows());
    }
  };
  /** The queue goes in; the conversation has it `after` seconds later. */
  const goesIn = (after = 1) => s.queue.splice(0).forEach((id) => typed.set(id, Date.now() + after * 1000));
  const job = await b.sched.create({ name: 'Ask', action: { kind: 'send', target: 'one', text: 'Run the checks' }, trigger: { kind: 'manual' }, policy: { retries: o.retries ?? 2, backoffSeconds: 0, timeoutSeconds: o.timeout ?? 60 }, createdBy: 'device:Mac' });
  await b.sched.runNow(job.id);
  await go(1);
  assert.equal(s.queue.length, 1);
  return {
    ...b, s, go, goesIn, job, words,
    /** Its message goes in now, and its agent is at work on it: no answer yet. */
    lands: () => {
      s.queue.splice(0).forEach(lands);
      s.status = 'busy';
    },
    says: (role: FakeSession['transcript'][number]['role'], text = '') => void s.transcript.push({ role, text, at: Date.now() }),
    heard: () => heard.map((id) => words.get(id)),
    runs: async () => (await sched.get(job.id)).runs.toReversed(),
    states: async () => (await sched.get(job.id)).runs.toReversed().map((r) => r.state),
    /** ah stops, and starts again. */
    restart: async () => {
      sched = new Scheduler(b.db, b.deps);
      await sched.reconcile(windows());
    },
  };
}
const ONCE = ['Run the checks'];

/** The way to another machine: `down`, it answers nothing, and what's said there can't be read. */
function awayNet(deps: SchedulerDeps): { down: boolean } {
  const net = { down: false };
  const { send, readTranscript } = deps;
  const gone = () => Object.assign(new Error('mac isn’t answering'), { status: 503, code: 'host_unavailable' });
  deps.send = async (...a) => { if (net.down) throw gone(); return send(...a); };
  deps.readTranscript = async (...a) => { if (net.down) throw gone(); return readTranscript(...a); };
  return net;
}

test('scheduler: a message that waits in a queue past its time limit is one message at every try: the agent gets it once', async (t) => {
  const b = await waitingBed(t);
  await b.go(200);
  const runs = await b.runs();
  assert.deepEqual(runs.map((r) => [r.attempt, r.state]), [[1, 'failed'], [2, 'failed'], [3, 'failed']]);
  assert.match(runs[0].error!, /waited 1 minute in the session’s queue: it goes in when its turn comes/);
  assert.equal(b.s.queue.length, 1);
  b.goesIn();
  await b.go(5);
  assert.deepEqual(b.heard(), ONCE);
});

test('scheduler: the try that’s on when the message goes in has its answer, whichever try sent it', async (t) => {
  const b = await waitingBed(t);
  await b.go(70);
  b.goesIn();
  await b.go(5);
  assert.deepEqual([await b.states(), b.heard()], [['failed', 'succeeded'], ONCE]);
  assert.equal((await b.runs())[1].outcome.reply, 'Done');
});

test('scheduler: a message typed in as the limit passes has the limit from there on; one the agent holds longer is not sure, and sent once', async (t) => {
  for (const [after, state, alerts] of [[4, 'succeeded', []], [70, 'uncertain', ['Ask: not sure']]] as const) {
    const b = await waitingBed(t);
    await b.go(57);
    b.goesIn(after);
    await b.go(200);
    assert.deepEqual([await b.states(), b.heard(), b.words.size, b.alerts], [[state], ONCE, 1, alerts], `in the conversation ${after} s after it was typed`);
    if (state === 'uncertain') assert.match((await b.runs())[0].error!, /^its message was sent, and wasn’t seen in the conversation within 1 minute \(check the session/);
    t.mock.timers.reset();
  }
});

// The table in docs/spec/13-conductor.md: said again by itself only when it's known that it never went in.
for (const away of [false, true]) {
  const where = away ? 'there' : 'here';
  test(`scheduler: a message that was typed in and isn’t found is not sure, whatever became of it, and never said again, ${where}`, async (t) => {
    const cases: Array<[string, (b: Awaited<ReturnType<typeof waitingBed>>) => unknown, RegExp]> = [
      ['never written down', () => {}, /^its message was sent, and wasn’t seen in the conversation within 1 minute/],
      ['its conversation went on in another file', (b) => (b.s.left = true), /^its message was sent, and its conversation went on in another file before it was seen there/],
      ['its window closed', (b) => (b.s.ended = true), /^its message was sent, and the session ended before it was seen in the conversation/],
    ];
    for (const [what, then, why] of cases) {
      const b = await waitingBed(t, { away });
      const { send } = b.deps;
      let asked = 0;
      b.deps.send = async (...a) => (asked++, send(...a));
      await b.go(20);
      b.goesIn(9999);
      await b.go(3);
      then(b);
      await b.go(300);
      assert.deepEqual([await b.states(), b.alerts, asked, b.words.size], [['uncertain'], ['Ask: not sure'], 0, 1], what);
      assert.match((await b.runs())[0].error!, why, what);
      t.mock.timers.reset();
    }
  });

  test(`scheduler: a message found late, its conversation gone on in another file by then, has the turn it began, ${where}`, async (t) => {
    const b = await waitingBed(t, { away });
    await b.go(20);
    b.goesIn(25);
    b.s.left = true;
    await b.go(24);
    assert.deepEqual(await b.states(), ['running'], 'still looked for');
    await b.go(5);
    assert.deepEqual([await b.states(), (await b.runs())[0].outcome.reply, b.heard(), b.alerts], [['succeeded'], 'Done', ONCE, []]);
  });

  test(`scheduler: one that still waits as its session ends never went in: it’s said again, ${where}`, async (t) => {
    const b = await waitingBed(t, { away });
    await b.go(20);
    b.s.ended = true;
    await b.go(3);
    assert.match((await b.runs())[0].error!, /^the session ended before it took the message/);
    b.goesIn();
    await b.go(5);
    assert.deepEqual([await b.states(), b.heard(), b.words.size, b.alerts], [['failed', 'succeeded'], ONCE, 1, []]);
  });
}

test('scheduler: an older ah on another machine doesn’t say how far a message got: it’s asked for there under its id, and typed once', async (t) => {
  const b = await waitingBed(t, { away: true, older: true });
  await b.go(70);
  assert.match((await b.runs())[0].error!, /may still wait/);
  b.goesIn();
  await b.go(5);
  assert.deepEqual([(await b.states()).at(-1), b.heard(), b.words.size], ['succeeded', ONCE, 1]);
});

test('scheduler: one that arrived between two tries is answered already: the next sends nothing', async (t) => {
  const b = await waitingBed(t);
  await b.db.job.update({ where: { id: b.job.id }, data: { policyJson: JSON.stringify({ retries: 2, backoffSeconds: 60, timeoutSeconds: 60 }) } });
  await b.go(61);
  assert.deepEqual(await b.states(), ['failed', 'eligible']);
  b.goesIn();
  await b.go(80);
  assert.deepEqual([await b.states(), b.heard(), (await b.runs())[1].outcome.reply], [['failed', 'succeeded'], ONCE, 'Done']);
});

test('scheduler: the limit counts from when the agent took the message; one it took and didn’t finish isn’t sent again', async (t) => {
  const b = await waitingBed(t);
  const answered = b.deps.readTranscript;
  // At work on it: no reply yet.
  b.deps.readTranscript = async (...a) => ((r) => r && { ...r, replies: [], own: r.own && { at: r.own.at, turn: 'taken' as const } })(await answered(...a));
  await b.go(50);
  b.goesIn();
  await b.go(2);
  b.s.status = 'busy';
  await b.go(50);
  assert.deepEqual([await b.states(), b.heard()], [['running'], ONCE]);
  await b.go(15);
  assert.match((await b.runs())[0].error!, /^it didn't finish within 1 minute \(check the session/);
  await b.go(130);
  assert.deepEqual([await b.states(), b.words.size, b.heard(), b.alerts], [['uncertain'], 1, ONCE, ['Ask: not sure']]);
});

for (const what of ['paused', 'cancelled', 'given fewer tries'] as const) {
  test(`scheduler: a job ${what} in the very pass its try ends keeps its message in the queue: once, never lost`, async (t) => {
    const b = await waitingBed(t);
    await b.go(60);
    const read = b.deps.readTranscript;
    b.deps.readTranscript = async (...a) => {
      b.deps.readTranscript = read;
      if (what === 'paused') await b.sched.pause(b.job.id);
      else if (what === 'cancelled') await b.sched.cancel(b.job.id);
      else await b.db.job.update({ where: { id: b.job.id }, data: { policyJson: JSON.stringify({ retries: 0, timeoutSeconds: 60 }) } });
      return read(...a);
    };
    await b.go(1);
    assert.equal((await b.runs())[0].state, 'failed', 'that was the pass');
    await b.go(9);
    assert.equal(b.s.queue.length, 1);
    b.goesIn();
    await b.go(5);
    assert.deepEqual(b.heard(), ONCE);
  });
}

test('scheduler: ah stopped between two tries, or as the next one asks, says it once', async (t) => {
  for (const at of ['before the next is made', 'before it asks', 'once it asked'] as const) {
    const b = await waitingBed(t);
    await b.go(59);
    const cut = () => new Error('ah stopped here');
    const inner = b.sched as unknown as { createRun: () => Promise<never>; accepted: () => Promise<never> };
    const send = b.deps.send;
    if (at === 'before the next is made') inner.createRun = async () => Promise.reject(cut());
    if (at === 'before it asks') b.deps.send = () => new Promise(() => {});
    if (at === 'once it asked') b.deps.send = async (...a) => (await send(...a), new Promise(() => {}));
    void b.go(4).catch(() => {});
    for (let i = 0; i < 100 && (await b.runs())[0].state !== 'failed'; i++) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 200));
    b.deps.send = send;
    await b.restart();
    b.goesIn();
    await b.go(130);
    assert.deepEqual([b.heard(), b.s.queue.length], [ONCE, 0], at);
    t.mock.timers.reset();
  }
});

test('scheduler: on another machine the message is asked for again under its own name, also after its session ended', async (t) => {
  const b = await waitingBed(t, { away: true });
  await b.go(70);
  assert.deepEqual([(await b.states()).slice(0, 1), b.s.queue.length], [['failed'], 1]);
  assert.match((await b.runs())[0].error!, /waited 1 minute in the session’s queue/);
  b.s.ended = true;
  await b.go(3);
  b.goesIn();
  await b.go(5);
  assert.deepEqual([(await b.states()).at(-1), b.heard(), b.words.size], ['succeeded', ONCE, 1]);
});

test('scheduler: a try that fails as it asks for the waiting message leaves it to the next one', async (t) => {
  const b = await waitingBed(t);
  await b.go(50);
  const send = b.deps.send;
  b.deps.send = async () => {
    b.deps.send = send;
    throw new Error('the session couldn’t be read');
  };
  await b.go(15);
  assert.deepEqual([await b.states(), b.s.queue.length, b.words.size], [['failed', 'failed', 'running'], 1, 1]);
  b.goesIn();
  await b.go(5);
  assert.deepEqual([(await b.states()).at(-1), b.heard()], ['succeeded', ONCE]);
});

for (const back of [10, 40, 90]) {
  test(`scheduler: a message taken and answered while its machine is away has that answer once it’s back, ${back} s into the next tries`, async (t) => {
    const b = await waitingBed(t, { away: true });
    const net = awayNet(b.deps);
    await b.go(30);
    net.down = true;
    b.goesIn();
    await b.go(30 + back);
    net.down = false;
    await b.go(150);
    const last = (await b.runs()).at(-1)!;
    assert.deepEqual([last.state, last.outcome.reply, b.heard(), b.words.size], ['succeeded', 'Done', ONCE, 1]);
  });
}

test('scheduler: a job edited between two tries has its earlier message taken out of the queue, on another machine too', async (t) => {
  for (const away of [false, true]) {
    const b = await waitingBed(t, { away });
    b.deps.unqueueThere = async (uid, id) => {
      assert.equal(uid, 'one');
      b.s.queue.splice(b.s.queue.indexOf(id), 1);
    };
    await b.go(50);
    await b.sched.update(b.job.id, { by: 'device:Mac', action: { kind: 'send', target: 'one', text: 'Run the other checks' } });
    await b.go(20);
    assert.deepEqual(b.s.queue.map((id) => b.words.get(id)), ['Run the other checks'], away ? 'there' : 'here');
    b.goesIn();
    await b.go(10);
    assert.deepEqual([(await b.states()).at(-1), b.heard()], ['succeeded', ['Run the other checks']]);
    t.mock.timers.reset();
  }
});

test('scheduler: on another machine, what a session said to somebody else before the message went in is no answer to it', async (t) => {
  const b = await waitingBed(t, { away: true });
  await b.go(30);
  b.s.transcript.push({ role: 'user', text: 'Count the boats', at: Date.now() }, { role: 'assistant', text: 'Nine boats', at: Date.now() });
  await b.go(40);
  assert.deepEqual(await b.states(), ['failed', 'running']);
  // It's in the conversation before that machine says its agent is at work.
  b.lands();
  b.s.status = 'idle';
  await b.go(3);
  b.s.status = 'busy';
  await b.go(20);
  b.s.transcript.push({ role: 'assistant', text: 'All green', at: Date.now() });
  b.s.status = 'idle';
  await b.go(3);
  const last = (await b.runs()).at(-1)!;
  assert.deepEqual([last.state, last.outcome.reply], ['succeeded', 'All green']);
});

test('scheduler: an agent with no readable conversation has taken a message once it isn’t being typed in any more', async (t) => {
  const b = await waitingBed(t, { noTranscript: true });
  b.goesIn(30);
  await b.go(20);
  assert.deepEqual([await b.states(), b.words.size], [['running'], 1], 'being typed in: it may come back to the queue');
  await b.go(20);
  assert.deepEqual([await b.states(), b.words.size], [['succeeded'], 1]);
});

test('scheduler: an agent with no readable conversation that went away wasn’t seen to be done', async (t) => {
  const b = await waitingBed(t, { noTranscript: true });
  b.deps.agentGone = (w) => w.uid === 'one' && !!b.s.gone;
  b.goesIn(30);
  await b.go(20);
  b.s.gone = true;
  b.s.queue.length = 0;
  await b.go(20);
  assert.deepEqual([(await b.states()).at(-1), b.words.size, b.alerts], ['uncertain', 1, ['Ask: not sure']]);
});

test('scheduler: a job whose words changed says the new ones, and the old leave the queue only once those are in it', async (t) => {
  const b = await waitingBed(t);
  await b.go(50);
  await b.sched.update(b.job.id, { by: 'device:Mac', action: { kind: 'send', target: 'one', text: 'Run the other checks' } });
  const send = b.deps.send;
  b.deps.send = async (...a) => {
    assert.equal(b.s.queue.length, 1, 'still there');
    return send(...a);
  };
  await b.go(15);
  assert.equal(b.s.queue.length, 1);
  b.goesIn();
  await b.go(5);
  assert.deepEqual(b.heard(), ['Run the other checks']);
});

test('scheduler: a job whose message waits doesn’t take the answer another one got to the same words', async (t) => {
  const b = await waitingBed(t);
  const other = b.s.transcript;
  // Another job said the same and was answered; this one's still waits, past its limit too.
  other.push({ role: 'user', text: 'Run the checks', at: Date.now() + 1000 }, { role: 'assistant', text: 'The other one’s answer', at: Date.now() + 2000 });
  b.s.status = 'idle';
  await b.go(20);
  assert.deepEqual([await b.states(), b.s.queue.length], [['running'], 1]);
  // Once more just before the next try asks for it.
  await b.go(35);
  other.push({ role: 'user', text: 'Run the checks', at: Date.now() }, { role: 'assistant', text: 'And again', at: Date.now() });
  await b.go(20);
  assert.deepEqual([await b.states(), b.s.queue.length, b.words.size], [['failed', 'running'], 1, 1], 'asked for again, not taken for arrived');
  b.goesIn();
  await b.go(5);
  const last = (await b.runs()).at(-1)!;
  assert.deepEqual([last.state, last.outcome.reply, b.words.size, b.s.queue.length], ['succeeded', 'Done', 1, 0]);
});

test('scheduler: a message the agent wrote down late, back in the queue meanwhile, is still its own: no answer missed, nothing said twice', async (t) => {
  // How long it's back in line for with its words in the conversation already, and whether the limit passes in that time.
  for (const [back, before] of [[3, 5], [15, 50]] as const) {
    const b = await waitingBed(t);
    await b.go(before);
    // Typed in; no sign of it for a while, so it's in line again, to be typed once more.
    const [id] = b.s.queue;
    const at = b.s.transcript.push({ role: 'user', text: 'Run the checks', at: Date.now() }) - 1;
    b.says('assistant', 'Done');
    await b.go(back);
    assert.equal((await b.states()).at(-1), 'running', 'nothing is decided while it’s in line');
    // About to type it, ah sees it there: out of the queue, and not typed.
    b.s.queue.length = 0;
    b.s.stands!.set(id, at);
    b.s.status = 'idle';
    await b.go(2);
    assert.deepEqual([(await b.states()).at(-1), (await b.runs()).at(-1)!.outcome.reply, b.words.size, b.s.queue.length], ['succeeded', 'Done', 1, 0], `${back} s in line again`);
    t.mock.timers.reset();
  }
});

/** Another message there, and its answer. */
const boats = (b: Awaited<ReturnType<typeof waitingBed>>) => (b.says('user', 'Count the boats'), b.says('assistant', 'Nine boats'));
const ended = async (b: Awaited<ReturnType<typeof waitingBed>>) => ((r) => [r.state, r.outcome.reply ?? null, b.words.size])((await b.runs()).at(-1)!);

for (const away of [false, true]) {
  const where = away ? 'on another machine' : 'here';

  test(`scheduler: ${where}, an answer from before its message is never its own, whenever and however the turn ends`, async (t) => {
    for (const [tries, seconds] of [[1, 30], [2, 70]] as const) {
      const waited = async () => {
        const b = await waitingBed(t, { away });
        await b.go(seconds - 5);
        boats(b);
        await b.go(5);
        assert.equal((await b.runs()).length, tries);
        b.lands();
        return b;
      };
      // Stopped by you: not done, and not said again by itself.
      const stopped = await waited();
      await stopped.go(4);
      stopped.says('cut');
      stopped.s.status = 'idle';
      await stopped.go(90);
      assert.deepEqual(await ended(stopped), ['uncertain', null, 1], `stopped, try ${tries}`);
      assert.match((await stopped.runs()).at(-1)!.error!, /stopped before it was done \(check the session, then send again or leave it\)/);
      t.mock.timers.reset();
      // Its machine says it's at rest for a while, though the agent is about to begin.
      const slow = await waited();
      slow.s.status = 'idle';
      await slow.go(12);
      assert.equal((await slow.states()).at(-1), 'running');
      slow.s.status = 'busy';
      await slow.go(5);
      slow.says('assistant', 'All green');
      slow.s.status = 'idle';
      await slow.go(3);
      assert.deepEqual(await ended(slow), ['succeeded', 'All green', 1], `slow to begin, try ${tries}`);
      t.mock.timers.reset();
      // The session ends in its turn, with some of the work done: not said again by itself.
      const cut = await waited();
      cut.says('assistant', 'I’ll look');
      cut.says('tool', 'ls');
      await cut.go(4);
      cut.s.ended = true;
      await cut.go(90);
      assert.deepEqual(await ended(cut), ['uncertain', null, 1], `ended, try ${tries}`);
      assert.match((await cut.runs()).at(-1)!.error!, /^the session ended before its turn finished \(check the session/);
      t.mock.timers.reset();
    }
  });

  test(`scheduler: ${where}, an answer to a message after its own isn’t taken for its own`, async (t) => {
    // Answered, then you ask something else before ah looks: its own answer.
    const own = await waitingBed(t, { away });
    await own.go(30);
    own.lands();
    own.says('assistant', 'All green');
    boats(own);
    own.s.status = 'idle';
    await own.go(3);
    assert.deepEqual(await ended(own), ['succeeded', 'All green', 1]);
    t.mock.timers.reset();
    // The session doesn't rest: another turn has begun, so this one's answer is all there'll be.
    const busy = await waitingBed(t, { away });
    await busy.go(30);
    busy.lands();
    busy.says('assistant', 'All green');
    await busy.go(3);
    assert.deepEqual(await ended(busy), ['running', null, 1]);
    busy.says('user', 'Count the boats');
    await busy.go(2);
    assert.deepEqual([busy.s.status, ...(await ended(busy))], ['busy', 'succeeded', 'All green', 1]);
  });

  test(`scheduler: ${where}, other messages in the same turn don’t keep it from being done: the turn’s last words answer it too, and it says so`, async (t) => {
    // They come at once, or while it's at work.
    for (const before of [[], [['assistant', 'I’ll look'], ['tool', 'ls']]] as const) {
      const b = await waitingBed(t, { away });
      await b.go(30);
      b.lands();
      for (const [role, text] of before) b.says(role, text);
      for (const text of ['Count the boats', 'Feed the cat', 'Close the door']) {
        b.says('user', text);
        await b.go(3);
        b.says('tool', 'ls');
      }
      b.says('assistant', 'All three, and the checks are green');
      await b.go(3);
      assert.equal((await b.states()).at(-1), 'running', 'at work still');
      b.s.status = 'idle';
      await b.go(3);
      assert.deepEqual(await ended(b), ['succeeded', 'All three, and the checks are green', 1], `${before.length} before them`);
      assert.deepEqual([(await b.runs()).at(-1)!.outcome.shared, b.alerts, b.sched.state().uncertain], [true, [], []]);
      t.mock.timers.reset();
      // Stopped after such a message.
      const stopped = await waitingBed(t, { away });
      await stopped.go(30);
      stopped.lands();
      for (const [role, text] of before) stopped.says(role, text);
      stopped.says('user', 'Count the boats');
      stopped.says('tool', 'ls');
      stopped.says('assistant', 'Seven so far');
      stopped.says('tool', 'ls');
      await stopped.go(3);
      stopped.says('cut');
      stopped.s.status = 'idle';
      await stopped.go(90);
      assert.deepEqual(await ended(stopped), ['uncertain', null, 1], `stopped, ${before.length} before it`);
      assert.deepEqual(stopped.sched.state().uncertain.map((u) => u.why), [(await stopped.runs()).at(-1)!.error]);
      assert.deepEqual(stopped.alerts, ['Ask: not sure']);
      t.mock.timers.reset();
    }
  });

  test(`scheduler: ${where}, words from the middle of a turn are no answer while it goes on, nor is what an error said`, async (t) => {
    // Its machine still says it's at rest, though it's at work.
    const slow = await waitingBed(t, { away });
    await slow.go(30);
    slow.lands();
    slow.says('assistant', 'I’ll look');
    slow.says('tool', 'ls');
    slow.s.status = 'idle';
    await slow.go(6);
    slow.says('tool', 'cat');
    await slow.go(6);
    assert.equal((await slow.states()).at(-1), 'running');
    slow.says('assistant', 'All green');
    await slow.go(2);
    assert.deepEqual(await ended(slow), ['succeeded', 'All green', 1]);
    t.mock.timers.reset();
    // It ends without a word: done, and no answer is claimed.
    const silent = await waitingBed(t, { away });
    await silent.go(30);
    silent.lands();
    silent.says('tool', 'ls');
    silent.s.status = 'idle';
    await silent.go(14);
    assert.deepEqual(await ended(silent), ['succeeded', null, 1]);
    t.mock.timers.reset();
    // A usage limit: neither its notice nor what was said before is the answer. It goes on, and then it's done.
    const limited = await waitingBed(t, { away, retries: 0 });
    await limited.go(30);
    limited.lands();
    limited.says('assistant', 'I’ll look');
    limited.says('tool', 'ls');
    limited.says('error', 'You’ve hit your limit');
    limited.s.status = 'idle';
    await limited.go(20);
    assert.equal((await limited.states()).at(-1), 'running');
    limited.says('assistant', 'All green');
    await limited.go(2);
    assert.deepEqual(await ended(limited), ['succeeded', 'All green', 1]);
  });

  test(`scheduler: ${where}, an agent that goes away in the middle of its turn leaves the run not sure, resumed by hand or not; a quiet command doesn’t`, async (t) => {
    const at = async (...lines: Array<[FakeSession['transcript'][number]['role'], string]>) => {
      const b = await waitingBed(t, { away });
      await b.go(30);
      b.lands();
      for (const [role, text] of lines) b.says(role, text);
      b.s.status = 'idle';
      return b;
    };
    // A command that says nothing for long: the session looks at rest, and it's awaited.
    const quiet = await at(['call', 'make']);
    await quiet.go(25);
    assert.deepEqual(await ended(quiet), ['running', null, 1]);
    quiet.says('tool', 'make');
    quiet.says('assistant', 'All green');
    await quiet.go(2);
    assert.deepEqual(await ended(quiet), ['succeeded', 'All green', 1]);
    t.mock.timers.reset();
    // It crashed in one, its shell still there; or after it had said something.
    for (const lines of [[['call', 'make']], [['assistant', 'I’ll look'], ['call', 'make']], [['call', 'make'], ['tool', 'make']], []] as const)
      for (const resumed of [false, true]) {
        const b = await at(...lines.map(([r, x]): [typeof r, string] => [r, x]));
        b.s.gone = true;
        await b.go(5);
        if (resumed) b.s.gone = false;
        assert.equal((await b.states()).at(-1), 'running', 'it may be about to go on');
        await b.go(8);
        const why = `${lines.map(([r]) => r).join(', ')}${resumed ? ', resumed by hand' : ''}`;
        assert.deepEqual([...(await ended(b)), b.alerts], ['uncertain', null, 1, ['Ask: not sure']], why);
        assert.match((await b.runs()).at(-1)!.error!, /its agent went away in the middle of its turn/);
        t.mock.timers.reset();
      }
    // A pass that caught the window half way.
    const blink = await at(['call', 'make']);
    blink.s.gone = true;
    await blink.go(1);
    blink.s.gone = false;
    await blink.go(20);
    assert.deepEqual(await ended(blink), ['running', null, 1]);
    t.mock.timers.reset();
    // Quit once it had ended its turn: that's done.
    const quit = await at(['assistant', 'All green'], ['end', '']);
    quit.s.gone = true;
    await quit.go(2);
    assert.deepEqual(await ended(quit), ['succeeded', 'All green', 1]);
    t.mock.timers.reset();
    // ah starts it again and has it go on: its answer then is this one's.
    const back = await at(['call', 'make']);
    back.s.gone = true;
    back.s.recovery = { state: 'scheduled', auto: true } as WindowView['recovery'];
    await back.go(20);
    back.s.gone = false;
    back.s.recovery = { state: 'resuming', auto: true } as WindowView['recovery'];
    await back.go(15);
    assert.equal((await back.states()).at(-1), 'running');
    back.says('user', 'Continue where you left off.');
    back.s.transcript.at(-1)!.from = { kind: 'event', by: 'ah', event: 'continue', session: 'one' };
    back.s.recovery = null;
    await back.go(12);
    back.says('assistant', 'All green');
    await back.go(2);
    assert.deepEqual(await ended(back), ['succeeded', 'All green', 1]);
    t.mock.timers.reset();
    // It wasn't to go on by itself, or ah gave up on it.
    const given = await at(['call', 'make']);
    given.s.gone = true;
    given.s.recovery = { state: 'recoverable', auto: false } as WindowView['recovery'];
    await given.go(12);
    assert.equal((await given.states()).at(-1), 'uncertain');
  });

  test(`scheduler: ${where}, once an error broke its turn off, the answer to somebody else is never its own`, async (t) => {
    for (const goesOn of [false, true]) {
      const b = await waitingBed(t, { away, retries: 0 });
      await b.go(30);
      b.lands();
      b.says('call', 'make');
      b.says('tool', 'make');
      b.says('error', 'Please run /login');
      b.s.status = 'idle';
      await b.go(20);
      assert.equal((await b.states()).at(-1), 'running', 'it may go on');
      if (goesOn) {
        b.says('user', 'Continue where you left off.');
        b.s.transcript.at(-1)!.from = { kind: 'event', by: 'ah', event: 'continue', session: 'one' };
      }
      boats(b);
      await b.go(3);
      assert.deepEqual([...(await ended(b)), b.alerts], ['uncertain', null, 1, ['Ask: not sure']], goesOn ? 'yours right behind ah’s own go-on' : 'yours after the error');
      assert.match((await b.runs()).at(-1)!.error!, /its turn broke off, and another message came before it went on/);
      t.mock.timers.reset();
    }
  });

  test(`scheduler: ${where}, what its agent has taken is never said again by itself: its window closed, over its time limit, or gone on in another file`, async (t) => {
    const at = async (...lines: Array<[FakeSession['transcript'][number]['role'], string]>) => {
      const b = await waitingBed(t, { away });
      await b.go(30);
      b.lands();
      for (const [role, text] of lines) b.says(role, text);
      return b;
    };
    const unsure = async (b: Awaited<ReturnType<typeof at>>, why: RegExp, what: string) => {
      await b.go(130);
      assert.deepEqual([...(await ended(b)), await b.states(), b.alerts], ['uncertain', null, 1, ['uncertain'], ['Ask: not sure']], what);
      assert.match((await b.runs())[0].error!, why, what);
      t.mock.timers.reset();
    };
    const closed = await at(['call', 'make'], ['cut', '']);
    closed.s.ended = true;
    await unsure(closed, /its turn was stopped/, 'stopped, then its window closed');
    for (const lines of [[], [['call', 'make']], [['call', 'make'], ['tool', 'make']], [['error', 'You’ve hit your limit']]] as const) {
      const b = await at(...lines.map(([r, x]): [typeof r, string] => [r, x]));
      b.s.ended = true;
      await unsure(b, /the session ended before its turn finished/, `closed after ${lines.map(([r]) => r).join(', ') || 'nothing'}`);
    }
    // Closed before it took it: that one is said again.
    const never = await waitingBed(t, { away });
    never.s.queue.length = 0;
    never.s.ended = true;
    await never.go(1);
    assert.match((await never.runs())[0].error!, /the session ended before it took the message/);
    assert.deepEqual([(await never.runs())[0].state, never.alerts], ['failed', []]);
    t.mock.timers.reset();
    await unsure(await at(['call', 'make']), /didn't finish within 1 minute/, 'a command that never ends');
    const limited = await at(['error', 'You’ve hit your limit']);
    limited.s.status = 'idle';
    await unsure(limited, /didn't finish within 1 minute/, 'a limit it never went on from');
    for (const lines of [[], [['call', 'make']], [['call', 'make'], ['tool', 'make']], [['error', 'You’ve hit your limit']]] as const) {
      const b = await at(...lines.map(([r, x]): [typeof r, string] => [r, x]));
      b.s.moved = true;
      await b.go(1);
      assert.equal((await b.states())[0], 'uncertain', 'at once: nothing more comes there');
      await unsure(b, /went on in another file/, `another file after ${lines.map(([r]) => r).join(', ') || 'nothing'}`);
    }
    // Its turn had ended by then: done.
    for (const how of ['moved', 'ended'] as const) {
      const b = await at(['assistant', 'All green'], ['end', '']);
      b.s[how] = true;
      await b.go(2);
      assert.deepEqual(await ended(b), ['succeeded', 'All green', 1], how);
      t.mock.timers.reset();
    }
  });

  test(`scheduler: ${where}, the same words said by hand are not its message, nor is their answer its own`, async (t) => {
    const b = await waitingBed(t, { away });
    await b.go(30);
    b.says('user', 'Run the checks');
    b.says('assistant', 'Yours');
    b.s.status = 'idle';
    await b.go(45);
    b.lands();
    await b.go(8);
    b.says('assistant', 'All green');
    b.s.status = 'idle';
    await b.go(3);
    assert.deepEqual(await ended(b), ['succeeded', 'All green', 1]);
  });
}

for (const away of [false, true]) {
  test(`scheduler: a message you took out of the queue ${away ? 'there' : 'here'} isn’t the one you say by hand then`, async (t) => {
    const b = await waitingBed(t, { away, retries: 0 });
    await b.go(20);
    b.s.queue.length = 0;
    b.says('user', 'Run the checks');
    b.says('assistant', 'Yours');
    b.s.status = 'idle';
    await b.go(50);
    assert.deepEqual(await ended(b), ['failed', null, 1]);
    assert.match((await b.runs())[0].error!, /^its message isn’t in the session’s queue any more, and never went in/);
  });
}

test('scheduler: an older ah on the other machine can’t say where a message stands: only what came after it was seen there is its answer', async (t) => {
  const older = async () => {
    const b = await waitingBed(t, { away: true });
    const read = b.deps.readTranscript;
    b.deps.readTranscript = (uid, from) => read(uid, from);
    await b.go(20);
    boats(b);
    await b.go(10);
    return b;
  };
  const after = await older();
  after.lands();
  await after.go(12);
  after.says('assistant', 'All green');
  after.s.status = 'idle';
  await after.go(3);
  assert.deepEqual(await ended(after), ['succeeded', 'All green', 1]);
  t.mock.timers.reset();
  // Answered before ah looked, or not at all: the two look the same from here.
  for (const said of [true, false]) {
    const b = await older();
    b.lands();
    if (said) b.says('assistant', 'All green');
    b.s.status = 'idle';
    await b.go(20);
    assert.equal((await b.states()).at(-1), 'running', 'it may only be about to begin');
    await b.go(20);
    assert.deepEqual(await ended(b), ['uncertain', null, 1]);
    assert.match((await b.runs()).at(-1)!.error!, /can’t be told/);
    t.mock.timers.reset();
  }
  // Another message came after.
  const next = await older();
  next.lands();
  await next.go(4);
  boats(next);
  next.s.status = 'idle';
  await next.go(3);
  assert.deepEqual(await ended(next), ['uncertain', null, 1]);
});

test('scheduler: a message that’s neither waiting nor in the conversation is sent again', async (t) => {
  const b = await waitingBed(t);
  await b.go(50);
  b.s.queue.length = 0;
  await b.go(15);
  assert.deepEqual([(await b.states()).length, b.s.queue.length, b.words.size], [2, 1, 2]);
  b.goesIn();
  await b.go(5);
  assert.deepEqual(b.heard(), ONCE);
});

test('scheduler: a session started for a job, with no agent in it to take the prompt, gives way to the next one started, and doesn’t do the work beside it', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-27T06:00:00Z') });
  const b = await bed();
  b.deps.launch = async (o) => {
    b.launched.push(o.uid);
    b.sessions.set(o.uid, { uid: o.uid, status: 'waiting', queue: [o.id], transcript: [] });
  };
  b.deps.unqueue = (uid, id) => {
    const q = b.sessions.get(uid)!.queue;
    return q.includes(id) && !!q.splice(q.indexOf(id), 1);
  };
  const job = await b.sched.create({ name: 'Check', action: { kind: 'launch', preset: 'claude', cwd: '/tmp', prompt: 'Run the checks' }, trigger: { kind: 'manual' }, policy: { retries: 1, backoffSeconds: 0, timeoutSeconds: 60 }, createdBy: 'device:Mac' });
  await b.sched.runNow(job.id);
  await b.settle();
  t.mock.timers.setTime(Date.now() + 61_000);
  await b.settle();
  assert.equal(b.launched.length, 2);
  assert.deepEqual(b.launched.map((uid) => b.sessions.get(uid)!.queue.length), [0, 1]);
});

/** A job that starts a session whose agent is up and can't take its prompt yet (it asks to trust the folder). `away`: on another machine. */
async function launchBed(t: TestContext, away: boolean) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-27T06:00:00Z') });
  t.after(() => t.mock.timers.reset());
  const b = await bed();
  const asked: string[] = [];
  const net = { down: false, refuses: false, fails: 0 };
  b.deps.launch = async (o) => {
    b.launched.push(o.uid);
    b.sessions.set(o.uid, { uid: o.uid, status: 'waiting', queue: [o.id], transcript: [] });
  };
  b.deps.send = async (uid, text, id) => {
    asked.push(`${uid} ${id}`);
    if (net.down) throw Object.assign(new Error('mac isn’t answering'), { status: 503, code: 'host_unavailable' });
    if (net.refuses) throw Object.assign(new Error('that session has ended'), { status: 409, code: 'session_ended' });
    if (net.fails-- > 0) throw Object.assign(new Error('internal error'), { status: 500 });
    const s = b.sessions.get(uid)!;
    const there = s.queue.includes(id);
    if (!there && !s.transcript.some((e) => e.text === text)) s.queue.push(id);
    return { outcome: s.queue.includes(id) ? 'queued' : 'delivered', uid };
  };
  b.deps.away = () => away;
  b.deps.queueIds = (uid) => (away ? [] : (b.sessions.get(uid)?.queue ?? []));
  b.deps.unqueue = (uid, id) => {
    const q = b.deps.queueIds(uid);
    return q.includes(id) && !!q.splice(q.indexOf(id), 1);
  };
  b.deps.unqueueThere = async (uid, id) => {
    const q = b.sessions.get(uid)!.queue;
    if (q.includes(id)) q.splice(q.indexOf(id), 1);
  };
  const went = (uid: string, id: string): Went => ((s) => (!s ? 'none' : s.queue.includes(id) ? 'waits' : s.transcript.length ? 'sent' : 'none'))(b.sessions.get(uid));
  b.deps.went = (uid, id) => (away ? 'none' : went(uid, id));
  const read = b.deps.readTranscript;
  b.deps.readTranscript = async (uid, from, own) => {
    if (net.down) throw Object.assign(new Error('mac isn’t answering'), { status: 503, code: 'host_unavailable' });
    const t = await read(uid, from, own);
    return t && own && away ? { ...t, went: went(uid, own.id) } : t;
  };
  const windows = (): WindowView[] => b.windows().map((w) => ({ ...w, agent: 'claude', queued: b.sessions.get(w.uid)!.queue.length, ...(away ? { host: { id: 'mac', name: 'mac' } } : {}) }) as WindowView);
  const go = async (seconds: number) => {
    for (let i = 0; i < seconds; i += 5) {
      t.mock.timers.setTime(Date.now() + 5000);
      await b.sched.tick(windows());
      await b.sched.tick(windows());
    }
  };
  /** You answer its question: the prompt goes in, and its answer comes. */
  const goesIn = (uid: string) => {
    const s = b.sessions.get(uid)!;
    for (const _ of s.queue.splice(0)) s.transcript.push({ role: 'user', text: 'Run the checks', at: Date.now() }, { role: 'assistant', text: 'Done', at: Date.now() });
    s.status = 'idle';
  };
  const job = await b.sched.create({ name: 'Check', action: { kind: 'launch', preset: 'claude', cwd: '/tmp', prompt: 'Run the checks', ...(away ? { hostId: 'mac' } : {}) }, trigger: { kind: 'manual' }, policy: { retries: 2, backoffSeconds: 0, timeoutSeconds: 60 }, createdBy: 'device:Mac' });
  await b.sched.runNow(job.id);
  await go(5);
  assert.equal(b.launched.length, 1);
  const heard = () => [...b.sessions.values()].map((s) => s.transcript.filter((e) => e.role === 'user').length + s.queue.length);
  return { ...b, go, goesIn, asked, net, heard, windows, job, runs: async () => (await b.sched.get(job.id)).runs.toReversed() };
}

for (const away of [false, true]) {
  const where = away ? 'on another machine' : 'here';
  test(`scheduler: a session started ${where} that hasn’t had its prompt yet is asked again, never doubled`, async (t) => {
    const b = await launchBed(t, away);
    await b.go(140);
    assert.deepEqual([b.launched.length, b.heard(), (await b.runs()).map((r) => [r.state, r.sessionUid])], [1, [1], [['failed', b.launched[0]], ['failed', b.launched[0]], ['running', b.launched[0]]]]);
    b.goesIn(b.launched[0]);
    await b.go(10);
    const last = (await b.runs()).at(-1)!;
    assert.deepEqual([last.state, last.outcome.reply, b.launched.length, b.heard()], ['succeeded', 'Done', 1, [1]]);
    assert.deepEqual([...new Set(b.asked)], [`${b.launched[0]} ${(await b.runs())[0].id}`], 'under the prompt’s own id');
  });

  test(`scheduler: a session started ${where} that won’t take its prompt any more has one new one after it`, async (t) => {
    const b = await launchBed(t, away);
    await b.go(50);
    b.net.refuses = true;
    await b.go(20);
    assert.equal(b.launched.length, 2);
    b.net.refuses = false;
    b.goesIn(b.launched[1]);
    await b.go(10);
    assert.deepEqual([(await b.runs()).map((r) => [r.state, r.sessionUid]), b.launched.length], [[['failed', b.launched[0]], ['succeeded', b.launched[1]]], 2]);
    assert.deepEqual(b.heard(), [0, 1], 'the first has it no more');
  });
}

test('scheduler: a machine that doesn’t answer about a session started there is asked until it does, with no second one meanwhile', async (t) => {
  const b = await launchBed(t, true);
  await b.go(50);
  b.net.down = true;
  await b.go(40);
  assert.deepEqual([b.launched.length, (await b.runs()).at(-1)!.state], [1, 'running']);
  b.net.down = false;
  await b.go(10);
  b.goesIn(b.launched[0]);
  await b.go(10);
  assert.deepEqual([(await b.runs()).map((r) => r.state), b.launched.length, b.heard()], [['failed', 'succeeded'], 1, [1]]);
});

for (const back of [10, 40]) {
  test(`scheduler: a session that takes its prompt and answers while its machine is away has done the work, back ${back} s into the next try`, async (t) => {
    const b = await launchBed(t, true);
    await b.go(30);
    b.net.down = true;
    b.goesIn(b.launched[0]);
    await b.go(30 + back);
    b.net.down = false;
    await b.go(150);
    const last = (await b.runs()).at(-1)!;
    assert.deepEqual([last.state, last.outcome.reply, b.launched.length, b.heard()], ['succeeded', 'Done', 1, [1]]);
  });
}

test('scheduler: a session whose machine is away for longer than a try is somebody’s to look at, with no other one started', async (t) => {
  const b = await launchBed(t, true);
  await b.go(50);
  b.net.down = true;
  await b.go(600);
  assert.deepEqual([b.launched.length, (await b.runs()).at(-1)!.state], [1, 'uncertain']);
});

test('scheduler: another machine’s ah that fails as it’s asked for the prompt is asked again: it has it still', async (t) => {
  const b = await launchBed(t, true);
  await b.go(50);
  b.net.fails = 2;
  await b.go(40);
  b.goesIn(b.launched[0]);
  await b.go(15);
  assert.deepEqual([b.net.fails < 1, (await b.runs()).at(-1)!.state, b.launched.length, b.heard()], [true, 'succeeded', 1, [1]]);
});

for (const away of [false, true]) {
  const where = away ? 'on another machine' : 'here';
  test(`scheduler: a job edited while the session it started ${where} hasn’t had its prompt yet: the old prompt is taken out, the new one starts anew`, async (t) => {
    for (const change of [{ prompt: 'Run the other checks' }, { model: 'opus' }]) {
      const b = await launchBed(t, away);
      await b.go(50);
      await b.sched.update(b.job.id, { by: 'device:Mac', action: { ...(b.job.action as object), ...change } });
      await b.go(20);
      assert.deepEqual([b.launched.length, b.heard()], [2, [0, 1]], JSON.stringify(change));
      t.mock.timers.reset();
    }
  });

  test(`scheduler: ah stopped as it asks a session ${where} for its waiting prompt: asked again by the next one, and there once`, async (t) => {
    for (const reached of [false, true]) {
      const b = await launchBed(t, away);
      await b.go(55);
      const send = b.deps.send;
      let asks = 0;
      b.deps.send = async (...a) => {
        asks++;
        if (reached) await send(...a);
        return new Promise(() => {});
      };
      void b.go(10).catch(() => {});
      for (let i = 0; i < 200 && !asks; i++) await new Promise((r) => setTimeout(r, 5));
      await new Promise((r) => setTimeout(r, 50));
      assert.ok(asks);
      b.deps.send = send;
      const next = new Scheduler(b.db, b.deps);
      const on = async (passes: number) => {
        for (let i = 0; i < passes; i++) {
          t.mock.timers.setTime(Date.now() + 5000);
          await next.tick(b.windows());
          await new Promise((r) => setTimeout(r, 10));
        }
      };
      await on(6);
      b.goesIn(b.launched[0]);
      await on(8);
      assert.deepEqual([b.launched.length, b.heard(), (await b.runs()).at(-1)!.state], [1, [1], 'succeeded'], reached ? 'it had reached it' : 'it hadn’t');
      t.mock.timers.reset();
    }
  });
}

for (const queued of [true, false]) {
  test(`scheduler: a session that started on another machine, and then failed at its prompt with it ${queued ? 'in' : 'not in'} its queue, is the only one`, async (t) => {
    const b = await launchBed(t, true);
    b.deps.away = (uid) => b.sessions.has(uid);
    await b.sched.cancel(b.job.id);
    const [start, before] = [b.deps.launch, b.launched.length];
    let fails = true;
    // As the real one: it starts the session, once, then says the prompt.
    b.deps.launch = async (o) => {
      if (!b.sessions.has(o.uid)) await start(o);
      const { queue } = b.sessions.get(o.uid)!;
      if (fails) {
        fails = false;
        if (!queued) queue.length = 0;
        throw Object.assign(new Error('internal error'), { status: 500 });
      }
      if (!queue.includes(o.id)) queue.push(o.id);
    };
    const job = await b.sched.create({ name: 'Check', action: b.job.action, trigger: { kind: 'manual' }, policy: { retries: 2, backoffSeconds: 0, timeoutSeconds: 60 }, createdBy: 'device:Mac' });
    await b.sched.runNow(job.id);
    await b.go(30);
    assert.deepEqual([b.launched.length - before, b.heard().slice(before)], [1, [1]]);
    b.goesIn(b.launched.at(-1)!);
    await b.go(10);
    assert.deepEqual((await b.sched.get(job.id)).runs.map((r) => [r.attempt, r.state, r.outcome.reply]), [[1, 'succeeded', 'Done']]);
  });
}

for (const queued of [true, false]) {
  test(`scheduler: a session that started here, its prompt ${queued ? 'in' : 'not in'} a queue that couldn’t be saved, isn’t started a second time`, async (t) => {
    const b = await launchBed(t, false);
    await b.sched.cancel(b.job.id);
    const [start, before] = [b.deps.launch, b.launched.length];
    let fails = true;
    // As the real one here: each time it's asked, it opens a window.
    b.deps.launch = async (o) => {
      await start(o);
      if (!fails) return;
      fails = false;
      if (!queued) b.sessions.get(o.uid)!.queue.length = 0;
      throw Object.assign(new Error('it’s queued, and couldn’t be saved yet'), { status: 503, code: 'launch_uncertain' });
    };
    const job = await b.sched.create({ name: 'Check', action: b.job.action, trigger: { kind: 'manual' }, policy: { retries: 2, backoffSeconds: 0, timeoutSeconds: 60 }, createdBy: 'device:Mac' });
    await b.sched.runNow(job.id);
    await b.go(30);
    assert.deepEqual([b.launched.length - before, b.heard().slice(before)], [1, [1]]);
    b.goesIn(b.launched.at(-1)!);
    await b.go(10);
    assert.deepEqual((await b.sched.get(job.id)).runs.map((r) => [r.attempt, r.state, r.outcome.reply]), [[1, 'succeeded', 'Done']]);
  });
}

test('scheduler: a start that failed on another machine with nothing started is tried anew', async (t) => {
  const b = await launchBed(t, true);
  b.deps.away = (uid) => b.sessions.has(uid);
  await b.sched.cancel(b.job.id);
  const [start, before] = [b.deps.launch, b.launched.length];
  let fails = true;
  b.deps.launch = async (o) => {
    if (fails) {
      fails = false;
      throw Object.assign(new Error('internal error'), { status: 500 });
    }
    return start(o);
  };
  const job = await b.sched.create({ name: 'Check', action: b.job.action, trigger: { kind: 'manual' }, policy: { retries: 2, backoffSeconds: 0, timeoutSeconds: 60 }, createdBy: 'device:Mac' });
  await b.sched.runNow(job.id);
  await b.go(30);
  assert.deepEqual([b.launched.length - before, (await b.sched.get(job.id)).runs.toReversed().map((r) => r.state)], [1, ['failed', 'running']]);
});

for (const change of [{ prompt: 'Run the other checks' }, { model: 'opus' }]) {
  test(`scheduler: a job whose ${Object.keys(change)[0]} was edited while its machine was away has one session with a prompt, also when a start failed in between`, async (t) => {
    const b = await launchBed(t, true);
    b.deps.away = (uid) => b.sessions.has(uid);
    const start = b.deps.launch;
    b.deps.launch = async (o) => {
      if (b.net.down) throw Object.assign(new Error('mac isn’t answering'), { status: 503, code: 'host_unavailable' });
      return start(o);
    };
    await b.db.job.update({ where: { id: b.job.id }, data: { policyJson: JSON.stringify({ retries: 3, backoffSeconds: 20, timeoutSeconds: 60 }) } });
    await b.go(30);
    b.net.down = true;
    await b.sched.update(b.job.id, { by: 'device:Mac', action: { ...(b.job.action as object), ...change } });
    for (let i = 0; i < 60 && (await b.runs()).filter((r) => r.state === 'failed').length < 2; i++) await b.go(5);
    b.net.down = false;
    await b.go(70);
    assert.deepEqual([b.launched.length, b.heard()], [2, [0, 1]]);
  });
}
