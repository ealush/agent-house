// Process-tree snapshot (Linux /proc; elsewhere `ps`), used to figure out what is actually
// running inside a pane (node-based CLIs all show up as "node" in tmux).
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile, readlink } from 'node:fs/promises';
import { connect, type Socket } from 'node:net';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/**
 * `fg`: the process's group holds its terminal's foreground (a shell at its prompt, or the command it runs).
 * `tty`: its terminal; a command an agent runs in one of its own isn't in front of the agent.
 * `started`: when it began, in the kernel's ticks: with the pid, one process and no later one. Not where only `ps` says.
 */
export type Proc = { pid: number; ppid: number; argv: string[]; fg?: boolean; tty?: string; started?: string };

/**
 * The process tree (parent → children) from each process's stat, without argv: a
 * host runs hundreds of processes and ah only ever reads the argv of those inside
 * its panes, so `withArgv` fills those in. ps fills argv for all of them at once.
 */
export async function procTree(): Promise<Map<number, Proc[]>> {
  const children = new Map<number, Proc[]>();
  let entries: string[];
  try {
    entries = await readdir('/proc');
  } catch {
    return psSnapshot();
  }
  await Promise.all(
    entries.map(async (e) => {
      const pid = Number(e);
      if (!Number.isInteger(pid)) return;
      try {
        const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
        // comm may contain spaces/parens, so parse from the last ')'.
        // After comm: state ppid pgrp session tty_nr tpgid.
        const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
        const ppid = Number(f[1]);
        const list = children.get(ppid) ?? [];
        list.push({ pid, ppid, argv: [], fg: Number(f[5]) > 0 && f[2] === f[5], tty: f[4], started: f[19] });
        children.set(ppid, list);
      } catch {
        // process exited mid-scan
      }
    }),
  );
  return children;
}

/** When process `pid` began: with its number, one process and no later one. Undefined when there's none. */
export async function processStarted(pid: number): Promise<string | undefined> {
  if (existsSync('/proc/self/stat')) {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '');
    // After comm: state first. One that has ended and isn't collected yet has ended.
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return f[0] === 'Z' ? undefined : f[19];
  }
  const { stdout } = await exec('ps', ['-o', 'lstart=', '-p', String(pid)], { env: { ...process.env, LC_ALL: 'C' } }).catch(() => ({ stdout: '' }));
  return stdout.trim() || undefined;
}

/** Reads the argv of every process under `roots` (and of the roots), in place. */
export async function withArgv(children: Map<number, Proc[]>, roots: Iterable<number>): Promise<Map<number, Proc[]>> {
  const want: Proc[] = [];
  const rootSet = new Set(roots);
  for (const list of children.values()) for (const p of list) if (rootSet.has(p.pid)) want.push(p);
  for (const root of rootSet) want.push(...descendants(children, root));
  await Promise.all(
    want.map(async (p) => {
      if (p.argv.length) return;
      try {
        p.argv = (await readFile(`/proc/${p.pid}/cmdline`, 'utf8')).split('\0').filter(Boolean);
      } catch {
        // exited since the tree was read
      }
    }),
  );
  return children;
}

/** The whole tree with every argv (callers that don't know their roots up front). */
export async function snapshot(): Promise<Map<number, Proc[]>> {
  const tree = await procTree();
  return withArgv(tree, [0]); // pid 0 is the parent of init and kthreadd: everything
}

/**
 * A command line split at its spaces, with the program's own path whole again: "/Users/me/Library/Application
 * Support/…/claude" is one program, "/usr/bin/vim docs/claude" is vim. The files that are there tell them apart.
 */
export function programWhole(words: string[], there: (path: string) => boolean = existsSync): string[] {
  if (!words[0]?.startsWith('/') || !words.slice(1, 8).some((x) => x.includes('/')) || there(words[0])) return words;
  for (let i = 2; i <= Math.min(words.length, 8); i++) {
    const path = words.slice(0, i).join(' ');
    if (there(path)) return [path, ...words.slice(i)];
  }
  return words;
}

/**
 * Without /proc (macOS): `ps`, whose command column is the argv joined by spaces, so an
 * argument with a space in it splits in two. The terminal is asked for by number (`tdev`): its name (`tty`) is looked up for
 * every process, which took the list from 50 ms to 1.7 s on a busy Mac, and every pass of the server waits for it.
 */
async function psSnapshot(): Promise<Map<number, Proc[]>> {
  const children = new Map<number, Proc[]>();
  let out: string;
  try {
    ({ stdout: out } = await promisify(execFile)('ps', ['-axww', '-o', 'pid=,ppid=,pgid=,tpgid=,tdev=,command='], { maxBuffer: 16 * 1024 * 1024 }));
  } catch {
    return children;
  }
  for (const row of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s+(.*)$/.exec(row);
    if (!m) continue;
    const [pid, ppid, pgid, tpgid] = [m[1], m[2], m[3], m[4]].map(Number);
    const list = children.get(ppid) ?? [];
    list.push({ pid, ppid, argv: programWhole(m[6].split(' ').filter(Boolean)), fg: tpgid > 0 && pgid === tpgid, tty: m[5] });
    children.set(ppid, list);
  }
  return children;
}

