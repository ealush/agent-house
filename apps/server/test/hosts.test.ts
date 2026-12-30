// Two real hosts, one House (docs/spec/20-one-house.md): see hosts-bed.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { asOwner, cleanup, http, signIn, startAh, until, type Ah } from './helpers.ts';
import { enrollPasskey, signInWith } from './passkey.ts';
import { agentToken, ahCli, executionHosts, hostNamed, joinCli, pairCode, relay, startHouse, started as startedOn, state, terminal, windowOf, QUICK_PING_MS } from './hosts-bed.ts';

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
  const house = await startHouse({ pingMs: QUICK_PING_MS });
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

test('Run on: a session on the other host is opened, typed in, messaged and ended from the hub', async () => {
  const house = await startHouse();
  try {
    const { hub, far, farId, project, farProject } = house;
    const launch = (body: Record<string, unknown>) => http(hub, 'POST', '/api/windows', { body });
    const there = { hostId: farId };

    // The two tmux servers count from the same number: one shell on each, the same @N.
    const here = (await launch({ preset: 'shell', cwd: project, label: 'here' })).json();
    const gone = await launch({ preset: 'shell', cwd: farProject, label: 'there', placement: there, requestId: 'shell-there-1' });
    assert.equal(gone.status, 201, gone.body);
    const shell = gone.json();
    const farWindow = (await state(far)).windows.find((w: any) => w.uid === shell.uid);
    assert.equal(farWindow.id, here.id, 'both hosts have this window number');
    assert.match(shell.id, /^@1\d{9}$/);
    assert.notEqual(shell.id, here.id);

    // One Inbox: both are in the hub's state, and only the far one says where it runs.
    const listed = await windowOf(hub, shell.uid);
    assert.deepEqual({ id: listed.id, title: listed.title, host: { name: listed.host.name, online: listed.host.online } }, { id: shell.id, title: 'there', host: { name: 'far', online: true } });
    assert.equal((await windowOf(hub, here.uid)).host, undefined);
    assert.deepEqual((await startedOn(far)).map((w: any) => w.uid), [shell.uid], 'nothing of the hub’s runs there');

    // Asked again with the same name: the same session, and one window.
    const again = await launch({ preset: 'shell', cwd: farProject, label: 'there', placement: there, requestId: 'shell-there-1' });
    assert.deepEqual(again.json(), shell);
    assert.equal((await launch({ preset: 'shell', cwd: farProject, label: 'another', placement: there, requestId: 'shell-there-1' })).json().code, 'request_reused');
    assert.equal((await startedOn(far)).length, 1);

    // Two terminals at once, each onto its own machine's window.
    const a = terminal(hub, here.id);
    const b = terminal(hub, shell.id);
    await until(() => a.out() && b.out(), 8000, 'both terminals drawn');
    a.type('echo mark-$((40+2))-hub\r');
    b.type('echo mark-$((40+2))-far\r');
    await until(() => a.out().includes('mark-42-hub') && b.out().includes('mark-42-far'), 8000, 'each ran its own line');
    assert.ok(!a.out().includes('-far') && !b.out().includes('-hub'));
    b.resize(123, 31);
    await until(() => far.tmux('display-message', '-p', '-t', farWindow.id, '#{window_width}').trim() === '123', 8000, 'the resize reached it');
    assert.notEqual(hub.tmux('display-message', '-p', '-t', here.id, '#{window_width}').trim(), '123', 'and only it');
    const screen = async (uid: string) => (await http(hub, 'GET', `/api/sessions/${uid}/capture`)).body;
    assert.ok((await screen(shell.uid)).includes('mark-42-far') && !(await screen(shell.uid)).includes('-hub'));
    assert.ok((await screen(here.uid)).includes('mark-42-hub'));
    assert.ok((await http(hub, 'GET', `/api/windows/${encodeURIComponent(shell.id)}/capture`)).body.includes('mark-42-far'), 'by its window too');

    // A number nobody has is nobody's, on every way in.
    assert.equal((await http(hub, 'GET', '/api/windows/@1999999999/capture')).status, 404);
    const stale = terminal(hub, '@1999999999');
    await until(() => stale.closed() !== null, 5000);
    assert.equal(stale.closed(), 4404);

    // An agent there: messages, its conversation, its stream, rename, order, end, resume.
    const started = await launch({ preset: 'claude', cwd: farProject, label: 'worker', placement: there });
    assert.equal(started.status, 201, started.body);
    const { uid } = started.json();
    const up = await until(async () => { const w = await windowOf(hub, uid); return w?.harnessId && w; }, 15_000, 'its agent up');
    assert.equal(up.agent, 'claude');
    const said = await http(hub, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'hello from the hub', id: 'msg-1' } });
    assert.equal(said.status, 200, said.body);
    assert.match(said.json().windowId, /^@1\d{9}$/);
    await http(hub, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'hello from the hub', id: 'msg-1' } });
    const feed = async () => (await http(hub, 'GET', `/api/sessions/${uid}/feed`)).body;
    await until(async () => (await feed()).includes('Got: hello from the hub'), 20_000, 'its answer, read through the hub');
    assert.equal((await feed()).split('Got: hello from the hub').length, 2, 'a message sent twice by name went in once');
    const whole = await http(hub, 'GET', `/api/portable/conversations/${uid}`);
    assert.ok(whole.status === 200 && whole.body.includes('Got: hello from the hub'), whole.body.slice(0, 300));
    const events = await new Promise<string>((resolve, reject) => {
      const ws = request({ host: '127.0.0.1', port: hub.port, path: `/api/sessions/${uid}/feed/stream`, headers: { host: `localhost:${hub.port}` } }, (res) => {
        let got = '';
        res.on('data', (d) => ((got += d), got.includes('hello from the hub') && (res.destroy(), resolve(got))));
        res.on('error', () => {});
        setTimeout(() => reject(new Error(`no stream: ${got.slice(0, 200)}`)), 8000).unref();
      });
      ws.on('error', reject);
      ws.end();
    });
    assert.match(events, /^(event|data|id|:)/m);

    assert.equal((await http(hub, 'PUT', `/api/sessions/${uid}/name`, { body: { name: 'renamed' } })).status, 200);
    await until(async () => (await windowOf(hub, uid))?.name === 'renamed', 8000, 'its new name');
    assert.equal((await http(hub, 'POST', `/api/sessions/${uid}/pin`, { body: { pinned: true } })).status, 200);
    await until(async () => (await windowOf(hub, uid))?.pinned, 5000, 'pinned, which the hub keeps');

    // What isn't there yet says so, and never runs here instead.
    for (const [method, path] of [['GET', 'anything'], ['POST', 'feed']] as const) {
      const r = await http(hub, method, `/api/sessions/${uid}/${path}`, { body: method === 'POST' ? {} : undefined });
      assert.deepEqual([r.status, r.json().code], [501, 'unsupported_on_host'], path);
    }

    assert.equal((await http(hub, 'POST', `/api/sessions/${uid}/terminate`)).status, 200);
    const past = await until(async () => (await state(hub)).history.find((h: any) => h.ref === uid), 10_000, 'in History');
    assert.equal(past.host.name, 'far');
    assert.equal((await state(hub)).windows.some((w: any) => w.uid === uid), false);
    const resumed = await http(hub, 'POST', `/api/sessions/${uid}/resume`);
    assert.equal(resumed.status, 201, resumed.body);
    assert.equal(resumed.json().uid, uid);
    assert.equal((await until(() => windowOf(hub, uid), 10_000, 'running again')).host.name, 'far');
    assert.equal((await startedOn(hub)).length, 1, 'nothing of it runs on the hub');
  } finally {
    await house.close();
  }
});

