import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { before, test } from 'node:test';
import { lifecycleRoutes, type LifecycleRouteDeps } from './api/lifecycle.ts';
import { match } from './api/router.ts';
import { getDb } from './db.ts';
import { errorReply } from './errors.ts';
import { setRoots } from './files.ts';
import { TaskStore } from './fleet/tasks.ts';
import { Launches } from './hosts/launches.ts';
import { HttpError } from './http.ts';

const path = join(mkdtempSync(join(tmpdir(), 'task-launch-')), 'ah.db');
before(() => {
  const schema = new DatabaseSync(path);
  const migrations = new URL('../prisma/migrations/', import.meta.url);
  for (const name of readdirSync(migrations).filter((name) => /^\d/.test(name)).sort()) {
    schema.exec(readFileSync(new URL(`${name}/migration.sql`, migrations), 'utf8'));
  }
  schema.close();
});

function host() {
  const db = getDb(path);
  const calls = { checkouts: 0, starts: 0, rollbacks: 0, changed: 0 };
  const audit: Array<{ event: string; detail?: Record<string, unknown> }> = [];
  const tasks = new TaskStore(db, () => calls.changed++);
  const launches = new Launches(db, tasks);
  const sessions = new Map<string, { lifecycle: 'starting' | 'live' | 'ended' }>();
  const control = { preparing: () => {}, launch: async () => {} };
  let next = 0;
  const dir = tmpdir();
  const routes = lifecycleRoutes({
    config: { defaultSession: 'agents' }, fleetTasks: tasks, launches,
    audit: (_req: IncomingMessage, event: string, detail?: Record<string, unknown>) => audit.push({ event, detail }),
    core: {
      registry: {
        hostId: 'hub', get: (uid: string) => sessions.get(uid),
        freshId: () => {
          control.preparing();
          return `ah-new-${++next}`;
        },
      },
      preset: () => ({ id: 'shell' }),
      composeLaunchPointer: () => null,
      housePointer: () => null,
      mcpLaunchOptions: () => null,
      nextOrder: () => 1,
      assertShellAt: () => {},
      supervisionGraph: () => new Map(),
      spaceOfDir: () => 'Workshop',
      async launch({ uid, meta }: { uid: string; meta: Record<string, unknown> }) {
        calls.starts++;
        assert.equal(meta['ah.space'], 'Workshop');
        await control.launch();
        sessions.set(uid, { lifecycle: 'live' });
        return { uid, windowId: '@1' };
      },
      refreshTmuxPath: async () => {},
    },
    places: { used: async () => {} },
    spaces: { nameNow: (name: string) => name, has: async () => true, prepareSessionContext: async () => null },
    checkouts: {
      acquireForLaunch: async () => {
        calls.checkouts++;
        return { cwd: dir, rollback: async () => calls.rollbacks++ };
      },
    },
    settleHere: () => assert.fail('an answered request should not need settling'),
  } as unknown as LifecycleRouteDeps);
  const url = new URL('http://example.test/api/windows');
  const matched = match(routes, 'POST', url.pathname)!;
  async function spawn(body: Record<string, unknown>, actor?: string) {
    let status = 0;
    const headers = actor ? { 'x-ah-session': actor } : {};
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ preset: 'shell', cwd: dir, ...body }))]), { headers }) as unknown as IncomingMessage;
    let data: Record<string, unknown> = {};
    const res = { writeHead: (value: number) => { status = value; }, end: (json: string) => { data = JSON.parse(json); } } as unknown as ServerResponse;
    try {
      await matched.route.run({ req, res, url, m: matched.m, caller: null });
      return { status, data };
    } catch (err) {
      const reply = errorReply(err);
      return { status: reply.status, data: reply.body };
    }
  }
  return { tasks, launches, sessions, calls, audit, control, spawn };
}

for (const status of ['todo', 'in_progress', 'blocked', 'in_review'] as const) {
  test(`a successful launch assigns a ${status} task and only advances todo`, async () => {
    const h = host();
    const task = await h.tasks.create({ title: 'Set the type', space: 'Workshop', status });
    const response = await h.spawn({ taskId: task.id });
    assert.equal(response.status, 201, JSON.stringify(response.data));
    const after = await h.tasks.get(task.id);
    assert.equal(after.assignedUid, response.data.uid);
    assert.equal(after.status, status === 'todo' ? 'in_progress' : status);
    assert.equal(h.calls.changed, 2, 'create and assignment each publish a fleet change');
  });
}

