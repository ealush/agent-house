// A test file's own temporary directory. Loaded into every test file's process before the
// file itself, by `node --import ./test/scratch.ts --test` (package.json, mise.toml, CI):
// everything the file makes with os.tmpdir() — databases, repositories, worktrees beside
// them, the servers it starts — lands in one directory, removed when the file's tests end.
// (The runner's own process doesn't load it: Node runs --import only in its test files.)
// Unit tests used to leave a database or a folder in /tmp per test, per run (11,000 of them
// on a busy day; 3,300 dirs and 5 GB on 2026-12-03, from files that didn't import this),
// filling a tmpfs other runs share. test/tmpLeaks.test.ts runs real suites and checks.
import { mkdtempSync, readdirSync, rmSync, writeFileSync, type Dirent } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A tmux socket's path can be 103 characters on macOS, and its own temporary directory
// (/private/var/folders/…) takes 50 of them: a host a few folders down then can't start tmux.
// By its real name: /tmp is a link there, and what git and a shell say of a folder isn't a link.
const dir = mkdtempSync(join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'ah-unit-'));
process.env.TMPDIR = dir;
export const scratch = dir;
// Git as on a machine nobody has set up: without the developer's own name, signing key, hooks or default branch, and it says so
// rather than make a name up. A commit without an identity of its own passed here for weeks and fell on every other machine.
process.env.GIT_CONFIG_GLOBAL = join(dir, 'gitconfig');
process.env.GIT_CONFIG_SYSTEM = '/dev/null';
writeFileSync(process.env.GIT_CONFIG_GLOBAL, '[user]\n\tuseConfigOnly = true\n');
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

// None of that runs in a process killed outright, nor in one whose signal something else listens to without ending it (a page
// test's browser library, for SIGTERM: it closes its browser and no more). So a shell of its own waits for the end of this
// process, whatever ended it: the pipe it reads closes then. Each line of it is a host: its daemon and its tmux socket.
const GUARD = `
dir=$1; shift
born() { ps -o lstart= -p "$1" 2>/dev/null; }
tree() { for one in $(ps -A -o pid=,ppid= | awk -v of="$1" '$2 == of { print $1 }'); do tree "$one"; echo "$one"; done; }
while read -r pid socket; do set -- "$@" "$pid" "$(born "$pid")" "$socket"; done
[ -e "$dir" ] || exit 0 # torn down as it ended
hosts=$#
while [ "$hosts" -gt 0 ]; do
  # Every daemon before any tmux server: its last calls would reach the developer's. Its number may be another's by now.
  if [ -n "$2" ] && [ "$(born "$1")" = "$2" ]; then kill -9 "$1" $(tree "$1") 2>/dev/null; fi
  set -- "$@" "$3"; shift 3; hosts=$((hosts - 3))
done
for socket in "$@"; do tmux -S "$socket" kill-server 2>/dev/null; done
for try in 1 2 3 4 5 6 7 8 9 10; do rm -rf -- "$dir" 2>/dev/null; [ -e "$dir" ] || exit 0; sleep 0.2; done
`;
let guard: ReturnType<typeof spawn> | undefined;
/** Ends this host too, should this process end without its teardown. */
export function guarded(daemon: number, socket: string) {
  if (!guard) {
    const env = { ...process.env };
    delete env.TMUX;
    // In a group of its own, which a signal to the run's doesn't reach; it keeps nothing running.
    guard = spawn('/bin/sh', ['-c', GUARD, 'ah-test-guard', dir], { cwd: '/', env, detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
    guard.on('error', () => {});
    guard.stdin!.on('error', () => {});
    guard.unref();
    (guard.stdin as unknown as { unref(): void }).unref();
  }
  guard.stdin!.write(`${daemon} ${socket}\n`);
}

// A test file whose runner is gone has nobody to tell, and would go on by itself: with a test that waits, for good.
if (process.env.NODE_TEST_CONTEXT) {
  const runner = process.ppid;
  setInterval(() => {
    if (process.ppid === runner) return;
    teardown();
    process.exit(1);
  }, 1000).unref();
}
