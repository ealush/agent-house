// A session lives more than once: ended, resumed, moved and back, taken up in a terminal. What was marked or seen in
// one life says nothing about the next, and Recovery and Interruptions mean the same by an end (server/ending.ts).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrated } from '../test/migrated.ts';
import { getDb } from './db.ts';
import { endedBy, endingOf, endMark, endOnPurpose, INTERRUPTED, lifeOf, meant, movedOf, newLife } from './ending.ts';
import { Interruptions } from './interruptions.ts';
import { RecoveryEngine } from './recovery/engine.ts';
import { Registry, type SessionRecord } from './registry.ts';
import type { WindowView } from './sessions.ts';
import { stoppingNow } from './stopping.ts';

const T = (time: string) => Date.parse(`2026-12-20T${time}Z`);
const LIMIT = 'You’ve hit your session limit · resets 9am (UTC)';
type Open = Partial<Pick<WindowView, 'uid' | 'agent' | 'status' | 'limit' | 'limitResetsAt'>>;

/** One agent on a set clock, 8:00 at first, "Keep going" on. Its record lives and ends as the registry has it. */
async function bed(t: TestContext, o: { agent?: string; max?: number; noFile?: boolean; here?: () => boolean; queue?: () => string[]; send?: (uid: string, text: string, id: string) => Promise<{ outcome: string }>; resume?: (uid: string) => Promise<void> } = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: T('08:00:00') });
  const path = await migrated();
  const [did, alerts]: string[][] = [[], []];
  const agent = o.agent ?? 'claude';
  const record = (id: string, meta = {}) => ({ id, harness: agent, harnessId: 'c1', lifecycle: 'live', meta }) as unknown as SessionRecord;
  const rec = record('u1', { 'ah.recovery.auto': true });
  const recs = new Map([['u1', rec]]);
  const lines = [JSON.stringify({ type: 'user', message: { content: 'Fix it' } })];
  const make = () =>
    new RecoveryEngine(getDb(path), {
      config: () => ({ auto: false, prompt: 'Go on', backoffSeconds: 60, maxBackoffSeconds: 60, jitterSeconds: 0, maxAttempts: o.max ?? 3, maxActionsPerMinute: 10 }) as never,
      record: (uid) => recs.get(uid),
      here: () => o.here?.() ?? true,
      keepGoing: (uid) => void (recs.get(uid)!.meta['ah.recovery.auto'] = true),
      transcript: async () => (o.noFile ? null : { adapter: 'claude', file: 'f' }),
      readLines: async (_f, from) => ({ size: lines.length, lines: lines.slice(from) }),
      entries: async () => null,
      version: async () => null,
      fresh: async () => true,
      send: async (uid, text, id) => (did.push(uid), o.send ? o.send(uid, text, id) : { outcome: 'sent' }),
      resume: async (uid) => (did.push(uid), o.resume?.(uid)),
      restartInPlace: async (uid) => (did.push(uid), true),
      queueIds: () => o.queue?.() ?? [],
      alert: (a) => void alerts.push(a.title),
      changed: () => {},
    });
  const s = {
    did, alerts, rec, recs, record, engine: make(),
    restart: () => void (s.engine = make()),
    at: (time: string) => t.mock.timers.setTime(T(time)),
    tick: (open?: Open) => s.engine.tick(open ? [{ uid: 'u1', agent, status: 'idle', harnessId: 'c1', ...open } as unknown as WindowView] : []),
    end: (by?: string) => void Object.assign(rec, { lifecycle: 'ended', endedAt: Math.floor(Date.now() / 1000), meta: { ...rec.meta, ...(by ? { 'ah.endedBy': endMark(rec, by) } : {}) } }),
    back: () => (Object.assign(rec, { lifecycle: 'live', endedAt: undefined }), (rec.meta['ah.life'] = newLife()), delete rec.meta[INTERRUPTED]),
    err: (text: string) => void lines.push(JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), isApiErrorMessage: true, message: { content: [{ type: 'text', text }] } })),
    you: (text: string) => void lines.push(JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { content: text } })),
    says: (text: string) => void lines.push(JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { content: [{ type: 'text', text }] } })),
    state: () => s.engine.view(`${agent}:c1`)?.state,
    limited: async () => {
      await s.tick({ status: 'busy' });
      s.err(LIMIT);
      await s.tick({});
      assert.equal(s.state(), 'scheduled');
    },
  };
  return s;
}

