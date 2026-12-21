// The product's core promise: tmux owns the processes. Viewers come and go, ah can
// crash or restart, and the real sessions don't notice.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startAh, cleanup, http, signIn, until, sleep, type Ah } from './helpers.ts';

let ah: Ah;
let cookie: string;

before(async () => {
  ah = await startAh();
  cookie = await signIn(ah);
});
after(() => cleanup(ah));

function viewer(windowId: string, cols = 80, rows = 24) {
  const ws = new WebSocket(`ws://127.0.0.1:${ah.port}/ws/${encodeURIComponent(windowId)}?cols=${cols}&rows=${rows}&device=Test`, { headers: { cookie, host: `localhost:${ah.port}` }, origin: `http://localhost:${ah.port}` });
  let data = '';
  ws.on('message', (d) => (data += d.toString()));
  ws.on('error', () => {});
  return { ws, seen: () => data, opened: until(() => ws.readyState === WebSocket.OPEN, 5000, 'viewer open') };
}

const viewerSessions = () =>
  ah
    .tmux('list-sessions', '-F', '#{session_name}')
    .split('\n')
    .filter((s) => s.startsWith('ah-v-'));

test('create, attach two viewers, type, resize, detach, SIGKILL ah, restart: the session survives', async () => {
  const created = await http(ah, 'POST', '/api/windows', { cookie, body: { preset: 'shell', cwd: `${ah.dir}/files`, label: 'durable' } });
  assert.equal(created.status, 201, created.body);
  const { id, uid } = created.json();

  // Two devices on the same window, independently.
  const a = viewer(id, 100, 30);
  const b = viewer(id, 60, 20);
  await a.opened;
  await b.opened;
  await until(() => viewerSessions().length === 2, 5000, 'two viewer sessions');
  // Viewers forward OSC 52 so TUI apps can copy to the browser clipboard.
  for (const s of viewerSessions()) {
    assert.match(ah.tmux('show-options', '-t', `=${s}`, 'set-clipboard'), /set-clipboard on/, `clipboard passthrough on ${s}`);
  }
  // Presence shows up on the next state tick.
  await until(async () => (await http(ah, 'GET', '/api/state', { cookie })).json().windows.find((w: any) => w.id === id)?.devices.length === 2, 5000, 'presence');

  // A prompt wider than viewer B (user@host:cwd, as Ubuntu's is, with the cwd under a test's
  // scratch dir) has tmux pan B's view to the cursor, past the column the output starts in.
  a.ws.send(JSON.stringify({ t: 'i', d: "PS1='$ '\r" }));
  a.ws.send(JSON.stringify({ t: 'i', d: 'echo marker-$((40+2))\r' }));
  await until(() => a.seen().includes('marker-42') && b.seen().includes('marker-42'), 5000, 'both viewers see output');

  // Resize from the most recent typist; tmux follows (window-size latest).
  b.ws.send(JSON.stringify({ t: 'r', c: 70, r: 22 }));
  b.ws.send(JSON.stringify({ t: 'i', d: '\r' }));
  await until(() => ah.tmux('display', '-p', '-t', id, '#{window_width}').trim() === '70', 5000, 'resize');

  // A device leaving removes only its throwaway viewer session.
  a.ws.close();
  await until(() => viewerSessions().length === 1, 5000, 'viewer A reaped');

  // ah dies hard. The window and its shell live on; orphaned viewers go away with their PTYs.
  const pid = ah.tmux('display', '-p', '-t', id, '#{pane_pid}').trim();
  await ah.stop('SIGKILL');
  await sleep(300);
  assert.equal(ah.tmux('display', '-p', '-t', id, '#{pane_pid}').trim(), pid, 'same shell process');
  await until(() => viewerSessions().length === 0, 5000, 'viewers reaped after crash');

  // Restarted, ah rediscovers everything from tmux and its registry.
  ah = await ah.restart();
  const after = (await http(ah, 'GET', '/api/state', { cookie })).json();
  const w = after.windows.find((w: any) => w.id === id);
  assert.ok(w, 'window rediscovered');
  assert.equal(w.uid, uid, 'same registry identity');
  assert.match(ah.tmux('capture-pane', '-p', '-t', id), /marker-42/, 'scrollback intact');
});

test('killing a session ends it in the registry; resume brings it back with the same id', async () => {
  const { id, uid } = (await http(ah, 'POST', '/api/windows', { cookie, body: { preset: 'shell', cwd: `${ah.dir}/files`, label: 'phoenix' } })).json();
  assert.equal((await http(ah, 'DELETE', `/api/windows/${encodeURIComponent(id)}`, { cookie })).status, 200);
  await until(async () => (await http(ah, 'GET', '/api/state', { cookie })).json().history.some((h: any) => h.ref === uid), 8000, 'ended in history');
  const resumed = await http(ah, 'POST', `/api/sessions/${uid}/resume`, { cookie, body: {} });
  assert.equal(resumed.status, 201, resumed.body);
  assert.equal(resumed.json().uid, uid);
});

test('concurrent resumes create one window with the original identity', async () => {
  const { id, uid } = (await http(ah, 'POST', '/api/windows', { cookie, body: { preset: 'shell', cwd: `${ah.dir}/files`, label: 'one-resume' } })).json();
  await http(ah, 'DELETE', `/api/windows/${encodeURIComponent(id)}`, { cookie });
  await until(async () => (await http(ah, 'GET', '/api/state', { cookie })).json().history.some((h: any) => h.ref === uid), 8000, 'ended');
  const results = await Promise.all(Array.from({ length: 4 }, () => http(ah, 'POST', `/api/sessions/${uid}/resume`, { cookie, body: {} })));
  for (const result of results) assert.ok(result.status === 200 || result.status === 201, result.body);
  assert.equal(new Set(results.map((r) => r.json().id)).size, 1);
  await until(async () => (await http(ah, 'GET', '/api/state', { cookie })).json().windows.filter((w: any) => w.uid === uid).length === 1, 5000, 'one window');
});

