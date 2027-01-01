import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getDb } from '../db.ts';
import { ExternalRegistry } from './service.ts';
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
  const request = async (code?: string) => {
    const proof = await registry.challenge(code ? null : 'local', code);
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
  for (let i = 0; i < 5; i++) await submit(agent(registry, 'Robot ' + i));
  await assert.rejects(submit(agent(registry, 'Overflow')), { status: 429 });
  advance(86401);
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

test('status is signed by the requesting key, grants are never recycled and rekey requires the owner', async () => {
  const { db, registry } = fixture();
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
  await registry.change(ids.agentId, 'Mac', 'revoke');
  const b = agent(registry);
  const newer = await registry.request(await b.request(), 'local');
  assert.equal(newer.agentId, ids.agentId);
  await assert.rejects(registry.read(b.signed(newer), Buffer.alloc(0)), { status: 401 });
  await registry.decide(newer.id, 'Mac', []);
  await assert.rejects(registry.read(a.signed(ids), Buffer.alloc(0)), { status: 401 });
  assert.partialDeepStrictEqual(await registry.read(b.signed(newer), Buffer.alloc(0)), { name: 'Cosmo' });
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
});
