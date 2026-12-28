// Settings → System → Update the host: bring the checkout ah runs from up to the newest server
// on GitHub (origin's main) that serves the client asking, build it, and restart.
//
// A client says what it needs as the features it gates on (`requires`, name → version; the
// app's are `AppProtocol.requires`, held to its sources by packages/protocol/check-app.mjs).
// The target's own packages/protocol/versions.json says what it announces, so a server that
// wouldn't serve the app is refused before anything moves. The contract is additive
// (packages/protocol/README.md), so the newest main that announces enough is the one to run.
//
// What runs is what the server loaded when it started (`Running`), which needn't be the
// checkout's commit: a checkout moved on by hand (`git pull`) without a build and a restart
// still runs the old code, and a page built before the checkout last moved is the old page.
// GitHub is compared with what runs, and either of those is built and restarted into by an
// update (`rebuild`), as GitHub's newer main is, through the same watchdog.
//
// Only a fast-forward of a clean `main`: a checkout with local changes, on another branch, or
// ahead of GitHub is the owner's to sort out, and is refused with why. A build that fails puts
// the checkout back where it was and builds that again, so the host keeps running what it ran.
//
// A build that passes can still fail to run: a migration that fails, a crash at startup. So
// the restart into it is handed to a watchdog (server/updateWatchdog.ts) that this server
// starts from its own, working code: when the new server doesn't answer, the watchdog moves
// the checkout back, builds it, puts the database back if the update migrated it, and starts
// ah again. The update's record (update.json in the state directory) says how it ended.
//
// App releases are tagged `ios/v<version>` (scripts/tag-app-release.sh) on the commit the App
// Store build came from: that commit pins the app and the server it was tested with.
import { execFile, spawn } from 'node:child_process';
import { closeSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { pastHalfMade } from './halfMade.ts';
import { DomainError } from './errors.ts';
import { alive, ended, markRecord, readRecord, writeRecord, type UpdatePhase, type UpdatePlan } from './updateWatchdog.ts';

const exec = promisify(execFile);

export class UpdateError extends DomainError {}

/** Feature name → the contract version a client needs (`supports(name, version:)`). */
export type Requires = Record<string, number>;

export type HostVersion = {
  /** The checkout's HEAD. */
  commit: string;
  /** Its branch; null when detached. */
  branch: string | null;
  /** HEAD's commit time, ISO 8601. */
  committedAt: string;
  /** HEAD's subject line. */
  subject: string;
  /** No tracked file differs from HEAD. */
  clean: boolean;
  /** App releases whose tag (`ios/v<version>`) this checkout contains, oldest first: the app versions this server was built with or after. */
  appReleases: string[];
};

/** What this server loaded: the checkout's commit when it started, and when (ISO 8601). */
export type Running = { commit: string; startedAt: string };

/** Why the checkout as it is needs building and restarting into, though GitHub has nothing newer. */
export type Rebuild = { code: 'checkout_moved' | 'build_older'; message: string };

export type UpdateCheck = {
  /** The checkout. */
  current: HostVersion;
  /** What the server runs: the commit it started from. */
  running: Running;
  /** origin/main as just fetched, or the commit of it asked for (`to`). */
  target: { commit: string; committedAt: string; subject: string };
  /** Commits what runs is behind it. 0: up to date. */
  behind: number;
  /** The checkout differs from what runs (moved on without a restart), or the page is older than the checkout's last move: an update builds and restarts into it. */
  rebuild?: Rebuild;
  /** What the target lacks of `requires`, as "name version": empty when it serves the client. */
  missing: string[];
  /** Why the checkout can't be moved to it, when it can't. */
  blocked?: { code: string; message: string };
};

export type UpdateResult = { updated: boolean; from: string; to: string };

/** The branch an update follows, on origin (GitHub). */
export const UPDATE_BRANCH = 'main';
const APP_TAGS = 'ios/v*';
const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };

