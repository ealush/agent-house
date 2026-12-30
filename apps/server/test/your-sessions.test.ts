// A Chief's worker that is yours stands in your list once (brief-your-sessions): the record
// says when a person first started, wrote to, or answered it. Only a person signed in makes
// it yours; a Chief, a claimed sender, and a program with this host's token do not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, http, signIn, until } from './helpers.ts';
import { launch, startBed } from './fake-agents.ts';
import { identityOf } from './hosts-bed.ts';

test('a person starting or writing to a Chief worker makes it yours; a Chief and a claimed sender do not', { timeout: 120_000 }, async () => {
  const ah = await startBed({ auth: {} });
  try {
    ah.you = await signIn(ah, 'Mac');
    const cookie = ah.you;
    const chief = await launch(ah, 'claude', ah.project, 'Chief');
    assert.equal((await http(ah, 'PUT', `/api/sessions/${chief.uid}/supervision`, { body: { role: 'chief' } })).status, 200);
    const asChief = { token: ah.localToken(), headers: await identityOf(ah, chief.uid, cookie) };
    const state = async (call: Parameters<typeof http>[3] = { cookie }) => (await http(ah, 'GET', '/api/state', call)).json();
    const win = async (uid: string, call?: Parameters<typeof http>[3]) => (await state(call)).windows.find((w: any) => w.uid === uid);
    const start = async (call: Parameters<typeof http>[3], label: string, more: Record<string, unknown> = {}) => {
      const r = await http(ah, 'POST', '/api/windows', { ...call, body: { preset: 'claude', cwd: ah.project, label, supervision: { role: 'worker', managedBy: chief.uid, muteAlerts: true }, ...more } });
      assert.equal(r.status, 201, r.body);
      return until(async () => {
        const w = await win(r.json().uid, { token: ah.localToken() });
        return w?.harnessId && w;
      }, 15_000, `${label} up`);
    };

    const mine = await start({ cookie }, 'Mine from the start');
    assert.equal(typeof mine.yours, 'number', 'started by a person');
    assert.equal(mine.chief, chief.uid);
    assert.equal(mine.supervision.managedBy, chief.uid, 'the real field stays for the Chief and the command line');

    const theirs = await start(asChief, 'Chief started', { yours: 1, meta: { 'ah.yours': 1 }, supervision: { role: 'worker', managedBy: chief.uid, muteAlerts: true, yours: 1, chief: chief.uid } });
    assert.equal(theirs.yours, undefined, 'a Chief starting it, and naming yours in the body, does not make it yours');
    assert.equal(theirs.chief, chief.uid);

    assert.equal((await http(ah, 'POST', `/api/sessions/${theirs.uid}/send`, { ...asChief, body: { text: 'from the Chief' } })).status, 200);
    assert.equal((await http(ah, 'POST', `/api/sessions/${theirs.uid}/send`, { token: ah.localToken(), body: { text: 'from nowhere', from: 'Cosmo' } })).status, 200);
    assert.equal((await win(theirs.uid, { token: ah.localToken() })).yours, undefined, 'neither the Chief nor a claimed sender makes it yours');

    assert.equal((await http(ah, 'PUT', `/api/sessions/${theirs.uid}/supervision`, { cookie, body: { yours: 1, chief: 'nobody' } })).status, 200);
    assert.equal((await win(theirs.uid, { token: ah.localToken() })).yours, undefined, 'supervision cannot set it');

    assert.equal((await http(ah, 'POST', `/api/sessions/${theirs.uid}/send`, { cookie, body: { text: 'from me' } })).status, 200);
    const yours = await until(async () => (await win(theirs.uid, { token: ah.localToken() }))?.yours, 15_000, 'yours after writing');
    assert.equal(typeof yours, 'number');
    assert.equal((await win(theirs.uid, { token: ah.localToken() })).supervision.managedBy, chief.uid, 'the Chief still manages it');

    const restarted = await ah.restart();
    restarted.you = cookie;
    const after = await until(async () => {
      const w = (await http(restarted, 'GET', '/api/state', { token: restarted.localToken() })).json().windows.find((x: any) => x.uid === theirs.uid);
      return w?.harnessId && w;
    }, 20_000, 'the worker after a restart');
    assert.equal(after.yours, yours, 'the record survives a restart and does not move');
  } finally {
    await cleanup(ah);
  }
});
