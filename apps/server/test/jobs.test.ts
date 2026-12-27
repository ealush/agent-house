// Scheduled and conditional work, black box (Workflow C), on stand-in agents: an
// implementation agent finishes, a review job starts on its own, the review's answer
// comes to you as a decision, and approving sends it back to the implementer, all
// without anything polling from a page. And a scheduled job survives a restart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { cleanup, http, until } from './helpers.ts';
import { launch, say, startBed, transcriptOf, windows } from './fake-agents.ts';
import { startHouse, windowOf, type House } from './hosts-bed.ts';

const HOOK = fileURLToPath(new URL('../bin/ah-hook.js', import.meta.url));

type Where = 'here' | 'there';
/** Where a session starts: on the hub, or on the other machine of the House. */
const placed = (house: House, where: Where) => (where === 'here' ? { cwd: house.project } : { cwd: house.farProject, placement: { hostId: house.farId } });
/** The lines of every conversation on that machine that has `text`. */
function linesWith(ah: { dir: string }, text: string): string[] {
  const files = (d: string): string[] => (existsSync(d) ? readdirSync(d, { withFileTypes: true, recursive: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)) : []);
  return [...files(join(ah.dir, 'claude', 'projects')), ...files(join(ah.dir, 'codex', 'sessions'))].map((f) => readFileSync(f, 'utf8')).filter((c) => c.includes(text)).flatMap((c) => c.split('\n'));
}
/** How often an agent of that machine was told `text`, by all its conversations. */
const told = (ah: { dir: string }, text: string): number => linesWith(ah, text).filter((l) => l.includes(text) && l.includes('"role":"user"')).length;

/** Longer than any test here: a command that doesn't end by itself. */
const ENDLESS = 'SLOW 3600000';
/** Only so that a test that hangs ends. What each step waits for is the thing itself, however busy this machine is. */
const HUNG = 300_000;

const jobs = async (ah: { port: number }) => (await http(ah, 'GET', '/api/jobs')).json();

test('implement → review → your decision → findings back to the implementer', async () => {
  const ah = await startBed();
  try {
    assert.ok((await http(ah, 'GET', '/api/hello')).json().features.jobs >= 2);
    const create = async (body: object) => {
      const r = await http(ah, 'POST', '/api/jobs', { body });
      assert.equal(r.status, 201, r.body);
      return r.json();
    };
    const impl = await create({ name: 'Implement', action: { kind: 'launch', preset: 'claude', cwd: ah.project, prompt: 'Implement the parser' }, trigger: { kind: 'manual' } });
    const review = await create({ name: 'Review', action: { kind: 'launch', preset: 'codex', cwd: ah.project, prompt: 'Review what session {{trigger.session}} changed' }, trigger: { kind: 'after', job: impl.id, on: 'success' } });
    const decide = await create({
      name: 'Findings',
      action: { kind: 'decide', title: 'Send the review to the implementer?', body: '{{trigger.reply}}', then: { kind: 'send', target: `{{job:${impl.id}.session}}`, text: 'A reviewer said:\n{{trigger.reply}}\nAddress what holds up.' } },
      trigger: { kind: 'after', job: review.id, on: 'success' },
    });

    const run = await http(ah, 'POST', `/api/jobs/${impl.id}/run`);
    assert.equal(run.status, 200, run.body);
    // Nothing polls from here: the host carries it to the decision on its own.
    const waiting = await until(async () => (await http(ah, 'GET', '/api/state')).json().jobs?.waiting?.[0], 45000, 'the decision');
    assert.equal(waiting.title, 'Send the review to the implementer?');
    assert.match(waiting.body, /^Got: Review what session \w+ changed/);
    const implRun = (await http(ah, 'GET', `/api/jobs/${impl.id}`)).json().runs[0];
    assert.equal(implRun.state, 'succeeded');
    assert.match(implRun.outcome.reply, /Got: Implement the parser/);
    const reviewer = (await windows(ah)).find((w) => w.agent === 'codex');
    assert.match((await transcriptOf(ah, reviewer.uid))!, new RegExp(`Review what session ${implRun.sessionUid} changed`));

    const ok = await http(ah, 'POST', `/api/jobs/runs/${waiting.runId}/decide`, { body: { approve: true } });
    assert.equal(ok.status, 200, ok.body);
    await until(async () => (await transcriptOf(ah, implRun.sessionUid))?.includes('A reviewer said:'), 20000, 'findings at the implementer');
    const done = await until(async () => {
      const r = (await http(ah, 'GET', `/api/jobs/runs/${waiting.runId}`)).json();
      return r.state === 'succeeded' && r;
    }, 20000, 'decision run finished');
    assert.equal(done.outcome.decision, 'approved');
    assert.equal((await windows(ah)).filter((w) => w.agent).length, 2, 'two agents started, no more');
    const all = await jobs(ah);
    assert.deepEqual(all.jobs.map((j: any) => [j.name, j.lastRun?.state]).sort(), [['Findings', 'succeeded'], ['Implement', 'succeeded'], ['Review', 'succeeded']]);
  } finally {
    await cleanup(ah);
  }
});

