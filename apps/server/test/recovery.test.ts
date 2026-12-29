// Recovery, black box (Workflow D), on stand-in agents: a rate limit waited out and
// continued once; a crash resumed in the same conversation; a sign-in failure left
// to you; your controls; and an agent cut off by a host restart picked up again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanup, http, until, type Ah } from './helpers.ts';
import { launch, say, startBed, transcriptOf, windows } from './fake-agents.ts';

const CONT = 'Continue where you left off.';
const logOf = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
const count = (file: string, text: string) => logOf(file).split('\n').filter((l) => l.includes(JSON.stringify(text))).length;
/** A wait that ran out, with what the recovery did meanwhile. */
const why = (ah: Ah, uid: string, log: string) => async (err: Error) => {
  throw new Error(`${err.message}\n${JSON.stringify((await http(ah, 'GET', `/api/sessions/${uid}/recovery`)).json(), null, 1)}\n${logOf(log)}`);
};
/** At its limit and at rest: when it's tried again. (Cut off sooner, it was still in the middle of its turn, and gets the note of that instead.) */
const atLimit = (ah: Ah, uid: string) =>
  until(async () => { const w = (await windows(ah)).find((x) => x.uid === uid); return w?.recovery?.state === 'scheduled' && ['idle', 'attention'].includes(w.status) && w.recovery.nextAttemptAt; }, 20000, 'at rest at its limit');
/** What its agent answered, for a wait that ran out. */
const answers = async (ah: Ah, uid: string) => `${JSON.stringify(((await transcriptOf(ah, uid)) ?? '').match(/Got: [^"\\]{0,60}/g))} ${JSON.stringify((await http(ah, 'GET', `/api/sessions/${uid}/recovery`)).json().events?.map((e: any) => e.detail.slice(0, 90)))}`;
const fast = { auto: true, backoffSeconds: 1, jitterSeconds: 0, maxAttempts: 3 };

test('a rate limit is waited out to the reset the agent named, then continued exactly once', async () => {
  const log = join(mkdtempSync(join(tmpdir(), 'ah-log-')), 'prompts.log');
  const ah = await startBed({ recovery: fast }, { FAKE_HARNESS_LOG: log });
  try {
    const s = await launch(ah, 'claude', ah.project, 'Long task');
    await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'RATELIMIT 6 exact' } });
    const rec = await until(async () => (await windows(ah)).find((w) => w.uid === s.uid)?.recovery, 15000, 'recovery seen');
    assert.equal(rec.reason, 'rate_limit');
    assert.equal(rec.state, 'scheduled');
    assert.ok(rec.resetsAt && rec.nextAttemptAt >= rec.resetsAt, 'not before the reset');
    assert.equal(count(log, CONT), 0, 'nothing sent before the reset');
    await until(async () => count(log, CONT) === 1, 20000, 'continued after the reset').catch(async (err) => {
      throw new Error(`${err.message}\n${JSON.stringify((await http(ah, 'GET', `/api/sessions/${s.uid}/recovery`)).json(), null, 1)}\nnow=${Math.floor(Date.now() / 1000)}\n${logOf(log)}`);
    });
    await until(async () => !(await windows(ah)).find((w) => w.uid === s.uid)?.recovery, 15000, 'resolved');
    await new Promise((r) => setTimeout(r, 4000));
    assert.equal(count(log, CONT), 1, 'exactly once');
    const detail = (await http(ah, 'GET', `/api/sessions/${s.uid}/recovery`)).json();
    assert.deepEqual(detail.events.map((e: any) => e.state).reverse(), ['scheduled', 'resuming', 'resolved']);
    assert.match(detail.events.at(-1).detail, /provider said capacity is back/);
  } finally {
    await cleanup(ah);
  }
});

