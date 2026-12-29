// What an agent's own error words say, and what they don't.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { migrated } from '../test/migrated.ts';
import { getDb } from './db.ts';
import { RecoveryEngine } from './recovery/engine.ts';
import type { WindowView } from './sessions.ts';
import { classify, transcriptErrors, progressed } from './recovery/classify.ts';
import type { Entry } from './feed/schema.ts';
import { stoppingNow } from './stopping.ts';
import { endMark, INTERRUPTED, newLife } from './ending.ts';

test('classify: limits with their reset, provider trouble, network, credentials, and the unknown', () => {
  assert.deepEqual(classify('Claude AI usage limit reached|1763112000'), { reason: 'rate_limit', retryable: true, text: 'Claude AI usage limit reached|1763112000', resetsAt: 1763112000 });
  assert.equal(classify('429 Too Many Requests: retry after 30 seconds').retryAfter, 30);
  assert.equal(classify('rate_limit_error: try again in 2 minutes').retryAfter, 120);
  assert.equal(classify("You've hit your usage limit. Upgrade or try again at 3:10 PM.").reason, 'rate_limit');
  assert.equal(classify('API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}').reason, 'provider_unavailable');
  assert.equal(classify('API Error: 503 Service Unavailable').reason, 'provider_unavailable');
  assert.equal(classify('stream disconnected before completion: ECONNRESET').reason, 'network');
  const creds = classify('Invalid API key · Please run /login');
  assert.equal(creds.reason, 'credentials');
  assert.equal(creds.retryable, false, 'credentials never retry on their own');
  assert.equal(classify('OAuth token has expired. Please obtain a new token').reason, 'credentials');
  assert.equal(classify('The tests failed: 3 assertions').reason, 'unknown', 'ordinary words are not a failure');
});

test('transcript errors and progress, per harness', () => {
  const claude = [
    JSON.stringify({ type: 'assistant', isApiErrorMessage: true, message: { content: [{ type: 'text', text: 'API Error: 529 overloaded' }] } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Working on it' }] } }),
    'not json',
  ];
  assert.deepEqual(transcriptErrors('claude', claude), ['API Error: 529 overloaded']);
  assert.equal(progressed('claude', claude.slice(0, 1)), false, 'an error line is not progress');
  assert.equal(progressed('claude', claude), true);
  // As Codex 0.157 to 0.180 end a turn that failed, and as older ones said it.
  const ended = (error?: object) => JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', turn_id: 't', last_agent_message: error ? null : 'Done', ...(error ? { error } : {}) } });
  assert.deepEqual(transcriptErrors('codex', [ended({ message: "You've hit your usage limit.", codex_error_info: 'usage_limit_exceeded' })]), ["You've hit your usage limit."]);
  assert.deepEqual(transcriptErrors('codex', [JSON.stringify({ type: 'event_msg', payload: { type: 'error', message: "You've hit your usage limit." } })]), ["You've hit your usage limit."]);
  assert.deepEqual(transcriptErrors('codex', [ended()]), [], 'a turn that went well');
});

test('a crashed agent’s window that still looks busy isn’t the agent working again: it’s waited out, then restarted', async () => {
  const path = await migrated();
  const restarted: string[] = [];
  const rec = { id: 'u1', harness: 'claude', harnessId: 'c1', meta: {} };
  const engine = new RecoveryEngine(getDb(path), {
    config: () => ({ auto: true, prompt: 'Go on', backoffSeconds: 0, maxBackoffSeconds: 0, jitterSeconds: 0, maxAttempts: 3, maxActionsPerMinute: 10 }) as never,
    record: () => rec as never,
    transcript: async () => null,
    readLines: async () => ({ size: 0, lines: [] }),
    entries: async () => null,
    version: async () => null,
    fresh: async () => false,
    send: async () => ({ outcome: 'sent' }),
    resume: async () => {},
    restartInPlace: async (uid) => (restarted.push(uid), true),
    queueIds: () => [],
    alert: () => {},
    changed: () => {},
  });
  const w = (agent: string | null, status: string) => [{ uid: 'u1', agent, status, harnessId: 'c1' } as unknown as WindowView];
  await engine.tick(w('claude', 'busy'));
  // Its last words and its shell's prompt are still settling.
  for (let i = 0; i < 3; i++) await engine.tick(w(null, 'busy'));
  assert.deepEqual([restarted, engine.view('claude:c1')?.state], [[], 'scheduled'], 'neither given up on nor typed into');
  await engine.tick(w(null, 'idle'));
  assert.deepEqual([restarted, engine.view('claude:c1')?.state], [['u1'], 'resuming']);
});

test('a limit that’s over while the window only looks busy is still continued; one really at work is left alone', async () => {
  const path = await migrated();
  const sent: string[] = [];
  const limit = JSON.stringify({ type: 'assistant', isApiErrorMessage: true, message: { content: [{ type: 'text', text: 'Claude AI usage limit reached|1' }] } });
  const lines: string[] = [];
  const engine = new RecoveryEngine(getDb(path), {
    config: () => ({ auto: true, prompt: 'Go on', backoffSeconds: 0, maxBackoffSeconds: 0, jitterSeconds: 0, maxAttempts: 3, maxActionsPerMinute: 10 }) as never,
    record: () => ({ id: 'u1', harness: 'claude', harnessId: 'c1', meta: {} }) as never,
    transcript: async () => ({ adapter: 'claude', file: 'f' }) as never,
    readLines: async (_f, from) => ({ size: lines.length, lines: lines.slice(from) }),
    entries: async () => null,
    version: async () => null,
    fresh: async () => true,
    send: async (_uid, text) => (sent.push(text), { outcome: 'sent' }),
    resume: async () => {},
    restartInPlace: async () => true,
    queueIds: () => [],
    alert: () => {},
    changed: () => {},
  });
  const w = (status: string) => [{ uid: 'u1', agent: 'claude', status, harnessId: 'c1' } as unknown as WindowView];
  const state = () => engine.view('claude:c1')?.state;
  await engine.tick(w('busy'));
  lines.push(limit);
  for (let i = 0; i < 3; i++) await engine.tick(w('busy'));
  assert.deepEqual([sent, state()], [[], 'scheduled'], 'neither given up on nor spoken over');
  await engine.tick(w('idle'));
  assert.deepEqual([sent, state()], [['Go on'], 'resuming']);
  // Again, and this time it goes on by itself: its conversation says so, however busy it looks.
  lines.push(limit);
  await engine.tick(w('busy'));
  assert.equal(state(), 'scheduled');
  lines.push(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'On with it' }] } }));
  await engine.tick(w('busy'));
  assert.notEqual(state(), 'scheduled');
  assert.equal(sent.length, 1);
});