test('a scheduled job survives a restart and runs exactly once; bad jobs are refused', async () => {
  let ah = await startBed();
  try {
    const bad = await http(ah, 'POST', '/api/jobs', { body: { name: 'x', action: { kind: 'launch', preset: 'claude', cwd: ah.project, prompt: 'p' }, trigger: { kind: 'cron', expr: '61 * * * *', tz: 'UTC' } } });
    assert.equal(bad.status, 400);
    assert.equal(bad.json().code, 'invalid_trigger');
    const noTarget = await http(ah, 'POST', '/api/jobs', { body: { name: 'x', action: { kind: 'send', target: 'nobody', text: 'hi' }, trigger: { kind: 'manual' } } });
    assert.equal(noTarget.json().code, 'unknown_target');

    const at = Math.floor(Date.now() / 1000) + 4;
    const job = (await http(ah, 'POST', '/api/jobs', { body: { name: 'Later', action: { kind: 'launch', preset: 'claude', cwd: ah.project, prompt: 'Scheduled hello' }, trigger: { kind: 'at', at } } })).json();
    ah = Object.assign(await ah.restart(), { bin: ah.bin, project: ah.project });
    const out = await until(async () => {
      const j = (await http(ah, 'GET', `/api/jobs/${job.id}`)).json();
      return j.state === 'done' && j;
    }, 30000, 'ran after the restart').catch(async (e) => {
      // Where it stopped: the job and its run, each session, and what its screen shows.
      const { state, runs } = (await http(ah, 'GET', `/api/jobs/${job.id}`)).json();
      const at = (await windows(ah)).map((w) => ({ uid: w.uid, status: w.status, queued: w.queued, unsent: w.unsent, harnessId: w.harnessId, screen: ah.tmux('capture-pane', '-p', '-t', w.id).trim() }));
      throw new Error(`${e.message}\n${JSON.stringify({ state, runs, at }, null, 1)}`);
    });
    assert.equal(out.runs.length, 1);
    assert.equal(out.runs[0].state, 'succeeded');
    assert.ok(out.runs[0].scheduledFor >= at);
    assert.equal((await windows(ah)).filter((w) => w.agent === 'claude').length, 1, 'one session, launched once');

    const paused = (await http(ah, 'POST', '/api/jobs', { body: { name: 'Paused', action: { kind: 'launch', preset: 'claude', cwd: ah.project, prompt: 'never' }, trigger: { kind: 'at', at: Math.floor(Date.now() / 1000) + 2 } } })).json();
    assert.equal((await http(ah, 'POST', `/api/jobs/${paused.id}/pause`)).json().state, 'paused');
    await new Promise((r) => setTimeout(r, 4000));
    assert.equal((await http(ah, 'GET', `/api/jobs/${paused.id}`)).json().runs.length, 0, 'paused: it waits');
    assert.equal((await http(ah, 'POST', `/api/jobs/${paused.id}/cancel`)).json().state, 'cancelled');
  } finally {
    await cleanup(ah);
  }
});

