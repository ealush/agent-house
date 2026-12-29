// What a session on another machine of the House can do is what one here can
// (docs/spec/20-one-house.md, HSE-9): two real hosts, asked through the hub alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fromLine } from '../web/sendTo.ts';
import { http, signIn, until, type Ah } from './helpers.ts';
import { transcriptFile } from './fake-agents.ts';
import { ahAs, hostNamed, identityOf, QUICK_PING_MS, startHouse, started, state, terminal, tool, windowOf } from './hosts-bed.ts';

type House = Awaited<ReturnType<typeof startHouse>>;

/** An agent on the far host, started from the hub, with its conversation. */
async function farAgent({ hub, farId, farProject }: House, preset = 'claude', body: Record<string, unknown> = {}) {
  const r = await http(hub, 'POST', '/api/windows', { body: { preset, cwd: farProject, placement: { hostId: farId }, worktree: false, ...body } });
  assert.equal(r.status, 201, r.body);
  const uid: string = r.json().uid;
  return { uid, up: await until(async () => { const w = await windowOf(hub, uid); return w?.harnessId && w.status !== 'busy' && w; }, 20_000, 'the agent up on the far host') };
}
const say = (hub: Ah, uid: string, text: string) => http(hub, 'POST', `/api/sessions/${uid}/send`, { body: { text } });
const feedHas = (hub: Ah, ref: string, text: string) => until(async () => (await http(hub, 'GET', `/api/sessions/${ref}/feed`)).body.includes(text), 20_000, `"${text}" in its conversation`);
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' }).trim();

test('rollback, branches, usage and subagents of a session there, as of one here', async () => {
  const house = await startHouse();
  try {
    const { hub, farProject, project } = house;
    const { uid } = await farAgent(house);
    const get = async (what: string) => { const r = await http(hub, 'GET', `/api/sessions/${uid}/${what}`); assert.equal(r.status, 200, `${what}: ${r.body}`); return r.json(); };

    await say(hub, uid, 'first');
    await feedHas(hub, uid, 'Got: first');
    const shot = await until(async () => (await get('snapshots')).snapshots[0], 10_000, 'the folder before its turn');
    writeFileSync(join(farProject, 'README.md'), 'changed by the agent\n');
    await until(async () => (await windowOf(hub, uid))?.status !== 'busy', 10_000, 'done');
    const back = await http(hub, 'POST', `/api/sessions/${uid}/snapshots/${shot.turn}/restore`, { body: {} });
    assert.equal(back.status, 200, back.body);
    assert.equal(readFileSync(join(farProject, 'README.md'), 'utf8'), 'hi\n', 'put back on its own machine');
    assert.equal((await http(hub, 'POST', `/api/sessions/${uid}/snapshots/toggle`, { body: { enabled: false } })).status, 200);
    assert.equal((await get('snapshots')).enabled, false);

    git(farProject, 'branch', 'other');
    const sw = await http(hub, 'POST', `/api/sessions/${uid}/branches`, { body: { branch: 'other' } });
    assert.deepEqual([sw.status, git(farProject, 'branch', '--show-current'), git(project, 'branch', '--show-current')], [200, 'other', 'main'], sw.body);

    assert.ok(Array.isArray((await get('usage')).models), 'what it used');
    assert.equal((await get('recovery')).recovery, null);

    // A subagent's transcript is beside its parent's, there. Codex names its own by themselves alone.
    const codex = await farAgent(house, 'codex');
    for (const parent of [uid, codex.uid]) {
      await say(hub, parent, 'SPAWN 1 200');
      const child = await until(async () => (await http(hub, 'GET', `/api/sessions/${parent}/subagents`)).json().nodes?.[0], 15_000, 'its subagent');
      const r = await http(hub, 'GET', `/api/sessions/${child.ref}/feed`);
      assert.ok(r.status === 200 && r.json().entries.length, `${child.ref}: ${r.body.slice(0, 300)}`);
    }
  } finally {
    await house.close();
  }
});

test('the shell beside a session there: opened, typed in, read, and there after the agent ends', async () => {
  const house = await startHouse();
  try {
    const { hub, far, farProject } = house;
    const { uid } = await farAgent(house);
    const at = `/api/sessions/${uid}/terminal`;
    assert.equal((await http(hub, 'GET', at)).json().terminal, null);
    const opened = await http(hub, 'POST', at, { body: { command: 'echo in-$((40+2))-$PWD' } });
    assert.equal(opened.status, 200, opened.body);
    const id: string = opened.json().terminal.id;
    assert.match(id, /^@1\d{9}$/, 'a number of the hub’s');
    await until(async () => (await http(hub, 'GET', `${at}/text`)).json().last?.output?.includes(`in-42-${farProject}`), 10_000, 'what it printed, there');
    const t = terminal(hub, id);
    await until(() => t.out().includes('in-42'), 10_000, 'its screen');
    t.type('echo typed-$((1+1))\r');
    await until(() => t.out().includes('typed-2'), 10_000, 'what was typed');
    await until(async () => (await windowOf(hub, uid))?.terminal?.id === id, 10_000, 'in the state, under the same number');
    assert.equal((await started(hub)).length, 0, 'nothing of it runs on the hub');

    // It outlives its agent, as here, and is closed from here.
    house.far.tmux('kill-window', '-t', (await windowOf(far, uid)).id);
    await until(async () => (await state(hub)).history.some((h: any) => h.ref === uid), 10_000, 'in History');
    const again = (await http(hub, 'GET', at)).json().terminal;
    const t2 = terminal(hub, again.id);
    await until(() => t2.out().includes('typed-2'), 10_000, 'opened after its agent ended');
    assert.equal((await http(hub, 'DELETE', at)).status, 200);
    await until(() => t2.closed() !== null, 10_000, 'closed for who was looking');
    assert.equal((await http(hub, 'GET', at)).json().terminal, null);
    assert.ok(!far.tmux('list-sessions', '-F', '#{session_name}').includes(uid), 'gone from its machine');
  } finally {
    await house.close();
  }
});

test('a side chat about a session there reads that machine’s repository', async () => {
  const asked: any[] = [];
  const provider = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const m = JSON.parse(body || '{}');
      asked.push(m);
      const first = asked.length === 1;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: first ? { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"only-there.txt"}' } }] } : { role: 'assistant', content: '{"content":"It says so.","followups":[]}' } }] }));
    });
  });
  await new Promise<void>((r) => provider.listen(0, '127.0.0.1', r));
  const house = await startHouse();
  try {
    const { hub, farProject } = house;
    writeFileSync(join(farProject, 'only-there.txt'), 'the far file\n');
    const { uid } = await farAgent(house);
    const sub = await http(hub, 'POST', '/api/subscriptions', { body: { name: 'Stand-in', baseUrl: `http://127.0.0.1:${(provider.address() as AddressInfo).port}`, model: 'm', apiKey: 'k' } });
    assert.equal(sub.status, 200, sub.body);
    const r = await http(hub, 'POST', `/api/sessions/${uid}/chat`, { body: { text: 'what is in it?' } });
    assert.equal(r.status, 200, r.body);
    assert.equal(r.json().message.text, 'It says so.');
    assert.ok(JSON.stringify(asked[0].messages).includes('only-there.txt'), 'told of the change there');
    assert.ok(asked[1].messages.some((m: any) => m.role === 'tool' && m.content.includes('the far file')), 'read there');
    assert.equal((await http(hub, 'GET', `/api/sessions/${uid}/chat`)).json().messages.length, 2);
    assert.equal((await http(hub, 'DELETE', `/api/sessions/${uid}/chat`)).status, 200);
    assert.equal((await http(hub, 'GET', `/api/sessions/${uid}/chat`)).json().messages.length, 0);
  } finally {
    await house.close();
    provider.close();
  }
});

