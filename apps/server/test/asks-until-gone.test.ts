// A session has one state for all its agents, and a subagent's request stays drawn while the main agent goes on: its next hook
// wrote over "waiting", the request left ah, and its alert was taken back as if answered. What is still drawn still asks.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Http2Server } from 'node:http2';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, http, startAh, tellsOf, until, type Ah } from './helpers.ts';

const path = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
/** What a phone gets: of which session, and whether it's an alert or takes one down. */
const phone: Array<{ uid: string; alert: boolean }> = [];
let ah: Ah;
let apple: Http2Server;
let n = 0;
before(async () => {
  apple = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8').on('data', (d) => (body += d)).on('end', () => {
      const p = JSON.parse(body);
      if (p.ah?.route) phone.push({ uid: p.ah.route, alert: p.ah.event === 'waiting' && !!p.aps.alert });
      res.writeHead(200);
      res.end();
    });
  });
  await new Promise<void>((r) => apple.listen(0, '127.0.0.1', r));
  process.env.AH_APNS_ORIGIN = `http://127.0.0.1:${(apple.address() as AddressInfo).port}`;
  const keyFile = join(dir, 'AuthKey.p8');
  writeFileSync(keyFile, generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'pem', type: 'pkcs8' }));
  const command = `exec ${process.execPath} ${path('./fixtures/drawn-dialog.js')} keys.log 0.txt 1.txt 2.txt 3.txt`;
  ah = await startAh({ auth: { mode: 'passkey' }, idleAfter: 1, apns: { teamId: 'TEAM123456', keyId: 'KEY1234567', keyFile, topic: 'dev.ah.native' }, presets: [{ id: 'claude', name: 'Claude', command, match: '^node$', approveKeys: ['Enter'], denyKeys: ['Escape'], questions: 'claude' }] });
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url');
  const code = (await http(ah, 'POST', '/api/auth/code', { token: ah.localToken(), body: {} })).json().code;
  const { challengeId, challenge, host } = (await http(ah, 'POST', '/api/auth/native/enroll/options', { origin: null, body: { code } })).json();
  const signature = sign('sha256', Buffer.from(['ah-native-enroll-v1', challenge, host, point, 'phone'].join('\n')), { key: privateKey, dsaEncoding: 'der' }).toString('base64url');
  const token = (await http(ah, 'POST', '/api/auth/native/enroll/verify', { origin: null, body: { challengeId, publicKey: point, label: 'phone', signature } })).json().token;
  const r = await http(ah, 'PUT', '/api/push/apns', { token, origin: null, body: { token: 'f'.repeat(64), environment: 'sandbox', events: { waiting: true, done: false }, preview: 'full' } });
  assert.equal(r.status, 200, r.body);
});
after(async () => {
  await cleanup(ah);
  apple.close();
});

const EDGE = '─'.repeat(100);
const asks = (command: string, by = ' · from the general-purpose agent') => [EDGE, ` Bash command${by}`, ' Runs it', '', '╌'.repeat(100), ` ${command}`, '╌'.repeat(100), '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel · Tab to amend'].join('\n');
const BOX = ['● Done.', '', EDGE, '❯ ', EDGE, '  ? for shortcuts'].join('\n');
const NOTICE = { hook_event_name: 'Notification', message: 'Claude needs your permission', notification_type: 'permission_prompt' };
const call = (hook_event_name: string, command: string, tool_use_id: string, more: object = {}) => ({ hook_event_name, tool_name: 'Bash', tool_input: { command }, tool_use_id, ...more });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A session whose main agent has a call open, and whose subagent asks: its screens are `screens`, one after another. Before them
 * its box stands there, as Claude's does, until ah has seen that it asks nothing and its first hooks have spoken. A request's id
 * may change once before a session's first hook: read off the screen alone it has no time in it, and once a hook tells of it the
 * hook's is part of it, so that the same command asked again is another request. Drawn from the start, it was seen by a slow
 * machine under the first of the two.
 */