test('a job that asks a session at work, and tries again while its message waits there, says it once', { timeout: 90_000 }, async () => {
  const ah = await startBed();
  try {
    const { uid, id } = await launch(ah, 'claude', ah.project);
    await say(ah, uid, 'Hello');
    const [pane, pid] = ah.tmux('display-message', '-p', '-t', id, '#{pane_id} #{pid}').trim().split(' ');
    const env: NodeJS.ProcessEnv = { ...ah.env, TMUX: `${join(ah.dir, 'tmux', `tmux-${process.getuid!()}`, 'default')},${pid},0`, TMUX_PANE: pane };
    const session = (await windows(ah)).find((w) => w.uid === uid).harnessId;
    const hook = (event: string) => assert.equal(spawnSync(process.execPath, [HOOK, 'claude'], { input: JSON.stringify({ session_id: session, hook_event_name: event }), env, encoding: 'utf8' }).status, 0);
    const now = async () => (await windows(ah)).find((w) => w.uid === uid);
    hook('UserPromptSubmit');
    await until(async () => (await now()).status === 'busy', 10_000, 'at work');

    const job = (await http(ah, 'POST', '/api/jobs', { body: { name: 'Ask', action: { kind: 'send', target: uid, text: 'Run the checks' }, trigger: { kind: 'manual' }, policy: { retries: 8, backoffSeconds: 0, timeoutSeconds: 4 } } })).json();
    assert.equal((await http(ah, 'POST', `/api/jobs/${job.id}/run`)).status, 200);
    const runs = async () => (await http(ah, 'GET', `/api/jobs/${job.id}`)).json().runs;
    await until(async () => (await runs()).length >= 3, 40_000, 'the third try');
    assert.deepEqual([(await now()).status, (await now()).queued], ['busy', 1], JSON.stringify(await runs()));
    hook('Stop');
    const done = await until(async () => (await runs()).find((r: { state: string }) => r.state === 'succeeded'), 30_000, 'the try that’s on then has its answer');
    assert.match(done.outcome.reply, /Got: Run the checks/);
    assert.equal((await transcriptOf(ah, uid))!.split('\n').filter((l) => l.includes('"user"') && l.includes('Run the checks')).length, 1);
    assert.equal((await now()).queued, 0);
  } finally {
    await cleanup(ah);
  }
});