test('Run on: refused, never moved — unknown, draining, away, outside its folders, not supported', async () => {
  const house = await startHouse();
  try {
    const { hub, far, farId, farProject, wire } = house;
    const launch = (body: Record<string, unknown>) => http(hub, 'POST', '/api/windows', { body: { preset: 'shell', cwd: farProject, placement: { hostId: farId }, ...body } });
    const code = async (body: Record<string, unknown>) => { const r = await launch(body); return [r.status, r.json().code]; };
    const before = (await startedOn(hub)).length;
    assert.deepEqual(await code({ placement: { hostId: 'nobody' } }), [404, 'host_not_found']);
    assert.deepEqual(await code({ placement: { hostId: farId, region: 'x' } }), [400, 'placement_unsupported']);
    assert.deepEqual(await code({ requires: ['xcode'] }), [400, 'placement_unsupported']);
    assert.deepEqual(await code({ source: { commit: 'abc' } }), [400, 'placement_unsupported']);
    for (const cwd of ['/', '/tmp', `${farProject}/../../..`, '~']) assert.deepEqual(await code({ cwd }), [403, 'outside_roots'], cwd);
    assert.equal((await launch({ preset: 'nothing' })).status, 400);
    assert.equal((await launch({ space: 'No such Space' })).json().code, 'space_not_found');

    await http(hub, 'PATCH', `/api/hosts/${farId}`, { body: { draining: true } });
    assert.deepEqual(await code({ requestId: 'while-draining' }), [409, 'host_draining']);
    await http(hub, 'PATCH', `/api/hosts/${farId}`, { body: { draining: false } });

    wire.cut();
    await until(async () => !(await hostNamed(hub, 'far')).online, 10_000, 'away');
    assert.deepEqual(await code({ requestId: 'while-draining' }), [503, 'host_unavailable']);
    assert.equal((await startedOn(hub)).length, before, 'nothing started on the hub instead');
    assert.equal((await startedOn(far)).length, 0);
    wire.mend();
    await until(async () => (await hostNamed(hub, 'far')).online, 10_000, 'back');
    // A refusal that asked nobody isn't remembered: the same name works now.
    assert.equal((await launch({ requestId: 'while-draining' })).status, 201);
    assert.equal((await startedOn(far)).length, 1);
  } finally {
    await house.close();
  }
});

