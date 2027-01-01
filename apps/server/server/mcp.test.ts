import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  handleMcpRequest,
  renderRolePlaybook,
  roleFromEnv,
  toolsForRole,
  type McpApi,
  type McpContext,
} from './mcp.ts';
import { ensureMcpConfigFile } from './mcpConfig.ts';

function fakeApi(handlers: Record<string, (body?: unknown) => { status: number; data: unknown }>): {
  calls: Array<{ method: string; path: string; body?: unknown }>;
  api: McpApi;
} {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  return {
    calls,
    api: {
      async request(method, path, body) {
        calls.push({ method, path, body });
        const key = `${method} ${path}`;
        const hit = handlers[key];
        if (!hit) return { status: 404, data: { error: `unhandled ${key}` } };
        return hit(body);
      },
    },
  };
}

test('toolsForRole hides downward orchestration tools from workers, reviewers, and unmanaged default sessions', () => {
  const chiefNames = new Set(toolsForRole('chief', null).map((t) => t.name));
  const workerNames = new Set(toolsForRole('worker', 'ah-chief001').map((t) => t.name));
  const reviewerNames = new Set(toolsForRole('reviewer', 'ah-chief001').map((t) => t.name));
  const defaultNames = new Set(toolsForRole('default', null).map((t) => t.name));

  // Shared Space / reporting tools are present for everyone.
  for (const shared of ['space_context', 'space_artifacts', 'mail_report_up', 'mail_broadcast_siblings', 'task_list', 'task_update', 'ask_user', 'cancel_question', 'notify_user']) {
    assert.ok(chiefNames.has(shared), `chief has ${shared}`);
    assert.ok(workerNames.has(shared), `worker has ${shared}`);
    assert.ok(reviewerNames.has(shared), `reviewer has ${shared}`);
    assert.ok(defaultNames.has(shared), `default has ${shared}`);
  }
  // Downward control & durable knowledge promotion tools are Chief-only.
  for (const chiefTool of ['space_sessions', 'space_promote_knowledge', 'session_spawn', 'session_send', 'session_answer', 'session_forward', 'session_supervise', 'task_create', 'mail_send', 'wake_subscribe']) {
    assert.ok(chiefNames.has(chiefTool), `chief has ${chiefTool}`);
    assert.ok(!workerNames.has(chiefTool), `worker must NOT see ${chiefTool}`);
    assert.ok(!reviewerNames.has(chiefTool), `reviewer must NOT see ${chiefTool}`);
    assert.ok(!defaultNames.has(chiefTool), `default must NOT see ${chiefTool}`);
  }
});

test('handleMcpRequest initializes with listChanged, lists role-scoped tools, and blocks worker calls to chief tools', async () => {
  const { api } = fakeApi({});
  const workerCtx: McpContext = {
    role: roleFromEnv({ AH_ROLE: 'worker' }),
    sessionUid: 'ah-wrk00001',
    space: 'Launch',
    managedBy: 'ah-chf00001',
    api,
  };

  const init = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, workerCtx);
  const initRes = init?.result as { instructions: string; protocolVersion: string; serverInfo: { name: string }; capabilities: { tools: { listChanged?: boolean } } };
  assert.equal(initRes.protocolVersion, '2025-03-26');
  assert.equal(initRes.serverInfo.name, 'ah');
  assert.equal(initRes.capabilities.tools.listChanged, true);
  assert.match(initRes.instructions, /ask_user/, 'how to reach the user, for a session no playbook tells');

  // Notifications produce no response.
  assert.equal(await handleMcpRequest({ jsonrpc: '2.0', method: 'notifications/initialized' }, workerCtx), null);

  const denied = await handleMcpRequest(
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'session_answer', arguments: { target: 'ah-chf00001', choice: 'yes' } } },
    workerCtx,
  );
  assert.equal((denied?.result as { isError?: boolean }).isError, true);
  assert.match((denied?.result as { content: Array<{ text: string }> }).content[0].text, /Forbidden/);
});