test('a session of the hub named in a message to one there: that agent is told how to read it, and can', async () => {
  const house = await startHouse();
  try {
    const { hub, far, project } = house;
    const made = await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd: project, label: 'Plan the parser', worktree: false } });
    assert.equal(made.status, 201, made.body);
    const here: string = made.json().uid;
    await until(async () => { const w = await windowOf(hub, here); return w?.harnessId && w.status !== 'busy'; }, 20_000, 'the agent up on the hub');
    await say(hub, here, 'keep the queue');
    await feedHas(hub, here, 'Got: keep the queue');
    const { uid, up } = await farAgent(house);
    // As Send to… writes it (web/sendTo.ts), and a word that only looks like a session's name.
    const words = `${fromLine('Plan the parser', here)}\n\nSession summary:\nThe queue stays. See #not-one-of-mine.`;
    assert.equal((await say(hub, uid, words)).status, 200);
    const got = await until(async () => {
      const file = transcriptFile(far, up.harnessId);
      const said = file && readFileSync(file, 'utf8');
      return said && said.includes(`conversation ${here}]`) && said;
    }, 15_000, 'the hint reached the agent there');
    assert.ok(got.includes(`[ah: #${here} is a session here. Print its conversation with: `));
    assert.ok(!got.includes('[ah: #not-one-of-mine'), 'only sessions of the House');
    // Every list and bubble has your words alone.
    const { entries } = (await http(hub, 'GET', `/api/sessions/${uid}/feed`)).json();
    assert.equal(entries.filter((e: any) => e.role === 'user').at(-1).parts[0].text, words);
    // What the line says works on that machine.
    const read = await ahAs(far, uid, ['conversation', here]);
    assert.ok(read.ok && read.out.includes('keep the queue'), read.out + read.err);
  } finally {
    await house.close();
  }
});

test('a session there waits out its provider’s limit, and is seen and steered from the hub', async () => {
  const house = await startHouse({ config: { recovery: { auto: true, backoffSeconds: 1, jitterSeconds: 0, maxAttempts: 3 } } });
  try {
    const { hub } = house;
    const { uid } = await farAgent(house);
    await say(hub, uid, 'RATELIMIT 60');
    const rec = await until(async () => (await windowOf(hub, uid))?.recovery, 15_000, 'recovery in the state');
    assert.deepEqual([rec.reason, rec.state], ['rate_limit', 'scheduled']);
    const paused = await http(hub, 'POST', `/api/sessions/${uid}/recovery`, { body: { action: 'pause' } });
    assert.equal(paused.status, 200, paused.body);
    await until(async () => (await windowOf(hub, uid))?.recovery?.nextAttemptAt === null, 10_000, 'paused');
    assert.equal((await http(hub, 'POST', `/api/sessions/${uid}/recovery`, { body: { auto: false } })).json().auto, false);
  } finally {
    await house.close();
  }
});

test('fork, relaunch and going on in another agent happen on its machine, and each has its place in the House', async () => {
  const house = await startHouse();
  try {
    const { hub, farProject } = house;
    await http(hub, 'POST', '/api/spaces', { body: { name: 'Alpha' } });
    const chief = await farAgent(house, 'claude', { space: 'Alpha', supervision: { role: 'chief', space: 'Alpha' }, label: 'chief' });
    const { uid } = await farAgent(house, 'codex', { space: 'Alpha', label: 'worker' });
    const mine = async (u: string) => until(async () => { const w = await windowOf(hub, u); return w?.harnessId && w; }, 20_000, 'up');
    assert.equal((await windowOf(hub, uid)).supervision.managedBy, chief.uid);
    await say(hub, uid, 'The number is forty one');
    await feedHas(hub, uid, 'Got: The number is forty one');
    await until(async () => (await windowOf(hub, uid))?.status !== 'busy', 10_000, 'done');

    const info = await http(hub, 'GET', `/api/sessions/${uid}/fork-info`);
    assert.deepEqual([info.status, info.json().canFork], [200, true], info.body);
    const fork = await http(hub, 'POST', `/api/sessions/${uid}/fork`, { body: { name: 'a copy' } });
    assert.equal(fork.status, 201, fork.body);
    const copy = await mine(fork.json().uid);
    assert.equal(copy.id, fork.json().id, 'the answer names its window');
    assert.deepEqual([copy.host.name, copy.space, copy.supervision.managedBy, copy.fork.parentUid], ['far', 'Alpha', chief.uid, uid]);
    assert.ok(git(farProject, 'worktree', 'list').includes(fork.json().branch), 'its worktree is on that machine');
    await feedHas(hub, copy.uid, 'forty one');

    await http(hub, 'POST', `/api/sessions/${uid}/pin`, { body: { pinned: true } });
    const again = await http(hub, 'POST', `/api/sessions/${uid}/relaunch`, { body: { effort: 'high' } });
    assert.equal(again.status, 200, again.body);
    const back = await mine(again.json().uid);
    assert.deepEqual([back.id, back.pinned, back.space, back.supervision.managedBy, back.launchEffort], [again.json().id, true, 'Alpha', chief.uid, 'high']);
    assert.equal((await state(hub)).history.some((h: any) => h.ref === uid), false, 'one session, not itself and an ended one');
    await feedHas(hub, back.uid, 'forty one');

    // A Chief started again keeps its workers.
    // (Not while it's hearing that one of them is done.)
    const chief2 = await until(async () => (await http(hub, 'POST', `/api/sessions/${chief.uid}/relaunch`, { body: {} })).json().uid, 20_000, 'the Chief idle, and started again');
    await mine(chief2);
    assert.equal((await windowOf(hub, back.uid)).supervision.managedBy, chief2);

    const plan = await http(hub, 'POST', `/api/portable/conversations/${back.uid}/preview`, { body: { to: 'claude' } });
    assert.equal(plan.status, 200, plan.body);
    const on = await http(hub, 'POST', `/api/portable/conversations/${back.uid}/continue`, { body: { to: 'claude' } });
    assert.equal(on.status, 201, on.body);
    const op = on.json().operation;
    const child = await mine(op.childUid);
    assert.deepEqual([child.host.name, child.agent, child.space, child.supervision.managedBy], ['far', 'claude', 'Alpha', chief2]);
    await until(async () => (await http(hub, 'GET', `/api/portable/operations/${op.id}`)).json().state === 'linked', 20_000, 'handed over');
    assert.equal((await http(hub, 'GET', `/api/portable/conversations/${child.uid}/lineage`)).json().edges.length >= 1, true);

    assert.equal((await started(hub)).length, 0, 'nothing of it runs on the hub');
  } finally {
    await house.close();
  }
});