test('`ah new --on`, its answer lost, says how to ask again: one session, its first message said once', async () => {
  const house = await startHouse({ pingMs: QUICK_PING_MS });
  try {
    const { hub, far, farProject, wire } = house;
    wire.mute();
    // Its words are only right if the line it prints quotes them.
    const asked = ahCli(hub, ['new', 'shell', '--on', 'far', '--cwd', farProject, '--name', "it's lost", '--prompt', 'echo "said-$((40+2))"', '--json']);
    await until(async () => far.tmux('list-windows', '-a').trim().split('\n').length > 1, 10_000, 'started there');
    const lost = await asked;
    assert.equal(lost.code, 1, lost.out);
    const again = lost.err.match(/^ {2}(ah new .*--request-id [\w-]+)$/m)?.[1];
    assert.ok(again, lost.err);
    const away = await ahCli(hub, again);
    assert.deepEqual([away.code, away.err.includes(again)], [1, true], away.err);

    wire.mend();
    const there = await until(async () => { const r = await ahCli(hub, again); return r.code === 0 && JSON.parse(r.out); }, 20_000, 'what became of it');
    assert.equal((await ahCli(hub, again)).code, 0);
    assert.deepEqual((await startedOn(far)).map((w: any) => [w.uid, w.title]), [[there.uid, "it's lost"]]);
    const { id } = (await startedOn(far))[0];
    const screen = () => far.tmux('capture-pane', '-p', '-S', '-', '-t', id);
    await until(() => screen().includes('said-42'), 10_000, 'said');
    assert.equal(screen().match(/^said-42$/gm)?.length, 1, screen());
  } finally {
    await house.close();
  }
});

test('Run on: an answer lost, both ends restarted, the host asleep — one session, and no false end', async () => {
  const house = await startHouse({ pingMs: QUICK_PING_MS });
  try {
    const { farId, farProject, wire } = house;
    const body = { preset: 'shell', cwd: farProject, label: 'lost', placement: { hostId: farId }, requestId: 'lost-answer-1' };
    // The far host gets the question and starts it; its answer never comes.
    wire.mute();
    const asked = http(house.hub, 'POST', '/api/windows', { body });
    await until(async () => house.far.tmux('list-windows', '-a').trim().split('\n').length > 1, 10_000, 'started there');
    const lost = await asked;
    assert.deepEqual([lost.status, lost.json().code], [504, 'launch_uncertain']);
    wire.cut();
    await until(async () => !(await hostNamed(house.hub, 'far')).online, 10_000, 'away');
    assert.equal((await http(house.hub, 'POST', '/api/windows', { body })).json().code, 'launch_uncertain', 'asked again while it’s away');
    const hub = await house.restartHub();
    assert.equal((await startedOn(hub)).length, 0, 'not started on the hub');
    wire.mend();
    await until(async () => (await hostNamed(hub, 'far')).online, 10_000, 'back');
    const settled = await until(async () => { const r = await http(hub, 'POST', '/api/windows', { body }); return r.status === 201 && r.json(); }, 10_000, 'settled');
    assert.equal((await startedOn(house.far)).length, 1);
    assert.equal((await startedOn(house.far))[0].uid, settled.uid);

    // Asleep: still listed, as last seen, and what needs it says why. Nothing is called ended.
    const t = terminal(hub, settled.id);
    await until(() => t.out(), 8000, 'its terminal');
    wire.freeze();
    const away = await until(async () => { const w = await windowOf(hub, settled.uid); return w && !w.host.online && w; }, 10_000, 'shown unavailable');
    assert.ok(away.host.lastSeenAt > 0);
    await until(() => t.closed() !== null, 5000, 'its terminal closed, not frozen');
    const refused = await http(hub, 'POST', `/api/sessions/${settled.uid}/send`, { body: { text: 'are you there' } });
    assert.deepEqual([refused.status, refused.json().code], [503, 'host_unavailable']);
    const busy = terminal(hub, settled.id);
    await until(() => busy.closed() !== null, 5000);
    assert.equal(busy.closed(), 1013, 'try again later, not gone');
    assert.equal((await http(hub, 'POST', '/api/windows', { body: { preset: 'shell', cwd: house.project } })).status, 201, 'the hub goes on');

    // The hub restarts while it's asleep: still there, still unavailable.
    const hub2 = await house.restartHub();
    const kept = await windowOf(hub2, settled.uid);
    assert.deepEqual([kept?.id, kept?.host.online, kept?.title], [settled.id, false, 'lost']);
    wire.mend();
    await until(async () => (await windowOf(hub2, settled.uid))?.host.online, 10_000, 'awake');
    const back = terminal(hub2, settled.id);
    await until(() => back.out(), 8000, 'its terminal again, by the same number');

    // The far ah restarts: its tmux, and so the session, goes on.
    await house.restartFar();
    await until(async () => (await windowOf(hub2, settled.uid))?.host.online, 15_000, 'back after its ah restarted');
    assert.equal((await state(hub2)).history.some((h: any) => h.ref === settled.uid), false);

    // Ended on its own machine: now it's over, because that host says so.
    house.far.tmux('kill-window', '-t', (await startedOn(house.far))[0].id);
    await until(async () => (await state(hub2)).history.some((h: any) => h.ref === settled.uid), 10_000, 'in History');
  } finally {
    await house.close();
  }
});

