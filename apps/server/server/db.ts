// One SQLite file per host for ah's durable state, through Prisma.
// The file (and its directory) are created owner-only before first use.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statfsSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '../generated/prisma/client.ts';
import { endMigrator, migrator, NotBegun } from './migrator.ts';
import { sqliteAdapter } from './sqliteAdapter.ts';

const require = createRequire(import.meta.url);

export function defaultDbPath(): string {
  return join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'ah', 'ah.db');
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/** The schema ah runs, beside its committed migrations. */
const SCHEMA = join(ROOT, 'prisma', 'schema.prisma');
/** The Prisma CLI's settings (Prisma 7): the schema, the migrations, the database's URL from DATABASE_URL. */
const CONFIG = join(ROOT, 'prisma.config.ts');
/** Where `prisma generate` puts the client (the schema's generator `output`). */
const GENERATED = join(ROOT, 'generated', 'prisma');

const clients = new Map<string, PrismaClient>();

function prepareFile(path: string) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try {
    closeSync(openSync(path, 'wx', 0o600));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
}

/** Shared client per path. Callers must not $disconnect a shared client. */
export function getDb(path = defaultDbPath()): PrismaClient {
  let client = clients.get(path);
  if (!client) {
    prepareFile(path);
    // Prisma 7 reaches SQLite through a driver adapter (better-sqlite3), not an engine of its own.
    client = new PrismaClient({ adapter: sqliteAdapter(path) });
    clients.set(path, client);
  }
  return client;
}

/** Drop every cached client (tests only — the server never disconnects). */
export async function disconnectAll(): Promise<void> {
  for (const [path, client] of clients) {
    clients.delete(path);
    await client.$disconnect().catch(() => {});
  }
}

/** How long a database another program holds is waited for. */
const BUSY_MS = 5000;

/**
 * Has the database already applied every committed migration, unchanged? Read
 * straight from Prisma's own bookkeeping table (the checksum is the sha256 of
 * migration.sql), so the usual restart skips spawning the Prisma CLI.
 */
export async function upToDate(path: string, migrations: string): Promise<boolean> {
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path, { readOnly: true, timeout: BUSY_MS });
    try {
      const rows = db.prepare('SELECT migration_name, checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL').all() as Array<{ migration_name: string; checksum: string }>;
      const applied = new Map(rows.map((r) => [r.migration_name, r.checksum]));
      const dirs = readdirSync(migrations, { withFileTypes: true }).filter((d) => d.isDirectory());
      return dirs.every((d) => applied.get(d.name) === createHash('sha256').update(readFileSync(join(migrations, d.name, 'migration.sql'))).digest('hex'));
    } finally {
      db.close();
    }
  } catch {
    return false; // no table yet (a new database), or unreadable: ensureMigrated looks closer
  }
}

/**
 * Every model and its fields, in order: what the generated client must know. Prisma
 * copies the schema reformatted (aligned columns, rewritten comments), so the text
 * itself can't be compared.
 */
export function modelShape(schema: string): string {
  const out: string[] = [];
  for (const m of schema.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    const fields = m[2]
      .split('\n')
      .map((l) => l.replace(/\/\/.*$/, '').trim())
      .filter((l) => l && !l.startsWith('@@'))
      .map((l) => l.split(/\s+/).slice(0, 2).join(' '));
    out.push(`${m[1]}(${fields.join(',')})`);
  }
  return out.sort().join(';');
}

/** The schema the generated Prisma client was made from (it keeps a copy inline, as a JSON string). */
function generatedSchema(): string | null {
  try {
    const match = /"inlineSchema":\s*("(?:[^"\\]|\\.)*")/.exec(readFileSync(join(GENERATED, 'internal', 'class.ts'), 'utf8'));
    return match ? JSON.parse(match[1]) : null;
  } catch {
    return null;
  }
}

/**
 * After an update that adds tables, the checkout's schema is newer than the Prisma
 * client `pnpm install` generated: the new models simply aren't there. Regenerate
 * it, and say whether the process must restart to load it (an ES module can't be
 * reloaded in place; systemd's Restart=on-failure brings ah back).
 */