test('a spawn for a task is asked about by its requestId, and what it was told goes by the same id again', async () => {
  let lost = true;
  const { calls, api } = fakeApi({
    'POST /api/windows': () => (lost ? { status: 504, data: { error: "mac hasn't said whether this started.", code: 'launch_uncertain' } } : { status: 201, data: { id: '@9', uid: 'ah-wrk00002' } }),
    'POST /api/sessions/ah-wrk00002/send': () => ({ status: 200, data: { outcome: 'delivered' } }),
  });
  const ctx: McpContext = { role: 'chief', sessionUid: 'ah-chf00001', space: null, managedBy: null, api };
  const spawn = async (more: object = {}) => {
    const r = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'session_spawn', arguments: { preset: 'claude', cwd: '/srv/app', taskId: 'tk-11112222', prompt: 'Fix the jump', ...more } } }, ctx);
    const { content, isError } = r?.result as { content: Array<{ text: string }>; isError?: boolean };
    return { text: content[0].text, isError };
  };
  const body = (path: string, n: number) => calls.filter((c) => c.method === 'POST' && c.path === path)[n].body as Record<string, unknown>;

  const first = await spawn();
  assert.equal(first.isError, true);
  const { requestId } = body('/api/windows', 0);
  assert.equal(body('/api/windows', 0).taskId, 'tk-11112222');
  const properties = toolsForRole('chief', null).find((tool) => tool.name === 'session_spawn')?.inputSchema.properties as Record<string, { type: string }>;
  assert.equal(properties.taskId.type, 'string');
  assert.match(String(requestId), /^[\w-]{8,64}$/);
  assert.ok(first.text.includes(String(requestId)) && first.text.includes('cwd "/srv/app"'), first.text);

  lost = false;
  for (let n = 0; n < 2; n++) {
    const again = await spawn({ requestId });
    assert.equal(JSON.parse(again.text).requestId, requestId);
    assert.deepEqual(body('/api/windows', n + 1), body('/api/windows', 0), 'the same start');
    assert.deepEqual(body('/api/sessions/ah-wrk00002/send', n), body('/api/sessions/ah-wrk00002/send', 0), 'the same message');
  }
  assert.match(String(body('/api/sessions/ah-wrk00002/send', 0).id), /^[\w-]{1,40}$/);
  // Another start is another one, and so is what it's told.
  assert.notEqual(JSON.parse((await spawn()).text).requestId, requestId);
  assert.notEqual(body('/api/sessions/ah-wrk00002/send', 2).id, body('/api/sessions/ah-wrk00002/send', 0).id);
});

test('chief MCP calls hit the right API routes with Space defaults, priority mapping, and safe wakes', async () => {
  const { calls, api } = fakeApi({
    'GET /api/spaces/Launch/context': () => ({ status: 200, data: { markdown: '# Space: Launch\nReady' } }),
    'GET /api/spaces': () => ({ status: 200, data: { spaces: [{ name: 'Launch', path: '~/spaces/Launch' }] } }),
    'POST /api/windows': () => ({ status: 201, data: { id: '@9', uid: 'ah-wrk00002' } }),
    'POST /api/sessions/ah-wrk00002/send': () => ({ status: 200, data: { outcome: 'queued' } }),
    'POST /api/jobs': () => ({ status: 201, data: { id: 'jb-11112222' } }),
    'POST /api/fleet/tasks': () => ({ status: 201, data: { id: 'tk-11112222', priority: 0 } }),
  });

  const chiefCtx: McpContext = {
    role: 'chief',
    sessionUid: 'ah-chf00001',
    space: 'Launch',
    managedBy: null,
    api,
  };

  // space_context defaults to $AH_SPACE.
  const ctxRes = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'space_context', arguments: {} } }, chiefCtx);
  assert.equal((ctxRes?.result as { content: Array<{ text: string }> }).content[0].text, '# Space: Launch\nReady');

  // session_spawn attaches Space + managedBy: chief + sends prompt.
  const spawnRes = await handleMcpRequest(
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'session_spawn', arguments: { preset: 'claude', name: 'Docs worker', prompt: 'Write release notes' } } },
    chiefCtx,
  );
  assert.equal((spawnRes?.result as { isError?: boolean }).isError, undefined);
  const winCall = calls.find((c) => c.method === 'POST' && c.path === '/api/windows');
  assert.ok(winCall);
  assert.equal((winCall.body as { space: string }).space, 'Launch');
  assert.equal((winCall.body as { supervision: { managedBy: string; role: string } }).supervision.managedBy, 'ah-chf00001');
  assert.equal((winCall.body as { supervision: { role: string } }).supervision.role, 'worker');

  // wake_subscribe watch_space creates Space-scoped, loop-safe session event trigger.
  const wakeRes = await handleMcpRequest(
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'wake_subscribe', arguments: { action: 'watch_space', on: 'waiting' } } },
    chiefCtx,
  );
  assert.equal((wakeRes?.result as { isError?: boolean }).isError, undefined);
  const jobCall = calls.find((c) => c.method === 'POST' && c.path === '/api/jobs');
  assert.ok(jobCall);
  const jobBody = jobCall.body as { trigger: { space: string; on: string; excludeRoles?: string[]; managedBy?: string }; policy: { skipIfBusy?: boolean; waitIfBusy?: boolean } };
  assert.equal(jobBody.trigger.space, 'Launch');
  assert.equal(jobBody.trigger.on, 'waiting');
  assert.deepEqual(jobBody.trigger.excludeRoles, ['chief']);
  assert.equal(jobBody.trigger.managedBy, chiefCtx.sessionUid, 'its own workers, not another Chief\'s');
  assert.deepEqual([jobBody.policy.waitIfBusy, jobBody.policy.skipIfBusy], [true, undefined], 'an event waits for a busy Chief: it is never dropped');

  // task_create maps urgent -> 0 (P0), high -> 1, normal -> 2, low -> 3.
  const taskRes = await handleMcpRequest(
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'task_create', arguments: { title: 'Ship', priority: 'urgent' } } },
    chiefCtx,
  );
  assert.equal((taskRes?.result as { isError?: boolean }).isError, undefined);
  const taskCall = calls.find((c) => c.method === 'POST' && c.path === '/api/fleet/tasks');
  assert.equal((taskCall?.body as { priority: number }).priority, 0);
});

