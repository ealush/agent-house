// A Chief's wake subscriptions are made when it starts, resumes or is promoted. One running when
// ah was updated kept the ones the older ah made (before events said whom they're about,
// server/envelope.ts) until it was restarted: ah brings them up to date when it starts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, http, startAh, until } from './helpers.ts';

type Job = { id: string; name: string; state: string; createdBy: string; action: { about?: string; event?: string } };

test('a Chief running when ah starts gets its wake subscriptions as this ah makes them', async () => {
  let ah = await startAh({ auth: { mode: 'off' } });
  try {
    const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'shell', cwd: `${ah.dir}/files`, label: 'chief' } });
    assert.equal(made.status, 201, made.body);
    const { uid } = made.json();
    assert.equal((await http(ah, 'PUT', `/api/sessions/${uid}/supervision`, { body: { role: 'chief' } })).status, 200);
    const watches = async () => ((await http(ah, 'GET', '/api/jobs')).json().jobs as Job[]).filter((j) => j.createdBy === `system:chief:${uid}` && j.state !== 'cancelled');
    await until(async () => (await watches()).length === 2, 8000, 'subscribed on promotion');
    // As an older ah left them: gone here (an older one's lacked `about`; either way not this ah's).
    for (const j of await watches()) assert.equal((await http(ah, 'POST', `/api/jobs/${j.id}/cancel`)).status, 200);
    assert.equal((await watches()).length, 0);

    ah = await ah.restart();
    const back = await until(async () => {
      const list = await watches();
      return list.length === 2 ? list : null;
    }, 15000, 'subscribed again on start');
    assert.deepEqual(back.map((j) => [j.action.about, j.action.event]).sort(), [['{{trigger.session}}', 'idle'], ['{{trigger.session}}', 'waiting']]);
  } finally {
    await cleanup(ah);
  }
});