test('Run on: supervision is the hub’s, and a session there can’t speak as itself here', async () => {
  const house = await startHouse();
  try {
    const { hub, farId, farProject, project } = house;
    const launch = async (body: Record<string, unknown>, headers: Record<string, string> = {}) => {
      const r = await http(hub, 'POST', '/api/windows', { body, headers });
      assert.equal(r.status, 201, r.body);
      return r.json().uid as string;
    };
    const chief = await launch({ preset: 'claude', cwd: project, label: 'chief', supervision: { role: 'chief' } });
    const other = await launch({ preset: 'claude', cwd: project, label: 'other', worktree: false });
    const as = async (uid: string) => {
      const secret = hub.tmux('list-panes', '-a', '-F', '#{window_id} #{pane_pid}').split('\n').map((l) => l.split(' ')).find(([id]) => id === windows.get(uid));
      return { 'x-ah-session': uid, 'x-ah-session-token': await agentToken(secret![1]) };
    };
    const windows = new Map<string, string>((await state(hub)).windows.map((w: any) => [w.uid, w.id]));
    const worker = await launch({ preset: 'claude', cwd: farProject, label: 'worker', placement: { hostId: farId }, supervision: { role: 'worker', managedBy: chief } }, await as(chief));
    const w = await until(async () => { const x = await windowOf(hub, worker); return x?.harnessId && x; }, 15_000, 'the worker up');
    assert.equal(w.supervision.managedBy, chief, 'the Chief supervises it');

    // Its Chief may message it, and it says who it's from; a stranger may not stop it.
    assert.equal((await http(hub, 'POST', `/api/sessions/${worker}/send`, { body: { text: 'report please' }, headers: await as(chief) })).status, 200);
    const feed = await until(async () => { const f = (await http(hub, 'GET', `/api/sessions/${worker}/feed`)).body; return f.includes('report please') && f; }, 20_000, 'the message there');
    assert.ok(feed.includes(chief), 'signed with who it’s from');
    assert.equal((await http(hub, 'POST', `/api/sessions/${worker}/terminate`, { headers: await as(other) })).json().code, 'not_managed_by_caller');
    assert.ok(await windowOf(hub, worker));

    // Nobody can act as the session elsewhere, or as one ah doesn't know.
    for (const uid of [worker, 'ffffffff']) {
      const r = await http(hub, 'POST', `/api/sessions/${worker}/interrupt`, { headers: { 'x-ah-session': uid } });
      assert.deepEqual([r.status, r.json().code], [403, 'invalid_session_token'], uid);
    }

    // Revoked: it can't be reached, and nothing claims it was stopped.
    await http(hub, 'DELETE', `/api/hosts/${farId}`);
    await until(async () => !(await windowOf(hub, worker)), 5000, 'no longer running, as far as anyone here knows');
    assert.equal((await http(hub, 'POST', `/api/sessions/${worker}/send`, { body: { text: 'x' } })).json().code, 'host_not_found');
    assert.equal((await startedOn(house.far)).length, 1, 'its process runs on there');

    // Let in again with a new code: the same machine, so the session still running there is back.
    await house.far.stop();
    const address = `http://127.0.0.1:${house.wire.port}`;
    // What this machine still lacks for agents there to work as they do on the hub, said once each and no longer once it's there.
    const bin = mkdtempSync(join(tmpdir(), 'ah-bin-'));
    const put = (name: string) => writeFileSync(join(bin, name), '#!/bin/sh\n', { mode: 0o755 });
    put('claude');
    const bare = await joinCli(house.far.dir, [address, await pairCode(hub), '--name', 'far', '--root', join(house.far.dir, 'files')], { PATH: bin });
    assert.match(bare.out, /No `ah` on your PATH[\s\S]*`ah hooks install`/);
    put('ah');
    assert.ok((await joinCli(house.far.dir, ['install'], { PATH: bin, command: 'hooks' })).ok);
    const again = await joinCli(house.far.dir, [address, await pairCode(hub), '--name', 'far', '--root', join(house.far.dir, 'files')], { PATH: bin });
    assert.doesNotMatch(again.out, /PATH|hooks/);
    assert.ok(again.ok, again.out);
    await house.restartFar();
    const returned = await until(async () => { const x = await windowOf(hub, worker); return x?.host.online && x; }, 15_000, 'the same session, after joining again');
    assert.deepEqual([returned.host.id, returned.supervision.managedBy], [farId, chief]);
    // Another machine can't say it's that one without what it had.
    const claimed = await http(hub, 'POST', '/api/auth/host/join', { body: { code: await pairCode(hub), name: 'other', os: 'linux', was: { hostId: farId, token: `ahr_${'x'.repeat(43)}` } } });
    assert.equal(claimed.status, 201, claimed.body);
    assert.notEqual(claimed.json().hostId, farId);
  } finally {
    await house.close();
  }
});

