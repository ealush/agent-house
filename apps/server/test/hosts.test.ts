// Two real hosts, one House (docs/spec/20-one-house.md): see hosts-bed.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { cleanup, http, signIn, startAh, until, type Ah } from './helpers.ts';
import { executionHosts, hostNamed, joinCli, pairCode, relay, startHouse } from './hosts-bed.ts';

const token = (dir: string): string => JSON.parse(readFileSync(join(dir, 'state', 'ah', 'runner.json'), 'utf8')).token;

/** How a host's socket ends: the HTTP status it was refused with, or the close code. */
const dial = (ah: Ah, headers: Record<string, string>, hello?: unknown) =>
  new Promise<{ status?: number; code?: number; welcome?: any; ws: WebSocket }>((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${ah.port}/ws/host`, { headers });
    ws.on('error', () => {});
    ws.on('unexpected-response', (_q, res) => (resolve({ status: res.statusCode, ws }), ws.terminate()));
    ws.on('open', () => hello && ws.send(JSON.stringify(hello)));
    ws.on('message', (m) => resolve({ welcome: JSON.parse(m.toString()), ws }));
    ws.on('close', (code) => resolve({ code, ws }));
  });
const hello = (protocol = { min: 1, max: 1 }) => ({ t: 'hello', protocol, info: { name: 'x', os: 'linux', version: null, features: {}, agents: [], roots: [] } });

test('one House: a machine joins with a code, comes and goes, and is revoked', async () => {
  const house = await startHouse();
  try {
    const { hub, far, wire, farId } = house;
    // The credential is the far host's alone: its file is owner-only, the hub keeps a hash, no log says it.
    const secret = token(far.dir);
    assert.match(secret, /^ahr_/);
    assert.equal(statSync(join(far.dir, 'state', 'ah', 'runner.json')).mode & 0o777, 0o600);
    for (const ah of [hub, far]) assert.ok(!ah.log().includes(secret), 'in a log');
    assert.ok(!(await http(hub, 'GET', '/api/hosts')).body.includes(secret));

    const [self, joined] = await executionHosts(hub);
    assert.equal(self.kind, 'local');
    assert.deepEqual({ name: joined.name, kind: joined.kind, online: joined.online, draining: joined.draining, lastSeenAt: joined.lastSeenAt }, { name: 'far', kind: 'runner', online: true, draining: false, lastSeenAt: null });
    const full = (await http(hub, 'GET', '/api/hosts')).json().hosts[1];
    assert.ok(full.agents.some((a: any) => a.id === 'claude' && a.available), 'says which agents it has');
    assert.equal(full.roots.length, 1);

    // A host of another House is no hub, and doesn't look like one to other machines.
    assert.equal((await http(far, 'GET', '/api/hello')).json().joined, true);
    assert.equal((await http(far, 'POST', '/api/hosts/pair')).json().code, 'host_not_hub');

    // Its credential opens its socket and no route, with or without auth.
    assert.equal((await dial(hub, {})).status, 401);
    assert.equal((await dial(hub, { authorization: `Bearer ${secret.slice(0, -1)}x` })).status, 401);
    assert.equal((await dial(hub, { authorization: `Bearer ${secret}`, origin: `http://localhost:${hub.port}` })).status, 403);

    assert.ok((await http(hub, 'POST', `/api/hosts/${farId}/test`)).json().ok);
    // Managing hosts is the owner's: no session may, not even a Chief.
    // Nor one whose name can't be read: that isn't you either.
    for (const said of ['bad!id', '', 'abcd1234, abcd1234']) {
      for (const path of ['/api/hosts/pair', '/api/auth/signout-all']) {
        const r = await http(hub, 'POST', path, { body: {}, headers: { 'x-ah-session': said } });
        assert.deepEqual([r.status, r.json().code], [403, 'invalid_session_token'], `${path} ${JSON.stringify(said)}`);
      }
    }
    for (const [id, code] of [['nobody', 'host_not_found'], [self.id, 'host_is_hub']]) assert.equal((await http(hub, 'PATCH', `/api/hosts/${id}`, { body: {} })).json().code, code);
    for (const [method, path, body] of [['POST', '/api/hosts/pair', {}], ['PATCH', `/api/hosts/${farId}`, { draining: true }], ['DELETE', `/api/hosts/${farId}`, undefined]] as const) {
      assert.equal((await http(hub, method, path, { body, headers: { 'x-ah-session': 'abcd1234' } })).status, 403, path);
    }

    // Asleep: the connection looks open and nothing answers. It's away, not gone.
    wire.freeze();
    const away = await until(async () => { const h = await hostNamed(hub, 'far'); return h && !h.online && h; }, 10_000, 'the far host away');
    assert.ok(away.lastSeenAt > 0);
    const refused = await http(hub, 'POST', `/api/hosts/${farId}/test`);
    assert.deepEqual([refused.status, refused.json().code], [503, 'host_unavailable']);
    wire.mend();
    await until(async () => (await hostNamed(hub, 'far'))?.online, 10_000, 'the far host back');

    // The hub restarts: the same host comes back by itself, as itself.
    const restarted = await house.restartHub();
    await until(async () => (await hostNamed(restarted, 'far'))?.online, 10_000, 'the far host back after the hub restarted');
    assert.equal((await hostNamed(restarted, 'far')).id, farId);

    // A newer connection of the same host replaces the older one.
    const twin = await dial(restarted, { authorization: `Bearer ${secret}` }, hello());
    assert.equal(twin.welcome.t, 'welcome');
    const again = await dial(restarted, { authorization: `Bearer ${secret}` }, hello());
    assert.ok(again.welcome.generation > twin.welcome.generation);
    await until(() => twin.ws.readyState === WebSocket.CLOSED, 5000, 'the older connection closed');
    // No protocol in common: refused with a reason, not half-connected.
    wire.cut();
    again.ws.terminate();
    await until(async () => !(await hostNamed(restarted, 'far')).online, 10_000, 'away');
    assert.equal((await dial(restarted, { authorization: `Bearer ${secret}` }, hello({ min: 7, max: 9 }))).code, 4400);
    const listed = (await http(restarted, 'GET', '/api/hosts')).json().hosts[1];
    assert.ok(!listed.online && /7–9/.test(listed.problem), JSON.stringify(listed));
    wire.mend();
    await until(async () => (await hostNamed(restarted, 'far'))?.online, 10_000, 'the real one back after its twins');

    assert.equal((await http(restarted, 'PATCH', `/api/hosts/${farId}`, { body: { name: 'laptop', draining: true } })).json().name, 'laptop');
    await until(async () => (await hostNamed(restarted, 'laptop'))?.draining, 5000, 'its new name and draining, in the state');

    // Revoked: the live connection closes, the credential is dead, and it's honest about processes.
    await until(async () => (await hostNamed(restarted, 'laptop'))?.online, 10_000, 'online before it’s revoked');
    assert.deepEqual((await http(restarted, 'DELETE', `/api/hosts/${farId}`)).json(), { ok: true, processesStopped: false });
    assert.equal((await dial(restarted, { authorization: `Bearer ${secret}` }, hello())).status, 401);
    await until(() => /revoked/.test(house.far.log()), 5000, 'the far host told');
    await until(async () => !(await hostNamed(restarted, 'laptop')), 5000, 'gone from the list');
    assert.equal((await http(restarted, 'PATCH', `/api/hosts/${farId}`, { body: {} })).json().code, 'host_not_found');
  } finally {
    await house.close();
  }
});

