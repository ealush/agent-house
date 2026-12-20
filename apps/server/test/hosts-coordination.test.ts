// Sessions of one House working together across its machines (docs/spec/20-one-house.md, HSE-4):
// a Chief on either machine and its workers on both, through each session's own `ah` and tools.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { http, until } from './helpers.ts';
import { ahAs, identityOf, startHouse, state, tool, windowOf, type House } from './hosts-bed.ts';

const up = (house: House, uid: string) => until(async () => { const w = await windowOf(house.hub, uid); return w?.harnessId && w; }, 20_000, `${uid} up`);
const feedOf = async (house: House, uid: string) => (await http(house.hub, 'GET', `/api/sessions/${uid}/feed`)).body;

async function start(house: House, body: Record<string, unknown>, where: 'hub' | 'far'): Promise<string> {
  const r = await http(house.hub, 'POST', '/api/windows', { body: { preset: 'claude', worktree: false, ...(where === 'far' ? { cwd: house.farProject, placement: { hostId: house.farId } } : { cwd: house.project }), ...body } });
  assert.equal(r.status, 201, r.body);
  await up(house, r.json().uid);
  return r.json().uid;
}

for (const at of ['hub', 'far'] as const) {
  const other = at === 'hub' ? 'far' : 'hub';
  test(`a Chief on the ${at === 'hub' ? 'hub' : 'joined host'} runs workers on both machines, and they answer it`, async () => {
    const house = await startHouse();
    try {
      const { hub, far } = house;
      const home = at === 'hub' ? hub : far;
      const there = at === 'hub' ? far : hub;
      const folder = at === 'hub' ? house.farProject : house.project;
      await http(hub, 'POST', '/api/spaces', { body: { name: 'Alpha' } });
      const chief = await start(house, { label: 'chief', space: 'Alpha', supervision: { role: 'chief', space: 'Alpha' } }, at);
      const hosts = (await http(hub, 'GET', '/api/hosts')).json().hosts as Array<{ name: string; kind: string }>;
      const otherName = hosts.find((h) => (h.kind === 'local') === (other === 'hub'))!.name;

      // Its own tools: both machines' sessions, one started on each, and a prompt to it.
      const spawned = await tool(home, chief, 'session_spawn', { preset: 'claude', name: 'afar', host: otherName, cwd: folder, space: 'Alpha', worktree: false, prompt: 'first task' });
      assert.ok(!spawned.error, spawned.text);
      const afar = JSON.parse(spawned.text).uid as string;
      const near = JSON.parse((await tool(home, chief, 'session_spawn', { preset: 'claude', name: 'near', cwd: at === 'hub' ? house.project : house.farProject, space: 'Alpha', worktree: false })).text).uid as string;
      const [a, n] = [await up(house, afar), await up(house, near)];
      assert.deepEqual([!!a.host, !!n.host], [other === 'far', at === 'far'], 'each on the machine it was for');
      assert.deepEqual([a.supervision.managedBy, n.supervision.managedBy], [chief, chief]);
      const listed = JSON.parse((await tool(home, chief, 'space_sessions', {})).text).sessions.map((s: any) => s.uid);
      for (const uid of [chief, afar, near]) assert.ok(listed.includes(uid), `${uid} in the Chief's list`);

      // Said to the other machine, read back from it, signed there with who said it.
      await until(async () => (await feedOf(house, afar)).includes('first task'), 20_000, 'the first task there');
      assert.ok(!(await tool(home, chief, 'session_send', { target: afar, text: 'second task' })).error);
      const feed = await until(async () => { const f = await feedOf(house, afar); return f.includes('second task') && f; }, 20_000, 'a message there');
      assert.ok(!feed.includes('<ah-message'), 'shown as from the Chief, not as a tag');
      assert.ok(feed.includes(chief));
      assert.ok((await tool(home, chief, 'session_read', { target: afar, mode: 'feed' })).text.includes('second task'), 'the Chief reads it');

      // The worker answers: mail reaches the Chief's box and its prompt, on the Chief's machine.
      const sent = await ahAs(there, afar, ['mail', 'send', chief, 'done over here', '--wake']);
      assert.ok(sent.ok, sent.err);
      assert.ok((await tool(home, chief, 'mail_inbox', {})).text.includes('done over here'));
      await until(async () => (await feedOf(house, chief)).includes(afar), 20_000, 'the Chief woken by it');
      // Broadcast to the other worker, on the other machine.
      assert.ok((await ahAs(there, afar, ['mail', 'send', 'siblings', 'mind the port'])).ok);
      assert.ok((await tool(home, near, 'mail_inbox', {})).text.includes('mind the port'));
      // A worker may not drive its sibling or its Chief, from there either.
      for (const uid of [near, chief]) {
        const r = await http(there, 'POST', `/api/sessions/${uid}/interrupt`, { headers: await identityOf(there, afar), body: {} });
        assert.equal(r.status, 403, r.body);
      }

      // A task for it, seen and finished from there.
      const task = await tool(home, chief, 'task_create', { title: 'measure it', assignedUid: afar });
      assert.ok(!task.error, task.text);
      const id = JSON.parse(task.text).id as string;
      assert.ok(!(await tool(there, afar, 'task_update', { id, status: 'done' })).error);
      assert.equal((await http(hub, 'GET', `/api/fleet/tasks/${id}`)).json().status, 'done');

      // It hears when a worker on the other machine finishes a turn, without asking.
      assert.ok(!(await tool(home, chief, 'session_send', { target: afar, text: 'third task' })).error);
      await until(async () => /Finished its turn/.test(await feedOf(house, chief)), 40_000, 'the Chief told its worker finished');
      // To your devices, whichever machine it's about.
      assert.ok(!(await tool(home, chief, 'session_forward', { target: afar, note: 'look' })).error);

      // And ends it.
      assert.ok((await ahAs(home, chief, ['kill', afar])).ok);
      await until(async () => !(await windowOf(hub, afar)), 10_000, 'ended by its Chief');
    } finally {
      await house.close();
    }
  });
}

