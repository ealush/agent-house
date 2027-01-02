import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getDb } from '../db.ts';
import { ExternalRegistry, claimedSendersOpen, CLAIMED_SENDERS_FLIP_AT, REQUEST_TTL } from './service.ts';
import { agentBytes, registrationBytes, verifies } from './signing.ts';

function fixture() {
  const path = join(mkdtempSync(join(tmpdir(), 'ah-external-')), 'test.db');
  const schema = new DatabaseSync(path);
  const migrations = new URL('../../prisma/migrations/', import.meta.url);
  for (const name of readdirSync(migrations).filter(n => /^\d/.test(n)).sort())
    schema.exec(readFileSync(new URL(name + '/migration.sql', migrations), 'utf8'));
  schema.close();
  const db = getDb(path);
  let now = 1800000000;
  const deps = { db, enabled: () => true, host: () => 'home', now: () => now,
    sessions: () => [['abcd1234', 'Helper'] as const],
    spaces: async () => ['sp-one', 'sp-two'],
    targets: async () => ['sp-one','sp-two',''].map((spaceId, i) => ({ uid: 's' + i, title: 'T', agent: 'codex', spaceId, canMessage: true })),
  };
  const registry = new ExternalRegistry(deps);
  return { db, deps, registry, advance: (n: number) => now += n };
}

function agent(registry: ExternalRegistry, name = 'Cosmo') {
  const pair = generateKeyPairSync('ed25519');
  const publicKey = pair.publicKey.export({ format: 'jwk' }).x!;
  const profile = { name, publicKey, type: 'muse', icon: '', about: 'private description', spaceIds: ['sp-one'] };
  const signature = (bytes: Buffer) => sign(null, bytes, pair.privateKey).toString('base64url');
  const request = async (code?: string, token = 'local') => {
    const proof = await registry.challenge(code ? null : token, code);
    return { ...profile, challenge: proof.challenge, signature: signature(registrationBytes(proof.hostId, proof.challenge, profile)) };
  };
  const signed = (ids: {agentId: string; keyId: string}, at = 1800000000, path = '/api/agent/v1/me') => {
    const fields = { ...ids, method: 'GET', path, at, requestId: randomUUID() };
    return { ...fields, signature: signature(agentBytes('home', fields, Buffer.alloc(0))) };
  };
  return { profile, request, signed, signature };
}

test('proof is one-use and grants nothing until a named device decides', async () => {
  const { registry, db, deps } = fixture();
  const a = agent(registry);
  await assert.rejects(registry.challenge(null), { status: 401 });
  const { code } = await registry.code('Mac');
  const proof = await a.request(code);
  await assert.rejects(registry.request({ ...proof, spaceIds: ['sp-two'] }, null, code), { status: 401 });
  const next = await a.request(code);
  const both = await Promise.allSettled([registry.request(next, null, code), registry.request(next, null, code)]);
  assert.equal(both.filter(x => x.status === 'fulfilled').length, 1);
  await assert.rejects(registry.challenge(null, code), { status: 401 });
  const ids = both.find(x => x.status === 'fulfilled')!.value;
  const read = (req: ReturnType<typeof a.signed>) => registry.read(req, Buffer.alloc(0));
  await assert.rejects(read(a.signed(ids)), { status: 401 });
  await assert.rejects(registry.decide(ids.id, 'Mac', ['bad']), { status: 400 });
  await registry.decide(ids.id, 'Mac', ['sp-one']);
  await assert.rejects(registry.decide(ids.id, 'Mac', []), { status: 409 });
  await assert.rejects(registry.allowClaim('Cоsmo'), { code: 'name_registered' });
  const req = a.signed(ids);
  assert.partialDeepStrictEqual(await read(req), { name: 'Cosmo' });
  await assert.rejects(read(req), { status: 401 });
  await assert.rejects(read({ ...a.signed(ids), path: '/api/agent/v1/targets' }), { status: 401 });
  await assert.rejects(read(a.signed(ids, 1800000301)), { code: 'agent_clock' });
  const targets = async () => {
    const response = await read(a.signed(ids, undefined, '/api/agent/v1/targets'));
    assert.ok('targets' in response && response.targets);
    return response.targets;
  };
  assert.deepEqual(await targets(), [{ uid: 's0', title: 'T', agent: 'codex', canMessage: true }]);
  await registry.forgetSpace('sp-one');
  assert.deepEqual(await targets(), []);
  await registry.grants(ids.agentId, 'Mac', ['']);
  assert.equal((await targets())[0].uid, 's2');
  await registry.change(ids.agentId, 'Mac', 'pause');
  await assert.rejects(read(a.signed(ids)), { status: 401 });
  await registry.change(ids.agentId, 'Mac', 'resume');
  assert.partialDeepStrictEqual(await read(a.signed(ids)), { name: 'Cosmo' });
  await registry.change(ids.agentId, 'Mac', 'revoke');
  const restarted = new ExternalRegistry(deps);
  await assert.rejects(restarted.read(a.signed(ids), Buffer.alloc(0)), { status: 401 });
  await assert.rejects(restarted.allowClaim('Cosmo'), { code: 'name_registered' });
  await assert.rejects(restarted.change(ids.agentId, 'Mac', 'resume'), { status: 409 });
  const log = JSON.stringify(await db.externalAudit.findMany());
  for (const value of [code, proof.signature, proof.publicKey, proof.about]) assert.ok(!log.includes(value));
});