export async function ensureClient(): Promise<'current' | 'regenerated'> {
  const generated = generatedSchema();
  if (generated === null || modelShape(generated) === modelShape(readFileSync(SCHEMA, 'utf8'))) return 'current';
  const cli = join(dirname(require.resolve('prisma/package.json')), 'build', 'index.js');
  await new Promise<void>((resolve, reject) => {
    execFile(process.execPath, [cli, 'generate', '--config', CONFIG], { env: { ...process.env, CHECKPOINT_DISABLE: '1' }, timeout: 120_000 }, (err, stdout, stderr) =>
      err ? reject(new Error(`prisma generate failed: ${stderr || stdout || err.message}`)) : resolve(),
    );
  });
  return 'regenerated';
}

/** How many copies taken before migrating are kept, newest first. */
export const MIGRATE_BACKUPS_KEPT = 2;

/** Where the copies taken before migrating go: beside the database, in backups/migrate. */
export function migrateBackupDir(path: string): string {
  return join(dirname(path), 'backups', 'migrate');
}

/**
 * Copy the database at `path` to `dest` (`VACUUM INTO`): a consistent snapshot even while
 * another connection writes (a running server, its WAL), compacted, owner-only like the original.
 * It has its name only once it's whole: one cut short (no room, killed) is never taken for a copy.
 */
export async function copyDb(path: string, dest: string): Promise<void> {
  const { DatabaseSync } = await import('node:sqlite');
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
  const part = `${dest}.part`;
  // One cut short, and the journal SQLite leaves beside it.
  const clear = () => readdirSync(dirname(dest)).forEach((f) => f.includes('.db.part') && rmSync(join(dirname(dest), f), { force: true }));
  clear();
  const source = new DatabaseSync(path, { readOnly: true, timeout: BUSY_MS });
  try {
    // Known beforehand, a disk isn't filled to the brim to find out.
    const { bytes } = source.prepare('SELECT (page_count - freelist_count) * page_size AS bytes FROM pragma_page_count, pragma_freelist_count, pragma_page_size').get() as { bytes: number };
    const disk = statfsSync(dirname(dest));
    if (disk.bavail * disk.bsize < bytes) throw new Error('there is no room for it');
    closeSync(openSync(part, 'wx', 0o600)); // VACUUM INTO fills an empty file, keeping its mode
    source.prepare('VACUUM INTO ?').run(part);
    const written = openSync(part, 'r+');
    try {
      fsyncSync(written);
    } finally {
      closeSync(written);
    }
    renameSync(part, dest);
  } catch (err) {
    clear();
    throw err;
  } finally {
    source.close();
  }
}

/**
 * Put the copy at `saved` in place of the database at `path`, which nothing may have open
 * (a server starting, or stopped). What SQLite left beside the file goes too: it would
 * replay a stale journal into the copy. But only once the copy is whole beside it: without room
 * for that, the journal is what repairs the database there is.
 */
export function restoreDb(saved: string, path: string): void {
  try {
    copyFileSync(saved, `${path}.restoring`);
  } catch (err) {
    rmSync(`${path}.restoring`, { force: true });
    throw err;
  }
  for (const side of ['-wal', '-shm', '-journal']) rmSync(path + side, { force: true });
  renameSync(`${path}.restoring`, path);
}

/** Is there anything in the database at `path`, what a killed process left beside it too? Only one with nothing is new. */
function holds(path: string): boolean {
  return ['', '-wal', '-journal'].some((side) => (statSync(path + side, { throwIfNoEntry: false })?.size ?? 0) > 0);
}

/** Does any of its own tables have a row? Not Prisma's bookkeeping, nor what a search index keeps for itself. */
async function hasRows(path: string): Promise<boolean> {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path, { readOnly: true, timeout: BUSY_MS });
  try {
    const tables = db.prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name <> '_prisma_migrations'").all() as Array<{ name: string }>;
    return tables.some(({ name }) => !!db.prepare(`SELECT 1 FROM "${name.replaceAll('"', '""')}" LIMIT 1`).get());
  } finally {
    db.close();
  }
}

