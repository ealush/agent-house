// How long an agent is at its usage limit (RecoveryEngine.limitedUntil), which is what its queue waits
// for: the notice in the words Claude Code and Codex really use, on the screen and in the conversation.
// In doubt nothing is held: a message refused costs little, a queue stuck for days a lot.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { migrated } from '../test/migrated.ts';
import { getDb } from './db.ts';
import { RecoveryEngine } from './recovery/engine.ts';
import { limitSeen, resetTime, WORDINGS } from './limitWords.ts';
import type { Entry } from './feed/schema.ts';
import type { WindowView } from './sessions.ts';

const HOUR = 3600;
const now = () => Date.now() / 1000;
const claude = (type: 'user' | 'assistant', text: string, error = false) =>
  JSON.stringify({ type, timestamp: new Date().toISOString(), isApiErrorMessage: error, message: { content: [{ type: 'text', text }] } });
/** A turn of Codex's that failed, as 0.157 to 0.180 end it in its conversation: complete, with an error in it. */
const failed = (message: string, codex_error_info = 'usage_limit_exceeded') =>
  JSON.stringify({ timestamp: new Date().toISOString(), ordinal: 9, type: 'event_msg', payload: { type: 'task_complete', turn_id: 't', last_agent_message: null, error: { message, codex_error_info }, started_at: 1, completed_at: 2, duration_ms: 296 } });
const codex = (role: 'user' | 'assistant', text: string) => JSON.stringify({ timestamp: new Date().toISOString(), type: 'response_item', payload: { type: 'message', role, content: [{ type: 'text', text }] } });

const SESSION = "You've hit your session limit · resets 3pm (Europe/Berlin)";
const WEEKLY = "You've hit your weekly limit · resets Dec 25, 7am (Europe/Berlin)";

/** One at 13:00 in Berlin on 20 December, whose clock the test moves. */
function clock(t: TestContext, iso = '2026-12-20T12:00:00Z') {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(iso) });
  return (hours: number) => t.mock.timers.setTime(Date.now() + hours * HOUR * 1000);
}

async function bed(o: { agent?: string; lines?: string[]; path?: string; auto?: boolean; /** Its conversation, when that's a database. */ entries?: Entry[]; /** Written to in the last hours. */ fresh?: boolean; /** Seconds. */ backoff?: number } = {}) {
  const { agent = 'claude', lines = [], auto = false } = o;
  const path = o.path ?? (await migrated());
  const did: string[] = [];
  const engine = new RecoveryEngine(getDb(path), {
    config: () => ({ auto, prompt: 'Go on', backoffSeconds: o.backoff ?? 0, maxBackoffSeconds: o.backoff ?? 0, jitterSeconds: 0, maxAttempts: 3, maxActionsPerMinute: 100 }) as never,
    record: () => ({ id: 'u1', harness: agent, harnessId: 'c1', meta: {} }) as never,
    transcript: async () => ({ adapter: agent, file: 'f' }) as never,
    readLines: async (_f, from) => ({ size: lines.length, lines: lines.slice(from) }),
    entries: async () => o.entries ?? null,
    version: async () => null,
    fresh: async () => o.fresh ?? true,
    send: async (_uid, text) => (did.push(text), { outcome: 'sent' }),
    resume: async () => {},
    restartInPlace: async () => true,
    queueIds: () => [],
    alert: () => {},
    changed: () => {},
  });
  // What stands on the screen, read as sessions.ts reads it: the same call, look after look.
  let seen: { text: string; at: number } | undefined;
  const window = (screen: string | null, status = 'idle') => {
    const read = limitSeen(agent, (screen ?? '').split('\n').filter((l) => l.trim()), seen, status === 'busy', now());
    seen = read.seen;
    return { uid: 'u1', agent, status, harnessId: 'c1', limit: read.notice?.label ?? null, limitResetsAt: read.notice?.resetsAt ?? null } as unknown as WindowView;
  };
  const tick = (notice: string | null, status = 'idle') => engine.tick([window(notice, status)]);
  /** For how many hours more it's held; null when it isn't. */
  const held = (notice: string | null) => {
    const until = engine.limitedUntil(window(notice));
    return until === null ? null : Math.round((until - now()) / 36) / 100;
  };
  /** What its row says of its limit. */
  const mark = async (screen: string) => {
    const w = window(screen);
    return w.limit && !(await engine.answeredAfter('u1', w.limit, seen!.at)) ? w.limit : null;
  };
  return { did, engine, lines, path, tick, held, mark, limit: (screen: string) => window(screen).limit, state: () => engine.view(`${agent}:c1`)?.state };
}

