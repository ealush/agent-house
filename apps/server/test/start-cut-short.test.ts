// ah stopped in the middle of a start, by a restart or killed: the same start asked again was a second
// session beside a bare shell, or was said to have started with no agent in it, its first message
// waiting for good (found 2026-12-26). tmux is held at each of the two moments, so it's the same every time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanup, http, sleep, until } from './helpers.ts';
import { launch, say, startBed, windows } from './fake-agents.ts';

/** A host whose tmux is held at `moment`: right after a window is opened, or before its agent's line is typed. It never goes on, or does after two seconds. */
async function bed(moment: 'opened' | 'line', goesOn = false) {
  const bin = mkdtempSync(join(tmpdir(), 'ah-held-'));
  const [on, there] = [join(bin, 'on'), join(bin, 'there')];
  const real = execFileSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim();
  const held = `touch '${there}'; ${goesOn ? 'sleep 2' : 'exec sleep 5'}`;
  const hold = moment === 'opened' ? `*" source-file "*) '${real}' "$@"; ${held}; exit ;;` : `*" send-keys "*" -l "*) ${held} ;;`;
  writeFileSync(join(bin, 'tmux'), `#!/bin/sh\nif [ -e '${on}' ]; then case " $* " in ${hold} esac; fi\nexec '${real}' "$@"\n`);
  chmodSync(join(bin, 'tmux'), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  const ah = await startBed().finally(() => (process.env.PATH = path));
  const panes = () => ah.tmux('list-windows', '-a', '-F', '#{window_id} #{session_name}').trim().split('\n').filter((l) => l && !l.includes('_harness')).length;
  const body = () => ({ preset: 'claude', cwd: ah.project, worktree: false, label: 'Count the boats', requestId: randomUUID() });
  /** Starts one, and stops ah there; the start's request, to be asked again. */
  const cut = async (signal: NodeJS.Signals) => {
    writeFileSync(on, '');
    const asked = body();
    const answer = http(ah, 'POST', '/api/windows', { body: asked }).then((r) => r.status, () => 'none');
    await until(async () => existsSync(there), 15_000, 'tmux held');
    ah.proc.kill(signal);
    assert.equal(await answer, 'none', 'nobody heard what became of it');
    rmSync(on);
    return asked;
  };
  const again = async () => {
    const next = await ah.restart();
    Object.assign(ah, { port: next.port, proc: next.proc });
  };
  return { ah, panes, body, cut, again, on, there };
}

for (const moment of ['opened', 'line'] as const)
  test(`a start ah was killed in (${moment}) never was: said so, nothing of it left, and Start again makes one`, { timeout: 90_000 }, async () => {
    const { ah, panes, cut, again } = await bed(moment);
    try {
      const [had, before] = [new Set((await windows(ah)).map((w) => w.uid)), panes()];
      const asked = await cut('SIGKILL');
      assert.equal(panes(), before + 1, 'its window was open');
      await again();
      const ask = (requestId: string) => http(ah, 'POST', '/api/windows', { body: { ...asked, requestId } });
      const r = await ask(asked.requestId);
      assert.deepEqual([r.status, r.json()], [503, { error: 'ah stopped before this started', code: 'never_started' }]);
      assert.equal(panes(), before, 'its window went');
      const state = (await http(ah, 'GET', '/api/state')).json();
      assert.deepEqual(state.windows.filter((w: any) => !had.has(w.uid)), []);
      assert.deepEqual(state.history.filter((h: any) => h.title === asked.label), [], 'nor is it listed as one that ended');
      const made = await ask(randomUUID());
      assert.equal(made.status, 201, made.body);
      await until(async () => (await windows(ah)).some((w) => w.uid === made.json().uid && w.agent === 'claude'), 15_000, 'its agent');
      assert.equal(panes(), before + 1, 'one session');
    } finally {
      await cleanup(ah);
    }
  });

for (const moment of ['opened', 'line'] as const)
  test(`an ordinary stop (${moment}) finishes the start it's in, and answers it`, { timeout: 90_000 }, async () => {
    const { ah, panes, body, again, on, there } = await bed(moment, true);
    try {
      const before = panes();
      writeFileSync(on, '');
      const asked = body();
      const answer = http(ah, 'POST', '/api/windows', { body: asked });
      await until(async () => existsSync(there), 15_000, 'tmux held');
      ah.proc.kill('SIGTERM');
      const r = await answer;
      assert.equal(r.status, 201, r.body);
      rmSync(on);
      await again();
      assert.equal(panes(), before + 1);
      await until(async () => (await windows(ah)).some((w) => w.uid === r.json().uid && w.agent === 'claude'), 15_000, 'its agent');
      assert.equal((await http(ah, 'POST', '/api/windows', { body: asked })).json().uid, r.json().uid, 'asked again, the same one');
    } finally {
      await cleanup(ah);
    }
  });

/** A start on its way as ah is told to stop: its connection is open, its words not all there yet. */
function onItsWay(ah: { port: number }, path: string, body: object) {
  const text = JSON.stringify(body);
  const req = request({ host: '127.0.0.1', port: ah.port, method: 'POST', path, agent: false, headers: { host: `localhost:${ah.port}`, origin: `http://localhost:${ah.port}`, 'x-ah': '1', 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) } });
  const answer = new Promise<{ status: number; body: any }>((resolve, reject) => {
    req.on('error', reject);
    req.on('response', (res) => {
      let said = '';
      res.on('data', (d) => (said += d));
      res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(said) }));
    });
  });
  req.write(text.slice(0, 1));
  return () => (req.end(text.slice(1)), answer);
}