test('Codex’s offer of a cheaper model at its limit is closed before it’s told to go on; any other question isn’t, and one that stays keeps it back', async () => {
  const path = await migrated();
  const did: string[] = [];
  let stays = false;
  const lines: string[] = [];
  const limit = JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', turn_id: 't', last_agent_message: null, error: { message: "You've hit your usage limit. Try again at 4:09 PM.", codex_error_info: 'usage_limit_exceeded' } } });
  const engine = new RecoveryEngine(getDb(path), {
    config: () => ({ auto: true, prompt: 'Go on', backoffSeconds: 0, maxBackoffSeconds: 0, jitterSeconds: 0, maxAttempts: 3, maxActionsPerMinute: 10 }) as never,
    record: () => ({ id: 'u1', harness: 'codex', harnessId: 'c1', meta: {} }) as never,
    transcript: async () => ({ adapter: 'codex', file: 'f' }) as never,
    readLines: async (_f, from) => ({ size: lines.length, lines: lines.slice(from) }),
    entries: async () => null,
    version: async () => null,
    fresh: async () => true,
    send: async (_uid, text) => (did.push(text), { outcome: 'sent' }),
    resume: async () => {},
    restartInPlace: async () => true,
    keepModel: async () => {
      did.push('esc');
      if (stays) throw new Error('it stays');
    },
    queueIds: () => [],
    alert: () => {},
    changed: () => {},
  });
  const w = (text: string) => [{ uid: 'u1', agent: 'codex', status: 'waiting', harnessId: 'c1', ask: { kind: 'screen', text } } as unknown as WindowView];
  const offer = 'Approaching rate limits\nSwitch to gpt-6-luna for lower credit usage?';
  const state = () => engine.view('codex:c1')?.state;
  await engine.tick(w(offer));
  lines.push(limit);
  await engine.tick(w(offer));
  assert.deepEqual([did, state()], [[], 'scheduled'], 'the offer isn’t it working again');
  stays = true;
  await engine.control('u1', 'retry', w(offer)).catch(() => {});
  assert.deepEqual([did, state()], [['esc'], 'scheduled'], 'nothing said over it');
  stays = false;
  await engine.control('u1', 'retry', w(offer));
  assert.deepEqual([did, state()], [['esc', 'esc', 'Go on'], 'resuming']);
  // It asks for something of its own by then: that's it at work.
  lines.push(limit);
  await engine.tick(w('Would you like to run the following command?'));
  await engine.control('u1', 'retry', w('Would you like to run the following command?')).catch(() => {});
  assert.equal(did.length, 3);
});