test('a session’s rights over one there hold for what it makes of it', async () => {
  const house = await startHouse();
  try {
    const { hub, farId, project } = house;
    const other = await http(hub, 'POST', '/api/windows', { body: { preset: 'shell', cwd: project } });
    const { uid } = await farAgent(house);
    const asOther = await identityOf(hub, other.json().uid);
    for (const path of [`/api/sessions/${uid}/fork`, `/api/sessions/${uid}/relaunch`, `/api/portable/conversations/${uid}/continue`, `/api/sessions/${uid}/terminal`, `/api/sessions/${uid}/recovery`, `/api/sessions/${uid}/snapshots/1/restore`]) {
      const r = await http(hub, 'POST', path, { body: { to: 'codex' }, headers: asOther });
      assert.equal(r.status, 403, `${path}: ${r.body}`);
    }
    assert.equal((await http(hub, 'GET', '/api/state')).json().windows.filter((w: any) => w.host?.id === farId && w.session !== '_harness').length, 1);
  } finally {
    await house.close();
  }
});

// Reported in review (2026-12-20): one fork asked for twice, its first answer lost, was two sessions.
test('a fork, or going on in another agent, whose answer is lost is asked about, and asked again is the same one', async () => {
  const house = await startHouse();
  try {
    const { hub, farProject } = house;
    const { uid } = await farAgent(house, 'codex');
    await say(hub, uid, 'The number is forty one');
    await feedHas(hub, uid, 'Got: The number is forty one');
    for (const [path, body, made] of [
      [`/api/sessions/${uid}/fork`, { name: 'a copy', requestId: 'one-fork-please' }, (b: any) => b.uid],
      [`/api/portable/conversations/${uid}/continue`, { to: 'claude', name: 'goes on', idempotencyKey: 'one-continuation' }, (b: any) => b.operation.childUid],
    ] as const) {
      const named = async () => (await state(hub)).windows.filter((w: any) => w.host && w.title === body.name);
      const ask = () => http(hub, 'POST', path, { body });
      // Its machine hears what it's asked, and what it says back never comes.
      house.wire.mute();
      const first = ask();
      await until(async () => (await state(house.far)).windows.some((w: any) => w.title === body.name), 20_000, 'made there');
      house.wire.cut();
      const lost = await first;
      assert.deepEqual([lost.status, lost.json().code], [504, 'launch_uncertain'], lost.body);
      house.wire.mend();
      const again = await until(async () => { const r = await ask(); return r.json().code !== 'launch_uncertain' && r.json().code !== 'host_unavailable' && r; }, 30_000, 'what became of it');
      assert.ok(again.status < 300, again.body);
      const w = await until(async () => (await named())[0], 20_000, 'here too');
      assert.equal(made(again.json()), w.uid);
      assert.equal(made((await ask()).json()), w.uid);
      assert.equal((await named()).length, 1);
    }
    assert.equal(git(farProject, 'worktree', 'list').split('\n').length, 2, 'one worktree, for one fork');
  } finally {
    await house.close();
  }
});

test('a session started again whose answer is lost, and which ended since, still takes the old one’s place', async () => {
  const house = await startHouse();
  try {
    const { hub, far } = house;
    const { uid } = await farAgent(house, 'codex');
    await say(hub, uid, 'hello');
    await feedHas(hub, uid, 'Got: hello');
    await http(hub, 'POST', `/api/sessions/${uid}/pin`, { body: { pinned: true } });
    const ask = () => http(hub, 'POST', `/api/sessions/${uid}/relaunch`, { body: { effort: 'high' } });
    // Past the moment a message just sent still holds it.
    const sent = Date.now();
    await until(async () => Date.now() - sent > 5500 && (await windowOf(hub, uid))?.status !== 'busy', 15_000, 'done');
    house.wire.mute();
    const first = ask();
    const next = await until(async () => (await started(far)).find((w: any) => w.uid !== uid && w.agent), 20_000, 'started again there');
    house.wire.cut();
    assert.equal((await first).json().code, 'launch_uncertain');
    far.tmux('kill-window', '-t', next.id);
    await until(async () => !(await started(far)).some((w: any) => w.uid === next.uid), 10_000, 'ended there');
    house.wire.mend();
    const past = await until(async () => (await state(hub)).history.find((h: any) => h.ref === next.uid), 20_000, 'in History');
    assert.equal(past.pinned, true, 'with what was the old one’s');
    assert.equal((await state(hub)).history.some((h: any) => h.ref === uid), false, 'and the old one is no more');
  } finally {
    await house.close();
  }
});

/** A request to a port of this machine, as a browser here sends it. */
// Every request ends one way or another, and says which one didn't: once on CI a test of these
// stopped for the rest of its 20 minutes with nothing said, waiting on a preview's answer.
const browse = (port: number, path: string) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const fail = (why: string) => (req.destroy(), reject(new Error(`the preview's answer to ${path}: ${why}`)));
    // How far it got: no head at all, or a body that stopped partway (and where).
    let got = 'no head';
    const timer = setTimeout(() => fail(`not whole in 20 s (${got})`), 20_000);
    const req = request({ host: '127.0.0.1', port, path, headers: { host: `localhost:${port}`, connection: 'keep-alive' } }, (res) => {
      let body = '';
      got = `${res.statusCode}, 0 of ${res.headers['content-length'] ?? '?'} bytes`;
      res.on('data', (d) => ((body += d), (got = `${res.statusCode}, ${body.length} of ${res.headers['content-length'] ?? '?'} bytes`)));
      res.on('error', (e) => (clearTimeout(timer), fail(`cut off (${e.message})`)));
      res.on('end', () => (clearTimeout(timer), resolve({ status: res.statusCode!, body })));
    });
    req.on('error', (e) => (clearTimeout(timer), reject(e)));
    req.end();
  });

const DEV = `node -e "const s=require('http').createServer((q,r)=>r.end(q.url==='/big'?'x'.repeat(3e6):'dev server there at '+q.headers.host));s.on('upgrade',(q,k)=>{k.write('HTTP/1.1 101 OK\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\n\\r\\n');k.on('data',d=>k.write('echo '+d))});s.listen(0,'127.0.0.1',function(){console.log('LISTENING='+this.address().port)})"`;

test('a preview ends when its session moves, and what’s open through it', async () => {
  const house = await startHouse();
  const here = createServer((_q, r) => r.end('on the hub'));
  here.on('upgrade', (_q, s) => s.on('error', () => {}).write('HTTP/1.1 101 OK\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'));
  await new Promise<void>((r) => here.listen(0, '127.0.0.1', r));
  try {
    const { hub, farId, farProject, project } = house;
    const { uid } = (await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd: project, worktree: false } })).json();
    await until(async () => (await windowOf(hub, uid))?.harnessId, 20_000, 'up');
    await say(hub, uid, 'Show me the page');
    const at = `/api/sessions/${uid}/preview`;
    // A port you typed: something else's, on this machine.
    const { port } = (await http(hub, 'PUT', at, { body: { target: (here.address() as AddressInfo).port } })).json().preview;
    assert.equal((await browse(port, '/')).body, 'on the hub');
    const socket = await new Promise<import('node:stream').Duplex>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path: '/hmr', headers: { host: `localhost:${port}`, connection: 'Upgrade', upgrade: 'websocket' } });
      req.on('upgrade', (_r, s) => resolve(s)).on('error', reject).end();
    });
    let ended = false;
    socket.on('error', () => {}).on('close', () => (ended = true)).resume();
    const out = await until(async () => {
      const r = await http(hub, 'POST', `/api/sessions/${uid}/move`, { body: { hostId: farId, cwd: farProject, acceptWarnings: true }, timeout: 60_000 } as any);
      return r.json().code !== 'session_busy' && r;
    }, 20_000, 'done with its turn');
    assert.equal(out.status, 200, out.body);
    await until(() => ended, 5000, 'what was open, ended');
    assert.equal((await http(hub, 'GET', at)).json().preview, null);
    await assert.rejects(browse(port, '/'), { code: 'ECONNREFUSED' });
  } finally {
    here.closeAllConnections();
    here.close();
    await house.close();
  }
});

