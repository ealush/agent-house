// Exercise the real route inventory and the isolated agent entrance, without opening sockets.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { admitRequest, admitUpgrade } from '../../server/admission.ts';
import { apiRoutes, type ApiDeps } from '../../server/api/index.ts';
import { calledBy } from '../../server/http.ts';
import { match } from '../../server/api/router.ts';
import { sample } from '../sampleRoute.ts';
import { Readable } from 'node:stream';

const facts = { externalEnabled: true, rawTarget: '/api/agent/v1/me', method: 'GET', path: '/api/agent/v1/me', agent: true, cookie: false, origin: false, sameOrigin: false, native: false, csrfHeader: true, signedIn: false, self: 'box' };
test('agent credentials never open ordinary routes, public endpoints, peers or upgrades', () => {
  const { auth, routes } = apiRoutes({} as ApiDeps);
  for (const r of [...auth, ...routes]) {
    const path = sample(r);
    assert.ok(r.path.test(path));
    const admission = admitRequest({ ...facts, path, rawTarget: path, method: r.method });
    assert.equal(admission.kind, 'deny', path);
    assert.equal(admission.status, 403, path);
  }
  for (const path of ['/api/hello', '/h/box/api/agent/v1/me', '/h/other/api/agent/v1/me', '/api/agent/v1/me/', '/api/fleet/mailbox', '/api/jobs', '/']) {
    assert.equal(admitRequest({ ...facts, path }).kind, 'deny', path);
  }
  for (const path of ['/ws/@1', '/ws/live', '/ws/host']) {
    assert.equal(admitUpgrade({ ...facts, path, runner: true, sameOrigin: true, signedIn: true }).kind, 'reject');
  }
  for (const mixed of [{ cookie: true }, { origin: true }, { signedIn: true }, { mixed: true }]) {
    assert.equal(admitRequest({ ...facts, ...mixed }).status, 401);
  }
  assert.equal(admitRequest(facts).kind, 'agent');
  assert.equal(admitRequest({ ...facts, method: 'POST' }).kind, 'deny');
});

test('claimed senders off: every write in the route inventory refuses an unknown caller', () => {
  const { auth, routes } = apiRoutes({} as ApiDeps);
  // A CLI token's facts: signed in as a token, its own Origin, X-AH, nobody named.
  const unknown = { ...facts, agent: false, signedIn: true, origin: true, sameOrigin: true, unknownCaller: true, claimedSenders: false };
  let writes = 0;
  for (const r of [...auth, ...routes]) {
    if (r.method === 'GET') continue;
    const path = sample(r);
    const admission = admitRequest({ ...unknown, path, rawTarget: path, method: r.method });
    if (r.public) {
      assert.equal(admission.kind, 'api', `signing in stays open: ${r.method} ${path}`);
    } else {
      writes++;
      assert.deepEqual(admission, { kind: 'deny', status: 403, code: 'agent_unregistered',
        reason: 'outside senders must register and be approved before they can send' }, `${r.method} ${path}`);
    }
  }
  assert.ok(writes > 80, `walked the inventory, not a sample of it (${writes} writes)`);
  // The sub-routers api-routes.txt does not list, and a peer's writes through here.
  for (const [method, path] of [['POST', '/api/fleet/mailbox'], ['POST', '/api/fleet/tasks'], ['POST', '/api/jobs/ask'],
    ['PUT', '/api/notes/x'], ['POST', '/api/review/pulls/open'], ['POST', '/api/portable/conversations/x/continue'],
    ['POST', '/api/migrations'], ['POST', '/h/other/api/windows'], ['DELETE', '/h/other/api/sessions/x']] as const) {
    const admission = admitRequest({ ...unknown, path, rawTarget: path, method });
    assert.equal(admission.kind, 'deny', `${method} ${path}`);
    assert.equal(admission.kind === 'deny' && admission.code, 'agent_unregistered', `${method} ${path}`);
  }
  // Registration is how an unknown caller stops being one: still open to a token.
  const challenge = '/api/agent/v1/register/challenge';
  assert.equal(admitRequest({ ...unknown, path: challenge, rawTarget: challenge, method: 'POST', registrationToken: true, externalEnabled: true, origin: false, cookie: false, sameOrigin: false }).kind, 'registration');
  // And with claimed senders open, the same caller writes as before.
  assert.equal(admitRequest({ ...unknown, claimedSenders: true, path: '/api/windows', rawTarget: '/api/windows', method: 'POST' }).kind, 'api');
});