test('denial, stale proofs, pending limit and session lookalikes', async () => {
  const { registry, advance } = fixture();
  const a = agent(registry);
  const submit = async (a: ReturnType<typeof agent>) => registry.request(await a.request(), 'local');
  const { id } = await submit(a);
  await registry.decide(id, 'Mac', null);
  await assert.rejects(submit(a), { status: 409 });
  await assert.rejects(submit(agent(registry, 'Hélper')), { status: 400 });
  const old = await a.request();
  advance(121);
  await assert.rejects(registry.request(old, 'local'), { status: 401 });
  // One token leaves at most two waiting; another source still gets in, until
  // five wait in all. A request lapses in hours, not a day.
  const from = async (name: string, token: string) => {
    const b = agent(registry, name);
    return registry.request(await b.request(undefined, token), token);
  };
  await from('Robot 0', 'local');
  await from('Robot 1', 'local');
  await assert.rejects(from('Robot 2', 'local'), { status: 429 });
  await from('Robot 2', 'api-one');
  await from('Robot 3', 'api-one');
  await from('Robot 4', 'api-two');
  await assert.rejects(from('Overflow', 'api-three'), { status: 429 });
  const listed = await registry.list();
  assert.equal(listed.pending.length, 5);
  assert.ok(!JSON.stringify(listed).includes('sourceKey'), 'which source asked never leaves the host');
  advance(REQUEST_TTL + 1);
  assert.equal((await registry.list()).pending.length, 0);
});

test('public Ed25519 vector covers exact raw bytes, host and path', () => {
  const v = JSON.parse(readFileSync(new URL('../../../../packages/protocol/external-agent.json', import.meta.url), 'utf8'));
  const bytes = (host = v.hostId, body = v.body) => agentBytes(host, v, Buffer.from(body));
  assert.equal(bytes().toString(), v.signedText);
  assert.ok(verifies(v.publicKey, v.signature, bytes()));
  assert.ok(!verifies(v.publicKey, v.signature, bytes('other')));
  assert.ok(!verifies(v.publicKey, v.signature, bytes(v.hostId, v.body + ' ')));
  assert.ok(!verifies(v.publicKey, v.signature + '=', bytes()));
});