test('a task with an ended assignee can be handed to a new session', async () => {
  const h = host();
  h.sessions.set('ah-old', { lifecycle: 'ended' });
  const task = await h.tasks.create({ title: 'Set the type', space: 'Workshop', assignedUid: 'ah-old' });
  const response = await h.spawn({ taskId: task.id });
  assert.equal(response.status, 201);
  assert.equal((await h.tasks.get(task.id)).assignedUid, response.data.uid);
});

for (const { name, taskId, space, status, assignedUid, result, reason } of [
  { name: 'malformed id', taskId: 'wrong', result: [400, 'invalid_task'], reason: /task id/ },
  { name: 'missing task', taskId: 'tk-deadbeef', result: [404, 'task_not_found'], reason: /no such task/ },
  { name: 'other Space', space: 'Studio', result: [409, 'task_space_mismatch'], reason: /same Space/ },
  { name: 'done', status: 'done', result: [409, 'task_closed'], reason: /task is done/ },
  { name: 'cancelled', status: 'cancelled', result: [409, 'task_closed'], reason: /task is cancelled/ },
  { name: 'live assignee', assignedUid: 'ah-busy', result: [409, 'task_already_assigned'], reason: /assigned to live session/ },
]) {
  test(`a launch for a task refuses ${name} before acquiring a checkout or starting`, async () => {
    const h = host();
    h.sessions.set('ah-busy', { lifecycle: 'live' });
    const task = taskId ? null : await h.tasks.create({ title: 'Set the type', space: space ?? 'Workshop', status, assignedUid });
    const response = await h.spawn({ taskId: taskId ?? task?.id, space: 'Workshop' });
    assert.deepEqual([response.status, response.data.code], result);
    assert.match(String(response.data.error), reason);
    assert.deepEqual([h.calls.checkouts, h.calls.starts], [0, 0]);
    if (task) assert.deepEqual(await h.tasks.get(task.id), task);
  });
}

test('a session cannot hand out a task it could not reassign through the fleet API', async () => {
  const h = host();
  const task = await h.tasks.create({ title: 'Set the type', space: 'Workshop', ownerUid: 'ah-other' });
  const response = await h.spawn({ taskId: task.id }, 'ah-worker');
  assert.deepEqual([response.status, response.data.code, h.calls.checkouts], [403, 'upward_control_denied', 0]);
  assert.deepEqual(await h.tasks.get(task.id), task);
});

for (const status of ['todo', 'in_progress', 'blocked', 'in_review', 'cancelled', 'deleted'] as const) {
  test(`task order: a ${status} predecessor prevents a launch before checkout or reservation`, async () => {
    const h = host();
    const predecessor = await h.tasks.create({
      title: 'Prepare the gauge', space: 'Workshop', status: status === 'deleted' ? 'done' : status,
    });
    const task = await h.tasks.create({ title: 'Measure it', space: 'Workshop', dependsOn: [predecessor.id] });
    if (status === 'deleted') await h.tasks.remove(predecessor.id);
    const requestId = `waiting-${status}`;
    const reply = await h.spawn({ taskId: task.id, requestId });
    assert.deepEqual([reply.status, reply.data.code], [409, 'task_waiting']);
    assert.ok(String(reply.data.error).includes(status === 'deleted'
      ? `${predecessor.id} (missing)`
      : `${predecessor.id} "Prepare the gauge" (${status})`), String(reply.data.error));
    assert.deepEqual([h.calls.checkouts, h.calls.starts], [0, 0]);
    assert.equal(await h.launches.get(requestId), null);
    assert.deepEqual(await h.tasks.get(task.id), task);
  });
}