test('an attempt that comes due while ah is down gets the same half minute, from when it’s first looked at', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T08:00:00Z') });
  const seconds = () => Math.floor(Date.now() / 1000);
  const later = (s: number) => t.mock.timers.setTime(Date.now() + s * 1000);
  for (const settles of [true, false]) {
    const path = await migrated();
    const sent: string[] = [];
    const lines: string[] = [];
    const start = () =>
      new RecoveryEngine(getDb(path), {
        config: () => ({ auto: true, prompt: 'Go on', backoffSeconds: 0, maxBackoffSeconds: 0, jitterSeconds: 0, maxAttempts: 3, maxActionsPerMinute: 10 }) as never,
        record: () => ({ id: 'u1', harness: 'claude', harnessId: 'c1', meta: {} }) as never,
        transcript: async () => ({ adapter: 'claude', file: 'f' }) as never,
        readLines: async (_f, from) => ({ size: lines.length, lines: lines.slice(from) }),
        entries: async () => null,
        version: async () => null,
        fresh: async () => true,
        send: async (_uid, text) => (sent.push(text), { outcome: 'sent' }),
        resume: async () => {},
        restartInPlace: async () => true,
        queueIds: () => [],
        alert: () => {},
        changed: () => {},
      });
    const w = (status: string) => [{ uid: 'u1', agent: 'claude', status, harnessId: 'c1' } as unknown as WindowView];
    const before = start();
    await before.tick(w('idle'));
    lines.push(JSON.stringify({ type: 'assistant', isApiErrorMessage: true, message: { content: [{ type: 'text', text: `Claude AI usage limit reached|${seconds() + 60}` }] } }));
    await before.tick(w('idle'));
    assert.equal(before.view('claude:c1')?.state, 'scheduled');
    later(600);
    const engine = start();
    await engine.tick(w('busy'));
    later(20);
    await engine.tick(w('busy'));
    assert.deepEqual([sent, engine.view('claude:c1')?.state], [[], 'scheduled'], 'looked at again');
    later(settles ? 5 : 11);
    await engine.tick(w(settles ? 'idle' : 'busy'));
    assert.deepEqual([sent, engine.view('claude:c1')?.state], settles ? [['Go on'], 'resuming'] : [[], undefined], settles ? 'continued once it’s quiet' : 'half a minute at work is work');
  }
});

/** An engine with automatic recovery on, whose agent's conversation is what the test says it is. */
async function engineOn(harness: string, o: { lines?: string[]; entries?: Entry[]; path?: string; blind?: () => boolean; held?: string }) {
  const path = o.path ?? (await migrated());
  const did: string[] = [];
  let looks = 0;
  const engine = new RecoveryEngine(getDb(path), {
    config: () => ({ auto: true, prompt: 'Go on', backoffSeconds: 0, maxBackoffSeconds: 0, jitterSeconds: 0, maxAttempts: 5, maxActionsPerMinute: 10 }) as never,
    record: () => ({ id: 'u1', harness, harnessId: 'c1', meta: {} }) as never,
    transcript: async () => (o.blind?.() ? null : { adapter: harness, file: 'f' }) as never,
    // A database read as lines is noise, of a size that says nothing.
    readLines: async (_f, from) => (o.lines ? { size: o.lines.length, lines: o.lines.slice(from) } : { size: 4096, lines: [] }),
    entries: async () => (looks++, o.entries ?? null),
    version: async () => ({ version: JSON.stringify(o.entries ?? null), settled: true }),
    fresh: async () => true,
    send: async () => (did.push('Go on'), { outcome: 'sent' }),
    resume: async () => {},
    restartInPlace: async () => (did.push('restart'), o.held ?? true),
    queueIds: () => [],
    alert: () => {},
    changed: () => {},
  });
  const tick = (agent: string | null, status: string, more: object = {}) => engine.tick([{ uid: 'u1', agent, status, harnessId: 'c1', ...more } as unknown as WindowView]);
  const until = (more: object = {}) => engine.limitedUntil({ uid: 'u1', agent: harness, harnessId: 'c1', ...more } as unknown as WindowView);
  return { did, tick, until, engine, path, looks: () => looks, state: () => engine.view(`${harness}:c1`)?.state };
}
const muse = (event: object) => JSON.stringify({ payload_type: 'runtime.session', payload: { kind: 'run', event } });

test("a crashed agent whose window isn't free for its line needs you, with the reason, and isn't tried again", async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T08:00:00Z') });
  const lines = [muse({ kind: 'started', prompt: 'Fix it' }), muse({ kind: 'assistant_message_committed', text: 'On it' })];
  const { did, tick, engine } = await engineOn('muse', { lines, held: 'Something may be half typed in its terminal.' });
  await tick('muse', 'busy');
  for (let i = 0; i < 30; i++) {
    await tick(null, 'idle');
    t.mock.timers.setTime(Date.now() + 600_000);
  }
  assert.deepEqual(did, ['restart'], 'asked once, and nothing sent');
  const row = engine.view('muse:c1');
  assert.equal(row?.state, 'needs_user');
  assert.match(row!.evidence, /\S\. Something may be half typed in its terminal\.$/);
});