test('a mark is of the life it was made in: resumed, it’s past; a start that came to nothing leaves it standing', async () => {
  const r = new Registry(await migrated());
  const f = { harness: 'claude', harnessId: 'c1', cwd: '/x', title: 'x', status: 'idle', tmux: { session: 's', windowId: '@1' }, activity: 1 };
  r.live('u1', f);
  const rec = () => r.get('u1')!;
  const how = () => endingOf(rec(), true);
  assert.equal(how(), null);
  r.setMeta('u1', 'ah.endedBy', endMark(rec(), 'you'));
  assert.equal(how(), 'closing');
  r.reconcile(new Set());
  assert.deepEqual([how(), endedBy(rec())], ['left', 'you']);
  r.setMeta('u1', 'ah.movedTo', { host: 'atlas', uid: 'x', at: rec().endedAt, life: lifeOf(rec()) });
  assert.deepEqual([how(), movedOf(rec())?.host], ['away', 'atlas']);
  // A start that never got its agent up: it's as it was.
  r.abandonStart(r.starting('u1', { harness: 'claude', cwd: '/x', title: 'x', tmux: f.tmux }));
  assert.deepEqual([how(), endedBy(rec()), movedOf(rec())?.host], ['away', 'you', 'atlas']);
  // It runs here again, and ends by itself: neither says anything about that.
  r.starting('u1', { harness: 'claude', cwd: '/x', title: 'x', tmux: f.tmux });
  assert.deepEqual([how(), movedOf(rec())], [null, null]);
  r.live('u1', f);
  r.reconcile(new Set());
  assert.deepEqual([how(), endedBy(rec()), movedOf(rec())], ['left', null, null]);
  // Its window is there again after all: that's a life, too.
  r.setMeta('u1', 'ah.endedBy', endMark(rec(), 'you'));
  r.live('u1', f);
  assert.equal(how(), null);
  assert.deepEqual([endingOf(undefined, true), endingOf(rec(), false)], ['gone', 'away']);
});

test('ended, and it runs on: what was marked on it is taken back, or past at the next ah’s first look', async () => {
  const path = await migrated();
  const f = { harness: 'claude', harnessId: 'c1', cwd: '/x', title: 'x', status: 'idle', tmux: { session: 's', windowId: '@1' }, activity: 1 };
  let r = new Registry(path);
  await r.ready();
  r.starting('u1', { harness: 'claude', cwd: '/x', title: 'x', tmux: f.tmux });
  r.live('u1', f);
  const how = () => endingOf(r.get('u1'), true);
  await assert.rejects(endOnPurpose(r, 'u1', 'move', async () => {
    assert.equal(how(), 'closing', 'marked before its window goes');
    throw new Error('no answer');
  }, async () => false), /no answer/);
  assert.equal(how(), null);
  const next = async () => {
    r.flush();
    await r.settled();
    r = new Registry(path);
    await r.ready();
  };
  // ah was killed before its window went.
  await endOnPurpose(r, 'u1', 'you', async () => {}, async () => true);
  await next();
  r.live('u1', f);
  assert.equal(how(), null);
  // Killed after that: it's gone at the first look, and was ended.
  await endOnPurpose(r, 'u1', 'you', async () => {}, async () => true);
  r.live('u1', f);
  assert.equal(how(), 'closing', 'only the first look');
  await next();
  r.reconcile(new Set());
  assert.deepEqual([how(), endedBy(r.get('u1')!)], ['left', 'you']);
});

test('ended while it’s being brought back, and that start comes to nothing: the End stands, and it isn’t interrupted any more', async () => {
  for (const by of ['you', null]) {
    const r = new Registry(await migrated());
    const f = { harness: 'claude', harnessId: 'c1', cwd: '/x', title: 'x', status: 'idle', tmux: { session: 's', windowId: '@1' }, activity: 1 };
    r.live('u1', f);
    r.reconcile(new Set());
    const was = { cause: 'tmux_server', at: 1, incident: 'x' };
    r.setMeta('u1', INTERRUPTED, was);
    const life = lifeOf(r.get('u1'));
    const undo = r.starting('u1', { harness: 'claude', cwd: '/x', title: 'x', tmux: f.tmux });
    if (by) await endOnPurpose(r, 'u1', by, async () => {}, async () => true);
    r.abandonStart(undo);
    const now = r.get('u1')!;
    assert.deepEqual([endingOf(now, true), endedBy(now), now.meta[INTERRUPTED], lifeOf(now)], by ? ['left', 'you', undefined, life] : ['cut', null, was, life]);
  }
});

