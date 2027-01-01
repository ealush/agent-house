// Thin wrapper over the tmux CLI. tmux is the source of truth for every
// process and for our metadata (stored as @ah-* user options on windows), so
// the app can crash or restart without losing anything.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { DomainError } from './errors.ts';
import { imagePieces } from './imagePaths.ts';
import { leftOnTerminal } from './procs.ts';

const run = promisify(execFile);
/**
 * What parts the fields of a `-F` list, and what ends each row before its line break. New for
 * each run of ah, so no value can hold them: a folder's name, a title or a user option may
 * have any character in it, control characters and line breaks too, and one odd window must
 * not spoil the list of all the others. In plain letters, since tmux before 3.5 writes control
 * characters out as "\037".
 */
const mark = randomBytes(6).toString('hex');
export const SEP = `~${mark}~`;
export const END = `~${mark}.`;

/** Splits one row of a list asked for with SEP between its fields. */
export const fields = (row: string): string[] => row.split(SEP);

/**
 * The rows of a list asked for as `<fields joined by SEP><END>`, or null unless every one is
 * whole. tmux's answer sometimes comes back with the end of a line, or of everything, missing
 * (a Mac, tmux 3.8a, 2026-12-23; why isn't known).
 */
export function wholeRows(out: string, width: number): string[][] | null {
  const parts = out.split(`${END}\n`);
  // Nothing after the last row; tmux never answers with no rows (an empty server is an error).
  if (parts.pop() !== '' || !parts.length) return null;
  const rows = parts.map(fields);
  return rows.every((r) => r.length === width) ? rows : null;
}

export const VIEWER_PREFIX = 'ah-v-';
/** Private shells owned by a registry uid, never registered as sessions themselves. */
export const TERMINAL_PREFIX = 'ah-terminal-';

export async function tmux(...args: string[]): Promise<string> {
  // Bounded: a wedged tmux server would otherwise hang the tick (and every caller
  // waiting on it) forever instead of failing one pass. `-u`: without a UTF-8 locale
  // (ah started over ssh or by launchd on a Mac, LANG unset) tmux prints every
  // control character and non-ASCII letter of its output as "_", the field
  // separator and window names included, and no window would read.
  const { stdout } = await run('tmux', ['-u', ...args], { env: cleanEnv(), maxBuffer: 16 * 1024 * 1024, timeout: 15_000 });
  return stdout;
}

// Strip TMUX so we never talk to tmux as if nested inside the server's own pane.
export function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env = { ...process.env, ...extra };
  delete env.TMUX;
  delete env.TMUX_PANE;
  // A TMUX_TMPDIR that no longer exists makes tmux fall back to the default socket in
  // /tmp: the real server of whoever runs this, with every session in it. Refuse instead.
  // (On 2026-11-19 a test whose temporary TMUX_TMPDIR was removed before its own
  // `kill-server` killed the developer's tmux server four times.)
  if (env.TMUX_TMPDIR && !existsSync(env.TMUX_TMPDIR)) throw new Error(`TMUX_TMPDIR ${env.TMUX_TMPDIR} is gone: refusing to fall back to the default tmux server`);
  return env;
}

export type RawWindow = {
  session: string;
  sessionId: string;
  windowId: string;
  index: number;
  name: string;
  active: boolean;
  activity: number;
  bell: boolean;
  panePid: number;
  command: string;
  path: string;
  title: string;
  panes: number;
  agentTag: string;
  seen: number;
  createdAt: number;
  /** Registry id, assigned the first time we see an agent in this window. */
  uid: string;
  /** Written by agent hooks (see bin/ah-hook.js). */
  hookState: string;
  hookAt: number;
  /** When a turn last ended (0: none has). */
  doneAt: number;
  harness: string;
  harnessId: string;
  model: string;
  /** JSON from hooks: what the agent is doing / what it's blocked on. */
  hookDetail: string;
  hookAsk: string;
  /** Its pane's cells in a row; 0 if tmux didn't say. */
  width: number;
  /** That its hooks tell what it asks, and of the requests that wait, the last one first (`@ah-told`, permission.ts); '' for hooks that don't. */
  told: string;
  /** Its last permission notice, whatever its hooks said since: when, and what it asks (`@ah-wants`). */
  wants: string;
  /** Since when its checkout is being set up, its agent not started yet (epoch seconds; 0: it isn't). */
  settingUp: number;
  /** A setup's line ran in it, now or before: what that printed stands there (setupSaid.ts). */
  setUp: boolean;
};

const WINDOW_FIELDS = [
  'session_name',
  'session_id',
  'window_id',
  'window_index',
  'window_name',
  'window_active',
  'window_activity',
  'window_bell_flag',
  'pane_pid',
  'pane_current_command',
  'pane_current_path',
  'pane_title',
  'window_panes',
  '@ah-agent',
  '@ah-seen',
  '@ah-created',
  '@ah-uid',
  '@ah-state',
  '@ah-state-at',
  '@ah-harness',
  '@ah-harness-id',
  '@ah-model',
  '@ah-detail',
  '@ah-ask',
  '@ah-done-at',
  // The server's own pid (any row says it): a new one means the old server died.
  'pid',
  // How many rows there should be: a list cut between two of them has only whole ones.
  'session_windows',
  'server_sessions',
  'pane_width',
  '@ah-told',
  '@ah-wants',
  '@ah-setup',
  '@ah-set-up',
  'pane_start_path',
];

/** Whether the rows are all of them: each session's windows, and every session (tmux too old to count them says ''). */
export function allRows(rows: string[][]): boolean {
  const at = (name: string) => WINDOW_FIELDS.indexOf(name);
  const windows = new Map<string, number>();
  for (const r of rows) windows.set(r[at('session_id')], (windows.get(r[at('session_id')]) ?? 0) + 1);
  return rows.every((r) => Number(r[at('session_windows')]) === windows.get(r[at('session_id')]) && ['', String(windows.size)].includes(r[at('server_sessions')]));
}

/**
 * The tmux server as ah last listed it (server/interruptions.ts). `gone`: no server
 * answered; `pid` 0 when never seen. An empty server still has a pid.
 */
export type ServerSeen = { pid: number; gone: boolean; empty: boolean };
let server: ServerSeen = { pid: 0, gone: false, empty: false };
export const serverSeen = (): ServerSeen => ({ ...server });
/** The pid of the last server that answered on ah's socket (0 for none yet). */
let lastPid = 0;
/** The server an earlier ah saw (tmux-server.json), until one answers this run. */
let rememberedPid = 0;

/**
 * At ah's start: the server the previous ah saw answer (server/interruptions.ts keeps it).
 * If its socket was deleted while ah was down, it's still the one to ask back, not replace.
 */
export function rememberServer(pid: number): void {
  if (pid > 0 && !lastPid) rememberedPid = pid;
}

/**
 * A pane's folder as a path. Linux reads it from /proc, which names a folder that was
 * deleted under the shell "<path> (deleted)": that's still where the pane is, not a
 * folder of its own, so it never becomes a project called "ah-native (deleted)".
 */
export function livePath(path: string): string {
  return path.endsWith(' (deleted)') ? path.slice(0, -' (deleted)'.length) : path;
}

/** How long a window counts as just opened (seconds): its process may still be tmux's own copy. */
const OPENING = 10;

/**
 * The folder a window's process is in. Before tmux 3.7 that process is first a copy of tmux's server, in the
 * server's folder, and goes to the window's own a moment later (a longer one on a busy machine): till then it's in
 * the folder it was opened in. A session that ended in that moment came back in the server's.
 * A tmux somebody runs in a window looks the same, but not in a window just opened.
 */
export function folderOf(w: { command: string; path: string; startPath: string; createdAt: number }, now = Date.now() / 1000): string {
  const opening = w.command === 'tmux' && w.createdAt > 0 && now - w.createdAt < OPENING;
  return opening && w.startPath ? w.startPath : livePath(w.path);
}

/**
 * The windows couldn't be read (a list cut short twice, tmux too slow to answer): `cause` says
 * why, for the log. `untyped`: this look came before any key, so nothing went in. Elsewhere
 * nothing is said of that: a stop may have gone in before this look.
 */
export class UnseenError extends DomainError {
  constructor(why: unknown, untyped = false) {
    super(503, untyped ? "its screen couldn't be read just now and nothing was typed: try again" : "ah couldn't look at its sessions just now: try again", 'look_again');
    this.cause = why;
  }
}

/**
 * Every window, or an error when tmux's answer isn't whole twice in a row: a window or a uid
 * that's missing because the answer was cut must never read as one that's gone.
 */
export async function listWindows(): Promise<RawWindow[]> {
  let whole: string[][] | null;
  try {
    // list-windows reports the active pane's fields for pane_* formats.
    const list = () => tmux('list-windows', '-a', '-F', WINDOW_FIELDS.map((f) => `#{${f}}`).join(SEP) + END);
    const read = (text: string) => {
      const rows = wholeRows(text, WINDOW_FIELDS.length);
      return rows && allRows(rows) ? rows : null;
    };
    let out = await list();
    whole = read(out);
    if (!whole) whole = read((out = await list()));
    if (!whole) {
      // Only counts: names, folders and what agents are asked are in it.
      const n = out.split(`${END}\n`).filter(Boolean).map((row) => fields(row).length).find((n) => n !== WINDOW_FIELDS.length);
      throw new Error(`tmux's window list came back cut short, twice: ${n === undefined ? 'rows are missing' : `${n} fields in a row of ${WINDOW_FIELDS.length}`}, ${out.length} characters in all`);
    }
  } catch (err) {
    if (!isNoServer(err)) throw new UnseenError(err);
    if (!/no current target/.test(String((err as { stderr?: string }).stderr ?? err))) server = { pid: 0, gone: true, empty: false };
    else if (!server.empty || !server.pid) {
      // Alive but empty: its pid once (it may be a new server), then while it stays empty, as is.
      const pid = Number((await tmux('display-message', '-p', '#{pid}').catch(() => '')).trim()) || 0;
      server = { pid, gone: !pid, empty: !!pid };
      if (pid) lastPid = pid;
    }
    return [];
  }
  const rows: RawWindow[] = [];
  let pid = 0;
  for (const f of whole) {
    pid ||= Number(f[25]) || 0;
    if (f[0].startsWith(VIEWER_PREFIX)) continue;
    rows.push({
      session: f[0],
      sessionId: f[1],
      windowId: f[2],
      index: Number(f[3]),
      name: f[4],
      active: f[5] === '1',
      activity: Number(f[6]),
      bell: f[7] === '1',
      panePid: Number(f[8]),
      command: f[9],
      path: folderOf({ command: f[9], path: f[10], startPath: f[33] ?? '', createdAt: Number(f[15]) || 0 }),
      title: f[11],
      panes: Number(f[12]),
      agentTag: f[13],
      seen: Number(f[14]) || 0,
      createdAt: Number(f[15]) || 0,
      uid: f[16],
      hookState: f[17],
      hookAt: Number(f[18]) || 0,
      harness: f[19],
      harnessId: f[20],
      model: f[21],
      hookDetail: f[22] ?? '',
      hookAsk: f[23] ?? '',
      doneAt: Number(f[24]) || 0,
      width: Number(f[28]) || 0,
      told: f[29] ?? '',
      wants: f[30] ?? '',
      settingUp: Number(f[31]) || 0,
      setUp: !!f[32],
    });
  }
  if (pid) {
    server = { pid, gone: false, empty: false };
    lastPid = pid;
  }
  return rows;
}