test('a dev server of a session there is shown by the hub, and no other port of that machine is', { timeout: 120_000 }, async () => {
  const house = await startHouse();
  const secret = createServer((_q, r) => r.end('not yours'));
  await new Promise<void>((r) => secret.listen(0, '127.0.0.1', r));
  try {
    const { hub, far, farId, farProject } = house;
    const { uid } = (await http(hub, 'POST', '/api/windows', { body: { preset: 'shell', cwd: farProject, worktree: false, placement: { hostId: farId } } })).json();
    const w = await until(() => windowOf(far, uid), 10_000, 'the shell');
    await http(hub, 'POST', `/api/sessions/${uid}/send`, { body: { text: DEV } });
    const dev = Number(await until(async () => /LISTENING=(\d+)/.exec(far.tmux('capture-pane', '-p', '-t', w.id))?.[1], 10_000, 'the dev server up'));
    const at = `/api/sessions/${uid}/preview`;
    await until(async () => (await http(hub, 'GET', at)).json().ports?.includes(dev), 10_000, 'its port, found there');
    const on = await http(hub, 'PUT', at, { body: { target: dev } });
    assert.equal(on.status, 200, on.body);
    const { port } = on.json().preview;
    assert.deepEqual(await browse(port, '/'), { status: 200, body: `dev server there at localhost:${dev}` });
    assert.equal((await browse(port, '/big')).body.length, 3e6);
    assert.equal((await Promise.all(Array.from({ length: 40 }, () => browse(port, '/')))).filter((r) => r.status === 200).length, 40, 'a page of many files');

    // Live reload's socket goes through too.
    const echoed = await new Promise<string>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path: '/hmr', headers: { host: `localhost:${port}`, connection: 'Upgrade', upgrade: 'websocket' } });
      req.on('upgrade', (_r, s) => (s.on('data', (d) => (resolve(String(d)), s.destroy())), s.write('hello')));
      req.on('error', reject);
      req.end();
      setTimeout(() => reject(new Error('no echo')), 5000).unref();
    });
    assert.equal(echoed, 'echo hello');

    // Something else that listens there isn't the session's, and isn't reached.
    const other = (secret.address() as AddressInfo).port;
    await http(hub, 'PUT', at, { body: { target: other } });
    const no = await browse(port, '/');
    assert.ok(no.status === 502 && !no.body.includes('not yours'), no.body);

    // Nor what takes its port once it's gone, however short the time since it was seen there.
    await http(hub, 'PUT', at, { body: { target: dev } });
    assert.equal((await browse(port, '/')).status, 200);
    far.tmux('send-keys', '-t', w.id, 'C-c');
    const squatter = createServer((_q, r) => r.end('not yours'));
    await until(() => new Promise<boolean>((r) => squatter.once('error', () => r(false)).listen(dev, '127.0.0.1', () => r(true))), 5000, 'its port free');
    try {
      const gone = await browse(port, '/');
      assert.ok(gone.status === 502 && !gone.body.includes('not yours'), gone.body);
      // Its own, back on the same port at another address, with the other still there.
      await http(hub, 'POST', `/api/sessions/${uid}/send`, { body: { text: DEV.replace("listen(0,'127.0.0.1'", `listen(${dev},'::1'`) } });
      await until(async () => (await browse(port, '/')).status === 200, 10_000, 'it, back');
      assert.equal((await browse(port, '/')).body, `dev server there at localhost:${dev}`);
    } finally {
      squatter.closeAllConnections();
      squatter.close();
    }

    assert.equal((await http(hub, 'DELETE', at)).status, 200);
    assert.equal((await http(hub, 'GET', at)).json().preview, null);
  } finally {
    await house.close();
    secret.close();
  }
});

/** A request with raw bytes either way, as the file routes take them. */
const raw = (ah: Ah, method: string, path: string, { body, headers = {} }: { body?: Buffer; headers?: Record<string, string> } = {}) =>
  new Promise<{ status: number; headers: Record<string, string>; bytes: Buffer }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: ah.port, method, path, headers: { host: `localhost:${ah.port}`, origin: `http://localhost:${ah.port}`, 'x-ah': '1', ...(body ? { 'content-type': 'application/octet-stream', 'content-length': body.length } : {}), ...headers } }, (res) => {
      const got: Buffer[] = [];
      res.on('data', (d) => got.push(d));
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers as Record<string, string>, bytes: Buffer.concat(got) }));
    });
    req.on('error', reject);
    req.end(body);
  });

test('the files of another machine: listed, read, streamed in ranges and written there, within its own folders', async () => {
  const house = await startHouse();
  try {
    const { hub, farId, farProject, project } = house;
    const q = (o: Record<string, string>) => new URLSearchParams({ host: farId, ...o });
    const bytes = randomBytes(5_000_000);
    writeFileSync(join(farProject, 'clip.mp4'), bytes);
    writeFileSync(join(farProject, 'page.html'), '<script>alert(1)</script>');
    writeFileSync(join(farProject, 'café.txt'), 'there');

    const list = await http(hub, 'GET', `/api/fs/list?${q({ path: farProject })}`);
    assert.equal(list.status, 200, list.body);
    assert.ok(list.json().entries.some((e: any) => e.name === 'clip.mp4'));
    assert.equal((await http(hub, 'GET', `/api/fs/list?${new URLSearchParams({ path: farProject })}`)).status, 403, 'without it, this machine answers');

    const whole = await raw(hub, 'GET', `/api/fs/media?${q({ path: join(farProject, 'clip.mp4') })}`);
    assert.deepEqual([whole.status, whole.headers['content-type'], whole.headers['accept-ranges']], [200, 'video/mp4', 'bytes']);
    assert.ok(whole.bytes.equals(bytes), 'byte for byte');
    const part = await raw(hub, 'GET', `/api/fs/media?${q({ path: join(farProject, 'clip.mp4') })}`, { headers: { range: 'bytes=1000-1999' } });
    assert.deepEqual([part.status, part.headers['content-range']], [206, `bytes 1000-1999/${bytes.length}`]);
    assert.ok(part.bytes.equals(bytes.subarray(1000, 2000)));

    const page = await raw(hub, 'GET', `/api/fs/file?${q({ path: join(farProject, 'page.html') })}`);
    assert.match(page.headers['content-type'], /^text\/plain/, 'never a page on this origin');
    assert.equal(page.headers['x-content-type-options'], 'nosniff');
    assert.match(page.headers['content-security-policy'] ?? '', /sandbox/);
    const named = await raw(hub, 'GET', `/api/fs/file?${q({ path: join(farProject, 'café.txt'), download: '1' })}`);
    assert.match(named.headers['content-disposition'], /caf%C3%A9\.txt/);
    assert.equal(String(named.bytes), 'there');

    for (const path of ['/etc/passwd', join(farProject, '..', '..', 'config', 'ah', 'config.json'), '/etc/hosts']) {
      const r = await raw(hub, 'GET', `/api/fs/file?${q({ path })}`);
      assert.equal(r.status, 403, `${path}: ${r.bytes}`);
    }

    assert.ok((await http(hub, 'POST', `/api/fs/mkdir?host=${farId}`, { body: { path: join(farProject, 'made') } })).status < 300);
    assert.ok(statSync(join(farProject, 'made')).isDirectory());
    const up = await raw(hub, 'POST', `/api/fs/upload?${q({ dir: join(farProject, 'made'), name: 'big.bin' })}`, { body: bytes });
    assert.ok(up.status < 300, String(up.bytes));
    assert.ok(readFileSync(join(farProject, 'made', 'big.bin')).equals(bytes), 'written there whole');
    assert.equal(existsSync(join(project, 'made')), false, 'and nothing here');

    const attached = await raw(hub, 'POST', `/api/upload?${q({ name: 'shot.png' })}`, { body: bytes });
    const { path } = JSON.parse(String(attached.bytes)) as { path: string };
    assert.ok(path.startsWith(dirname(dirname(farProject))), `${path} is on that machine`);
    assert.ok(readFileSync(path).equals(bytes));
  } finally {
    await house.close();
  }
});