test('held until the reset its agent names, also after a message it refused, and not once it has answered', async (t) => {
  const go = clock(t);
  // A preset of your own can run Codex where ah finds no conversation: then its screen alone says so.
  for (const kind of ['claude', 'codex', 'codex, on its screen only'] as const) {
    const agent = kind === 'claude' ? 'claude' : 'codex';
    const notice = kind === 'claude' ? SESSION : `■ You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at ${new Date(Date.now() + 2 * HOUR * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}.`;
    const says = (role: 'user' | 'assistant', text: string) => (agent === 'claude' ? claude(role, text) : codex(role, text));
    const b = await bed({ agent });
    const refuse = () => {
      if (kind === 'claude') b.lines.push(claude('assistant', notice, true));
      if (kind === 'codex') b.lines.push(failed(notice.slice(2)));
    };
    b.lines.push(says('user', 'Fix it'), says('assistant', 'On it'));
    await b.tick(null, 'busy');
    b.lines.push(says('user', 'and the tests'));
    refuse();
    await b.tick(notice);
    // Codex cuts the seconds off: the minute it names counts to its end.
    const left = agent === 'codex' ? 2.02 : 2;
    assert.equal(b.held(notice), left, kind);
    // What you say is refused as well, seen in one look or in two.
    b.lines.push(says('user', 'try again'));
    await b.tick(notice, 'busy');
    refuse();
    await b.tick(notice);
    assert.equal(b.held(notice), left, `${kind}: refused again`);
    b.lines.push(says('user', '<command-name>/usage</command-name>'));
    await b.tick(notice);
    assert.equal(b.held(notice), left, `${kind}: a command of its own is no answer`);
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

// Screens and lines as Claude Code 2.1.358 and Codex 0.180.0 wrote them, refused by a stand-in for their provider and answered by it
// after: both leave the notice where it stood.
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const REAL = {
  claude: {
    label: 'Weekly limit · resets 3pm',
    notice: `  ⎿  You've hit your weekly limit · resets 3pm (${ZONE})\n∷ Usage limit reached · set to continue automatically at 3pm`,
    refused: () => claude('assistant', `You've hit your weekly limit · resets 3pm (${ZONE})`, true),
    asked: () => claude('user', 'Go on'),
    answer: () => claude('assistant', 'Answer 2.'),
    broken: () => claude('assistant', 'API Error: Connection error.', true),
    screen: (...rows: string[]) => ['❯ LIMIT please', ...rows, '─'.repeat(80), '❯ ', '─'.repeat(80), '  ⏵⏵ auto mode on (shift+tab to cycle)'].join('\n'),
    more: ['❯ Go on', '● Answer 2.', '✻ Brewed for 0s'],
  },
  codex: {
    label: 'Usage limit · resets 3:00 PM',
    notice: '■ You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://\nchatgpt.com/settings/usage to purchase more credits or try again at 3:00 PM.',
    refused: () => failed('You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 3:00 PM.'),
    asked: () => codex('user', 'Go on'),
    answer: () => codex('assistant', 'Answer 3.'),
    broken: () => failed('stream disconnected before completion', 'other'),
    screen: (...rows: string[]) => ['› LIMIT please', ...rows, '─'.repeat(80), '› Ask Codex to do anything', '─'.repeat(80), '  gpt-6 default · ~/orbit · Say hello'].join('\n'),
    more: ['› Go on', '• Answer 3.', '  Worked for <1s • 12:05'],
  },
};
for (const [agent, a] of Object.entries(REAL)) {
  test(`${agent}: its row says nothing of a limit once it has answered past it, and says so till then and after a new one`, async (t) => {
    const later = clock(t, new Date(2026, 11, 29, 12).toISOString());
    const s = await bed({ agent, lines: [a.asked(), a.answer()] });
    later(0.01);
    s.lines.push(a.asked(), a.refused());
    const [stopped, after] = [a.screen(a.notice), a.screen(a.notice, ...a.more)];
    assert.equal(await s.mark(stopped), a.label, 'an answer from before it ends nothing');
    later(0.1);
    s.lines.push(a.asked());
    assert.equal(await s.mark(stopped), a.label, 'nor does a message to it');
    s.lines.push(a.broken());
    assert.equal(await s.mark(stopped), a.label, 'nor an error of another kind');
    s.lines.push(a.asked(), a.refused());
    assert.equal(await s.mark(stopped), a.label, 'nor one more refusal');
    later(0.1);
    s.lines.push(a.asked(), a.answer());
    assert.equal(await s.mark(after), null, 'its answer does, the notice still there');
    s.lines.push(a.asked(), a.broken());
    assert.equal(await s.mark(after), null, 'an error of another kind doesn’t bring it back');
    // ah starts again: it sees the notice for the first time, after that answer.
    later(0.1);
    const again = await bed({ agent, lines: s.lines, path: s.path });
    assert.equal(await again.mark(after), null, 'answered before ah was there');
    s.lines.push(a.asked(), a.refused());
    assert.equal(await s.mark(a.screen(a.notice, ...a.more, a.notice)), a.label, 'refused again in the same words');
    assert.equal(await again.mark(a.screen(a.notice, ...a.more, a.notice)), a.label);
  });
}

// A turn cut off after the refusal and the session resumed, as those two wrote it: Claude Code answers in its model's place, Codex
// leaves a note to it. Neither is an answer.
const stamp = () => new Date().toISOString();
const CUT = {
  claude: () => [JSON.stringify({ type: 'assistant', timestamp: stamp(), isSidechain: false, message: { model: '<synthetic>', role: 'assistant', stop_reason: 'stop_sequence', stop_sequence: '', type: 'message', content: [{ type: 'text', text: 'No response requested.' }] } })],
  codex: () => [codex('user', '<turn_aborted>\nThe user interrupted the previous turn on purpose.\n</turn_aborted>'), JSON.stringify({ timestamp: stamp(), type: 'event_msg', payload: { type: 'turn_aborted', reason: 'interrupted' } })],
};
for (const agent of ['claude', 'codex'] as const) {
  const a = REAL[agent];
  const cutOff = async (t: TestContext) => {
    const later = clock(t, new Date(2026, 11, 29, 12).toISOString());
    const s = await bed({ agent, lines: [a.asked(), a.answer()] });
    const screen = a.screen(a.notice);
    await s.tick(null, 'busy');
    s.lines.push(a.asked(), a.refused());
    await s.tick(screen);
    later(0.1);
    s.lines.push(a.asked(), ...CUT[agent]());
    return { s, screen };
  };
  test(`${agent}: a turn cut off and resumed is no answer: its row keeps the limit`, async (t) => {
    const { s, screen } = await cutOff(t);
    assert.equal(await s.mark(screen), a.label);
    s.lines.push(a.asked(), a.answer());
    assert.equal(await s.mark(a.screen(a.notice, ...a.more)), null, 'its model’s own is');
  });
  test(`${agent}: a turn cut off and resumed is no answer: its queue stays held`, async (t) => {
    const { s, screen } = await cutOff(t);
    const before = s.held(screen);
    assert.ok(before && before > 2.8, `held till three: ${before}`);
    await s.tick(screen);
    assert.equal(s.held(screen), before);
    await s.tick(screen);
    assert.equal(s.held(screen), before, 'look after look');
    s.lines.push(a.asked(), a.answer());
    await s.tick(a.screen(a.notice, ...a.more));
    assert.equal(s.held(a.screen(a.notice, ...a.more)), null, 'its model’s own ends it');
  });
}

test('without its own refusal in its conversation, only an answer after ah saw the notice ends it; one that quotes a notice doesn’t', async (t) => {
  const later = clock(t, new Date(2026, 11, 29, 12).toISOString());
  const a = REAL.claude;
  const s = await bed({ lines: [a.asked(), a.answer()] });
  assert.equal(await s.mark(a.screen(a.notice)), a.label);
  later(0.1);
  assert.equal(await s.mark(a.screen(a.notice)), a.label);
  s.lines.push(a.asked(), a.answer());
  assert.equal(await s.mark(a.screen(a.notice, ...a.more)), null);
  // A conversation that's a database.
  const entry = (role: string, type = 'text') => ({ role, at: Date.now(), parts: [{ type, text: 'x' }] }) as unknown as Entry;
  const entries = [entry('assistant')];
  const d = await bed({ agent: 'opencode', entries });
  later(0.1);
  assert.equal(await d.mark(a.screen(a.notice)), a.label);
  later(0.1);
  entries.push(entry('user'), entry('assistant', 'notice'));
  assert.equal(await d.mark(a.screen(a.notice)), a.label, 'an error there');
  entries.push(entry('user'), entry('assistant'));
  assert.equal(await d.mark(a.screen(a.notice)), null);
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
    const quoted = agent === 'claude' ? SESSION : `• Like this: ■ ${CODEX('3:00 PM')}`;
    const b = await bed({ agent, lines: [says('user', 'How is a limit worded?'), says('assistant', 'Let me look')] });
    await b.tick(null, 'busy');
    b.lines.push(says('assistant', `Like this: ${quoted}`));
    await b.tick(null, 'busy');
    await b.tick(quoted);
    assert.deepEqual([b.held(quoted), b.state()], [null, undefined], agent);
    const again = await bed({ agent, lines: b.lines });
    await again.tick(quoted);
    assert.deepEqual([again.held(quoted), again.state()], [null, undefined], `${agent}, after a restart`);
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
  a.lines.push(failed("You've hit your usage limit. Try again at Dec 25th, 2026 7:00 AM."), codex('user', 'again'), codex('assistant', 'On it'), codex('user', 'and the tests'));
  await a.tick(null, 'busy');
  await a.tick(notice);
  assert.equal(a.held(notice), 2.02);
  go(1);
  const b = await bed({ agent: 'codex', lines: a.lines, path: a.path });
  await b.tick(notice);
  assert.deepEqual([b.held(notice), b.state()], [1.02, 'waiting_capacity']);
});

/** A refusal, as its agent writes it into its conversation. */
const refusal = (agent: string, notice: string) =>
  agent === 'claude' ? claude('assistant', notice, true) : failed(notice);
const CODEX = (at: string) => `You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at ${at}.`;

/** A time as each agent writes it, `at` (epoch seconds) said `from`: its day only where it names it. */
const timeOf = {
  claude: (at: number, from: number) => new Date(at * 1000).toLocaleString('en-US', { ...(at - from > 24 * HOUR ? { month: 'short', day: 'numeric' } : {}), hour: 'numeric', minute: '2-digit' }).replace(/\s([AP]M)/, (_, x: string) => x.toLowerCase()) + ` (${Intl.DateTimeFormat().resolvedOptions().timeZone})`,
  codex: (at: number, from: number) => {
    const d = new Date(at * 1000);
    const clock = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\s/, ' ');
    return d.toDateString() === new Date(from * 1000).toDateString() ? clock : `${d.toLocaleString('en-US', { month: 'short' })} ${d.getDate()}th, ${d.getFullYear()} ${clock}`;
  },
};

test('each agent’s own words, every one ah knows: held until the time they name, by its screen and by its conversation', async (t) => {
  assert.deepEqual(Object.keys(WORDINGS), Object.keys(timeOf), 'an agent new in the table is walked here too');
  // At one in the afternoon and at ten at night, on the host's clock; to come today, in the night, and in days.
  for (const [agent, w] of Object.entries(WORDINGS) as Array<['claude' | 'codex', (typeof WORDINGS)[string]]>) for (const [like, limit] of Object.entries(w.like)) for (const from of [new Date(2026, 11, 14, 13).getTime() / 1000, new Date(2026, 11, 14, 22).getTime() / 1000]) for (const hours of /session/.test(like) ? [1, 4.5] : [1, 4.5, 9, 23, 100]) {
    t.mock.timers.enable({ apis: ['Date'], now: from * 1000 });
    const words = like.replace('{time}', timeOf[agent](from + hours * HOUR, from));
    const says = agent === 'claude' ? claude : codex;
    const screen = `${agent === 'claude' ? '  ⎿  ' : '■ '}${words}\n\n${agent === 'claude' ? '❯' : '›'} \n  ? for shortcuts`;
    // The minute Codex names counts to its end: it cuts the seconds off.
    const right = (held: number | null) => held !== null && held >= hours && held <= hours + 0.02;
    const b = await bed({ agent, lines: [says('user', 'Fix it')] });
    await b.tick(null, 'busy');
    b.lines.push(refusal(agent, words));
    await b.tick(screen);
    assert.ok(right(b.held(screen)), `${agent}, ${words}: ${b.held(screen)} instead of ${hours}`);
    assert.equal(b.limit(screen)?.replace(/ · resets .*/, ''), limit);
    // Its words alone, as ah finds them before it has read the conversation, and in that conversation alone.
    const seen = await bed({ agent, lines: [says('user', 'Fix it')] });
    await seen.tick(screen);
    assert.ok(right(seen.held(screen)), `${agent}, on its screen alone, ${words}: ${seen.held(screen)}`);
    const told = await bed({ agent, lines: [says('user', 'Fix it'), refusal(agent, words)] });
    await told.tick(null);
    assert.ok(right(told.held(null)), `${agent}, in its conversation alone, ${words}: ${told.held(null)}`);
    t.mock.timers.reset();
  }
});

test('Codex refused while its notice isn’t to be seen (under a panel, or ah was off) is held, and goes on at the reset, once', async (t) => {
  for (const auto of [false, true]) for (const first of ['seen as it came', 'found so']) {
    const go = clock(t);
    const words = CODEX(new Date(Date.now() + 2 * HOUR * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }));
    const how = `${first}, Keep going ${auto ? 'on' : 'off'}`;
    const b = await bed({ agent: 'codex', auto, lines: [codex('user', 'Fix it')] });
    if (first === 'seen as it came') await b.tick(null, 'busy');
    b.lines.push(failed(words));
    await b.tick(null);
    assert.deepEqual([Math.round((b.held(null) ?? 0) * 10), b.state()], [20, auto ? 'scheduled' : 'waiting_capacity'], how);
    go(2 + 61 / HOUR);
    await b.tick(null);
    await b.tick(null);
    assert.deepEqual([b.held(null), b.did], [null, auto ? ['Go on'] : []], how);
    t.mock.timers.reset();
  }
});

test('Codex opened again a day later draws its old notice anew: its “11:33 AM” is yesterday’s, not today’s', async (t) => {
  for (const auto of [false, true]) for (const fresh of [false, true]) {
    t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 14, 7, 52).getTime() });
    const notice = `■ ${CODEX('11:33 AM')}`;
    const lines = [codex('user', 'Fix it'), failed(notice.slice(2))];
    t.mock.timers.setTime(new Date(2026, 11, 15, 8).getTime());
    const b = await bed({ agent: 'codex', auto, lines, fresh });
    await b.tick(notice);
    // Written to in the last hours, it's a limit that ended while ah was off: it goes on where you said so.
    assert.deepEqual([b.held(notice), b.did], [null, auto && fresh ? ['Go on'] : []], `Keep going ${auto ? 'on' : 'off'}, ${fresh ? 'just' : 'long'} written to`);
    t.mock.timers.reset();
  }
});

