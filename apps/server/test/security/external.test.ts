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

test('every management route refuses a token, session, preview, unnamed device or open host', async () => {
  const { routes } = apiRoutes({ external: { enabled: () => true } } as ApiDeps);
  const person = { kind: 'session', session: { via: 'passkey', label: 'Mac' } };
  const paths = [['GET', 'agents'], ['POST', 'codes'], ['POST', 'requests/x/approve'], ['POST', 'requests/x/deny'],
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
