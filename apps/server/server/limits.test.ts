// How long an agent is at its usage limit (RecoveryEngine.limitedUntil), which is what its queue waits
// for: the notice in the words Claude Code and Codex really use, on the screen and in the conversation.
// In doubt nothing is held: a message refused costs little, a queue stuck for days a lot.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { migrated } from '../test/migrated.ts';
import { getDb } from './db.ts';
import { RecoveryEngine } from './recovery/engine.ts';
import { resetTime, screenLimit } from './limitWords.ts';
import type { WindowView } from './sessions.ts';

const HOUR = 3600;
const now = () => Date.now() / 1000;
const claude = (type: 'user' | 'assistant', text: string, error = false) =>
  JSON.stringify({ type, timestamp: new Date().toISOString(), isApiErrorMessage: error, message: { content: [{ type: 'text', text }] } });
const codex = (role: 'user' | 'assistant', text: string) => JSON.stringify({ timestamp: new Date().toISOString(), type: 'response_item', payload: { type: 'message', role, content: [{ type: 'text', text }] } });

const SESSION = "You've hit your session limit · resets 3pm (Europe/Berlin)";
const WEEKLY = "You've hit your weekly limit · resets Dec 25, 7am (Europe/Berlin)";

/** One at 13:00 in Berlin on 20 December, whose clock the test moves. */
function clock(t: TestContext, iso = '2026-12-20T12:00:00Z') {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(iso) });
  return (hours: number) => t.mock.timers.setTime(Date.now() + hours * HOUR * 1000);
}

async function bed(o: { agent?: string; lines?: string[]; path?: string; auto?: boolean } = {}) {
  const { agent = 'claude', lines = [], auto = false } = o;
  const path = o.path ?? (await migrated());
  const did: string[] = [];
  const engine = new RecoveryEngine(getDb(path), {
    config: () => ({ auto, prompt: 'Go on', backoffSeconds: 0, maxBackoffSeconds: 0, jitterSeconds: 0, maxAttempts: 3, maxActionsPerMinute: 100 }) as never,
    record: () => ({ id: 'u1', harness: agent, harnessId: 'c1', meta: {} }) as never,
    transcript: async () => ({ adapter: agent, file: 'f' }) as never,
    readLines: async (_f, from) => ({ size: lines.length, lines: lines.slice(from) }),
    entries: async () => null,
    version: async () => null,
    fresh: async () => true,
    send: async (_uid, text) => (did.push(text), { outcome: 'sent' }),
    resume: async () => {},
    restartInPlace: async () => true,
    queueIds: () => [],
    alert: () => {},
    changed: () => {},
  });
  // What stands on the screen, read as sessions.ts reads it, from when this ah first saw it.
  let first: { notice: string; at: number } | null = null;
  const window = (notice: string | null, status = 'idle') => {
    if (notice && first?.notice !== notice) first = { notice, at: now() };
    const limit = notice ? screenLimit([notice], first!.at, now()) : null;
    const when = limit?.match(/resets (.+)$/)?.[1];
    return { uid: 'u1', agent, status, harnessId: 'c1', limit, limitResetsAt: when ? resetTime(when, first!.at) : null } as unknown as WindowView;
  };
  const tick = (notice: string | null, status = 'idle') => engine.tick([window(notice, status)]);
  /** For how many hours more it's held; null when it isn't. */
  const held = (notice: string | null) => {
    const until = engine.limitedUntil(window(notice));
    return until === null ? null : Math.round((until - now()) / 36) / 100;
  };
  return { did, engine, lines, path, tick, held, state: () => engine.view(`${agent}:c1`)?.state };
}