test('task order: only unfinished direct predecessors are named', async () => {
  const h = host();
  const done = await h.tasks.create({ title: 'Calibrate the gauge', status: 'done' });
  const blocked = await h.tasks.create({ title: 'Get the parts', status: 'blocked' });
  const todo = await h.tasks.create({ title: 'Prepare the gauge' });
  const task = await h.tasks.create({ title: 'Measure it', space: 'Workshop', dependsOn: [done.id, blocked.id, todo.id] });
  const reply = await h.spawn({ taskId: task.id });
  assert.deepEqual([reply.status, reply.data.code], [409, 'task_waiting']);
  const message = String(reply.data.error);
  assert.ok(message.includes(`${blocked.id} "Get the parts" (blocked)`), message);
  assert.ok(message.includes(`${todo.id} "Prepare the gauge" (todo)`), message);
  assert.ok(!message.includes(done.id), message);
});

test('task order: a done predecessor suffices even if its ancestor is open and its last check failed', async () => {
  const h = host();
  const root = await h.tasks.create({ title: 'Get the parts' });
  const done = await h.tasks.create({ title: 'Prepare the gauge', status: 'done', dependsOn: [root.id] });
  await h.tasks.update(done.id, { lastVerify: { at: 1, command: 'check-gauge', exitCode: 1, ok: false } });
  const task = await h.tasks.create({ title: 'Measure it', space: 'Workshop', dependsOn: [done.id] });
  const reply = await h.spawn({ taskId: task.id });
  assert.equal(reply.status, 201, JSON.stringify(reply.data));
  assert.equal((await h.tasks.get(task.id)).assignedUid, reply.data.uid);
});

test('task order: the same requestId can start once after a predecessor is done', async () => {
  const h = host();
  const predecessor = await h.tasks.create({ title: 'Prepare the gauge' });
  const task = await h.tasks.create({ title: 'Measure it', space: 'Workshop', dependsOn: [predecessor.id] });
  const request = { taskId: task.id, requestId: 'wait-for-gauge' };
  assert.equal((await h.spawn(request)).data.code, 'task_waiting');
  await h.tasks.update(predecessor.id, { status: 'done' });
  const started = await h.spawn(request);
  assert.equal(started.status, 201);
  assert.deepEqual(await h.spawn(request), started);
  assert.deepEqual([h.calls.checkouts, h.calls.starts], [1, 1]);
});

test('task order: a session that cannot manage the task cannot see predecessors or start early', async () => {
  const h = host();
  const predecessor = await h.tasks.create({ title: 'Prepare the gauge' });
  const task = await h.tasks.create({
    title: 'Measure it', space: 'Workshop', ownerUid: 'ah-chief', dependsOn: [predecessor.id],
  });
  const request = { taskId: task.id, requestId: 'chief-waits' };
  assert.equal((await h.spawn(request, 'ah-chief')).data.code, 'task_waiting');
  for (const body of [request, { ...request, requestId: 'worker-starts-early', startEarly: true }]) {
    const reply = await h.spawn(body, 'ah-worker');
    assert.deepEqual([reply.status, reply.data.code], [403, 'upward_control_denied']);
    assert.doesNotMatch(String(reply.data.error), new RegExp(`${predecessor.id}|Prepare the gauge`));
  }
  assert.deepEqual([h.calls.checkouts, h.calls.starts, h.audit.length], [0, 0, 0]);
});

test('task order: an authorized early start is assigned and audited', async () => {
  const h = host();
  const predecessor = await h.tasks.create({ title: 'Prepare the gauge' });
  const task = await h.tasks.create({
    title: 'Measure it', space: 'Workshop', ownerUid: 'ah-chief', dependsOn: [predecessor.id],
  });
  const request = { taskId: task.id, startEarly: true, requestId: 'measure-early' };
  h.control.launch = async () => {
    assert.deepEqual(h.audit.find((entry) => entry.event === 'fleet.task.start_early')?.detail, {
      taskId: task.id, requestId: request.requestId,
    });
  };
  const reply = await h.spawn(request, 'ah-chief');
  assert.equal(reply.status, 201);
  assert.equal((await h.tasks.get(task.id)).assignedUid, reply.data.uid);
  assert.deepEqual(await h.tasks.get(predecessor.id), predecessor);
  const logged = h.audit.find((entry) => entry.event === 'session.create')?.detail;
  assert.deepEqual([logged?.uid, logged?.taskId, logged?.startEarly], [reply.data.uid, task.id, true]);
});

