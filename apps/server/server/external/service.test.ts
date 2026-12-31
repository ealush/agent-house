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
  return { profile, request, signed };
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
