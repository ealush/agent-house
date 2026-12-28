// An update's watchdog (server/update.ts). A server that moved its checkout to a newer
// commit and built it hands the restart to this process, which waits for the new server to
// answer on its port. One that doesn't (a migration that fails, a crash at startup, a
// restart loop) is undone: ah stopped, the checkout back on the commit that ran, built
// again, the database as it was before the update when the update migrated it, ah started.
// What happened is written to the update's record (update.json), which
// GET /api/system/version reports as `lastUpdate`.
//
// Self-contained, node built-ins only: the running server keeps this file's text as it
// loaded it at startup, and runs a copy of that from the state directory. The code that
// heals a broken update is the code that was working, never the update's own.
import { execFile } from 'node:child_process';
import { copyFileSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';

/** Still waiting (`restarting`, `failed` by the new server's own word) or how it ended. */
export type UpdatePhase = 'restarting' | 'failed' | 'updated' | 'rolled_back' | 'rollback_failed';

export type UpdatePlan = {
  /** The checkout, and the commits it moves between. */
  repo: string;
  from: string;
  to: string;
  /** The database, and its copy taken before the checkout moved when the update brings migrations (kept either way). */
  db: string;
  backup: string | null;
  /** Where the new server answers once it's up (its listen address). */
  host: string;
  port: number;
  /** How long it has to answer, and to keep answering, in ms. */
  deadlineMs: number;
  settleMs: number;
  /** Commands, as argv (the build runs in `repo`). `log` prints ah's recent output, for the record. */
  restart: string[];
  stop: string[];
  start: string[];
  build: string[];
  log: string[] | null;
};

export type UpdateRecord = {
  phase: UpdatePhase;
  from: string;
  to: string;
  /** When the update restarted, and when the phase was last written (ms since the epoch). */
  startedAt: number;
  at: number;
  /** This process, while it watches. */
  watchdog?: number;
  /** Why it didn't take, and the end of ah's log then. */
  reason?: string;
  log?: string;
  plan: UpdatePlan;
};

const ENDED: UpdatePhase[] = ['updated', 'rolled_back', 'rollback_failed'];
export const ended = (phase: UpdatePhase) => ENDED.includes(phase);

export function readRecord(file: string): UpdateRecord | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as UpdateRecord;
  } catch {
    return null;
  }
}

/** Written whole, through a rename: a reader never sees half a record. */
export function writeRecord(file: string, rec: UpdateRecord): void {
  writeFileSync(`${file}.tmp`, JSON.stringify(rec, null, 2), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

/** Change some of the record's fields; null when there's no record. */
export function markRecord(file: string, change: Partial<UpdateRecord>): UpdateRecord | null {
  const rec = readRecord(file);
  if (!rec) return null;
  const next = { ...rec, ...change, at: Date.now() };
  writeRecord(file, next);
  return next;
}

export function alive(pid: number | undefined): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function run(argv: string[], cwd?: string, timeout = 15 * 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(argv[0], argv.slice(1), { cwd, timeout, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) =>
      err ? reject(new Error(`${argv.join(' ')}: ${String(stderr || stdout || err.message).trim().slice(-2000)}`)) : resolve(String(stdout)),
    );
  });
}

/** Does ah answer on its port (GET /api/hello, which needs no sign-in)? */
function answers(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = request({ host, port, path: '/api/hello', method: 'GET', timeout: 3000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => (req.destroy(), resolve(false)));
    req.end();
  });
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Wait for a server: answering on its port, and still answering `settleMs` later (one that
 * starts and dies loops under systemd). With `file`, the new server's own word that it
 * failed ends the wait early. Null when it's up; why, when it isn't.
 */
