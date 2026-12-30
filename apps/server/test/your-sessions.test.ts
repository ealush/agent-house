// A Chief's worker that is yours stands in your list once (brief-your-sessions): the record
// says when a person first started, wrote to, or answered it. Only a person signed in makes
// it yours; a Chief, a claimed sender, and a program with this host's token do not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, http, signIn, until, type Ah } from './helpers.ts';
import { request } from 'node:http';
import { launch, startBed } from './fake-agents.ts';
import { identityOf, startHouse } from './hosts-bed.ts';

/** The stream until a patch carries `uid` with `yours` in it: the frame it became yours in. */
function streamUntilYours(ah: Ah, headers: Record<string, string>, uid: string, onOpen: () => Promise<unknown>): Promise<any> {
  return new Promise((resolve, reject) => {
    let buf = '';
    let opened = false;
    const timer = setTimeout(() => { req.destroy(); reject(new Error(`no yours patch for ${uid} in 20 s`)); }, 20_000);
    const req = request({ host: '127.0.0.1', port: ah.port, path: '/api/events?delta=1', headers: { host: `localhost:${ah.port}`, ...headers }, agent: false }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (d) => {
        buf += d;
        if (!opened && buf.includes('\n\n')) { opened = true; onOpen().catch(reject); }
        for (const frame of buf.split('\n\n')) {
          if (!frame.startsWith('event: patch')) continue;
          const data = JSON.parse(/^data: (.*)$/m.exec(frame)?.[1] ?? '{}');
          const w = data.windowsDelta?.changed?.find((x: any) => x.uid === uid && typeof x.yours === 'number');
          if (w) { clearTimeout(timer); req.destroy(); resolve(w); return; }
        }
      });
    });
    req.on('error', (err) => (err.message.includes('socket hang up') ? null : reject(err)));
    req.end();
  });
}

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
    const mineForPerson = await win(mine.uid);
    assert.equal(mineForPerson.supervision.managedBy, undefined, "the person's copy leaves the Chief out, so it stands in the list once");
    assert.equal(mineForPerson.chief, chief.uid, 'and still names its Chief');
    assert.equal(mineForPerson.yours, mine.yours);

    const theirs = await start(asChief, 'Chief started', { yours: 1, meta: { 'ah.yours': 1 }, supervision: { role: 'worker', managedBy: chief.uid, muteAlerts: true, yours: 1, chief: chief.uid } });
    assert.equal(theirs.yours, undefined, 'a Chief starting it, and naming yours in the body, does not make it yours');
    assert.equal(theirs.chief, chief.uid);

    assert.equal((await http(ah, 'POST', `/api/sessions/${theirs.uid}/send`, { ...asChief, body: { text: 'from the Chief' } })).status, 200);
    assert.equal((await http(ah, 'POST', `/api/sessions/${theirs.uid}/send`, { token: ah.localToken(), body: { text: 'from nowhere', from: 'Cosmo' } })).status, 200);
    assert.equal((await win(theirs.uid, { token: ah.localToken() })).yours, undefined, 'neither the Chief nor a claimed sender makes it yours');

    assert.equal((await http(ah, 'PUT', `/api/sessions/${theirs.uid}/supervision`, { cookie, body: { yours: 1, chief: 'nobody' } })).status, 200);
    assert.equal((await win(theirs.uid, { token: ah.localToken() })).yours, undefined, 'supervision cannot set it');

    // Both streams open before it becomes yours: each patch is diffed against its own
    // last state, so the person's patch leaves the Chief out and the token's keeps it.
    let opened = 0;
    let send!: () => void;
    const bothOpen = new Promise<void>((r) => (send = r));
    const onOpen = async () => { if (++opened === 2) send(); await bothOpen; };
    const personPatch = streamUntilYours(ah, { cookie }, theirs.uid, onOpen);
    const tokenPatch = streamUntilYours(ah, { authorization: `Bearer ${ah.localToken()}` }, theirs.uid, onOpen);
    await bothOpen;
    assert.equal((await http(ah, 'POST', `/api/sessions/${theirs.uid}/send`, { cookie, body: { text: 'from me' } })).status, 200);
    const [forPerson, forToken] = await Promise.all([personPatch, tokenPatch]);
    assert.equal(forPerson.supervision.managedBy, undefined, "the person's patch leaves the Chief out");
    assert.equal(forPerson.chief, chief.uid);
    assert.equal(forToken.supervision.managedBy, chief.uid, "the shared patch keeps the real field");
    const yours = await until(async () => (await win(theirs.uid, { token: ah.localToken() }))?.yours, 15_000, 'yours after writing');
    assert.equal(typeof yours, 'number');
    assert.equal((await win(theirs.uid, { token: ah.localToken() })).supervision.managedBy, chief.uid, 'the Chief still manages it');
    assert.equal((await win(theirs.uid)).supervision.managedBy, undefined, "once yours, the person's copy leaves the Chief out");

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

