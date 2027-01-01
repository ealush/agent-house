// Outside agents end to end on a disposable host: CLI register, owner approval in
// Needs you (the owner route the card posts to), signed send/mail, session reply, inbox.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { request } from 'node:http';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startAh, cleanup, echoAgent, http, signIn, until, type Ah } from './helpers.ts';

const CLI = fileURLToPath(new URL('../bin/ah.js', import.meta.url));
let ah: Ah;
let cookie: string;

before(async () => {
  process.env.AH_CLAIMED_SENDERS = '0';
  ah = await startAh({ presets: [{ id: 'claude', name: 'Claude Code', command: echoAgent(mkdtempSync(join(tmpdir(), 'ah-ext-echo-')), 'claude'), feed: 'claude', match: '^claude$' }, { id: 'shell', name: 'Shell', command: '' }] });
  cookie = await signIn(ah);
});
after(async () => cleanup(ah));

const cli = (extra: Record<string, string>, ...args: string[]) =>
  new Promise<{ code: number; out: string; err: string }>((resolve) => {
    execFile(process.execPath, [CLI, ...args], { env: { ...ah.env, AH_PORT: String(ah.port), ...extra } }, (e, out, err) =>
      resolve({ code: e ? ((e as { code?: number }).code ?? 1) : 0, out, err }));
  });