test('a crash mid-turn is resumed in the same conversation; a sign-in failure is left to you', async () => {
  const log = join(mkdtempSync(join(tmpdir(), 'ah-log-')), 'prompts.log');
  const ah = await startBed({ recovery: fast }, { FAKE_HARNESS_LOG: log });
  try {
    const s = await launch(ah, 'claude', ah.project, 'Crashy');
    await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'CRASH 3000' } });
    await until(async () => (await windows(ah)).find((w) => w.uid === s.uid)?.status === 'busy', 8000, 'working');
    // It dies; ah sees it gone while working, resumes the same conversation and continues once.
    await until(async () => count(log, CONT) === 1, 25000, 'continued after the crash').catch(why(ah, s.uid, log));
    const back = await until(async () => (await windows(ah)).find((w) => w.uid === s.uid && w.harnessId), 10000, 'running again');
    assert.equal(back.harnessId, s.harnessId, 'the same conversation');
    await until(async () => !(await windows(ah)).find((w) => w.uid === s.uid)?.recovery, 15000, 'resolved');

    // Credentials: never retried, the session says it needs you.
    await say(ah, s.uid, 'hello again');
    await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'AUTHFAIL' } });
    const r = await until(async () => (await windows(ah)).find((w) => w.uid === s.uid)?.recovery, 15000, 'credentials seen');
    assert.equal(r.state, 'needs_user');
    assert.equal(r.reason, 'credentials');
    await new Promise((res) => setTimeout(res, 3000));
    assert.equal(count(log, CONT), 1, 'nothing sent for a sign-in failure');

    // A session you end is not a crash.
    await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'SLOW 20000' } });
    await until(async () => (await windows(ah)).find((w) => w.uid === s.uid)?.status === 'busy', 8000, 'working again');
    await http(ah, 'POST', `/api/sessions/${s.uid}/terminate`);
    await new Promise((res) => setTimeout(res, 4000));
    assert.equal(count(log, CONT), 1, 'ended by you: left ended');
  } finally {
    await cleanup(ah);
  }
});

// What it wrote last was read only once it was back up, and passed for work since the crash: the
// recovery was closed as done, with nothing sent.
test('an agent that crashes as it writes is continued too', async () => {
  const log = join(mkdtempSync(join(tmpdir(), 'ah-log-')), 'prompts.log');
  const ah = await startBed({ recovery: fast }, { FAKE_HARNESS_LOG: log });
  try {
    const s = await launch(ah, 'claude', ah.project, 'Crashy');
    await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'CRASH 3000 TALKING' } });
    await until(async () => count(log, CONT) === 1, 25000, 'continued after the crash').catch(why(ah, s.uid, log));
    await until(async () => !(await windows(ah)).find((w) => w.uid === s.uid)?.recovery, 15000, 'resolved');
    assert.equal(count(log, CONT), 1, 'exactly once');
  } finally {
    await cleanup(ah);
  }
});

test('a session whose agent crashed and is not back says so itself, with nothing but its shell in the window', async () => {
  const ah = await startBed({ recovery: { auto: false, jitterSeconds: 0 } });
  try {
    const s = await launch(ah, 'claude', ah.project, 'Crashy');
    await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'CRASH 3000' } });
    const w = await until(async () => (await windows(ah)).find((w) => w.uid === s.uid && w.recovery), 20_000, 'why it stands still');
    assert.equal(w.agent, null);
    assert.equal(w.recovery.state, 'recoverable');
    assert.match(w.recovery.evidence, /process ended while it was working/);
  } finally {
    await cleanup(ah);
  }
});