test('Codex cut off from its provider goes on by itself where you said so', async () => {
  const b = await bed({ agent: 'codex', auto: true, lines: [codex('user', 'Fix it')] });
  await b.tick(null, 'busy');
  b.lines.push(failed('stream disconnected before completion: error sending request', 'other'));
  await b.tick(null);
  await b.tick(null);
  assert.deepEqual(b.did, ['Go on']);
});

test('“sign in again” is over once the agent has answered, also while ah was off; a message to it isn’t that', async () => {
  for (const agent of ['claude', 'codex'] as const) for (const auto of [false, true]) for (const seen of ['running', 'off'] as const) {
    const says = agent === 'claude' ? claude : codex;
    const how = `${agent}, Keep going ${auto ? 'on' : 'off'}, ah ${seen}`;
    let b = await bed({ agent, auto, lines: [says('user', 'Fix it')] });
    /** ah looks again, or is started again. */
    const look = async () => {
      if (seen === 'off') b = await bed({ agent, auto, lines: b.lines, path: b.path });
      await b.tick(null);
      assert.deepEqual(b.did, [], `${how}: never told to go on`);
      return b.state();
    };
    await b.tick(null, 'busy');
    const refused = refusal(agent, 'unexpected status 401 Unauthorized: sign in again');
    b.lines.push(refused);
    assert.equal(await look(), 'needs_user', how);
    b.lines.push(says('user', 'and now?'));
    assert.equal(await look(), 'needs_user', `${how}: written to`);
    b.lines.push(refused);
    assert.equal(await look(), 'needs_user', `${how}: refused again`);
    b.lines.push(says('user', 'signed in'), says('assistant', 'On it'));
    assert.equal(await look(), undefined, `${how}: it answered`);
  }
});