test('every management route refuses a token, session, preview, unnamed device or open host', async () => {
  const { routes } = apiRoutes({ external: { enabled: () => true } } as ApiDeps);
  const person = { kind: 'session', session: { via: 'passkey', label: 'Mac' } };
  const paths = [['GET','agents/x/thread'], ['POST','threads/x/reply'], ['GET', 'agents'], ['POST', 'codes'], ['POST', 'requests/x/approve'], ['POST', 'requests/x/deny'],
    ['PUT', 'agents/x/grants'], ...['pause','resume','revoke'].map(action => ['POST', 'agents/x/' + action])];
  for (const [method, path] of paths) {
    const hit = match(routes, method, '/api/external/' + path);
    assert.ok(hit, path);
    for (const caller of [{ kind: 'open' }, { kind: 'token', token: { id: 'local' } }, { kind: 'token', token: { id: 'api' } },
      { kind: 'session', session: { via: 'native-preview', label: 'preview' } }, { kind: 'session', session: { label: '' } }, person]) {
      const req = Object.assign(Readable.from([]), { headers: caller === person ? { 'x-ah-session': 'worker' } : {} });
      calledBy(req, caller as any);
      await assert.rejects(async () => hit.route.run({ req, caller, m: hit.m } as any), { status: 403 }, path);
    }
  }
});

test('registration uses only its exact paths, and the rollout switch keeps all new routes dark', () => {
  const challenge = '/api/agent/v1/register/challenge';
  const ask = { ...facts, path: challenge, rawTarget: challenge, agent: false, method: 'POST', code: true };
  assert.equal(admitRequest(ask).kind, 'registration');
  for (const change of [{ csrfHeader: false }, { code: false }, { session: true }, { origin: true }, { cookie: true }, { mixed: true }, { rawTarget: challenge + '?extra' }]) {
    assert.equal(admitRequest({ ...ask, ...change }).kind, 'deny');
  }
  for (const request of [facts, ask, { ...facts, agent: false, signedIn: true, path: '/api/external/agents' }]) {
    assert.equal(admitRequest({ ...request, externalEnabled: false }).status, 404);
  }
  assert.equal(admitRequest({ ...facts, rawTarget: '/api/agent/v1/register/xr-example/status', path: '/api/agent/v1/register/xr-example/status' }).kind, 'agent');
});

test('a partial or mixed agent credential cannot fall back to a browser, session or bearer', async () => {
  const { agentFacts } = await import('../../server/api/external.ts');
  for (const key of ['x-ah-agent', 'x-ah-time', 'x-ah-key', 'x-ah-signature', 'x-ah-request-id']) {
    for (const extra of ['authorization', 'x-ah-session', 'x-ah-session-token', 'x-ah-registration-code']) {
      const credentials = agentFacts({ headers: { [key]: 'incomplete', [extra]: '' } } as any);
      assert.equal(credentials.agent, true);
      assert.equal(admitRequest({ ...facts, ...credentials }).status, 401);
    }
  }
  for (const rawTarget of ['/api/agent/v1/%6de', '/api/agent/v1/me?', '/api/agent/v1/../v1/me']) {
    assert.equal(admitRequest({ ...facts, rawTarget }).kind, 'deny');
  }
});

test('only signed message POSTs with X-AH and canonical cursor reads enter the verifier', () => {
  const post = { ...facts, method: 'POST', rawTarget: '/api/agent/v1/messages', path: '/api/agent/v1/messages' };
  assert.equal(admitRequest(post).kind, 'agent');
  for (const change of [{csrfHeader: false}, {agent: false, signedIn: true}, {native: true, mixed: true}, {rawTarget: post.path + '?now=1'}]) {
    assert.equal(admitRequest({ ...post, ...change }).kind, 'deny');
  }
  const inbox = { ...facts, path: '/api/agent/v1/inbox' };
  assert.equal(admitRequest({ ...inbox, rawTarget: inbox.path + '?after=4&wait=25' }).kind, 'agent');
  assert.equal(admitRequest({ ...inbox, rawTarget: inbox.path + '?after=4&after=5' }).kind, 'deny');
});