test('ended twice at once: the second End finds its window gone, and leaves the first one’s mark', async () => {
  const fails = async () => Promise.reject(new Error("can't find window: @1"));
  const setup = async () => {
    const r = new Registry(await migrated());
    r.live('u1', { harness: 'claude', harnessId: 'c1', cwd: '/x', title: 'x', status: 'busy', tmux: { session: 's', windowId: '@1' }, activity: 1 });
    return { r, by: () => endedBy(r.get('u1')!) };
  };
  const { r, by } = await setup();
  await Promise.all([endOnPurpose(r, 'u1', 'you', async () => {}, async () => true), endOnPurpose(r, 'u1', 'chief', fails, async () => true)]);
  assert.equal(by(), 'you');
  // Its window still there after the second one's failure: the mark isn't that one's to take back.
  await assert.rejects(endOnPurpose(r, 'u1', 'chief', fails, async () => false));
  assert.equal(by(), 'you');
  // Gone by itself just before: an end, too. Whether it's gone can't be told: it runs, as far as anyone knows.
  const [alone, unsure] = [await setup(), await setup()];
  await endOnPurpose(alone.r, 'u1', 'you', fails, async () => true);
  await assert.rejects(endOnPurpose(unsure.r, 'u1', 'you', fails, fails));
  assert.deepEqual([alone.by(), unsure.by()], ['you', null]);
});

test('marks an older ah left count as they did, and one of a move not once it ran here since', () => {
  const rec = (meta: object, endedAt = 100) => ({ id: 'u1', harness: 'claude', lifecycle: 'ended', endedAt, meta }) as unknown as SessionRecord;
  assert.equal(endedBy(rec({ 'ah.endedBy': 'you' })), 'you');
  assert.equal(endedBy(rec({ 'ah.endedBy': 'you', 'ah.life': 'b' })), null);
  const moved = { host: 'atlas', uid: 'x', at: 100 };
  assert.deepEqual([100, 101].map((ended) => endingOf(rec({ 'ah.movedTo': moved }, ended), true)), ['away', 'left']);
  // Running here as ah is updated: it isn't elsewhere.
  const runs = { ...rec({ 'ah.movedTo': moved }), lifecycle: 'live', endedAt: undefined } as unknown as SessionRecord;
  assert.deepEqual([movedOf(runs), meant(runs), endingOf(runs, true)], [null, false, null]);
});

for (const [name, first, again] of [['a limit', LIMIT, 'You’ve hit your session limit · resets 2pm (UTC)'], ['an overload', 'API Error: 529 Overloaded', 'API Error: 529 Overloaded']])
  test(`ended at ${name}, its time passes, you resume it and it’s refused again: that’s new trouble, and it goes on`, async (t) => {
    const s = await bed(t);
    await s.tick({ status: 'busy' });
    s.err(first);
    await s.tick({});
    s.at('08:00:10');
    s.end('chief');
    s.at('09:05:00');
    await s.tick();
    s.at('09:30:00');
    s.back();
    await s.tick({});
    s.you('go on');
    await s.tick({ status: 'busy' });
    s.at('09:30:10');
    s.err(again);
    await s.tick({});
    assert.deepEqual([s.did, s.state()], [[], 'scheduled']);
    s.at(name === 'a limit' ? '13:59:00' : '09:30:40');
    await s.tick({});
    assert.deepEqual(s.did, []);
    s.at('14:00:30');
    await s.tick({});
    assert.deepEqual(s.did, ['u1']);
  });

test('resumed after its reset, the old notice still on its screen: nothing is planned for it', async (t) => {
  const s = await bed(t, { agent: 'codex', noFile: true });
  const shown = { limit: 'Usage limit · resets 9:00 AM', limitResetsAt: T('09:00:00') / 1000 };
  await s.tick(shown);
  s.end('you');
  s.at('09:05:00');
  await s.tick();
  s.back();
  await s.tick(shown);
  s.at('09:20:00');
  await s.tick(shown);
  assert.deepEqual([s.did, s.state()], [[], 'waiting_capacity']);
});