async function waitUp(plan: UpdatePlan, file: string | null): Promise<string | null> {
  const deadline = Date.now() + plan.deadlineMs;
  let upSince: number | null = null;
  let answeredOnce = false;
  while (Date.now() < deadline) {
    const rec = file ? readRecord(file) : null;
    if (rec?.phase === 'failed') return rec.reason ?? 'the new server stopped at startup';
    if (await answers(plan.host, plan.port)) {
      answeredOnce = true;
      upSince ??= Date.now();
      if (Date.now() - upSince >= plan.settleMs) return null;
    } else {
      upSince = null;
    }
    await pause(500);
  }
  const s = Math.round(plan.deadlineMs / 1000);
  return answeredOnce ? `it kept stopping after it started (within ${s}s)` : `it didn't answer within ${s}s`;
}

/**
 * `restoreDb` with SQLite's own lock on the database from before to after, as db.ts does (putBackAlone): what a stopped ah
 * was changing it with may be at it for a moment longer. One that can't be read has nobody's lock to wait for.
 */
export async function restoreAlone(saved: string, path: string): Promise<void> {
  const { DatabaseSync } = await import('node:sqlite');
  let held: InstanceType<typeof DatabaseSync> | undefined;
  try {
    held = new DatabaseSync(path, { timeout: 30_000 });
    held.exec('BEGIN EXCLUSIVE');
  } catch (err) {
    held?.close();
    held = undefined;
    if (((err as { errcode?: number }).errcode ?? 0) % 256 === 5) throw new Error(`another program is writing in it, so it's as it was (the copy is ${saved})`);
  }
  try {
    restoreDb(saved, path);
  } finally {
    held?.close();
  }
}

/** Put a copy of the database in place of the one at `path` (nothing writes in it: `restoreAlone`). */
export function restoreDb(saved: string, path: string): void {
  // Whole beside it first, as db.ts does: with no room for it, what's there keeps its journal.
  try {
    copyFileSync(saved, `${path}.restoring`);
  } catch (err) {
    rmSync(`${path}.restoring`, { force: true });
    throw err;
  }
  for (const side of ['-wal', '-shm', '-journal']) rmSync(path + side, { force: true });
  renameSync(`${path}.restoring`, path);
}

/** Restart into the update, watch it, and undo it when it doesn't come up. */
export async function watch(file: string): Promise<UpdateRecord | null> {
  const first = markRecord(file, { watchdog: process.pid });
  if (!first) return null;
  const { plan } = first;
  let why: string | null;
  try {
    await run(plan.restart, undefined, 60_000);
    why = await waitUp(plan, file);
    if (why) why = `the new server: ${why}`;
  } catch (err) {
    why = `restarting failed: ${(err as Error).message}`;
  }
  if (why === null) return markRecord(file, { phase: 'updated', watchdog: undefined });

  const log = plan.log ? await run(plan.log, undefined, 10_000).then((out) => out.trim().slice(-4000), () => undefined) : undefined;
  const problems: string[] = [];
  const step = async (what: string, fn: () => unknown) => {
    try {
      await fn();
    } catch (err) {
      problems.push(`${what}: ${(err as Error).message}`);
    }
  };
  await step('stopping ah', () => run(plan.stop, undefined, 60_000));
  await step(`moving the checkout back to ${plan.from.slice(0, 8)}`, () => run(['git', '-C', plan.repo, 'reset', '--keep', plan.from], undefined, 60_000));
  await step(`building ${plan.from.slice(0, 8)} again`, () => run(plan.build, plan.repo));
  if (plan.backup) await step('putting the database back', () => restoreAlone(plan.backup!, plan.db));
  await step('starting ah', () => run(plan.start, undefined, 60_000));
  await step(`${plan.from.slice(0, 8)} coming back`, async () => {
    const back = await waitUp(plan, null);
    if (back) throw new Error(back);
  });
  return markRecord(file, {
    phase: problems.length ? 'rollback_failed' : 'rolled_back',
    reason: problems.length ? `${why}; then ${problems.join('; ')}` : why,
    watchdog: undefined,
    ...(log ? { log } : {}),
  });
}

// Run as a script: `node update-watchdog.mts <update.json>`.
if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const file = process.argv[2];
  if (!file) {
    console.error('usage: update-watchdog <update.json>');
    process.exit(2);
  }
  await watch(file);
}
