// A queue at its agent's usage limit, black box: what waits stays until the reset the provider
// named, says so, and goes in then. Your own word (a message you send, Send now) goes at once, past it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanup, http, startAh, until } from './helpers.ts';
import { bedDir, fakePresets, launch, startBed, windows } from './fake-agents.ts';
import { agentToken } from './hosts-bed.ts';

test('what’s queued at a usage limit waits for the reset, and says so; yours goes in when you say', async () => {
  const log = join(mkdtempSync(join(tmpdir(), 'ah-log-')), 'prompts.log');
  const ah = await startBed({ recovery: { auto: false } }, { FAKE_HARNESS_LOG: log });
  const got = (text: string) => (existsSync(log) ? readFileSync(log, 'utf8') : '').split('\n').filter((l) => l.includes(text)).length;
  try {
    const [s, other] = await Promise.all([launch(ah, 'claude', ah.project, 'Limited'), launch(ah, 'claude', ah.project, 'Other')]);
    const send = (text: string, headers: Record<string, string> = {}) => http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text }, headers });
    const view = async () => (await windows(ah)).find((w) => w.uid === s.uid);
    await send('SLOW 2500');
    await until(async () => (await view())?.status === 'busy', 10_000, 'working');
    assert.equal((await send('RATELIMIT 3600')).json().outcome, 'queued');
    assert.equal((await send('queued by you')).json().outcome, 'queued');
    assert.equal((await send('send this now')).json().outcome, 'queued');
    await until(() => got('RATELIMIT') === 1, 20_000, 'it ran into its limit');
    await until(async () => (await view())?.queueHeld?.reason === 'limit', 10_000, 'says what it waits for');
    const theirs = await send('from another session', { 'x-ah-session': other.uid, 'x-ah-session-token': await agentToken(ah.tmux('display-message', '-p', '-t', other.id, '#{pane_pid}').trim()) });
    assert.equal(theirs.json().outcome, 'queued', `another session’s waits with them: ${theirs.body}`);
    const waiting = async (): Promise<Array<{ id: string; text: string }>> => {
      const queue = (await http(ah, 'GET', `/api/sessions/${s.uid}/queue`)).json();
      return queue.items ?? queue;
    };
    const held = await waiting();
    assert.equal(held.length, 3);

    // Yours goes in at once, past those. It's refused, as they would be, and they stay as they were.
    const mine = await send('RATELIMIT 3600 yours');
    assert.equal(mine.json().outcome, 'delivered', mine.body);
    await until(() => got('yours') === 1, 10_000, 'yours goes in');
    await until(async () => (await view())?.queueHeld?.reason === 'limit', 15_000, 'at its limit still');
    await new Promise((res) => setTimeout(res, 2000));
    assert.deepEqual((await waiting()).map((q) => q.id), held.map((q) => q.id));
    assert.deepEqual([got('queued by you'), got('send this now'), got('from another session')], [0, 0, 0]);

    const now = held.find((q) => q.text === 'send this now')!;
    const pressed = await http(ah, 'POST', `/api/sessions/${s.uid}/queue/${now.id}/send-now`);
    assert.equal(pressed.status, 200, pressed.body);
    await until(() => got('send this now') === 1, 10_000, 'Send now is your word');
    // It answered: whatever its notice still says, it isn't at its limit any more.
    await until(() => got('queued by you') === 1 && got('from another session') === 1, 30_000, 'the rest follow');
    const order = readFileSync(log, 'utf8');
    assert.ok(order.indexOf('queued by you') < order.indexOf('from another session'), 'in their order');
  } finally {
    await cleanup(ah);
  }
});

