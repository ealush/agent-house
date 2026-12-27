// Black-box harness: runs the real server as a child process with throwaway state,
// its own config, and its own tmux server (TMUX_TMPDIR), so tests can never touch
// the developer's real sessions, and every test sees exactly what a client would.
import { atTeardown, guarded } from './scratch.ts';
import { after } from 'node:test';
import { spawn, execFileSync, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { request } from 'node:http';
import { fileURLToPath } from 'node:url';

const MAIN = fileURLToPath(new URL('../server/main.ts', import.meta.url));
export const TAILNET_DNS = 'box.test.ts.net';
export const OWNER = 'owner@example.com';

export type Ah = {
  port: number;
  dir: string;
  env: NodeJS.ProcessEnv;
  proc: ChildProcess;
  log: () => string;
  localToken: () => string;
  tmux: (...args: string[]) => string;
  /** `tmux: false`: no private tmux server started for it first (one may be running already, its socket gone). */
  restart: (o?: { tmux?: boolean }) => Promise<Ah>;
  stop: (signal?: NodeJS.Signals) => Promise<void>;
  /** A sign-in's cookie: set, a request that says nothing of who asks is that person's, and a session's comes with this host's token. */
  you?: string;
  /** The daemon restart() started in the same dir; cleanup stops it before removing the dir. */
  next?: Ah;
};

/**
 * The private tmux server's socket. Always pass it with -S: with TMUX_TMPDIR alone,
 * a dir that's already gone makes tmux fall back to /tmp, the developer's real server
 * (on 2026-11-14 a second cleanup of a restarted bed killed every live session).
 */
const socket = (dir: string) => join(dir, 'tmux', `tmux-${process.getuid!()}`, 'default');

// Every host still running. One a test never cleaned up (it failed first, or Ctrl-C ended
// the run) is stopped when the process ends, by the same steps as cleanup().
const live = new Set<Ah>();
atTeardown(() => {
  for (const ah of live) {
    const started = startedBy(ah);
    try {
      ah.proc.kill('SIGKILL');
    } catch {}
    end(started);
    // Gone before its tmux server and its dir are, or its last tmux calls reach the
    // developer's server (see cleanup).
    const until = Date.now() + 2000;
    while (ah.proc.pid && alive(ah.proc.pid) && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    killTmux(ah);
    rmSync(ah.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
// A host a test never stopped (it threw before its try/finally) would keep the file's process
// up by its child and pipes, so the process never ends and the teardown above never comes: the
// file runs until the job's timeout. Once the file's tests are done no host holds it up. Its own
// after hooks still run, after this one, and stop theirs (stop() holds the process for that);
// what's left the teardown stops as the process ends. Only a host: a timer or a server a test
// forgot still keeps its file running, as it should. Not in a script outside a test runner,
// where after() would start one (the app's integration and demo hosts).
if (process.env.NODE_TEST_CONTEXT)
  after(() => {
    for (const ah of live) {
      ah.proc.unref();
      (ah.proc.stdout as { unref?: () => void } | null)?.unref?.();
      (ah.proc.stderr as { unref?: () => void } | null)?.unref?.();
    }
  });
// A killed child stays a zombie until the event loop reaps it, which a synchronous wait
// never lets happen: dead is gone or Z.
const alive = (pid: number) => {
  try {
    const state = existsSync('/proc') ? readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /s, '')[0] : execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).trim()[0];
    return !!state && state !== 'Z';
  } catch {
    return false;
  }
};
// What a daemon started that's still running (a `gh` or `git` call, a mise shim behind one)
// outlives it otherwise, and writes its folder back after it's gone. Read while the daemon
// still runs: once it's gone they belong to someone else.
const startedBy = (ah: Ah): number[] => {
  if (ah.proc.exitCode !== null || ah.proc.signalCode !== null || !ah.proc.pid) return [];
  let table: string;
  try {
    table = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' });
  } catch {
    return [];
  }
  const children = new Map<number, number[]>();
  for (const line of table.trim().split('\n')) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  }
  const all: number[] = [];
  const walk = (pid: number) => {
    for (const child of children.get(pid) ?? []) {
      all.push(child);
      walk(child);
    }
  };
  walk(ah.proc.pid);
  return all;
};
const end = (pids: number[]) => {
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
};
const killTmux = (ah: Ah) => {
  if (!existsSync(socket(ah.dir))) return;
  try {
    execFileSync('tmux', ['-S', socket(ah.dir), 'kill-server'], { env: ah.env, stdio: 'ignore', timeout: 5000 });
  } catch {}
};

/**
 * An agent that only says back what it's told, as a program of its own at `<dir>/bin/<name>`. Not plain `cat`: every
 * new shell runs the machine's start-up files, some of which run `cat`, and ah took that shell for the agent.
 */
export function echoAgent(dir: string, name: string): string {
  const file = join(dir, 'bin', name);
  mkdirSync(join(dir, 'bin'), { recursive: true });
  writeFileSync(file, '#!/usr/bin/env node\nprocess.stdin.pipe(process.stdout);\n', { mode: 0o755 });
  return file;
}

/** What start-up files run: no name for an agent in a test, whose shells would be taken for it now and then. */
const EVERYDAY = ['cat', 'sed', 'awk', 'grep', 'find', 'xargs', 'tr', 'cut', 'ls', 'id', 'uname', 'tput', 'dircolors', 'sleep'];

/** Starts ah with isolated state. `config` is written to its config.json. */
export async function startAh(config: Record<string, unknown> = {}, dir = mkdtempSync(join(tmpdir(), 'ah-it-')), o: { tmux?: boolean; /** Where it listens: a restart that comes back where it was, as an update's watchdog waits for. */ port?: number } = {}): Promise<Ah> {
  for (const p of (config.presets ?? []) as Array<{ id: string; command?: string; match?: string }>) {
    if (!p.command) continue;
    const taken = EVERYDAY.find((c) => (p.match ? new RegExp(p.match).test(c) : basename(p.command!.split(/\s+/)[0]) === c));
    if (taken) throw new Error(`the agent "${p.id}" of this test goes by \`${taken}\`, which any shell's start-up files may run: give it a name of its own (echoAgent)`);
  }
  const files = join(dir, 'files');
  mkdirSync(join(dir, 'config', 'ah'), { recursive: true });
  mkdirSync(files, { recursive: true });
  mkdirSync(join(dir, 'home'), { recursive: true });
  mkdirSync(join(dir, 'tmux'), { recursive: true, mode: 0o700 });
  // A prompt of two characters, the same everywhere: the machine's own names the host and the
  // folder, and where its length put a command's end in a row's last column, or wrapped the
  // command just before a word a test looks for, that test failed on that machine only.
  for (const f of ['.bashrc', '.bash_profile']) if (!existsSync(join(dir, 'home', f))) writeFileSync(join(dir, 'home', f), "PS1='$ '\n");
  // Never the conformance suite by itself: a stand-in CLI whose version changes under a test is an
  // update to this ah, and it ran the developer's real agents and left their tmux server behind.
  const conformance = { onUpdate: false };
  writeFileSync(join(dir, 'config', 'ah', 'config.json'), JSON.stringify({ defaultSession: 'it', projectRoots: [files], files: { roots: [files] }, conformance, ...config }));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: join(dir, 'home'),
    GROK_HOME: join(dir, 'grok'),
    XDG_DATA_HOME: join(dir, 'data'),
    XDG_CONFIG_HOME: join(dir, 'config'),
    XDG_STATE_HOME: join(dir, 'state'),
    XDG_CACHE_HOME: join(dir, 'cache'),
    TMUX_TMPDIR: join(dir, 'tmux'),
    CLAUDE_CONFIG_DIR: join(dir, 'claude'),
    CODEX_HOME: join(dir, 'codex'),
    AH_TAILNET_DNS: TAILNET_DNS,
    AH_TAILNET_OWNER: OWNER,
    // Never touch the developer's real `tailscale serve` config from a test.
    AH_PREVIEW_PUBLISH: '0',
    // Nor run the developer's real agent CLIs to read their versions.
    AH_HARNESS_CHECK: process.env.AH_HARNESS_CHECK ?? '0',
    TMUX: '',
  };
  delete env.TMUX;
  delete env.AH_PORT;
  delete env.AH_HOST;

  // Start the private tmux server ourselves, without the developer's tmux.conf, so
  // tests behave the same on every machine (and an old tmux doesn't choke on new options).
  if (o.tmux !== false) {
    try {
      // In its own folder: from the checkout the tests run in, ah found the developer's repository
      // and read the status of every worktree of it, seconds of git, while a test was timing it.
      execFileSync('tmux', ['-f', '/dev/null', 'new-session', '-d', '-s', '_harness', '-c', join(dir, 'home')], { env, stdio: 'ignore' });
    } catch {
      // already running (restart of the same dir)
    }
  }

  const proc = spawn(process.execPath, [MAIN, '--port', String(o.port ?? 0)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  if (proc.pid) guarded(proc.pid, socket(dir));
  let out = '';
  proc.stdout!.on('data', (d) => (out += d));
  proc.stderr!.on('data', (d) => (out += d));
  const port = await new Promise<number>((resolve, reject) => {
    // Its own line, or its exit, ends the wait; this only ends one that says neither. A machine
    // running several suites has taken more than 15 s to get to that line.
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      reject(new Error(`ah didn't start:\n${out}`));
    }, 60_000);
    const check = () => {
      const m = out.match(/ah listening on http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    };
    proc.stdout!.on('data', check);
    proc.on('exit', (code) => reject(new Error(`ah exited (${code}):\n${out}`)));
  });

  const ah: Ah = {
    port,
    dir,
    env,
    proc,
    log: () => out,
    localToken: () => readFileSync(join(dir, 'state', 'ah', 'local-token'), 'utf8').trim(),
    tmux: (...args) => execFileSync('tmux', ['-S', socket(dir), ...args], { env, encoding: 'utf8' }),
    restart: async (ro = {}) => {
      await ah.stop();
      ah.next = await startAh(config, dir, ro);
      return ah.next;
    },
    stop: (signal = 'SIGTERM') =>
      new Promise((resolve) => {
        if (proc.exitCode !== null || proc.signalCode) return resolve();
        proc.ref(); // waited for, even once let go of (the after hook above)
        proc.once('exit', () => resolve());
        proc.kill(signal);
      }),
  };
  live.add(ah);
  return ah;
}

/** Kills the test's private tmux server and the daemon, then removes its state. */
export async function cleanup(ah: Ah) {
  // Every daemon on this dir first: one still running after its dir is removed sends
  // its own tmux calls to the developer's server.
  for (let x: Ah | undefined = ah; x; x = x.next) {
    const started = startedBy(x);
    await x.stop();
    end(started);
  }
  killTmux(ah);
  // Each run leaves ~200 MB of caches behind otherwise, and /tmp is a tmpfs. An agent
  // the dead server just hung up on can still be writing its last line: retried, as
  // a race with it surfaces as ENOTEMPTY.
  rmSync(ah.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  for (let x: Ah | undefined = ah; x; x = x.next) live.delete(x);
}

export type Res = { status: number; headers: Record<string, string | string[] | undefined>; body: string; json: () => any };

/** Raw HTTP so tests can forge any header (fetch won't let you set Host). */
export function http(
  ah: { port: number; you?: string; localToken?: () => string },
  method: string,
  path: string,
  opts: { headers?: Record<string, string>; body?: unknown; raw?: Buffer | string; cookie?: string; token?: string; host?: string; origin?: string | null; csrf?: boolean } = {},
): Promise<Res> {
  if (ah.you && !opts.cookie && !opts.token) opts = opts.headers?.['x-ah-session'] ? { ...opts, token: ah.localToken!() } : { ...opts, cookie: ah.you };
  const origin = opts.origin === undefined ? `http://localhost:${ah.port}` : opts.origin;
  const headers: Record<string, string> = {
    host: opts.host ?? `localhost:${ah.port}`,
    ...(origin ? { origin } : {}),
    ...(method !== 'GET' && opts.csrf !== false ? { 'x-ah': '1' } : {}),
    ...(opts.cookie ? { cookie: opts.cookie } : {}),
    ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
    ...opts.headers,
  };
  const payload = opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body));
  if (payload !== undefined && opts.body !== undefined) headers['content-type'] = 'application/json';
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: ah.port, method, path, headers, agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body, json: () => JSON.parse(body) }));
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