test('Run on: a prompt there is answered from the hub, and the guardrail reads that host’s screen', async () => {
  const picker = fileURLToPath(new URL('./fixtures/picker.js', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'ah-keys-'));
  const house = await startHouse({ agents: [{ id: 'asker', name: 'Asker', command: `exec ${process.execPath} ${picker} push ${dir}/keys.log`, match: '^node$', questions: 'claude', waitingPatterns: ['Do you want to proceed'], approveKeys: ['Enter'], denyKeys: ['Escape'] }] });
  try {
    const { hub, farId, farProject, project } = house;
    const typed = () => (existsSync(`${dir}/keys.log`) ? readFileSync(`${dir}/keys.log`, 'utf8').trim().split('\n').map((l) => JSON.parse(l.slice(4))).join('') : '');
    const chief = (await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd: project, supervision: { role: 'chief' } } })).json();
    const asker = await http(hub, 'POST', '/api/windows', { body: { preset: 'asker', cwd: farProject, placement: { hostId: farId }, supervision: { role: 'worker', managedBy: chief.uid } } });
    assert.equal(asker.status, 201, asker.body);
    const { uid } = asker.json();
    const w = await until(async () => { const x = await windowOf(hub, uid); return x?.status === 'waiting' && x.ask?.options?.length && x; }, 15_000, 'it asks');
    const pid = hub.tmux('display-message', '-p', '-t', chief.id, '#{pane_pid}').trim();
    const secret = await agentToken(pid);
    const asChief = { 'x-ah-session': chief.uid, 'x-ah-session-token': secret };
    // A forced push: its Chief may answer for it, but not this.
    const blocked = await http(hub, 'POST', `/api/sessions/${uid}/answer`, { body: { answer: 'approve' }, headers: asChief });
    assert.deepEqual([blocked.status, blocked.json().code], [403, 'guardrail_blocked'], blocked.body);
    assert.equal(typed(), '');
    // You may, once, and only the prompt you saw.
    assert.equal((await http(hub, 'POST', `/api/sessions/${uid}/answer`, { body: { answer: 'approve', prompt: 'another' } })).json().code, 'prompt_changed');
    assert.equal((await http(hub, 'POST', `/api/sessions/${uid}/send`, { body: { text: '2', prompt: 'another' } })).json().code, 'prompt_changed');
    assert.equal(typed(), '');
    assert.equal((await http(hub, 'POST', `/api/sessions/${uid}/choose`, { body: { key: '2' } })).status, 200);
    await until(() => typed() === '2', 5000, 'typed there');
    assert.equal((await http(hub, 'POST', `/api/sessions/${uid}/choose`, { body: { key: '2' } })).json().code, 'already_answered');
    assert.ok(w.askId);
  } finally {
    await house.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Run on: a request there seen in part takes your number for it, and none from a job', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-keys-'));
  const file = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
  // Its beginning is off the screen: what stands over its question is the end of a longer command.
  const rows = readFileSync(file('../server/fixtures/permission/claude-2.1.358-command-80x24.txt'), 'utf8').split('\n');
  writeFileSync(join(dir, 'cut.txt'), [' │ && echo done', ...rows.slice(rows.findIndex((l) => /Do you want to proceed/.test(l)) - 1)].join('\n'));
  const house = await startHouse({ agents: [{ id: 'asker', name: 'Asker', questions: 'claude', command: `exec ${process.execPath} ${file('./fixtures/drawn-dialog.js')} ${dir}/keys.log ${dir}/cut.txt`, match: '^node$', approveKeys: ['Enter'], denyKeys: ['Escape'], waitingPatterns: ['Do you want to proceed'] }] });
  try {
    const { hub, farId, farProject } = house;
    const typed = () => (existsSync(`${dir}/keys.log`) ? readFileSync(`${dir}/keys.log`, 'utf8') : '');
    const made = await http(hub, 'POST', '/api/windows', { body: { preset: 'asker', cwd: farProject, placement: { hostId: farId } } });
    assert.equal(made.status, 201, made.body);
    const { uid } = made.json();
    const w = await until(async () => { const x = await windowOf(hub, uid); return x?.status === 'waiting' && x.ask?.options?.length && x; }, 15_000, 'it asks');
    assert.equal(w.ask.cut, true, JSON.stringify(w.ask));
    const job = (await http(hub, 'POST', '/api/jobs', { body: { name: 'Goes on', action: { kind: 'send', target: uid, text: '1' }, trigger: { kind: 'manual' } } })).json();
    assert.equal((await http(hub, 'POST', `/api/jobs/${job.id}/run`, { body: {} })).status, 200);
    const ran = await until(async () => (await http(hub, 'GET', `/api/jobs/${job.id}`)).json().runs.find((r: any) => /succeeded|failed/.test(r.state)), 15_000, 'the job ran');
    assert.equal(ran.state, 'failed');
    assert.match(JSON.stringify(ran), /nobody looks when a job runs/);
    const say = (prompt: string) => http(hub, 'POST', `/api/sessions/${uid}/send`, { body: { text: '1', prompt } });
    assert.equal((await say('another')).json().code, 'prompt_changed');
    assert.equal(typed(), '', 'nothing typed there');
    const yes = await say(w.askId);
    assert.equal(yes.status, 200, yes.body);
    await until(() => typed() === 'KEY:"1"\n', 5000, 'your yes, to the one you saw');
  } finally {
    await house.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Run on: a machine’s first session and its last, and what’s kept of it while it’s away', async () => {
  const house = await startHouse({ farTmux: false });
  try {
    const { farId, farProject, wire } = house;
    const launch = async (label: string) => {
      const r = await http(house.hub, 'POST', '/api/windows', { body: { preset: 'shell', cwd: farProject, label, placement: { hostId: farId } } });
      assert.equal(r.status, 201, r.body);
      return r.json() as { id: string; uid: string };
    };
    // Its tmux server is started for this one: the number answered with is the one it keeps, and works at once.
    const first = await launch('first');
    assert.equal((await windowOf(house.hub, first.uid))?.id, first.id);
    const t = terminal(house.hub, first.id);
    await until(() => t.out() || t.closed() !== null, 8000, 'its terminal');
    assert.equal(t.closed(), null);
    // The last one ends, and its tmux server with it.
    assert.equal((await http(house.hub, 'POST', `/api/sessions/${first.uid}/terminate`)).status, 200);
    await until(async () => (await state(house.hub)).history.some((h: any) => h.ref === first.uid), 8000, 'over, with no tmux there to ask');
    assert.equal(await windowOf(house.hub, first.uid), undefined);

    // Started just before the machine goes away, and the hub restarts meanwhile: it isn't forgotten.
    const second = await launch('second');
    assert.notEqual(second.id, first.id);
    wire.cut();
    await until(async () => !(await hostNamed(house.hub, 'far')).online, 10_000, 'away');
    const hub = await house.restartHub();
    const kept = await windowOf(hub, second.uid);
    assert.deepEqual([kept?.id, kept?.host.online], [second.id, false]);
  } finally {
    await house.close();
  }
});