for (const invalid of [{ startEarly: true }, { taskId: 'tk-aaaa0001', startEarly: 'true' }]) {
  test(`task order: startEarly rejects ${invalid.taskId ? 'a non-boolean value' : 'a missing task id'}`, async () => {
    const h = host();
    const reply = await h.spawn(invalid);
    assert.deepEqual([reply.status, reply.data.code], [400, 'invalid_task']);
    assert.equal(h.calls.checkouts, 0);
  });
}

test('task order: a concurrent predecessor update that rolls back does not satisfy a launch', async () => {
  const h = host();
  const predecessor = await h.tasks.create({ title: 'Prepare the gauge' });
  const task = await h.tasks.create({ title: 'Measure it', space: 'Workshop', dependsOn: [predecessor.id] });
  let staged!: () => void;
  let release!: () => void;
  const written = new Promise<void>((resolve) => { staged = resolve; });
  const finish = new Promise<void>((resolve) => { release = resolve; });
  const uncommitted = getDb(path).$transaction(async (tx) => {
    await tx.fleetTask.update({ where: { id: predecessor.id }, data: { status: 'done' } });
    staged();
    await finish;
    throw new Error('roll back the predecessor');
  });
  const rolledBack = assert.rejects(uncommitted, /roll back the predecessor/);
  await Promise.race([written, rolledBack.then(() => assert.fail('the write never reached the transaction'))]);
  const preparing = new Promise<void>((resolve) => { h.control.preparing = resolve; });
  const launch = h.spawn({ taskId: task.id });
  try {
    await Promise.race([preparing, launch.then((reply) => assert.fail(JSON.stringify(reply)))]);
    assert.deepEqual([h.calls.checkouts, h.calls.starts], [0, 0]);
  } finally {
    release();
  }
  await rolledBack;
  const reply = await launch;
  assert.deepEqual([reply.status, reply.data.code, h.calls.checkouts], [409, 'task_waiting', 0]);
  await h.tasks.update(predecessor.id, { status: 'done' });
  assert.equal((await h.spawn({ taskId: task.id })).status, 201);
});

test('a launch for a task refuses to create a folder before any launch effects', async () => {
  const h = host();
  const parent = mkdtempSync(join(tmpdir(), 'task-project-'));
  setRoots([parent]);
  const cwd = join(parent, 'new-project');
  const task = await h.tasks.create({ title: 'Set the type', space: 'Workshop' });
  const requestId = 'new-task-project';
  const response = await h.spawn({ create: true, cwd, taskId: task.id, requestId });
  assert.deepEqual([response.status, response.data.code], [400, 'task_with_new_folder']);
  assert.match(String(response.data.error), /existing folder/);
  assert.equal(existsSync(cwd), false);
  assert.equal(await h.launches.get(requestId), null);
  assert.deepEqual([h.calls.checkouts, h.calls.starts], [0, 0]);
  assert.deepEqual(await h.tasks.get(task.id), task);
});

test('a failed launch leaves the entire task unchanged and releases the reservation', async () => {
  const h = host();
  const task = await h.tasks.create({ title: 'Set the type', space: 'Workshop', assignedUid: 'ah-old' });
  h.control.launch = async () => { throw new HttpError(503, 'could not start the session'); };
  const failed = await h.spawn({ taskId: task.id });
  assert.deepEqual([failed.status, h.calls.rollbacks, h.calls.changed], [503, 1, 1]);
  assert.deepEqual(await h.tasks.get(task.id), task);
  h.control.launch = async () => {};
  assert.equal((await h.spawn({ taskId: task.id })).status, 201);
});

test('another request cannot claim a task while the first session is starting', async () => {
  const h = host();
  const task = await h.tasks.create({ title: 'Set the type', space: 'Workshop' });
  let began!: () => void;
  let finish!: () => void;
  const begun = new Promise<void>((resolve) => { began = resolve; });
  const finishing = new Promise<void>((resolve) => { finish = resolve; });
  h.control.launch = async () => { began(); await finishing; };
  const first = h.spawn({ taskId: task.id });
  try {
    // If setup fails before the stand-in launch, surface its reply instead of waiting forever.
    await Promise.race([begun, first.then((out) => assert.fail(JSON.stringify(out)))]);
    assert.deepEqual(await h.tasks.get(task.id), task);
    const second = await h.spawn({ taskId: task.id });
    assert.deepEqual([second.status, second.data.code], [409, 'task_already_assigned']);
    assert.equal(h.calls.checkouts, 1);
  } finally {
    finish();
    assert.equal((await first).status, 201);
  }
});