test('its provider down: told to go on as often as set and no more, however its own “Go on” is read; an answer gives it all its attempts back', async (t) => {
  for (const agent of ['claude', 'codex'] as const) for (const [what, words] of [['cut off', 'stream disconnected before completion: error sending request'], ['overloaded', 'API Error: 529 overloaded']]) for (const looks of ['one', 'two'] as const) for (const ah of ['running', 'started again each time'] as const) {
    const go = clock(t);
    const says = agent === 'claude' ? claude : codex;
    const how = `${agent}, ${what}, message and refusal read in ${looks}, ah ${ah}`;
    const refused = () => (agent === 'claude' ? claude('assistant', words, true) : failed(words, 'other'));
    let b = await bed({ agent, auto: true, lines: [says('user', 'Fix it')] });
    let told = 0;
    const look = async () => {
      const had = b.did;
      if (ah !== 'running') b = await bed({ agent, auto: true, lines: b.lines, path: b.path });
      await b.tick(null);
      if (b.did !== had) told += b.did.length;
      else told = b.did.length;
    };
    /** Down for half an hour: each time it's told, it's refused. */
    const down = async () => {
      const from = told;
      let known = told;
      b.lines.push(refused());
      for (let i = 0; i < 30; i++) {
        await look();
        if (told === known) {
          go(1 / 60);
          continue;
        }
        known = told;
        b.lines.push(says('user', 'Go on'));
        if (looks === 'two') await look();
        assert.equal(told, known, `${how}: not told twice for one refusal`);
        b.lines.push(refused());
      }
      return told - from;
    };
    await b.tick(null, 'busy');
    assert.deepEqual([await down(), b.state()], [3, 'failed'], how);
    b.lines.push(says('user', 'and now?'), says('assistant', 'On it'));
    await look();
    assert.equal(b.state(), undefined, `${how}: it answered`);
    assert.deepEqual([await down(), b.state()], [3, 'failed'], `${how}: down again`);
    t.mock.timers.reset();
  }
});