test('ah killed while a project’s hook runs for a new checkout: the next one ends the hook, and nothing of it is left', { timeout: 90_000 }, async () => {
  const ah = await startBed();
  const git = (...a: string[]) => execFileSync('git', ['-C', ah.project, ...a], { encoding: 'utf8' }).trim();
  try {
    const [pids, slow] = [join(ah.dir, 'pids'), join(ah.dir, 'slow')];
    mkdirSync(join(ah.project, '.git', 'hooks'), { recursive: true });
    writeFileSync(join(ah.project, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\n[ -e '${slow}' ] || exit 0\necho half >half\nsleep 300 &\necho $$ $! >'${pids}'\nwait\n`, { mode: 0o755 });
    writeFileSync(slow, '');
    const [branches, trees] = [git('branch'), git('worktree', 'list')];
    const asked = { preset: 'claude', cwd: ah.project, worktree: true, label: 'Count the boats', requestId: randomUUID() };
    const answer = http(ah, 'POST', '/api/windows', { body: asked }).then((r) => r.status, () => 'none');
    await until(() => existsSync(pids) && readFileSync(pids, 'utf8').trim(), 15_000, 'its hook runs');
    ah.proc.kill('SIGKILL');
    assert.equal(await answer, 'none');
    const runs = () => readFileSync(pids, 'utf8').trim().split(' ').filter((pid) => { try { process.kill(Number(pid), 0); return true; } catch { return false; } });
    assert.equal(runs().length, 2, 'it runs on');
    rmSync(slow);
    const next = await ah.restart();
    Object.assign(ah, { port: next.port, proc: next.proc });
    await until(() => !runs().length, 10_000, 'the hook ended');
    await until(() => git('worktree', 'list') === trees && git('branch') === branches, 10_000, 'nothing of it left');
    assert.deepEqual((await http(ah, 'GET', '/api/checkouts')).json().checkouts.filter((c: any) => c.kind === 'worktree'), []);
    assert.equal((await http(ah, 'POST', '/api/windows', { body: asked })).json().code, 'never_started');
    const made = await http(ah, 'POST', '/api/windows', { body: { ...asked, requestId: randomUUID() } });
    assert.equal(made.status, 201, made.body);
  } finally {
    await cleanup(ah);
  }
});

test('a cleaned-up session resumed as soon as ah is back, which was stopped as it made its checkout again: it has it, whole', { timeout: 120_000 }, async () => {
  const ah = await startBed();
  const git = (...a: string[]) => execFileSync('git', a, { encoding: 'utf8' }).trim();
  try {
    const [began, slow, hook] = [join(ah.dir, 'began'), join(ah.dir, 'slow'), join(ah.project, '.git', 'hooks', 'post-checkout')];
    const one = await launch(ah, 'claude', ah.project, 'One');
    await say(ah, one.uid, 'hello');
    await http(ah, 'POST', `/api/sessions/${one.uid}/terminate`);
    await until(async () => !(await windows(ah)).some((w) => w.uid === one.uid), 10_000, 'ended');
    const { checkouts } = (await http(ah, 'GET', '/api/checkouts')).json();
    const gone = await http(ah, 'DELETE', `/api/checkouts/${checkouts.find((c: any) => c.path === one.cwd).id}`);
    assert.deepEqual([gone.status, existsSync(one.cwd)], [200, false], gone.body);
    // One that takes its time to end: what it left is cleared well after ah listens.
    mkdirSync(join(hook, '..'), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\n[ -e '${slow}' ] || exit 0\ntrap '' TERM\necho x >>'${began}'\nfor i in $(seq 40); do sleep 1; done\n`, { mode: 0o755 });
    writeFileSync(slow, '');
    const answer = http(ah, 'POST', `/api/sessions/${one.uid}/resume`).then((r) => r.status, () => 'none');
    await until(() => existsSync(began), 15_000, 'its hook runs');
    ah.proc.kill('SIGKILL');
    assert.equal(await answer, 'none');
    rmSync(slow);
    const next = await ah.restart();
    Object.assign(ah, { port: next.port, proc: next.proc });
    const back = await http(ah, 'POST', `/api/sessions/${one.uid}/resume`);
    assert.equal(back.status, 201, back.body);
    // Past the time its clearing takes.
    await new Promise((r) => setTimeout(r, 5000));
    const w = (await windows(ah)).find((x) => x.uid === one.uid);
    assert.deepEqual([w?.cwd, existsSync(join(one.cwd, '.git'))], [one.cwd, true]);
    assert.equal(git('-C', one.cwd, 'status', '--porcelain'), '');
    assert.doesNotMatch(git('-C', ah.project, 'worktree', 'list', '--porcelain'), /^locked/m);
  } finally {
    await cleanup(ah);
  }
});

test('while ah stops, nothing new is started, and the one under way is still the one asked again', { timeout: 90_000 }, async () => {
  const { ah, panes, body, on, there } = await bed('line', true);
  try {
    const [first, other] = [body(), body()];
    const [another, same, back] = [onItsWay(ah, '/api/windows', other), onItsWay(ah, '/api/windows', first), onItsWay(ah, '/api/sessions/nobody/relaunch', {})];
    await sleep(200);
    const before = panes();
    writeFileSync(on, '');
    const answer = http(ah, 'POST', '/api/windows', { body: first });
    await until(async () => existsSync(there), 15_000, 'tmux held');
    ah.proc.kill('SIGTERM');
    await until(async () => ah.log().includes('shutting down'), 5000, 'it is stopping');
    const no = { status: 503, body: { error: 'ah is stopping: nothing was started. Start it again in a moment.', code: 'never_started' } };
    const asked = same();
    assert.deepEqual(await another(), no);
    assert.deepEqual(await back(), no);
    const [one, again] = [await answer, await asked];
    assert.deepEqual([one.status, again.status, again.body.uid], [201, 201, one.json().uid]);
    assert.equal(panes(), before + 1, 'one session');
  } finally {
    await cleanup(ah);
  }
});

test('told to stop twice, ah goes at once', { timeout: 60_000 }, async () => {
  const { ah, body, on, there } = await bed('line');
  try {
    writeFileSync(on, '');
    const answer = http(ah, 'POST', '/api/windows', { body: body() }).catch(() => null);
    await until(async () => existsSync(there), 15_000, 'tmux held');
    ah.proc.kill('SIGINT');
    await until(async () => ah.log().includes('shutting down'), 5000, 'it is stopping');
    assert.equal(ah.proc.exitCode, null, 'it waits for the start');
    const gone = once(ah.proc, 'exit');
    const at = Date.now();
    ah.proc.kill('SIGINT');
    assert.equal((await gone)[0], 1);
    assert.ok(Date.now() - at < 1500, `gone after ${Date.now() - at} ms`);
    await answer;
  } finally {
    await cleanup(ah);
  }
});

type Touch = (ah: Awaited<ReturnType<typeof bed>>['ah'], id: string) => Promise<() => void>;
const nothing = () => {};
const touches: Record<string, Touch> = {
  'something runs in it': async (ah, id) => {
    ah.tmux('send-keys', '-t', id, 'sleep 300', 'Enter');
    await until(async () => ah.tmux('display-message', '-p', '-t', id, '#{pane_current_command}').trim() === 'sleep', 10_000, 'it runs');
    return nothing;
  },
  'a line typed, not sent': async (ah, id) => {
    await sleep(4000);
    ah.tmux('send-keys', '-t', id, '-l', 'half a thought');
    return nothing;
  },
  'a terminal open on it': async (ah, id) => {
    const { TMUX: _, ...env } = ah.env;
    const terminal = spawn('tmux', ['-S', ah.tmux('display-message', '-p', '#{socket_path}').trim(), '-C', 'attach', '-t', id], { env, stdio: ['pipe', 'ignore', 'ignore'] });
    await until(async () => ah.tmux('display-message', '-p', '-t', id, '#{window_active_clients}').trim() === '1', 10_000, 'it is open');
    return () => void terminal.kill();
  },
};
for (const [how, touch] of Object.entries(touches))
  test(`the shell a killed start left stays once it's somebody's: ${how}`, { timeout: 90_000 }, async () => {
    const { ah, panes, cut, again } = await bed('line');
    let end = nothing;
    try {
      const before = panes();
      const asked = await cut('SIGKILL');
      const id = ah.tmux('list-windows', '-a', '-F', '#{window_id} #{window_name}').split('\n').find((l) => l.includes(asked.label))!.split(' ')[0];
      end = await touch(ah, id);
      await again();
      await sleep(500);
      assert.equal(panes(), before + 1, 'still there');
      const r = await http(ah, 'POST', '/api/windows', { body: asked });
      assert.equal(r.json().code, 'never_started', 'and still no start of yours');
    } finally {
      end();
      await cleanup(ah);
    }
  });