/**
 * Idempotent: guarantees a (possibly empty) tmux server that outlives us.
 * `exit-empty off` keeps the server — and our socket — around when the last
 * window closes, so a mass window death never strands ah with a stale socket
 * and every ah restart finds the same server its sessions live in.
 */
export async function ensureServer(): Promise<void> {
  // One client invocation: the commands run back-to-back on the server, so an
  // empty server cannot exit in between (it would before `exit-empty off` lands).
  await tmux('start-server', ';', 'set-option', '-s', 'exit-empty', 'off').catch(() => {});
}

/**
 * Whether a tmux server answers on ah's socket now: 'down' only when tmux says there's none
 * (no socket, nothing listening on it); a slow or wedged one, or any other error, is
 * 'unknown', never taken for gone. The pid of one that answers is remembered: a server whose
 * socket was deleted under it reads 'down' too, and bringServerBack asks it back.
 */
export async function serverState(): Promise<'up' | 'down' | 'unknown'> {
  return tmux('display-message', '-p', '#{pid}').then(
    (out) => {
      const pid = Number(out.trim());
      if (!(pid > 0)) return 'unknown';
      lastPid = pid;
      return 'up';
    },
    (err) => stateOfError(err),
  );
}

/** What tmux's error says of its server: only "nothing there" is 'down'. */
export function stateOfError(err: unknown): 'down' | 'unknown' {
  const msg = String((err as { stderr?: string }).stderr ?? err);
  return /no server running|No such file or directory|Connection refused/.test(msg) ? 'down' : 'unknown';
}

export async function serverUp(): Promise<boolean> {
  return (await serverState()) === 'up';
}

/**
 * The systemd user unit that owns ah's tmux server (contrib/ah-tmux.service), when this ah
 * runs as a systemd service on tmux's default socket; null otherwise (a dev or test host
 * with a TMUX_TMPDIR of its own, or no systemd), where ah starts the server itself.
 * `AH_TMUX_UNIT` names another unit, or none (empty).
 */
async function tmuxUnit(): Promise<string | null> {
  // Named: that unit owns this socket, whichever it is. Unnamed: ah-tmux.service, for the
  // default socket of an ah that systemd runs.
  const named = process.env.AH_TMUX_UNIT;
  const unit = named ?? 'ah-tmux.service';
  if (!unit || (named === undefined && (process.env.TMUX_TMPDIR || !process.env.INVOCATION_ID))) return null;
  return run('systemctl', ['--user', 'cat', unit], { timeout: 5000 }).then(
    () => unit,
    () => null,
  );
}

/** What's still running in the unit's cgroup ('' for nothing, null when it can't be told). */
async function unitProcs(unit: string): Promise<string | null> {
  try {
    const { stdout } = await run('systemctl', ['--user', 'show', '-p', 'ControlGroup', '--value', unit], { timeout: 5000 });
    const cg = stdout.trim();
    if (!cg) return '';
    // cgroup v2's file; anything else (v1, hybrid) can't be read this way: can't tell.
    const file = `/sys/fs/cgroup${cg}/cgroup.procs`;
    return existsSync(file) ? readFileSync(file, 'utf8').trim() : null;
  } catch {
    return null;
  }
}

/**
 * A tmux server again after the one ah's sessions lived in died, without anyone acting.
 * Under systemd its unit starts it, so the server is the unit's (its cgroup), not ah's:
 * restarting a oneshot unit stops what's left in its cgroup first, so it's only done when
 * nothing is (a server ah merely couldn't reach is never killed for this). Otherwise ah
 * starts one itself. Either way it idles empty (`exit-empty off`).
 * A server still running whose socket is gone (deleted from under it: a /tmp cleaner) is
 * asked to make it again (SIGUSR1), never replaced: a second server would have its sessions
 * brought back beside the ones still running in the first ('reconnected').
 */
export function bringServerBack(): Promise<BringBack> {
  // One at a time, shared: two callers each seeing no server and an empty cgroup would both
  // restart the unit, and the second restart would stop the server the first one started.
  bringing ??= bringBackWith(realBringDeps).finally(() => (bringing = null));
  return bringing;
}

export type BringBack = 'up' | 'reconnected' | 'unit' | 'started' | 'failed';

let bringing: Promise<BringBack> | null = null;

/** What bringing a server back reads and does (injected in tests). */
export type BringDeps = {
  state: () => Promise<'up' | 'down' | 'unknown'>;
  /** The pid of the server ah last saw answer, this run or (until one does) the last (0 for none). */
  lastServer: () => number;
  /** Whether pid is ah's tmux server, still running (serverIdentity). */
  isServer: (pid: number) => 'yes' | 'no' | 'unknown';
  /** Asks a running server to make its socket again. */
  wake: (pid: number) => void;
  unit: () => Promise<string | null>;
  /** The unit's cgroup's pids ('' none, null can't tell). */
  procs: (unit: string) => Promise<string | null>;
  restartUnit: (unit: string) => Promise<void>;
  ensure: () => Promise<void>;
  sleep: (ms: number) => Promise<void>;
};

export async function bringBackWith(d: BringDeps): Promise<BringBack> {
  const now = await d.state();
  if (now === 'up') {
    // Up already (ah's start on a server someone else began): it still idles empty.
    await d.ensure();
    return 'up';
  }
  // Not answering, but not gone either (wedged, slow): nothing is restarted or started over it.
  if (now === 'unknown') return 'failed';
  const unit = await d.unit();
  const procs = unit ? await d.procs(unit) : null;
  // Still running, its socket gone: asked to make it again, never a second server beside it.
  const seen = [d.lastServer(), ...(procs ?? '').split('\n').map(Number)].filter((pid, i, all) => pid > 0 && all.indexOf(pid) === i).map((pid) => ({ pid, is: d.isServer(pid) }));
  const alive = seen.filter((x) => x.is === 'yes').map((x) => x.pid);
  // A tmux that may be it, and can't be told: not woken (the signal ends any other program), and
  // nothing started beside it either.
  if (!alive.length && seen.some((x) => x.is === 'unknown')) {
    console.error(`tmux: no server answers, and whether ${seen.filter((x) => x.is === 'unknown').map((x) => x.pid).join(', ')} is it can't be told; not starting another`);
    return 'failed';
  }
  if (alive.length) {
    for (const pid of alive) d.wake(pid);
    for (let i = 0; i < 10; i++) {
      await d.sleep(200);
      if ((await d.state()) === 'up') {
        await d.ensure();
        return 'reconnected';
      }
    }
    console.error(`tmux: the server (${alive.join(', ')}) is still running but its socket didn't come back; not starting another`);
    return 'failed';
  }
  if (unit && procs === '') {
    await d.restartUnit(unit).catch((err) => console.error(`tmux: restarting ${unit} failed:`, (err as Error).message));
    if ((await d.state()) === 'up') {
      await d.ensure();
      return 'unit';
    }
  }
  await d.ensure();
  return (await d.state()) === 'up' ? 'started' : 'failed';
}