test('written to after its provider failed, and stopped by you before a word: it isn’t told to go on', async (t) => {
  for (const agent of ['claude', 'codex'] as const) for (const looks of ['one', 'two'] as const) {
    const go = clock(t);
    const says = agent === 'claude' ? claude : codex;
    const b = await bed({ agent, auto: true, backoff: 60, lines: [says('user', 'Fix it')] });
    await b.tick(null, 'busy');
    b.lines.push(agent === 'claude' ? claude('assistant', 'API Error: socket hang up', true) : failed('socket hang up', 'other'));
    await b.tick(null);
    assert.equal(b.state(), 'scheduled');
    b.lines.push(says('user', 'leave that, look at atlas'));
    if (looks === 'two') await b.tick(null, 'busy');
    b.lines.push(agent === 'claude' ? claude('user', '[Request interrupted by user]') : codex('user', '<turn_aborted>\n</turn_aborted>'));
    for (let i = 0; i < 5; i++) {
      await b.tick(null);
      go(1 / 60);
    }
    assert.deepEqual([b.did, b.state()], [[], undefined], `${agent}, read in ${looks}`);
    t.mock.timers.reset();
  }
});

test('a refusal in words not known here holds until the time it names, and Claude Code’s fast mode running out holds nothing', async (t) => {
  clock(t);
  for (const words of ['You have reached your Fable limit for this week. It resets Dec 22, 3pm (Europe/Berlin).', 'Weekly limit reached, try again at Dec 22, 3pm (Europe/Berlin)', "You're out of usage credits · resets Dec 22, 3pm (Europe/Berlin)", 'Out of credits until they reset at Dec 22, 3pm (Europe/Berlin)']) {
    const b = await bed({ lines: [claude('user', 'Fix it')] });
    await b.tick(null, 'busy');
    b.lines.push(refusal('claude', words));
    await b.tick(words);
    assert.deepEqual([b.held(words), b.state()], [50, 'waiting_capacity'], words);
  }
  const fast = "You've hit your fast limit · resets 3pm (Europe/Berlin)";
  const b = await bed({ lines: [claude('user', 'Fix it')] });
  await b.tick(null, 'busy');
  await b.tick(fast);
  assert.deepEqual([b.held(fast), b.state()], [null, undefined]);
});

test('Codex refused after it quoted the very same notice, said or printed, is held to the end of the minute it names', async (t) => {
  for (const auto of [false, true]) for (const before of ['nothing', 'said', 'printed']) {
    const go = clock(t);
    const own = `■ ${CODEX(new Date(Date.now() + 2 * HOUR * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }))}`;
    const quote = before === 'printed' ? `  └ orbit: ${own}` : `• Orbit says: ${own}`;
    const b = await bed({ agent: 'codex', auto, lines: [codex('user', 'How are the others?')] });
    await b.tick(null, 'busy');
    if (before === 'printed') b.lines.push(JSON.stringify({ timestamp: new Date().toISOString(), type: 'response_item', payload: { type: 'function_call_output', call_id: 'c', output: `orbit: ${own}` } }), codex('assistant', 'One is at its limit.'));
    if (before === 'said') b.lines.push(codex('assistant', `Orbit says: ${own}`));
    if (before !== 'nothing') {
      await b.tick(quote);
      assert.deepEqual([b.held(quote), b.state()], [null, undefined], `${before}: a quote`);
    }
    b.lines.push(codex('user', 'Go on with atlas'));
    await b.tick(quote, 'busy');
    const screen = `${quote}\n› Go on with atlas\n${own}\n› `;
    await b.tick(screen);
    assert.deepEqual([Math.round(b.held(screen)! * 10), b.state()], [20, auto ? 'scheduled' : 'waiting_capacity'], before);
    go(2 + 55 / HOUR);
    await b.tick(screen);
    assert.notEqual(b.held(screen), null, `${before}: not before that minute has ended`);
    go(6 / HOUR);
    await b.tick(screen);
    assert.deepEqual([b.held(screen), b.did], [null, auto ? ['Go on'] : []], before);
    t.mock.timers.reset();
  }
});