test('status is signed by the requesting key, grants are never recycled and a revoked name rejoins as a new agent', async () => {
  const { db, registry, deps } = fixture();
  const a = agent(registry);
  const ids = await registry.request(await a.request(), 'local');
  const status = '/api/agent/v1/register/' + ids.id + '/status';
  const check = () => registry.read(a.signed(ids, undefined, status), Buffer.alloc(0));
  assert.deepEqual(await check(), { state: 'pending' });
  await assert.rejects(registry.read(agent(registry).signed(ids, undefined, status), Buffer.alloc(0)), { status: 401 });
  await registry.decide(ids.id, 'Mac', ['sp-one']);
  assert.deepEqual(await check(), { state: 'approved' });
  await registry.grants(ids.agentId, 'Mac', []);
  await registry.grants(ids.agentId, 'Mac', ['sp-one']);
  const grants = await db.externalGrant.findMany();
  assert.equal(grants.length, 2);
  assert.notEqual(grants[0].id, grants[1].id);
  assert.equal(grants.filter(g => g.revokedAt === null).length, 1);
  // Words and a reply stand in the old agent's thread before it is revoked.
  const { ExternalLedger } = await import('./ledger.ts');
  const ledger = new ExternalLedger(deps);
  const body = Buffer.from(JSON.stringify({ to: 's0', body: 'old words' }));
  const fields = { ...ids, method: 'POST', path: '/api/agent/v1/messages', at: deps.now(), requestId: randomUUID() };
  const sent = await registry.dispatch({ ...fields, signature: a.signature(agentBytes('home', fields, body)) }, body, ledger) as unknown as { threadId: string };
  await ledger.reply(sent.threadId, 'Mac', { body: 'old reply', clientId: 'old-reply' });
  await registry.change(ids.agentId, 'Mac', 'revoke');
  const b = agent(registry);
  const newer = await registry.request(await b.request(), 'local');
  assert.notEqual(newer.agentId, ids.agentId, 'a fresh id: the new key inherits no history');
  const pending = (await registry.list()).pending.find(r => r.id === newer.id);
  assert.equal(pending?.wasRevoked, true, 'the card can say this name was revoked');
  await assert.rejects(registry.read(b.signed(newer), Buffer.alloc(0)), { status: 401 });
  await registry.decide(newer.id, 'Mac', ['sp-one']);
  await assert.rejects(registry.read(a.signed(ids), Buffer.alloc(0)), { status: 401 });
  assert.partialDeepStrictEqual(await registry.read(b.signed(newer), Buffer.alloc(0)), { name: 'Cosmo' });
  const inbox = await registry.dispatch(b.signed(newer, undefined, '/api/agent/v1/inbox'), Buffer.alloc(0), ledger);
  assert.deepEqual(inbox, { messages: [], after: 0 }, 'the old reply is not the new agent’s');
  assert.deepEqual(await ledger.thread(newer.agentId, 's0', 100), []);
  assert.equal((await ledger.thread(ids.agentId, 's0', 100)).length, 2, 'the old thread stands, under the old id');
  const agents = (await registry.list()).agents.filter(x => x.name === 'Cosmo');
  assert.deepEqual(agents.map(x => x.state).sort(), ['active', 'revoked']);
});

test('in-flight grants cannot survive Space removal, and the read limit recovers', async () => {
  const { registry, advance, deps } = fixture();
  const a = agent(registry);
  const ids = await registry.request(await a.request(), 'local');
  await registry.decide(ids.id, 'Mac', ['sp-one']);
  let release!: (ids: string[]) => void;
  const paused = new Promise<string[]>(resolve => { release = resolve; });
  deps.spaces = () => paused;
  const grant = registry.grants(ids.agentId, 'Mac', ['sp-one']);
  await registry.forgetSpace('sp-one');
  release(['sp-one']);
  await assert.rejects(grant, { status: 409 });
  assert.deepEqual((await registry.list()).agents[0].spaceIds, []);
  const me = () => registry.read(a.signed(ids), Buffer.alloc(0));
  for (let i = 0; i < 20; i++) await me();
  await assert.rejects(me(), { status: 429 });
  advance(61);
  await me();
  deps.enabled = () => false;
  await assert.rejects(me(), { status: 401 });
  await assert.rejects(registry.code('Mac'), { status: 401 });
});