test('with recovery off: it says what happened and waits; retry now, pause and cancel are yours', async () => {
  const log = join(mkdtempSync(join(tmpdir(), 'ah-log-')), 'prompts.log');
  const ah = await startBed({ recovery: { auto: false, jitterSeconds: 0 } }, { FAKE_HARNESS_LOG: log });
  try {
    const s = await launch(ah, 'claude', ah.project, 'Manual');
    await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'RATELIMIT 2 exact' } });
    const r = await until(async () => (await windows(ah)).find((w) => w.uid === s.uid)?.recovery, 15000, 'seen');
    assert.equal(r.state, 'waiting_capacity');
    assert.equal(r.auto, false);
    await new Promise((res) => setTimeout(res, 4000));
    assert.equal(count(log, CONT), 0, 'off: nothing sent on its own');
    assert.equal((await http(ah, 'POST', `/api/sessions/${s.uid}/recovery`, { body: { action: 'pause' } })).json().recovery.state, 'stopped');
    assert.equal((await http(ah, 'POST', `/api/sessions/${s.uid}/recovery`, { body: { action: 'resume' } })).json().recovery.state, 'waiting_capacity');
    // Retry decides from the last pass, and a window reads busy for 5 s after a message goes
    // in (core's submit grace): wait for a pass that says it stopped, not for a clock that
    // only passes when the passes fall right.
    await until(async () => (await windows(ah)).find((w) => w.uid === s.uid)?.status !== 'busy', 15000, 'stopped at the limit');
    const retried = await http(ah, 'POST', `/api/sessions/${s.uid}/recovery`, { body: { action: 'retry' } });
    assert.equal(retried.status, 200, retried.body);
    await until(async () => count(log, CONT) === 1, 15000, 'retried at your word');
    await until(async () => !(await windows(ah)).find((w) => w.uid === s.uid)?.recovery, 15000, 'resolved');
    // Switched on for this session only.
    assert.equal((await http(ah, 'POST', `/api/sessions/${s.uid}/recovery`, { body: { auto: true } })).json().auto, true);
    const nothing = await http(ah, 'POST', `/api/sessions/${s.uid}/recovery`, { body: { action: 'retry' } });
    assert.equal(nothing.status, 409, nothing.body);
    assert.equal(nothing.json().code, 'resolved', 'nothing to recover now');
    await new Promise((res) => setTimeout(res, 3000));
    assert.equal(count(log, CONT), 1, 'the notice still on screen is not a new limit');
  } finally {
    await cleanup(ah);
  }
});

test('an agent cut off by a host restart is picked up again in the same conversation', async () => {
  const log = join(mkdtempSync(join(tmpdir(), 'ah-log-')), 'prompts.log');
  const ah = await startBed({ recovery: fast }, { FAKE_HARNESS_LOG: log });
  try {
    const s = await launch(ah, 'claude', ah.project, 'Reboot me');
    await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'SLOW 60000' } });
    await until(async () => (await windows(ah)).find((w) => w.uid === s.uid)?.status === 'busy', 8000, 'working');
    await new Promise((res) => setTimeout(res, 2000));
    // The "reboot": ah stops, its tmux server (by its own socket) dies with every window.
    await ah.stop();
    ah.tmux('kill-server');
    const ah2 = await ah.restart();
    // (The restarted bed's tmux doesn't carry the prompt log: its transcript says.) Cut off
    // by the restart, it's restored (server/interruptions): told what happened, not just "continue".
    const NOTE = 'Got: This session was interrupted';
    await until(async () => (await transcriptOf(ah2, s.uid))?.includes(NOTE), 30000, 'continued after the restart');
    const back = await until(async () => (await windows(ah2)).find((w) => w.uid === s.uid && w.harnessId), 15000, 'running again');
    assert.equal(back.harnessId, s.harnessId);
    await until(async () => !(await windows(ah2)).find((w) => w.uid === s.uid)?.recovery, 15000, 'resolved');
    const text = (await transcriptOf(ah2, s.uid))!;
    assert.equal(text.split(NOTE).length - 1, 1, 'once');
    assert.ok(!text.includes(`Got: ${CONT}`), 'the note instead of the generic continuation');
  } finally {
    await cleanup(ah);
  }
});

