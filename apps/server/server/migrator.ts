// `prisma migrate deploy`, and that none of it is left when ah goes on, or puts a copy of the database back. It's a
// command with an engine under it, and a signal to one doesn't reach the other: an engine that still has the database
// open writes on in it, and leaves its journal beside the copy that took its place, which SQLite would replay into
// that. So they have a process group of their own, which ends with ah (migratorChild.ts), at its limit, and at the
// next start should it still be there. What's still at it then is said, and nothing is changed.
import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { processStarted } from './procs.ts';

const CHILD = join(import.meta.dirname, 'migratorChild.ts');
/** How long what was killed may take to be gone: one that waits for a disk is there until that answers. */
const GONE_MS = 15_000;
/** Beside the database: the group that changes it, and when that began. */
const noteOf = (path: string) => `${path}.migrator`;
type Note = { pid: number; started: string };
/** Nothing has been begun: the database is as it was, and needs no copy. */
export class NotBegun extends Error {}

/** What runs in a process group. One that has ended and isn't collected yet has let go of all it had. */
async function members(group: number): Promise<Array<{ pid: number; args: string }>> {
  if (existsSync('/proc/self/stat')) {
    const all = await Promise.all((await readdir('/proc')).filter((e) => /^\d+$/.test(e)).map(async (pid) => {
      const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '');
      // Its name may hold anything, so from the last ')'. After it: state, parent, group.
      const [state, , pgid] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      if (Number(pgid) !== group || state === 'Z' || state === 'X') return [];
      return [{ pid: Number(pid), args: (await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')).replaceAll('\0', ' ') }];
    }));
    return all.flat();
  }
  const { stdout } = await promisify(execFile)('ps', ['-A', '-ww', '-o', 'pid=', '-o', 'pgid=', '-o', 'stat=', '-o', 'args='], { maxBuffer: 1 << 26, timeout: 10_000 });
  return stdout.split('\n').flatMap((line) => {
    const [, pid, pgid, stat, args] = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line) ?? [];
    return Number(pgid) === group && !stat!.startsWith('Z') ? [{ pid: Number(pid), args: args! }] : [];
  });
}

/** Resolves once nothing of the group is left; rejected, saying what is, after `GONE_MS`. `kill`: it's ah's own, and ended. */
async function gone(group: number, kill: boolean): Promise<void> {
  for (const until = Date.now() + GONE_MS; ; await new Promise((r) => setTimeout(r, 50))) {
    const left = await members(group);
    if (!left.length) return;
    if (Date.now() > until) throw new Error(`process ${left.map((p) => p.pid).join(', ')} is still at it`);
    // While any of it is there, its number is no other group's.
    if (kill) killGroup(group);
  }
}
function killGroup(group: number) {
  try {
    process.kill(-group, 'SIGKILL');
  } catch {
    // Gone meanwhile, or on its way.
  }
}

/**
 * Runs `args` with node on the database at `path`, for as long as `limitMs`. Settled only once nothing of it runs, or it's said what does.
 * `NotBegun` when it can't be written down first which processes these are: without that, the next start couldn't end them.
 */
export async function migrator(path: string, args: string[], env: NodeJS.ProcessEnv, limitMs: number, child = CHILD): Promise<void> {
  const leads = spawn(process.execPath, [child, ...args], { env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const said = { out: '', err: '' };
  leads.stdout.setEncoding('utf8').on('data', (d: string) => (said.out = (said.out + d).slice(-20_000)));
  leads.stderr.setEncoding('utf8').on('data', (d: string) => (said.err = (said.err + d).slice(-20_000)));
  leads.stdin.on('error', () => {});
  const ended = new Promise<number | null>((done, reject) => leads.on('error', reject).on('exit', (code) => done(code)));
  ended.catch(() => {});
  const group = leads.pid;
  try {
    if (!group) await ended;
    const started = await processStarted(group!);
    if (!started) throw new Error(said.err.trim() || "ah can't see this machine's processes");
    writeFileSync(`${noteOf(path)}.new`, JSON.stringify({ pid: group!, started } satisfies Note), { mode: 0o600, flush: true });
    renameSync(`${noteOf(path)}.new`, noteOf(path));
  } catch (err) {
    // It waits for ah's word, and hasn't had it.
    if (group) killGroup(group);
    rmSync(`${noteOf(path)}.new`, { force: true, recursive: true });
    throw new NotBegun((err as Error).message);
  }
  let late = false;
  const limit = setTimeout(() => ((late = true), killGroup(group!)), limitMs);
  leads.stdin.write('go\n');
  const code = await ended.finally(() => clearTimeout(limit));
  const left = await gone(group!, true).then(() => rmSync(noteOf(path), { force: true }), (err: Error) => err);
  // All of it is in the database, whatever can't be told of its processes: the note of them stays, for the next start.
  if (code === 0) return left && console.error(`ah: the database is changed, but what changed it may not have ended (${left.message}).`);
  const why = late ? `it hadn't finished after ${Math.round(limitMs / 1000)} seconds and was stopped` : said.err.trim() || said.out.trim() || `exit ${code ?? 'by a signal'}`;
  throw new Error(why);
}

/**
 * Ends what an ah that's gone left changing the database at `path`: only by its number and when it began, both. With who led
 * the group gone, the others can't be told by that, so they're waited for. Rejected when something is left: then nothing may touch the database.
 */
export async function endMigrator(path: string): Promise<void> {
  if (!existsSync(noteOf(path))) return;
  let note: Partial<Note> | null = null;
  try {
    note = JSON.parse(readFileSync(noteOf(path), 'utf8')) as Partial<Note>;
  } catch {
    // Written whole or not at all, so the disk's doing: SQLite's lock is what's left to go by (db.ts).
  }
  if (note?.started && Number.isInteger(note.pid) && note.pid! > 1) {
    const { pid, started } = note as Note;
    const now = await processStarted(pid);
    // Another's by now: its number is given again only once nothing of the group is left.
    const others = now !== undefined && now !== started;
    if (!others && (now || (await members(pid)).some((p) => /prisma|schema-engine/.test(p.args)))) {
      await gone(pid, !!now).catch((err: Error) => {
        throw new Error(`${err.message}. Wait for it, or end it yourself, and start ah again (if it has nothing to do with ah, delete ${noteOf(path)})`);
      });
      console.error('ah: what an ah before this one left changing the database has ended.');
    }
  }
  rmSync(noteOf(path), { force: true });
}