test('another machine’s files: not for a session, not while it’s away, and never this machine’s instead', async () => {
  const house = await startHouse();
  try {
    const { hub, farId, farProject, project, wire } = house;
    const mine = await http(hub, 'POST', '/api/windows', { body: { preset: 'shell', cwd: project } });
    const as = await identityOf(hub, mine.json().uid);
    const list = `/api/fs/list?${new URLSearchParams({ host: farId, path: farProject })}`;
    assert.equal((await http(hub, 'GET', list, { headers: as })).status, 403);
    assert.equal((await http(hub, 'GET', `/api/fs/list?${new URLSearchParams({ host: 'nobody', path: project })}`)).json().code, 'host_not_found');
    assert.equal((await http(hub, 'GET', `/api/state?host=${farId}`)).json().code, 'unsupported_on_host');
    wire.cut();
    await until(async () => (await http(hub, 'GET', list)).json().code === 'host_unavailable', 10_000, 'said to be away');
    const up = await raw(hub, 'POST', `/api/upload?${new URLSearchParams({ host: farId, name: 'x.txt' })}`, { body: Buffer.from('x') });
    assert.equal(up.status, 503);
  } finally {
    await house.close();
  }
});

const LINE = `printf '%s\\n' "$GREETING" >made`;
/** The far one's project, trusted there, proposes a setup and sets a variable for it. */
async function proposes(house: House): Promise<Ah> {
  mkdirSync(join(house.farProject, '.ah'));
  writeFileSync(join(house.farProject, '.ah', 'workspace.json'), JSON.stringify({ setup: LINE, env: { GREETING: 'ahoy' } }));
  const db = new DatabaseSync(join(house.far.dir, 'state', 'ah', 'ah.db'), { timeout: 5000 });
  db.prepare('INSERT INTO "TrustedProject" (project, how, at) VALUES (?, ?, 1)').run(join(house.farProject, '.git'), 'yes');
  db.close();
  const far = await house.restartFar();
  await until(async () => (await hostNamed(house.hub, 'far'))?.online, 15_000, 'back');
  return far;
}