export function descendants(children: Map<number, Proc[]>, root: number, includeRoot = false): Proc[] {
  const proc = includeRoot ? [...children.values()].flat().find((p) => p.pid === root) : undefined;
  const out: Proc[] = proc ? [proc] : [];
  const stack = [root];
  const seen = new Set([root]);
  while (stack.length) {
    const pid = stack.pop()!;
    for (const child of children.get(pid) ?? []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      out.push(child);
      stack.push(child.pid);
    }
  }
  return out;
}

/** A socket some process listens on that a browser on this machine can reach. `owner`: its inode, or its process where only lsof says. */
export type Bound = { owner: string; host: string; port: number };

/** A port a session listens on, and the addresses that lead to it and to nothing else's. */
export type Listener = { port: number; at: string[] };

/** Addresses in /proc/net/tcp{,6} that a browser on this machine can reach (any, or loopback). */
const REACHABLE: Record<string, string> = {
  '00000000': '0.0.0.0',
  '0100007F': '127.0.0.1',
  '00000000000000000000000000000000': '::',
  '00000000000000000000000001000000': '::1',
  '0000000000000000FFFF00000100007F': '127.0.0.1', // ::ffff:127.0.0.1
};

/** Parses /proc/net/tcp{,6}: the listening sockets. */
export function listeningSockets(table: string): Bound[] {
  const out: Bound[] = [];
  for (const line of table.split('\n').slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f.length < 10 || f[3] !== '0A') continue; // 0A = LISTEN
    const [addr, port] = f[1].split(':');
    if (REACHABLE[addr]) out.push({ owner: f[9], host: REACHABLE[addr], port: parseInt(port, 16) });
  }
  return out;
}

/**
 * What lsof prints for `args`, or null when it couldn't look. Nothing found is an exit code 1 and no
 * error; so is an answer less what it was asked for and didn't find. macOS keeps it out of a service's PATH.
 */
export async function lsof(args: string[], bin = process.platform === 'darwin' ? '/usr/sbin/lsof' : 'lsof', timeout = 10_000): Promise<string | null> {
  return exec(bin, ['-w', '-nP', ...args], { maxBuffer: 16 * 1024 * 1024, timeout }).then((r) => r.stdout, (err: { code?: unknown; stdout?: string; stderr?: string }) => (err.code === 1 && !err.stderr?.trim() ? (err.stdout ?? '') : null));
}

/** The names in `lsof -Fn`, as they are: without a locale (a service has none) it spells what isn't ASCII in hex. */
export function lsofNames(text: string): string[] {
  const told: Record<string, string> = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
  const plain = (s: string) => Buffer.from(Buffer.from(s).toString('latin1').replace(/\\(?:x([0-9a-f]{2})|(.))/g, (_, hex, c) => (hex ? String.fromCharCode(parseInt(hex, 16)) : (told[c] ?? c))), 'latin1').toString();
  return text.split('\n').filter((l) => l[0] === 'n').map((l) => plain(l.slice(1)));
}

/** Parses `lsof -Fpnt`: the listening sockets, by the process that has them. */
export function lsofSockets(text: string): Bound[] {
  const out: Bound[] = [];
  let owner = '';
  let six = false;
  for (const line of text.split('\n')) {
    const v = line.slice(1);
    if (line[0] === 'p') owner = v;
    else if (line[0] === 't') six = v === 'IPv6';
    else if (line[0] === 'n') {
      const m = /^(\*|127\.0\.0\.1|\[::1?\]|\[::ffff:127\.0\.0\.1\]):(\d+)$/.exec(v);
      if (m) out.push({ owner, host: m[1] === '*' ? (six ? '::' : '0.0.0.0') : m[1].replace(/^\[(?:::ffff:)?|\]$/g, ''), port: Number(m[2]) });
    }
  }
  return out;
}

/**
 * The ports `mine` listen on, and how to reach each. One that listens on every address is reached
 * over loopback, and not over one another process took for itself on the same port (macOS lets it).
 */
export function listenersOf(all: Bound[], mine: (owner: string) => boolean): Listener[] {
  const out = new Map<number, Set<string>>();
  for (const b of all.filter((x) => mine(x.owner))) {
    const taken = (...hosts: string[]) => all.some((x) => x.port === b.port && hosts.includes(x.host) && !mine(x.owner));
    const at = out.get(b.port) ?? new Set<string>();
    if (b.host === '::1' || (b.host === '::' && !taken('::1'))) at.add('::1');
    // A socket on :: usually takes IPv4 too; where it doesn't, nothing answers there.
    if (b.host === '127.0.0.1' || (b.host === '0.0.0.0' && !taken('127.0.0.1')) || (b.host === '::' && !taken('127.0.0.1', '0.0.0.0'))) at.add('127.0.0.1');
    if (at.size) out.set(b.port, at);
  }
  return [...out].map(([port, at]) => ({ port, at: [...at] })).sort((a, b) => a.port - b.port);
}