test('the same requestId returns the first session without reassigning the task or advancing its status', async () => {
  const h = host();
  const task = await h.tasks.create({ title: 'Set the type', space: 'Workshop' });
  const body = { taskId: task.id, requestId: 'typesetting-1' };
  const first = await h.spawn(body);
  assert.equal(first.status, 201);
  const finished = await h.tasks.update(task.id, { status: 'done', result: 'Ready to print' });
  assert.deepEqual(await h.spawn(body), first);
  assert.deepEqual(await h.tasks.get(task.id), finished);
  assert.deepEqual([h.calls.starts, h.calls.changed], [1, 3]);
});

for (const [action, assignedUid] of [['assigning', 'ah-manual'], ['unassigning', null]] as const) {
  test(`${action} a task by hand releases an unknown launch and survives its late receipt`, async () => {
    const h = host();
    const task = await h.tasks.create({ title: 'Set the type', space: 'Workshop', assignedUid: 'ah-old' });
    const request = { requestId: `remote-${action}`, uid: 'ah-remote', hostId: 'remote', fingerprint: task.id };
    const confirmed = { uid: request.uid };
    const launch = () => h.launches.once(request, async () => {
      await h.tasks.reserveForLaunch({
        id: task.id, requestId: request.requestId, space: task.space, isLive: () => false, authorize: () => {},
      });
      throw new HttpError(504, 'the host did not answer', 'launch_uncertain');
    }, async (receipt) => {
      await h.launches.mark(receipt.requestId, 'started', 201, confirmed);
      return confirmed;
    });

    await assert.rejects(launch(), { code: 'launch_uncertain' });
    assert.equal((await h.launches.get(request.requestId))?.state, 'unknown');
    const refused = await h.spawn({ taskId: task.id });
    assert.deepEqual([refused.status, refused.data.code], [409, 'task_already_assigned']);

    const manuallySet = await h.tasks.update(task.id, { assignedUid });
    const released = await h.launches.get(request.requestId);
    assert.deepEqual([released?.taskId, released?.state], [null, 'unknown']);
    assert.equal(manuallySet.assignedUid, assignedUid);

    assert.deepEqual(await launch(), confirmed);
    assert.equal((await h.launches.get(request.requestId))?.state, 'started');
    assert.deepEqual(await h.tasks.get(task.id), manuallySet);
  });
}

for (const early of [false, true]) {
  test(`ah new --task ID${early ? ' --start-early' : ''} sends the launch fields`, () => {
    const script = `
      import assert from 'node:assert/strict';
      import { run, usageOf } from '../bin/cli.js';
      let sent = false;
      globalThis.fetch = async (url, { method, body }) => {
        assert.equal(new URL(url).pathname, '/api/windows');
        assert.equal(method, 'POST');
        const data = JSON.parse(body);
        assert.equal(data.taskId, 'tk-aaaa0001');
        assert.equal(data.startEarly, ${early ? 'true' : 'undefined'});
        assert.match(data.requestId, /^[\\w-]{8,64}$/);
        sent = true;
        return Response.json({ uid: 'ah-worker', id: '@1' }, { status: 201 });
      };
      assert.match(usageOf('new'), /--task ID/);
      ${early ? "assert.match(usageOf('new'), /--start-early/);" : ""}
      await run('new', ['shell', '--task', 'tk-aaaa0001', '--json'${early ? ", '--start-early'" : ""}]);
      assert.ok(sent);
    `;
    const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: tmpdir(), XDG_STATE_HOME: tmpdir() };
    for (const key of ['AH_TARGET_HOST', 'AH_SESSION_UID', 'AH_SESSION_TOKEN', 'NODE_TEST_CONTEXT', 'TMUX']) delete env[key];
    const out = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: new URL('.', import.meta.url),
      env,
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.equal(out.status, 0, out.stderr || out.stdout);
  });
}