test('a real key can request access, then reach its signed inbox through the separate handlers', async () => {
  const { generateKeyPairSync, randomUUID, sign } = await import('node:crypto');
  const { EventEmitter } = await import('node:events');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { mkdtempSync, readdirSync, readFileSync } = await import('node:fs');
  const { DatabaseSync } = await import('node:sqlite');
  const { getDb } = await import('../../server/db.ts');
  const { ExternalLedger } = await import('../../server/external/ledger.ts');
  const { ExternalRegistry } = await import('../../server/external/service.ts');
  const { agentBytes, registrationBytes } = await import('../../server/external/signing.ts');
  const { agentFacts, registerApi, agentApi } = await import('../../server/api/external.ts');
  const path = join(mkdtempSync(join(tmpdir(), 'ah-doors-')), 'ah.db');
  const schema = new DatabaseSync(path);
  const migrations = new URL('../../prisma/migrations/', import.meta.url);
  for (const name of readdirSync(migrations).filter(n => /^\d/.test(n)).sort())
    schema.exec(readFileSync(new URL(name + '/migration.sql', migrations), 'utf8'));
  schema.close();
  const ports = { db: getDb(path), enabled: () => true, now: () => 1800000000, host: () => 'home',
    sessions: () => [], spaces: async () => ['sp-one'],
    targets: async () => [{ uid: 's0', title: 'Test', agent: 'codex', spaceId: 'sp-one', canMessage: true }] };
  const external = new ExternalRegistry(ports);
  const ledger = new ExternalLedger(ports);
  const logs: string[] = [];
  const deps = { external, ledger, audit: (_req, event, data) => logs.push(JSON.stringify([event, data])) };
  const { routes, auth } = apiRoutes(deps as ApiDeps);
  const person = { kind: 'session', session: { via: 'passkey', label: 'Mac' } };
  const invoke = async (method: string, url: string, headers: Record<string,string>, body?: object, owner = false) => {
    const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { method, url, headers });
    const caller = owner ? person : null;
    calledBy(req, caller as any);
    const u = new URL(url, 'http://test');
    const admission = admitRequest({ ...facts, ...agentFacts(req as any), method, path: u.pathname, rawTarget: url,
      signedIn: owner, sameOrigin: owner, cookie: owner, origin: owner, csrfHeader: owner || headers['x-ah'] === '1' });
    let result;
    const res = Object.assign(new EventEmitter(), {
      writeHead: status => assert.ok(status >= 200 && status < 300),
      end: data => { result = JSON.parse(data); },
    });
    if (admission.kind === 'registration') await registerApi(req as any, res as any, null, deps);
    else if (admission.kind === 'agent') await agentApi(req as any, res as any, external, ledger);
    else {
      assert.equal(admission.kind, 'api');
      const hit = match(routes, method, u.pathname)!;
      await hit.route.run({ req, res, caller, url: u, m: hit.m } as any);
    }
    assert.ok(result);
    return result as any;
  };
  const owner = (method, suffix, body?) => invoke(method, '/api/external/' + suffix, {}, body, true);
  const { code } = await owner('POST', 'codes');
  const registration = { 'x-ah': '1', 'x-ah-registration-code': code };
  const { challenge, hostId } = await invoke('POST', '/api/agent/v1/register/challenge', registration);
  const keys = generateKeyPairSync('ed25519');
  const profile = { publicKey: keys.publicKey.export({ format: 'jwk' }).x!, name: 'Cosmo', type: 'muse', about: '', icon: '', spaceIds: ['sp-one'] };
  const signature = sign(null, registrationBytes(hostId, challenge, profile), keys.privateKey).toString('base64url');
  const ids = await invoke('POST', '/api/agent/v1/register', registration, { ...profile, signature, challenge });
  const headers = (method, path, body?) => {
    const f = { ...ids, method, path, requestId: randomUUID(), at: ports.now() };
    const sig = sign(null, agentBytes(hostId, f, Buffer.from(body ? JSON.stringify(body) : '')), keys.privateKey);
    return { 'x-ah': '1', 'x-ah-agent': ids.agentId, 'x-ah-key': ids.keyId, 'x-ah-time': String(f.at),
      'x-ah-request-id': f.requestId, 'x-ah-signature': sig.toString('base64url') };
  };
  const signed = (path, body?) => invoke(body ? 'POST' : 'GET', path, headers(body ? 'POST' : 'GET', path, body), body);
  await assert.rejects(signed('/api/agent/v1/me'), { status: 401 });
  await owner('POST', 'requests/' + ids.id + '/approve', { spaceIds: ['sp-one'] });
  assert.equal((await signed('/api/agent/v1/me')).name, 'Cosmo');
  for (const route of [...auth, ...routes]) {
    const target = sample(route);
    const h = headers(route.method, target);
    const result = admitRequest({ ...facts, ...agentFacts({ headers: h } as any), method: route.method, path: target, rawTarget: target });
    assert.equal(result.kind, 'deny', target);
  }
  const receipt = await signed('/api/agent/v1/messages', { to: 's0', body: 'private request' });
  assert.equal(receipt.state, 'queued');
  const thread = await owner('GET', 'agents/' + ids.agentId + '/thread?targetUid=s0');
  assert.equal(thread.messages[0].body, 'private request');
  await owner('POST', 'threads/' + receipt.threadId + '/reply', { body: 'private reply', clientId: 'r1' });
  const inbox = await signed('/api/agent/v1/inbox?after=0&wait=1');
  assert.equal(inbox.messages[0].body, 'private reply');
  assert.deepEqual((await signed('/api/agent/v1/inbox?after=' + inbox.after)).messages, []);
  for (const secret of [code, signature, 'private request', 'private reply']) assert.ok(!logs.join('').includes(secret));
});