for (const agent of ['claude', 'codex']) {
  test(`${agent}: a limit lifted early is off its row once it answers, though the notice still stands on its screen; a message alone doesn't take it off, and a new one sets it again`, async () => {
    const ah = await startBed({ recovery: { auto: false } });
    try {
      const s = await launch(ah, agent, ah.project, 'Limited');
      const view = async () => (await windows(ah)).find((w) => w.uid === s.uid);
      const send = (text: string) => http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text } });
      const screen = () => ah.tmux('capture-pane', '-p', '-t', s.id);
      const marked = async () => { const w = await view(); return [!!w?.limit, !!w?.limitResetsAt, w?.detail === w?.limit]; };
      const on = async (why: string) => until(async () => !!(await view())?.limit, 20_000, why);
      await send('RATELIMIT 7200');
      await on('its limit is on its row');
      assert.deepEqual(await marked(), [true, true, true]);
      // Refused once more: neither what you said nor its error is an answer.
      await send('RATELIMIT 7200 again');
      await until(() => screen().includes('DONE RATELIMIT 7200 again'), 20_000, 'refused again');
      await on('still on');
      await new Promise((res) => setTimeout(res, 4000));
      assert.deepEqual(await marked(), [true, true, true]);
      // Another account signed in: it answers, two hours early.
      await send('Count the boats');
      await until(() => screen().includes('DONE Count the boats'), 20_000, 'answered');
      await until(async () => { const w = await view(); return w && ['idle', 'attention'].includes(w.status) && !w.limit; }, 10_000, 'off its row');
      assert.match(screen(), /hit your/, 'the notice still stands there');
      const w = await view();
      assert.deepEqual([w.limit, w.limitResetsAt, /limit/i.test(w.detail ?? '')], [null, null, false]);
      // The same words again, by a new refusal.
      await send('RATELIMIT 7200 anew');
      await until(() => screen().includes('DONE RATELIMIT 7200 anew'), 20_000, 'refused anew');
      await on('on again');
    } finally {
      await cleanup(ah);
    }
  });
}

test('left alone, it goes in at the reset, once, and with “Keep going” on nothing else does', async () => {
  const log = join(mkdtempSync(join(tmpdir(), 'ah-log-')), 'prompts.log');
  const ah = await startBed({ recovery: { auto: false, jitterSeconds: 0 } }, { FAKE_HARNESS_LOG: log });
  const got = (text: string) => (existsSync(log) ? readFileSync(log, 'utf8') : '').split('\n').filter((l) => l.includes(text)).length;
  try {
    await Promise.all([false, true].map(async (auto) => {
      const s = await launch(ah, 'claude', ah.project, `Limited ${auto}`);
      const text = `after the reset, ${auto ? 'kept going' : 'by itself'}`;
      const send = (text: string) => http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text } });
      const view = async () => (await windows(ah)).find((w) => w.uid === s.uid);
      if (auto) await http(ah, 'POST', `/api/sessions/${s.uid}/recovery`, { body: { auto } });
      await send('SLOW 2500');
      await until(async () => (await view())?.status === 'busy', 10_000, 'working');
      await send('RATELIMIT 14 exact');
      await send(text);
      const { resetsAt, state } = await until(async () => (await view())?.recovery, 20_000, 'at its limit');
      assert.equal(state, auto ? 'scheduled' : 'waiting_capacity');
      await until(() => got(text) === 1, 40_000, 'it goes in');
      assert.ok(Date.now() / 1000 >= resetsAt, 'not before the reset');
      await until(async () => !(await view())?.recovery, 20_000, 'going again');
      await new Promise((res) => setTimeout(res, 3000));
      assert.equal(got(text), 1);
    }));
    assert.equal(got('Continue where you left off'), 0, 'what was queued is what it goes on with');
  } finally {
    await cleanup(ah);
  }
});

