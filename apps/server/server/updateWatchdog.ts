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
import { execFile, execFileSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join } from 'node:path';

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
  /** While the database can't be put back, and no ah runs: what it waits for, and the command that ends that (`ah doctor`). */
  waiting?: { why: string; fix: string };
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
 * Runs `swap`, which puts another file in the database's place, with SQLite's write lock on it from before to after: a write
 * begun between its journal's going and the copy's coming would leave its own journal beside the copy, to be replayed into it.
 * A program that only reads is in nobody's way, and once it's replaced SQLite lets none write by an old handle. Rejected when
 * another is writing for longer than `ms`. Only for that: one that can't be read has nobody's lock to wait for, and is just what
 * the copy is for. `swap` may not open the database itself: closed again, that would let go of the lock.
 */
export async function withoutWriters(path: string, ms: number, swap: () => void): Promise<void> {
  const { DatabaseSync } = await import('node:sqlite');
  let held: InstanceType<typeof DatabaseSync> | undefined;
  try {
    held = new DatabaseSync(path, { timeout: ms });
    held.exec('BEGIN IMMEDIATE');
  } catch (err) {
    held?.close();
    held = undefined;
    if (isBusy(err)) throw Object.assign(new Error(`another program is writing in it (${(err as Error).message})`), { writing: true });
  }
  try {
    swap();
  } finally {
    held?.close();
  }
}

/** SQLITE_BUSY, in any of its kinds. */
const isBusy = (err: unknown) => ((err as { errcode?: number }).errcode ?? 0) % 256 === 5;

/** Put a copy of the database in place of the one at `path` (nothing writes in it: `withoutWriters`). */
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

const putBack = (plan: UpdatePlan, ms: number) => withoutWriters(plan.db, ms, () => restoreDb(plan.backup!, plan.db));

/** db.ts's note that a migration of the database was begun and not ended: it may be changed by half, and no ah may run on it. */
const halfNote = (db: string) => `${db}.migrating`;

/** Tries every few seconds, for as long as it takes, and says where a person without a page would look what it waits for. */
async function putBackWhenFree(file: string, plan: UpdatePlan, err: Error): Promise<void> {
  for (let said = ''; ; ) {
    const waiting = await waitingFor(plan, err);
    if (said !== waiting.why) {
      said = waiting.why;
      markRecord(file, { waiting });
      await sayInLog(file, plan, `${waiting.why} To end the wait: ${waiting.fix}`);
    }
    await pause(2000);
    try {
      if (await whileNoAhRuns(dirname(file), () => (existsSync(halfNote(plan.db)) ? putBack(plan, 3000) : undefined))) break;
    } catch (again) {
      err = again as Error;
    }
    // An ah started by hand meanwhile put it back itself, and runs on it.
    if (!existsSync(halfNote(plan.db))) break;
  }
  markRecord(file, { waiting: undefined });
  await sayInLog(file, plan, 'The database is as it was before the update: starting ah.');
}

/** With the state folder's lock (stateLock.ts), so never under an ah that runs. False when one does. */
async function whileNoAhRuns(stateDir: string, fn: () => unknown): Promise<boolean> {
  const { DatabaseSync } = await import('node:sqlite');
  const lock = new DatabaseSync(join(stateDir, 'server.lock'), { timeout: 0 });
  try {
    try {
      lock.exec('BEGIN EXCLUSIVE');
    } catch (err) {
      if (isBusy(err)) return false;
      throw err;
    }
    await fn();
    return true;
  } finally {
    lock.close();
  }
}

async function waitingFor(plan: UpdatePlan, err: Error): Promise<{ why: string; fix: string }> {
  const start = plan.start[0] === '/bin/sh' ? plan.start.at(-1)! : plan.start.join(' ');
  const half = `ah is stopped: the update changed its database (${plan.db}) only by half,`;
  if (!(err as { writing?: boolean }).writing) return { why: `${half} and it can't be put back yet: ${err.message}. It's tried again every few seconds.`, fix: `${start}   (ah then puts back the copy it took itself)` };
  const who = await holders(plan.db);
  const names = who.map((p) => `${p.name} (process ${p.pid})`).join(' and ');
  const does = !who.length ? 'another program is writing in it' : process.platform === 'linux' ? `${names} ${who.length > 1 ? 'are' : 'is'} writing in it` : `${names} ${who.length > 1 ? 'have' : 'has'} it open`;
  return {
    why: `${half} and ${does}. Once that's over, it's put back and ah starts by itself, as before the update.`,
    fix: who.length === 1 ? `kill ${who[0].pid}` : `lsof ${plan.db}   (shows what has it open: end that)`,
  };
}

/** Linux tells who writes in it (the holder of SQLite's lock), a Mac only who has it open. None when it can't be told. */
async function holders(path: string): Promise<Array<{ pid: number; name: string }>> {
  try {
    if (process.platform !== 'linux') {
      const out = await run(['/usr/sbin/lsof', '-F', 'pc', '--', path], undefined, 10_000);
      return [...out.matchAll(/^p(\d+)\nc(.*)$/gm)].map((m) => ({ pid: Number(m[1]), name: m[2] })).filter((p) => p.pid !== process.pid);
    }
    const file = realpathSync(path);
    const { ino } = statSync(file);
    // SQLite's locks lie from its first GiB's end on. "12: POSIX  ADVISORY  WRITE <pid> <device>:<inode> <from> <to>"
    const pids = [...readFileSync('/proc/locks', 'utf8').matchAll(/^\d+: POSIX +\S+ +WRITE (\d+) \S+:(\d+) (\d+) /gm)].filter((m) => Number(m[2]) === ino && Number(m[3]) >= 2 ** 30).map((m) => Number(m[1]));
    return [...new Set(pids)].flatMap((pid) => {
      try {
        // Another disk may have a file of that number too.
        const has = readdirSync(`/proc/${pid}/fd`).some((fd) => existsSync(`/proc/${pid}/fd/${fd}`) && readlinkSync(`/proc/${pid}/fd/${fd}`) === file);
        return has ? [{ pid, name: readFileSync(`/proc/${pid}/comm`, 'utf8').trim() }] : [];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

/** In this process's own log, and in ah's: its unit's journal, which `systemctl status` shows too, or its file on a Mac. */
async function sayInLog(file: string, plan: UpdatePlan, text: string): Promise<void> {
  console.error(`update: ${text}`);
  const unit = plan.log?.[0] === 'journalctl' && plan.log.includes('--user') ? plan.log[plan.log.indexOf('-u') + 1] : null;
  const its = join(dirname(file), 'ah.log');
  try {
    // By the unit's name: ah is stopped, and this isn't its process.
    if (unit) execFileSync('logger', ['--journald'], { input: `MESSAGE=update: ${text.replaceAll('\n', ' ')}\nPRIORITY=3\nSYSLOG_IDENTIFIER=ah\nUSER_UNIT=${unit.replace(/\.service$/, '')}.service\n`, stdio: ['pipe', 'ignore', 'ignore'], timeout: 10_000 });
    else if (existsSync(its)) appendFileSync(its, `update: ${text}\n`);
  } catch {
    // The record has it (`ah doctor`), and this process's own log.
  }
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
  if (plan.backup) {
    await step('putting the database back', () =>
      putBack(plan, Math.min(30_000, plan.deadlineMs)).catch((err: Error) => {
        if (!existsSync(halfNote(plan.db))) throw err;
        return putBackWhenFree(file, plan, err);
      }),
    );
  }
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