test('ledger retries have one receipt and a queued turn dies with its original grant', async () => {
  const { registry, db, deps } = fixture();
  const a = agent(registry);
  const ids = await registry.request(await a.request(), 'local');
  await registry.decide(ids.id, 'Mac', ['sp-one']);
  const { ExternalLedger } = await import('./ledger.ts');
  const ledger = new ExternalLedger(deps);
  const body = Buffer.from(JSON.stringify({ to: 's0', body: 'do not log me', intent: 'working' }));
  const fields = { ...ids, method: 'POST', path: '/api/agent/v1/messages', at: deps.now(), requestId: randomUUID() };
  const signed = (bytes: Buffer) => ({ ...fields, signature: a.signature(agentBytes('home', fields, bytes)) });
  const post = (bytes = body) => registry.dispatch(signed(bytes), bytes, ledger);
  const [one, two] = await Promise.all([post(), post()]);
  assert.deepEqual(one, two);
  assert.partialDeepStrictEqual(one, { state: 'queued' });
  assert.equal(await db.externalMessage.count(), 1);
  await assert.rejects(post(Buffer.from(JSON.stringify({ to: 's0', body: 'changed' }))), { status: 409 });
  const row = await db.externalMessage.findFirstOrThrow();
  assert.ok(row.grantId);
  assert.partialDeepStrictEqual(one, { id: row.id });
  assert.ok(!JSON.stringify(await db.externalAudit.findMany()).includes('do not log me'));
  await registry.grants(ids.agentId, 'Mac', []);
  await registry.grants(ids.agentId, 'Mac', ['sp-one']);
  assert.equal((await db.externalMessage.findFirstOrThrow()).state, 'refused');
  assert.deepEqual(await post(), one);
  fields.requestId = randomUUID();
  await post();
  await registry.change(ids.agentId, 'Mac', 'pause');
  await registry.change(ids.agentId, 'Mac', 'resume');
  assert.equal(await db.externalMessage.count({ where: { state: 'queued' } }), 0);
  fields.requestId = randomUUID();
  await assert.rejects(post(Buffer.from(JSON.stringify({ to: 's1', body: 'elsewhere' }))), { status: 403 });
});

test('a client ID stands for a week, and one agent queues and attempts only so much', async () => {
  const { registry, db, deps, advance } = fixture();
  const a = agent(registry);
  const ids = await registry.request(await a.request(), 'local');
  await registry.decide(ids.id, 'Mac', ['sp-one']);
  const { ExternalLedger, CLIENT_ID_WINDOW, QUEUED_PER_AGENT } = await import('./ledger.ts');
  const ledger = new ExternalLedger(deps);
  const post = (requestId: string, text: string) => {
    const bytes = Buffer.from(JSON.stringify({ to: 's0', body: text }));
    const fields = { ...ids, method: 'POST', path: '/api/agent/v1/messages', at: deps.now(), requestId };
    return registry.dispatch({ ...fields, signature: a.signature(agentBytes('home', fields, bytes)) }, bytes, ledger);
  };
  const first = await post('daily-report', 'monday') as unknown as { id: string };
  assert.deepEqual(await post('daily-report', 'monday'), first, 'a retry inside the window is the same message');
  await assert.rejects(post('daily-report', 'tuesday'), { status: 409 });
  advance(CLIENT_ID_WINDOW + 1);
  const again = await post('daily-report', 'tuesday') as unknown as { id: string };
  assert.notEqual(again.id, first.id, 'past the window the ID names a new message, not an old receipt');
  // Attempts count even when they only replay: sixty a minute, then wait.
  for (let i = 0; i < 59; i++) await post('daily-report', 'tuesday');
  await assert.rejects(post('daily-report', 'tuesday'), { status: 429 });
  advance(61);
  // The per-agent queue cap binds across targets, not only per target.
  const thread = await db.externalThread.findFirstOrThrow();
  await db.externalMessage.createMany({ data: Array.from({ length: QUEUED_PER_AGENT }, (_, i) => ({
    id: 'xm-seed-' + i, threadId: thread.id, agentId: ids.agentId, targetUid: 'elsewhere-' + i, direction: 'in', author: 'agent',
    body: 'seed', clientId: 'seed-' + i, bodyHash: 'x', state: 'queued', createdAt: deps.now(),
  })) });
  await assert.rejects(post(randomUUID(), 'one too many'), { status: 429 });
  // A session's reply ID stands the same seven days, then may name a new reply.
  const answered = await ledger.sessionReply(thread.id, 's0', { body: 'seen', clientId: 'daily-answer' });
  assert.deepEqual(await ledger.sessionReply(thread.id, 's0', { body: 'seen', clientId: 'daily-answer' }), answered);
  await assert.rejects(ledger.sessionReply(thread.id, 's0', { body: 'changed', clientId: 'daily-answer' }), { status: 409 });
  advance(CLIENT_ID_WINDOW + 1);
  const reanswered = await ledger.sessionReply(thread.id, 's0', { body: 'changed', clientId: 'daily-answer' });
  assert.notEqual(reanswered.id, answered.id);
});