test('joining: one use per code, no device code, never over an ah of its own', async () => {
  const hub = await startAh();
  const other = mkdtempSync(join(tmpdir(), 'ah-join-'));
  const wire = await relay(hub.port);
  try {
    const address = `http://127.0.0.1:${wire.port}`;
    const local = { token: hub.localToken() };
    // A House of one says nothing about hosts.
    assert.equal('executionHosts' in (await http(hub, 'GET', '/api/state', local)).json(), false);
    // With auth on, the far host's credential is no sign-in.
    const cookie = await signIn(hub);
    assert.equal((await http(hub, 'GET', '/api/hosts', { cookie })).status, 200);
    assert.equal((await http(hub, 'GET', '/api/hosts')).status, 401);

    const device = (await http(hub, 'POST', '/api/auth/code', local)).json().code;
    assert.ok(device);
    const wrong = await joinCli(other, [address, device, '--name', 'x', '--root', other]);
    assert.ok(!wrong.ok && /wrong or no longer valid/.test(wrong.out), wrong.out);

    const code = await pairCode(hub);
    const joined = await joinCli(other, [address, code, '--name', 'desk', '--root', other]);
    assert.ok(joined.ok, joined.out);
    assert.ok(!joined.out.includes(token(other)), 'the credential is never printed');
    const secret = token(other);
    assert.equal((await http(hub, 'GET', '/api/state', { token: secret, origin: null })).status, 401);
    const reused = await joinCli(mkdtempSync(join(other, 'again-')), [address, code, '--name', 'y', '--root', other]);
    assert.ok(!reused.ok, reused.out);

    // An independent ah keeps its state: it's refused, and nothing of it changes.
    const independent = await joinCli(hub.dir, [address, await pairCode(hub), '--name', 'z', '--root', other]);
    assert.ok(!independent.ok && /ah of its own/.test(independent.out), independent.out);
    // Plain http to anywhere but this machine isn't an address.
    const plain = await joinCli(mkdtempSync(join(other, 'plain-')), ['http://hub.example', 'AAAAA-BBBBB', '--root', other]);
    assert.ok(!plain.ok && /https/.test(plain.out), plain.out);
  } finally {
    await wire.close();
    await cleanup(hub);
    rmSync(other, { recursive: true, force: true });
  }
});