test('at their limit when tmux stops, and brought back by ah itself: each goes on at its reset, once; one you wrote to meanwhile gets that instead', async () => {
  const ah = await startBed({ recovery: { ...fast, auto: true }, interruptions: { paceSeconds: 0 } });
  try {
    const [left, written, codex] = [await launch(ah, 'claude', ah.project, 'Left'), await launch(ah, 'claude', ah.project, 'Written to'), await launch(ah, 'codex', ah.project, 'Codex')];
    const all = [left, written, codex];
    const win = async (uid: string) => (await windows(ah)).find((w) => w.uid === uid);
    // (Codex names the minute alone, so its reset is up to one later than asked for.)
    for (const s of all) await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: `RATELIMIT ${s === codex ? 25 : 40} exact` } });
    const resets = await Promise.all(all.map((s) => atLimit(ah, s.uid)));
    ah.tmux('kill-server');
    // By the new server's own windows: ah's list can still be the one from before the stop.
    const there = () => { try { return ah.tmux('list-windows', '-a', '-F', '#{@ah-uid}').split('\n'); } catch { return []; } };
    await until(async () => all.every((s) => there().includes(s.uid)), 30000, 'brought back');
    for (const s of all) await until(async () => { const w = await win(s.uid); return w?.agent && w.harnessId; }, 15000, 'running again');
    assert.ok(Date.now() / 1000 < Math.min(...resets) - 3, 'before its reset');
    await http(ah, 'POST', `/api/sessions/${written.uid}/send`, { body: { text: 'Now the tests' } });
    const said = async (s: { uid: string }, what: string) => ((await transcriptOf(ah, s.uid)) ?? '').split(`Got: ${what}`).length - 1;
    const got = async () => [await said(left, CONT), await said(codex, CONT), await said(written, 'Now the tests')];
    // What you send goes in at once, at a limit too. Nobody is told to go on yet.
    await until(async () => (await got())[2] === 1, 15000, 'yours gone in');
    assert.ok(Date.now() / 1000 < Math.min(...resets), 'still before the resets');
    assert.deepEqual(await got(), [0, 0, 1], 'nothing of ah’s before them');
    await until(async () => (await got()).every((n) => n > 0), Math.max(...resets) * 1000 - Date.now() + 25000, 'gone on').catch(async (e) => assert.fail(`${e.message}: ${await got()}\n${(await Promise.all(all.map((s) => answers(ah, s.uid)))).join('\n')}`));
    await new Promise((res) => setTimeout(res, 5000));
    assert.deepEqual([...(await got()), await said(written, CONT)], [1, 1, 1, 0]);
  } finally {
    await cleanup(ah);
  }
});

test('at its limit when the machine stops, its reset passes while it’s off: it goes on once ah is back, once', async () => {
  const ah = await startBed({ recovery: { ...fast, auto: true } });
  try {
    const s = await launch(ah, 'claude', ah.project, 'Overnight');
    await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'RATELIMIT 14 exact' } });
    const reset = await atLimit(ah, s.uid);
    await ah.stop();
    ah.tmux('kill-server');
    await new Promise((res) => setTimeout(res, Math.max(0, reset * 1000 - Date.now()) + 1500));
    const back = await ah.restart();
    const times = async () => ((await transcriptOf(back, s.uid)) ?? '').split(`Got: ${CONT}`).length - 1;
    await until(async () => (await times()) > 0, 40000, 'gone on').catch(async (e) => assert.fail(`${e.message}: ${await answers(back, s.uid)}`));
    await new Promise((res) => setTimeout(res, 6000));
    assert.equal(await times(), 1);
  } finally {
    await cleanup(ah);
  }
});

