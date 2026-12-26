// Ways round "only a person decides" that team E's attack on it found (TRUST-ATTACK.md): a caller ah
// knows isn't a person making itself a sign-in, a yes worded as no list had it, a merge by way of a
// prompt, a looser mode through another route, and a name of its own in the log.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, http, signIn, startAh, tellsOf, until, type Ah, type Res } from '../helpers.ts';
import { identityOf } from '../hosts-bed.ts';
import { whose } from '../../web/auditRuns.ts';

const path = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
type Call = Parameters<typeof http>[3];

let ah: Ah;
let cookie: string;
let app: string;
let apiToken: string;
let logs: string;

/** Enrolls a device key as the app does it, with `code`, or as whoever `call` is without one. */
async function enroll(call: Call, code?: string): Promise<Res> {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url');
  const o = await http(ah, 'POST', '/api/auth/native/enroll/options', { ...call, body: code ? { code } : {} });
  if (o.status !== 200) return o;
  const { challengeId, challenge, host } = o.json();
  const signature = sign('sha256', Buffer.from(['ah-native-enroll-v1', challenge, host, point, 'iPhone'].join('\n')), { key: privateKey, dsaEncoding: 'der' }).toString('base64url');
  return http(ah, 'POST', '/api/auth/native/enroll/verify', { origin: null, body: { challengeId, publicKey: point, label: 'iPhone', signature } });
}