test('refused once more just after the minute its notice names, it’s held for minutes, not until tomorrow', async (t) => {
  // Codex's is over once the minute it names has ended.
  for (const agent of ['claude', 'codex']) for (const auto of [false, true]) for (const late of agent === 'claude' ? [4, 39] : [64, 99]) {
    const go = clock(t);
    const notice = agent === 'claude' ? SESSION : '■ ' + CODEX(new Date(Date.now() + 2 * HOUR * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }));
    const how = `${agent}, Keep going ${auto ? 'on' : 'off'}, ${late} s after it`;
    const says = agent === 'claude' ? claude : codex;
    const b = await bed({ agent, auto });
    b.lines.push(says('user', 'Fix it'));
    await b.tick(null, 'busy');
    b.lines.push(refusal(agent, notice.replace('■ ', '')));
    await b.tick(notice);
    assert.equal(Math.round(b.held(notice)! * 10), 20, how);
    go(2 + late / HOUR);
    await b.tick(notice);
    // Each time it's refused in the same words, a little longer: a minute, then two, never past a quarter of an hour.
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) {
      if (!auto) assert.equal(b.held(notice), null, `${how}: what waits goes in (${i})`);
      b.lines.push(says('user', 'the next one'));
      await b.tick(notice, 'busy');
      b.lines.push(refusal(agent, notice.replace('■ ', '')));
      await b.tick(notice);
      const wait = Math.round((b.held(notice) ?? 0) * 60);
      waits.push(wait);
      go((wait * 60 + 1) / HOUR);
      await b.tick(notice);
      if (auto && b.did.length >= 3) break;
    }
    assert.deepEqual(waits, auto ? waits.map((_, i) => 2 ** i) : [1, 2, 4, 8, 15, 15, 15], how);
    if (auto) assert.deepEqual(b.did, ['Go on', 'Go on', 'Go on'], `${how}: told in short steps`);
    t.mock.timers.reset();
  }
});

test('a time of day that has just passed is that one, one that passed long ago is tomorrow’s, and a date is what it says', () => {
  const at = Date.parse('2026-12-20T14:00:40Z') / 1000; // 3:00:40 pm in Berlin
  const of = (when: string, from = at, agent = '', limit = '') => (resetTime(`${when} (Europe/Berlin)`, from, WORDINGS[agent]?.dayless?.(limit))! - at) / 60;
  assert.deepEqual([of('3pm'), of('2:58pm'), of('3:01pm')].map((m) => Math.round(m * 60)), [-40, -160, 20]);
  assert.equal(Math.round(of('1pm') / 60), 22, 'tomorrow, by then');
  assert.equal(Math.round(of('Dec 21, 3pm') / 60), 24);
  // How far off a time without its day can be depends on the limit. A session's runs five hours: further off, it has passed.
  assert.deepEqual([of('1pm', at, 'claude', 'Session limit'), of('6pm', at, 'claude', 'Session limit'), of('9:30pm', at, 'claude', 'Session limit')].map((m) => Math.round(m / 6) / 10), [-2, 3, -17.5]);
  // Claude Code leaves the day out up to 24 hours ahead: a weekly one's 2 pm, said at 3, is tomorrow's.
  assert.deepEqual([of('2pm', at, 'claude', 'Weekly limit'), of('2:58pm', at, 'claude', 'Weekly limit')].map((m) => Math.round(m)), [22 * 60 + 59, -3]);
  // Codex leaves it out for today only.
  const today = (h: number) => new Date(2026, 11, 20, h).getTime() / 1000;
  assert.deepEqual([resetTime('8:00 AM', today(15), 'today'), resetTime('11:00 PM', today(15), 'today')], [today(8), today(23)]);
  // Just past midnight, 11:59 pm is yesterday's.
  assert.equal(resetTime('11:59pm (Europe/Berlin)', Date.parse('2026-12-20T23:00:10Z') / 1000), Date.parse('2026-12-20T22:59:00Z') / 1000);
});

test('Codex naming no time holds nothing, whatever time stands further down', async (t) => {
  clock(t);
  const screen = "■ You've hit your usage limit. Try again later.\n\n› The build is down, try again at Dec 27th, 2026 3:00 PM.";
  const b = await bed({ agent: 'codex', lines: [codex('user', 'Fix it')] });
  await b.tick(null, 'busy');
  await b.tick(screen);
  assert.equal(b.held(screen), null);
});

test('a weekly limit that ends at that time tomorrow is held until then, also in the hour after it', async (t) => {
  for (const auto of [false, true]) for (const past of [6, 30, 59]) {
    const go = clock(t, '2026-12-20T14:00:00Z'); // 3 pm in Berlin
    go(past / 60);
    const notice = "You've hit your weekly limit · resets 3pm (Europe/Berlin)";
    const b = await bed({ auto, lines: [claude('user', 'Fix it')] });
    await b.tick(null, 'busy');
    b.lines.push(claude('assistant', notice, true));
    await b.tick(notice);
    assert.equal(b.held(notice), Math.round((24 - past / 60) * 100) / 100, `${past} minutes after`);
    go(24 - past / 60 + 0.01);
    await b.tick(notice);
    assert.deepEqual([b.held(notice), b.did], [null, auto ? ['Go on'] : []]);
    t.mock.timers.reset();
  }
});