test('held until the reset its agent names, also after a message it refused, and not once it has answered', async (t) => {
  const go = clock(t);
  // Codex's conversation may not hold its refusals at all: then its screen alone says so.
  for (const kind of ['claude', 'codex', 'codex, on its screen only'] as const) {
    const agent = kind === 'claude' ? 'claude' : 'codex';
    const notice = kind === 'claude' ? SESSION : `■ You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at ${new Date(Date.now() + 2 * HOUR * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}.`;
    const says = (role: 'user' | 'assistant', text: string) => (agent === 'claude' ? claude(role, text) : codex(role, text));
    const b = await bed({ agent });
    const refuse = () => {
      if (kind === 'claude') b.lines.push(claude('assistant', notice, true));
      if (kind === 'codex') b.lines.push(JSON.stringify({ timestamp: new Date().toISOString(), type: 'event_msg', payload: { type: 'error', message: notice.slice(2) } }));
    };
    b.lines.push(says('user', 'Fix it'), says('assistant', 'On it'));
    await b.tick(null, 'busy');
    b.lines.push(says('user', 'and the tests'));
    refuse();
    await b.tick(notice);
    assert.equal(b.held(notice), 2, kind);
    // What you say is refused as well, seen in one look or in two.
    b.lines.push(says('user', 'try again'));
    await b.tick(notice, 'busy');
    refuse();
    await b.tick(notice);
    assert.equal(b.held(notice), 2, `${kind}: refused again`);
    b.lines.push(says('user', '<command-name>/usage</command-name>'));
    await b.tick(notice);
    assert.equal(b.held(notice), 2, `${kind}: a command of its own is no answer`);
    // More was bought: it answers, and the notice stays on its screen.
    b.lines.push(says('user', 'and now?'), says('assistant', 'Done'));
    await b.tick(notice);
    assert.deepEqual([b.held(notice), b.state()], [null, undefined], `${kind}: it answered`);
    await b.tick(notice);
    b.lines.push(says('user', '<command-name>/usage</command-name>'));
    await b.tick(notice);
    assert.deepEqual([b.held(notice), b.state()], [null, undefined], `${kind}: and stays over`);
  }
  const left = await bed();
  await left.tick(null, 'busy');
  left.lines.push(claude('assistant', SESSION, true));
  await left.tick(SESSION);
  go(2.01);
  await left.tick(SESSION);
  assert.equal(left.held(SESSION), null, 'nor past the reset');
});

test('ah started again after the reset doesn’t take today’s 3pm for tomorrow’s', async (t) => {
  const go = clock(t);
  for (const lines of ['kept', 'none'] as const)
    for (const answered of [true, false]) {
      const a = await bed();
      await a.tick(null, 'busy');
      if (lines === 'kept') a.lines.push(claude('assistant', SESSION, true));
      await a.tick(SESSION);
      assert.equal(a.held(SESSION), 2);
      go(2.1);
      if (answered) a.lines.push(claude('user', 'go'), claude('assistant', 'Done'));
      await a.tick(SESSION);
      go(2);
      const b = await bed({ lines: a.lines, path: a.path });
      await b.tick(SESSION);
      assert.equal(b.held(SESSION), null, `${lines} ${answered}`);
      // Another House, or a database from before: only its conversation tells.
      if (lines === 'kept') {
        const c = await bed({ lines: a.lines });
        await c.tick(SESSION);
        assert.equal(c.held(SESSION), null, `${answered} without the row`);
      }
      go(24 - 4.1);
    }
});

test('and before the reset, holds on', async (t) => {
  const go = clock(t);
  const a = await bed();
  await a.tick(null, 'busy');
  a.lines.push(claude('assistant', SESSION, true));
  await a.tick(SESSION);
  go(1);
  const b = await bed({ lines: a.lines, path: a.path });
  await b.tick(SESSION);
  assert.equal(b.held(SESSION), 1);
});

test('an answer ends it whatever became of recovery: paused, out of attempts, or given while ah was down', async (t) => {
  const go = clock(t);
  for (const was of ['paused', 'failed', 'down'] as const) {
    const a = await bed({ auto: was !== 'down' });
    await a.tick(null, 'busy');
    a.lines.push(claude('assistant', WEEKLY, true));
    await a.tick(WEEKLY);
    if (was === 'paused') await a.engine.control('u1', 'pause', []);
    if (was === 'failed') {
      const window = { uid: 'u1', agent: 'claude', status: 'idle', harnessId: 'c1' } as unknown as WindowView;
      for (let i = 0; i < 4 && a.state() !== 'failed'; i++) {
        await a.engine.control('u1', 'retry', [window]);
        a.lines.push(claude('user', 'Go on'));
        await a.tick(WEEKLY, 'busy');
        a.lines.push(claude('assistant', WEEKLY, true));
        await a.tick(WEEKLY);
      }
    }
    assert.deepEqual([a.state(), (a.held(WEEKLY) ?? 0) > 100], [was === 'down' ? 'waiting_capacity' : was === 'paused' ? 'stopped' : 'failed', true]);
    a.lines.push(claude('user', 'go'), claude('assistant', 'Done'));
    go(0.5);
    const b = was === 'down' ? await bed({ lines: a.lines, path: a.path }) : a;
    await b.tick(WEEKLY);
    await b.tick(null);
    assert.deepEqual([b.held(null), b.held(WEEKLY), b.state()], [null, null, undefined], was);
    go(-0.5);
  }
});