test('a committed delivery claim is never pasted twice, and a reply reaches only its agent', async () => {
  const { registry, db, deps } = fixture();
  const a = agent(registry);
  const ids = await registry.request(await a.request(), 'local');
  await registry.decide(ids.id, 'Mac', ['sp-one']);
  const { ExternalLedger } = await import('./ledger.ts');
  const ledger = new ExternalLedger(deps);
  const body = Buffer.from(JSON.stringify({ to: 's0', body: 'yes' }));
  const fields = { ...ids, method: 'POST', path: '/api/agent/v1/messages', at: deps.now(), requestId: randomUUID() };
  await registry.dispatch({ ...fields, signature: a.signature(agentBytes('home', fields, body)) }, body, ledger);
  const row = await db.externalMessage.findFirstOrThrow();
  const mark = { adapter: 'claude', file: 'example', size: 10, seq: 0, at: Date.now() };
  assert.equal(await ledger.claim(row.id, 's0', 'sp-one', mark), true);
  const restart = new ExternalLedger(deps);
  assert.equal(await restart.claim(row.id, 's0', 'sp-one', mark), false);
  const receipt = () => registry.dispatch(a.signed(ids, undefined, '/api/agent/v1/messages/' + row.id), Buffer.alloc(0), restart);
  assert.partialDeepStrictEqual(await receipt(), { state: 'queued' });
  await restart.confirm(row.id);
  assert.partialDeepStrictEqual(await receipt(), { state: 'delivered' });
  const reply = { body: 'only for Cosmo', clientId: randomUUID() };
  const read = (after = 0, wait = 0) => registry.dispatch(a.signed(ids, undefined, '/api/agent/v1/inbox?after=' + after + '&wait=' + wait), Buffer.alloc(0), restart);
  const waiting = read(0, 2);
  await restart.reply(row.threadId, 'Mac', reply);
  await restart.reply(row.threadId, 'Mac', reply);
  const inbox = await waiting;
  assert.deepEqual(inbox, await read());
  assert.equal(await db.externalMessage.count({ where: { direction: 'out' } }), 1);
  assert.match(JSON.stringify(inbox), /only for Cosmo/);
  const other = agent(registry, 'Astro');
  const theirIds = await registry.request(await other.request(), 'local');
  await registry.decide(theirIds.id, 'Mac', ['sp-one']);
  await assert.rejects(registry.dispatch(other.signed(theirIds, undefined, '/api/agent/v1/messages/' + row.id), Buffer.alloc(0), restart), { status: 404 });
  const poll = read(999, 2);
  await registry.change(ids.agentId, 'Mac', 'pause');
  await assert.rejects(poll, { status: 401 });
});