test('and hit in the very minutes after it, it isn’t told to go on so often that nobody does at the reset', async (t) => {
  for (const past of [0.1, 1, 2, 2.9]) {
    const go = clock(t, '2026-12-20T14:00:00Z'); // 3 pm in Berlin
    go(past / 60);
    const notice = "You've hit your weekly limit · resets 3pm (Europe/Berlin)";
    const b = await bed({ auto: true, lines: [claude('user', 'Fix it')] });
    await b.tick(null, 'busy');
    b.lines.push(claude('assistant', notice, true));
    await b.tick(notice);
    for (let minute = 0, told = 0; minute < 24 * 60 + 5; minute++) {
      go(1 / 60);
      await b.tick(notice);
      if (b.did.length === told) continue;
      told = b.did.length;
      b.lines.push(claude('user', 'Go on'));
      await b.tick(notice, 'busy');
      b.lines.push(minute < 23 * 60 ? claude('assistant', notice, true) : claude('assistant', 'Done'));
      await b.tick(notice);
    }
    assert.deepEqual([b.did.length <= 3, b.state(), b.held(notice)], [true, undefined, null], `${past} minutes after`);
    t.mock.timers.reset();
  }
});

const QUOTED = "You've hit your weekly limit · resets Dec 27, 3pm (Europe/Berlin)";
/** What each agent might quote, in its own words, and as its screen shows that. */
const QUOTE = { claude: QUOTED, codex: `• Like this: ■ ${CODEX('Dec 27th, 2026 3:00 PM')}` };

test('a quoted notice holds nothing after Esc, or a command of yours, either', async (t) => {
  for (const agent of ['claude', 'codex'] as const) for (const auto of [false, true]) {
    const go = clock(t);
    const says = agent === 'claude' ? claude : codex;
    const QUOTED = QUOTE[agent];
    const quote = [says('user', 'How is a limit worded?'), says('assistant', `Like this: ${QUOTED}`)];
    const stopped = agent === 'claude' ? claude('user', '[Request interrupted by user]') : codex('user', '<turn_aborted>\nThe user interrupted the previous turn on purpose.\n</turn_aborted>');
    const after: Record<string, string[]> = {
      Esc: [stopped],
      'a message stopped by Esc': [says('user', 'and Codex?'), stopped],
      ...(agent === 'claude' ? { 'a command': [claude('user', '<command-name>/model</command-name>\n<command-args></command-args>'), claude('user', '<local-command-stdout>Set model to Opus</local-command-stdout>')], 'a shell command': [claude('user', '<bash-input>ls</bash-input>'), claude('user', '<bash-stdout>a.ts</bash-stdout><bash-stderr></bash-stderr>')] } : {}),
    };
    for (const [what, more] of Object.entries(after)) {
      const b = await bed({ agent, auto, lines: [says('user', 'Hello')] });
      await b.tick(null, 'busy');
      b.lines.push(...quote);
      await b.tick(QUOTED);
      b.lines.push(...more);
      await b.tick(QUOTED);
      await b.tick(QUOTED);
      assert.deepEqual([b.held(QUOTED), b.state()], [null, undefined], `${agent}: ${what}`);
      const again = await bed({ agent, auto, lines: b.lines });
      await again.tick(QUOTED);
      assert.deepEqual([again.held(QUOTED), again.state()], [null, undefined], `${agent}: ${what}, and ah started again`);
      go(0);
    }
    t.mock.timers.reset();
  }
});

test('nor however it’s quoted: without its time zone, in bold or as code, printed by a command, written into a file', async (t) => {
  const bare = "You've hit your weekly limit · resets Dec 27, 3pm";
  const codexs = "You've hit your usage limit. Upgrade to Pro or try again at Dec 27th, 2026 3:00 PM.";
  const wrote = (agent: string, kind: 'call' | 'output', text: string) =>
    agent === 'claude'
      ? JSON.stringify({ type: kind === 'call' ? 'assistant' : 'user', timestamp: new Date().toISOString(), message: { content: [kind === 'call' ? { type: 'tool_use', id: 't1', name: 'Write', input: { file_path: 'a.txt', content: text } } : { type: 'tool_result', tool_use_id: 't1', content: text }] } })
      : JSON.stringify({ timestamp: new Date().toISOString(), type: 'response_item', payload: kind === 'call' ? { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['echo', text] }) } : { type: 'function_call_output', call_id: 'c', output: text } });
  for (const agent of ['claude', 'codex'] as const) for (const auto of [false, true]) {
    clock(t);
    const says = agent === 'claude' ? claude : codex;
    // What it writes, and how that stands on its screen.
    const quotes: Record<string, [string, string]> = {
      'words after it': [says('assistant', `It says "${bare}", so it was the weekly one.`), `● It says "${bare}", so it was the weekly one.`],
      'at its end': [says('assistant', `It says: ${bare}`), `● It says: ${bare}`],
      'as code': [says('assistant', `It looks for \`${bare}\` there.`), `● It looks for ${bare} there.`],
      'in bold': [says('assistant', "You've hit your **weekly limit** · resets **Dec 27, 3pm**"), `● ${bare}`],
      'Codex’s words': [says('assistant', `"${codexs}"`), `● "${codexs}"`],
      'a command’s output': [wrote(agent, 'output', `a.txt:1:${bare}\na.txt:2:${codexs}`), `  ⎿  a.txt:1:${bare}`],
      'a file it writes': [wrote(agent, 'call', `${bare}\nand more`), `  ⎿  1 ${bare}`],
    };
    for (const [what, [line, shown]] of Object.entries(quotes)) for (const below of ['❯ and now?\n  ⎿  Interrupted', '❯ /model\n  ⎿  Set model to Opus']) {
      const screen = `${shown}\n\n${below}\n────────\n❯ `;
      const b = await bed({ agent, auto, lines: [says('user', 'Hello')] });
      await b.tick(null, 'busy');
      b.lines.push(says('user', 'How is a limit worded?'), line);
      await b.tick(shown);
      b.lines.push(says('user', 'and now?'));
      await b.tick(screen);
      await b.tick(screen);
      assert.deepEqual([b.held(screen), b.state()], [null, undefined], `${agent}: ${what}`);
      const again = await bed({ agent, auto, lines: b.lines });
      await again.tick(screen);
      assert.deepEqual([again.held(screen), again.state()], [null, undefined], `${agent}: ${what}, and ah started again`);
    }
    t.mock.timers.reset();
  }
});

