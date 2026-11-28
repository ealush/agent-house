// One SQLite file per host for ah's durable state, through Prisma.
// The file (and its directory) are created owner-only before first use.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, truncateSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';

const require = createRequire(import.meta.url);

export function defaultDbPath(): string {
  return join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'ah', 'ah.db');
}

/** The schema ah runs, beside its committed migrations. */
const SCHEMA = join(dirname(fileURLToPath(import.meta.url)), '..', 'prisma', 'schema.prisma');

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
    client = new PrismaClient({ datasourceUrl: `file:${path}` });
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

/** The schema the installed Prisma client was generated from (it keeps a copy beside itself). */
function generatedSchema(): string | null {
  try {
    const pkg = dirname(require.resolve('@prisma/client/package.json'));
    return readFileSync(join(pkg, '..', '..', '.prisma', 'client', 'schema.prisma'), 'utf8');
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
    execFile(process.execPath, [cli, 'generate', '--schema', SCHEMA], { env: { ...process.env, CHECKPOINT_DISABLE: '1' }, timeout: 120_000 }, (err, stdout, stderr) =>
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
 * Apply committed migrations; refuses to start the server without a database.
 *
 * A migration that fails must not leave the database half-applied, or marked failed in
 * Prisma's bookkeeping (which `migrate deploy` then refuses forever, P3009): every update
 * after it would fail too. So a database that holds state is copied first (backups/migrate,
 * the newest two kept), and put back when deploy fails; a new one is emptied again. The
 * error still stops the server: the code wants a schema it can't have.
 */
export async function ensureMigrated(path = defaultDbPath(), schema = SCHEMA): Promise<void> {
  prepareFile(path);
  if (await upToDate(path, join(dirname(schema), 'migrations'))) return;
  let saved: string | null = null;
  if (await hasMigrations(path)) {
    const dir = migrateBackupDir(path);
    saved = join(dir, `ah-${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}.db`);
    await copyDb(path, saved);
    prune(dir, MIGRATE_BACKUPS_KEPT);
  }
  const prismaPkg = require.resolve('prisma/package.json');
  const cli = join(dirname(prismaPkg), 'build', 'index.js');
  try {
    await new Promise<void>((resolve, reject) => {
      const child = execFile(
        process.execPath,
        [cli, 'migrate', 'deploy', '--schema', schema],
        // CHECKPOINT_DISABLE: no update check against Prisma's servers on every boot.
        { env: { ...process.env, DATABASE_URL: `file:${path}`, CHECKPOINT_DISABLE: '1' }, timeout: 120_000 },
        (err, stdout, stderr) => (err ? reject(new Error(`prisma migrate deploy failed: ${stderr || stdout || err.message}`)) : resolve()),
      );
      child.stdout?.on('data', () => {});
      child.stderr?.on('data', () => {});
    });
  } catch (err) {
    try {
      if (saved) {
        restoreDb(saved, path);
        console.error(`ah: migrating failed; the database is back as it was before (${saved}).`);
      } else {
        for (const side of ['-wal', '-shm', '-journal']) rmSync(path + side, { force: true });
        truncateSync(path, 0);
      }
    } catch (again) {
      console.error(`ah: migrating failed, and putting the database back failed too: ${(again as Error).message}. The copy taken before is ${saved}.`);
    }
    throw err;
  }
}