test('an agent ah reads line by line is told to go on once, and left alone when it has: any of them, not only Claude Code and Codex', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T08:00:00Z') });
  const later = (s: number) => t.mock.timers.setTime(Date.now() + s * 1000);
  const lines = [muse({ kind: 'started', prompt: 'Fix it' }), muse({ kind: 'assistant_message_committed', text: 'On it' })];
  const { did, tick, state } = await engineOn('muse', { lines });
  const upTo = async (what: string[]) => {
    for (let i = 0; i < 20 && did.length < what.length; i++) {
      later(10);
      await tick(did.includes('restart') ? 'muse' : null, 'idle');
    }
    assert.deepEqual(did, what);
  };
  await tick('muse', 'busy');
  await tick(null, 'idle'); // it crashed
  await upTo(['restart', 'Go on']);
  lines.push(muse({ kind: 'started', prompt: 'Go on' }));
  await tick('muse', 'busy');
  assert.equal(state(), 'resuming', 'the message itself is no answer to it');
  lines.push(muse({ kind: 'assistant_message_committed', text: 'Done: it’s fixed' }));
  await tick('muse', 'idle');
  assert.equal(state(), undefined, 'it answered');
  for (let i = 0; i < 12; i++) {
    later(601);
    await tick('muse', 'idle');
  }
  assert.deepEqual(did, ['restart', 'Go on'], 'finished, and not told to go on again');
});

test('an agent whose conversation is a database is seen going on too, by when it answered', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T08:00:00Z') });
  const later = (s: number) => t.mock.timers.setTime(Date.now() + s * 1000);
  const entry = (seq: number, role: Entry['role'], text: string): Entry => ({ seq, id: String(seq), role, step: 'message', at: Date.now(), parts: [{ type: 'text', text }] });
  for (const how of ['continued', 'by you', 'refused'] as const) {
    const entries = [entry(1, 'user', 'Fix it'), entry(2, 'assistant', 'On it')];
    const { did, tick, state, looks } = await engineOn('gemini', { entries });
    later(30);
    const limit = { limit: 'Quota reached · resets 11am', limitResetsAt: Math.floor(Date.now() / 1000) + 3600 };
    await tick('gemini', 'idle', limit);
    assert.equal(state(), 'scheduled');
    for (let i = 0; i < 5; i++) await tick('gemini', 'idle', limit);
    assert.ok(looks() <= 1, `read again only when it has changed: ${looks()} times`);
    if (how === 'by you') {
      // Another account, another model: it answered before the reset.
      later(60);
      entries.push(entry(3, 'user', 'try now'), entry(4, 'assistant', 'Done'));
      await tick('gemini', 'idle', limit);
      assert.equal(state(), undefined, 'you moved it on');
    }
    later(3700);
    await tick('gemini', 'idle');
    assert.deepEqual(did, how === 'by you' ? [] : ['Go on'], how);
    later(5);
    entries.push(entry(5, 'user', 'Go on'));
    if (how === 'continued') entries.push(entry(6, 'assistant', 'Done: it’s fixed'));
    await tick('gemini', 'idle');
    for (let i = 0; i < 3; i++) {
      later(601);
      await tick('gemini', 'idle');
      await tick('gemini', 'idle');
    }
    if (how === 'refused') assert.ok(did.length > 1, 'no answer: tried again');
    else assert.deepEqual([did.length, state()], [how === 'by you' ? 0 : 1, undefined], how);
  }
});

test('at its limit until the time the provider named, and no longer than it takes the agent to go on', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T08:00:00Z') });
  const seconds = () => Math.floor(Date.now() / 1000);
  const later = (s: number) => t.mock.timers.setTime(Date.now() + s * 1000);
  const line = (text: string, error = false) => JSON.stringify({ type: 'assistant', isApiErrorMessage: error, message: { content: [{ type: 'text', text }] } });
  const resets = seconds() + 3590;
  const notice = { limit: 'Session limit · resets 9am', limitResetsAt: seconds() + 3600 };

  const lines: string[] = [];
  const a = await engineOn('claude', { lines });
  assert.equal(a.until(), null);
  assert.equal(a.until(notice), notice.limitResetsAt, 'its screen says so before its conversation is read');
  await a.tick('claude', 'busy');
  lines.push(line(`Claude AI usage limit reached|${resets}`, true));
  await a.tick('claude', 'idle', notice);
  assert.equal(a.until(notice), resets, 'to the second in its conversation, to the minute on its screen');
  later(3595);
  assert.equal(a.until(notice), null, 'the reset has passed');

  // More bought, or another account: it answers, and the notice is still on its screen.
  const more: string[] = [];
  const b = await engineOn('claude', { lines: more });
  const again = { limit: 'Session limit · resets 2pm', limitResetsAt: seconds() + 7200 };
  await b.tick('claude', 'busy');
  more.push(line(`Claude AI usage limit reached|${again.limitResetsAt}`, true));
  await b.tick('claude', 'idle', again);
  assert.equal(b.until(again), again.limitResetsAt);
  more.push(line('Done'));
  await b.tick('claude', 'idle', again);
  assert.equal(b.until(again), null, 'it went on');

  // "Go on now": you may know better than the notice.
  const c = await engineOn('claude', { lines: [] });
  await c.tick('claude', 'idle', again);
  assert.equal(c.until(again), again.limitResetsAt);
  await c.engine.control('u1', 'retry', [{ uid: 'u1', agent: 'claude', status: 'idle', harnessId: 'c1' } as unknown as WindowView]);
  assert.deepEqual([c.did, c.until(again)], [['Go on'], null]);
});