test('outside delivery cannot answer a picker, a question, a permission prompt or an unreadable screen', async () => {
  const { deliverExternal } = await import('./delivery.ts');
  const mark = { file: 'test', adapter: 'claude', size: 10, seq: 1, at: Date.now() };
  let claims = 0, pastes = 0;
  const item = { id: 'xm-one', uid: 's0', spaceId: 'sp-one', text: 'yes', mark: null, authorized: async () => true, claim: async () => { claims++; return true; } };
  let block: string | null = null;
  const runtime = { alive: () => true, idle: () => true, blocked: async () => block !== null, mark: async () => mark,
    paste: async () => { pastes++; }, landed: async () => false };
  for (block of ['picker','question','permission','unread','unsure','covered']) {
    assert.equal(await deliverExternal(item, runtime), 'wait');
  }
  block = null;
  assert.equal(await deliverExternal(item, { ...runtime, alive: () => false }), 'refused');
  assert.equal(await deliverExternal(item, { ...runtime, idle: () => false }), 'wait');
  assert.equal(claims, 0);
  assert.equal(pastes, 0);
  let checks = 0;
  assert.equal(await deliverExternal(item, { ...runtime, blocked: async () => ++checks === 2 }), 'wait');
  assert.equal(pastes, 0);
  assert.equal(await deliverExternal(item, runtime), 'wait');
  assert.equal(pastes, 1);
  assert.equal(await deliverExternal({ ...item, mark }, runtime), 'wait');
  assert.equal(await deliverExternal({ ...item, mark }, { ...runtime, landed: async () => true }), 'confirmed');
  assert.equal(pastes, 1);
});

test('ledger enforces the per-target bound, refuses stopped targets and signs outside provenance', async () => {
  const { registry, db, deps } = fixture();
  const a = agent(registry);
  const ids = await registry.request(await a.request(), 'local');
  await registry.decide(ids.id, 'Mac', ['sp-one']);
  const { ExternalLedger } = await import('./ledger.ts');
  const { unwrapMessage } = await import('../envelope.ts');
  const ledger = new ExternalLedger(deps);
  const send = async (payload: object) => {
    const b = Buffer.from(JSON.stringify(payload));
    const fields = { ...ids, method: 'POST', path: '/api/agent/v1/messages', at: deps.now(), requestId: randomUUID() };
    return registry.dispatch({ ...fields, signature: a.signature(agentBytes('home', fields, b)) }, b, ledger);
  };
  const msg = { to: 's0', body: 'hello' };
  await assert.rejects(send({ ...msg, from: 'owner' }), { status: 400 });
  await assert.rejects(send({ ...msg, to: '*' }), { status: 400 });
  await assert.rejects(send({ ...msg, body: '🪐'.repeat(33000) }), { status: 400 });
  await assert.rejects(send({ ...msg, body: '\u001b' }), { status: 400 });
  for (let i = 0; i < 10; i++) await send(msg);
  await assert.rejects(send(msg), { status: 429 });
  let calls = 0;
  await ledger.drain(async item => {
    calls++;
    const { from } = unwrapMessage(item.text)!;
    assert.partialDeepStrictEqual(from, { kind: 'message', event: 'unknown', claims: 'Cosmo', external: ids.agentId, message: item.id });
    assert.equal(unwrapMessage(item.text.replace(ids.agentId, 'xa-imposter')), null);
    return 'wait';
  });
  assert.equal(calls, 1);
  deps.targets = async () => [];
  await ledger.drain(async () => assert.fail('a missing target never starts'));
  await assert.rejects(send(msg), { status: 403 });
  assert.equal(await db.externalMessage.count({ where: { state: 'refused' } }), 1);
});