test('another machine’s project is set up by a person here, and by nobody else: its variables are theirs alone to see', { timeout: 120_000 }, async () => {
  const house = await startHouse({ auth: true, farAuth: true });
  try {
    const { hub, farId, farProject, project } = house;
    const far = await proposes(house);

    const cookie = (hub.you = await signIn(hub, 'Laptop at home'));
    const token = hub.localToken();
    const there = `/api/checkouts/setup?${new URLSearchParams({ host: farId, cwd: farProject })}`;
    const get = async (o: object, at = there, ah: Ah = hub) => { const r = await http(ah, 'GET', at, o); assert.equal(r.status, 200, r.body); return r.json(); };
    const shown = await get({ cookie });
    assert.deepEqual([shown.state, shown.env.lines.map((l: any) => l.line)], ['ask', ['GREETING=ahoy']], 'a person sees all of it');
    const body = { cwd: farProject, command: LINE, files: [], secrets: [], proposal: shown.proposal.id, env: shown.env.id };

    const started = await http(hub, 'POST', '/api/windows', { cookie, body: { preset: 'shell', cwd: project } });
    const as = await identityOf(hub, started.json().uid);
    const api = (await http(hub, 'POST', '/api/auth/tokens', { cookie, body: { name: 'script' } })).json().token as string;
    assert.ok(api);
    const claims = { 'x-ah-hub-person': '1', 'x-ah-hub-open': '1', 'x-ah-hub-mode': 'control', 'x-ah-hub-call': 'x' };
    for (const [who, o] of [['a session', { token, headers: as }], ['a session, with a person’s cookie', { cookie, headers: as }]] as const) {
      for (const r of [await http(hub, 'GET', there, o), await http(hub, 'PUT', there, { ...o, body })]) assert.deepEqual([r.status, r.json().code], [403, 'upward_control_denied'], who);
    }
    // One that doesn't say it is one looks like the owner's own terminal.
    for (const [who, o] of [['this machine’s own token', { token }], ['one that says a hub found a person', { token, headers: claims }], ['an API token', { token: api }]] as const) {
      const v = await get(o);
      assert.deepEqual([v.env, v.proposal.line], [{ id: null, names: ['GREETING'], lines: null }, LINE], who);
      const no = await http(hub, 'PUT', there, { ...o, body: { ...body, person: true, open: true } });
      assert.deepEqual([no.status, no.json().code], [403, 'person_only'], who);
    }
    // Nor for anyone on that machine itself.
    const own = `/api/checkouts/setup?${new URLSearchParams({ cwd: farProject })}`;
    assert.equal((await get({ token: far.localToken() }, own, far)).env.lines, null);
    assert.equal((await http(far, 'PUT', own, { token: far.localToken(), headers: claims, body })).status, 403);
    assert.equal((await get({ cookie })).state, 'ask', 'nothing was set');

    const yes = await http(hub, 'PUT', there, { cookie, body });
    assert.equal(yes.status, 200, yes.body);
    assert.deepEqual([yes.json().state, yes.json().by], ['set', 'Laptop at home']);
    const r = await http(hub, 'POST', '/api/windows', { cookie, body: { placement: { hostId: farId }, cwd: farProject, preset: 'claude', worktree: true, label: 'Greets' } });
    assert.equal(r.status, 201, r.body);
    const made = () => execFileSync('git', ['-C', farProject, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' }).split('\n').filter((l) => l.startsWith('worktree ')).map((l) => join(l.slice(9), 'made')).find((f) => existsSync(f) && readFileSync(f, 'utf8'));
    assert.equal(readFileSync(await until(made, 30_000, 'it ran there'), 'utf8'), 'ahoy\n');
  } finally {
    await house.close();
  }
});

test('sign-in off here: another machine’s project takes no yes from here where people sign in there, and anyone’s where they don’t', { timeout: 120_000 }, async (s) => {
  for (const farAuth of [true, false]) {
    await s.test(farAuth ? 'sign-in on there' : 'sign-in off there', async () => {
      const house = await startHouse({ farAuth });
      try {
        const { hub, farId, farProject } = house;
        const far = await proposes(house);
        const own = `/api/checkouts/setup?${new URLSearchParams({ cwd: farProject })}`;
        const there = `${own}&host=${farId}`;
        const seen = await http(hub, 'GET', there);
        assert.equal(seen.status, 200, seen.body);
        const you = farAuth ? { cookie: await signIn(far, 'Phone') } : {};
        const v = (await http(far, 'GET', own, you)).json();
        assert.deepEqual(v.env.lines.map((l: any) => l.line), ['GREETING=ahoy'], 'who may see it there does');
        const body = { cwd: farProject, command: LINE, files: [], secrets: [], proposal: v.proposal.id, env: v.env.id };
        const yes = await http(hub, 'PUT', there, { body });
        if (!farAuth) {
          assert.deepEqual([seen.json().env, yes.status, yes.json().state], [v.env, 200, 'set'], 'as on one machine');
          return;
        }
        assert.deepEqual(seen.json().env, { id: null, names: ['GREETING'], lines: null });
        assert.deepEqual([yes.status, yes.json().code], [403, 'person_only'], yes.body);
        assert.match(yes.json().error, /sign in here, or agree on that machine itself/);
        const state = async () => (await http(far, 'GET', own, you)).json().state;
        assert.equal(await state(), 'ask', 'nothing was set');
        const agreed = await http(far, 'PUT', own, { ...you, body });
        assert.deepEqual([agreed.status, agreed.json().by], [200, 'Phone'], 'on that machine itself it is');
      } finally {
        await house.close();
      }
    });
  }
});

test('an upload to another machine that’s cut off leaves no half file there', async () => {
  const house = await startHouse();
  try {
    const { hub, farId, farProject } = house;
    const there = () => readdirSync(farProject).filter((f) => f !== '.git' && f !== 'README.md');
    const req = request({ host: '127.0.0.1', port: hub.port, method: 'POST', path: `/api/fs/upload?${new URLSearchParams({ host: farId, dir: farProject, name: 'half.bin' })}`, headers: { 'x-ah': '1', host: `localhost:${hub.port}`, origin: `http://localhost:${hub.port}`, 'content-type': 'application/octet-stream', 'content-length': '4000000' } });
    req.on('error', () => {});
    req.write(Buffer.alloc(1_000_000));
    await until(() => there().length > 0, 10_000, 'it’s being written there');
    req.destroy();
    await until(() => there().length === 0, 10_000, 'nothing of it left');
  } finally {
    await house.close();
  }
});

test('what another machine used, has, and made for its sessions is asked of that machine', async () => {
  const house = await startHouse();
  try {
    const { hub, farId, farProject } = house;
    const made = await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd: farProject, placement: { hostId: farId } } });
    assert.equal(made.status, 201, made.body);
    const { uid } = made.json();
    const w = await until(async () => { const x = await windowOf(hub, uid); return x?.harnessId && x; }, 20_000, 'up there');
    const at = (path: string) => http(hub, 'GET', `${path}${path.includes('?') ? '&' : '?'}host=${farId}`);

    for (const path of ['/api/usage?by=model', '/api/usage/limits', '/api/harnesses']) {
      const r = await at(path);
      assert.equal(r.status, 200, `${path}: ${r.body}`);
      assert.deepEqual(Object.keys(r.json()).sort(), Object.keys((await http(hub, 'GET', path)).json()).sort(), `${path}: as this machine answers`);
    }
    assert.equal((await http(hub, 'POST', `/api/usage/refresh?host=${farId}`, { body: {} })).status, 200);

    // (The window each test's tmux begins with is in this repository, which has its own.)
    const treesOf = async (r: Promise<{ json: () => any }>) => (await r).json().filter((t: any) => t.repo === farProject);
    const trees = await treesOf(at('/api/worktrees'));
    assert.equal(trees.length, 1, JSON.stringify(trees));
    assert.deepEqual(trees[0].live.map((l: any) => l.id), [w.id], 'by its number here, so it opens');
    assert.equal((await treesOf(http(hub, 'GET', '/api/worktrees'))).length, 0, 'this machine has none');
    const inUse = await http(hub, 'DELETE', `/api/worktrees?host=${farId}`, { body: { path: trees[0].path } });
    assert.ok(inUse.status >= 400, 'one in use stays');

    const checkouts = (await at('/api/checkouts')).json();
    const ck = JSON.stringify(checkouts).match(/"(ck-[\w-]+)"/)![1];
    assert.ok(JSON.stringify(checkouts).includes(`"id":"${w.id}"`), JSON.stringify(checkouts).slice(0, 600));
    const pin = await http(hub, 'POST', `/api/checkouts/${ck}/pin?host=${farId}`, { body: { pinned: true } });
    assert.equal(pin.status, 200, pin.body);
    assert.equal((await at(`/api/checkouts/${ck}`)).json().pinned, true);
    assert.equal((await http(hub, 'GET', `/api/checkouts/${ck}`)).status, 404, 'not one of this machine’s');

    // What hosts aren't asked is refused, never done here.
    for (const [method, path] of [['POST', '/api/system/restart'], ['GET', '/api/usage/export'], ['POST', '/api/harnesses/custom']] as const) {
      assert.equal((await http(hub, method, `${path}?host=${farId}`, { body: method === 'GET' ? undefined : {} })).json().code, 'unsupported_on_host', path);
    }
  } finally {
    await house.close();
  }
});

test('what was said in a session there is found from the hub, and opens by its uid', async () => {
  const house = await startHouse();
  try {
    const { hub, far, farId, project, wire } = house;
    const { uid } = await farAgent(house);
    const here = (await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd: project, worktree: false } })).json().uid;
    await until(async () => (await windowOf(hub, here))?.harnessId, 20_000, 'the one here up');
    await say(hub, uid, 'a walrus on the far side');
    await say(hub, here, 'a walrus at home');
    await feedHas(hub, uid, 'Got: a walrus');
    await feedHas(hub, here, 'Got: a walrus');
    // Something there that isn't this House's stays there.
    const own = (await http(far, 'POST', '/api/windows', { body: { preset: 'codex', cwd: house.farProject, worktree: false } })).json?.();
    for (const ah of [hub, far]) await http(ah, 'POST', '/api/search/rebuild', { token: ah.localToken(), body: {} });
    const found = async (path: string) => { const r = await http(hub, 'GET', path); assert.equal(r.status, 200, `${path}: ${r.body}`); return r.json(); };
    const all = await until(async () => { const r = await found('/api/search?q=walrus'); return r.results.length >= 2 && r; }, 30_000, 'both found');
    assert.deepEqual(all.results.map((h: any) => h.uid).sort(), [uid, here].sort(), JSON.stringify(all.results));
    const hit = all.results.find((h: any) => h.uid === uid);
    assert.deepEqual([hit.host, hit.hostId, 'score' in hit], ['far', farId, false]);
    assert.deepEqual((await found('/api/search/all?q=walrus')).results.map((h: any) => h.uid).sort(), [uid, here].sort());
    assert.deepEqual((await found('/api/search/all?q=walrus&h=far')).results.map((h: any) => h.uid), [uid]);
    const one = [await found('/api/search?q=walrus&limit=1'), await found('/api/search?q=walrus&limit=1&offset=1')];
    assert.deepEqual(one.flatMap((r) => r.results.map((h: any) => h.uid)).sort(), [uid, here].sort(), 'paged without loss or repeats');
    assert.deepEqual((await found(`/api/search?q=walrus&lineage=${uid}`)).results.map((h: any) => h.uid), [uid]);
    assert.equal(own?.uid === uid, false);
    wire.cut();
    // Asked before the hub has noticed, it's a machine that took too long, as a busy one does; from then on, one that's away.
    const away = await until(async () => {
      const r = await found('/api/search?q=walrus');
      if (r.notes[0]?.error === 'offline') return r;
      assert.equal(r.notes.length, 1);
      assert.ok(['took too long to answer', 'unreachable'].includes(r.notes[0].error), r.notes[0].error);
      assert.deepEqual([r.results.map((h: any) => h.uid), r.notes[0].host], [[here], 'far']);
    }, 10_000, 'said to be away');
    assert.deepEqual([away.results.map((h: any) => h.uid), away.notes], [[here], [{ host: 'far', error: 'offline' }]]);
  } finally {
    await house.close();
  }
});