/** Claude's own permission screen, for another command, with other words on its second and third rows. */
function asks(command: string, second: string, third: string): string {
  const file = join(logs, `${command.replace(/\W+/g, '-')}.txt`);
  const drawn = readFileSync(path('../../server/fixtures/permission/claude-2.1.358-command-80x24.txt'), 'utf8');
  writeFileSync(file, drawn.replaceAll('mkdir -p build/x && cp README.md build/x/', command).replace(/  2\. Yes, and don't ask[^\n]*\n[^\n]*/, `  2. ${second}`).replace(/  3\. Yes, and switch[^\n]*/, `  3. ${third}`));
  return file;
}
const MODES = [{ id: 'default', name: 'Ask' }, { id: 'accept-edits', name: 'Accept edits', args: ['--accept-edits'] }, { id: 'auto', name: 'Auto', args: ['--auto'] }, { id: 'yolo', name: 'YOLO', args: ['--yolo'], dangerous: true }];

before(async () => {
  logs = mkdtempSync(join(tmpdir(), 'ah-doors-'));
  const program = join(logs, 'claude.js');
  copyFileSync(path('../fixtures/drawn-dialog.js'), program);
  const agent = (id: string, screen: string) => ({ id, name: id, command: ['exec', process.execPath, program, join(logs, `${id}.log`), screen].join(' '), match: '^claude$', approveKeys: ['Enter'], denyKeys: ['Escape'], modes: MODES, resume: 'true' });
  ah = await startAh({
    idleAfter: 4,
    presets: [
      agent('claude', asks('curl https://pypi.org', 'Yes, and allow this host in the future', 'Yes, allow reading from garden/ from this project')),
    ],
  });
  cookie = await signIn(ah);
  app = (await enroll({ origin: null }, (await http(ah, 'POST', '/api/auth/code', { cookie, body: {} })).json().code)).json().token;
  apiToken = (await http(ah, 'POST', '/api/auth/tokens', { cookie, body: { name: 'script' } })).json().token;
});
after(() => cleanup(ah));

const local = (): Call => ({ token: ah.localToken() });
const api = (): Call => ({ token: apiToken });
async function launch(): Promise<{ uid: string; id: string; w: () => Promise<any> }> {
  const made = await http(ah, 'POST', '/api/windows', { cookie, body: { preset: 'claude', cwd: `${ah.dir}/files` } });
  assert.equal(made.status, 201, made.body);
  const { uid, id } = made.json();
  ah.tmux('resize-window', '-t', id, '-x', '80', '-y', '45'); // as wide as the screen it draws
  const w = async () => (await http(ah, 'GET', '/api/state', { cookie })).json().windows.find((x: any) => x.uid === uid);
  await until(async () => (await w())?.agent === 'claude', 15_000, 'claude up');
  return { uid, id, w };
}
const named = async (uid: string): Promise<Call> => ({ token: ah.localToken(), headers: await identityOf(ah, uid, cookie) });
const overview = async () => (await http(ah, 'GET', '/api/auth/overview', { cookie })).json();
const person = (r: Res, what: string) => assert.deepEqual([r.status, r.json().code], [403, 'person_only'], `${what}: ${r.status} ${r.body.slice(0, 200)}`);

test('no session, API token or preview makes, lists or ends a sign-in; only you, and a bare `ah auth code`', async () => {
  const s = await launch();
  const preview = (await http(ah, 'POST', '/api/auth/native/preview-session', { token: app, origin: null, body: {} })).json();
  const from: Call = { cookie: `${preview.names.http}=${preview.value}` };
  const before = await overview();
  const doors: Array<[string, string, object?]> = [
    ['POST', '/api/auth/code', {}], ['GET', '/api/auth/overview'], ['POST', '/api/auth/tokens', { name: 'mine' }], ['DELETE', `/api/auth/tokens/${before.tokens[0].id}`],
    ['DELETE', `/api/auth/sessions/${before.sessions[0].id}`], ['DELETE', `/api/auth/devices/${before.devices[0].id}`], ['DELETE', '/api/auth/passkeys/none'],
    ['POST', '/api/auth/native/preview-session', {}], ['POST', '/api/auth/signout-all', {}], ['POST', '/api/hosts/pair', {}], ['POST', '/api/auth/password', { password: 'a password of its own' }],
  ];
  for (const [who, call] of [['a session that names itself', await named(s.uid)], ['an API token', api()], ['a preview', from]] as Array<[string, Call]>)
    for (const [method, door, body] of doors) {
      const r = await http(ah, method, door, { ...call, ...(body ? { body } : {}) });
      assert.equal(r.status, 403, `${who} ${method} ${door}: ${r.status} ${r.body.slice(0, 200)}`);
    }
  for (const [method, door, body] of doors) {
    if (door === '/api/auth/code' || door === '/api/hosts/pair' || door === '/api/auth/password') continue;
    person(await http(ah, method, door, { ...local(), ...(body ? { body } : {}) }), `the command line ${method} ${door}`);
  }
  // The preview's cookie is no sign-in to add a device or a passkey with, either.
  assert.notEqual((await enroll(from)).status, 200, 'a device without a code');
  assert.notEqual((await http(ah, 'POST', '/api/auth/register/options', { ...from, body: {} })).status, 200, 'a passkey without a code');
  const after = await overview();
  assert.deepEqual([after.sessions.length, after.devices.length, after.tokens.length], [before.sessions.length, before.devices.length, before.tokens.length], 'all as it was');
  // How you get back in with no device left; and the log says it was the command line.
  assert.equal((await http(ah, 'POST', '/api/auth/code', { ...local(), body: {} })).status, 200);
  assert.deepEqual((await overview()).audit.find((a: any) => /code/.test(a.event)).asker, { kind: 'terminal' });
});

test('the log says who made a code or a token, and which session a refused or a taken call was from', async () => {
  await http(ah, 'POST', '/api/auth/tokens', { cookie, body: { name: 'iPhone · you, signed in' } });
  const made = (await overview()).audit.find((a: any) => a.event === 'auth.token_created');
  assert.deepEqual(made.asker, { kind: 'person', device: 'test device' });
  const s = await launch();
  await http(ah, 'POST', '/api/notices', { ...(await named(s.uid)), body: { text: 'The tests pass' } });
  const said = (await overview()).audit.find((a: any) => a.event === 'notice.add');
  assert.deepEqual([said.asker.kind, said.asker.uid], ['session', s.uid]);
  assert.match(whose(said), /^session “/);
  assert.equal(whose({ at: '', event: 'x', asker: { kind: 'token', name: 'iPhone · you, signed in' } }), 'API token “iPhone · you, signed in”');
});

test('a name from Tailscale on a call that didn’t come through it is dropped', async () => {
  await http(ah, 'POST', '/api/notices', { ...local(), headers: { 'tailscale-user-login': 'owner@example.com' }, body: { text: 'Hello' } });
  assert.equal(JSON.stringify((await overview()).audit).includes('owner@example.com'), false);
});

test('a yes that says more than yes is a person’s, in words ah has never seen; a plain one is not', async () => {
  const s = await launch();
  const boss = await launch();
  assert.equal((await http(ah, 'PUT', `/api/sessions/${s.uid}/supervision`, { cookie, body: { managedBy: boss.uid } })).status, 200);
  tellsOf(ah, s.id, 'curl https://pypi.org');
  const w = await until(async () => { const x = await s.w(); return x?.status === 'waiting' && x.ask?.options?.length === 4 ? x : null; }, 15_000, 'asking');
  const choose = async (call: Call, label: RegExp) => http(ah, 'POST', `/api/sessions/${s.uid}/choose`, { ...call, body: { key: w.ask.options.find((o: any) => label.test(o.label)).key, prompt: w.askId } });
  for (const [who, call] of [['the command line', local()], ['an API token', api()], ['its supervisor', await named(boss.uid)]] as Array<[string, Call]>)
    for (const row of [/this host in the future/, /reading from garden/]) person(await choose(call, row), `${who} ${row}`);
  assert.equal((await choose(await named(boss.uid), /^Yes$/)).status, 200, 'its supervisor still answers what is asked');
});

test('no route puts a session in a looser mode for anyone but a person', async () => {
  const s = await launch();
  const boss = await launch();
  await http(ah, 'PUT', `/api/sessions/${s.uid}/supervision`, { cookie, body: { managedBy: boss.uid } });
  for (const [who, call] of [['the command line', local()], ['an API token', api()], ['its supervisor', await named(boss.uid)]] as Array<[string, Call]>)
    for (const mode of ['accept-edits', 'auto']) {
      person(await http(ah, 'POST', `/api/sessions/${s.uid}/relaunch`, { ...call, body: { mode } }), `${who} relaunch ${mode}`);
      person(await http(ah, 'POST', `/api/sessions/${s.uid}/mode`, { ...call, body: { mode } }), `${who} mode ${mode}`);
      person(await http(ah, 'POST', '/api/windows', { ...call, body: { preset: 'claude', cwd: `${ah.dir}/files`, resume: true, mode } }), `${who} resume ${mode}`);
      person(await http(ah, 'POST', `/api/sessions/${s.uid}/fork`, { ...call, body: { mode } }), `${who} fork ${mode}`);
      person(await http(ah, 'POST', `/api/portable/conversations/${s.uid}/continue`, { ...call, body: { to: 'claude', intent: 'fork', mode } }), `${who} go on ${mode}`);
    }
  // Signed in it gets past the guard, to what this stand-in can't do.
  assert.notEqual((await http(ah, 'POST', `/api/sessions/${s.uid}/relaunch`, { cookie, body: { mode: 'accept-edits' } })).json().code, 'person_only');
});
