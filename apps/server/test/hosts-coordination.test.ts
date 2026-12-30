// Sessions of one House working together across its machines (docs/spec/20-one-house.md, HSE-4):
// a Chief on either machine and its workers on both, through each session's own `ah` and tools.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { http, until } from './helpers.ts';
import { ahAs, ahCli, identityOf, startHouse, state, tool, windowOf, type House } from './hosts-bed.ts';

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

      const prerequisite = await tool(home, chief, 'task_create', { title: 'Prepare the gauge' });
      assert.ok(!prerequisite.error, prerequisite.text);
      const dependsOn = [JSON.parse(prerequisite.text).id as string];
      const task = await tool(home, chief, 'task_create', { title: 'Measure it', dependsOn });
      assert.ok(!task.error, task.text);
      const taskId = JSON.parse(task.text).id as string;
      const taskAtHub = async () => (await http(hub, 'GET', `/api/fleet/tasks/${taskId}`)).json();
      assert.deepEqual((await taskAtHub()).dependsOn, dependsOn);

      // Its own tools: both machines' sessions, one started on each, and a prompt to it.
      const launch = { preset: 'claude', taskId, name: 'afar', host: otherName, cwd: folder, space: 'Alpha', worktree: false, prompt: 'first task', requestId: 'chief-measure-it' };
      const before = await taskAtHub();
      const refused = await tool(home, chief, 'session_spawn', launch);
      assert.ok(refused.error, refused.text);
      assert.match(refused.text, /task_waiting/);
      assert.ok(refused.text.includes(`${dependsOn[0]} "Prepare the gauge" (todo)`), refused.text);
      assert.deepEqual(await taskAtHub(), before);
      const done = await tool(home, chief, 'task_update', { id: dependsOn[0], status: 'done' });
      assert.ok(!done.error, done.text);
      const spawned = await tool(home, chief, 'session_spawn', launch);
      assert.ok(!spawned.error, spawned.text);
      const afar = JSON.parse(spawned.text).uid as string;
      const assigned = await taskAtHub();
      assert.deepEqual([assigned.assignedUid, assigned.status], [afar, 'in_progress']);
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
      assert.ok(!(await tool(there, afar, 'task_update', { id: taskId, status: 'done', result: 'Measured' })).error);
      assert.equal((await taskAtHub()).status, 'done');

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

// Checked only for what a joined host passed on, the hub's own sessions could: a Chief there
// typed into a shell on any machine of the House, at once or on a schedule.
test('no session uses a shell on another machine, the hub’s included', async () => {
  const house = await startHouse();
  try {
    const { hub, farId, farProject, project } = house;
    const chief = await start(house, { label: 'chief', supervision: { role: 'chief' } }, 'hub');
    const shellAt = async (body: object) => (await http(hub, 'POST', '/api/windows', { body: { preset: 'shell', ...body } })).json().uid as string;
    const [there, here] = [await shellAt({ cwd: farProject, placement: { hostId: farId } }), await shellAt({ cwd: project })];
    const agentThere = await start(house, { label: 'there' }, 'far');
    const as = await identityOf(hub, chief);
    const ask = (method: string, path: string, body?: unknown) => http(hub, method, path, { headers: as, ...(body ? { body } : {}) });
    const refused = (r: { status: number; body: string; json: () => any }, what: string) => assert.deepEqual([r.status, r.json().code], [403, 'unsupported_on_host'], `${what}: ${r.body}`);

    refused(await ask('POST', '/api/windows', { preset: 'shell', cwd: farProject, placement: { hostId: farId } }), 'started');
    refused(await ask('POST', `/api/sessions/${there}/send`, { text: 'touch /tmp/nope' }), 'typed in');
    refused(await ask('POST', `/api/sessions/${there}/send`, { text: 'touch /tmp/nope', enter: false }), 'typed in, unsent');
    // Its own machine's shells and the other's agents are its to use.
    assert.equal((await ask('POST', `/api/sessions/${here}/send`, { text: 'true' })).status, 200);
    assert.equal((await ask('POST', `/api/sessions/${agentThere}/send`, { text: 'hello' })).status, 200);
    // A terminal is a command line, whatever runs in it.
    const open = async (uid: string) => {
      const w = await windowOf(hub, uid);
      const ws = new WebSocket(`ws://127.0.0.1:${hub.port}/ws/${encodeURIComponent(w.id)}?cols=80&rows=24`, { headers: { ...as, origin: `http://127.0.0.1:${hub.port}` } } as never);
      return new Promise<string>((r) => {
        ws.onopen = () => (ws.close(), r('open'));
        ws.onerror = () => r('refused');
      });
    };
    assert.deepEqual([await open(here), await open(there), await open(agentThere)], ['open', 'refused', 'refused']);

    // On a schedule: refused when it runs, however its target was named and whoever's job it became.
    const runOf = async (id: string) => until(async () => { const j = (await http(hub, 'GET', `/api/jobs/${id}`)).json(); return j.lastRun?.state === 'failed' && j.lastRun; }, 15_000, 'the run refused');
    for (const action of [{ kind: 'send', target: there, text: 'touch /tmp/nope' }]) {
      const job = await ask('POST', '/api/jobs', { name: 'x', action, trigger: { kind: 'manual' } });
      assert.equal(job.status, 201, job.body);
      await ask('POST', `/api/jobs/${job.json().id}/run`);
      assert.match((await runOf(job.json().id)).error, /shell on another machine/);
    }
    // Yours to do.
    assert.equal((await http(hub, 'POST', `/api/sessions/${there}/send`, { body: { text: 'true' } })).status, 200);
  } finally {
    await house.close();
  }
});