test('nor in an agent whose conversation is a database, whose own limit does hold', async (t) => {
  clock(t);
  const entry = (seq: number, role: Entry['role'], text: string): Entry => ({ seq, id: String(seq), role, step: 'message', at: Date.now(), parts: [{ type: 'text', text }] });
  for (const agent of ['opencode', 'hermes', 'goose', 'gemini']) for (const auto of [false, true]) {
    const b = await bed({ agent, auto, entries: [entry(1, 'user', 'How is a limit worded?'), entry(2, 'assistant', `Like this: ${QUOTED}`)] });
    await b.tick(QUOTED);
    await b.tick(QUOTED);
    assert.deepEqual([b.held(QUOTED), b.state()], [null, undefined], agent);
    const unread = await bed({ agent, auto });
    await unread.tick(QUOTED);
    assert.deepEqual([unread.held(QUOTED), unread.state()], [null, undefined], `${agent}: its conversation can’t be read`);
    const real = await bed({ agent, auto, entries: [entry(1, 'user', 'Fix it'), entry(2, 'assistant', 'On it')] });
    await real.tick(QUOTED);
    assert.equal(real.held(QUOTED), 7 * 24 + 2, `${agent}: refused in the middle of its turn`);
  }
});

test('nor when its agent died before it answered you, and was brought back with the quote on its screen', async (t) => {
  clock(t);
  for (const agent of ['claude', 'codex'] as const) {
    const says = agent === 'claude' ? claude : codex;
    const QUOTED = QUOTE[agent];
    const lines = [says('user', 'How is a limit worded?'), says('assistant', `Like this: ${QUOTED}`), says('user', 'and Codex?')];
    const b = await bed({ agent, lines });
    await b.tick(QUOTED);
    await b.tick(QUOTED);
    assert.deepEqual([b.held(QUOTED), b.state()], [null, undefined], agent);
    // Refused in its own words, it is a limit, whatever was quoted. Codex says so on its screen alone.
    if (agent === 'claude') lines.push(refusal(agent, QUOTED));
    const now = agent === 'claude' ? QUOTED : `${QUOTED}\n› and Codex?\n■ ${CODEX('Dec 27th, 2026 3:00 PM')}`;
    await b.tick(now);
    assert.ok((b.held(now) ?? 0) > 7 * 24 - 24, `${agent}: refused`);
  }
});

test('cancelled, it stays so while the notice stands, also when ah starts again, and what waits still waits', async (t) => {
  const go = clock(t);
  const b = await bed({ auto: true, lines: [claude('user', 'Hello')] });
  await b.tick(null, 'busy');
  b.lines.push(claude('user', 'Fix it'), claude('assistant', SESSION, true));
  await b.tick(SESSION);
  assert.equal(b.state(), 'scheduled');
  await b.engine.control('u1', 'cancel', []);
  await b.tick(SESSION);
  const again = await bed({ auto: true, lines: b.lines, path: b.path });
  await again.tick(SESSION);
  await again.tick(SESSION);
  for (const [who, x] of [['this ah', b], ['the next', again]] as const) assert.deepEqual([x.state(), x.held(SESSION)], [undefined, 2], who);
  go(2.1);
  for (const x of [b, again]) {
    await x.tick(SESSION);
    await x.tick(SESSION);
    assert.deepEqual([x.did, x.held(SESSION)], [[], null]);
  }
  // Refused anew, it's planned anew.
  b.lines.push(claude('user', 'now?'), claude('assistant', "You've hit your session limit · resets 8pm (Europe/Berlin)", true));
  await b.tick(null);
  assert.equal(b.state(), 'scheduled');
  // And an answer before the reset lets what waits go.
  const free = await bed({ auto: true, lines: [claude('user', 'Hello')] });
  await free.tick(null, 'busy');
  free.lines.push(claude('user', 'Fix it'), claude('assistant', "You've hit your session limit · resets 8pm (Europe/Berlin)", true));
  await free.tick(null);
  await free.engine.control('u1', 'cancel', []);
  free.lines.push(claude('user', 'and now?'), claude('assistant', 'Done'));
  await free.tick(null);
  assert.equal(free.held(null), null);
});