test('register, approve, send and mail as the agent, reply from the session, read the inbox', async () => {
  assert.equal((await http(ah, 'POST', '/api/spaces', { cookie, body: { name: 'Atlas' } })).status, 201);
  const made = await http(ah, 'POST', '/api/windows', { cookie, body: { preset: 'claude', cwd: `${ah.dir}/files`, label: 'atlas worker', space: 'Atlas' } });
  assert.equal(made.status, 201, made.body);
  const uid = made.json().uid as string;
  await until(async () => (await http(ah, 'GET', '/api/state', { cookie })).json().windows.some((w: any) => w.uid === uid), 8000, 'worker in state');
  assert.ok((await http(ah, 'PUT', `/api/sessions/${uid}/space`, { cookie, body: { space: 'Atlas' } })).status < 300);
  await until(async () => (await http(ah, 'GET', '/api/state', { cookie })).json().windows.find((w: any) => w.uid === uid)?.space === 'Atlas', 8000, 'worker in Atlas');

  const reg = await cli({}, 'agent', 'register', '--name', 'Cosmo', '--type', 'muse', '--space', 'Atlas', '--about', 'Evyatar’s assistant', '--json');
  assert.equal(reg.code, 0, reg.err);
  const { agentId, requestId, state } = JSON.parse(reg.out);
  assert.equal(state, 'pending');
  const profileFile = join(ah.dir, 'config', 'ah', 'agents', 'cosmo.json');
  assert.equal(statSync(profileFile).mode & 0o777, 0o600);

  // Claimed senders are off on this host: nameless mail and claimed mail are both refused,
  // while the owner's own mail still goes.
  const nameless = await http(ah, 'POST', '/api/fleet/mailbox', { token: ah.localToken(), body: { toUid: uid, body: 'nameless words' } });
  assert.equal(nameless.status, 403, nameless.body);
  assert.equal(nameless.json().code, 'agent_unregistered');
  const claimedMail = await http(ah, 'POST', '/api/fleet/mailbox', { token: ah.localToken(), body: { toUid: uid, body: 'claimed words', from: 'Anyone' } });
  assert.equal(claimedMail.status, 403, claimedMail.body);
  assert.equal(claimedMail.json().code, 'agent_unregistered');
  const namelessNotice = await http(ah, 'POST', '/api/notices', { token: ah.localToken(), body: { text: 'nameless notice' } });
  assert.equal(namelessNotice.status, 403, namelessNotice.body);
  for (const [path, body] of [
    [`/api/sessions/${uid}/send`, { text: 'nameless send' }],
    ['/api/fleet/tasks', { title: 'nameless task' }],
    ['/api/jobs/ask', { question: 'nameless ask?' }],
    [`/api/sessions/${uid}/fork`, { prompt: 'nameless fork words' }],
  ] as const) {
    const refused = await http(ah, 'POST', path, { token: ah.localToken(), body });
    assert.equal(refused.status, 403, `${path}: ${refused.body}`);
    assert.equal(refused.json().code, 'agent_unregistered', path);
  }
  // A made-up, empty or garbled session name is still nobody: the gate holds on
  // this host, through a peer's prefix (refused before any proxying), and a terminal.
  for (const said of ['madeup99', '', 'not a uid!']) {
    const forged = await http(ah, 'POST', `/api/sessions/${uid}/send`, { token: ah.localToken(), headers: { 'x-ah-session': said }, body: { text: 'forged session words' } });
    assert.equal(forged.status, 403, `x-ah-session ${JSON.stringify(said)}: ${forged.body}`);
    assert.equal(forged.json().code, 'agent_unregistered', JSON.stringify(said));
    const peer = await http(ah, 'POST', `/h/otherhost/api/sessions/${uid}/send`, { token: ah.localToken(), headers: { 'x-ah-session': said }, body: { text: 'forged peer words' } });
    assert.equal(peer.status, 403, `peer x-ah-session ${JSON.stringify(said)}: ${peer.body}`);
    assert.equal(peer.json().code, 'agent_unregistered', JSON.stringify(said));
  }
  // A real session's uid with no secret, or a wrong one, is nobody too.
  for (const secret of [undefined, 'wrong-secret']) {
    const headers: Record<string, string> = { 'x-ah-session': uid, ...(secret ? { 'x-ah-session-token': secret } : {}) };
    for (const path of [`/api/sessions/${uid}/send`, `/h/otherhost/api/sessions/${uid}/send`]) {
      const refused = await http(ah, 'POST', path, { token: ah.localToken(), headers, body: { text: 'borrowed name words' } });
      assert.equal(refused.status, 403, `${path} secret=${secret}: ${refused.body}`);
      assert.equal(refused.json().code, 'agent_unregistered', path);
    }
  }
  // And a terminal is typing: the upgrade refuses the same forged names, local and peer.
  const upgrade = (path: string, said: string) => new Promise<number>((resolve) => {
    const req = request({ host: '127.0.0.1', port: ah.port, path, headers: {
      host: `localhost:${ah.port}`, origin: `http://localhost:${ah.port}`,
      authorization: `Bearer ${ah.localToken()}`, 'x-ah-session': said,
      connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13',
      'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
    } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on('upgrade', (res, socket) => { socket.destroy(); resolve(res.statusCode ?? 0); });
    req.on('error', () => resolve(0));
    req.end();
  });
  for (const said of ['madeup99', '', uid]) {
    assert.equal(await upgrade('/ws/@1', said), 403, `terminal x-ah-session ${JSON.stringify(said)}`);
    assert.equal(await upgrade('/h/otherhost/ws/@1', said), 403, `peer terminal x-ah-session ${JSON.stringify(said)}`);
  }
  // Control: the same upgrade as the signed-in owner is not refused, so the rows
  // above are the claimed-off gate, not some other upgrade rule.
  const ownerUpgrade = (path: string) => new Promise<number>((resolve) => {
    const req = request({ host: '127.0.0.1', port: ah.port, path, headers: {
      host: `localhost:${ah.port}`, origin: `http://localhost:${ah.port}`, cookie,
      connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13',
      'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
    } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on('upgrade', (res, socket) => { socket.destroy(); resolve(res.statusCode ?? 0); });
    req.on('error', () => resolve(0));
    req.end();
  });
  assert.notEqual(await ownerUpgrade('/ws/@1'), 403, 'the owner still opens a terminal');
  assert.notEqual(await ownerUpgrade('/h/otherhost/ws/@1'), 403, 'the owner still reaches a peer terminal (502 offline is fine)');
  const ownerMail = await http(ah, 'POST', '/api/fleet/mailbox', { cookie, body: { toUid: uid, body: 'owner mail words' } });
  assert.equal(ownerMail.status, 201, ownerMail.body);

  // Nothing sends before approval, and a missing profile never falls back to a claim.
  const early = await cli({}, 'send', uid, 'too soon', '--as', 'cosmo', '--json');
  assert.equal(early.code, 1);
  const missing = await cli({}, 'send', uid, 'hello', '--as', 'nobody', '--json');
  assert.equal(missing.code, 1);
  assert.match(missing.err, /register first/);

  const pending = await cli({}, 'agent', 'status', 'cosmo', '--json');
  assert.equal(JSON.parse(pending.out).state, 'pending');

  const list = await http(ah, 'GET', '/api/external/agents', { cookie });
  assert.equal(list.status, 200, list.body);
  const ask = list.json().pending.find((r: any) => r.id === requestId);
  assert.ok(ask, 'join request waits for the owner');
  assert.equal(ask.name, 'Cosmo');
  const spaceId = list.json().spaces.find((s: any) => s.name === 'Atlas').id;
  const approved = await http(ah, 'POST', `/api/external/requests/${requestId}/approve`, { cookie, body: { spaceIds: [spaceId] } });
  assert.equal(approved.status, 200, approved.body);

  const status = await cli({}, 'agent', 'status', 'cosmo', '--json');
  assert.equal(JSON.parse(status.out).state, 'active');
  const targets = await cli({}, 'agent', 'targets', '--as', 'cosmo', '--json');
  assert.deepEqual(JSON.parse(targets.out).targets.map((t: any) => t.uid), [uid]);

  const sent = await cli({}, 'send', 'atlas worker', 'echo from cosmo', '--as', 'cosmo', '--intent', 'question', '--id', 'e2e-1', '--json');
  assert.equal(sent.code, 0, sent.err);
  const receipt = JSON.parse(sent.out);
  assert.ok(receipt.threadId);
  const retry = await cli({}, 'send', uid, 'echo from cosmo', '--as', 'cosmo', '--intent', 'question', '--id', 'e2e-1', '--json');
  assert.equal(JSON.parse(retry.out).id, receipt.id, 'same id and body returns the first receipt');

  const mailed = await cli({ AH_AGENT: 'cosmo' }, 'mail', 'send', uid, 'echo by mail', '--json');
  assert.equal(mailed.code, 0, mailed.err);

  // The session answers in its own thread; another session may not.
  const win = (await http(ah, 'GET', '/api/state', { cookie })).json().windows.find((w: any) => w.uid === uid);
  const pid = ah.tmux('display-message', '-p', '-t', win.id, '#{pane_pid}').trim();
  const env = Object.fromEntries(readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').filter((e) => e.includes('=')).map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]));
  const own = { AH_SESSION_UID: uid, AH_SESSION_TOKEN: env.AH_SESSION_TOKEN };
  const threads = await cli(own, 'agent', 'threads', '--json');
  assert.equal(threads.code, 0, threads.err);
  assert.equal(JSON.parse(threads.out).threads[0].id, receipt.threadId);
  const replied = await cli(own, 'agent', 'reply', receipt.threadId, 'done, echo seen', '--json');
  assert.equal(replied.code, 0, replied.err);
  const stranger = await cli({ AH_SESSION_UID: 'nope1234', AH_SESSION_TOKEN: env.AH_SESSION_TOKEN }, 'agent', 'reply', receipt.threadId, 'mine now', '--json');
  assert.equal(stranger.code, 1);

  // A session's own mail still goes with claimed senders off.
  const sessionMail = await cli(own, 'mail', 'send', uid, 'session mail words', '--json');
  assert.equal(sessionMail.code, 0, sessionMail.err);

  const inbox = await cli({}, 'agent', 'inbox', '--as', 'cosmo', '--json');
  assert.equal(inbox.code, 0, inbox.err);
  const messages = JSON.parse(inbox.out).messages;
  assert.equal(messages.length, 1);
  assert.equal(messages[0].author, 'session');
  assert.equal(messages[0].body, 'done, echo seen');
  const again = await cli({}, 'mail', 'inbox', '--as', 'cosmo', '--json');
  assert.deepEqual(JSON.parse(again.out).messages, [], 'cursor kept in the profile');

  // Unsigned claim of the registered name is refused.
  const claim = await cli({}, 'send', uid, 'echo impostor', '--from', 'Cosmo', '--json');
  assert.equal(claim.code, 1);
  assert.match(claim.err, /register and be approved/i);
  assert.ok(agentId.startsWith('xa-'));
});