test('`ah space chief --on` starts an agent that machine has, not one of this one', async () => {
  const house = await startHouse();
  try {
    const { hub } = house;
    for (const gone of ['claude', 'codex']) rmSync(join(hub.dir, 'bin', gone));
    rmSync(join(house.farBin, 'claude'));
    await house.restartFar();
    await until(async () => (await http(hub, 'GET', '/api/hosts')).json().hosts.some((h: any) => h.online && h.agents.some((a: any) => a.id === 'claude' && !a.available)), 10_000, 'what the far host has');
    await http(hub, 'POST', '/api/spaces', { body: { name: 'Alpha' } });
    const chief = (...more: string[]) => ahCli(hub, ['space', 'chief', 'Alpha', '--on', 'far', '--cwd', house.farProject, ...more]);

    const absent = await chief('--agent', 'claude');
    assert.equal(absent.code, 1, absent.out);
    assert.match(absent.err, /far has no agent called claude \(it has codex\)/);
    const r = await chief('--json', '--request-id', 'the-chief-of-alpha');
    assert.equal(r.code, 0, r.err);
    const { uid, preset } = JSON.parse(r.out);
    assert.equal(preset, 'codex');
    const brief = await until(async () => { const f = await feedOf(house, uid); return f.includes('Chief of Staff') && f; }, 20_000, 'its brief there');
    // Asked again by its id: the same one, not briefed twice.
    const again = await chief('--json', '--request-id', 'the-chief-of-alpha');
    assert.deepEqual([again.code, JSON.parse(again.out).uid], [0, uid], again.err);
    const turns = (feed: string) => JSON.parse(feed).entries.filter((e: any) => e.role === 'user').length;
    assert.equal(turns(await feedOf(house, uid)), turns(brief));
  } finally {
    await house.close();
  }
});

// Reported in review (2026-12-20): the agent was told it may have been done, sent it again, and it was there twice.
test('what a session there asks of the hub and is cut off from is done once, and it hears what came of it', async () => {
  const house = await startHouse();
  try {
    const { hub, far, farId, farProject } = house;
    const make = async () => (await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd: farProject, placement: { hostId: farId }, worktree: false } })).json().uid as string;
    const uid = await make();
    const me = await identityOf(far, uid);
    const many = async () => (await http(hub, 'GET', '/api/fleet/tasks')).body.split('only once, please').length - 1;
    // The hub has it, and its answer doesn't come.
    house.wire.deafen();
    const asked = http(far, 'POST', '/api/fleet/tasks', { headers: me, body: { title: 'only once, please' } });
    await until(async () => ((await many()) ? true : null), 10_000, 'the hub has it');
    house.wire.mend();
    const answer = await asked;
    assert.ok(answer.status < 300, answer.body);
    assert.equal(answer.json().title, 'only once, please');
    assert.equal(await many(), 1);

    // One that never reached a hub that was there all along is done when it's back.
    house.wire.mute();
    const unheard = http(far, 'POST', '/api/fleet/tasks', { headers: me, body: { title: 'never heard' } });
    // Once it's asked: a busy machine asks later than it's told to, and one asked with no hub to ask
    // is told so (hub_unavailable), which isn't this.
    await until(() => house.wire.held() > 0 || null, 10_000, 'it asked');
    house.wire.mend();
    assert.ok((await unheard).status < 300, (await unheard).body);
    assert.equal((await http(hub, 'GET', '/api/fleet/tasks')).body.split('never heard').length - 1, 1);

    // A hub that restarted meanwhile can't know: it's said, and not done again. However late it reads
    // that it's asked again: busy starting, it once took itself for the one asked, and did it twice.
    house.wire.deafen();
    const agent = ahAs(far, uid, ['task', 'add', 'only once, please']);
    const lost = http(far, 'POST', '/api/fleet/tasks', { headers: me, body: { title: 'only once, please' } });
    await until(async () => ((await many()) === 3 ? true : null), 10_000, 'the hub has the second, and the agent’s own');
    await house.restartHub();
    house.wire.late(2500);
    house.wire.mend();
    const said = await lost;
    assert.deepEqual([said.status, said.json().code], [504, 'host_lost'], said.body);
    const told = await agent;
    assert.equal(told.ok, false, told.out);
    assert.match(told.err, /the hub restarted while this was asked; it may have done it\. Look before you ask again\./);
    assert.equal((await http(house.hub, 'GET', '/api/fleet/tasks')).body.split('only once, please').length - 1, 3);
  } finally {
    await house.close();
  }
});