/**
 * The TCP ports these processes listen on: what a dev server started in a session
 * serves on. Linux's /proc, where sockets are matched by inode through each
 * process's fds; lsof where there is none (macOS).
 */
export async function listeners(pids: number[]): Promise<Listener[]> {
  if (!pids.length) return [];
  if (process.platform !== 'linux') {
    const own = new Set(pids.map(String));
    return listenersOf(lsofSockets((await lsof(['-iTCP', '-sTCP:LISTEN', '-Fpnt'])) ?? ''), (pid) => own.has(pid));
  }
  const all = (await Promise.all(['/proc/net/tcp', '/proc/net/tcp6'].map((table) => readFile(table, 'utf8').catch(() => '')))).flatMap(listeningSockets);
  if (!all.length) return [];
  const own = new Set<string>();
  await Promise.all(
    pids.map(async (pid) => {
      const fds = await readdir(`/proc/${pid}/fd`).catch(() => [] as string[]);
      await Promise.all(
        fds.map(async (fd) => {
          const link = await readlink(`/proc/${pid}/fd/${fd}`).catch(() => '');
          const inode = /^socket:\[(\d+)\]$/.exec(link)?.[1];
          if (inode) own.add(inode);
        }),
      );
    }),
  );
  return listenersOf(all, (inode) => own.has(inode));
}

/** A connection to `port` here, at the first of these addresses that takes one. */
export async function dial(port: number, at: string[]): Promise<Socket> {
  let why: unknown = new Error(`nothing to reach on port ${port}`);
  for (const host of at) {
    try {
      return await new Promise<Socket>((ok, no) => {
        const s = connect({ port, host }, () => (s.off('error', no), ok(s)));
        s.once('error', no);
      });
    } catch (err) {
      why = err;
    }
  }
  throw why;
}

/**
 * `look`, once at a time for each key, for many who ask at once (a page asks for hundreds of files).
 * Whoever asks while it runs gets the next one: never an answer from before they asked.
 */
export function afresh<T>(look: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const running = new Map<string, Promise<T>>();
  const next = new Map<string, Promise<T>>();
  return (key) => {
    const waiting = next.get(key);
    if (waiting) return waiting;
    const before = running.get(key);
    const mine: Promise<T> = (before ? before.then(() => {}, () => {}) : Promise.resolve())
      .then(() => {
        next.delete(key);
        running.set(key, mine);
        return look(key);
      })
      .finally(() => running.get(key) === mine && running.delete(key));
    next.set(key, mine);
    return mine;
  };
}

/** Which of these processes read and write a terminal themselves, their input and output no pipe's. Throws where that can't be told. */
export async function onTerminal(pids: number[]): Promise<Set<number>> {
  if (!pids.length) return new Set();
  if (process.platform === 'linux') {
    const on = (pid: number, fd: number) => readlink(`/proc/${pid}/fd/${fd}`).then((to) => /^\/dev\/(?:pts\/|tty)/.test(to), () => false);
    const there = await Promise.all(pids.map(async (pid) => (await on(pid, 0)) && (await on(pid, 1))));
    return new Set(pids.filter((_, i) => there[i]));
  }
  const text = await lsof(['-a', '-p', pids.join(','), '-d', '0,1', '-Fpfn'], undefined, 3000);
  if (text === null) throw new Error('lsof gave no answer');
  return terminalsIn(text);
}

/** Parses `lsof -Fpfn` of inputs and outputs (0 and 1): the processes that have a terminal for both. */
export function terminalsIn(text: string): Set<number> {
  const has = new Map<number, Set<string>>();
  let pid = 0;
  let fd = '';
  for (const line of text.split('\n')) {
    const v = line.slice(1);
    if (line[0] === 'p') pid = Number(v);
    else if (line[0] === 'f') fd = v;
    else if (line[0] === 'n' && /^\/dev\/(?:tty|pts\/)/.test(v)) has.set(pid, (has.get(pid) ?? new Set()).add(fd));
  }
  return new Set([...has].filter(([, fds]) => fds.has('0') && fds.has('1')).map(([p]) => p));
}

/** The processes on the terminal `tty` that aren't under its shell `root`: what a shell of its own left there running in the background. */
export async function leftOnTerminal(tty: string, root: number): Promise<number[]> {
  const { stdout } = await exec('ps', ['-o', 'pid=', '-t', tty.replace('/dev/', '')]).catch(() => ({ stdout: '' }));
  const under = new Set(descendants(await procTree(), root).map((p) => p.pid));
  return stdout.split('\n').map(Number).filter((pid) => pid > 1 && pid !== root && !under.has(pid));
}