test('a worker on a joined host that is yours stands in your list once, and the far host remembers it too', { timeout: 180_000 }, async () => {
  const house = await startHouse({ auth: true });
  try {
    const { hub, far, farId, farProject, project } = house;
    hub.you = await signIn(hub, 'Mac');
    const cookie = hub.you;
    const launch = async (call: Parameters<typeof http>[3], body: Record<string, unknown>) => {
      const r = await http(hub, 'POST', '/api/windows', { ...call, body });
      assert.equal(r.status, 201, r.body);
      return r.json().uid as string;
    };
    const chief = await launch({ cookie }, { preset: 'claude', cwd: project, label: 'Chief', supervision: { role: 'chief' } });
    const sup = { role: 'worker', managedBy: chief, muteAlerts: true };
    const mine = await launch({ cookie }, { preset: 'claude', cwd: farProject, label: 'Mine far', placement: { hostId: farId }, supervision: sup });
    const asChief = { token: hub.localToken(), headers: await identityOf(hub, chief, cookie) };
    const theirs = await launch(asChief, { preset: 'claude', cwd: farProject, label: 'Chief far', placement: { hostId: farId }, supervision: sup });
    const win = async (uid: string, call: Parameters<typeof http>[3] = { cookie }) =>
      (await http(hub, 'GET', '/api/state', call)).json().windows.find((w: any) => w.uid === uid);
    const up = async (uid: string) => until(async () => { const w = await win(uid, { token: hub.localToken() }); return w?.harnessId && w; }, 20_000, `${uid} up`);
    assert.equal(typeof (await up(mine)).yours, 'number', 'started by a person on the far host');
    assert.equal((await up(theirs)).yours, undefined, 'started by the Chief there');
    assert.equal((await win(mine)).supervision.managedBy, undefined, "the person's copy on the hub leaves the Chief out");
    assert.equal((await win(mine)).chief, chief);
    assert.equal((await win(mine, { token: hub.localToken() })).supervision.managedBy, chief, 'the hub record keeps the real field');

    assert.equal((await http(hub, 'POST', `/api/sessions/${theirs}/send`, { cookie, body: { text: 'from me' } })).status, 200);
    await until(async () => typeof (await win(theirs, { token: hub.localToken() }))?.yours === 'number', 15_000, 'yours after writing from the hub');
    assert.equal((await win(theirs)).supervision.managedBy, undefined);
    const farWin = await until(async () => {
      const w = (await http(far, 'GET', '/api/state', { token: far.localToken() })).json().windows.find((x: any) => x.uid === theirs);
      return typeof w?.yours === 'number' && w;
    }, 15_000, 'the far host remembers it');
    assert.equal(typeof farWin.yours, 'number');
    assert.equal((await win(theirs, { token: hub.localToken() })).supervision.managedBy, chief, 'the hub keeps the real field');
  } finally {
    await house.close();
  }
});