test('sessions cut off there are said, restored and dismissed from the hub', async () => {
  const house = await startHouse({ config: { interruptions: { autoRestore: false } } });
  try {
    const { hub, far, farId } = house;
    const a = await farAgent(house);
    const b = await farAgent(house, 'codex');
    for (const { uid } of [a, b]) {
      await say(hub, uid, 'remember the kettle');
      await feedHas(hub, uid, 'Got: remember');
    }
    await until(async () => { const ws = (await state(hub)).windows; return [a, b].every(({ uid }) => ['idle', 'attention'].includes(ws.find((w: any) => w.uid === uid)?.status)); }, 15_000, 'both done');
    far.tmux('kill-server');
    const now = await until(async () => { const s = await state(hub); return s.interruptions.count === 2 && s; }, 20_000, 'both said to be cut off');
    const [incident] = now.interruptions.incidents;
    assert.ok(incident.id.startsWith(`${farId}-`), 'that machine’s own incident');
    const row = now.history.find((h: any) => h.ref === a.uid);
    assert.deepEqual([row.interrupted.incident, row.host.name], [incident.id, 'far']);
    const list = (await http(hub, 'GET', '/api/interruptions')).json();
    assert.deepEqual([list.count, list.interruptions.map((s: any) => s.uid).sort()], [2, [a.uid, b.uid].sort()]);

    const back = await http(hub, 'POST', '/api/interruptions/restore', { body: { uids: [a.uid] } });
    assert.deepEqual([back.status, back.json().restored.map((r: any) => r.uid), back.json().failed], [200, [a.uid], []], back.body);
    const w = await until(async () => { const x = await windowOf(hub, a.uid); return x?.harnessId && x; }, 20_000, 'back, itself');
    assert.equal(back.json().restored[0].windowId, w.id);
    await feedHas(hub, a.uid, 'remember the kettle');

    const gone = await http(hub, 'POST', '/api/interruptions/dismiss', { body: { incident: incident.id } });
    assert.deepEqual([gone.status, gone.json().dismissed], [200, 1], gone.body);
    const after = await until(async () => { const s = await state(hub); return s.interruptions.count === 0 && s; }, 10_000, 'none left');
    assert.ok(after.history.some((h: any) => h.ref === b.uid && !h.interrupted), 'it’s an ended session now');
  } finally {
    await house.close();
  }
});

test('a session there adds a file to its Space, and it’s kept by the hub', async () => {
  const house = await startHouse();
  try {
    const { hub, far, farProject, wire } = house;
    await http(hub, 'POST', '/api/spaces', { body: { name: 'Alpha' } });
    await http(hub, 'POST', '/api/spaces', { body: { name: 'Beta' } });
    const { uid } = await farAgent(house, 'claude', { space: 'Alpha' });
    const video = randomBytes(3_000_000);
    // Outside what that machine's ah serves: the agent can read it, and that's whose file it is.
    const file = join(far.dir, 'before-after.mp4');
    writeFileSync(file, video);
    const out = await ahAs(far, uid, ['space', 'artifacts', 'add', file, 'Alpha', '--json']);
    assert.ok(out.ok, out.err);
    const item = JSON.parse(out.out);
    assert.deepEqual([item.name, item.bytes, item.path.startsWith(hub.dir)], ['before-after.mp4', video.length, true], out.out);
    const viaTool = await tool(far, uid, 'space_artifacts', { action: 'add', filePath: file, space: 'Alpha', name: 'again.mp4' });
    assert.equal(viaTool.error, false, viaTool.text);
    assert.deepEqual(JSON.parse((await ahAs(far, uid, ['space', 'artifacts', 'Alpha', '--json'])).out).artifacts.map((a: any) => a.name).sort(), ['again.mp4', 'before-after.mp4']);
    const uploads = join(far.dir, 'cache', 'ah', 'uploads');
    assert.deepEqual(existsSync(uploads) ? readdirSync(uploads) : [], [], 'nothing of it is left behind there');

    // Only what it sends: not a file it names, of either machine.
    const as = await identityOf(far, uid);
    const take = (ah: Ah, offer: string, headers: Record<string, string>, name = 'x.txt') => raw(ah, 'POST', `/api/spaces/Alpha/artifacts?${new URLSearchParams({ name, offer })}`, { body: Buffer.from('mine'), headers });
    const added = await take(far, '/etc/passwd', as);
    assert.equal(readFileSync(JSON.parse(String(added.bytes)).path, 'utf8'), 'mine', 'the body is what’s added, whatever it names');
    assert.equal((await take(hub, '/etc/passwd', {})).status, 400);
    for (const name of ['../x', '.hidden', 'a/b', '']) assert.equal((await take(far, '', as, name)).status, 400, name);

    // It plays from the hub with that machine asleep.
    wire.cut();
    const played = await raw(hub, 'GET', `/api/fs/media?${new URLSearchParams({ path: item.path })}`, { headers: { range: 'bytes=0-99' } });
    assert.equal(played.status, 206, String(played.bytes));
    assert.ok(played.bytes.equals(video.subarray(0, 100)));
  } finally {
    await house.close();
  }
});

test('scheduled work starts on another machine, is heard there, and is told when a session there ends', async () => {
  const house = await startHouse();
  try {
    const { hub, far, farId, farProject } = house;
    const add = async (body: Record<string, unknown>) => { const r = await http(hub, 'POST', '/api/jobs', { body }); assert.ok(r.status < 300, r.body); return r.json().job ?? r.json(); };
    const runs = async (id: string) => (await http(hub, 'GET', `/api/jobs/${id}`)).json();
    const soon = () => ({ kind: 'at', at: Math.floor(Date.now() / 1000) });
    const over = (id: string) => until(async () => { const j = await runs(id); const r = j.lastRun ?? j.runs?.[0]; return r && ['succeeded', 'failed', 'uncertain'].includes(r.state) && r; }, 40_000, 'the run over');

    const launch = await add({ name: 'Nightly', action: { kind: 'launch', preset: 'claude', cwd: farProject, prompt: 'count the walruses', hostId: farId, worktree: true }, trigger: soon() });
    const ran = await over(launch.id);
    assert.equal(ran.state, 'succeeded', JSON.stringify(ran));
    const w = await windowOf(hub, ran.sessionUid);
    assert.deepEqual([w.host.name, w.title.length > 0], ['far', true]);
    assert.match(JSON.stringify(ran), /Got: count the walruses/, 'what it answered, read there');
    assert.equal((await started(hub)).length, 0, 'nothing of it ran here');
    assert.ok(git(farProject, 'worktree', 'list').split('\n').length > 1, 'in a worktree of its own there');

    const ended = await add({ name: 'After any', action: { kind: 'launch', preset: 'codex', cwd: farProject, prompt: 'tidy up', hostId: farId }, trigger: { kind: 'session', uid: '*', on: 'ended' } });
    const told = await add({ name: 'Tell it', action: { kind: 'send', target: ran.sessionUid, text: 'one more walrus' }, trigger: soon() });
    assert.equal((await over(told.id)).state, 'succeeded', 'a message to one there is known to have arrived');
    await http(hub, 'POST', `/api/sessions/${ran.sessionUid}/terminate`);
    assert.equal((await over(ended.id)).state, 'succeeded', 'one that ended there ended');

    const bad = async (action: Record<string, unknown>) => (await http(hub, 'POST', '/api/jobs', { body: { name: 'x', action: { kind: 'launch', preset: 'claude', cwd: farProject, prompt: 'x', hostId: farId, ...action }, trigger: { kind: 'manual' } } })).json();
    assert.match((await bad({ hostId: 'nobody' })).error, /no such host/);
    assert.match((await bad({ preset: 'nothing' })).error, /no agent called nothing/);
    assert.equal((await bad({ preset: 'shell' })).code, 'invalid_launch');
    // That machine says its modes: one it hasn't is no mode, and allowing dangerous ones doesn't make it one.
    for (const policy of [{}, { allowDangerous: true }]) {
      const r = await http(hub, 'POST', '/api/jobs', { body: { name: 'x', action: { kind: 'launch', preset: 'claude', cwd: farProject, prompt: 'x', hostId: farId, mode: 'whatever' }, trigger: { kind: 'manual' }, policy } });
      assert.deepEqual([r.status, r.json().code], [400, 'invalid_launch'], r.body);
      assert.match(r.json().error, /^Claude Code on far has no modes to choose/);
    }
    assert.ok(far.port);
  } finally {
    await house.close();
  }
});

