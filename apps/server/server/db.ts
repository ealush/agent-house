// One SQLite file per host for ah's durable state, through Prisma.
// The file (and its directory) are created owner-only before first use.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '../generated/prisma/client.ts';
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

/**
 * Has the database already applied every committed migration, unchanged? Read
 * straight from Prisma's own bookkeeping table (the checksum is the sha256 of
 * migration.sql), so the usual restart skips spawning the Prisma CLI.
 */
export async function upToDate(path: string, migrations: string): Promise<boolean> {
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const rows = db.prepare('SELECT migration_name, checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL').all() as Array<{ migration_name: string; checksum: string }>;
      const applied = new Map(rows.map((r) => [r.migration_name, r.checksum]));
      const dirs = readdirSync(migrations, { withFileTypes: true }).filter((d) => d.isDirectory());
      return dirs.every((d) => applied.get(d.name) === createHash('sha256').update(readFileSync(join(migrations, d.name, 'migration.sql'))).digest('hex'));
    } finally {
      db.close();
    }
  } catch {
    return false; // no table yet (a new database), or unreadable: let Prisma decide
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
 */
export async function copyDb(path: string, dest: string): Promise<void> {
  const { DatabaseSync } = await import('node:sqlite');
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
  rmSync(dest, { force: true });
  closeSync(openSync(dest, 'wx', 0o600)); // VACUUM INTO fills an empty file, keeping its mode
  const source = new DatabaseSync(path, { readOnly: true });
  try {
    source.prepare('VACUUM INTO ?').run(dest);
  } finally {
    source.close();
  }
}

/**
 * Put the copy at `saved` in place of the database at `path`, which nothing may have open
 * (a server starting, or stopped). What SQLite left beside the file goes too: it would
 * replay a stale journal into the copy.
 */
export function restoreDb(saved: string, path: string): void {
  for (const side of ['-wal', '-shm', '-journal']) rmSync(path + side, { force: true });
  copyFileSync(saved, `${path}.restoring`);
  renameSync(`${path}.restoring`, path);
}

/** Has the database at `path` been migrated before (so it holds state worth a copy)? */
async function hasMigrations(path: string): Promise<boolean> {
  try {
    if (statSync(path).size === 0) return false;
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_prisma_migrations'").get();
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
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
  if (statSync(path).size === 0) return false;
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path);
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

/** Put the database back as it was: the copy named, or empty when there was none. */
function putBack(path: string, copy: string) {
  if (copy) return restoreDb(join(migrateBackupDir(path), copy), path);
  for (const side of ['-wal', '-shm', '-journal']) rmSync(path + side, { force: true });
  truncateSync(path, 0);
}

/**
 * Undo a migration that was cut off, from the copy noted before it. With no note, or one
 * older than the newest copy (so about another migration), which copy holds the state isn't
 * known: change nothing, take no copy (that would push the good ones out), and say so.
 */
function undoCutOff(path: string) {
  const dir = migrateBackupDir(path);
  const note = migratingNote(path);
  const copy = existsSync(note) ? readFileSync(note, 'utf8') : null;
  if (copy === null || (copy !== '' && readdirSync(dir).filter((f) => f.endsWith('.db')).sort().at(-1) !== copy)) {
    throw new Error(`A migration of ${path} was cut off, and ah can't tell which copy was taken before it, so nothing was changed. With ah stopped, put a copy from ${dir} in its place (and delete its -wal, -shm and -journal files).`);
  }
  putBack(path, copy);
  console.error(`ah: a migration was cut off; the database is back as it was before${copy ? ` (${join(dir, copy)})` : ''}.`);
}

/**
 * Apply committed migrations; refuses to start the server without a database.
 *
 * A migration that fails must not leave the database half-applied, or marked failed in
 * Prisma's bookkeeping (which `migrate deploy` then refuses forever, P3009): every update
 * after it would fail too. So a database that holds state is copied first (backups/migrate,
 * the newest two kept), and put back when deploy fails; a new one is emptied again. The
 * error still stops the server: the code wants a schema it can't have. When ah itself is
 * killed during a migration, the next start puts the copy back first.
 */
export async function ensureMigrated(path = defaultDbPath(), schema = SCHEMA): Promise<void> {
  prepareFile(path);
  if (await upToDate(path, join(dirname(schema), 'migrations'))) {
    rmSync(migratingNote(path), { force: true });
    return;
  }
  if (await cutOff(path)) undoCutOff(path);
  let saved: string | null = null;
  if (await hasMigrations(path)) {
    const dir = migrateBackupDir(path);
    saved = join(dir, `ah-${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}.db`);
    await copyDb(path, saved);
    prune(dir, MIGRATE_BACKUPS_KEPT);
  }
  const prismaPkg = require.resolve('prisma/package.json');
  const cli = join(dirname(prismaPkg), 'build', 'index.js');
  const copy = saved ? basename(saved) : '';
  noteMigrating(path, copy);
  try {
    await new Promise<void>((resolve, reject) => {
      const child = execFile(
        process.execPath,
        [cli, 'migrate', 'deploy', '--config', CONFIG],
        // The settings read the database and the schema (its migrations beside it) from here.
        // CHECKPOINT_DISABLE: no update check against Prisma's servers on every boot.
        { env: { ...process.env, DATABASE_URL: `file:${path}`, AH_PRISMA_SCHEMA: schema, CHECKPOINT_DISABLE: '1' }, timeout: 120_000 },
        (err, stdout, stderr) => (err ? reject(new Error(`prisma migrate deploy failed: ${stderr || stdout || err.message}`)) : resolve()),
      );
      child.stdout?.on('data', () => {});
      child.stderr?.on('data', () => {});
    });
  } catch (err) {
    try {
      putBack(path, copy);
      rmSync(migratingNote(path), { force: true });
      if (saved) console.error(`ah: migrating failed; the database is back as it was before (${saved}).`);
    } catch (again) {
      console.error(`ah: migrating failed, and putting the database back failed too: ${(again as Error).message}. The copy taken before is ${saved}.`);
    }
    throw err;
  }
  rmSync(migratingNote(path), { force: true });
}