test('concurrent shell sends keep each paste and Enter together', async () => {
  const { id, uid } = (await http(ah, 'POST', '/api/windows', { cookie, body: { preset: 'shell', cwd: `${ah.dir}/files`, label: 'serial-input' } })).json();
  const results = await Promise.all(['first', 'second'].map((marker) => http(ah, 'POST', `/api/sessions/${uid}/send`, {
    cookie, body: { text: `echo ${marker}-$(printf isolated)`, enter: true },
  })));
  for (const result of results) assert.equal(result.status, 200, result.body);
  await until(() => {
    const lines = ah.tmux('capture-pane', '-p', '-t', id).split('\n');
    return lines.includes('first-isolated') && lines.includes('second-isolated');
  }, 5000, 'two separately executed commands');
});

test('typing after a touch scroll back reaches the prompt whole; copy mode you entered keeps its keys', async () => {
  const created = await http(ah, 'POST', '/api/windows', { cookie, body: { preset: 'shell', cwd: `${ah.dir}/files`, label: 'scrolled' } });
  assert.equal(created.status, 201, created.body);
  const { id } = created.json();
  const v = viewer(id, 80, 12);
  await v.opened;
  v.ws.send(JSON.stringify({ t: 'i', d: 'seq 1 60\r' }));
  await until(() => v.seen().includes('60'), 5000, 'history to scroll');
  const inMode = () => ah.tmux('display', '-p', '-t', id, '#{pane_in_mode}').trim();

  // A finger drags the history down: copy mode, scrolled back.
  v.ws.send(JSON.stringify({ t: 's', n: 20, c: 1, r: 1 }));
  await until(() => inMode() === '1', 5000, 'scrolled back');
  // Typed right away, every key reaches the shell: none goes to copy mode as a command.
  v.ws.send(JSON.stringify({ t: 'i', d: 'echo typed-$((6*7))' }));
  v.ws.send(JSON.stringify({ t: 'i', d: '\r' }));
  await until(() => v.seen().includes('typed-42'), 5000, 'the whole line ran');
  assert.equal(inMode(), '0');

  // Copy mode entered some other way (prefix [) isn't this viewer's to leave.
  ah.tmux('copy-mode', '-t', id);
  v.ws.send(JSON.stringify({ t: 'i', d: 'k' }));
  await sleep(300);
  assert.equal(inMode(), '1', 'still in the copy mode you entered');
  ah.tmux('send-keys', '-t', id, '-X', 'cancel');
  v.ws.close();
});

test('a viewer that closes while attaching leaves no tmux client or presence behind', async () => {
  const created = await http(ah, 'POST', '/api/windows', { cookie, body: { preset: 'shell', cwd: `${ah.dir}/files`, label: 'blink' } });
  assert.equal(created.status, 201, created.body);
  const { id } = created.json();
  const before = viewerSessions().length;
  // A quick tab switch: the socket closes the moment it opens, mid-attach.
  for (let i = 0; i < 10; i++) {
    const ws = new WebSocket(`ws://127.0.0.1:${ah.port}/ws/${encodeURIComponent(id)}?cols=80&rows=24&device=Blink`, { headers: { cookie, host: `localhost:${ah.port}` }, origin: `http://localhost:${ah.port}` });
    ws.on('error', () => {});
    ws.once('open', () => ws.close());
    await new Promise((r) => ws.once('close', r));
  }
  await until(() => viewerSessions().length === before, 8000, 'no viewer session outlives its socket');
  // The state is that of the last pass, which may be from before any of them opened, or from
  // before the last of them was let go. A viewer that stays, once shown, is a pass from after all
  // of those closed; from then on it's shown alone, or one of them was never let go.
  const devices = async () => (await http(ah, 'GET', '/api/state', { cookie })).json().windows.find((w: any) => w.id === id).devices as string[];
  const stays = viewer(id);
  await stays.opened;
  await until(async () => (await devices()).includes('Test'), 8000, 'the viewer that stays is shown');
  await until(async () => JSON.stringify(await devices()) === '["Test"]', 8000, 'nobody else shown as watching');
  stays.ws.close();
  await until(async () => (await devices()).length === 0, 8000, 'nobody is shown once it closes too');
});

test("a session whose last window closes as a new one is made is made again, not a 500", async () => {
  // The race, made certain: ah sees the session, and by the time it asks tmux for a window
  // in it, the session's last window has closed and tmux took the session with it. A tmux
  // first on this host's PATH closes it at exactly that moment, then runs the real one.
  const real = execFileSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim();
  const shims = mkdtempSync(join(tmpdir(), 'ah-tmux-shim-'));
  writeFileSync(join(shims, 'tmux'), `#!/bin/sh\ncase " $* " in *" new-window "*" =vanish: "*) ${real} kill-session -t =vanish ;; esac\nexec ${real} "$@"\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${shims}:${path}`;
  let racing: Ah | undefined;
  try {
    racing = await startAh({ auth: { mode: 'off' } });
    racing.tmux('new-session', '-d', '-s', 'vanish', '-n', 'last');
    const made = await http(racing, 'POST', '/api/windows', { body: { preset: 'shell', session: 'vanish', label: 'after' } });
    assert.equal(made.status, 201, made.body);
    assert.match(racing.tmux('list-windows', '-t', '=vanish', '-F', '#{window_name}'), /^after$/m);
  } finally {
    process.env.PATH = path;
    if (racing) await cleanup(racing);
    rmSync(shims, { recursive: true, force: true });
  }
});