test('a job has the answer to its own message, never one from before it: stopped, it’s not sure, here and on another machine', { timeout: 120_000 }, async () => {
  const house = await startHouse();
  try {
    const { hub } = house;
    const make = async (body: object) => {
      const r = await http(hub, 'POST', '/api/jobs', { body: { trigger: { kind: 'manual' }, ...body } });
      assert.equal(r.status, 201, r.body);
      return r.json().id as string;
    };
    const go = async (id: string) => assert.equal((await http(hub, 'POST', `/api/jobs/${id}/run`)).status, 200);
    const last = async (id: string) => (await http(hub, 'GET', `/api/jobs/${id}`)).json().runs[0];
    const over = (id: string) => until(async () => ((r) => ['succeeded', 'failed', 'uncertain'].includes(r?.state) && r)(await last(id)), 40_000, 'over');
    await Promise.all((['here', 'there'] as const).flatMap((where) => (['claude', 'codex'] as const).map(async (preset) => {
      const which = `${preset} ${where}`;
      const start = await make({ name: 'Start', action: { kind: 'launch', preset, cwd: where === 'here' ? house.project : house.farProject, prompt: 'Hello', ...(where === 'here' ? {} : { hostId: house.farId }) } });
      await go(start);
      const first = await over(start);
      assert.equal(first.state, 'succeeded', JSON.stringify(first));
      const target = first.sessionUid as string;
      // At work for somebody else as the job asks: that answer comes after the job began, and before its message.
      assert.equal((await http(hub, 'POST', `/api/sessions/${target}/send`, { body: { text: 'SLOW 6000 LOUD Count the boats' } })).status, 200);
      await until(async () => (await windowOf(hub, target))?.status === 'busy', 15_000, `${which} at work`);
      const stopped = await make({ name: 'Stopped', action: { kind: 'send', target, text: 'SLOW 3000 STOPPED Run the checks' } });
      await go(stopped);
      const run = await over(stopped);
      assert.deepEqual([run.state, run.outcome.reply], ['uncertain', undefined], `${which}: ${JSON.stringify(run)}`);
      assert.match(run.error, /its turn was stopped before it was done/);
      const next = await make({ name: 'Next', action: { kind: 'send', target, text: 'Run the docs checks' } });
      await go(next);
      const done = await over(next);
      assert.deepEqual([done.state, done.outcome.reply, done.outcome.shared], ['succeeded', 'Got: Run the docs checks', undefined], `${which}: ${JSON.stringify(done)}`);
      const joined = await make({ name: 'Joined', action: { kind: 'send', target, text: 'SLOW 300 JOINED Run the tests' } });
      await go(joined);
      const both = await over(joined);
      assert.deepEqual([both.state, both.outcome.reply, both.outcome.shared], ['succeeded', 'Got: SLOW 300 JOINED Run the tests', true], `${which}: ${JSON.stringify(both)}`);
    })));
    const { state } = (await http(hub, 'GET', '/api/jobs')).json();
    assert.deepEqual([...new Set(state.uncertain.map((u: { name: string; why: string }) => `${u.name}: ${u.why}`))], ['Stopped: its turn was stopped before it was done (check the session, then send again or leave it)']);
  } finally {
    await house.close();
  }
});

