// A test file's own temporary directory. Loaded into every test file's process before the
// file itself, by `node --import ./test/scratch.ts --test` (package.json, mise.toml, CI):
// everything the file makes with os.tmpdir() — databases, repositories, worktrees beside
// them, the servers it starts — lands in one directory, removed when the file's tests end.
// (The runner's own process doesn't load it: Node runs --import only in its test files.)
// Unit tests used to leave a database or a folder in /tmp per test, per run (11,000 of them
// on a busy day; 3,300 dirs and 5 GB on 2026-12-03, from files that didn't import this),
// filling a tmpfs other runs share. test/tmpLeaks.test.ts runs real suites and checks.
import { mkdtempSync, readdirSync, rmSync, type Dirent } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A tmux socket's path can be 103 characters on macOS, and its own temporary directory
// (/private/var/folders/…) takes 50 of them: a host a few folders down then can't start tmux.
// By its real name: /tmp is a link there, and what git and a shell say of a folder isn't a link.
const dir = mkdtempSync(join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'ah-unit-'));
process.env.TMPDIR = dir;
export const scratch = dir;
// A host's `gh` leaves a process of its own behind to report its use, which writes under the host's
// state folder: after the run had removed it, now and then, and so made it again.
process.env.GH_TELEMETRY = 'false';
// A page test can crash a tab on purpose (CDP's Page.crash), and each crash left a core dump: 2,000
// in a day on a machine with systemd-coredump, pushing out real ones. A limit of exactly 1 has the
// kernel skip a dump it would pipe to a handler; 0 doesn't (core(5)). Every process started from
// here inherits it. AH_TEST_CORES=1 keeps the dumps, to look into a crash that wasn't meant.
if (process.platform === 'linux' && process.env.AH_TEST_CORES !== '1') {
  try {
    execFileSync('prlimit', ['--pid', String(process.pid), '--core=1:1'], { stdio: 'ignore', timeout: 5000 });
  } catch {} // no prlimit here: the dumps stay, the tests don't mind
}

const teardowns: (() => void)[] = [];
/**
 * Runs `fn` as the process ends, before the directory goes (the last added runs first):
 * synchronous, so it runs on a failure, a crash or Ctrl-C as well as at the end.
 */
export function atTeardown(fn: () => void) {
  teardowns.push(fn);
}

let done = false;
function teardown() {
  if (done) return;
  done = true;
  for (const fn of teardowns.reverse()) {
    try {
      fn();
    } catch {}
  }
  killTmuxServers();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

// A tmux server whose socket is in here outlives the directory otherwise, and with its
// TMUX_TMPDIR gone, a tmux call meant for it reaches the developer's real server. Always
// by its own socket (-S) and without $TMUX, never by name.
function killTmuxServers() {
  const sockets: string[] = [];
  // <TMUX_TMPDIR>/tmux-<uid>/<name>, a TMUX_TMPDIR a few folders down (a host's dir/tmux).
  const walk = (at: string, depth: number) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isSocket() && /^tmux-\d+$/.test(at.split('/').at(-1)!)) sockets.push(join(at, e.name));
      else if (e.isDirectory() && depth < 5 && e.name !== 'node_modules' && e.name !== '.git') walk(join(at, e.name), depth + 1);
    }
  };
  walk(dir, 0);
  const env = { ...process.env };
  delete env.TMUX;
  for (const socket of sockets) {
    try {
      execFileSync('tmux', ['-S', socket, 'kill-server'], { env, stdio: 'ignore', timeout: 5000 });
    } catch {}
  }
}

// When the process exits — after every test and every one of the file's own `after`
// hooks. Never earlier: a hook that cleans up after the tests (a tmux server's
// `kill-server` under a TMUX_TMPDIR in here) must still find its directory, or tmux falls
// back to the default socket, the developer's real server.
process.on('exit', teardown);
// Ctrl-C, or a runner that gives up on the file: a signal ends a test process without
// `exit` or its `after` hooks. Tear down, then end by the same signal. A process that
// handles the signal itself (a host script stopping gracefully) exits on its own, and
// `exit` tears down then.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  const onSignal = () => {
    if (process.listenerCount(signal) > 1) return;
    teardown();
    process.removeListener(signal, onSignal);
    process.kill(process.pid, signal);
  };
  process.on(signal, onSignal);
}