test('the House Briefing backfills a hand-started session after inventory and keeps it while its host is away', async () => {
  const house = await startHouse({ pingMs: QUICK_PING_MS });
  try {
    const { hub, far, farId, farProject } = house;
    const made = await http(far, 'POST', '/api/windows', { body: { preset: 'shell', cwd: farProject, label: 'Print run' } });
    assert.equal(made.status, 201, made.body);
    const { uid } = made.json();
    await until(async () => (await windowOf(hub, uid))?.host?.id === farId, 10_000, 'the session in the hub inventory');

    const at = Math.floor(Date.now() / 1000);
    const db = new DatabaseSync(join(far.dir, 'state', 'ah', 'ah.db'), { timeout: 5000 });
    try {
      const put = db.prepare('INSERT INTO Snapshot (uid, turn, "commit", createdAt, promptExcerpt, repoRoot, filesChanged, insertions, deletions) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
      put.run(uid, 1, 'first-capture', at, 'Set the type', farProject, 0, 0, 0);
      put.run(uid, 2, 'later-capture', at + 1, '', farProject, 2, 8, 1);
    } finally {
      db.close();
    }

    await house.restartFar();
    const read = async () => (await http(hub, 'GET', `/api/briefing?house=1&from=${at - 60}&to=${at + 60}`)).json();
    const ready = await until(async () => {
      const answer = await read();
      const session = answer.sessions.find((s: { uid: string }) => s.uid === uid);
      return session && answer.hosts.some((h: { id: string; status: string }) => h.id === farId && h.status === 'complete') && session;
    }, 10_000, 'Briefing backfill');
    assert.equal(ready.hostId, farId);
    assert.deepEqual(ready.turns.map((t: { promptExcerpt: string; changes: unknown }) => [t.promptExcerpt, t.changes]), [
      ['Set the type', { files: 2, insertions: 8, deletions: 1 }],
    ]);

    house.wire.cut();
    await until(async () => !(await hostNamed(hub, 'far')).online, 10_000, 'the joined host is away');
    const away = await read();
    assert.equal(away.hosts.find((h: { id: string }) => h.id === farId)?.status, 'offline');
    const kept = away.sessions.find((s: { uid: string }) => s.uid === uid);
    assert.deepEqual([kept.available, kept.turns], [false, ready.turns]);
  } finally {
    await house.close();
  }
});

test('the House Briefing: a turn on the joined machine shows at the hub as it happens, and goes when it is revoked', async () => {
  const house = await startHouse({ pingMs: QUICK_PING_MS });
  try {
    const { hub, farId, farProject } = house;
    const made = await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd: farProject, label: 'Print run', worktree: false, placement: { hostId: farId } } });
    assert.equal(made.status, 201, made.body);
    const { uid } = made.json();
    await until(async () => {
      const w = await windowOf(hub, uid);
      return w?.agent === 'claude' && ['idle', 'attention'].includes(w.status) && w;
    }, 15_000, 'the agent up on the joined machine');
    const connection = (await hostNamed(hub, 'far')).connection;
    const at = Math.floor(Date.now() / 1000);
    const read = async () => (await http(hub, 'GET', `/api/briefing?house=1&from=${at - 60}&to=${at + 3600}`)).json();
    const shown = async () => (await read()).sessions.find((s: { uid: string }) => s.uid === uid);

    // One real turn there, pushed as it is captured: no reconnect, the same
    // connection throughout, and its counts not known until the next turn.
    assert.equal((await http(hub, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'Set the type' } })).status, 200);
    const first = await until(async () => {
      const s = await shown();
      return s?.turns.some((t: { promptExcerpt: string }) => t.promptExcerpt === 'Set the type') && s;
    }, 15_000, 'the turn in the hub Briefing without a reconnect');
    assert.equal(first.hostId, farId);
    assert.equal(first.turns.find((t: { promptExcerpt: string }) => t.promptExcerpt === 'Set the type').changes, null);
    assert.deepEqual([(await hostNamed(hub, 'far')).online, (await hostNamed(hub, 'far')).connection], [true, connection]);

    // Work lands between turns; the next capture pushes the first turn's
    // counts with its own row.
    writeFileSync(join(farProject, 'README.md'), 'hi\nmore\n');
    writeFileSync(join(farProject, 'proof.txt'), 'proof\n');
    assert.equal((await http(hub, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'Check the proof' } })).status, 200);
    const counted = await until(async () => {
      const s = await shown();
      const turn = s?.turns.find((t: { promptExcerpt: string }) => t.promptExcerpt === 'Set the type');
      return turn?.changes && s;
    }, 30_000, "the first turn's counts after the next turn");
    assert.equal(counted.turns.find((t: { promptExcerpt: string }) => t.promptExcerpt === 'Set the type').changes.files, 2);
    assert.ok(counted.turns.some((t: { promptExcerpt: string }) => t.promptExcerpt === 'Check the proof'));

    // Revoked: its rows go with it.
    assert.equal((await http(hub, 'DELETE', `/api/hosts/${farId}`)).status, 200);
    await until(async () => !(await shown()), 10_000, 'gone from the Briefing when revoked');
    assert.ok(!(await read()).hosts.some((h: { id: string }) => h.id === farId));
  } finally {
    await house.close();
  }
});

