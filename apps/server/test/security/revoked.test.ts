// What was let in earlier ends when its access does: a machine's token taken back, or a browser's
// sign-in, closes at once what it has open, here and on a machine linked through here.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import WebSocket from 'ws';
import { asOwner, cleanup, http, signIn, startAh, until, type Ah } from '../helpers.ts';

let peer: Ah;
let hub: Ah;
let windowId: string;
let uid: string;

before(async () => {
  peer = await startAh();
  hub = await startAh({ peers: [{ name: 'studio', url: `http://127.0.0.1:${peer.port}`, token: await issue('hub') }] });
  const made = await http(peer, 'POST', '/api/windows', { token: peer.localToken(), body: { preset: 'shell', cwd: `${peer.dir}/files`, label: 'on-the-peer' } });
  assert.equal(made.status, 201, made.body);
  ({ id: windowId, uid } = made.json());
  await until(async () => (await http(hub, 'GET', '/api/state', { token: hub.localToken() })).json().hosts.find((h: any) => h.name === 'studio')?.online, 10_000, 'the peer');
});
after(async () => {
  await cleanup(hub);
  await cleanup(peer);
});

const issue = async (name: string): Promise<string> => (await http(peer, 'POST', '/api/auth/tokens', { ...(await asOwner(peer)), body: { name } })).json().token;
async function takeBack(name: string) {
  const { tokens } = (await http(peer, 'GET', '/api/auth/overview', await asOwner(peer))).json();
  const id = tokens.find((t: any) => t.name === name).id;
  assert.equal((await http(peer, 'DELETE', `/api/auth/tokens/${id}`, await asOwner(peer))).status, 200);
}
async function signOut(ah: Ah, label: string) {
  const { sessions } = (await http(ah, 'GET', '/api/auth/overview', await asOwner(ah))).json();
  await http(ah, 'DELETE', `/api/auth/sessions/${sessions.find((s: any) => s.label === label).id}`, await asOwner(ah));
}

type Open = { said: () => string; over: () => boolean; code: () => number; close: () => void };
const who = (ah: Ah, by: { token?: string; cookie?: string }) => ({ host: `localhost:${ah.port}`, ...(by.token ? { authorization: `Bearer ${by.token}` } : {}), ...(by.cookie ? { cookie: by.cookie } : {}) });

async function stream(ah: Ah, path: string, by: { token?: string; cookie?: string }): Promise<Open> {
  let said = '';
  let over = false;
  const req = request({ host: '127.0.0.1', port: ah.port, path, headers: who(ah, by), agent: false }, (res) => {
    assert.equal(res.statusCode, 200, path);
    res.on('data', (d) => (said += d));
    res.on('error', () => {});
    res.on('close', () => (over = true));
  });
  req.on('error', () => (over = true));
  req.end();
  await until(() => said.includes('event: '), 5000, `${path} says something`);
  return { said: () => said, over: () => over, code: () => 0, close: () => req.destroy() };
}
async function terminal(ah: Ah, path: string, by: { token?: string; cookie?: string }): Promise<Open> {
  const ws = new WebSocket(`ws://127.0.0.1:${ah.port}${path}?cols=80&rows=24`, { headers: who(ah, by), origin: `http://localhost:${ah.port}` });
  let said = '';
  let code = 0;
  ws.on('message', (d) => (said += d));
  ws.on('close', (c) => (code = c));
  ws.on('error', () => {});
  await until(() => said, 5000, `${path} shows its screen`);
  return { said: () => said, over: () => !!code, code: () => code, close: () => ws.terminate() };
}

/** Ended within a moment, and nothing more said, whatever happens there. */
async function ends(what: string, o: Open) {
  try {
    await until(o.over, 2000, `${what} over`);
  } finally {
    o.close();
  }
}

for (const [what, open] of [
  ['the state', (token: string) => stream(peer, '/api/events?delta=1', { token })],
  ['a conversation', (token: string) => stream(peer, `/api/sessions/${uid}/feed/stream`, { token })],
  ['a terminal', (token: string) => terminal(peer, `/ws/${encodeURIComponent(windowId)}`, { token })],
] as const) {
  test(`a token taken back ends at once what its machine has open: ${what}`, async () => {
    const [gone, kept] = await Promise.all([issue(`gone ${what}`), issue(`kept ${what}`)]);
    const [a, b] = await Promise.all([open(gone), open(kept)]);
    await takeBack(`gone ${what}`);
    try {
      await ends(what, a);
      if (what === 'a terminal') assert.equal(a.code(), 4401);
      assert.equal(b.over(), false, 'another machine’s goes on');
    } finally {
      b.close();
    }
  });
}

test('a browser signed out here stops reading the machines linked through here', async () => {
  const [gone, kept] = [await signIn(hub, 'gone browser'), await signIn(hub, 'kept browser')];
  const mine = await stream(hub, '/h/studio/api/events', { cookie: gone });
  const other = await stream(hub, '/h/studio/api/events', { cookie: kept });
  const screen = await terminal(hub, `/h/studio/ws/${encodeURIComponent(windowId)}`, { cookie: gone });
  await signOut(hub, 'gone browser');
  try {
    await ends('its terminal there', screen);
    assert.equal(screen.code(), 4401);
    await ends('the state there', mine);
    assert.equal(other.over(), false, 'another browser’s goes on');
  } finally {
    other.close();
  }
});

// Last: it takes back the token the hub itself uses.
test('a token taken back ends what browsers read through the machine that had it', async () => {
  const cookie = await signIn(hub, 'reader');
  const state = await stream(hub, '/h/studio/api/events', { cookie });
  const screen = await terminal(hub, `/h/studio/ws/${encodeURIComponent(windowId)}`, { cookie });
  await takeBack('hub');
  await ends('the state', state);
  await ends('the terminal', screen);
  assert.equal((await http(hub, 'GET', '/h/studio/api/state', { cookie })).status, 401);
});