test('a limit the agent went on from stays over when ah starts again, and when it went on while ah was down', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T08:00:00Z') });
  const resets = Math.floor(Date.now() / 1000) + 5 * 86_400;
  const line = (text: string, error = false) => JSON.stringify({ type: 'assistant', isApiErrorMessage: error, message: { content: [{ type: 'text', text }] } });
  const notice = { limit: 'Weekly limit · resets Dec 25', limitResetsAt: resets + 30 };
  const lines: string[] = [];
  const before = await engineOn('claude', { lines });
  await before.tick('claude', 'busy');
  lines.push(line(`Claude AI usage limit reached|${resets}`, true));
  await before.tick('claude', 'idle', notice);
  assert.equal(before.until(notice), resets);

  const during = await engineOn('claude', { lines, path: before.path });
  await during.tick('claude', 'idle', notice);
  assert.equal(during.until(notice), resets, 'still at it after a restart');
  lines.push(line('Done'));
  await during.tick('claude', 'idle', notice);
  assert.equal(during.until(notice), null);

  // Far enough back that the limit is no longer in the end of its conversation ah reads first.
  const after = await engineOn('claude', { lines: [line('Done'), line('And the tests pass')], path: before.path });
  await after.tick('claude', 'idle', notice);
  assert.deepEqual([after.until(notice), after.state()], [null, undefined], 'the notice on its screen is the old one');

  // Another House: it ran into its limit and went on, all while ah was down.
  const down = await engineOn('claude', { lines: [line(`Claude AI usage limit reached|${resets}`, true), line('Done')] });
  await down.tick('claude', 'idle', notice);
  assert.deepEqual([down.until(notice), down.state()], [null, undefined]);
});

test('ah starting again between a “Go on” and the answer doesn’t send it twice, nor hold on to a failure the agent got past', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T08:00:00Z') });
  const later = (s: number) => t.mock.timers.setTime(Date.now() + s * 1000);
  const line = (type: string, text: string, error = false) => JSON.stringify({ type, isApiErrorMessage: error, message: { content: [{ type: 'text', text }] } });
  const limit = (inSeconds: number) => line('assistant', `Claude AI usage limit reached|${Math.floor(Date.now() / 1000) + inSeconds}`, true);
  const told = async (lines: string[]) => {
    const a = await engineOn('claude', { lines });
    await a.tick('claude', 'busy');
    lines.push(limit(5));
    await a.tick('claude', 'idle');
    later(10);
    await a.tick('claude', 'idle');
    assert.deepEqual([a.did, a.state()], [['Go on'], 'resuming']);
    return a.path;
  };
  const hour = async (e: Awaited<ReturnType<typeof engineOn>>) => {
    for (let i = 0; i < 6; i++) {
      later(700);
      await e.tick('claude', 'idle');
    }
  };

  // It answered while ah was down.
  const one = [line('user', 'Fix it'), line('assistant', 'On it')];
  const b = await engineOn('claude', { lines: one, path: await told(one) });
  one.push(line('user', 'Go on'), line('assistant', 'Done'));
  await b.tick('claude', 'idle');
  assert.equal(b.state(), undefined, 'going again, as if ah had been there');
  await hour(b);
  assert.deepEqual(b.did, []);

  // ah was back before it wrote a word: the limit it was told to go on from isn't a new one.
  const two = [line('user', 'Fix it'), line('assistant', 'On it')];
  const c = await engineOn('claude', { lines: two, path: await told(two) });
  await c.tick('claude', 'idle');
  await c.tick('claude', 'idle');
  assert.deepEqual([c.did, c.state()], [[], 'resuming']);
  two.push(line('user', 'Go on'), line('assistant', 'Done'));
  await c.tick('claude', 'idle');
  assert.equal(c.state(), undefined);

  // It ran into the next limit instead: that one is.
  const three = [line('user', 'Fix it'), line('assistant', 'On it')];
  const d = await engineOn('claude', { lines: three, path: await told(three) });
  three.push(line('user', 'Go on'), limit(3600));
  await d.tick('claude', 'idle');
  assert.deepEqual([d.did, d.state()], [[], 'scheduled']);

  // Waiting for its reset, and gone on by itself while ah was down: nothing waits any more.
  const four = [line('user', 'Fix it'), line('assistant', 'On it')];
  const e = await engineOn('claude', { lines: four });
  await e.tick('claude', 'busy');
  four.push(limit(3600));
  await e.tick('claude', 'idle');
  assert.ok(e.until());
  four.push(line('user', 'I bought more'), line('assistant', 'Done'));
  const f = await engineOn('claude', { lines: four, path: e.path });
  await f.tick('claude', 'idle');
  assert.deepEqual([f.state(), f.until()], [undefined, null]);
  await hour(f);
  assert.deepEqual(f.did, []);

  // One that crashed had worked before it did: that's no going on, and it's still told.
  const five = [line('user', 'Fix it'), line('assistant', 'On it')];
  const g = await engineOn('claude', { lines: five });
  await g.tick('claude', 'busy');
  await g.tick(null, 'idle');
  const h = await engineOn('claude', { lines: five, path: g.path });
  for (let i = 0; i < 8 && !h.did.includes('Go on') && !g.did.includes('Go on'); i++) {
    later(10);
    await h.tick(h.did.includes('restart') || g.did.includes('restart') ? 'claude' : null, 'idle');
  }
  assert.deepEqual([...g.did, ...h.did], ['restart', 'Go on']);
});