test('Run on: what’s decided on the hub can’t be got around, there or here', async () => {
  const house = await startHouse();
  try {
    const { hub, farId, farProject, project } = house;
    await http(hub, 'POST', '/api/spaces', { body: { name: 'Alpha' } });
    const launch = async (body: Record<string, unknown>) => http(hub, 'POST', '/api/windows', { body: { cwd: farProject, placement: { hostId: farId }, ...body } });
    const worker = (await launch({ preset: 'claude', label: 'worker', space: 'Alpha' })).json().uid as string;
    const other = (await launch({ preset: 'claude', label: 'other', worktree: false })).json().uid as string;
    const up = await until(async () => { const w = await windowOf(hub, worker); return w?.harnessId && w; }, 15_000, 'the worker up');

    // The far ah doesn't know who supervises whom: what a session there asks is the hub's to answer, as for any.
    const there = (await state(house.far)).windows.find((w: any) => w.uid === worker);
    const pid = house.far.tmux('display-message', '-p', '-t', there.id, '#{pane_pid}').trim();
    const asWorker = { 'x-ah-session': worker, 'x-ah-session-token': await agentToken(pid) };
    for (const [path, body, refused] of [
      ['/api/auth/signout-all', {}, [501, 'unsupported_on_host']],
      [`/api/sessions/${other}/terminate`, {}, [403, 'not_managed_by_caller']],
      ['/api/windows', { preset: 'claude', cwd: '/tmp', trust: true }, [403, 'outside_roots']],
    ] as const) {
      const r = await http(house.far, 'POST', path, { body, headers: asWorker });
      assert.deepEqual([r.status, r.json().code], refused, path);
    }
    assert.equal((await startedOn(house.far)).length, 2);
    // Made a Chief there, it's woken by what happens in its Space; unmade, it isn't.
    const wakes = async () => (await http(hub, 'GET', '/api/jobs')).json().jobs.filter((j: any) => j.createdBy === `system:chief:${worker}` && ['scheduled', 'waiting'].includes(j.state)).length;
    assert.equal((await http(hub, 'PUT', `/api/sessions/${worker}/supervision`, { body: { role: 'chief' } })).status, 200);
    await until(async () => (await wakes()) === 2, 10_000, 'its wakes');
    assert.equal((await http(hub, 'PUT', `/api/sessions/${worker}/supervision`, { body: { role: 'worker' } })).status, 200);
    await until(async () => (await wakes()) === 0, 10_000, 'its wakes gone');
    // Nowhere in particular isn't here.
    const before = (await startedOn(hub)).length;
    assert.equal((await launch({ preset: 'shell', cwd: project, placement: { hostId: '' } })).status, 400);
    assert.equal((await startedOn(hub)).length, before);

    // It's in its Space as any other; its subagents' transcripts are there, not missing here.
    const brief = (await http(hub, 'GET', '/api/spaces/Alpha/brief')).json();
    assert.ok(brief.brief.includes(worker), brief.brief);
    const child = await http(hub, 'GET', `/api/sessions/claude:${up.harnessId}:a0123456789abcdef/feed`);
    assert.deepEqual([child.status, child.json().error], [404, 'no transcript'], 'asked there, where there is no such one');
  } finally {
    await house.close();
  }
});