test('moved to another host once and resumed here since: cut off here, it’s kept going here', async (t) => {
  const s = await bed(t);
  s.end();
  s.rec.meta['ah.movedTo'] = { host: 'atlas', uid: 'x', at: T('08:00:00') / 1000, life: lifeOf(s.rec) };
  s.back();
  await s.limited();
  s.at('08:10:00');
  s.end();
  s.rec.meta[INTERRUPTED] = { cause: 'window' };
  await s.tick();
  s.at('09:00:30');
  await s.tick();
  assert.deepEqual(s.did, ['u1']);
});

test('moved away and resumed here by an older ah, running as ah is updated: its agent gone mid-turn is a crash', async (t) => {
  const s = await bed(t);
  s.rec.meta['ah.movedTo'] = { host: 'atlas', uid: 'x', at: T('07:00:00') / 1000 };
  await s.tick({ status: 'busy' });
  s.at('08:01:00');
  await s.tick({ agent: null });
  assert.equal(s.state(), 'scheduled');
  s.at('08:03:00');
  await s.tick({ agent: null });
  assert.deepEqual(s.did, ['u1']);
});

test('ended here and taken up in a terminal: its conversation goes on in the new session, and so does “Keep going”; what you set there counts', async (t) => {
  for (const set of [undefined, false]) {
    const s = await bed(t);
    await s.limited();
    s.at('08:10:00');
    s.end('you');
    await s.tick();
    s.recs.set('u2', s.record('u2', set === undefined ? {} : { 'ah.recovery.auto': set }));
    s.at('08:20:00');
    await s.tick({ uid: 'u2' });
    s.at('09:00:30');
    await s.tick({ uid: 'u2' });
    assert.deepEqual(s.did, set === undefined ? ['u2'] : []);
    t.mock.timers.reset();
  }
});

test('ah stops while it brings a cut-off session back: one note waits in it, whoever brings it back next', async (t) => {
  for (const next of ['recovery', 'you']) {
    let stopping = true;
    const queue: Array<{ id: string }> = [];
    let x: Interruptions;
    const s = await bed(t, {
      queue: () => queue.map((q) => q.id),
      send: async (uid, _text, id) => ({ outcome: (await x.restore(uid, { id, by: 'recovery' })).noted ? 'queued' : 'resumed' }),
      resume: async (uid) => void (await x.restore(uid, { by: 'recovery' })),
    });
    x = new Interruptions({
      record: () => s.rec,
      records: () => [s.rec],
      setMeta: (_uid: string, k: string, v: unknown) => void (v === undefined ? delete s.rec.meta[k] : (s.rec.meta[k] = v)),
      server: () => ({ pid: 1, gone: false, empty: false }),
      bootAt: () => 10,
      file: join(mkdtempSync(join(tmpdir(), 'ah-ending-')), 'runtime.json'),
      queue: { items: () => [...queue], first: (_uid: string, i: { id: string }) => void queue.unshift(i), clear: () => {} },
      resume: async (uid: string) => {
        if (stopping) throw stoppingNow();
        s.back();
        return { uid, windowId: '@1', resumed: true };
      },
      transcript: async () => null,
      settle: async () => {},
      alert: () => {},
      changed: () => {},
    } as never);
    await s.tick({ status: 'busy' });
    s.end();
    const at = T('08:00:00') / 1000;
    s.rec.meta[INTERRUPTED] = { cause: 'window', at, lastSeenAt: at, incident: 'window-1', lastStatus: 'busy', midTurn: true };
    s.engine.sessionEnded(s.rec, 'busy');
    for (let i = 0; i < 200 && !s.state(); i++) await new Promise((r) => setImmediate(r));
    s.at('08:01:10');
    await s.tick();
    assert.deepEqual([queue.length, s.state()], [1, 'scheduled']);
    stopping = false;
    s.restart();
    s.at('08:02:00');
    if (next === 'recovery') await s.tick();
    else await x.restore('u1', { by: 'you' });
    assert.deepEqual([queue.length, s.rec.lifecycle], [1, 'live'], next);
    t.mock.timers.reset();
  }
});