/** ah's tmux socket (tmux's default one, under TMUX_TMPDIR when set), as given and resolved. */
function socketPaths(): string[] {
  const dir = join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid?.() ?? 0}`);
  let real = dir;
  try {
    real = realpathSync(dir);
  } catch {}
  return [...new Set([join(dir, 'default'), join(real, 'default')])];
}

/**
 * Whether pid is the tmux server of ah's socket, still running: 'yes', 'no' (gone, another
 * program, a tmux server of another socket: a pid of an earlier boot, reused), or 'unknown'
 * (it can't be told here). On Linux the server still holds its socket bound to the path, its
 * file deleted or not. Without /proc (macOS) only the program can be read: a tmux the server
 * ah saw answer this run is taken for it, any other tmux can't be told.
 */
export function serverIdentity(pid: number, paths = socketPaths()): 'yes' | 'no' | 'unknown' {
  try {
    process.kill(pid, 0);
  } catch {
    return 'no';
  }
  let comm: string | null = null;
  try {
    comm = readFileSync(`/proc/${pid}/comm`, 'utf8');
  } catch {}
  if (comm === null) {
    try {
      comm = execFileSync('ps', ['-o', 'comm=', '-p', String(pid)], { encoding: 'utf8', timeout: 2000 });
    } catch {
      return 'unknown';
    }
    if (!/(^|\/)tmux/.test(comm.trim())) return 'no';
    return pid === lastPid ? 'yes' : 'unknown';
  }
  if (!/^tmux/.test(comm)) return 'no';
  try {
    const inodes = new Set<string>();
    for (const fd of readdirSync(`/proc/${pid}/fd`)) {
      try {
        const m = readlinkSync(`/proc/${pid}/fd/${fd}`).match(/^socket:\[(\d+)\]$/);
        if (m) inodes.add(m[1]);
      } catch {}
    }
    for (const line of readFileSync(`/proc/${pid}/net/unix`, 'utf8').split('\n').slice(1)) {
      const f = line.trim().split(/\s+/);
      if (f.length >= 8 && inodes.has(f[6]) && paths.includes(f.slice(7).join(' '))) return 'yes';
    }
    return 'no';
  } catch {
    return 'unknown';
  }
}

const realBringDeps: BringDeps = {
  state: serverState,
  lastServer: () => lastPid || rememberedPid,
  isServer: (pid) => serverIdentity(pid),
  wake: (pid) => {
    try {
      process.kill(pid, 'SIGUSR1');
    } catch {}
  },
  unit: tmuxUnit,
  procs: unitProcs,
  restartUnit: async (unit) => void (await run('systemctl', ['--user', 'restart', unit], { timeout: 15_000 })),
  ensure: ensureServer,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

export async function listSessions(): Promise<string[]> {
  try {
    const out = await tmux('list-sessions', '-F', '#{session_name}');
    return out.split('\n').filter((s) => s && !s.startsWith(VIEWER_PREFIX));
  } catch (err) {
    if (isNoServer(err)) return [];
    throw err;
  }
}

export async function hasSession(name: string): Promise<boolean> {
  return (await listSessions()).includes(name);
}

type NewWindow = { session: string; cwd: string; name: string; env?: Record<string, string>; /** Its options, there from its first moment. */ options?: Record<string, string>; /** Commands for the same step it's opened in, once it is. */ leaves?: string[][] };

/** A window's prompt as it stood before ah's first line, and the last line ah typed in it (freePrompt.ts): on the window, so an ah that starts later has them too. */
export const PROMPT = '@ah-prompt';
export const OURS = '@ah-line';
/** On a window whose shell is being replaced (freePrompt.ts, `freshShell`): its remain-on-exit from before. */
export const RENEWING = '@ah-renewing';

/** Makes a window a plain terminal of its own, under an id and a name of its own. */
export const asTerminal = (windowId: string, uid: string, name: string): string[][] => [
  ['set-option', '-w', '-t', windowId, '@ah-uid', uid],
  ['set-option', '-w', '-t', windowId, '@ah-agent', 'shell'],
  ...AGENTS.map((o) => ['set-option', '-w', '-q', '-u', '-t', windowId, o]),
  ['rename-window', '-t', windowId, '--', name],
];

/** What undoes `asTerminal`, read before it. */
export async function asItStands(windowId: string): Promise<string[][]> {
  const names = ['@ah-uid', '@ah-agent', ...AGENTS];
  const [name, ...values] = (await tmux('display-message', '-p', '-t', windowId, ['window_name', ...names].map((o) => `#{${o}}`).join('\n'))).split('\n');
  return [...names.flatMap((o, i) => (values[i] ? [['set-option', '-w', '-t', windowId, o, values[i]]] : [])), ['rename-window', '-t', windowId, '--', name]];
}
export const together = (commands: string[][]) => tmux(...commands.flatMap((c, i) => (i ? [';', ...c] : c)));

/** On a window whose agent's line hasn't gone in yet: the start isn't finished (startsCutShort). */
export const STARTING = '@ah-starting';
/** On a window whose checkout is being set up: when its setup's line went in (epoch seconds). Its agent starts once that's over (setupRun.ts). */
export const SETTING_UP = '@ah-setup';
export const settingUp = async (target: string): Promise<boolean> => !!(await tmux('show-options', '-w', '-q', '-v', '-t', target, SETTING_UP)).trim();
/** On a window from then on: a setup's line ran in it, in a shell of its own beside the window's. */
const SET_UP = '@ah-set-up';
/** Beside it once the setup is over: the marks of the lines it printed (setupSaid.ts). */
const SAID = '@ah-set-up-said';
export const keepSetupMarks = (target: string, marks: string) => setWindowOption(target, SAID, marks);
export const setupMarksOf = async (target: string) => (await tmux('show-options', '-w', '-q', '-v', '-t', target, SAID)).trim();
/** Beside SETTING_UP: what comes then (`AfterSetup`). With the window, so that an ah that restarts in between goes on with it. */
const AFTER_SETUP = '@ah-setup-then';

/**
 * A line and its Enter into a terminal ah has just opened for it: whatever its shell shows there, nobody has typed anything,
 * for nobody has had it in front of them. Not once somebody has: false. `options`: its own from the same step on.
 */
export async function typeAsOpened(target: string, line: string, options: Record<string, string>): Promise<boolean> {
  const then = Object.entries(options).map(([k, v]) => ['set-option', '-w', '-t', target, k, v]);
  const step = [['set-option', '-w', '-t', target, OURS, line], ['send-keys', '-t', target, '-l', '--', line], ['send-keys', '-t', target, 'Enter'], ...then, ['display-message', '-p', 'typed']];
  return (await tmux('if-shell', '-F', '-t', target, '#{==:#{window_active_clients},0}', step.map((c) => c.map(q).join(' ')).join(' ; '), 'display-message -p held')).trim() === 'typed';
}

/** On a session's window: what its setup said, when it failed. In tmux's memory alone, and gone with the window: it can hold a key. */
const SETUP_SAID = '@ah-setup-said';
/** What makes a window its agent's: all of it goes when the session goes on in another window. */
const AGENTS = ['@ah-harness', '@ah-harness-id', '@ah-model', '@ah-detail', '@ah-ask', '@ah-done-at', '@ah-state', '@ah-state-at', '@ah-told', '@ah-wants', PROMPT, OURS, AFTER_SETUP, SETUP_SAID];

/**
 * The line that starts the agent ('' in a shell's session), the folder it starts in, and the checkout that's set up.
 * `setup`: its command; `typed`: what goes into the window for that; `dir`: the folder with the files it names
 * (setupModel.ts); `note`: the one by which the setup is still to come, taken away as it runs (copied.ts). All of this start
 * alone. `again`: it's run once more, in the session's terminal, and no agent waits for it.
 */
export type AfterSetup = { line: string; cwd: string; root: string; setup: string; note: string; dir: string; typed: string; again?: true };
/** As a window's option, from the window's first moment. */
export const afterSetup = (a: AfterSetup): Record<string, string> => ({ [AFTER_SETUP]: JSON.stringify(a) });
export async function afterSetupOf(target: string): Promise<AfterSetup | null> {
  try {
    return JSON.parse(await tmux('show-options', '-w', '-q', '-v', '-t', target, AFTER_SETUP)) as AfterSetup;
  } catch {
    return null;
  }
}

/** What says so on a terminal in which a setup runs once more. */
export const setsUpAgain = (a: AfterSetup): Record<string, string> => ({ [SETTING_UP]: String(Math.floor(Date.now() / 1000)), ...afterSetup(a) });

export async function keepSetupSaid(target: string, said: { text: string; cut: boolean } | null): Promise<void> {
  if (said?.text) await tmuxPrivately('set-option', '-w', '-t', target, SETUP_SAID, JSON.stringify(said));
  else await tmux('set-option', '-w', '-q', '-u', '-t', target, SETUP_SAID);
}
export async function setupSaidOf(target: string): Promise<{ text: string; cut: boolean } | null> {
  try {
    return JSON.parse(await tmux('show-options', '-w', '-q', '-v', '-t', target, SETUP_SAID)) as { text: string; cut: boolean };
  } catch {
    return null;
  }
}

/**
 * Creates a window (and its session if needed) running the user's default shell.
 * `env` is set for that window's shell only (tmux -e), not tmux's global environment.
 */
export function createWindow(opts: NewWindow): Promise<string> {
  // Two creates into a session that doesn't exist yet would both see it missing and
  // both run new-session; the second fails ("duplicate session"). In this process
  // they take turns per session name; another process racing us is caught below.
  const prior = creating.get(opts.session) ?? Promise.resolve();
  const task = prior.catch(() => {}).then(() => createWindowNow(opts));
  creating.set(opts.session, task);
  return task.finally(() => {
    if (creating.get(opts.session) === task) creating.delete(opts.session);
  });
}

const creating = new Map<string, Promise<string>>();

/**
 * A tmux command whose arguments mustn't show in `ps` (Settings → Environment's values, the
 * session's token): read by tmux from a file only you can read, gone once it ran. On a command
 * line every user of the machine can read them, for as long as the process lives; a tmux server
 * started by one keeps that command line as its own.
 */