test('a job whose agent crashes, or whose turn an error broke off, is not sure, and a quiet command is awaited, here and on another machine', { timeout: 900_000 }, async () => {
  // Agents that say when a turn ends, as today's do, and there ones that don't, as older ones.
  const house = await startHouse({ config: { recovery: { auto: false }, jobs: { maxConcurrent: 20 } }, env: { hub: { FAKE_HARNESS_MARKS: '1' } } });
  try {
    const { hub } = house;
    const last = async (id: string) => (await http(hub, 'GET', `/api/jobs/${id}`)).json().runs[0];
    const over = (id: string, what: string) => until(async () => ((r) => ['succeeded', 'failed', 'uncertain'].includes(r?.state) && r)(await last(id)), HUNG, what);
    const goneAt = (run: string): number | undefined => {
      const db = new DatabaseSync(join(hub.dir, 'state', 'ah', 'ah.db'), { readOnly: true, timeout: 5000 });
      try {
        return JSON.parse((db.prepare('SELECT deliveryJson FROM "JobRun" WHERE id = ?').get(run) as { deliveryJson: string }).deliveryJson).own?.gone?.at;
      } catch {
        return undefined; // ah is writing to it
      } finally {
        db.close();
      }
    };
    const taken = (job: string) => until(async () => (await last(job)).delivery.observedAt, HUNG, 'taken');
    // Each step waits for what the one before it did, never for a number of seconds: this runs beside others.
    const cases: Array<[string, string, (uid: string, job: string, on: { dir: string }, text: string) => Promise<unknown>, [string, string | undefined, RegExp | null], object?]> = [
      ['crashed', 'CRASH 2500 COMMAND Run the checks', async () => {}, ['uncertain', undefined, /its agent went away in the middle of its turn/]],
      ['crashed after a word, and resumed by hand', 'CRASH 2500 COMMAND TALKING Run the checks', async (uid, job) => {
        // Long enough for ah to count it as gone (GONE_SECONDS), by its own note of since when.
        await until(async () => ((at) => at && Date.now() / 1000 - at > 4)(goneAt((await last(job)).id)), HUNG, 'its agent gone');
        await http(hub, 'POST', `/api/sessions/${uid}/resume`, { body: {} });
      }, ['uncertain', undefined, /its agent went away in the middle of its turn/]],
      ['signed out, then asked something else', 'AUTHFAIL Run the checks', async (uid, job) => {
        await taken(job);
        await until(async () => ['idle', 'attention'].includes((await windowOf(hub, uid))?.status), HUNG, 'at rest');
        assert.equal((await last(job)).state, 'running');
        await http(hub, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'Count the boats' } });
      }, ['uncertain', undefined, /its turn broke off, and another message came before it went on/]],
      // Taken, it's never said again by itself.
      ['stopped, and its window closed', 'SLOW 1500 STOPPED Run the checks', async (uid, job, on, text) => {
        await taken(job);
        await until(async () => linesWith(on, text).some((l) => /Request interrupted|turn_aborted/.test(l)), HUNG, 'stopped');
        await http(hub, 'POST', `/api/sessions/${uid}/terminate`);
      }, ['uncertain', undefined, /its turn was stopped before it was done/], { retries: 2, backoffSeconds: 0 }],
      ['its window closed in a command', `${ENDLESS} COMMAND Run the checks`, async (uid, job) => {
        await taken(job);
        await http(hub, 'POST', `/api/sessions/${uid}/terminate`);
      }, ['uncertain', undefined, /the session ended before its turn finished/], { retries: 2, backoffSeconds: 0 }],
      ['over its time limit', `${ENDLESS} COMMAND Run the checks`, async () => {}, ['uncertain', undefined, /it didn't finish within 30 seconds/], { retries: 2, backoffSeconds: 0, timeoutSeconds: 30 }],
      ['its conversation cleared', 'SLOW 2500 CLEARED Run the checks', async () => {}, ['uncertain', undefined, /its conversation went on in another file/], { retries: 2, backoffSeconds: 0 }],
      ['a quiet command', 'SLOW 40000 COMMAND Run the checks', async () => {}, ['succeeded', 'Got: SLOW 40000 COMMAND Run the', null]],
    ];
    const failed: string[] = [];
    for (const where of ['here', 'there'] as const) await Promise.all((['claude', 'codex'] as const).flatMap((preset) => cases.map(async ([what, says, then, want, policy = { retries: 0 }]) => {
      const which = `${preset} ${where}, ${what}`;
      const text = `${says} (${which})`;
      const on = where === 'here' ? hub : house.far;
      try {
        const made = await http(hub, 'POST', '/api/windows', { body: { preset, label: what, ...placed(house, where) } });
        assert.equal(made.status, 201, made.body);
        const { uid } = made.json();
        const up = await until(async () => ((w) => w?.agent === preset && w.harnessId && w.status !== 'busy' && w)(await windowOf(hub, uid)), HUNG, 'up');
        assert.equal(up.host?.id, where === 'here' ? undefined : house.farId, 'the machine it runs on');
        const job = (await http(hub, 'POST', '/api/jobs', { body: { name: which, action: { kind: 'send', target: uid, text }, trigger: { kind: 'manual' }, policy } })).json().id;
        assert.equal((await http(hub, 'POST', `/api/jobs/${job}/run`)).status, 200);
        await then(uid, job, on, text);
        const run = await over(job, 'over');
        assert.deepEqual([run.state, run.outcome.reply?.slice(0, 31)], want.slice(0, 2), JSON.stringify(run));
        if (want[2]) assert.match(run.error, want[2]);
        assert.equal((await http(hub, 'GET', `/api/jobs/${job}`)).json().runs.length, 1, 'tried once');
        assert.equal(told(on, text), 1, 'said once, on that machine');
      } catch (err) {
        failed.push(`${which}: ${(err as Error).message}`);
      }
    })));
    assert.deepEqual(failed, []);
  } finally {
    await house.close();
  }
});