test('known by its screen alone, moved away and back before the reset, ah started again in between: it goes on', async (t) => {
  let here = true;
  const s = await bed(t, { agent: 'codex', noFile: true, here: () => here });
  const shown = { limit: 'Usage limit · resets 9:00 AM', limitResetsAt: T('09:00:00') / 1000 };
  await s.tick(shown);
  s.at('08:10:00');
  s.end('move');
  await s.tick();
  assert.equal(s.state(), 'scheduled', 'on its way, it can still stay');
  here = false;
  await s.tick();
  assert.equal(s.state(), undefined);
  s.restart();
  s.at('08:15:00');
  await s.tick();
  here = true;
  s.back();
  s.at('08:20:00');
  await s.tick(shown);
  s.at('09:00:30');
  await s.tick({ limit: null });
  assert.deepEqual(s.did, ['u1']);
});

test('ended in the same second as its last attempt: no word that it kept failing', async (t) => {
  const s = await bed(t, { max: 1 });
  await s.limited();
  s.at('09:00:30');
  await s.tick({});
  s.end('you');
  for (const time of ['09:05:00', '09:12:00', '10:00:00']) {
    s.at(time);
    await s.tick();
  }
  assert.deepEqual([s.did, s.alerts, s.state()], [['u1'], [], 'waiting_capacity']);
});

test('ended while it worked, then resumed: its new window without an agent for a moment is no crash', async (t) => {
  const s = await bed(t);
  await s.tick({ status: 'busy' });
  s.end('you');
  s.engine.sessionEnded(s.rec, 'busy');
  s.at('08:05:00');
  await s.tick();
  s.back();
  await s.tick({ agent: null });
  for (const time of ['08:05:05', '08:06:30']) {
    s.at(time);
    await s.tick({});
  }
  assert.deepEqual([s.state(), s.did], [undefined, []]);
});

test('stopped for a move that comes to nothing, its reset past meanwhile: it goes on here', async (t) => {
  const s = await bed(t);
  await s.limited();
  s.at('08:59:50');
  s.end('move');
  await s.tick();
  s.at('09:00:10');
  await s.tick();
  s.back();
  s.at('09:00:20');
  await s.tick({});
  assert.deepEqual(s.did, ['u1']);
});

test('refused, gone on and refused again: each attempt has a name of its own, or the second is taken for the first asked again and never typed', async (t) => {
  const ids: string[] = [];
  const s = await bed(t, { send: async (_uid, _text, id) => (ids.push(id), { outcome: 'sent' }) });
  await s.limited();
  s.at('09:00:30');
  await s.tick({});
  s.says('On it');
  await s.tick({});
  assert.equal(s.state(), undefined);
  s.at('10:00:00');
  s.err('You’ve hit your session limit · resets 2pm (UTC)');
  await s.tick({});
  s.at('14:00:30');
  await s.tick({});
  assert.deepEqual([ids.length, new Set(ids).size], [2, 2]);
});

test('its window closed in the terminal while it rested at its limit: ended, as Interruptions has it', async (t) => {
  const s = await bed(t);
  await s.limited();
  s.end();
  s.at('09:00:30');
  await s.tick();
  assert.deepEqual([s.did, s.engine.leftEnded('u1')], [[], true]);
});

/** Cut off by its machine's restart at a weekly limit, not brought back, and its interruption past the 12 hours it's kept. */
async function forgotten(t: TestContext, o: Parameters<typeof bed>[1] = {}) {
  const s = await bed(t, o);
  await s.tick({ status: 'busy' });
  s.err('You’ve hit your weekly limit · resets Dec 22, 9am (UTC)');
  await s.tick({});
  s.at('08:10:00');
  s.end();
  const at = T('08:10:00') / 1000;
  s.rec.meta[INTERRUPTED] = { cause: 'host_restart', at, lastSeenAt: at, incident: 'x', lastStatus: 'idle', midTurn: false };
  const x = new Interruptions({
    record: () => s.rec,
    records: () => [s.rec],
    setMeta: (_uid: string, k: string, v: unknown) => void (v === undefined ? delete s.rec.meta[k] : (s.rec.meta[k] = v)),
    server: () => ({ pid: 1, gone: false, empty: false }),
    bootAt: () => 10,
    keepHours: () => 12,
    file: join(mkdtempSync(join(tmpdir(), 'ah-ending-')), 'runtime.json'),
    queue: { items: () => [], first: () => {}, clear: () => {} },
    changed: () => {},
  } as never);
  await s.tick();
  assert.equal(x.list().length, 1);
  return { ...s, x };
}
const RESET = Date.parse('2026-12-22T09:00:30Z');