test('told to go on, ten minutes without a word, and it answered while ah was down: it isn’t told again', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T08:00:00Z') });
  const later = (s: number) => t.mock.timers.setTime(Date.now() + s * 1000);
  const line = (type: string, text: string, error = false) => JSON.stringify({ type, isApiErrorMessage: error, message: { content: [{ type: 'text', text }] } });
  const entry = (seq: number, role: Entry['role'], text: string): Entry => ({ seq, id: String(seq), role, step: 'message', at: Date.now(), parts: [{ type: 'text', text }] });
  // The next attempt is planned as ah goes down; or it's due only once ah is back, and its conversation can't be found at the first look.
  for (const when of ['planned', 'blind'] as const)
    for (const harness of ['claude', 'gemini'] as const) {
      const lines = harness === 'claude' ? [line('user', 'Fix it'), line('assistant', 'On it')] : undefined;
      const entries = [entry(1, 'user', 'Fix it'), entry(2, 'assistant', 'On it')];
      const notice = { limit: 'Quota reached · resets 11am', limitResetsAt: Math.floor(Date.now() / 1000) + 5 };
      const a = await engineOn(harness, { lines, entries });
      await a.tick(harness, 'busy');
      later(1);
      lines?.push(line('assistant', `Claude AI usage limit reached|${Math.floor(Date.now() / 1000) + 5}`, true));
      await a.tick(harness, 'idle', lines ? {} : notice);
      later(10);
      await a.tick(harness, 'idle');
      assert.deepEqual([a.did, a.state()], [['Go on'], 'resuming'], `${harness} ${when}`);
      later(60);
      const answer = () => {
        lines?.push(line('user', 'Go on'), line('assistant', 'Done'));
        entries.push(entry(3, 'user', 'Go on'), entry(4, 'assistant', 'Done'));
      };
      if (when === 'blind') answer();
      let blind = when === 'blind';
      if (when === 'planned') {
        // The answer is written, and ah stops before it looks at the conversation again.
        const down = await engineOn(harness, { lines, entries, path: a.path, blind: () => true });
        answer();
        later(610);
        await down.tick(harness, 'idle');
        assert.deepEqual(down.did, []);
      } else later(700);
      const b = await engineOn(harness, { lines, entries, path: a.path, blind: () => blind });
      await b.tick(harness, 'idle');
      blind = false;
      for (let i = 0; i < 6; i++) {
        await b.tick(harness, 'idle');
        later(700);
      }
      assert.deepEqual([b.did, b.state()], [[], undefined], `${harness} ${when}`);
    }
});

test('an agent that crashed, and that you brought back while ah was down, isn’t told to go on after its answer', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T08:00:00Z') });
  const later = (s: number) => t.mock.timers.setTime(Date.now() + s * 1000);
  const line = (type: string, text: string) => JSON.stringify({ type, message: { content: [{ type: 'text', text }] } });
  // Its restart still planned as ah goes down; or made, and the agent not up again in time.
  for (const restarted of [false, true]) {
    const lines = [line('user', 'Fix it'), line('assistant', 'On it')];
    const a = await engineOn('claude', { lines });
    await a.tick('claude', 'busy');
    lines.push(line('assistant', 'Its last words'));
    await a.tick(null, 'busy');
    assert.deepEqual([a.did, a.state()], [[], 'scheduled']);
    if (restarted) {
      for (let i = 0; i < 8 && !a.did.includes('restart'); i++) {
        later(10);
        await a.tick(null, 'idle');
      }
      later(100);
      await a.tick(null, 'idle');
    }
    assert.equal(a.did.includes('Go on'), false);
    lines.push(line('user', 'Where were you?'), line('assistant', 'Done'));
    const b = await engineOn('claude', { lines, path: a.path });
    for (let i = 0; i < 6; i++) {
      await b.tick('claude', 'idle');
      later(700);
    }
    assert.deepEqual([b.did, b.state()], [[], undefined], `restarted: ${restarted}`);
  }
});