test('a first message whose conversation goes on in another file, or whose window closes, within seconds is said once: not sure, here and on another machine', { timeout: 900_000 }, async () => {
  const house = await startHouse({ config: { recovery: { auto: false }, jobs: { maxConcurrent: 40, maxLaunchesPerHour: 100 } } });
  try {
    const { hub, far } = house;
    const moved = /its conversation went on in another file/;
    // Said again by itself, it'd be at once, twice.
    const again = { retries: 2, backoffSeconds: 0 };
    const cases: Array<{ what: string; says: string; launched?: boolean; closed?: boolean; policy: object; why: RegExp }> = [
      { what: 'moved at once', says: 'SLOW 200 CLEARED', policy: again, why: moved },
      { what: 'moved after a second', says: 'SLOW 1200 CLEARED', policy: again, why: moved },
      { what: 'moved, with a short time limit', says: 'SLOW 700 CLEARED', policy: { ...again, timeoutSeconds: 12 }, why: /its conversation went on in another file|its message was sent, and wasn’t seen in the conversation within 12 seconds/ },
      { what: 'moved, in a session it started', says: 'SLOW 700 CLEARED', launched: true, policy: again, why: moved },
      { what: 'never written down, moved', says: 'SLOW 700 CLEARED UNWRITTEN', policy: again, why: /its message was sent, and its conversation went on in another file before it was seen there/ },
      { what: 'never written down, with a short time limit', says: `${ENDLESS} UNWRITTEN`, policy: { ...again, timeoutSeconds: 12 }, why: /its message was sent, and wasn’t seen in the conversation within 12 seconds/ },
      { what: 'its window closed as it was typed in', says: `${ENDLESS} COMMAND`, closed: true, policy: again, why: /the session ended before (its turn finished|it was seen in the conversation)/ },
    ];
    const failed: string[] = [];
    const over: Array<() => Promise<void>> = [];
    await Promise.all((['here', 'there'] as const).flatMap((where) => (['claude', 'codex'] as const).flatMap((preset) => cases.map(async (c, i) => {
      const which = `${preset} ${where}, ${c.what}`;
      const text = `${c.says} Run check ${where} ${preset} ${i}`;
      try {
        let action: object = { kind: 'launch', preset, cwd: where === 'here' ? house.project : house.farProject, prompt: text, ...(where === 'here' ? {} : { hostId: house.farId }) };
        if (!c.launched) {
          const made = await http(hub, 'POST', '/api/windows', { body: { preset, label: c.what, ...placed(house, where) } });
          assert.equal(made.status, 201, made.body);
          await until(async () => ((w) => w?.agent === preset && w.harnessId && w.status !== 'busy')(await windowOf(hub, made.json().uid)), HUNG, 'up');
          action = { kind: 'send', target: made.json().uid, text };
        }
        const { id } = (await http(hub, 'POST', '/api/jobs', { body: { name: which, action, trigger: { kind: 'manual' }, policy: c.policy } })).json();
        const all = async () => (await http(hub, 'GET', `/api/jobs/${id}`)).json().runs;
        assert.equal((await http(hub, 'POST', `/api/jobs/${id}/run`)).status, 200);
        const on = where === 'here' ? hub : far;
        if (c.closed) {
          await until(async () => told(on, text) > 0, HUNG, 'typed in');
          await http(hub, 'POST', `/api/sessions/${(await all())[0].sessionUid}/terminate`);
        }
        const run = await until(async () => ((r) => ['succeeded', 'failed', 'uncertain'].includes(r?.state) && r)((await all()).at(-1)), HUNG, 'over');
        assert.equal(run.state, 'uncertain', JSON.stringify(run));
        assert.match(run.error, c.why);
        // Once all of them are over: another try would have been made and typed in by then.
        over.push(async () => {
          assert.equal((await all()).length, 1, `${which}, tried again: ${JSON.stringify(await all())}`);
          assert.equal(told(on, text), / UNWRITTEN/.test(text) ? 0 : 1, `${which}: how often it was said, on that machine`);
        });
      } catch (err) {
        failed.push(`${which}: ${(err as Error).message}`);
      }
    }))));
    assert.deepEqual(failed, []);
    for (const check of over) await check();
  } finally {
    await house.close();
  }
});
