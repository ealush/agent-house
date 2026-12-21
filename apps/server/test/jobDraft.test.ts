// The New and Edit Job form's model (web/jobDraft.ts), as the app's JobDraft: a job read into
// the form and written back is the same job, what the form doesn't show is kept, and what's
// missing is said in the form's words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftFromJob, draftRequest, emptyDraft, missing } from '../web/jobDraft.ts';
import type { Job } from '../web/api.ts';

const job = (o: Partial<Job>): Job => ({ id: 'j1', name: 'A job', state: 'scheduled', action: { kind: 'send', target: 'u1', text: 'hi' }, trigger: { kind: 'manual' }, policy: {}, nextRunAt: null, runCount: 0, createdAt: 0, updatedAt: 0, lastRun: null, ...o });

test('every kind of action and trigger reads into the form and back unchanged', () => {
  const jobs: Job[] = [
    job({ action: { kind: 'launch', preset: 'claude', cwd: '/p', prompt: 'go', model: 'opus', effort: 'high', mode: 'plan', worktree: true, hostId: 'h-mac' }, trigger: { kind: 'at', at: 1_900_000_000 } }),
    job({ action: { kind: 'send', target: 'u1', text: 'pull and rerun' }, trigger: { kind: 'cron', expr: '30 9 * * 1-5', tz: 'Europe/Berlin' } }),
    job({ action: { kind: 'send', target: 'u1', text: 'x' }, trigger: { kind: 'cron', expr: '0 7 * * *', tz: 'UTC' } }),
    job({ action: { kind: 'send', target: 'u1', text: 'x' }, trigger: { kind: 'cron', expr: '*/5 * * * *', tz: 'UTC' } }),
    job({ action: { kind: 'decide', title: 'Deploy?', body: 'Staging is green.', then: { kind: 'launch', preset: 'codex', cwd: '~/p', prompt: 'deploy', hostId: 'h-mac' } }, trigger: { kind: 'after', job: 'j0', on: 'failure' } }),
    job({ action: { kind: 'decide', title: 'Merge?', then: { kind: 'send', target: 'u2', text: 'merge it' } }, trigger: { kind: 'session', uid: 'u2', on: 'ended', repeat: true, afterSeconds: 30 } }),
    job({ action: { kind: 'decide', title: 'Just ask' }, trigger: { kind: 'manual' } }),
  ];
  for (const j of jobs) {
    const d = draftFromJob(j);
    assert.ok(d, `${j.action.kind}/${j.trigger.kind} is editable`);
    const back = draftRequest(d);
    assert.deepEqual(back.action, j.action);
    assert.deepEqual(back.trigger, j.trigger);
    assert.equal(back.name, 'A job');
  }
});

test("what the form doesn't show is kept: other policy keys, a launch's own name", () => {
  const d = draftFromJob(job({ action: { kind: 'launch', preset: 'claude', cwd: '/p', prompt: 'go', name: 'Its window' }, policy: { retries: 2, concurrencyKey: 'deploy', until: 'finished', skipIfBusy: true } }))!;
  assert.equal(d.retries, 2);
  d.retries = 0;
  d.notify = true;
  d.timeoutMinutes = 30;
  const r = draftRequest(d);
  assert.deepEqual(r.policy, { concurrencyKey: 'deploy', until: 'finished', skipIfBusy: true, notify: true, timeoutSeconds: 1800 });
  assert.equal((r.action as { name?: string }).name, 'Its window');
});

test('triggers the form has no words for are not edited here', () => {
  assert.equal(draftFromJob(job({ trigger: { kind: 'every', seconds: 3600 } })), null);
  assert.equal(draftFromJob(job({ trigger: { kind: 'overlap', repeat: true } })), null);
});

test("a new job: the day's time as cron, its name from what it says, and what's missing in the form's words", () => {
  const d = emptyDraft('claude', '~/p', 'Europe/Berlin');
  assert.equal(missing(d), 'Say what to ask the agent.');
  d.prompt = 'Run the tests\nand report';
  d.when = 'weekdays';
  d.time = '08:05';
  assert.equal(missing(d), null);
  assert.deepEqual(draftRequest(d).trigger, { kind: 'cron', expr: '5 8 * * 1-5', tz: 'Europe/Berlin' });
  assert.equal(draftRequest(d).name, 'Run the tests');
  d.kind = 'decide';
  assert.equal(missing(d), 'Say what to ask you.');
  d.title = 'Go?';
  d.followUp = 'send';
  assert.equal(missing(d), 'Choose a session to message.');
  d.followUp = 'none';
  d.when = 'cron';
  d.cron = '0 9 * *';
  assert.equal(missing(d), 'A schedule has five fields: minute, hour, day, month, weekday.');
  d.when = 'after';
  assert.equal(missing(d), 'Choose the job it follows.');
  d.cwd = 'relative';
  d.kind = 'launch';
  d.when = 'manual';
  assert.equal(missing(d), 'Choose a folder (a full path).');
});