test('yours goes past what another session has waiting, also sent the moment the limit shows', async () => {
  const log = join(mkdtempSync(join(tmpdir(), 'ah-log-')), 'prompts.log');
  const ah = await startBed({ recovery: { auto: false } }, { FAKE_HARNESS_LOG: log });
  const got = (text: string) => (existsSync(log) ? readFileSync(log, 'utf8') : '').split('\n').filter((l) => l.includes(text)).length;
  try {
    const [s, other] = await Promise.all([launch(ah, 'claude', ah.project, 'Limited'), launch(ah, 'claude', ah.project, 'Other')]);
    const send = (text: string, headers: Record<string, string> = {}) => http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text }, headers });
    const view = async () => (await windows(ah)).find((w) => w.uid === s.uid);
    const waiting = async () => (await http(ah, 'GET', `/api/sessions/${s.uid}/queue`)).json() as Array<{ text: string; past?: unknown }>;
    await send('RATELIMIT 3600');
    await until(async () => (await view())?.recovery, 20_000, 'at its limit');
    // What was said last may still be looked for in the conversation: yours come right behind it, in their order.
    const theirs = await send('from another session', { 'x-ah-session': other.uid, 'x-ah-session-token': await agentToken(ah.tmux('display-message', '-p', '-t', other.id, '#{pane_pid}').trim()) });
    const yours = [await send('RATELIMIT 3600 yours, first'), await send('RATELIMIT 3600 yours, second')];
    assert.equal(theirs.json().outcome, 'queued');
    assert.ok(yours.every((r) => r.status === 200));
    await until(() => got('yours, second') === 1, 30_000, 'both of yours go in');
    await until(async () => (await view())?.queueHeld?.reason === 'limit', 15_000, 'the other waits on');
    assert.deepEqual([got('yours, first'), got('from another session')], [1, 0]);
    const order = readFileSync(log, 'utf8');
    assert.ok(order.indexOf('yours, first') < order.indexOf('yours, second'), 'in their order');
    assert.deepEqual((await waiting()).map((q) => [/from another session/.test(q.text), 'past' in q]), [[true, false]]);
  } finally {
    await cleanup(ah);
  }
});

test('Codex’s limit is known from its screen alone, also in a preset of your own that runs it', async () => {
  const { dir, bin, project } = bedDir();
  const log = join(dir, 'prompts.log');
  // The stand-in is given its log by its own command, so no other test's environment is touched.
  const presets = fakePresets(bin).map((p) => (p.id === 'codex' ? { ...p, id: 'mine', name: 'My Codex', command: `FAKE_HARNESS_LOG=${log} ${p.command}` } : p));
  const ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets, recovery: { auto: false } }, dir);
  const got = (text: string) => (existsSync(log) ? readFileSync(log, 'utf8') : '').split('\n').filter((l) => l.includes(text)).length;
  try {
    // Under a name of your own its conversation may not be known: its screen is.
    const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'mine', cwd: project } });
    assert.equal(made.status, 201, made.body);
    const s = await until(async () => (await windows(ah)).find((w) => w.uid === made.json().uid && w.agent === 'mine'), 15_000, 'it’s up');
    const send = (text: string) => http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text } });
    const view = async () => (await windows(ah)).find((w) => w.uid === s.uid);
    await send('SLOW 2500');
    await until(async () => (await view())?.status === 'busy', 10_000, 'working');
    await send('RATELIMIT 3600');
    await send('queued by you');
    await until(async () => (await view())?.queueHeld?.reason === 'limit', 30_000, 'says what it waits for');
    assert.match((await view()).limit, /^Usage limit · resets (?:[A-Z][a-z]{2} \d+[a-z]{2}, \d{4} )?\d+:\d\d [AP]M$/); // its day too when that's another
    await new Promise((res) => setTimeout(res, 3000));
    assert.equal(got('queued by you'), 0);
  } finally {
    await cleanup(ah);
  }
});

test('Codex refused while its screen doesn’t show it: the queue waits, by its conversation', async () => {
  const log = join(mkdtempSync(join(tmpdir(), 'ah-log-')), 'prompts.log');
  const ah = await startBed({ recovery: { auto: true } }, { FAKE_HARNESS_LOG: log });
  try {
    const s = await launch(ah, 'codex', ah.project, 'Atlas');
    const send = (text: string) => http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text } });
    const view = async () => (await windows(ah)).find((w) => w.uid === s.uid);
    await send('SLOW 2500');
    await until(async () => (await view())?.status === 'busy', 10_000, 'working');
    await send('RATELIMIT 3600 hidden');
    await send('queued by you');
    await until(async () => (await view())?.queueHeld?.reason === 'limit', 30_000, 'says what it waits for');
    const { limit, recovery } = await view();
    assert.deepEqual([limit ?? null, recovery?.reason, recovery?.state], [null, 'rate_limit', 'scheduled']);
    assert.ok(recovery.nextAttemptAt >= recovery.resetsAt && recovery.resetsAt > Date.now() / 1000 + 3500, 'to go on at the reset');
    await new Promise((res) => setTimeout(res, 3000));
    assert.ok(!readFileSync(log, 'utf8').includes('queued by you'));
  } finally {
    await cleanup(ah);
  }
});