/** Where a person finds the database's copies: the newest taken before a migration, and before an update. */
function copiesOf(path: string): string {
  const newest = [migrateBackupDir(path), join(dirname(path), 'backups', 'update')].flatMap((dir) => {
    const last = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.db')).sort().at(-1) : undefined;
    return last ? [join(dir, last)] : [];
  });
  return newest.length ? `The newest copy ah took of it: ${newest.join(', or ')}.` : 'ah has taken no copy of it.';
}

/** Keep the newest `keep` copies in `dir`; their names sort by when they were taken. */
function prune(dir: string, keep: number) {
  const files = readdirSync(dir).filter((f) => f.endsWith('.db')).sort().reverse();
  for (const f of files.slice(keep)) rmSync(join(dir, f), { force: true });
}

/**
 * Is a migration recorded as started and never finished (ah was killed during it, or it
 * failed and couldn't be undone)? Opened for writing, so SQLite first recovers what the
 * killed process left in its journal.
 */
async function cutOff(path: string): Promise<boolean> {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path, { timeout: BUSY_MS });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_prisma_migrations'").get()) return false;
    return !!db.prepare('SELECT 1 FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL').get();
  } finally {
    db.close();
  }
}

/** Which copy was taken before the migration now running: its name, or empty for a new database. */
function migratingNote(path: string): string {
  return `${path}.migrating`;
}

function noteMigrating(path: string, copy: string) {
  const note = migratingNote(path);
  writeFileSync(`${note}.new`, copy, { mode: 0o600, flush: true });
  renameSync(`${note}.new`, note);
}

/**
 * Puts the database back (`putBack`) with SQLite's own lock on it from before to after: a write another program began between
 * the journal's going and the copy's coming would leave its journal beside the copy, to be replayed into it. One that has it
 * open and is at rest is kept from beginning, and can't write in it once it's replaced. Rejected while one is in the middle of a
 * write. Only for that: one that can't be read has nobody's lock to wait for, and is just what the copy is for.
 */
async function putBackAlone(path: string, copy: string): Promise<void> {
  const { DatabaseSync } = await import('node:sqlite');
  let held: InstanceType<typeof DatabaseSync> | undefined;
  try {
    held = new DatabaseSync(path, { timeout: BUSY_MS });
    held.exec('BEGIN EXCLUSIVE');
  } catch (err) {
    held?.close();
    held = undefined;
    if (isBusy(err)) throw new Error(`another program is writing in it (${(err as Error).message})`);
  }
  // Nothing in here may open the database itself: closed again, that would let go of the lock.
  try {
    putBack(path, copy);
  } finally {
    held?.close();
  }
}
/** SQLITE_BUSY, in any of its kinds. */
const isBusy = (err: unknown) => ((err as { errcode?: number }).errcode ?? 0) % 256 === 5;

/** Put the database back as it was: the copy named, or empty when it was (never on a guess: `holds`, `hasRows`). */
function putBack(path: string, copy: string) {
  if (copy) return restoreDb(join(migrateBackupDir(path), copy), path);
  for (const side of ['-wal', '-shm', '-journal']) rmSync(path + side, { force: true });
  truncateSync(path, 0);
}

/**
 * Undo a migration that was cut off, from the copy noted before it. With no note, or one
 * older than the newest copy (so about another migration), which copy holds the state isn't
 * known: change nothing, take no copy (that would push the good ones out), and say so. A note that
 * there was nothing before isn't believed of one with rows: an older ah wrote it when it couldn't look.
 */