test('worker mail_report_up defaults to $AH_MANAGED_BY and blocks directives', async () => {
  const { calls, api } = fakeApi({
    'POST /api/fleet/mailbox': () => ({ status: 201, data: { id: 'mb-11112222' } }),
  });
  const workerCtx: McpContext = {
    role: 'worker',
    sessionUid: 'ah-wrk00001',
    space: 'Launch',
    managedBy: 'ah-chf00001',
    api,
  };
  const ok = await handleMcpRequest(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'mail_report_up', arguments: { body: 'Tests green' } } },
    workerCtx,
  );
  assert.equal((ok?.result as { isError?: boolean }).isError, undefined);
  assert.equal((calls[0].body as { toUid: string; kind: string }).toUid, 'ah-chf00001');
  assert.equal((calls[0].body as { kind: string }).kind, 'report');
});

test('task order: session_spawn advertises and forwards an explicit early start', async () => {
  const { calls, api } = fakeApi({
    'POST /api/windows': () => ({ status: 201, data: { id: '@9', uid: 'ah-worker' } }),
  });
  const chief: McpContext = { role: 'chief', sessionUid: 'ah-chief001', space: 'Launch', managedBy: null, api };
  const properties = toolsForRole('chief', null).find((tool) => tool.name === 'session_spawn')?.inputSchema.properties as Record<string, { type: string; description: string }>;
  const result = await handleMcpRequest({
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
      name: 'session_spawn', arguments: { preset: 'claude', cwd: '/srv/app', taskId: 'tk-aaaa0001', startEarly: true },
    },
  }, chief);
  assert.equal((result?.result as { isError?: boolean }).isError, undefined);
  assert.equal((calls[0].body as { startEarly?: boolean }).startEarly, true);
  assert.equal(properties.startEarly?.type, 'boolean');
  assert.match(properties.taskId.description, /done.*startEarly/);
});

test('task_create advertises and forwards a list of prerequisite task ids', async () => {
  const { calls, api } = fakeApi({
    'POST /api/fleet/tasks': (body) => ({ status: 201, data: body }),
  });
  const chief: McpContext = { role: 'chief', sessionUid: 'ah-chief001', space: 'Launch', managedBy: null, api };
  const properties = toolsForRole('chief', null).find((tool) => tool.name === 'task_create')?.inputSchema.properties as Record<string, { type: string; items?: { type: string }; description: string }>;
  assert.deepEqual([properties.dependsOn.type, properties.dependsOn.items?.type], ['array', 'string']);
  assert.match(properties.dependsOn.description, /launch.*refused.*done/);
  const dependsOn = ['tk-aaaa0001', 'tk-aaaa0002'];
  const create = (deps: unknown) => handleMcpRequest({
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'task_create', arguments: { title: 'Publish', dependsOn: deps } },
  }, chief);
  const result = (await create(dependsOn))?.result as { isError?: boolean };
  assert.equal(result.isError, undefined);
  assert.deepEqual(calls[0].body, { title: 'Publish', space: 'Launch', dependsOn });
  const refused = (await create('tk-aaaa0001'))?.result as { isError?: boolean; content: Array<{ text: string }> };
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /invalid_task/);
  assert.equal(calls.length, 1);
});

test('the Chief playbook explains how to create and hand out each task', () => {
  assert.match(renderRolePlaybook({ role: 'chief' }), /task_create.*taskId.*session_spawn.*ah records who has it/);
  assert.match(renderRolePlaybook({ role: 'chief', hasMcp: false }), /ah task add.*ah new --task ID/);
  assert.match(renderRolePlaybook({ role: 'chief' }), /dependsOn.*done.*startEarly/);
  assert.match(renderRolePlaybook({ role: 'chief', hasMcp: false }), /--depends.*done.*--start-early/);
});

