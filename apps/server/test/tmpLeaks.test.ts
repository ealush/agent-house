// Test runs leave nothing in /tmp: not when they pass, not when they fail, not when Ctrl-C
// ends them, nor when they're killed outright. Each run below gets a TMPDIR of its own, so what's left in it is what that
// run leaked (other runs on this machine share /tmp, and its per-user quota: 3,300 leaked
// dirs, 5 GB, blocked every other run on 2026-12-03).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { until } from './helpers.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const LEAKY = 'test/fixtures/leaky-suite.ts';
// Loaded the way `pnpm test` loads it into every test file (scratch.ts, by --import).
const preload = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts.test.match(/--import \S+/g) ?? []).flatMap((f: string) => f.split(' '));

function run(args: string[], env: Record<string, string> = {}, interrupt?: () => boolean, end: (runner: number) => void = (runner) => process.kill(-runner, 'SIGINT')) {
  const tmp = mkdtempSync(join(tmpdir(), 'run-'));
  // A runner of its own, not a file of this one's.
  const runEnv: NodeJS.ProcessEnv = { ...process.env, ...env, TMPDIR: tmp };
  delete runEnv.NODE_TEST_CONTEXT;
  // Its own process group, as a terminal's Ctrl-C reaches the runner and every test file.
  const proc = spawn(process.execPath, [...preload, '--test', '--test-concurrency=1', ...args], {
    cwd: root,
    detached: true,
    env: runEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  proc.stdout.on('data', (d) => (out += d));
  proc.stderr.on('data', (d) => (out += d));
  const ended = new Promise<number | null>((resolve) => proc.on('exit', (code) => resolve(code)));
  if (interrupt) {
    const poll = setInterval(() => {
      if (interrupt()) {
        clearInterval(poll);
        end(proc.pid!);
      }
    }, 100);
    void ended.then(() => clearInterval(poll));
  }
  return ended.then(async (code) => {
    // The runner can end before its test files have: what's left is read once every process
    // of the run has.
    await until(() => !running(-proc.pid!), 15_000, "the run's processes to end");
    return { code, out, left: readdirSync(tmp) };
  });
}

const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// Ended: no such process, or one only waiting for its parent to read its exit (Z).
const gone = (pid: number) => {
  try {
    return execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).trim().startsWith('Z');
  } catch {
    return true;
  }
};

test('suites that pass leave nothing in TMPDIR', { timeout: 60_000 }, async () => {
  // Hosts (startAh) and unit tests' own folders (ah-spaces-).
  const r = await run(['server/spaces.test.ts', 'test/env.test.ts', 'test/locale.test.ts']);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.left, [], 'left in TMPDIR');
});

test('a suite that fails with its host running leaves nothing: no folder, daemon or tmux server', { timeout: 60_000 }, async () => {
  const mark = join(mkdtempSync(join(tmpdir(), 'mark-')), 'mark.json');
  // As `pnpm test` runs it: the host it forgot doesn't keep the file running once its tests
  // are done (the helpers' after hook), so it ends by itself, not at Ctrl-C or the job's timeout.
  const r = await run([LEAKY], { LEAKY: 'fail', LEAKY_MARK: mark });
  assert.notEqual(r.code, 0, 'the suite failed');
  const { dir, daemon, tmux } = JSON.parse(readFileSync(mark, 'utf8'));
  assert.deepEqual(r.left, [], 'left in TMPDIR');
  assert.equal(existsSync(dir), false);
  await until(() => gone(daemon) && gone(tmux), 5000, 'its daemon and tmux server to end');
});

test('Ctrl-C mid-run leaves nothing: no folder, daemon or tmux server', { timeout: 60_000 }, async () => {
  const mark = join(mkdtempSync(join(tmpdir(), 'mark-')), 'mark.json');
  const r = await run([LEAKY], { LEAKY: 'hang', LEAKY_MARK: mark }, () => existsSync(mark));
  const { dir, daemon, tmux } = JSON.parse(readFileSync(mark, 'utf8'));
  assert.deepEqual(r.left, [], 'left in TMPDIR');
  assert.equal(existsSync(dir), false);
  await until(() => gone(daemon) && gone(tmux), 5000, 'its daemon and tmux server to end');
});

// Nothing in the test's own process can tidy up then. A page test's browser library listens to SIGTERM and only closes its
// browser: a time limit on such a run left its host, with 200 stand-in agents, more than once (575 processes on 2026-12-27).
for (const [how, end] of [
  ['a time limit, while something else in the test listens to its signal', (runner) => process.kill(-runner, 'SIGTERM')],
  ['kill -9 of the runner alone', (runner) => process.kill(runner, 'SIGKILL')],
  ['kill -9 of the runner and its test', (runner) => process.kill(-runner, 'SIGKILL')],
] as [string, (runner: number) => void][])
  test(`${how} leaves nothing: no folder, daemon or tmux server`, { timeout: 60_000 }, async () => {
    const mark = join(mkdtempSync(join(tmpdir(), 'mark-')), 'mark.json');
    let group = 0;
    const ended = run([LEAKY], { LEAKY: 'deaf', LEAKY_MARK: mark }, () => existsSync(mark), (runner) => end((group = runner)));
    await until(() => existsSync(mark), 30_000, 'its host');
    const { scratch, daemon, tmux } = JSON.parse(readFileSync(mark, 'utf8'));
    try {
      await ended;
      await until(() => gone(daemon) && gone(tmux) && !existsSync(scratch), 10_000, 'its daemon, its tmux server and its folder to go');
    } finally {
      for (const pid of [daemon, tmux]) if (!gone(pid)) process.kill(pid, 'SIGKILL');
      if (group && running(-group)) process.kill(-group, 'SIGKILL');
    }
  });
