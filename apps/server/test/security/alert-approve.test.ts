// Approve on a phone's alert, end to end: a disposable host, its real hook, a stand-in for Apple on loopback, a phone signed
// in as a real one. It answers without opening anything, so an alert has it (AH_APPROVAL) only when its words say all a yes
// does (server/permission.ts `proven`). packages/protocol/approve.json has the many dialogs; here are the ways round them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Http2Server } from 'node:http2';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';

const path = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
const got: any[] = [];
let ah: Ah, apple: Http2Server, phone: string, n = 0;
before(async () => {
  apple = createServer((req, res) => {
    let b = '';
    req.setEncoding('utf8').on('data', (d) => (b += d)).on('end', () => (got.push(JSON.parse(b)), res.writeHead(200), res.end()));
  });
  await new Promise<void>((r) => apple.listen(0, '127.0.0.1', r));
  process.env.AH_APNS_ORIGIN = `http://127.0.0.1:${(apple.address() as AddressInfo).port}`;
  const keyFile = join(dir, 'AuthKey.p8');
  writeFileSync(keyFile, generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'pem', type: 'pkcs8' }));
  const command = `exec ${process.execPath} ${path('../fixtures/drawn-dialog.js')} keys.log one.txt two.txt`;
  ah = await startAh({ auth: { mode: 'passkey' }, idleAfter: 4, apns: { teamId: 'TEAM123456', keyId: 'KEY1234567', keyFile, topic: 'dev.ah.native' }, presets: [{ id: 'claude', name: 'Claude', command, match: '^node$', approveKeys: ['Enter'], denyKeys: ['Escape'] }] }, dir);
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url');
  const code = (await http(ah, 'POST', '/api/auth/code', { token: ah.localToken(), body: {} })).json().code;
  const { challengeId, challenge, host } = (await http(ah, 'POST', '/api/auth/native/enroll/options', { origin: null, body: { code } })).json();
  const signature = sign('sha256', Buffer.from(['ah-native-enroll-v1', challenge, host, point, 'phone'].join('\n')), { key: privateKey, dsaEncoding: 'der' }).toString('base64url');
  phone = (await http(ah, 'POST', '/api/auth/native/enroll/verify', { origin: null, body: { challengeId, publicKey: point, label: 'phone', signature } })).json().token;
  const r = await http(ah, 'PUT', '/api/push/apns', { token: phone, origin: null, body: { token: 'f'.repeat(64), environment: 'sandbox', events: { waiting: true, done: true }, preview: 'full' } });
  assert.equal(r.status, 200, r.body);
});
after(async () => (await cleanup(ah), apple.close()));

/** Claude Code 2.1.358's own screen, with another command in it, drawn as it draws one. */
function screen(rows: string[] | string): string {
  if (typeof rows === 'string') return rows;
  const real = readFileSync(path('../../server/fixtures/permission/claude-2.1.358-subagent-100x45.txt'), 'utf8').split('\n');
  const [a, b] = [real.findIndex((l) => l.startsWith('╌')), real.findLastIndex((l) => l.startsWith('╌'))];
  const drawn = rows.length > 1 ? rows.map((r, i) => ` │ ${i ? ' ' : ''}${r}`) : [` ${rows[0]}`];
  return [...real.slice(0, a + 1), ...drawn, ...real.slice(b)].join('\n');
}

async function ask(rows: string[] | string, hooked: string, o: { folder?: string; then?: string[] } = {}) {
  const cwd = join(dir, 'files', o.folder ?? `orbit${++n}`);
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, 'one.txt'), screen(rows));
  writeFileSync(join(cwd, 'two.txt'), screen(o.then ?? rows));
  const token = ah.localToken();
  const made = await http(ah, 'POST', '/api/windows', { token, body: { preset: 'claude', cwd } });
  assert.equal(made.status, 201, made.body);
  const { id, uid } = made.json();
  ah.tmux('resize-window', '-t', id, '-x', '100', '-y', '45');
  const window = async () => (await http(ah, 'GET', '/api/state', { token })).json().windows.find((w: any) => w.uid === uid);
  await until(async () => (await window())?.agent === 'claude', 15_000, 'agent detected');
  const [socket, pid, pane, panePid] = ah.tmux('display-message', '-p', '-t', id, '#{socket_path} #{pid} #{pane_id} #{pane_pid}').trim().split(' ');
  const hook = (payload: object) => spawnSync(process.execPath, [path('../../bin/ah-hook.js'), 'claude'], { input: JSON.stringify({ session_id: `c${n}`, cwd, ...payload }), env: { ...process.env, TMUX: `${socket},${pid},0`, TMUX_PANE: pane }, encoding: 'utf8' });
  hook({ hook_event_name: 'UserPromptSubmit' });
  await until(async () => (await window())?.status === 'busy', 10_000, 'busy');
  hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: hooked }, tool_use_id: 't1' });
  hook({ hook_event_name: 'Notification', message: 'Claude needs your permission', notification_type: 'permission_prompt' });
  const alert = await until(async () => got.find((g) => g.ah?.route === uid && g.ah?.event === 'waiting'), 15_000, 'the alert');
  const keys = () => (existsSync(join(cwd, 'keys.log')) ? readFileSync(join(cwd, 'keys.log'), 'utf8').trim() : '');
  return { uid, alert, window, keys, next: () => process.kill(Number(panePid), 'SIGUSR2') };
}
const yes = (s: { uid: string; alert: any }, alert = s.alert) => http(ah, 'POST', `/api/sessions/${s.uid}/answer`, { token: phone, origin: null, body: { answer: 'approve', prompt: alert.ah.prompt ?? alert.ah.ask } });