async function git(repo: string, args: string[], timeout = 15_000): Promise<string> {
  const { stdout } = await pastHalfMade(repo, args, () => exec('git', ['-C', repo, ...args], { timeout, maxBuffer: 4 * 1024 * 1024, env: GIT_ENV }));
  return stdout.trim();
}

/** The repository `dir` is in: the workspace root above apps/server. */
export async function repoRoot(dir: string): Promise<string> {
  return git(dir, ['rev-parse', '--show-toplevel']);
}

/** "1.10" sorts after "1.9". */
function byVersion(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** What the server loads now: the checkout's commit, read once at its start. Null outside a checkout. */
export async function startedFrom(repo: string): Promise<Running | null> {
  const commit = await git(repo, ['rev-parse', 'HEAD']).catch(() => '');
  return commit ? { commit, startedAt: new Date().toISOString() } : null;
}

/** When the checkout's HEAD last moved (its reflog), else its commit's time: seconds. */
async function movedAt(repo: string): Promise<number> {
  const reflog = await git(repo, ['log', '-g', '-1', '--format=%ct', 'HEAD']).catch(() => '');
  return Number(reflog || (await git(repo, ['log', '-1', '--format=%ct'])));
}

/** When the page was last built (its index.html), ms; null when there's none to compare. */
async function builtAt(dist: string | undefined): Promise<number | null> {
  return dist ? ((await stat(`${dist}/index.html`).catch(() => null))?.mtimeMs ?? null) : null;
}

/** Is `commit` on GitHub's main as last fetched (`remote` descends from it)? */
async function onMain(repo: string, commit: string, remote: string): Promise<boolean> {
  return git(repo, ['merge-base', '--is-ancestor', commit, remote]).then(() => true, () => false);
}

/** Does the checkout hold `commit` (HEAD descends from it)? */
async function contains(repo: string, commit: string): Promise<boolean> {
  return git(repo, ['merge-base', '--is-ancestor', commit, 'HEAD']).then(() => true, () => false);
}

/** Why the checkout as it is must be built and restarted into: it isn't what runs, or the page predates its last move. */
async function rebuildOf(repo: string, current: HostVersion, running: Running, dist?: string): Promise<Rebuild | undefined> {
  const short = (sha: string) => sha.slice(0, 8);
  if (running.commit !== current.commit) {
    return { code: 'checkout_moved', message: `The host runs ${short(running.commit)}, but its checkout is at ${short(current.commit)}: it moved without a build and a restart. Updating builds it and restarts into it.` };
  }
  const built = await builtAt(dist);
  if (built !== null && built < (await movedAt(repo)) * 1000) {
    return { code: 'build_older', message: `The host's page was built before its checkout last moved to ${short(current.commit)}. Updating builds it again and restarts.` };
  }
  return undefined;
}

export async function hostVersion(repo: string): Promise<HostVersion> {
  const [head, branch, status, tags] = await Promise.all([
    git(repo, ['log', '-1', '--format=%H%n%cI%n%s']),
    git(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => ''),
    git(repo, ['status', '--porcelain', '--untracked-files=no']),
    git(repo, ['tag', '--merged', 'HEAD', '--list', APP_TAGS]),
  ]);
  const [commit, committedAt, subject] = head.split('\n');
  return {
    commit,
    branch: branch || null,
    committedAt,
    subject: subject ?? '',
    clean: status === '',
    appReleases: tags.split('\n').filter(Boolean).map((t) => t.slice('ios/v'.length)).sort(byVersion),
  };
}

/** What `announced` (a versions.json) lacks of `requires`. Pure. */
export function missingFeatures(requires: Requires, announced: { features?: Record<string, number> }): string[] {
  const features = announced.features ?? {};
  return Object.entries(requires)
    .filter(([name, version]) => (features[name] ?? 0) < version)
    .map(([name, version]) => `${name} ${version}`)
    .sort();
}

/** A request's `requires`: an object of feature names to positive whole versions. */
export function parseRequires(raw: unknown): Requires {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new UpdateError(400, 'requires must be an object of feature versions');
  const out: Requires = {};
  for (const [name, version] of Object.entries(raw)) {
    if (!/^\w{1,48}$/.test(name) || !Number.isInteger(version) || (version as number) < 1) throw new UpdateError(400, `requires.${name.slice(0, 48)} must be a whole version of 1 or more`);
    out[name] = version as number;
  }
  if (Object.keys(out).length > 200) throw new UpdateError(400, 'requires names too many features');
  return out;
}

/** Why the checkout can't move, from what it holds alone (no fetch needed): another branch, or changes of its own. */
function localBlock(current: HostVersion): { code: string; message: string } | undefined {
  if (current.branch !== UPDATE_BRANCH) {
    return { code: 'not_main', message: `The host's checkout is on ${current.branch ? `branch ${current.branch}` : 'a detached commit'}, not ${UPDATE_BRANCH}: switch it back to update from GitHub.` };
  }
  if (!current.clean) return { code: 'local_changes', message: "The host's checkout has changes of its own: commit or discard them to update from GitHub." };
  return undefined;
}

/**
 * What runs, and the page the host serves (its built `dist`), as the server knows them. `to`:
 * the commit of GitHub's main to go to instead of its newest: its hub's, in a House, so every
 * machine runs one commit however far main has moved since.
 */
export type Serving = { running?: Running | null; dist?: string; to?: string };

/** A whole commit id, as a hub names one. */
export const COMMIT = /^[0-9a-f]{40}$/;

/** Fetch origin's main and say whether the checkout can move to it, and whether it serves `requires`. Moves nothing. */
export async function checkUpdate(repo: string, requires: Requires, api: number, serving: Serving = {}): Promise<UpdateCheck> {
  try {
    await git(repo, ['fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${UPDATE_BRANCH}:refs/remotes/origin/${UPDATE_BRANCH}`, '+refs/tags/ios/*:refs/tags/ios/*'], 90_000);
  } catch (err) {
    const why = String((err as { stderr?: unknown }).stderr ?? '').trim() || (err as Error).message;
    throw new UpdateError(502, `Couldn't reach GitHub to look for a newer server: ${why}`, 'fetch_failed');
  }
  const remote = `origin/${UPDATE_BRANCH}`;
  // Only a commit GitHub's main has: one this checkout's own origin holds, never one the asker brings.
  if (serving.to !== undefined && !(COMMIT.test(serving.to) && (await onMain(repo, serving.to, remote)))) {
    throw new UpdateError(409, `${String(serving.to).slice(0, 12) || 'That commit'} isn't on GitHub's ${UPDATE_BRANCH} as this host fetches it.`, 'not_on_main');
  }
  const target = serving.to ?? remote;
  const current = await hostVersion(repo);
  const [targetLine, versionsText] = await Promise.all([
    git(repo, ['log', '-1', '--format=%H%n%cI%n%s', target]),
    git(repo, ['show', `${target}:packages/protocol/versions.json`]).catch(() => ''),
  ]);
  const [commit, committedAt, subject] = targetLine.split('\n');
  let announced: { api?: number; features?: Record<string, number> } = {};
  try {
    announced = JSON.parse(versionsText);
  } catch {
    // A main without the manifest predates it: it announces nothing a client can count on.
  }
  const missing = missingFeatures(requires, announced);
  if (announced.api !== api) missing.unshift(`api ${api}`);
  // What runs, when the checkout still holds it (else, as before the server knew, the checkout).
  const known = serving.running && (serving.running.commit === current.commit || (await contains(repo, serving.running.commit)));
  const running: Running = known ? serving.running! : { commit: current.commit, startedAt: serving.running?.startedAt ?? new Date().toISOString() };
  const behind = Number(await git(repo, ['rev-list', '--count', `${running.commit}..${target}`]));
  const ahead = Number(await git(repo, ['rev-list', '--count', `${target}..HEAD`]));
  const plural = (n: number) => `${n} commit${n === 1 ? '' : 's'}`;
  // Past the commit asked for, on main itself: going back is never an update.
  const newer = serving.to !== undefined && ahead > 0 && (await onMain(repo, 'HEAD', remote));
  const blocked =
    localBlock(current) ??
    (newer
      ? { code: 'newer', message: `The host's checkout is ${plural(ahead)} past ${commit.slice(0, 8)} on GitHub's ${UPDATE_BRANCH} already: an update never goes back.` }
      : ahead > 0
        ? { code: 'diverged', message: `The host's checkout has ${plural(ahead)} GitHub's ${UPDATE_BRANCH} doesn't: push or drop them to update.` }
        : undefined);
  const rebuild = await rebuildOf(repo, current, running, serving.dist);
  return { current, running, target: { commit, committedAt, subject: subject ?? '' }, behind, missing, ...(rebuild ? { rebuild } : {}), ...(blocked ? { blocked } : {}) };
}

/**
 * Move the checkout to origin's main (or `serving.to`, a commit on it) and build it, when that serves `requires`; or build the
 * checkout as it is when what runs isn't it (`rebuild`). Already there and running it: nothing
 * moves (`updated: false`). The caller restarts ah after an update. `from` is what runs: a
 * failed build is undone, the checkout back on it and that built again.
 */
export async function applyUpdate(
  repo: string,
  requires: Requires,
  api: number,
  build: (repo: string) => Promise<void>,
  /** Runs before the checkout moves (copying the database); throwing refuses the update. */
  before: (from: string, to: string) => Promise<void> = async () => {},
  serving: Serving = {},
): Promise<UpdateResult> {
  // Refused before GitHub is asked anything, when the checkout couldn't move anyway.
  const early = localBlock(await hostVersion(repo));
  if (early) throw new UpdateError(409, early.message, early.code);
  const check = await checkUpdate(repo, requires, api, serving);
  if (check.blocked) throw new UpdateError(409, check.blocked.message, check.blocked.code);
  if (check.missing.length) {
    throw new UpdateError(409, `No server on GitHub serves this app yet: ${UPDATE_BRANCH} lacks ${check.missing.join(', ')}.`, 'no_matching_server');
  }
  const from = check.running.commit;
  if (check.behind === 0 && !check.rebuild) return { updated: false, from, to: check.target.commit };
  // GitHub's main, unless the checkout already holds it (moved on by hand): then as it is.
  const moves = Number(await git(repo, ['rev-list', '--count', `HEAD..${check.target.commit}`])) > 0;
  const to = moves ? check.target.commit : check.current.commit;
  await before(from, to);
  if (moves) await git(repo, ['merge', '--ff-only', '--quiet', to], 60_000);
  try {
    await build(repo);
  } catch (err) {
    // Back to what's running, so a restart (or a crash) brings up what built before.
    await git(repo, ['reset', '--keep', from], 60_000);
    await build(repo).catch((again) => console.error(`update: rebuilding ${from.slice(0, 8)} after a failed update failed too: ${(again as Error).message}`));
    throw err;
  }
  return { updated: true, from, to };
}

const BUILD_OPTS = { timeout: 15 * 60_000, maxBuffer: 8 * 1024 * 1024 };

/** The workspace's own build: dependencies as locked (node-pty, Prisma), then the page (root package.json `build`). */
export async function buildWorkspace(repo: string): Promise<void> {
  await exec('pnpm', ['build'], { ...BUILD_OPTS, cwd: repo });
}

/** Does moving from `from` to `to` change the migrations under `dir` (relative to the repository)? */
export async function migratesBetween(repo: string, from: string, to: string, dir: string): Promise<boolean> {
  return (await git(repo, ['diff', '--name-only', from, to, '--', dir])) !== '';
}

/** The update's record, in the state directory. */
export const updateRecordFile = (stateDir: string) => join(stateDir, 'update.json');

/** The watchdog as this server loaded it at startup: the copy an update runs, never the update's own. */
const WATCHDOG = readFileSync(new URL('./updateWatchdog.ts', import.meta.url), 'utf8');

/**
 * How the last update went, as clients read it (GET /api/system/version `lastUpdate`).
 * `restarting` and `failed` while its watchdog still watches; `interrupted` when that
 * watchdog stopped before it said (the machine restarted under it).
 */
export type LastUpdate = {
  phase: UpdatePhase | 'interrupted';
  from: string;
  to: string;
  startedAt: number;
  at: number;
  reason: string | null;
  log: string | null;
};

export function lastUpdate(stateDir: string, lives: (pid: number | undefined) => boolean = alive): LastUpdate | null {
  const file = updateRecordFile(stateDir);
  let rec = readRecord(file);
  if (!rec) return null;
  const watched = ended(rec.phase) || lives(rec.watchdog);
  // A watchdog writes how it went and exits: one that did between the read and the look left its word in the file.
  if (!watched) rec = readRecord(file) ?? rec;
  return {
    phase: watched || ended(rec.phase) ? rec.phase : 'interrupted',
    from: rec.from,
    to: rec.to,
    startedAt: rec.startedAt,
    at: rec.at,
    reason: rec.reason ?? null,
    log: rec.log ?? null,
  };
}

/** How the last update went, as a joined host tells its hub (hosts/protocol.ts HostInfo): without the log. */
export function hostLastUpdate(stateDir: string): { phase: string; from: string; to: string; at: number; reason: string | null } | null {
  const last = lastUpdate(stateDir);
  return last && { phase: last.phase, from: last.from, to: last.to, at: last.at, reason: last.reason };
}

/** Is an update's watchdog still deciding? Then another update waits. */
export function updateInProgress(stateDir: string): boolean {
  const last = lastUpdate(stateDir);
  return !!last && (last.phase === 'restarting' || last.phase === 'failed');
}

/**
 * The server starting after an update couldn't (its migrations failed): tell the watchdog,
 * which undoes the update at once instead of at its deadline. Nothing when no update waits.
 */
export function updateFailedAtStartup(stateDir: string, reason: string): void {
  const file = updateRecordFile(stateDir);
  try {
    if (readRecord(file)?.phase === 'restarting') markRecord(file, { phase: 'failed', reason: reason.trim().slice(0, 4000) });
  } catch {
    // The record is the watchdog's hint; the deadline still applies without it.
  }
}

/**
 * Write the update's record and start its watchdog, which restarts ah into the update and
 * watches it come up (server/updateWatchdog.ts). Detached: the restart stops this process.
 */
export function handOver(stateDir: string, plan: UpdatePlan): void {
  const file = updateRecordFile(stateDir);
  const now = Date.now();
  writeRecord(file, { phase: 'restarting', from: plan.from, to: plan.to, startedAt: now, at: now, plan });
  const script = join(stateDir, 'update-watchdog.mts');
  writeFileSync(script, WATCHDOG, { mode: 0o600 });
  const log = openSync(join(stateDir, 'update-watchdog.log'), 'a', 0o600);
  try {
    const child = spawn(process.execPath, [script, file], { detached: true, stdio: ['ignore', log, log] });
    child.on('error', (err) => {
      // Unwatched, as before there was a watchdog: still restart into what was built.
      console.error(`update: the watchdog didn't start (${err.message}); restarting unwatched`);
      spawn(plan.restart[0], plan.restart.slice(1), { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
    });
    if (child.pid) markRecord(file, { watchdog: child.pid });
    child.unref();
  } finally {
    closeSync(log);
  }
}