async function session(screens: string[]) {
  const cwd = join(dir, 'files', `orbit${++n}`);
  mkdirSync(cwd, { recursive: true });
  [BOX, ...[0, 1, 2].map((i) => screens[i] ?? screens.at(-1)!)].forEach((screen, i) => writeFileSync(join(cwd, `${i}.txt`), screen));
  const token = ah.localToken();
  const { id, uid } = (await http(ah, 'POST', '/api/windows', { token, body: { preset: 'claude', cwd } })).json();
  ah.tmux('resize-window', '-t', id, '-x', '100', '-y', '45');
  const window = async () => (await http(ah, 'GET', '/api/state', { token })).json().windows.find((w: any) => w.uid === uid);
  await until(async () => (await window())?.agent === 'claude', 20_000, 'its agent is up');
  const [socket, pid, pane, panePid] = ah.tmux('display-message', '-p', '-t', id, '#{socket_path} #{pid} #{pane_id} #{pane_pid}').trim().split(' ');
  const hook = (...events: object[]) => {
    for (const p of events) spawnSync(process.execPath, [path('../bin/ah-hook.js'), 'claude'], { input: JSON.stringify({ session_id: `c${n}`, cwd, ...p }), env: { ...process.env, TMUX: `${socket},${pid},0`, TMUX_PANE: pane }, encoding: 'utf8' });
  };
  await until(async () => !['busy', 'waiting'].includes((await window()).status), 15_000, 'it asks nothing before its first hook');
  hook({ hook_event_name: 'UserPromptSubmit' }, call('PreToolUse', 'ls docs', 'm1'));
  const next = () => process.kill(Number(panePid), 'SIGUSR2');
  next();
  await until(() => /Do you want to proceed/.test(ah.tmux('capture-pane', '-p', '-t', id)), 8000, 'its request is drawn');
  return {
    id, uid, window, hook,
    /** A subagent is about to ask for `command`: its hooks say so, and the notice comes later. */
    tells: (command: string, by = 'a1') => (hook(call('PreToolUse', command, `s-${command}`, { agent_id: by })), tellsOf(ah, id, command, by)),
    next,
    keys: () => (existsSync(join(cwd, 'keys.log')) ? readFileSync(join(cwd, 'keys.log'), 'utf8') : ''),
    answer: (askId: string) => http(ah, 'POST', `/api/sessions/${uid}/answer`, { token, body: { answer: 'deny', prompt: askId } }),
    alerts: () => phone.filter((p) => p.uid === uid).map((p) => (p.alert ? 'alert' : 'taken down')),
  };
}

const ENDS: Record<string, object[]> = {
  "the main agent's call ends": [call('PostToolUse', 'ls docs', 'm1', { tool_response: {} })],
  'it begins another': [call('PreToolUse', 'ls src', 'm2')],
  'its turn ends': [call('PostToolUse', 'ls docs', 'm1', { tool_response: {} }), { hook_event_name: 'Stop' }],
};
for (const [what, events] of Object.entries(ENDS))
  test(`a subagent's request stays while it's drawn, as ${what}, and goes with it`, { timeout: 90_000 }, async () => {
    const s = await session([asks('mkdir out'), BOX]);
    s.tells('mkdir out');
    s.hook(NOTICE);
    const first = await until(async () => (await s.window())?.status === 'waiting' && s.window(), 15_000, 'it asks');
    await until(() => s.alerts().length === 1, 15_000, 'its alert');
    s.hook(...events);
    for (const end = Date.now() + 4000; Date.now() < end; await sleep(150)) {
      const w = await s.window();
      assert.deepEqual([w.status, w.askId, w.waitingSince], ['waiting', first.askId, first.waitingSince]);
    }
    assert.match(first.ask.text, /mkdir out/);
    assert.deepEqual(s.alerts(), ['alert'], 'its alert stands, and is the only one');
    s.next();
    await until(async () => { const w = await s.window(); return w.status !== 'waiting' && !w.ask; }, 8000, 'gone with its screen');
    await until(() => s.alerts().length === 2, 8000, 'and its alert');
    assert.deepEqual(s.alerts(), ['alert', 'taken down']);
  });

