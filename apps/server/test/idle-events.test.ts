// A Chief hears "finished its turn" once per turn its worker ends, with what the worker said.
// A worker waiting on a background task (`gh pr checks --watch`, a Monitor) is woken by it
// again and again; each wake is a turn of work that settles without a word, and each used to
// reach the Chief as another "finished" with an empty "Latest reply". The reply was empty
// because a worker's conversation opens with its Chief's message (an <ah-message> tag), which
// discovery doesn't count as a prompt, so its transcript was never read for one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanup, http, until } from './helpers.ts';
import { launch, startBed, transcriptOf, windows } from './fake-agents.ts';

type Run = { state: string; outcome: { event?: { kind: string; uid: string; reply?: string } } };

test('a worker woken by its background task without saying anything sends its Chief one idle event, with its reply', { skip: process.platform !== 'linux' && 'reads /proc' }, async () => {
  const ah = await startBed();
  try {
    const chief = await launch(ah, 'claude', ah.project, 'Chief');
    const worker = await launch(ah, 'claude', ah.project, 'Checks watcher');
    assert.equal((await http(ah, 'PUT', `/api/sessions/${chief.uid}/supervision`, { body: { role: 'chief' } })).status, 200);
    assert.equal((await http(ah, 'PUT', `/api/sessions/${worker.uid}/supervision`, { body: { role: 'worker', managedBy: chief.uid } })).status, 200);
    const finished = await until(async () => ((await http(ah, 'GET', '/api/jobs')).json().jobs as Array<{ id: string; name: string; state: string; createdBy: string }>).find((j) => j.createdBy === `system:chief:${chief.uid}` && j.name.startsWith('Chief watch finished') && j.state !== 'cancelled'), 8000, 'the Chief subscribed');
    const events = async () => ((await http(ah, 'GET', `/api/jobs/${finished.id}`)).json().runs as Run[]).map((r) => r.outcome.event!).filter((e) => e?.uid === worker.uid);

    // The Chief hands the worker its task, as `ah send` from the Chief does: in its tag.
    const pid = ah.tmux('display-message', '-p', '-t', chief.id, '#{pane_pid}').trim();
    const env = Object.fromEntries(readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').filter((e) => e.includes('=')).map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]));
    const asChief = { 'x-ah-session': chief.uid, 'x-ah-session-token': env.AH_SESSION_TOKEN };
    const sent = await http(ah, 'POST', `/api/sessions/${worker.uid}/send`, { headers: asChief, body: { text: 'BGTASK 2' } });
    assert.equal(sent.status, 200, sent.body);
    await until(async () => (await transcriptOf(ah, worker.uid))?.includes('Got: BGTASK 2'), 15000, 'the worker answers');
    // Its background task wakes it twice; each wake works a turn and settles saying nothing.
    await until(async () => ((await transcriptOf(ah, worker.uid))?.match(/<task-notification>/g)?.length ?? 0) === 2, 20000, 'woken twice');
    await until(async () => ['idle', 'attention'].includes((await windows(ah)).find((w) => w.uid === worker.uid)?.status), 15000, 'settled after the second wake');
    await new Promise((r) => setTimeout(r, 4000));
    const once = await events();
    assert.equal(once.length, 1, `one idle event for one reply, not one per wake: ${JSON.stringify(once)}`);
    assert.equal(once[0].reply, 'Got: BGTASK 2', 'it carries what the worker said');

    // A turn that says something new is news again.
    assert.equal((await http(ah, 'POST', `/api/sessions/${worker.uid}/send`, { headers: asChief, body: { text: 'and the second' } })).status, 200);
    const twice = await until(async () => {
      const list = await events();
      return list.length >= 2 ? list : null;
    }, 20000, 'the next turn reported');
    await new Promise((r) => setTimeout(r, 3000));
    assert.deepEqual((await events()).map((e) => e.reply), ['Got: and the second', 'Got: BGTASK 2'], `${JSON.stringify(twice)}`);
  } finally {
    await cleanup(ah);
  }
});