test('gone while ah was down, brought back by you, and it answered while ah was down once more: it isn’t told to go on', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T08:00:00Z') });
  const said = (type: 'user' | 'assistant', text: string, error = false) => JSON.stringify({ type, timestamp: new Date().toISOString(), isApiErrorMessage: error, message: { content: [{ type: 'text', text }] } });
  for (const answered of [true, false]) {
    const lines = [said('user', 'Fix it'), said('assistant', 'On it')];
    // ah starts, and finds a session gone that was at work.
    const a = await engineOn('claude', { lines });
    a.engine.sessionEnded({ id: 'u1', harness: 'claude', harnessId: 'c1', meta: {} } as never, 'busy');
    for (let i = 0; i < 200 && !a.state(); i++) await new Promise((r) => setImmediate(r));
    assert.equal(a.state(), 'scheduled');
    // You resume it before ah would, and ah goes down again.
    if (answered) lines.push(said('user', 'carry on'), said('assistant', 'Done: it’s fixed'));
    t.mock.timers.setTime(Date.now() + 600_000);
    const b = await engineOn('claude', { lines, path: a.path });
    for (let i = 0; i < 3; i++) await b.tick('claude', 'idle');
    assert.deepEqual([b.did, b.state()], answered ? [[], undefined] : [['Go on'], 'resuming'], answered ? 'it had answered' : 'it had not');
  }
  // What it ended on is still read: refused, it didn't just crash.
  const lines = [said('user', 'Fix it'), said('assistant', 'You’ve hit your session limit · resets 3pm (Europe/Berlin)', true)];
  const a = await engineOn('claude', { lines });
  a.engine.sessionEnded({ id: 'u1', harness: 'claude', harnessId: 'c1', meta: {} } as never, 'busy');
  for (let i = 0; i < 200 && !a.state(); i++) await new Promise((r) => setImmediate(r));
  const b = await engineOn('claude', { lines, path: a.path });
  await b.tick('claude', 'busy');
  assert.equal(b.engine.view('claude:c1')?.reason, 'rate_limit');
});

/** A limit at 8:00 that's over at 9:00, "Keep going" on; `rec` and `windows` are how the session stands, `resume` what sending to it does. */
async function atItsLimit(t: TestContext, o: { send?: () => Promise<{ outcome: string }>; away?: () => boolean } = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T08:00:00Z') });
  const path = await migrated();
  const did: string[] = [];
  const alerts: string[] = [];
  const rec = { id: 'u1', harness: 'claude', harnessId: 'c1', lifecycle: 'live', endedAt: null as number | null, meta: { 'ah.recovery.auto': true } as Record<string, unknown> };
  const lines = [JSON.stringify({ type: 'user', message: { content: 'Fix it' } })];
  const engine = new RecoveryEngine(getDb(path), {
    config: () => ({ auto: false, prompt: 'Go on', backoffSeconds: 60, maxBackoffSeconds: 60, jitterSeconds: 0, maxAttempts: 2, maxActionsPerMinute: 10 }) as never,
    record: () => rec as never,
    here: () => !o.away?.(),
    transcript: async () => ({ adapter: 'claude', file: 'f' }) as never,
    readLines: async (_f, from) => ({ size: lines.length, lines: lines.slice(from) }),
    entries: async () => null,
    version: async () => null,
    fresh: async () => true,
    send: async () => (did.push('Go on'), o.send ? o.send() : { outcome: 'sent' }),
    resume: async () => void did.push('resume'),
    restartInPlace: async () => (did.push('restart'), true),
    queueIds: () => [],
    alert: (a) => void alerts.push(a.title),
    changed: () => {},
  });
  const tick = (open: boolean, status = 'idle') => engine.tick(open ? [{ uid: 'u1', agent: 'claude', status, harnessId: 'c1' } as unknown as WindowView] : []);
  const at = (time: string) => t.mock.timers.setTime(Date.parse(`2026-12-20T${time}Z`));
  const end = (by?: string) => Object.assign(rec, { lifecycle: 'ended', endedAt: Math.floor(Date.now() / 1000), meta: { ...rec.meta, ...(by ? { 'ah.endedBy': endMark(rec as never, by) } : { [INTERRUPTED]: { cause: 'tmux_server' } }) } });
  // As the registry begins a life: what was marked stays, and is of the last one.
  const back = () => (Object.assign(rec, { lifecycle: 'live', endedAt: null }), (rec.meta['ah.life'] = newLife()), delete rec.meta[INTERRUPTED]);
  await tick(true, 'busy');
  lines.push(JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), isApiErrorMessage: true, message: { content: [{ type: 'text', text: 'You’ve hit your session limit · resets 9am (UTC)' }] } }));
  await tick(true);
  const row = () => engine.view('claude:c1');
  assert.equal(row()?.state, 'scheduled');
  return { engine, did, alerts, tick, at, end, back, row };
}

test('ended on purpose at its limit, it stays ended at the reset, whoever ended it; a crash still goes on', async (t) => {
  for (const by of ['you', 'cc-chief', 'move', undefined]) {
    const s = await atItsLimit(t);
    s.at('08:10:00');
    s.end(by);
    for (const time of ['08:59:00', '09:00:30', '09:05:00', '12:00:00']) {
      s.at(time);
      await s.tick(false);
    }
    assert.deepEqual([s.did, s.alerts], [by ? [] : ['Go on'], []], `ended by ${by ?? 'a crash'}`);
    t.mock.timers.reset();
  }
});