export async function tmuxPrivately(...args: string[]): Promise<string> {
  const dir = await mkdtemp(join(process.env.XDG_RUNTIME_DIR || tmpdir(), 'ah-cmd-'));
  const file = join(dir, 'cmd');
  // One command a line (";" between them); each argument quoted as tmux reads it, literally. Within quotes it drops the
  // blanks that begin a line, so each line break stands in quotes of its own.
  const lines: string[][] = [[]];
  for (const a of args) a === ';' ? lines.push([]) : lines.at(-1)!.push(`'${a.replace(/'/g, `'"'"'`).replace(/\n/g, `'"\\n"'`)}'`);
  try {
    await writeFile(file, lines.map((l) => l.join(' ')).join('\n') + '\n', { mode: 0o600 });
    return await tmux('source-file', file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function createWindowNow(opts: NewWindow): Promise<string> {
  const env = Object.entries(opts.env ?? {});
  const fmt = ['-P', '-F', '#{window_id}', ...env.flatMap(([k, v]) => ['-e', `${k}=${v}`])];
  // With values in them, never on a command line (tmuxPrivately).
  const run = env.length ? tmuxPrivately : tmux;
  // Its options go on in the command that opens it: ah may be stopped right after, and a window that
  // doesn't say whose it is comes back as another session. Until then it has a name no other has, to be found by.
  const options = Object.entries(opts.options ?? {});
  const first = options.length ? `ah-${randomUUID()}` : opts.name;
  const made = `=${opts.session}:=${first}`;
  const named = options.length || opts.leaves ? [...options.flatMap(([k, v]) => [';', 'set-option', '-w', '-t', made, k, v]), ';', 'rename-window', '-t', made, '--', opts.name, ...(opts.leaves ?? []).flatMap((c) => [';', ...c])] : [];
  const newWindow = async () => (await run('new-window', '-d', '-t', `=${opts.session}:`, '-n', first, '-c', opts.cwd, ...fmt, ...named)).trim();
  if (await hasSession(opts.session)) {
    try {
      return await newWindow();
    } catch (err) {
      // Its last window closed between our check and now (a session ended, a shell
      // exited), and tmux took the session with it: make it again, below.
      if (!/can't find session/i.test(String((err as { stderr?: string }).stderr ?? err))) throw err;
    }
  }
  // No server answers: brought back the one way that never starts a second beside a live one
  // (its socket deleted, the server running on), before new-session would start one of its own.
  if ((await serverState()) !== 'up' && (await bringServerBack()) === 'failed') {
    throw new Error("tmux's server doesn't answer, and a new one can't be started safely beside it");
  }
  let out: string;
  try {
    // On an empty socket this starts the server: it must idle empty like any of ah's
    // (`exit-empty off`), in the same invocation, before its last window can close.
    // Never the command that starts a server when it carries values: the server would keep it
    // as its own command line (tmuxPrivately); a bare one first, which source-file then needs.
    if (env.length && (await serverState()) !== 'up') await ensureServer();
    out = await run('new-session', '-d', '-s', opts.session, '-n', first, '-c', opts.cwd, ...fmt, ...named, ';', 'set-option', '-s', 'exit-empty', 'off');
  } catch (err) {
    // Someone else (the CLI, another ah) made the session between our check and now.
    if (/duplicate session/i.test(String((err as { stderr?: string }).stderr ?? err))) return newWindow();
    throw err;
  }
  // new-session -e also sets the session's environment, which later windows
  // inherit: once the first shell has started with it, take it back off the
  // session so a variable removed in Settings doesn't linger there.
  for (const [k] of env) await tmux('set-environment', '-t', `=${opts.session}`, '-u', k).catch(() => {});
  return out.trim();
}

/**
 * The longest line a terminal keeps while nothing reads it by the key: macOS drops what comes
 * after 1,024 bytes, its Enter too, Linux after 4,096. A shell still starting (a slow prompt, a
 * version manager) reads nothing yet, and a start command with its instructions is longer.
 */
export const UNREAD_LINE = 1000;
/** What it keeps whole here, less the Enter. */
const KEPT_UNREAD = process.platform === 'linux' ? 4095 : UNREAD_LINE;
const LINE_EDITOR_MS = 10_000;

const ttyOf = async (target: string) => (await tmux('display-message', '-p', '-t', target, '#{pane_tty}')).trim();
/** How a terminal is set, as `stty -a` says it; '' where it can't. */
const ttyModes = async (tty: string) => (await run('stty', [process.platform === 'linux' ? '-F' : '-f', tty, '-a'], { timeout: 2000 }).catch(() => ({ stdout: '' }))).stdout;

/**
 * Whether a shell's own line editor reads its terminal now: it takes each key as it comes and shows it
 * itself. A question that takes one key ("Update? [y/N]") takes it as it comes too, but leaves showing it
 * to the terminal. Null where that can't be read.
 */
export async function editsLine(target: string): Promise<boolean | null> {
  const tty = await ttyOf(target);
  const modes = tty ? await ttyModes(tty) : '';
  return modes ? /(^|\s)-icanon\b/.test(modes) && /(^|\s)-echo\b/.test(modes) : null;
}

/** A start line too long for a shell that never came to take it: nothing was typed. */
export class ShellNotReady extends DomainError {
  constructor() {
    super(409, `Its shell wasn't ready for a start line this long after ${LINE_EDITOR_MS / 1000} seconds, so nothing was started. Try again; if it happens again, look at what your shell runs or asks as it starts.`, 'shell_not_ready');
  }
}

/**
 * Before a long line starts an agent: waits until the shell's own line editor reads its terminal. Without
 * one, a line the terminal keeps whole is typed anyway; it would cut a longer one, and the shell run what's left.
 */
export async function readyForLine(target: string, text: string): Promise<void> {
  const bytes = Buffer.byteLength(text);
  if (bytes <= UNREAD_LINE) return;
  const until = Date.now() + LINE_EDITOR_MS;
  while ((await editsLine(target)) === false) {
    if (Date.now() >= until) {
      if (bytes <= KEPT_UNREAD) return;
      throw new ShellNotReady();
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}

const unset = (target: string, option: string) => [';', 'set-option', '-w', '-q', '-u', '-t', target, option];

/** The line that starts a window's agent, its shell ready for it (`readyForLine`). The line, its Enter and the end of STARTING are one command: between them a shell that comes up late would put its prompt behind the line, and nobody could tell the two apart later. */
export async function sendStartLine(target: string, text: string): Promise<void> {
  await sendKeys(target, '-l', text, ';', 'send-keys', '-t', target, 'Enter', ...unset(target, STARTING));
}

/**
 * The setup's line, into the window just opened for it, whose shell may not have started yet: the terminal keeps it, and
 * nothing can have been typed before it, for nobody has had the window in front of them. Where somebody has by now, nothing
 * goes in, and the session says what to enter (setupRun.ts). All of it is one step of tmux's: from that on the start isn't
 * one cut short, but one being set up. A tmux that answers too late may have done it all the same: the window says so.
 */
export async function sendSetupLine(target: string, text: string): Promise<void> {
  const step = (...commands: string[][]) => commands.map((c) => c.map(q).join(' ')).join(' ; ');
  const marks = [
    ['set-option', '-w', '-t', target, SETTING_UP, String(Math.floor(Date.now() / 1000))],
    ['set-option', '-w', '-t', target, SET_UP, '1'],
    ['set-option', '-w', '-q', '-u', '-t', target, STARTING],
  ];
  const line = [['send-keys', '-t', target, '-l', '--', text], ['send-keys', '-t', target, 'Enter']];
  await tmux('if-shell', '-F', '-t', target, '#{==:#{window_active_clients},0}', step(...line, ...marks), step(...marks)).catch(async (err) => {
    const since = await tmux('display-message', '-p', '-t', target, `#{${SETTING_UP}}`).catch(() => '');
    if (!since.trim()) throw err;
  });
}

/** Its checkout is set up, and its agent starts ('': a shell's session has none): it counts from here, as one that had no setup to wait for does. */
export async function setupOver(target: string): Promise<void> {
  await tmux('set-option', '-w', '-t', target, '@ah-created', String(Math.floor(Date.now() / 1000)), ...unset(target, SETTING_UP), ...unset(target, AFTER_SETUP));
}

/** The folders of every window's setup that's still to come or isn't over (`AfterSetup.dir`); null when tmux doesn't say. */
export async function setupDirs(): Promise<Set<string> | null> {
  const out = (await serverState()) === 'down' ? '' : await tmux('list-windows', '-a', '-F', `#{${AFTER_SETUP}}`).catch(() => null);
  if (out === null) return null;
  return new Set(out.split('\n').filter(Boolean).map((l) => (JSON.parse(l) as AfterSetup).dir));
}

/** The shell a new window gets, by its name; '' for a `default-command` ah can't tell that from. */
export async function newShell(): Promise<string> {
  const said = await tmux('show-options', '-g', '-v', 'default-shell', ';', 'show-options', '-g', '-v', 'default-command').catch(() => process.env.SHELL ?? '');
  const [shell, command = ''] = said.split('\n');
  const named = (command || shell).split(/\s+/).map((w) => basename(w)).filter((n) => /^(\w{0,3}sh|nu|elvish)$/.test(n));
  return named.at(-1) ?? '';
}

/**
 * Ends the replacing of a shell, in one window or in all: keys get in again, and its remain-on-exit is as it was. Left in the
 * middle, as ah was stopped or tmux failed at it, it may stand there dead: it gets its shell, and nothing is typed.
 */
export async function renewCutShort(only?: string): Promise<void> {
  const out = await tmux('list-windows', '-a', '-F', `#{window_id} #{pane_dead} #{${RENEWING}}`).catch(() => '');
  for (const [id, dead, was] of out.split('\n').map((l) => l.split(' '))) {
    if (!was?.startsWith('was:') || (only && id !== only)) continue;
    const stays = was.slice(4);
    if (dead === '1') await tmux('respawn-pane', '-t', id);
    await tmux('select-pane', '-e', '-t', id, ';', 'set-option', '-w', ...(stays ? ['-t', id, 'remain-on-exit', stays] : ['-q', '-u', '-t', id, 'remain-on-exit']), ...unset(id, RENEWING));
  }
}

/** A setup run once more in this terminal is over: it's a shell like any other again. */
export const setupAgainOver = async (target: string): Promise<void> => void (await tmux('set-option', '-w', '-q', '-u', '-t', target, SETTING_UP, ...unset(target, AFTER_SETUP)));

type CutStart = { windowId: string; uid: string; panePid: number; created: number; activity: number };

/** Windows an ah opened and was stopped before their agent's line went in. Only asked before this ah starts any. */
export async function startsCutShort(): Promise<CutStart[]> {
  const out = await tmux('list-windows', '-a', '-F', ['#{window_id}', `#{${STARTING}}`, '#{pane_pid}', '#{@ah-created}', '#{window_activity}'].join(' ')).catch(() => '');
  return out
    .split('\n')
    .map((l) => l.split(' '))
    .filter((f) => f.length === 5 && f[1])
    .map(([windowId, uid, pid, created, activity]) => ({ windowId, uid, panePid: Number(pid), created: Number(created), activity: Number(activity) }));
}

/**
 * Closes a cut start's window if nobody has touched it: one pane, no terminal open on it, and nothing
 * printed since the moments it was opened in (typing prints, and so does whatever runs). tmux looks and
 * closes in one step. Otherwise it stays, unmarked. Answers whether it went.
 */
export async function closeUntouched(w: CutStart): Promise<boolean> {
  if (w.activity <= w.created + 3) {
    const same = (a: string, b: string) => `#{==:#{${a}},${b}}`;
    const untouched = [same('window_panes', '1'), same('window_active_clients', '0'), same('window_activity', String(w.activity))].reduce((a, b) => `#{&&:${a},${b}}`);
    await tmux('if-shell', '-F', '-t', w.windowId, untouched, `kill-window -t ${w.windowId}`);
    if (!(await windowExists(w.windowId))) return true;
  }
  await tmux('set-option', '-w', '-q', '-u', '-t', w.windowId, STARTING);
  return false;
}

/**
 * Presses keys in a window as if typed at its prompt. A pane scrolled back (copy mode,
 * which the terminal view's touch scrolling enters) takes keys for itself: an Enter
 * there only ends the scrolling, leaving a pasted prompt typed but never sent, and an
 * Escape meant to stop a turn never reaches the agent. So that's left first.
 */
/** Out of copy mode first, in the same call: nothing comes between what was read and the key. */
export async function sendKeys(target: string, ...keys: string[]): Promise<void> {
  await tmux('if-shell', '-F', '-t', target, '#{pane_in_mode}', `send-keys -t ${q(target)} -X cancel`, ';', 'send-keys', '-t', target, ...keys);
}

/** A row without the blanks its window ends it in. Not trimEnd(), which takes a no-break space off too: tmux doesn't. */
const drawnRow = (row: string) => row.replace(/ +$/, '');
/** Words as a tmux format reads them back: its own signs told apart from ours. */
const literal = (s: string) => s.replace(/[#,}]/g, '#$&');
/** A row as tmux looks for it: the whole of it, every sign to the letter ("&&" is not "||"). */
const rowPattern = (row: string) => literal(`^${row.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}$`);
/** What an agent's hook reports on its window, all of it at once: a report by its second, so its words count too. */
const REPORT = ['@ah-state', '@ah-state-at', '@ah-harness', '@ah-ask', '@ah-wants'];
/** Past this many bytes a report is compared by its length: tmux takes 16 KB in one command, and it shares them with the rows. */
const REPORT_WHOLE = 4000;

/** A screen as it was read (captureAsking): its rows as drawn, and what the hook had reported, in tmux's own words. */
export type Seen = { drawn: string[]; report: string[] };

/** Rows of a screen, both ends of them too. */
export type Rows = { from: number; to: number };

/**
 * Whether tmux can compare a paste's words (`buffer_full`, from 3.6 on) and has room for one more: at its limit
 * (50, `buffer-limit`) the oldest thing the user copied would go for it. `said`: its version and limit, then a line for each it holds.
 */
export function readsAtOnce(said: string): boolean {
  const [first, ...held] = said.trim().split('\n');
  const [, major, minor, limit] = /^(?:next-)?(\d+)\.(\d+)\S* (\d+)$/.exec(first) ?? [];
  return (Number(major) > 3 || (Number(major) === 3 && Number(minor) >= 6)) && held.length < Number(limit);
}

/** A pane's screen, as capturePane reads it or (`rows`) as the window breaks it, and where its cursor stood in that moment. */
export async function captureWithCursor(target: string, rows = false): Promise<{ lines: string[]; cursor: string }> {
  const lines = (await tmux('capture-pane', '-p', ...(rows ? [] : ['-J']), '-t', target, ';', 'display-message', '-p', '-t', target, CURSOR)).trimEnd().split('\n');
  return { cursor: lines.pop()!, lines };
}
const CURSOR = '#{cursor_x}.#{cursor_y}';

/** What of a screen must still stand: how one row begins, if one can be named, and its cursor's place. It goes to tmux in a file, not on a command line: it may be a one-time code. */
export type There = { row?: string; cursor?: string };
const isThere = ({ row, cursor }: There) => {
  const still = cursor ? `#{==:${CURSOR},${cursor}}` : '1';
  return row ? `#{&&:#{C/r:${`^ *${row.trim().replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}`.replace(/[#,}]/g, '#$&')}},${still}}` : still;
};

/** Text, without an Enter, only while `there` still stands: tmux looks and types in one step. False: it moved, and nothing was typed. `clear`: Ctrl+U before it, in that same step. */
export async function pasteWhileThere(target: string, text: string, there: There, clear = false): Promise<boolean> {
  await leaveCopyMode(target);
  return pasteOnce(target, text, { there, clear }).then(() => true, (err) => {
    if (err instanceof PasteError && !err.typed) return false;
    throw err;
  });
}

/** Names one look's options apart from another's, on the same window at the same time. */
let looks = 0;

/**
 * Keys for what was read on a screen: tmux looks once more, in the same step as it types, that what was read still
 * stands there and that the hook has reported nothing since. False: something changed, and nothing was typed. A look of
 * our own is as old as it takes to start the tmux that types: tens of milliseconds on a busy machine, long enough for
 * the next request to be drawn.
 *
 * `rows` from one to another: every row of a request, in its order and to the letter, the empty ones and those that stand
 * twice too. A tmux format finds a row only at the first place it stands, so they're read at once, as a paste of tmux's
 * own that is gone again in the same step (0.2 ms, however tall). Where that can't be (`readsAtOnce`), one after the other
 * in copy mode, whose cursor's line a format gives: 5 ms for 10 rows, 8 for 40, in which what the agent draws isn't seen.
 * Nobody sees either: tmux draws only when the step is over.
 * As a list: rows that are found anywhere, each at its first place, for a further key of an answer (stillAsked).
 */
export async function sendKeysWhile(target: string, seen: Seen, rows: Rows | string[], ...keys: string[]): Promise<boolean> {
  const drawn = seen.drawn.map(drawnRow);
  const type = `if-shell -F -t ${q(target)} '#{pane_in_mode}' ${q(`send-keys -t ${q(target)} -X cancel`)} ; send-keys -t ${q(target)} ${keys.map(q).join(' ')} ; display-message -p typed`;
  if (!Array.isArray(rows)) {
    const read = drawn.slice(rows.from, rows.to + 1);
    if (!read.some(Boolean)) return false;
    const [now, was] = [`@ah-now-${process.pid}-${++looks}`, `@ah-was-${process.pid}-${looks}`];
    const set = (flags: string, name: string, value: string) => ['set-option', flags, '-t', target, name, value];
    const unset = (name: string) => [';', 'set-option', '-pu', '-t', target, name];
    // All of it as it was, each row ended. From a file: more than a command line of tmux holds, and nobody's to read in `ps`.
    const then = [...read, ...seen.report].map((row) => `${row}\n`).join('');
    const room = await tmuxPrivately(...set('-p', was, then), ';', 'display-message', '-p', '-t', target, '#{version} #{buffer-limit}', ';', 'list-buffers', '-F', '#{buffer_name}');
    const same = (is: string) => ['if-shell', '-F', '-t', target, `#{==:${is},#{${was}}}`, type, 'display-message -p refused'];
    const report = REPORT.map((o) => `#{${o}}\n`).join('');
    if (readsAtOnce(room)) {
      const out = await tmux('capture-pane', '-t', target, '-S', String(rows.from), '-E', String(rows.to), ';', ...same(`#{buffer_full}${report}`), ';', 'delete-buffer', ...unset(was));
      return out.trim() === 'typed';
    }
    const copy = (...args: string[]) => [';', 'send-keys', '-t', target, '-X', ...args];
    // From a file: a tall request's rows are more than one command line of tmux holds.
    const out = await tmuxPrivately(
      'if-shell', '-F', '-t', target, '#{pane_in_mode}', `send-keys -t ${q(target)} -X cancel`, ';', 'copy-mode', '-t', target, ...copy('top-line'), ...(rows.from ? copy('-N', String(rows.from), 'cursor-down') : []),
      ...read.flatMap((_, i) => [...(i ? copy('cursor-down') : []), ';', ...set('-paF', now, '#{s/ +$//:copy_cursor_line}\n')]),
      ...copy('cancel'), ';', ...set('-paF', now, report), ';', ...same(`#{${now}}`), ...unset(was), ...unset(now),
    );
    return out.trim() === 'typed';
  }
  const told = seen.report.map((v, i) => (Buffer.byteLength(v) > REPORT_WHOLE ? [`#{n:${REPORT[i]}}`, String(Buffer.byteLength(v))] : [`#{${REPORT[i]}}`, literal(v)]));
  const looked = [...new Set(rows.map(drawnRow))].map((row) => ({ row, line: drawn.indexOf(row) + 1 }));
  // Nothing to hold on to, or a row that wasn't there: any screen would do.
  if (!looked.length || looked.some((l) => !l.line)) return false;
  const is = [...looked.map((l) => `#{C/r:${rowPattern(l.row)}}`), ...told.map(([now]) => now)].join(' ');
  const was = [...looked.map((l) => l.line), ...told.map(([, then]) => then)].join(' ');
  return (await tmux('if-shell', '-F', '-t', target, `#{==:${is},${was}}`, type, 'display-message -p refused')).trim() === 'typed';
}

/** Forgets what was told of a request of a window (`entry`), in whichever of its three forms (bin/ah-hook.js). */
export async function forgetTold(windowId: string, entry: string): Promise<void> {
  if (/^[\w:-]+$/.test(entry)) await tmux('set-option', '-w', '-q', '-F', '-t', windowId, '@ah-told', `#{s/(main|Main|MAIN|sub|Sub|SUB)${entry.replace(/^[a-z]+/, '').replaceAll(':', '.')} ?//:@ah-told}`);
}

/** Puts `kept` in the place of all that was told, unless a hook told something since (`told`). */
export async function keepTold(windowId: string, told: string, kept: string): Promise<void> {
  if (/^[\w: -]+$/.test(told + kept)) await tmux('if-shell', '-F', '-t', windowId, `#{==:#{@ah-told},${told}}`, `set-option -w -q -t ${windowId} @ah-told '${kept}'`);
}

/** Forgets a permission notice whose request is over, unless another came since. */
export async function forgetWants(windowId: string, wants: string): Promise<void> {
  const at = /^\d+/.exec(wants)?.[0];
  if (at) await tmux('if-shell', '-F', '-t', windowId, `#{m:${at} *,#{@ah-wants}}`, `set-option -w -q -u -t ${windowId} @ah-wants`);
}

export async function setWindowOption(windowId: string, key: string, value: string): Promise<void> {
  await tmux('set-option', '-w', '-q', '-t', windowId, key, value);
}

/** Several window options in one tmux call. */
export async function setWindowOptions(windowId: string, options: Record<string, string>): Promise<void> {
  const args = Object.entries(options).flatMap(([k, v], i) => [...(i ? [';'] : []), 'set-option', '-w', '-q', '-t', windowId, k, v]);
  if (args.length) await tmux(...args);
}

export async function renameWindow(windowId: string, name: string): Promise<void> {
  await tmux('rename-window', '-t', windowId, name);
}

export async function killWindow(windowId: string): Promise<void> {
  const left = await leftBySetup(windowId).catch(() => []);
  await tmux('kill-window', '-t', windowId);
  for (const pid of left) {
    try {
      process.kill(pid, 'SIGHUP');
    } catch {} // gone with it
  }
}

/** What a setup's line left running in the background (`server &`). No job of the window's shell, it wouldn't hear that its terminal is gone. */
async function leftBySetup(windowId: string): Promise<number[]> {
  const [id, setUp, shell, tty] = (await tmux('display-message', '-p', '-t', windowId, `#{window_id}\t#{${SET_UP}}\t#{pane_pid}\t#{pane_tty}`)).trimEnd().split('\t');
  return id === windowId && setUp && tty ? leftOnTerminal(tty, Number(shell)) : [];
}

/** What runs in the foreground of a window's pane ("claude", or "bash" back at its prompt). */
export async function paneCommand(windowId: string): Promise<string> {
  return (await tmux('display-message', '-p', '-t', windowId, '#{pane_current_command}')).trim();
}

/** The process a window's pane began with: its shell, or the agent started in its place. */
export async function panePid(windowId: string): Promise<number> {
  return Number((await tmux('display-message', '-p', '-t', windowId, '#{pane_pid}')).trim());
}

/**
 * Whether the program in a pane has asked for pastes in brackets, as an agent's TUI does once it has
 * the terminal (and a shell only while at its own prompt). Null where tmux can't say (before 3.7
 * the format is unknown, and reads as nothing).
 */
export async function takesPastes(windowId: string): Promise<boolean | null> {
  const flag = (await tmux('display-message', '-p', '-t', windowId, '#{bracket_paste_flag}')).trim();
  return flag === '1' ? true : flag === '0' ? false : null;
}

export async function capturePane(windowId: string, lines: number): Promise<string> {
  return tmux('capture-pane', '-p', '-J', '-t', windowId, '-S', String(-lines));
}

/**
 * Where a setup's line has been typed, rows come with what stands over them as well, themselves at its end: by that ah tells which
 * of them the setup left (setupSaid.ts). The first of the rows is whole there, however far up its line began. `headless`: that
 * line goes up to the first row the window still has, so its beginning may be gone.
 */
export type Over = { text: string; headless: boolean };
/** So many rows over them, and more where they begin within a line longer than that. */
const OVER = 200;
const overToo = (target: string, from: number, to: string[]) => [';', 'display-message', '-p', END, ';', 'if-shell', '-F', '-t', target, `#{${SET_UP}}`, ['capture-pane', '-p', '-J', '-t', q(target), '-S', String(-from), ...to].join(' ')];
async function wholeFirst<T extends { text: string; over: string; history: number }>(from: number, read: (over: number) => Promise<T>): Promise<Omit<T, 'over' | 'history'> & { over: Over | null }> {
  const rows = (text: string) => text.split('\n').length;
  for (let n = from + OVER; ; n *= 4) {
    const { over, history, ...got } = await read(n);
    const whole = rows(over) > rows(got.text);
    if (!over || whole || n >= history) return { ...got, over: over ? { text: over, headless: !whole && history > from } : null };
  }
}

/** A window's rows, how wide it is, and what stands over them where a setup's line has been typed there: one answer, so they belong together. */
const captureRowsOf = (windowId: string, from: number, ...to: string[]) =>
  wholeFirst(from, async (over) => {
    const out = await tmux('display-message', '-p', '-t', windowId, '#{pane_width} #{history_size}', ';', 'capture-pane', '-p', '-J', '-t', windowId, '-S', String(-from), ...to, ...overToo(windowId, over, to));
    const end = out.indexOf('\n');
    const [width, history] = out.slice(0, end).split(' ').map(Number);
    const [text, more] = out.slice(end + 1).split(`${END}\n`);
    if (more === undefined) throw new Error('tmux did not answer whole');
    return { text, over: more, width: width || 0, history };
  });

/** A window's screen. `above`: with that many rows of what has scrolled off. */
export const captureScreen = (windowId: string, above = 0) => captureRowsOf(windowId, above);

async function leaveCopyMode(target: string): Promise<void> {
  if ((await tmux('display-message', '-p', '-t', target, '#{pane_in_mode}')).trim() === '1') await tmux('send-keys', '-t', target, '-X', 'cancel');
}

/** A window's screen and what its agent's hook last reported, as they are at one moment: tmux answers both in one go. */
export async function captureAsking(windowId: string): Promise<Seen & { screen: string; over: Over | null; width: number; hook: { state: string; at: number; harness: string; ask: string; wants: string; told: string } }> {
  const format = [...REPORT.map((o) => `#{${o}}`), '#{@ah-told}', '#{pane_width}', '#{history_size}'].join(SEP) + END;
  const { text: screen, ...got } = await wholeFirst(0, async (n) => {
    const out = await tmux('display-message', '-p', '-t', windowId, format, ';', 'capture-pane', '-p', '-J', '-t', windowId, ';', 'display-message', '-p', END, ';', 'capture-pane', '-p', '-t', windowId, ...overToo(windowId, n, []));
    // Its screen twice: a line the window broke as one, and as the rows it's drawn in.
    const [said, text, drawn, over] = out.split(`${END}\n`);
    if (over === undefined) throw new Error('tmux did not answer whole');
    const report = fields(said);
    const history = Number(report.pop()) || 0;
    const width = Number(report.pop()) || 0;
    const told = report.pop() ?? '';
    const [state, at, harness, ask, wants] = report;
    return { text, over, history, width, drawn: drawn.split('\n'), report, hook: { state, at: Number(at) || 0, harness, ask, wants, told } };
  });
  return { screen, ...got };
}

/** A pane's screen row by row, a line longer than the window broken where the window breaks it. */
export async function captureRows(windowId: string): Promise<string[]> {
  return (await tmux('capture-pane', '-p', '-t', windowId)).split('\n');
}

/** The last `lines` of scrollback above a pane's screen, without the screen. */
export async function captureHistory(windowId: string, lines: number): Promise<{ text: string; over: Over | null }> {
  // With none, tmux clamps the range to the screen's first line instead.
  const kept = Number((await tmux('display-message', '-p', '-t', windowId, '#{history_size}')).trim());
  return kept ? captureRowsOf(windowId, Math.min(lines, kept), '-E', '-1') : { text: '', over: null };
}

export async function windowExists(windowId: string): Promise<{ session: string } | null> {
  const w = (await listWindows()).find((w) => w.windowId === windowId);
  return w ? { session: w.session } : null;
}

/** Smaller than this and an agent's screen is cut short: a phone's. */
const isFull = (cols: string, rows: string) => Number(cols) >= 80 && Number(rows) >= 24;

/**
 * Before a terminal opens on a window: notes the size it has, if that's a full one. tmux gives a window
 * the size of whoever used it last and leaves it at that, so once a phone's terminal had been open
 * on it, an agent would go on drawing for 49 columns with nobody there, half of what it asks cut off.
 */
export async function noteSize(windowId: string): Promise<void> {
  const [cols, rows] = (await tmux('display-message', '-p', '-t', windowId, '#{window_width} #{window_height}')).trim().split(' ');
  if (isFull(cols, rows)) await setWindowOption(windowId, '@ah-size', `${cols}x${rows}`);
}

/** Gives a window left small its noted size back, once no terminal is open on it: ah's or your own. One you gave a size or a rule for it keeps that. */
export async function giveSizeBack(windowId: string): Promise<void> {
  const [open, yours, here] = await Promise.all([tmux('list-clients', '-F', '#{window_id}'), tmux('show-options', '-wqv', '-t', windowId, 'window-size'), tmux('display-message', '-p', '-t', windowId, '#{window_width} #{window_height} #{window-size} #{window_activity} #{?#{@ah-seen},#{@ah-seen},0} #{@ah-size}')]);
  if (open.split('\n').includes(windowId)) return;
  const [cols, rows, how, activity, seen, size] = here.trim().split(' ');
  const [, x, y] = /^(\d+)x(\d+)$/.exec(size ?? '') ?? [];
  if (!x || yours.trim() || how === 'manual' || isFull(cols, rows)) return;
  // What it draws for its new size is nothing new: a window that was read and quiet stays read.
  const now = Math.floor(Date.now() / 1000);
  const read = Number(seen) > 0 && Number(activity) <= Number(seen) && now - Number(activity) > 1;
  // resize-window pins it, so the pin goes in the same step: the next terminal decides again.
  await tmux(...(read ? ['set-option', '-w', '-t', windowId, '@ah-seen', String(now + 1), ';'] : []), 'resize-window', '-t', windowId, '-x', x, '-y', y, ';', 'set-option', '-w', '-u', '-t', windowId, 'window-size');
}

/**
 * Ends a viewer's session, unless it's the last to hold the windows: their own session was ended,
 * and they'd end with this one. Looked at and done in one step of tmux.
 */
export async function endViewer(viewer: string): Promise<void> {
  await tmux('if-shell', '-F', '-t', `=${viewer}:`, '#{==:#{session_group_size},1}', '', `kill-session -t '=${viewer}'`);
}

/** Removes viewer sessions left behind by a crashed server, and gives the windows they left small their size back. */
export async function cleanupViewers(): Promise<void> {
  try {
    const out = await tmux('list-sessions', '-F', `#{session_name}${SEP}#{session_attached}`);
    for (const line of out.split('\n')) {
      const [name, attached] = fields(line);
      if (name?.startsWith(VIEWER_PREFIX) && attached === '0') {
        await endViewer(name).catch(() => {});
      }
    }
    const noted = (await tmux('list-windows', '-a', '-F', '#{window_id} #{@ah-size}')).split('\n').filter((l) => /x\d+$/.test(l)).map((l) => l.split(' ')[0]);
    for (const id of new Set(noted)) await giveSizeBack(id).catch(() => {});
  } catch (err) {
    if (!isNoServer(err)) throw err;
  }
}

function isNoServer(err: unknown): boolean {
  const msg = String((err as { stderr?: string }).stderr ?? err);
  // An alive-but-empty server answers `list-windows -a` with "no current
  // target" — for these list calls that is the same as no server: no windows.
  return /no server running|error connecting|No such file or directory|no current target/.test(msg);
}

// tmux session names cannot contain '.' or ':'.
export function sanitizeSessionName(name: string): string {
  return name.replace(/[.:]/g, '-').trim();
}

/** A paste that failed. `typed` says whether any of the text reached the window. */
export class PasteError extends Error {
  typed: boolean;
  constructor(message: string, typed: boolean) {
    super(message);
    this.typed = typed;
  }
}

/**
 * What sits unsent in an agent's input box. Claude Code draws the box between two
 * rules, "❯ " first: '' when it is empty (or shows one of its hints, HINT), null when
 * the screen has no such box (a shell, a dialog, another TUI): then nobody knows.
 */
export function pendingInput(screen: string, between = ' '): string | null {
  const lines = screen.split('\n');
  const rules = lines.flatMap((l, i) => (/^\s*─{8,}\s*$/.test(l) ? [i] : []));
  if (rules.length < 2) return null;
  const box = lines.slice(rules[rules.length - 2] + 1, rules[rules.length - 1]);
  // A picker between the rules ("❯ 1. Yes") is not the input; it says how to answer it under
  // them. A box can start with "1." too: a message that's a numbered list, typed or handed back.
  if (!box.length || !/^❯(\s|$)/.test(box[0]) || lines.slice(rules[rules.length - 1] + 1).some((l) => PICKER_HINT.test(l))) return null;
  const text = [box[0].slice(1), ...box.slice(1)].map((l) => l.trim()).join(between).trim();
  return HINT.test(text) || HOLDS_HINT.test(text) ? '' : text;
}

/**
 * What Claude Code (2.1.358) writes in its empty box itself, in exactly these words. Its third
 * hint, "Message @name…", is left as text: that box is one of its teammates', not the session's.
 */
const HINT = /^Try ".*"$/;
/** It holds messages typed during its turn, and takes them at its next tool call. */
const HOLDS_HINT = /^Press up to edit queued messages(, Enter to send them now)?$/;

/** Claude Code holds messages it was given during its turn: its empty box says so (HOLDS_HINT). Pure. */
export function holdsMessages(screen: string): boolean {
  const lines = screen.split('\n');
  const rules = lines.flatMap((l, i) => (/^\s*─{8,}\s*$/.test(l) ? [i] : []));
  if (rules.length < 2) return false;
  const box = lines.slice(rules[rules.length - 2] + 1, rules[rules.length - 1]).map((l) => l.trim()).join(' ');
  return box.startsWith('❯') && HOLDS_HINT.test(box.slice(1).trim());
}
/** Whether the agent in the window holds messages it hasn't taken yet (see holdsMessages). */
export const holding = (target: string) => tmux('capture-pane', '-p', '-t', target).then(holdsMessages, () => false);

/** The line under a picker that says how to answer it (Claude Code's question dialog, a trust prompt). */
const PICKER_HINT = /Enter to (select|confirm)|to navigate|Esc to cancel/;

/**
 * The same for Codex (0.177–0.179): its box is between two rules too, "› " first. Read with the
 * screen's styles, since an empty one shows its hint ("Ask Codex to do anything") only dimmer.
 */
export function codexInput(styled: string, between = ' '): string | null {
  const raw = styled.split('\n');
  const plain = raw.map((l) => l.replace(/\x1b\[[\d;]*m/g, ''));
  const rules = plain.flatMap((l, i) => (/^\s*─{8,}\s*$/.test(l) ? [i] : []));
  if (rules.length < 2) return null;
  const [top, foot] = [rules[rules.length - 2] + 1, rules[rules.length - 1]];
  if (foot <= top || !/^›(\s|$)/.test(plain[top])) return null;
  const text = [plain[top].slice(1), ...plain.slice(top + 1, foot)].map((l) => l.trim()).join(between).trim();
  return /^(?:\x1b\[[\d;]*m)*›(?:\x1b\[[\d;]*m)*\s*\x1b\[(?:0;)?2m/.test(raw[top]) ? '' : text;
}
/** What sits unsent in a Codex window's input box now (see codexInput). */
export const codexBox = (target: string) => tmux('capture-pane', '-e', '-p', '-t', target).then((s) => codexInput(s), () => null);

/** Grok's rounded composer: "╭ … ╮" over "│ ❯ …", closed by "╰ … ╯". */
const GROK_LID = /^\s*╭.*╮\s*$/;
const GROK_FOOT = /^\s*╰.*╯\s*$/;
const GROK_PROMPT = /^\s*│\s*[❯›>](?:\s|$)/;
/** A plan to approve is told on the box's edge, or on the line over it, before its keys are drawn. */
const GROK_PLAN = /· plan approval ─*╯\s*$/;
const GROK_PLAN_OVER = /^\s*\S Waiting for plan approval$/;
/**
 * What only a request says under that box (the same words as agentgate.ts ASKED_BELOW). A mode line
 * ("Shift+Tab:mode") is not one of them: the box is still the composer's.
 */
const GROK_ASKED = /\bto (?:navigate|select|confirm)\b|↑\/↓|\benter (?:select|submit|confirm)\b|^\s*[❯›>↑↓]?\s*\d{1,2}[.)]\s|^\s*┃|^\s*(?:do|would) you (?:want|like) to\b|^\s*(?:requesting permission for:|run this command\?)|\d+\/\d+:select\b|\btab:next answer\b|\ba:approve\b/i;
/** How many lines may sit under the box. More than that and it is not the composer at the bottom. */
const UNDER_GROK = 14;

/** One row of Grok's box, borders off. '' is an empty row; null is a row that is not the box. */
function grokRow(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed) return '';
  if (!trimmed.startsWith('│')) return null;
  let rest = trimmed.slice(1).trimStart();
  if (rest.endsWith('│')) rest = rest.slice(0, -1).trimEnd();
  return rest;
}

/**
 * What sits unsent in Grok's input box. '' when the rounded composer is empty, the words when
 * you've typed, null when there is no such box or a request stands where it does (a plan to
 * approve, a question, keys under the box): then nobody knows, and nothing is typed in.
 * An empty one is blank, not a dim hint. Words a plan screen leaves in the box ("Build anything")
 * count as typed when that edge is not there.
 */
export function grokInput(screen: string, between = ' '): string | null {
  const lines = screen.split('\n');
  const round = lines.findLastIndex((l) => GROK_FOOT.test(l));
  if (round < 0) return null;
  const lid = lines.slice(0, round).findLastIndex((l) => GROK_LID.test(l));
  if (lid < 0 || lid + 1 >= round) return null;
  let above = lid - 1;
  while (above >= 0 && !lines[above].trim()) above--;
  if (GROK_PLAN.test(lines[round]) || GROK_PLAN_OVER.test(lines[above] ?? '')) return null;
  const under = lines.slice(round + 1).filter((l) => l.trim());
  if (under.length > UNDER_GROK || under.some((l) => GROK_ASKED.test(l))) return null;
  const inner = lines.slice(lid + 1, round);
  if (!GROK_PROMPT.test(inner[0] ?? '')) return null;
  const rows: string[] = [];
  for (const line of inner) {
    const row = grokRow(line);
    if (row === null) return null;
    rows.push(row);
  }
  const glyph = /^[❯›>](?:\s|$)/.exec(rows[0] ?? '');
  if (!glyph) return null;
  return [rows[0].slice(glyph[0].length), ...rows.slice(1)].map((s) => s.trim()).join(between).trim();
}
/** What sits unsent in a Grok window's input box now (see grokInput). */
export const grokBox = (target: string) => tmux('capture-pane', '-p', '-t', target).then((s) => grokInput(s), () => null);

const screen = (target: string) => tmux('capture-pane', '-p', '-t', target).then((s) => pendingInput(s), () => null);
/** The rows of that box, as drawn; none when there's no box to read. Codex is styled; Grok is rounded; otherwise Claude's. */
export const boxRows = async (target: string, which: boolean | 'grok' = false): Promise<string[]> => {
  const codex = which === true;
  const read = which === 'grok' ? grokInput : codex ? codexInput : pendingInput;
  const s = await tmux('capture-pane', ...(codex ? ['-e'] : []), '-p', '-t', target);
  return (read(s, '\n') ?? '').split('\n');
};
/** What sits unsent in the window's input box now (see pendingInput). */
export const inputBox = screen;

/** Polls the input box until `done` says so, or `ms` pass; returns the last reading. */
async function watchInput(target: string, done: (s: string | null) => boolean, ms: number, read = screen): Promise<string | null> {
  const until = Date.now() + ms;
  for (;;) {
    const s = await read(target);
    if (done(s) || Date.now() >= until) return s;
    await new Promise((r) => setTimeout(r, 40));
  }
}

/**
 * Empties an input box (see pendingInput) that has text in it within `ms`, and says
 * whether it did. Ctrl+U takes Claude Code's box a line at a time, read again after
 * each. Not Ctrl+C, which clears it at once: a second Ctrl+C in the next second or
 * so quits Claude Code, even with text in the box, and two stops in a row press two.
 */
export async function clearInput(target: string, ms: number, read = screen): Promise<boolean> {
  let typed = await watchInput(target, (s) => !!s, ms, read);
  if (!typed) return false;
  for (let i = 0; typed && i < 40; i++) {
    const was = typed;
    await sendKeys(target, 'C-u');
    typed = await watchInput(target, (s) => s !== was, 200, read);
  }
  return typed === '';
}

/**
 * Types text into a window as one paste (bracketed if the app asked for it), so a
 * multi-line prompt arrives as a single message instead of one submit per line.
 * With `enter`, an agent that shows its input box gets the Enter once the text is
 * in it, and again if the text is still there after: an Enter can be lost (taken as
 * a newline in the paste), leaving the prompt typed but never sent.
 * Image paths among words go in as pastes of their own, in their places (imagePieces):
 * an agent with an input box swaps each for "[Image #N]" a moment later, which is
 * awaited before the words after them.
 */
/**
 * tmux's own test, made the moment it acts: the pane's foreground isn't a shell (its agent still
 * runs). Read by tmux, not by ah first: an agent exiting between ah's look and the keys can't
 * leave them to its shell.
 */
const AGENT_UP = '#{?#{m/r:^-?(bash|zsh|fish|sh|dash|ksh|mksh|tcsh|nu|xonsh|elvish)$,#{pane_current_command}},,1}';
const q = (a: string) => `'${a.replace(/'/g, `'"'"'`)}'`;

/** The agent left its shell in the pane: nothing of the message was left for the shell to run. */
export class ShellBehind extends PasteError {
  constructor() {
    super("its agent isn't running in its window; nothing was typed into its shell", false);
  }
}

/** Words from before stand in its box and couldn't be taken out: the message would have gone in as one with them. */
export class BoxHeld extends PasteError {
  constructor() {
    super("words from before are still in the terminal's box and couldn't be taken out; send them there with Enter, or clear them", false);
  }
}

/** The agent is asking something: the message would have answered it (its Enter takes the highlighted row). */
export class PromptUp extends PasteError {
  constructor() {
    super('it asks you something first; nothing was typed into its prompt', false);
  }
}

/** It began to ask while the message went in: the text may stand in its box, and its Enter wasn't pressed. Counts as not typed: it's taken out before it goes in again (Core.clearLeft). */
export class EnterHeld extends PromptUp {
  constructor() {
    super();
    this.message = 'it began to ask you something as the message went in: its Enter was held back';
  }
}

/**
 * Runs `command` (a tmux command line) in `target` only while its agent runs; otherwise `orElse`
 * (keys for the shell that's there instead) and ShellBehind.
 */
async function whileAgent(target: string, command: string, orElse = '', run = tmux as (...args: string[]) => Promise<string>): Promise<void> {
  const mark = randomUUID().slice(0, 8);
  await run('if-shell', '-F', '-t', target, AGENT_UP, command, `${orElse ? `${orElse} ; ` : ''}set-option -p -t ${q(target)} @ah-refused ${mark}`);
  if ((await tmux('display-message', '-p', '-t', target, '#{@ah-refused}').catch(() => '')).trim() === mark) throw new ShellBehind();
}

/** Something else than the pane's own shell has it: what's left there would be that one's. */
export class NotItsShell extends PasteError {
  constructor() {
    super('its shell isn’t at its prompt', false);
    this.name = 'NotItsShell';
  }
}

/**
 * Runs `command` in `target` only while the pane's own shell is in front, else NotItsShell: tmux names what's in
 * front, and the system says whether that is the shell itself or something it runs, both as the command goes in.
 */
async function whileShell(target: string, command: string): Promise<void> {
  const mark = randomUUID().slice(0, 8);
  const no = `set-option -p -t ${q(target)} @ah-refused ${mark}`;
  const own = `test "$(ps -o tpgid= -p #{pane_pid} | tr -d " ")" = "#{pane_pid}"`;
  await tmux('if-shell', '-F', '-t', target, AGENT_UP, no, `if-shell -t ${q(target)} ${q(own)} ${q(command)} ${q(no)}`);
  if ((await tmux('display-message', '-p', '-t', target, '#{@ah-refused}').catch(() => '')).trim() === mark) throw new NotItsShell();
}

/** The screen, without its empty rows, would take an Enter as an answer. `before`: as it was right before the text went in, where that's known. */
type Asks = (tail: string[], before?: string[]) => boolean;

/** A screen's rows, a line the window broke as one, without the empty ones; and where its cursor stands. */
const rowsNow = async (target: string) => {
  const { lines, cursor } = await captureWithCursor(target, true);
  return { tail: lines.map((l) => l.trimEnd()).filter((l) => l.trim()), cursor };
};

/**
 * Enter for a message, never for a request drawn since: the screen is read right before, and tmux types it only while the
 * lowest row that was read, one with none of `text` in it, and the cursor still stand where they did: an agent draws its
 * requests in that row's place. One that never holds still (a clock) doesn't keep the message: after four tries the look
 * alone is what there is. False: it asks something, and nothing was pressed.
 */
export async function pressEnter(target: string, asks: Asks, { text = '', agent = false, before }: { text?: string; agent?: boolean; before?: string[] } = {}): Promise<boolean> {
  await leaveCopyMode(target);
  const typed = text.replace(/\s+/g, '');
  const own = (l: string) => typed && (typed.includes(l) || l.includes(typed.slice(0, 6)));
  for (let tries = 0; ; tries++) {
    const { tail, cursor } = await rowsNow(target);
    if (asks(tail, before)) return false;
    const row = tail.map((l) => l.slice(0, 36)).findLast((l) => /\p{L}{3}/u.test(l) && !own(l.replace(/\s+/g, '')));
    const mark = randomUUID().slice(0, 8);
    const enter = `send-keys -t ${q(target)} Enter`;
    const press = tries < 4 ? `if-shell -F -t ${q(target)} ${q(isThere({ row, cursor }))} ${q(enter)} ${q(`set-option -p -t ${q(target)} @ah-moved ${mark}`)}` : enter;
    // Privately: the row is the agent's words, and may say anything.
    if (agent) await whileAgent(target, press, `send-keys -t ${q(target)} C-u`, tmuxPrivately);
    else await tmuxPrivately('if-shell', '-F', '-t', target, '1', press);
    if (tries >= 4 || (await tmux('display-message', '-p', '-t', target, '#{@ah-moved}').catch(() => '')).trim() !== mark) return true;
  }
}

/** `asks`: whether its screen asks something by now, so a message's Enter would answer it. Left out where it may. */
export async function pasteText(target: string, text: string, enter: boolean, o: { agent?: boolean; shell?: boolean; asks?: Asks } = {}): Promise<void> {
  const fail = (typed: boolean) => (err: unknown) => {
    if (err instanceof ShellBehind || err instanceof NotItsShell || err instanceof EnterHeld) throw err;
    throw new PasteError((err as Error)?.message ?? String(err), typed || (err instanceof PasteError && err.typed));
  };
  await leaveCopyMode(target).catch(fail(false));
  const boxed = enter && (await screen(target).catch(() => null)) !== null;
  const pieces = (boxed && imagePieces(text)) || [{ text, images: 0 }];
  const was = enter && o.asks ? (await rowsNow(target).catch(() => null))?.tail : undefined;
  let typed = false;
  for (const piece of pieces) {
    const before = piece.images ? imageTags(await screen(target)) : 0;
    await pasteOnce(target, piece.text, o).catch(fail(typed));
    typed = true;
    // Not there in time (a file it couldn't read stays a path): the words go in anyway.
    if (piece.images) await watchInput(target, (s) => imageTags(s) >= before + piece.images, 3000);
  }
  if (!enter) return;
  // Into an agent's window, the Enter goes only while the agent runs; its shell back instead, the
  // line it would have run is cleared (a bracketed paste there runs nothing by itself).
  const calm = async (asks: Asks) => {
    if (!(await pressEnter(target, asks, { text, agent: o.agent, before: was }))) throw new EnterHeld();
  };
  const press = () => (o.asks ? calm(o.asks) : o.agent ? whileAgent(target, `send-keys -t ${q(target)} Enter`, `send-keys -t ${q(target)} C-u`) : sendKeys(target, 'Enter')).catch(fail(true));
  if (!boxed) {
    // Give TUIs a beat to finish ingesting the paste before submitting it.
    await new Promise((r) => setTimeout(r, 150));
    await press();
    return;
  }
  const shown = await watchInput(target, (s) => s !== '', 1000);
  if (shown === '') console.warn(`${target}: the paste didn't show in the input box within 1s; pressing Enter anyway`);
  await press();
  // A slash command may open a picker, where a second Enter would choose for you. A message
  // its pictures start ("/up/a.png …") isn't one: the iOS app puts them first.
  for (let retry = 0; retry < 2 && !/^\/[\w:-]+(\s|$)/.test(text.trimStart()); retry++) {
    const left = await watchInput(target, (s) => !s, 1500);
    if (!left) return;
    console.warn(`${target}: Enter didn't submit the prompt (still in the input box); pressing it again`);
    await press();
  }
}

/** How many "[Image #N]" an input box shows. */
const imageTags = (box: string | null) => box?.match(/\[Image #\d+\]/g)?.length ?? 0;

/**
 * Words as they may be typed into a window: line breaks and tabs, and no other control character.
 * tmux pastes them as they come, so a paste's own end mark in them ended it, and what followed was
 * keys: a line cleared, a sentence, Enter, from nobody.
 */
export const typeable = (text: string): string => text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');

/**
 * One bracketed paste (if the app asked for it) through a buffer of its own. tmux may have done it and its
 * answer been lost (a loaded machine answers too late): the paste takes its buffer along in the same step, so
 * the buffer says which. Still there to be taken away, nothing was typed, nor will be by a paste that comes
 * late; gone, the text is in. Typed again on a lost answer, it went in twice, as one message.
 */
async function pasteOnce(target: string, text: string, { agent = false, shell = false, there, clear = false }: { agent?: boolean; shell?: boolean; there?: There; clear?: boolean } = {}): Promise<void> {
  const buffer = `ah-${process.pid}-${randomUUID()}`;
  const drop = () => tmux('delete-buffer', '-b', buffer).then(() => 'was there', (err) => (/\b(?:unknown|no) buffer\b/.test(String(err?.stderr ?? err)) ? 'gone' : 'no answer'));
  await new Promise<void>((resolve, reject) => {
    const p = spawn('tmux', ['load-buffer', '-b', buffer, '-'], { env: cleanEnv(), stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim() || `load-buffer exited ${code}`))));
    // Gone early (no server to load it into), it closes its end of the pipe: its exit says why.
    p.stdin.on('error', () => {});
    p.stdin.end(typeable(text));
  }).catch(async (err) => {
    await drop();
    throw err;
  });
  const paste = `paste-buffer -p -d -b ${q(buffer)} -t ${q(target)}`;
  const failed = await (shell ? whileShell(target, paste) : agent ? whileAgent(target, paste) : there ? tmuxPrivately('if-shell', '-F', '-t', target, isThere(there), `${clear ? `send-keys -t ${q(target)} C-u ; ` : ''}${paste}`) : tmux('paste-buffer', '-p', '-d', '-b', buffer, '-t', target)).then(() => null, (err: Error) => err);
  const left = await drop();
  if (failed instanceof ShellBehind || failed instanceof NotItsShell) throw failed;
  if (left === 'gone') return void (failed && console.warn(`${target}: tmux's answer to a paste was lost (${failed.message.trim().split('\n')[0]}); the text is in, so it isn't typed again`));
  if (left === 'was there') throw failed ?? (agent ? new ShellBehind() : new PasteError('nothing was typed', false));
  if (failed) throw new PasteError(failed.message, true);
}
