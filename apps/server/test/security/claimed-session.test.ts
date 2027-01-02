// Live regression: a forged X-AH-Session must not clear the claimed-off gate on
// peer writes or terminal upgrades. Does not hand-set unknownCaller — the real
// hub computes it from headers and the session secret.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { asOwner, startAh, cleanup, http, until, type Ah } from '../helpers.ts';

let peer: Ah;
let hub: Ah;
let peerWindow: string;
let peerUid: string;
let hubUid: string;
let hubSecret: string;

before(async () => {
  delete process.env.AH_CLAIMED_SENDERS;
  peer = await startAh();
  const peerToken = (await http(peer, 'POST', '/api/auth/tokens', { ...(await asOwner(peer)), body: { name: 'hub' } })).json().token;
  const made = await http(peer, 'POST', '/api/windows', {
    token: peer.localToken(),
    body: { preset: 'shell', cwd: `${peer.dir}/files`, label: 'peer-shell' },
  });
  assert.equal(made.status, 201, made.body);
  peerWindow = made.json().id;
  peerUid = made.json().uid;

  // Open claimed senders long enough to mint a real hub session + secret, then
  // restart the same dir with AH_CLAIMED_SENDERS=0 (this layer has no owner
  // bootstrap carve-out yet; #1773 adds that).
  hub = await startAh({
    peers: [{ name: 'studio', url: `http://127.0.0.1:${peer.port}`, token: peerToken }],
  });
  const local = await http(hub, 'POST', '/api/windows', {
    token: hub.localToken(),
    body: { preset: 'shell', cwd: `${hub.dir}/files`, label: 'hub-shell' },
  });
  assert.equal(local.status, 201, local.body);
  hubUid = local.json().uid;
  const win = (await http(hub, 'GET', '/api/state', { token: hub.localToken() })).json().windows.find((w: { uid: string }) => w.uid === hubUid);
  const pid = hub.tmux('display-message', '-p', '-t', win.id, '#{pane_pid}').trim();
  const env = Object.fromEntries(
    (await import('node:fs')).readFileSync(`/proc/${pid}/environ`, 'utf8')
      .split('\0')
      .filter((e) => e.includes('='))
      .map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]),
  );
  hubSecret = env.AH_SESSION_TOKEN;
  assert.ok(hubSecret, 'hub session launch secret');

  process.env.AH_CLAIMED_SENDERS = '0';
  hub = await hub.restart();
  await until(
    async () => (await http(hub, 'GET', '/api/state', { token: hub.localToken() })).json().hosts.find((h: { name: string; online?: boolean }) => h.name === 'studio')?.online,
    15_000,
    'peer online after claimed-off restart',
  );
});

after(async () => {
  await cleanup(hub);
  await cleanup(peer);
  delete process.env.AH_CLAIMED_SENDERS;
});

const upgrade = (path: string, headers: Record<string, string>) =>
  new Promise<number>((resolve) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: hub.port,
        path,
        headers: {
          host: `localhost:${hub.port}`,
          origin: `http://localhost:${hub.port}`,
          authorization: `Bearer ${hub.localToken()}`,
          connection: 'Upgrade',
          upgrade: 'websocket',
          'sec-websocket-version': '13',
          'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
          ...headers,
        },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve(res.statusCode ?? 101);
    });
    req.on('error', () => resolve(0));
    req.end();
  });

test('claimed off: forged X-AH-Session cannot create a window on a live peer', async () => {
  const control = await http(hub, 'POST', '/h/studio/api/windows', {
    token: hub.localToken(),
    body: { preset: 'shell', cwd: `${peer.dir}/files`, label: 'no-header' },
  });
  assert.equal(control.status, 403, control.body);
  assert.equal(control.json().code, 'agent_unregistered');

  const forged = await http(hub, 'POST', '/h/studio/api/windows', {
    token: hub.localToken(),
    headers: { 'x-ah-session': 'deadbeef01' },
    body: { preset: 'shell', cwd: `${peer.dir}/files`, label: 'forged-bypass' },
  });
  assert.equal(forged.status, 403, forged.body);
  assert.equal(forged.json().code, 'agent_unregistered');

  const empty = await http(hub, 'POST', '/h/studio/api/windows', {
    token: hub.localToken(),
    headers: { 'x-ah-session': '' },
    body: { preset: 'shell', cwd: `${peer.dir}/files`, label: 'empty-header' },
  });
  assert.equal(empty.status, 403, empty.body);
  assert.equal(empty.json().code, 'agent_unregistered');
});

test('claimed off: a real hub session with its secret still writes locally', async () => {
  const ok = await http(hub, 'POST', `/api/sessions/${hubUid}/send`, {
    token: hub.localToken(),
    headers: { 'x-ah-session': hubUid, 'x-ah-session-token': hubSecret },
    body: { text: 'legit session words' },
  });
  assert.ok(ok.status < 300, ok.body);
});

test('claimed off: forged session cannot open local or peer terminals', async () => {
  assert.equal(await upgrade(`/ws/${encodeURIComponent(peerWindow)}`, { 'x-ah-session': 'deadbeef01' }), 403);
  assert.equal(await upgrade(`/h/studio/ws/${encodeURIComponent(peerWindow)}`, { 'x-ah-session': 'deadbeef01' }), 403);
  assert.equal(await upgrade(`/h/studio/ws/${encodeURIComponent(peerWindow)}`, { 'x-ah-session': '' }), 403);
  assert.equal(await upgrade(`/ws/@9`, { 'x-ah-session': 'deadbeef01' }), 403);
});