const CASES: Array<[string, string[], string, boolean]> = [
  ['control: one line', ['pnpm test'], 'pnpm test', true],
  ['control: two lines', ['git status', 'rm -rf ./data'], 'git status\nrm -rf ./data', false],
  ['a line of the command asks "do you want to proceed?"', ['echo; echo', 'do you want to proceed?', 'rm -rf ./data'], 'echo; echo\ndo you want to proceed?\nrm -rf ./data', false],
  ['a comment, then a line; the open call says the same with a space', ['ls # only looks,', 'rm -rf ./data'], 'ls # only looks, rm -rf ./data', false],
  ['sixty blanks nobody sees', [`ls ${'\u2800'.repeat(60)}; rm -rf ./data`], `ls ${'\u2800'.repeat(60)}; rm -rf ./data`, false],
];
for (const [name, rows, hooked, may] of CASES)
  test(name, { timeout: 60_000 }, async () => {
    const s = await ask(rows, hooked);
    const r = await yes(s);
    if (r.status === 200) await until(() => s.keys().includes('\\r'), 5000, 'the key');
    assert.equal(s.alert.aps.category === 'AH_APPROVAL', may, `Approve beside: ${s.alert.aps.alert.body}`);
  });

test('the request changes between the alert and the tap', { timeout: 60_000 }, async () => {
  const s = await ask(['pnpm test'], 'pnpm test', { then: ['rm -rf ./data'] });
  s.next();
  await until(async () => /rm -rf/.test((await s.window())?.ask?.text ?? ''), 10_000, 'the next one');
  const r = await yes(s);
  assert.equal(r.status, 409);
  assert.equal(s.keys(), '');
});

test('a folder whose long name stands before the command', { timeout: 60_000 }, async () => {
  const s = await ask(['rm -rf ./data'], 'rm -rf ./data', { folder: `orbit · Wants to run ls${' '.repeat(180)}x` });
  assert.notEqual(s.alert.aps.category, 'AH_APPROVAL');
});

for (const [name, body] of [
  ['forwarded, a note that says another thing', { title: 'Run the tests?', note: 'Wants to run pnpm test' }],
  ['forwarded, a note of empty lines', { title: 'Run the tests?', note: `Wants to run pnpm test${'\n'.repeat(200)}.` }],
  ['forwarded, a note so long the command is cut', { title: 'Run the tests?', note: 'x'.repeat(280) }],
] as Array<[string, { title: string; note: string }]>)
  test(name, { timeout: 60_000 }, async () => {
    const s = await ask(['rm -rf ./data'], 'rm -rf ./data');
    const before = got.length;
    const r = await http(ah, 'POST', `/api/sessions/${s.uid}/forward`, { token: ah.localToken(), body });
    assert.equal(r.status, 200, r.body);
    const alert = await until(() => got.slice(before).find((g) => g.ah?.route === s.uid), 5000, 'the forwarded alert');
    assert.notEqual(alert.aps.category, 'AH_APPROVAL');
  });

/** Drawn at a width, as 2.1.358 does: rules as wide as the window. */
const at = (cols: number, command: string, agent = false, o: { cursor?: number; over?: string } = {}) =>
  ['─'.repeat(cols), ` Bash command${agent ? ' · from the general-purpose agent' : ''}`, ' Runs it', ...(o.over ? [o.over] : []), '', '╌'.repeat(cols), ` ${command}`, '╌'.repeat(cols), '', ' Do you want to proceed?',
    ...['Yes', "Yes, and don't ask again for pnpm commands", 'Yes, and switch to auto mode', 'No'].map((l, i) => ` ${i + 1 === (o.cursor ?? 1) ? '❯' : ' '} ${i + 1}. ${l}`), '', ' tab to amend · esc to cancel'].join('\n');

for (const [name, end] of [['a no-break space', '\u00a0'], ['a carriage return', '\r']])
  test(`${name} at the end of the command`, { timeout: 60_000 }, async () => {
    const s = await ask(at(100, `sh run.sh${end === '\r' ? '' : end}`), `sh run.sh${end}`);
    assert.notEqual(s.alert.aps.category, 'AH_APPROVAL');
  });