test('ended on purpose and resumed: before the reset it goes on by itself, after it that’s yours to say', async (t) => {
  const early = await atItsLimit(t);
  early.end('you');
  early.at('08:30:00');
  await early.tick(false);
  early.back();
  await early.tick(true);
  assert.deepEqual(early.did, []);
  early.at('09:00:30');
  await early.tick(true);
  assert.deepEqual(early.did, ['Go on']);
  t.mock.timers.reset();
  const late = await atItsLimit(t);
  late.end('you');
  late.at('09:30:00');
  await late.tick(false);
  assert.deepEqual([late.row()?.state, late.row()?.nextAttemptAt], ['waiting_capacity', null]);
  // Asked for, it's done, though it's still marked as ended when that's asked.
  await late.engine.control('u1', 'retry', []);
  await late.tick(false);
  assert.deepEqual([late.did, late.row()?.state], [['Go on'], 'resuming']);
  late.back();
  await late.tick(true);
  assert.equal(late.row()?.state, 'resuming');
});

test('ended on purpose while an attempt is under way: no further one, and no word that it kept failing', async (t) => {
  const s = await atItsLimit(t);
  s.at('09:00:30');
  await s.tick(true);
  assert.deepEqual([s.did, s.row()?.state], [['Go on'], 'resuming']);
  s.at('09:01:00');
  s.end('you');
  for (const time of ['09:01:10', '09:12:00', '09:14:00', '09:30:00', '11:00:00']) {
    s.at(time);
    await s.tick(false);
  }
  assert.deepEqual([s.did, s.alerts], [['Go on'], []]);
});

test('an attempt ah’s own stop cut off isn’t a try: it’s made again, with as many left', async (t) => {
  let stopping = true;
  const s = await atItsLimit(t, { send: async () => {
    if (stopping) throw stoppingNow();
    return { outcome: 'sent' };
  } });
  s.end();
  for (const time of ['09:00:30', '09:00:40', '09:00:50']) {
    s.at(time);
    await s.tick(false);
    assert.deepEqual([s.row()?.state, s.row()?.attempts, s.row()?.nextAttemptAt], ['scheduled', 0, Date.parse('2026-12-20T09:00:00Z') / 1000], time);
  }
  stopping = false;
  s.at('09:01:00');
  await s.tick(false);
  assert.deepEqual([s.row()?.state, s.row()?.attempts], ['resuming', 1]);
});

test('a session that runs on another machine now is kept going there, not here', async (t) => {
  let away = false;
  const s = await atItsLimit(t, { away: () => away });
  s.end('move');
  s.at('08:20:00');
  await s.tick(false);
  assert.equal(s.row()?.state, 'scheduled', 'on its way, it can still come back');
  away = true;
  s.back(); // its record is written anew
  s.at('09:00:30');
  await s.tick(false);
  assert.deepEqual([s.did, s.row()], [[], null]);
  // Back here at a limit it meets again, that's read anew.
  away = false;
  s.at('08:40:00');
  await s.tick(true);
  assert.equal(s.row()?.state, 'scheduled');
});

test('its attempts spent, it answers and fails again before ah looks: that’s new trouble, and it’s told anew; without an answer it stays given up', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T08:00:00Z') });
  const said = (type: 'user' | 'assistant', text: string, error = false) => JSON.stringify({ type, timestamp: new Date().toISOString(), isApiErrorMessage: error, message: { content: [{ type: 'text', text }] } });
  const down = () => said('assistant', 'API Error: 529 Overloaded', true);
  for (const restarted of [false, true]) {
    for (const answered of [true, false]) {
      const lines = [said('user', 'Fix it')];
      const a = await engineOn('claude', { lines });
      await a.tick('claude', 'busy');
      // Refused, told to go on, refused again … until it's given up.
      for (let i = 0; i < 12 && a.state() !== 'failed'; i++) {
        lines.push(down());
        await a.tick('claude', 'idle');
        t.mock.timers.setTime(Date.now() + 5000);
      }
      assert.deepEqual([a.state(), a.did.length], ['failed', 5]);
      // You move it on, and it runs into the next refusal seconds later.
      if (answered) lines.push(said('user', 'carry on'), said('assistant', 'On it'));
      t.mock.timers.setTime(Date.now() + 5000);
      lines.push(down());
      const b = restarted ? await engineOn('claude', { lines, path: a.path }) : a;
      const before = b.did.length;
      for (let i = 0; i < 3; i++) await b.tick('claude', 'idle');
      assert.deepEqual([b.did.length - before, b.state()], answered ? [1, 'resuming'] : [0, 'failed'], `${restarted ? 'ah started again' : 'ah was up'}, ${answered ? 'it had answered' : 'it had not'}`);
    }
  }
});