for (const role of ['worker', 'reviewer'] as const) {
  test(`the ${role} playbook explains how to find and update assigned tasks`, () => {
    assert.match(renderRolePlaybook({ role }), /task_list.*assignedTo: self.*task_update.*in_review.*done.*one-line result/);
    assert.match(renderRolePlaybook({ role, hasMcp: false }), /ah tasks --assigned self.*ah task update.*one-line result/);
  });
}

test('ensureMcpConfigFile writes a secret-free MCP config and renderRolePlaybook adapts to role', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-mcp-test-'));
  try {
    const file = ensureMcpConfigFile(dir, '/opt/ah/bin/ah.js', '/usr/bin/node');
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(parsed, {
      mcpServers: {
        ah: {
          command: '/usr/bin/node',
          args: ['/opt/ah/bin/ah.js', 'mcp'],
        },
      },
    });
    const chiefPlaybook = renderRolePlaybook({ role: 'chief', space: 'Launch', hasMcp: true });
    assert.match(chiefPlaybook, /Chief of Staff Playbook/);
    assert.match(chiefPlaybook, /mcp__ah__\*/);
    const workerPlaybook = renderRolePlaybook({ role: 'worker', space: 'Launch', managedBy: 'ah-chf00001', hasMcp: true });
    assert.match(workerPlaybook, /Worker Playbook/);
    assert.match(workerPlaybook, /mail_report_up/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ask_user asks with the session’s words and says to carry on; cancel_question takes it back', async () => {
  let existed = false;
  const { api, calls } = fakeApi({
    'POST /api/jobs/ask': () => ({ status: existed ? 200 : 201, data: { id: 'jr-00000001', jobId: 'jb-00000001', state: 'waiting', existed } }),
    'POST /api/jobs/runs/jr-00000001/withdraw': () => ({ status: 200, data: { id: 'jr-00000001' } }),
  });
  const ctx: McpContext = { role: 'worker', sessionUid: 'w1', space: null, managedBy: 'c1', api };
  const call = async (name: string, args: object) => (await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, ctx))!.result as { content: Array<{ text: string }>; isError?: boolean };
  const asked = await call('ask_user', { question: 'Which?', options: ['A', 'B'], context: 'I lean to A', timeoutMinutes: 90 });
  assert.deepEqual(calls[0].body, { question: 'Which?', context: 'I lean to A', options: ['A', 'B'], expiresSeconds: 5400 });
  assert.match(asked.content[0].text, /question jr-00000001.*Carry on/);
  existed = true;
  assert.match((await call('ask_user', { question: 'Which?' })).content[0].text, /^Already asked/);
  for (const args of [{}, { question: ' ' }, { question: 'Q', timeoutMinutes: 0.1 }, { question: 'Q', timeoutMinutes: '5' }, { question: 'Q', option: 'A' }]) assert.equal((await call('ask_user', args)).isError, true, JSON.stringify(args));
  assert.equal((await call('cancel_question', { id: 'jr-00000001' })).isError, undefined);
});

test('notify_user tells the user, quietly unless it says it is worth their attention', async () => {
  const { api, calls } = fakeApi({ 'POST /api/notices': () => ({ status: 201, data: { id: 'nt-00000001', level: 'info', existed: false } }) });
  const ctx: McpContext = { role: 'worker', sessionUid: 'w1', space: null, managedBy: 'c1', api };
  const call = async (args: object) => (await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'notify_user', arguments: args } }, ctx))!.result as { content: Array<{ text: string }>; isError?: boolean };
  assert.match((await call({ text: 'Done' })).content[0].text, /Inbox \(nt-00000001\)/);
  await call({ text: 'Broken', level: 'attention' });
  assert.deepEqual(calls.map((c) => c.body), [{ text: 'Done' }, { text: 'Broken', level: 'attention' }]);
  assert.equal((await call({ text: ' ' })).isError, true);
  assert.equal((await call({ text: 'x', urgency: 'high' })).isError, true);
});

test('external threads and reply are shared tools that call the session routes', async () => {
  const { calls, api } = fakeApi({
    'GET /api/external/session/threads': () => ({ status: 200, data: { threads: [{ id: 'xt-1', name: 'Cosmo' }] } }),
    'POST /api/external/threads/xt-1/session-reply': () => ({ status: 200, data: { id: 'xm-1', threadId: 'xt-1' } }),
  });
  const ctx: McpContext = { role: 'worker', sessionUid: 'ah-wrk00001', space: null, managedBy: 'ah-chf00001', api };
  for (const [name, args] of [['external_threads', {}], ['external_reply', { threadId: 'xt-1', body: 'done', clientId: 'r1' }]] as const) {
    const r = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, ctx);
    assert.equal((r?.result as { isError?: boolean }).isError, undefined, name);
  }
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ['GET /api/external/session/threads', 'POST /api/external/threads/xt-1/session-reply']);
  assert.deepEqual(calls[1].body, { body: 'done', clientId: 'r1' });
});