/** Signs in a "browser" via a master password set through the host token; returns its cookie. */
export async function signIn(ah: Ah, label = 'test device'): Promise<string> {
  const pw = 'correct horse battery staple';
  await http(ah, 'POST', '/api/auth/password', { token: ah.localToken(), body: { password: pw } });
  const res = await http(ah, 'POST', '/api/auth/password/login', { body: { password: pw, label } });
  if (res.status !== 200) throw new Error(`sign-in failed: ${res.status} ${res.body}`);
  const set = res.headers['set-cookie'];
  return String(Array.isArray(set) ? set[0] : set).split(';')[0];
}

const owners = new WeakMap<object, Promise<Call>>();
/** The owner, signed in on a device of their own: who sees, makes and ends sign-ins and tokens. The host's own token doesn't. */
export const asOwner = (ah: Ah): Promise<Call> => {
  const known = owners.get(ah) ?? (async () => ((await http(ah, 'GET', '/api/hello')).json().auth ? { cookie: await signIn(ah, 'owner’s own') } : { token: ah.localToken() }))();
  owners.set(ah, known);
  return known;
};
type Call = NonNullable<Parameters<typeof http>[3]>;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A hookless agent at its prompt: `drawn` on its screen, then idle in a state made after that draw
 * (the window's last output, in tmux's seconds, at the draw or later). Its process is the agent
 * from the moment it runs, and the still screen before it draws anything reads idle after
 * idleAfter; and /api/state is the last pass's, so one from before the draw can still say idle
 * while the next says busy. Under load either passed for "at its prompt". Returns the window.
 */