test('at its limit when tmux stops, and restored by you before the reset: it goes on at the reset, once', async () => {
  const ah = await startBed({ recovery: { ...fast, auto: true }, interruptions: { autoRestore: false } });
  try {
    const s = await launch(ah, 'claude', ah.project, 'By hand');
    await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'RATELIMIT 25 exact' } });
    const reset = await atLimit(ah, s.uid);
    ah.tmux('kill-server');
    await until(async () => (await http(ah, 'POST', '/api/interruptions/restore', { body: { uids: [s.uid] } })).json().restored?.length === 1, 15000, 'restored');
    assert.ok(Date.now() / 1000 < reset - 3, 'before its reset');
    const times = async () => ((await transcriptOf(ah, s.uid)) ?? '').split(`Got: ${CONT}`).length - 1;
    await until(async () => (await times()) > 0, reset * 1000 - Date.now() + 20000, 'gone on').catch(async (e) => assert.fail(`${e.message}: ${await answers(ah, s.uid)}`));
    assert.ok(Date.now() / 1000 >= reset, 'not before it');
    await new Promise((res) => setTimeout(res, 5000));
    assert.equal(await times(), 1);
  } finally {
    await cleanup(ah);
  }
});

test('ended twice at once while it works, with "Keep going" on: both are answered, and it stays ended', async () => {
  const ah = await startBed({ recovery: fast });
  try {
    const all = await Promise.all([1, 2, 3, 4].map((n) => launch(ah, 'claude', ah.project, `End ${n}`)));
    for (const s of all) await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'SLOW 60000' } });
    for (const s of all) await until(async () => (await windows(ah)).find((w) => w.uid === s.uid)?.status === 'busy', 10000, 'working');
    await new Promise((res) => setTimeout(res, 2000));
    for (const s of all) assert.deepEqual((await Promise.all([1, 2].map(() => http(ah, 'POST', `/api/sessions/${s.uid}/terminate`)))).map((r) => r.status), [200, 200]);
    await new Promise((res) => setTimeout(res, 8000));
    assert.deepEqual((await windows(ah)).filter((w) => all.some((s) => s.uid === w.uid)).map((w) => w.uid), []);
  } finally {
    await cleanup(ah);
  }
});

test('ended by you at its limit, with "Keep going" on: it stays ended at the reset, and says so, until you say otherwise', async () => {
  const log = join(mkdtempSync(join(tmpdir(), 'ah-log-')), 'prompts.log');
  const ah = await startBed({ recovery: fast }, { FAKE_HARNESS_LOG: log });
  try {
    const s = await launch(ah, 'claude', ah.project, 'Long task');
    await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'RATELIMIT 12 exact' } });
    const rec = await until(async () => (await windows(ah)).find((w) => w.uid === s.uid)?.recovery, 15000, 'at its limit');
    assert.equal(rec.state, 'scheduled');
    assert.equal((await http(ah, 'POST', `/api/sessions/${s.uid}/terminate`)).status, 200);
    await until(async () => !(await windows(ah)).some((w) => w.uid === s.uid), 10000, 'ended');
    await new Promise((r) => setTimeout(r, Math.max(0, rec.nextAttemptAt * 1000 - Date.now()) + 6000));
    const said = async () => (await http(ah, 'GET', `/api/sessions/${s.uid}/recovery`)).json();
    const after = await said();
    assert.deepEqual([(await windows(ah)).some((w) => w.uid === s.uid), count(log, CONT)], [false, 0], 'left ended');
    assert.deepEqual([after.auto, after.leftEnded, after.recovery.state, after.recovery.attempts], [true, true, 'waiting_capacity', 0]);
    // Going on is yours to say, and brings it back.
    assert.equal((await http(ah, 'POST', `/api/sessions/${s.uid}/recovery`, { body: { action: 'retry' } })).status, 200);
    await until(async () => count(log, CONT) === 1, 20000, 'gone on').catch(why(ah, s.uid, log));
    assert.equal((await said()).leftEnded, undefined);
    // Refused again in this life: that's planned anew.
    await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'RATELIMIT 8 exact' } });
    await until(async () => count(log, CONT) === 2, 40000, 'gone on by itself').catch(why(ah, s.uid, log));
  } finally {
    await cleanup(ah);
  }
});