test('Run on: signed out, let in again, let go — each ends what it should at once, and clients are told', async () => {
  const house = await startHouse({ auth: true });
  try {
    const { hub, farId, farProject } = house;
    const local = { token: hub.localToken() };
    const r = await http(hub, 'POST', '/api/windows', { ...local, body: { preset: 'claude', cwd: farProject, placement: { hostId: farId } } });
    assert.equal(r.status, 201, r.body);
    const { uid } = r.json();
    await until(async () => (await http(hub, 'GET', '/api/state', local)).json().windows.find((w: any) => w.uid === uid)?.harnessId, 15_000, 'its agent up');
    const reading = (path: string, headers: Record<string, string>) => {
      const s = { got: '', status: 0, over: false };
      const req = request({ host: '127.0.0.1', port: hub.port, path, headers: { host: `localhost:${hub.port}`, ...headers } }, (res) => {
        s.status = res.statusCode!;
        res.on('data', (d) => (s.got += d));
        res.on('error', () => {});
        res.on('close', () => (s.over = true));
      });
      req.on('error', () => (s.over = true));
      req.end();
      return s;
    };
    const cookie = await signIn(hub, 'lost phone');
    const feed = reading(`/api/sessions/${uid}/feed/stream`, { cookie });
    await until(() => feed.got, 8000, 'its conversation, read on the phone');
    assert.equal(feed.over, false);
    await http(hub, 'POST', '/api/auth/logout', { cookie });
    await until(() => feed.over, 5000, 'signed out, it reads no more');
    // Its passkey removed from another device: the same, for what it reads of a session on the other machine.
    const laptop = await enrollPasskey(hub, 'lost laptop');
    const theirs = reading(`/api/sessions/${uid}/feed/stream`, { cookie: await signInWith(hub, laptop.passkey, 'lost laptop') });
    await until(() => theirs.got, 8000, 'its conversation, read on the laptop');
    assert.equal(theirs.over, false);
    assert.equal((await http(hub, 'DELETE', `/api/auth/passkeys/${laptop.passkey.id}`, await asOwner(hub))).status, 200);
    await until(() => theirs.over, 5000, 'its passkey gone, it reads no more');

    const events = reading('/api/events', { authorization: `Bearer ${hub.localToken()}` });
    await until(() => events.got.includes('executionHosts'), 8000, 'the hosts, in the stream');
    // Joined again while its ah runs: that one holds a credential that's gone, so it isn't shown as working.
    const again = await joinCli(house.far.dir, [`http://127.0.0.1:${house.wire.port}`, await pairCode(hub), '--name', 'far', '--root', join(house.far.dir, 'files')]);
    assert.ok(again.ok, again.out);
    assert.equal((await hostNamed(hub, 'far')).online, false);
    await house.restartFar();
    await until(async () => (await hostNamed(hub, 'far')).online, 10_000, 'back with the new one');
    // Renamed and drained: so the very next answer says.
    await http(hub, 'PATCH', `/api/hosts/${farId}`, { ...local, body: { name: 'laptop', draining: true } });
    assert.equal((await hostNamed(hub, 'laptop'))?.draining, true);
    // The last of them gone: a client that stays connected hears it.
    await http(hub, 'DELETE', `/api/hosts/${farId}`, local);
    await until(() => events.got.includes('"executionHosts":null'), 5000, 'that there are none now');
    assert.ok(!(await executionHosts(hub)).length);
  } finally {
    await house.close();
  }
});