test('pause between a claim and the final screen check cancels typing', async () => {
  const { registry, deps } = fixture();
  const a = agent(registry);
  const ids = await registry.request(await a.request(), 'local');
  await registry.decide(ids.id, 'Mac', ['sp-one']);
  const { ExternalLedger } = await import('./ledger.ts');
  const { deliverExternal } = await import('./delivery.ts');
  const ledger = new ExternalLedger(deps);
  const b = Buffer.from(JSON.stringify({ to: 's0', body: 'hello' }));
  const fields = { ...ids, method: 'POST', path: '/api/agent/v1/messages', at: deps.now(), requestId: randomUUID() };
  await registry.dispatch({ ...fields, signature: a.signature(agentBytes('home', fields, b)) }, b, ledger);
  let checks = 0;
  await ledger.drain(item => deliverExternal(item, {
    alive: () => true, idle: () => true, blocked: async () => {
      if (++checks === 3) await registry.change(ids.agentId, 'Mac', 'pause');
      return false;
    },
    mark: async () => ({ adapter: 'claude', file: 'example', size: 10, seq: 0, at: Date.now() }),
    paste: async () => assert.fail('pasted after pause'), landed: async () => false,
  }));
  assert.equal(checks, 3);
});

test('relaunch retains the conversation but never redirects a signed pending send to a new UID', async () => {
  const { registry, db, deps } = fixture();
  const a = agent(registry);
  const ids = await registry.request(await a.request(), 'local');
  await registry.decide(ids.id, 'Mac', ['sp-one']);
  const { ExternalLedger } = await import('./ledger.ts');
  const ledger = new ExternalLedger(deps);
  const b = Buffer.from(JSON.stringify({ to: 's0', body: 'for old window' }));
  const fields = { ...ids, method: 'POST', path: '/api/agent/v1/messages', at: deps.now(), requestId: randomUUID() };
  await registry.dispatch({ ...fields, signature: a.signature(agentBytes('home', fields, b)) }, b, ledger);
  await ledger.rekey('s0', 'replacement');
  const thread = await db.externalThread.findFirstOrThrow();
  assert.equal(thread.targetUid, 'replacement');
  const [message] = await ledger.thread(ids.agentId, 'replacement', 100);
  assert.equal(message.state, 'refused');
  assert.equal(message.targetUid, 's0');
  await ledger.reply(thread.id, 'Mac', { body: 'direct to agent', clientId: 'owner-message' });
  assert.equal((await ledger.thread(ids.agentId, 'replacement', 100)).length, 2);
});

test('registration vector pins the profile, purpose, host, challenge and ordered Space choices', () => {
  const v = JSON.parse(readFileSync(new URL('../../../../packages/protocol/external-agent.json', import.meta.url), 'utf8')).registration;
  const bytes = registrationBytes(v.hostId, v.challenge, v.profile);
  assert.equal(bytes.toString(), v.signedText);
  assert.ok(verifies(v.profile.publicKey, v.signature, bytes));
  assert.ok(!verifies(v.profile.publicKey, v.signature, registrationBytes(v.hostId, v.challenge, { ...v.profile, spaceIds: [] })));
});

test('legacy claimed senders can be switched off, and a request never shows its token', async () => {
  const { registry, deps } = fixture();
  const a = agent(registry, 'Carti');
  await registry.request(await a.request(), 'local');
  const listed = await registry.list();
  assert.equal(listed.pending[0].source, 'a local token');
  assert.deepEqual(listed.spaces, [{ id: 'sp-one', name: 'sp-one' }, { id: 'sp-two', name: 'sp-two' }]);
  assert.ok(listed.pending[0].permissions.length);
  const closed = new ExternalRegistry({ ...deps, claimedSenders: () => false });
  await assert.rejects(closed.allowClaim(), { code: 'agent_unregistered' });
  await assert.rejects(closed.allowClaim('Anyone'), { code: 'agent_unregistered' });
  assert.deepEqual((await closed.list()).claimed, { open: false, flipAt: null });
});

test('the claimed-sender default flips on its date, and either setting wins over it', () => {
  assert.equal(claimedSendersOpen(undefined, CLAIMED_SENDERS_FLIP_AT - 1), true);
  assert.equal(claimedSendersOpen(undefined, CLAIMED_SENDERS_FLIP_AT), false);
  assert.equal(claimedSendersOpen('0', CLAIMED_SENDERS_FLIP_AT - 1), false);
  assert.equal(claimedSendersOpen('1', CLAIMED_SENDERS_FLIP_AT), true);
});


