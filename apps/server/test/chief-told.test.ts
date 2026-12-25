// What a Chief at work finds when its turn ends (docs/spec/13-conductor.md, "A Chief's own watches
// tell what is so"), through the real queue: one notice of its worker, the latest, and none while
// the worker works again. The rules one by one are in server/jobs.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, http, sleep, until } from './helpers.ts';
import { launch, say, startBed, transcriptOf, windows } from './fake-agents.ts';

test('a Chief at work has one notice of its worker in its queue: the latest, gone while the worker works again, and told once', { timeout: 150_000 }, async () => {
  const ah = await startBed();
  try {
    const chief = await launch(ah, 'claude', ah.project, 'Chief');
    const worker = await launch(ah, 'claude', ah.project, 'Worker');
    assert.equal((await http(ah, 'PUT', `/api/sessions/${chief.uid}/supervision`, { body: { role: 'chief' } })).status, 200);
    assert.equal((await http(ah, 'PUT', `/api/sessions/${worker.uid}/supervision`, { body: { role: 'worker', managedBy: chief.uid } })).status, 200);
    const watch = await until(async () => ((await http(ah, 'GET', '/api/jobs')).json().jobs as any[]).find((j) => j.createdBy === `system:chief:${chief.uid}` && j.name.startsWith('Chief watch finished') && j.state !== 'cancelled'), 8000, 'the Chief subscribed');
    const queue = async () => ((await http(ah, 'GET', `/api/sessions/${chief.uid}/queue`)).json() as Array<{ text: string }>).map((q) => q.text.match(/Latest reply: (.*)/)?.[1] ?? q.text);
    const send = async (uid: string, text: string) => assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } })).status, 200);

    // (LOUD: it draws as it works. A screen still for half a minute is taken for a turn that ended.)
    await send(chief.uid, 'SLOW 60000 LOUD');
    await until(async () => (await windows(ah)).find((w) => w.uid === chief.uid)?.status === 'busy', 10_000, 'the Chief at work');
    await say(ah, worker.uid, 'one');
    await until(async () => (await queue()).join() === 'Got: one', 15_000, 'its first finish');
    await say(ah, worker.uid, 'two');
    await until(async () => (await queue()).join() === 'Got: two', 15_000, 'the latest in its place');
    await send(worker.uid, 'SLOW 14000');
    await until(async () => (await queue()).length === 0, 14_000, 'none while it works again');
    await until(async () => (await queue()).join() === 'Got: SLOW 14000', 30_000, 'its last finish');

    const told = async () => (await transcriptOf(ah, chief.uid))?.match(/Latest reply: Got: [^\\"]*/g) ?? [];
    await until(async () => (await told()).length > 0, 60_000, 'told at its turn’s end');
    await sleep(3000);
    assert.deepEqual([...new Set(await told())], ['Latest reply: Got: SLOW 14000']);
    assert.deepEqual(await queue(), []);
    const runs = await until(async () => {
      const r = (await http(ah, 'GET', `/api/jobs/${watch.id}`)).json().runs as any[];
      return r.every((x) => ['succeeded', 'skipped'].includes(x.state)) && r;
    }, 45_000, 'every run at its end');
    assert.equal(runs.filter((r) => r.state === 'succeeded').length, 1);
    for (const r of runs.filter((x) => x.state === 'skipped')) assert.equal(r.outcome.skippedBecause, 'a later event tells of the same session');
  } finally {
    await cleanup(ah);
  }
});