test('cut off by its machine’s restart at a weekly limit: its interruption forgotten after 12 hours, it still goes on at its reset', async (t) => {
  const s = await forgotten(t);
  s.at('20:30:00');
  s.x.tick();
  assert.deepEqual([s.x.list().length, s.engine.leftEnded('u1')], [0, false]);
  await s.tick();
  assert.deepEqual(s.did, []);
  t.mock.timers.setTime(RESET);
  await s.tick();
  assert.deepEqual(s.did, ['u1']);
});

test('the same, but you dismissed it: that is an end', async (t) => {
  const s = await forgotten(t);
  s.x.dismiss();
  t.mock.timers.setTime(RESET);
  await s.tick();
  assert.deepEqual([s.did, s.engine.leftEnded('u1')], [[], true]);
});

test('and it can’t be brought back then: said once', async (t) => {
  const s = await forgotten(t, { send: async () => Promise.reject(new Error('its folder is gone')) });
  s.at('20:30:00');
  s.x.tick();
  for (let i = 0; i < 12; i++) {
    t.mock.timers.setTime(RESET + i * 600_000);
    await s.tick();
  }
  assert.deepEqual([s.did.length, s.alerts, s.state()], [3, ['A session couldn’t be brought back'], 'failed']);
});

for (const [at, limited, by] of [['at its limit', true, 'ah'], ['at its limit', true, 'you'], ['mid-turn', false, 'ah'], ['mid-turn', false, 'you']] as const)
  test(`cut off ${at} and brought back by ${by === 'ah' ? 'ah itself' : 'you'}: ${limited ? 'the limit still stands, and it goes on at its reset, once' : 'its note told it, and nothing more is sent'}`, async (t) => {
    let x: Interruptions;
    const s = await bed(t, {});
    await s.tick({ status: 'busy' });
    if (limited) {
      s.err(LIMIT);
      await s.tick({});
    }
    s.at('08:10:00');
    const cut = T('08:10:00') / 1000;
    s.end();
    s.rec.meta[INTERRUPTED] = { cause: 'tmux_server', at: cut, lastSeenAt: cut, incident: 'x', lastStatus: limited ? 'attention' : 'busy', midTurn: !limited };
    if (!limited) s.engine.sessionEnded(s.rec, 'busy');
    for (let i = 0; i < 200 && !s.state(); i++) await new Promise((r) => setImmediate(r));
    assert.equal(s.state(), 'scheduled');
    const notes: string[] = [];
    x = new Interruptions({
      record: () => s.rec,
      records: () => [s.rec],
      setMeta: () => {},
      server: () => ({ pid: 2, gone: false, empty: false }),
      bootAt: () => 10,
      file: join(mkdtempSync(join(tmpdir(), 'ah-ending-')), 'runtime.json'),
      queue: { items: () => [], first: (_uid: string, i: { id: string }) => void notes.push(i.id), clear: () => {} },
      resume: async (uid: string) => (s.back(), { uid, windowId: '@2', resumed: true }),
      transcript: async () => null,
      settle: (uid: string, why: string) => s.engine.settle(uid, why),
      changed: () => {},
    } as never);
    await x.restore('u1', by === 'ah' ? { by, incident: 'x' } : {});
    assert.deepEqual([s.state(), notes.length], limited ? ['scheduled', 0] : [undefined, 1]);
    s.at('08:59:00');
    await s.tick({});
    assert.deepEqual(s.did, []);
    s.at('09:00:30');
    await s.tick({});
    s.says('On it');
    for (const time of ['09:01:00', '09:15:00']) {
      s.at(time);
      await s.tick({});
    }
    assert.deepEqual(s.did, limited ? ['u1'] : []);
  });

test('its session forgotten: its recovery goes with it, without a word', async (t) => {
  const s = await bed(t);
  await s.limited();
  s.end('you');
  s.recs.delete('u1');
  s.at('09:00:30');
  await s.tick();
  assert.deepEqual([s.did, s.alerts, s.state()], [[], [], undefined]);
});