test('the five-hour limit over, then the weekly one: held for the one that counts', async (t) => {
  const go = clock(t);
  for (const looks of [1, 2]) {
    const a = await bed();
    await a.tick(null, 'busy');
    // Older versions of Claude Code wrote the second it resets, not the words they show.
    a.lines.push(claude('assistant', `Claude AI usage limit reached|${now() + 2 * HOUR}`, true));
    await a.tick(SESSION);
    go(2.1);
    a.lines.push(claude('user', 'the next one'));
    if (looks === 2) await a.tick(null, 'busy');
    a.lines.push(claude('assistant', WEEKLY, true));
    await a.tick(WEEKLY);
    assert.ok((a.held(WEEKLY) ?? 0) > 100, `${looks}: ${a.held(WEEKLY)}`);
    // Both still on its screen: the later one is the one it's at.
    const both = await bed();
    await both.tick(`${SESSION} ${WEEKLY}`);
    assert.ok((both.held(`${SESSION} ${WEEKLY}`) ?? 0) > 100);
    go(-2.1);
  }
});

test('a notice’s day is the one nearest to it, in the time zone it names, and never holds longer than any limit runs', async (t) => {
  const go = clock(t, '2026-12-28T12:00:00Z');
  const at = async (notice: string) => {
    const b = await bed();
    b.lines.push(claude('user', 'Fix it'));
    await b.tick(notice);
    return b.held(notice);
  };
  const weekly = (when: string) => `You've hit your weekly limit · resets ${when}`;
  assert.equal(await at(weekly('Jan 2, 7am (Europe/Berlin)')), 114, 'over New Year');
  assert.equal(await at(weekly('Dec 27, 7am (Europe/Berlin)')), null);
  assert.equal(await at(weekly('12pm (America/New_York)')), 5);
  assert.equal(await at(weekly('Jan 20, 7am (Europe/Berlin)')), null, 'no limit runs that long: misread, or not one of these');
  assert.equal(await at(weekly('7am (Nowhere/Atall)')), null);
  go(5 * 24);
  assert.equal(await at(weekly('Dec 31, 7am (Europe/Berlin)')), null, 'last year’s');
});

test('a notice an agent only quotes holds nothing', async (t) => {
  clock(t);
  for (const agent of ['claude', 'codex']) {
    const says = agent === 'claude' ? claude : codex;
    const b = await bed({ agent, lines: [says('user', 'How is a limit worded?'), says('assistant', 'Let me look')] });
    await b.tick(null, 'busy');
    b.lines.push(says('assistant', `Like this: ${SESSION}`));
    await b.tick(null, 'busy');
    await b.tick(SESSION);
    assert.deepEqual([b.held(SESSION), b.state()], [null, undefined], agent);
    const again = await bed({ agent, lines: b.lines });
    await again.tick(SESSION);
    assert.deepEqual([again.held(SESSION), again.state()], [null, undefined], `${agent}, after a restart`);
  }
});

test('refused each time it’s told to go on, it’s told maxAttempts times and no more', async (t) => {
  const go = clock(t);
  const b = await bed({ auto: true });
  await b.tick(null, 'busy');
  const refused = claude('assistant', 'API Error: 429 rate_limit_error', true);
  b.lines.push(refused);
  for (let i = 0; i < 12; i++) {
    const told = b.did.length;
    await b.tick(null);
    go(0.01);
    if (b.did.length === told) continue;
    b.lines.push(claude('user', 'Go on'));
    await b.tick(null, 'busy');
    b.lines.push(refused);
  }
  assert.deepEqual([b.did.length, b.state()], [3, 'failed']);
});

test('ah starting again ends nothing for an older error the agent had long gone on from', async (t) => {
  const go = clock(t);
  // A crash, after an error of an hour before.
  const crashed = await bed({ auto: false });
  crashed.lines.push(claude('assistant', 'API Error: 529 overloaded', true), claude('user', 'again'), claude('assistant', 'On it'));
  await crashed.tick(null, 'busy');
  const gone = (e: RecoveryEngine) => e.tick([{ uid: 'u1', agent: null, status: 'idle', harnessId: 'c1' } as unknown as WindowView]);
  await gone(crashed.engine);
  assert.equal(crashed.state(), 'recoverable');
  const back = await bed({ lines: crashed.lines, path: crashed.path });
  await back.tick(null);
  assert.equal(back.state(), 'recoverable', 'the crash is still there to be continued');

  // A limit only its screen tells of, in a conversation that had a longer one before, and went on from it.
  const notice = `■ You've hit your usage limit. Try again at ${new Date(Date.now() + 2 * HOUR * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}.`;
  const a = await bed({ agent: 'codex' });
  a.lines.push(JSON.stringify({ timestamp: new Date().toISOString(), type: 'event_msg', payload: { type: 'error', message: "You've hit your usage limit. Try again at Dec 25th, 2026 7:00 AM." } }), codex('user', 'again'), codex('assistant', 'On it'), codex('user', 'and the tests'));
  await a.tick(null, 'busy');
  await a.tick(notice);
  assert.equal(a.held(notice), 2);
  go(1);
  const b = await bed({ agent: 'codex', lines: a.lines, path: a.path });
  await b.tick(notice);
  assert.deepEqual([b.held(notice), b.state()], [1, 'waiting_capacity']);
});