test('what a session on a joined host asks of the hub: only as itself, only what’s listed, and an error when the hub is away', async () => {
  const house = await startHouse({ pingMs: 1000 });
  try {
    const { hub, far, farId, farProject, project } = house;
    const worker = await start(house, { label: 'worker' }, 'far');
    const mine = await start(house, { label: 'mine' }, 'hub');
    const shell = (await http(hub, 'POST', '/api/windows', { body: { preset: 'shell', cwd: project } })).json().uid as string;
    const as = await identityOf(far, worker);
    const ask = (method: string, path: string, body?: unknown, headers = as) => http(far, method, path, { headers, ...(body ? { body } : {}) });

    // It sees the whole House, by its own name in it.
    const seen = (await ask('GET', '/api/state')).json();
    assert.ok(seen.windows.some((w: any) => w.uid === mine) && seen.windows.some((w: any) => w.uid === worker && w.host.id === farId));
    // Renaming itself goes to the hub and back to its own machine.
    assert.equal((await ask('PUT', `/api/sessions/${worker}/name`, { name: 'renamed' })).status, 200);
    await until(async () => (await windowOf(hub, worker)).title === 'renamed', 5000, 'its new name');
    // What it starts without naming a machine starts on its own.
    const child = (await ask('POST', '/api/windows', { preset: 'claude', worktree: false })).json();
    assert.equal((await up(house, child.uid)).host.id, farId);

    // Not by another's name, without its secret, or with a wrong one.
    for (const headers of [{ ...as, 'x-ah-session': mine }, { 'x-ah-session': worker } as Record<string, string>, { ...as, 'x-ah-session-token': 'x'.repeat(32) }, { ...as, 'x-ah-session': 'ffffffff' }]) {
      const r = await ask('GET', '/api/state', undefined, headers as typeof as);
      assert.deepEqual([r.status, r.json().code], [403, 'invalid_session_token'], JSON.stringify(headers));
    }
    // Yours, or this machine's own: never the hub's to a session elsewhere.
    for (const [method, path, body] of [['POST', '/api/auth/code', {}], ['POST', '/api/hosts/pair', {}], ['DELETE', `/api/hosts/${farId}`, undefined], ['POST', '/api/fs/mkdir', { path: '/tmp/nope' }], ['PUT', '/api/env', {}], ['POST', '/api/system/update', {}]] as const) {
      const r = await ask(method, path, body);
      assert.deepEqual([r.status, r.json().code], [501, 'unsupported_on_host'], path);
    }
    // No shell on another machine, started or typed in, now or on a schedule.
    const hubId = (await http(hub, 'GET', '/api/hosts')).json().hosts.find((h: any) => h.kind === 'local').id;
    for (const [path, body] of [
      ['/api/windows', { preset: 'shell', cwd: project, placement: { hostId: hubId } }],
      [`/api/sessions/${shell}/send`, { text: 'touch /tmp/nope' }],
      ['/api/jobs', { name: 'x', action: { kind: 'launch', preset: 'shell', cwd: project, prompt: 'x' }, trigger: { kind: 'manual' } }],
      ['/api/jobs', { name: 'x', action: { kind: 'send', target: shell, text: 'x' }, trigger: { kind: 'manual' } }],
    ] as const) {
      const r = await ask('POST', path, body);
      assert.equal(r.status, 403, `${path}: ${r.body}`);
    }
    assert.equal((await ask('POST', '/api/windows', { preset: 'shell', cwd: farProject })).status, 201, 'its own machine’s is its own');
    // A host's word for a session that runs elsewhere is nothing.
    const [forged] = (await state(hub)).windows.filter((w: any) => w.uid === mine);
    assert.ok(forged && !forged.host);

    // `ah watch` there follows the hub's sessions.
    const watching = ahAs(far, worker, ['watch', mine, '--once', '--timeout', '25', '--json']);
    await new Promise((r) => setTimeout(r, 1500));
    await http(hub, 'POST', `/api/sessions/${mine}/send`, { body: { text: 'hello' } });
    const watched = await watching;
    assert.ok(watched.ok && watched.out.includes(mine), watched.out + watched.err);

    // The hub gone: an error that says so, and nothing done or guessed.
    house.wire.cut();
    await until(async () => (await ask('GET', '/api/spaces')).status === 503, 10_000, 'the hub known to be away');
    const away = await ask('POST', `/api/sessions/${mine}/send`, { text: 'lost?' });
    assert.deepEqual([away.status, away.json().code], [503, 'hub_unavailable']);
    house.wire.mend();
    await until(async () => (await ask('GET', '/api/spaces')).status === 200, 40_000, 'back by itself');
    assert.ok(!(await feedOf(house, mine)).includes('lost?'));
  } finally {
    await house.close();
  }
});