test('a scheduled start and a scheduled message whose answers are lost happen once, retries or not', async () => {
  const house = await startHouse({ pingMs: QUICK_PING_MS });
  try {
    const { farId, farProject, wire } = house;
    const online = (want: boolean) => until(async () => (await hostNamed(house.hub, 'far')).online === want, 20_000, want ? 'back' : 'away');
    const add = async (name: string, action: Record<string, unknown>) => { const r = await http(house.hub, 'POST', '/api/jobs', { body: { name, action, trigger: { kind: 'manual' }, policy: { retries: 3, backoffSeconds: 0 } } }); assert.ok(r.status < 300, r.body); return (r.json().job ?? r.json()).id as string; };
    const job = async (id: string) => (await http(house.hub, 'GET', `/api/jobs/${id}`)).json() as { runs: any[] };
    const unsure = (id: string) => until(async () => { const [r] = (await job(id)).runs; return r?.delivery.unsureAt !== undefined && r; }, 20_000, 'not known');
    const over = (id: string) => until(async () => { const { runs } = await job(id); return ['succeeded', 'failed', 'uncertain'].includes(runs[0].state) && runs; }, 40_000, 'over');
    const there = async () => (await started(house.far)).filter((w: any) => w.agent);

    // It starts there, and the hub never hears so.
    const launch = await add('Lost start', { kind: 'launch', preset: 'claude', cwd: farProject, prompt: 'count the walruses', hostId: farId });
    wire.mute();
    assert.equal((await http(house.hub, 'POST', `/api/jobs/${launch}/run`)).status < 300, true);
    await until(async () => (await there()).length === 1, 20_000, 'started there');
    const open = await unsure(launch);
    assert.deepEqual([open.state, /won't start it again/.test(open.error)], ['running', true], JSON.stringify(open));
    // Changed meanwhile: that's for its next run.
    const edit = async (id: string, action: Record<string, unknown>) => { const r = await http(house.hub, 'PATCH', `/api/jobs/${id}`, { body: { action } }); assert.ok(r.status < 300, r.body); };
    await edit(launch, { kind: 'launch', preset: 'claude', cwd: farProject, prompt: 'count the penguins', hostId: farId });
    wire.cut();
    await online(false);
    // The hub stops too, before it's heard.
    await house.restartHub();
    wire.mend();
    const runs = await over(launch);
    assert.deepEqual([runs.length, runs[0].state, runs[0].error], [1, 'succeeded', null], JSON.stringify(runs));
    assert.match(JSON.stringify(runs[0]), /Got: count the walruses/);
    assert.deepEqual((await there()).map((w: any) => w.uid), [runs[0].sessionUid], 'one session');

    // A message: typed there, and the hub never hears so.
    const uid = runs[0].sessionUid as string;
    const said = async () => (await http(house.far, 'GET', `/api/sessions/${uid}/feed`)).body.split('Got: one more walrus').length - 1;
    await online(true);
    // To one that's ended: it's started again for it, and the answer is lost meanwhile.
    await http(house.hub, 'POST', `/api/sessions/${uid}/terminate`);
    await until(async () => (await there()).length === 0, 20_000, 'ended');
    const tell = await add('Lost message', { kind: 'send', target: uid, text: 'one more walrus' });
    await http(house.hub, 'POST', `/api/jobs/${tell}/run`);
    await until(() => house.far.tmux('list-windows', '-a').trim().split('\n').length > 1, 20_000, 'starting again');
    wire.mute();
    await unsure(tell);
    await edit(tell, { kind: 'send', target: uid, text: 'one penguin' });
    wire.mend();
    const told = await over(tell);
    assert.deepEqual([told.length, told[0].state], [1, 'succeeded'], JSON.stringify(told));
    assert.equal(await said(), 1, 'said once');
    assert.doesNotMatch((await http(house.far, 'GET', `/api/sessions/${uid}/feed`)).body, /penguin/);
  } finally {
    await house.close();
  }
});

test('a draft of a session on another machine is one under both its ids while it is relaunched there', async () => {
  const house = await startHouse();
  try {
    const { hub } = house;
    const { uid } = await farAgent(house);
    await say(hub, uid, 'hello');
    await feedHas(hub, uid, 'Got: hello');
    const sent = Date.now();
    await until(async () => Date.now() - sent > 5500 && (await windowOf(hub, uid))?.status !== 'busy', 15_000, 'done');
    const put = (id: string, text: string, client: string, over?: null) => http(hub, 'PUT', `/api/sessions/${id}/draft`, { body: { text, device: 'iPhone', client, ...(over === null ? { over } : {}) } });
    const mine = await put(uid, 'half written', 'mine');
    assert.equal(mine.status, 200, mine.body);
    let on = true;
    const said = new Set<string>();
    const others = (async () => {
      while (on) {
        const next = (await state(hub)).windows.find((w: any) => w.agent === 'claude' && w.uid !== uid)?.uid;
        said.add(`old ${(await put(uid, 'from the phone', 'phone', null)).status}`);
        if (next) said.add(`new ${(await put(next, 'from the phone', 'phone', null)).status}`);
      }
    })();
    const again = await http(hub, 'POST', `/api/sessions/${uid}/relaunch`, { body: {} });
    assert.equal(again.status, 200, again.body);
    await until(() => [...said].some((x) => x.startsWith('new')), 15_000, 'its new id seen');
    on = false;
    await others;
    assert.deepEqual([...said].sort(), ['new 409', 'old 409'], 'refused under either id, all along');
    assert.notEqual(again.json().uid, uid);
    for (const id of [uid, again.json().uid]) assert.equal((await http(hub, 'GET', `/api/sessions/${id}/draft`)).json().draft?.text, 'half written');
  } finally {
    await house.close();
  }
});