export async function atPrompt(ah: Ah, uid: string, drawn: RegExp, ms = 15000): Promise<any> {
  const window = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
  const { id } = await until(window, ms, `${uid}'s window`);
  await until(() => drawn.test(ah.tmux('capture-pane', '-p', '-J', '-t', id)), ms, `${uid}'s prompt drawn`);
  const drewAt = Number(ah.tmux('display-message', '-p', '-t', id, '#{window_activity}'));
  return until(async () => {
    const w = await window();
    return w?.agent && w.activity >= drewAt && ['idle', 'attention'].includes(w.status) && w;
  }, ms, `${uid} at its prompt`);
}

/** Polls until `fn` returns truthy, or fails with the last value. */
export async function until<T>(fn: () => Promise<T> | T, ms = 8000, what = 'condition'): Promise<T> {
  const end = Date.now() + ms;
  let last: T;
  do {
    last = await fn();
    if (last) return last;
    await sleep(100);
  } while (Date.now() < end);
  throw new Error(`timed out waiting for ${what} (last: ${JSON.stringify(last!)})`);
}

/** Claude Code's hook names the command it asks permission for, as it draws the request in window `id`. `agent`: the subagent whose it is. */
export function tellsOf(ah: Ah, id: string, command: string, agent?: string): void {
  const [socket, pid, pane] = ah.tmux('display-message', '-p', '-t', id, '#{socket_path} #{pid} #{pane_id}').trim().split(' ');
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../bin/ah-hook.js', import.meta.url)), 'claude'], {
    input: JSON.stringify({ session_id: 'c1', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command }, ...(agent ? { agent_id: agent, agent_type: 'general-purpose' } : {}) }),
    env: { ...process.env, TMUX: `${socket},${pid},0`, TMUX_PANE: pane }, encoding: 'utf8',
  });
  if (r.status !== 0 || r.stdout || r.stderr) throw new Error(`the hook says something, or failed: ${r.status} ${r.stdout}${r.stderr}`);
}