test('All spaces (including future) is one grant: future Spaces, delivery, edit back, revoke', async () => {
  const { registry, db, deps } = fixture();
  const a = agent(registry);
  const ids = await registry.request(await a.request(), 'local');
  // A grant this wide is never taken from a shape nobody meant.
  await assert.rejects(registry.decide(ids.id, 'Mac', { spaceIds: ['*'], allSpaces: false }), { status: 400 });
  await assert.rejects(registry.decide(ids.id, 'Mac', { spaceIds: [], allSpaces: 'yes' }), { status: 400 });
  await assert.rejects(registry.decide(ids.id, 'Mac', { spaceIds: [], allSpaces: true, admin: true }), { status: 400 });
  await registry.decide(ids.id, 'Mac', { spaceIds: ['sp-one'], allSpaces: true });
  const listed = (await registry.list()).agents[0];
  assert.equal(listed.allSpaces, true);
  assert.deepEqual(listed.spaceIds, [], 'the sentinel never leaves as a Space id');
  assert.deepEqual((await db.externalGrant.findMany({ where: { revokedAt: null } })).map(g => g.spaceId), ['*']);
  const me = await registry.read(a.signed(ids), Buffer.alloc(0));
  assert.partialDeepStrictEqual(me, { spaceIds: [], allSpaces: true });
  // A Space made after the grant, and no Space at all, are both let in.
  deps.targets = async () => [
    { uid: 'future', title: 'F', agent: 'codex', spaceId: 'sp-made-later', canMessage: true },
    { uid: 'plain', title: 'P', agent: 'codex', spaceId: '', canMessage: true },
  ];
  const targets = await registry.read(a.signed(ids, undefined, '/api/agent/v1/targets'), Buffer.alloc(0));
  assert.deepEqual('targets' in targets && targets.targets?.map(t => t.uid), ['future', 'plain']);
  const { ExternalLedger } = await import('./ledger.ts');
  const ledger = new ExternalLedger(deps);
  const send = async (to: string) => {
    const body = Buffer.from(JSON.stringify({ to, body: 'hello ' + to }));
    const fields = { ...ids, method: 'POST', path: '/api/agent/v1/messages', at: deps.now(), requestId: randomUUID() };
    return registry.dispatch({ ...fields, signature: a.signature(agentBytes('home', fields, body)) }, body, ledger);
  };
  await send('future');
  let delivered = '';
  await ledger.drain(async item => {
    delivered = item.spaceId;
    assert.equal(await item.claim({ adapter: 'claude', file: 'x', size: 1, seq: 0, at: Date.now() }), true);
    return 'confirmed';
  });
  assert.equal(delivered, 'sp-made-later', 'delivery stands in the target’s own Space');
  // Removing one Space never ends the all/future grant.
  await registry.forgetSpace('sp-one');
  assert.equal((await registry.list()).agents[0].allSpaces, true);
  // Editing back to named Spaces takes every other Space back, queued words included.
  await send('plain');
  assert.deepEqual(await registry.grants(ids.agentId, 'Mac', { spaceIds: ['sp-two'], allSpaces: false }),
    { spaceIds: ['sp-two'], allSpaces: false });
  assert.equal(await db.externalMessage.count({ where: { state: 'queued' } }), 0);
  await assert.rejects(send('future'), { status: 403 });
  // And revoke ends the wildcard too, for good.
  await registry.grants(ids.agentId, 'Mac', { spaceIds: [], allSpaces: true });
  await registry.change(ids.agentId, 'Mac', 'revoke');
  assert.equal(await db.externalGrant.count({ where: { revokedAt: null } }), 0);
  await assert.rejects(registry.grants(ids.agentId, 'Mac', { spaceIds: [], allSpaces: true }), { status: 409 });
});