test('of two asked at once, the second stays as the first one ends', { timeout: 60_000 }, async () => {
  const s = await session([asks('mkdir out', ''), asks('mkdir other', ''), BOX]);
  for (const [i, command] of ['mkdir out', 'mkdir other'].entries()) (s.hook(call('PreToolUse', command, `m${i + 2}`)), tellsOf(ah, s.id, command));
  s.hook(NOTICE);
  await until(async () => /mkdir out/.test((await s.window())?.ask?.text ?? ''), 15_000, 'the first');
  s.next();
  s.hook(call('PostToolUse', 'mkdir out', 'm2', { tool_response: {} }));
  await until(async () => /mkdir other/.test((await s.window())?.ask?.text ?? ''), 8000, 'the second');
  for (const end = Date.now() + 3000; Date.now() < end; await sleep(150)) assert.equal((await s.window()).status, 'waiting');
  s.next();
  await until(async () => (await s.window())?.status !== 'waiting', 8000, 'gone with its screen');
});

test('told and written over before ah looks: it asks, and takes an answer', { timeout: 60_000 }, async () => {
  const s = await session([asks('mkdir out'), BOX]);
  s.tells('mkdir out');
  // Both in one go, as nothing is read in between.
  const at = Math.floor(Date.now() / 1000);
  s.hook(NOTICE);
  s.hook(ENDS['it begins another']![0]!);
  const w = await until(async () => (await s.window())?.status === 'waiting' && s.window(), 10_000, 'it asks');
  assert.ok(Math.abs(w.waitingSince - at) <= 2, 'since its notice');
  const r = await s.answer(w.askId);
  assert.equal(r.status, 200, r.body);
  await until(() => s.keys().includes('\\u001b'), 5000, 'its key');
});

test("one long gone doesn't come back: not with another that's only drawn, nor with a menu", { timeout: 60_000 }, async () => {
  const s = await session([asks('mkdir out'), asks('mkdir other'), BOX]);
  s.tells('mkdir out');
  s.hook(NOTICE);
  await until(async () => (await s.window())?.status === 'waiting', 15_000, 'it asks');
  await sleep(1100);
  // Answered in the terminal; the next stands in its place at once, and its own notice is still to come.
  s.tells('mkdir other');
  s.next();
  s.hook(ENDS['it begins another']![0]!);
  await until(async () => (await s.window())?.status !== 'waiting', 8000, "the first one's notice isn't the second's");
  s.hook(NOTICE);
  await until(async () => /mkdir other/.test((await s.window())?.ask?.text ?? ''), 8000, 'its own');
  s.next();
  await until(async () => (await s.window())?.status !== 'waiting', 8000, 'over');
  await until(() => !ah.tmux('show-options', '-w', '-v', '-q', '-t', s.id, '@ah-wants').trim(), 8000, 'and nothing is kept of it');
  s.hook({ hook_event_name: 'Stop' });
  await until(async () => (await s.window())?.status !== 'busy', 8000, 'its turn is over');
  assert.notEqual((await s.window()).status, 'waiting');
  const menu = await session([asks('mkdir out'), ['', ' Select model', '', ' ❯ 1. Default', '   2. Smaller', '', ' Enter to confirm · Esc to cancel'].join('\n')]);
  menu.tells('mkdir out');
  menu.hook(NOTICE);
  await until(async () => (await menu.window())?.status === 'waiting', 15_000, 'it asks');
  menu.next();
  menu.hook({ hook_event_name: 'Stop' });
  await until(async () => (await menu.window())?.status !== 'waiting', 8000, 'a menu of its own asks for no leave');
});