async function undoCutOff(path: string) {
  const dir = migrateBackupDir(path);
  const note = migratingNote(path);
  const copy = existsSync(note) ? readFileSync(note, 'utf8') : null;
  if (copy === null || (copy === '' && (await hasRows(path))) || (copy !== '' && readdirSync(dir).filter((f) => f.endsWith('.db')).sort().at(-1) !== copy)) {
    throw new Error(`A migration of ${path} was cut off, and ah can't tell which copy was taken before it, so nothing was changed. With ah stopped, put a copy from ${dir} in its place (and delete its -wal, -shm and -journal files).`);
  }
  await putBackAlone(path, copy).catch((err: Error) => {
    throw new Error(`A migration of ${path} was cut off, and the copy taken before it couldn't be put back: ${err.message}. ah didn't start. The copy is ${copy ? join(dir, copy) : 'empty: there was nothing in it before'}.`);
  });
  console.error(`ah: a migration was cut off; the database is back as it was before${copy ? ` (${join(dir, copy)})` : ''}.`);
}

/**
 * Apply committed migrations; refuses to start the server without a database.
 *
 * A migration that fails must not leave the database half-applied, or marked failed in
 * Prisma's bookkeeping (which `migrate deploy` then refuses forever, P3009): every update
 * after it would fail too. So a database that holds state is copied first (backups/migrate,
 * the newest two kept), and put back when deploy fails; a new one is emptied again. New is one
 * with nothing in it, and no other: one that can't be read or copied stops the start untouched. The
 * error still stops the server: the code wants a schema it can't have. When ah itself is
 * killed during a migration, what it had begun ends with it, and the next start puts the copy back first (migrator.ts).
 */
export async function ensureMigrated(path = defaultDbPath(), schema = SCHEMA, limitMs = 120_000): Promise<void> {
  prepareFile(path);
  await endMigrator(path).catch((err: Error) => {
    throw new Error(`ah didn't start, and changed nothing: an ah before it was changing the database at ${path}, and ${err.message}. ${copiesOf(path)}`);
  });
  if (await upToDate(path, join(dirname(schema), 'migrations'))) {
    rmSync(migratingNote(path), { force: true });
    return;
  }
  if (holds(path)) {
    const half = await cutOff(path).catch((err: Error) => {
      throw new Error(`ah can't read its database at ${path} (${err.message}), so it didn't start, and changed nothing. ${copiesOf(path)}`);
    });
    if (half) await undoCutOff(path);
  }
  let saved: string | null = null;
  if (holds(path)) {
    const dir = migrateBackupDir(path);
    saved = join(dir, `ah-${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}.db`);
    await copyDb(path, saved).catch((err: Error) => {
      const mb = Math.ceil(statSync(path).size / 1e6);
      throw new Error(`ah copies its database before it changes it, and couldn't (${err.message}), so it didn't start, and changed nothing. The copy needs about ${mb} MB in ${dir}. ${copiesOf(path)}`);
    });
    prune(dir, MIGRATE_BACKUPS_KEPT);
  }
  const prismaPkg = require.resolve('prisma/package.json');
  const cli = join(dirname(prismaPkg), 'build', 'index.js');
  const copy = saved ? basename(saved) : '';
  noteMigrating(path, copy);
  try {
    // The settings read the database and the schema (its migrations beside it) from here.
    // CHECKPOINT_DISABLE: no update check against Prisma's servers on every boot.
    const env = { ...process.env, DATABASE_URL: `file:${path}`, AH_PRISMA_SCHEMA: schema, CHECKPOINT_DISABLE: '1' };
    await migrator(path, [cli, 'migrate', 'deploy', '--config', CONFIG], env, limitMs).catch((err: Error) => {
      throw Object.assign(err, { message: `prisma migrate deploy failed: ${err.message}` });
    });
  } catch (err) {
    if (err instanceof NotBegun) {
      rmSync(migratingNote(path), { force: true });
      throw err;
    }
    try {
      await endMigrator(path);
      await putBackAlone(path, copy);
      rmSync(migratingNote(path), { force: true });
      if (saved) console.error(`ah: migrating failed; the database is back as it was before (${saved}).`);
    } catch (again) {
      console.error(`ah: migrating failed, and putting the database back failed too: ${(again as Error).message}. The copy taken before is ${saved}.`);
    }
    throw err;
  }
  rmSync(migratingNote(path), { force: true });
}
