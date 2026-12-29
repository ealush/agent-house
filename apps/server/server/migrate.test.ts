import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs, { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { chmod, cp, mkdir, mkdtemp, readdir, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureMigrated, getDb, MIGRATE_BACKUPS_KEPT, migrateBackupDir, restoreDb, upToDate } from './db.ts';
import { importLegacyJson } from './migrate.ts';
import { Registry } from './registry.ts';
import { PromptStore } from './prompts.ts';
import { SideChatStore } from './sidechat.ts';
import { restoreDb as watchdogRestoreDb, withoutWriters } from './updateWatchdog.ts';

async function freshDb() {
  const path = join(tmpdir(), `ah-migrate-test-${process.pid}-${Math.random().toString(36).slice(2)}.db`);
  await ensureMigrated(path);
  return { path, db: getDb(path) };
}

async function legacyDir() {
  const dir = await mkdtemp(join(tmpdir(), 'ah-legacy-'));
  await writeFile(
    join(dir, 'sessions.json'),
    JSON.stringify([
      {
        id: 'abc123', host: 'h', harness: 'claude', cwd: '/tmp', title: 'vest',
        status: 'idle', lifecycle: 'live', createdAt: 100, lastActivityAt: 200,
        exitCode: null, tmux: { session: 'ah-abc123', windowId: '@1' }, meta: { 'ah.queue': [] },
      },
      // v1 row: uid/name instead of id/title.
      { uid: 'old9', host: 'h', harness: 'shell', cwd: '/x', name: 'oldie', createdAt: 50, lastAliveAt: 60 },
    ]),
  );
  await writeFile(join(dir, 'prompts.json'), JSON.stringify([{ text: 'first', at: 10 }, { text: 'second', at: 20 }]));
  await writeFile(
    join(dir, 'sidechat.json'),
    JSON.stringify({
      subscriptions: [{ id: 'sub1', name: 'o', baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: 'k' }],
      defaultId: 'sub1',
      chats: { abc123: [{ role: 'user', text: 'hi', at: 30 }, { role: 'assistant', text: 'yo', at: 31 }] },
    }),
  );
  return dir;
}

test('importLegacyJson: imports sessions, prompts, subscriptions, chats; idempotent', async () => {
  const { path, db } = await freshDb();
  const dir = await legacyDir();
  assert.deepEqual(await importLegacyJson(db, dir), { sessions: 2, prompts: 2, subscriptions: 1, chatMessages: 2, settings: 1 });

  // Sessions visible through the Registry, v1 row normalized.
  const reg = new Registry(path);
  await reg.ready();
  assert.equal(reg.get('abc123')?.title, 'vest');
  assert.deepEqual(reg.get('abc123')?.tmux, { session: 'ah-abc123', windowId: '@1' });
  assert.equal(reg.get('old9')?.title, 'oldie');

  // Prompts newest-first through the store ('first'-headed the legacy file).
  assert.deepEqual(await new PromptStore(path).load(), [{ text: 'first', at: 10 }, { text: 'second', at: 20 }]);

  // Subscriptions + chat history through the side-chat store (keys never leak).
  const side = new SideChatStore(path);
  assert.deepEqual((await side.list()).map((s) => [s.id, s.isDefault]), [['sub1', true]]);
  assert.deepEqual((await side.history('abc123')).map((m) => [m.role, m.text]), [['user', 'hi'], ['assistant', 'yo']]);
  const chats = await side.listChats();
  assert.equal(chats.length, 1);
  assert.deepEqual([chats[0].uid, chats[0].title, chats[0].count], ['abc123', 'vest', 2]);

  // Second pass imports nothing.
  assert.deepEqual(await importLegacyJson(db, dir), { sessions: 0, prompts: 0, subscriptions: 0, chatMessages: 0, settings: 0 });
});

test('registry: writes survive across instances', async () => {
  const { path } = await freshDb();
  const a = new Registry(path);
  await a.ready();
  a.starting('w1', { harness: 'claude', cwd: '/tmp', title: 'one', tmux: { session: 's', windowId: '@1' } });
  await a.settled();
  const b = new Registry(path);
  await b.ready();
  assert.equal(b.get('w1')?.title, 'one');
  assert.equal(b.get('w1')?.lifecycle, 'starting');
});

test('prompts: save/load round-trips newest-first', async () => {
  const { path } = await freshDb();
  const store = new PromptStore(path);
  await store.save([{ text: 'a', at: 1 }, { text: 'b', at: 2 }]);
  assert.deepEqual(await new PromptStore(path).load(), [{ text: 'b', at: 2 }, { text: 'a', at: 1 }]);
  await store.clear();
  assert.deepEqual(await new PromptStore(path).load(), []);
});

test('a restart skips the Prisma CLI only while every committed migration is applied unchanged', async () => {
  const migrations = join(import.meta.dirname, '..', 'prisma', 'migrations');
  const path = join(tmpdir(), `ah-migrate-test-${process.pid}-${Math.random().toString(36).slice(2)}.db`);
  await writeFile(path, '');
  assert.equal(await upToDate(path, migrations), false, 'a new database has no migrations table');
  await ensureMigrated(path);
  assert.equal(await upToDate(path, migrations), true);
  // A new migration in the checkout, or an edited one, sends it back to Prisma.
  const copy = await mkdtemp(join(tmpdir(), 'ah-migrations-'));
  await cp(migrations, copy, { recursive: true });
  await mkdir(join(copy, '29990101000000_next'));
  await writeFile(join(copy, '29990101000000_next', 'migration.sql'), 'CREATE TABLE "Next" ("id" INTEGER);');
  assert.equal(await upToDate(path, copy), false);
  const edited = await mkdtemp(join(tmpdir(), 'ah-migrations-'));
  await cp(migrations, edited, { recursive: true });
  await writeFile(join(edited, '20261005215647_init', 'migration.sql'), '-- changed');
  assert.equal(await upToDate(path, edited), false);
});

/** The checkout's schema and migrations copied to a scratch folder, plus `extra` migrations. */
async function schemaWith(extra: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ah-schema-'));
  await cp(join(import.meta.dirname, '..', 'prisma'), dir, { recursive: true });
  for (const [name, sql] of Object.entries(extra)) {
    await mkdir(join(dir, 'migrations', name));
    await writeFile(join(dir, 'migrations', name, 'migration.sql'), sql);
  }
  return join(dir, 'schema.prisma');
}

function read(path: string, sql: string): unknown[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare(sql).all().map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}

test('a migration that fails leaves the database as it was before, so the next deploy can still run', async () => {
  const path = join(await mkdtemp(join(tmpdir(), 'ah-migrate-fail-')), 'ah.db');
  await ensureMigrated(path);
  const live = new DatabaseSync(path);
  live.prepare("INSERT INTO Setting (key, value) VALUES ('kept', 'yes')").run();
  live.close();

  // Half of it would apply (the table) before the statement that fails.
  const broken = await schemaWith({ '29990101000000_broken': 'CREATE TABLE "Half" ("id" INTEGER);\nINSERT INTO "Nowhere" VALUES (1);' });
  await assert.rejects(ensureMigrated(path, broken), /prisma migrate deploy failed/);

  assert.deepEqual(read(path, "SELECT value FROM Setting WHERE key = 'kept'"), [{ value: 'yes' }], 'the state is still there');
  assert.deepEqual(read(path, "SELECT name FROM sqlite_master WHERE name = 'Half'"), [], 'nothing of the failed migration is');
  assert.deepEqual(read(path, "SELECT migration_name FROM _prisma_migrations WHERE migration_name LIKE '2999%'"), [], 'nor is it recorded as failed (P3009 would refuse every deploy after)');
  const copies = await readdir(migrateBackupDir(path));
  assert.equal(copies.length, 1, 'the copy taken before is kept');
  assert.equal((await stat(join(migrateBackupDir(path), copies[0]))).mode & 0o777, 0o600, 'owner-only, like the database');

  // The fixed migration (the next update) applies.
  const fixed = await schemaWith({ '29990101000000_broken': 'CREATE TABLE "Half" ("id" INTEGER);' });
  await ensureMigrated(path, fixed);
  assert.deepEqual(read(path, "SELECT name FROM sqlite_master WHERE name = 'Half'"), [{ name: 'Half' }]);
  assert.deepEqual(read(path, "SELECT value FROM Setting WHERE key = 'kept'"), [{ value: 'yes' }]);
});

/**
 * Has a migration written the database that marks how far it is, whole? Ended between its first byte and its commit, it leaves
 * that one's journal behind for good: nothing opens the marker again. A journal of ah's own database is rolled back, or
 * goes with what the copy replaces, at the next start.
 */
const marked = async (reached: string) => !!(await stat(reached).catch(() => null))?.size && !existsSync(`${reached}-journal`);

/** Deploy `schema` in a process of its own, and kill it and the Prisma CLI under it once the migration has written `reached`. */
async function killedMidMigration(path: string, schema: string, reached: string) {
  const code = `import { ensureMigrated } from ${JSON.stringify(join(import.meta.dirname, 'db.ts'))}; await ensureMigrated(${JSON.stringify(path)}, ${JSON.stringify(schema)});`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { detached: true, stdio: 'ignore' });
  const ended = new Promise((done) => child.once('exit', done));
  while (!(await marked(reached))) {
    assert.equal(child.exitCode, null, 'it was still migrating');
    await new Promise((done) => setTimeout(done, 20));
  }
  const all = [child.pid!, ...under(child.pid!)];
  process.kill(-child.pid!, 'SIGKILL');
  await ended;
  // What it had started ends with it, a moment later: until then, that holds the database.
  for (const until = Date.now() + 10_000; running(all).length; await new Promise((done) => setTimeout(done, 20))) assert.ok(Date.now() < until, 'it runs on');
}

test('a migration cut off by ah being killed is undone at the next start, from the copy taken before it', async () => {
  const path = join(await mkdtemp(join(tmpdir(), 'ah-migrate-kill-')), 'ah.db');
  await ensureMigrated(path);
  const live = new DatabaseSync(path);
  live.prepare("INSERT INTO Setting (key, value) VALUES ('kept', 'yes')").run();
  live.close();

  // It says itself when it's half way, in a file of its own: the CLI's journal is there from its first write to its last.
  const reached = `${path}.reached`;
  const slow = await schemaWith({
    '29990101000000_slow':
      `CREATE TABLE "Half" ("id" INTEGER);\nATTACH DATABASE '${reached}' AS reached;\nCREATE TABLE reached.Here ("id" INTEGER);\n` +
      'CREATE TABLE "Slow" AS WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 200000000) SELECT count(*) AS n FROM c;',
  });
  await killedMidMigration(path, slow, reached);
  assert.deepEqual(read(path, 'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NULL'), [{ migration_name: '29990101000000_slow' }], 'left half done');

  const fixed = await schemaWith({ '29990101000000_slow': 'CREATE TABLE "Half" ("id" INTEGER);' });
  await ensureMigrated(path, fixed);
  assert.deepEqual(read(path, "SELECT value FROM Setting WHERE key = 'kept'"), [{ value: 'yes' }]);
  assert.deepEqual(read(path, 'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NULL'), []);
  for (const copy of await readdir(migrateBackupDir(path))) {
    assert.deepEqual(read(join(migrateBackupDir(path), copy), "SELECT name FROM sqlite_master WHERE name = 'Half'"), [], 'no copy is of the half-done database');
  }
  assert.equal(existsSync(`${path}.migrating`), false);
});

/** Every process there is: its number, its parent's, and whether it still runs. */
const processes = () => execFileSync('ps', ['-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'stat='], { encoding: 'utf8' }).trim().split('\n').map((l) => l.trim().split(/\s+/)).map(([pid, ppid, stat]) => ({ pid: Number(pid), ppid: Number(ppid), runs: !stat!.startsWith('Z') }));
function under(pid: number): number[] {
  const all = processes();
  // One that has just ended is listed until it's collected.
  const of = (p: number): number[] => all.filter((x) => x.ppid === p && x.runs).flatMap((x) => [x.pid, ...of(x.pid)]);
  return of(pid);
}
const running = (pids: number[]) => processes().filter((p) => p.runs && pids.includes(p.pid)).map((p) => p.pid);
const WRITES = Array.from({ length: 40 }, (_, i) => `CREATE TABLE "Big${i}" AS WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 1000000) SELECT x, hex(randomblob(20)) AS y FROM c;`).join('\n');
const COUNTS = 'CREATE TABLE "Slow" AS WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 20000000000) SELECT count(*) AS n FROM c;';
/** A migration that goes on for long, and one line of state it mustn't touch. `then`: with what's under ah, once it's in it. */
async function whileItRuns(name: string, sql: string, then: (ah: ChildProcess, below: number[], path: string, fixed: string) => Promise<unknown>) {
  const path = join(await mkdtemp(join(tmpdir(), `ah-migrate-${name}-`)), 'ah.db');
  await ensureMigrated(path);
  const live = new DatabaseSync(path);
  live.prepare("INSERT INTO Setting (key, value) VALUES ('kept', 'yes')").run();
  live.close();
  const reached = `${path}.reached`;
  const slow = await schemaWith({ '29990101000000_slow': `CREATE TABLE "Half" ("id" INTEGER);\nATTACH DATABASE '${reached}' AS reached;\nCREATE TABLE reached.Here ("id" INTEGER);\n${sql}` });
  const fixed = await schemaWith({ '29990101000000_slow': 'CREATE TABLE "Half" ("id" INTEGER);' });
  const code = `import { ensureMigrated } from ${JSON.stringify(join(import.meta.dirname, 'db.ts'))}; await ensureMigrated(${JSON.stringify(path)}, ${JSON.stringify(slow)});`;
  const ah = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'ignore' });
  const gone = new Promise((done) => ah.once('exit', done));
  let below: number[] = [];
  try {
    while (!(await marked(reached))) {
      assert.equal(ah.exitCode, null, 'it was still migrating');
      await new Promise((done) => setTimeout(done, 20));
    }
    below = under(ah.pid!);
    assert.ok(below.length >= 2, 'the command and its engine');
    await then(ah, below, path, fixed);
    await gone;
    await ensureMigrated(path, fixed);
    assert.deepEqual(running(below), [], 'nothing of the one before runs on beside what it started');
    assert.deepEqual(read(path, 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);
    assert.deepEqual(read(path, "SELECT value FROM Setting WHERE key = 'kept'"), [{ value: 'yes' }]);
    assert.deepEqual(read(path, "SELECT migration_name, finished_at IS NOT NULL AS done FROM _prisma_migrations WHERE migration_name LIKE '2999%'"), [{ migration_name: '29990101000000_slow', done: 1 }]);
    assert.deepEqual(read(path, "SELECT name FROM sqlite_master WHERE name = 'Half' OR name LIKE 'Big%' OR name = 'Slow'"), [{ name: 'Half' }]);
    assert.deepEqual((await readdir(join(path, '..'))).sort(), ['ah.db', 'ah.db.reached', 'backups']);
  } finally {
    for (const pid of [ah.pid!, ...below]) if (running([pid]).length) process.kill(pid, 'SIGKILL');
  }
}
for (const signal of ['SIGKILL', 'SIGTERM'] as const) for (const after of [0, 3000]) {
  test(`ah alone ended by ${signal} as it migrates, as systemd does, and started again ${after ? `${after / 1000} s later` : 'at once'}: nothing of it writes on`, { timeout: 90_000 }, () =>
    whileItRuns('alone', WRITES, async (ah) => {
      ah.kill(signal);
      await new Promise((done) => setTimeout(done, after));
    }));
}
test('ah and what leads its command both ended as it migrates: what can’t be told by its number and its time is waited for, never ended', { timeout: 90_000 }, () =>
  whileItRuns('led', COUNTS, async (ah, below, path, fixed) => {
    const { pid } = JSON.parse(readFileSync(`${path}.migrator`, 'utf8')) as { pid: number };
    // Held first, or it would end the others as ah goes.
    for (const [who, signal] of [[pid, 'SIGSTOP'], [ah.pid!, 'SIGKILL'], [pid, 'SIGKILL']] as const) process.kill(who, signal);
    await new Promise((done) => setTimeout(done, 300));
    const left = running(below);
    assert.ok(left.length >= 1, 'something of it runs on');
    await assert.rejects(ensureMigrated(path, fixed), (err: Error) => /changed nothing/.test(err.message) && left.every((p) => err.message.includes(String(p))) && err.message.includes(`${path}.migrator`));
    assert.deepEqual([running(below), existsSync(`${path}.migrating`)], [left, true], 'it runs on, and its copy waits');
    for (const p of left) process.kill(p, 'SIGKILL');
  }));

test('a migration over its time is ended with all that runs for it, and only then is the copy put back', { timeout: 60_000 }, async () => {
  const { path } = await withState('late');
  const slow = await schemaWith({ '29990101000000_slow': 'CREATE TABLE "Half" ("id" INTEGER);\nCREATE TABLE "Slow" AS WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 2000000000) SELECT count(*) AS n FROM c;' });
  const migrating = ensureMigrated(path, slow, 6000);
  let below: number[] = [];
  const look = setInterval(() => (below = [...new Set([...below, ...under(process.pid)])]), 500);
  await assert.rejects(migrating, /prisma migrate deploy failed: it hadn't finished after 6 seconds and was stopped/).finally(() => clearInterval(look));
  assert.deepEqual(running(below), []);
  assert.deepEqual(read(path, "SELECT name FROM sqlite_master WHERE name IN ('Half', 'Slow')"), []);
  assert.deepEqual(read(path, "SELECT value FROM Setting WHERE key = 'kept'"), [{ value: 'yes' }]);
});

test('a note whose number is another process’s by now ends nothing', async () => {
  const { path } = await withState('stranger');
  const stranger = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
  try {
    await writeFile(`${path}.migrator`, JSON.stringify({ pid: stranger.pid, started: 'long ago' }));
    await ensureMigrated(path, await schemaWith(NEXT));
    assert.deepEqual(running([stranger.pid!]), [stranger.pid]);
    assert.equal(existsSync(`${path}.migrator`), false);
  } finally {
    stranger.kill();
  }
});

test('a database a failed migration left unreadable is put back all the same', async (t) => {
  const { path } = await withState('unreadable');
  const real = childProcess.spawn;
  // Its head is spoilt as the command ends, before ah looks at it.
  t.mock.method(childProcess, 'spawn', ((...args: Parameters<typeof spawn>) => {
    const child = real(...args);
    child.once('exit', () => writeFileSync(path, 'no database at all', { flag: 'r+' }));
    return child;
  }) as typeof spawn);
  syncBuiltinESMExports();
  try {
    await assert.rejects(ensureMigrated(path, await schemaWith({ '29990101000000_next': 'INSERT INTO "Nowhere" VALUES (1);' })), /prisma migrate deploy failed/);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.deepEqual(read(path, "SELECT value FROM Setting WHERE key = 'kept'"), [{ value: 'yes' }]);
  await ensureMigrated(path, await schemaWith(NEXT));
});

for (const [who, back] of [['a start', 'start'], ['an update’s watchdog', 'watchdog']] as const) {
  test(`a program that has the database open, and isn’t writing as ${who} puts the copy back, can’t begin to in the middle of it`, async (t) => {
    const { path, dir, copies } = await withState(`open-${back}`);
    const fill = (name: string, n: number) => `CREATE TABLE "${name}" AS WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < ${n}) SELECT x, hex(randomblob(50)) AS y FROM c;`;
    const kept = new DatabaseSync(join(dir, copies.at(-1)!));
    kept.exec(fill('Rows', 20_000));
    kept.close();
    const other = new DatabaseSync(path, { timeout: 0 });
    other.exec(`${fill('Rows', 9000)} INSERT INTO _prisma_migrations (id, checksum, migration_name, started_at) VALUES ('x', 'x', '29990101000000_next', 0)`);
    await writeFile(`${path}.migrating`, copies.at(-1)!);
    const begins = () => {
      try {
        other.exec('BEGIN IMMEDIATE; UPDATE Rows SET y = 1; COMMIT');
        return 'it wrote';
      } catch (err) {
        if (other.isTransaction) other.exec('ROLLBACK');
        return (err as Error).message;
      }
    };
    // At every step of the swap, and after it.
    const met: string[] = [];
    for (const step of ['copyFileSync', 'rmSync', 'renameSync'] as const) {
      const real = fs[step] as (...args: unknown[]) => unknown;
      t.mock.method(fs, step, (...args: unknown[]) => {
        const swaps = args.some((a) => String(a) === `${path}.restoring` || String(a) === `${path}-journal`);
        if (swaps) met.push(begins());
        const out = real(...args);
        if (swaps && step === 'rmSync') met.push(begins());
        return out;
      });
    }
    syncBuiltinESMExports();
    try {
      if (back === 'start') await ensureMigrated(path, await schemaWith(NEXT));
      else await withoutWriters(path, 1000, () => watchdogRestoreDb(join(dir, copies.at(-1)!), path));
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
    assert.ok(met.length >= 4, `${met}`);
    assert.deepEqual([...new Set(met)], ['database is locked']);
    assert.notEqual(begins(), 'it wrote', 'nor once it’s replaced');
    other.close();
    assert.deepEqual(read(path, 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);
    assert.deepEqual(read(path, 'SELECT count(*) AS n, min(length(y)) AS y FROM Rows'), [{ n: 20_000, y: 100 }]);
  });
}

for (const [who, back] of [['a start', 'start'], ['an update’s watchdog', 'watchdog']] as const) {
  test(`a program that only reads doesn’t keep ${who} from putting the copy back, a killed write’s journal lying there or not`, async () => {
    for (const journal of [false, true]) {
      const { path, dir, copies } = await withState(`reads-${back}`);
      const other = new DatabaseSync(path);
      other.exec("INSERT INTO _prisma_migrations (id, checksum, migration_name, started_at) VALUES ('x', 'x', '29990101000000_next', 0); BEGIN");
      other.prepare('SELECT count(*) FROM Setting').get();
      if (journal) {
        const code = `import { DatabaseSync } from 'node:sqlite'; new DatabaseSync(${JSON.stringify(path)}).exec("BEGIN IMMEDIATE; UPDATE Setting SET value = 'half'"); process.kill(process.pid, 'SIGKILL');`;
        await new Promise((done) => spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'ignore' }).once('exit', done));
        assert.equal(existsSync(`${path}-journal`), true);
      }
      await writeFile(`${path}.migrating`, copies.at(-1)!);
      if (back === 'start') await ensureMigrated(path, await schemaWith(NEXT));
      else await withoutWriters(path, 1000, () => watchdogRestoreDb(join(dir, copies.at(-1)!), path));
      other.close();
      assert.deepEqual(read(path, 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);
      assert.deepEqual(read(path, "SELECT value FROM Setting WHERE key = 'kept'"), [{ value: 'yes' }]);
      assert.deepEqual(read(path, 'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NULL'), []);
    }
  });
}

test('an older ah, to which nothing is missing, puts a half-changed database back too before it runs on it', async () => {
  const { path, copies } = await withState('older');
  const half = new DatabaseSync(path);
  half.exec("CREATE TABLE Half (id INTEGER); INSERT INTO _prisma_migrations (id, checksum, migration_name, started_at) VALUES ('x', 'x', '29990101000000_later', 0)");
  half.close();
  await writeFile(`${path}.migrating`, copies.at(-1)!);
  await ensureMigrated(path);
  assert.deepEqual(read(path, "SELECT name FROM sqlite_master WHERE name = 'Half'"), []);
  assert.deepEqual(read(path, "SELECT value FROM Setting WHERE key = 'kept'"), [{ value: 'yes' }]);
  assert.equal(existsSync(`${path}.migrating`), false);
});

test('a start with nothing to migrate begins nothing and waits for nobody', async (t) => {
  const path = await migratedDb('nothing');
  const other = new DatabaseSync(path);
  other.exec("BEGIN IMMEDIATE; INSERT INTO Setting (key, value) VALUES ('more', 'yes')");
  const begun = (['spawn', 'execFile'] as const).map((name) => t.mock.method(childProcess, name));
  syncBuiltinESMExports();
  try {
    const from = performance.now();
    await ensureMigrated(path);
    assert.ok(performance.now() - from < 1000, `${performance.now() - from} ms`);
    assert.deepEqual(begun.map((f) => f.mock.callCount()), [0, 0]);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    other.exec('ROLLBACK');
    other.close();
  }
  assert.deepEqual(await readdir(join(path, '..')), ['ah.db']);
});

test('a migration that can’t be written down, or whose processes can’t be seen, isn’t begun: the database is as it was, to the byte', async () => {
  const { path } = await withState('unwritten');
  const next = await schemaWith(NEXT);
  const before = bytes(path);
  const untouched = async (why: RegExp) => {
    await assert.rejects(ensureMigrated(path, next), why);
    assert.deepEqual([bytes(path), existsSync(`${path}.migrating`), existsSync(`${path}.migrator`), under(process.pid).length], [before, false, false, 1], 'only the ps that looks');
  };
  // As a full disk does.
  await mkdir(`${path}.migrator.new`);
  await untouched(/EISDIR/);
  // Elsewhere there's /proc, which can't be taken away.
  if (process.platform === 'darwin') {
    const { PATH } = process.env;
    process.env.PATH = '/nowhere';
    try {
      await assert.rejects(ensureMigrated(path, next), /can't see this machine's processes/);
    } finally {
      process.env.PATH = PATH;
    }
    assert.equal(bytes(path), before);
  }
  // A note the disk has spoilt holds nobody up.
  await writeFile(`${path}.migrator`, '');
  await ensureMigrated(path, next);
  assert.deepEqual(read(path, "SELECT value FROM Setting WHERE key = 'kept'"), [{ value: 'yes' }]);
});

test('while another program writes in a half-changed database, its copy isn’t put back, and nothing is changed', { timeout: 60_000 }, async () => {
  const { path, copies } = await withState('written');
  const other = new DatabaseSync(path);
  other.exec("INSERT INTO _prisma_migrations (id, checksum, migration_name, started_at) VALUES ('x', 'x', '29990101000000_next', 0)");
  await writeFile(`${path}.migrating`, copies.at(-1)!);
  other.exec("BEGIN IMMEDIATE; INSERT INTO Setting (key, value) VALUES ('more', 'yes')");
  try {
    await assert.rejects(ensureMigrated(path, await schemaWith(NEXT)), /another program is writing in it/);
  } finally {
    other.exec('COMMIT');
    other.close();
  }
  assert.deepEqual(read(path, "SELECT value FROM Setting WHERE key = 'more'"), [{ value: 'yes' }]);
  // Once that's done, the next start puts it back.
  await ensureMigrated(path, await schemaWith(NEXT));
  assert.deepEqual(read(path, 'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NULL'), []);
});

test('a cut-off migration with no note of its copy changes nothing, so no good copy is pushed out', async () => {
  const path = join(await mkdtemp(join(tmpdir(), 'ah-migrate-unknown-')), 'ah.db');
  await ensureMigrated(path);
  const dir = migrateBackupDir(path);
  await mkdir(dir, { recursive: true });
  const copies = ['ah-20200101T000000Z.db', 'ah-20200102T000000Z.db'];
  for (const copy of copies) await writeFile(join(dir, copy), copy);
  const live = new DatabaseSync(path);
  live.exec("INSERT INTO _prisma_migrations (id, checksum, migration_name, started_at) VALUES ('x', 'x', '29990101000000_next', 0)");
  live.close();
  const next = await schemaWith({ '29990101000000_next': 'CREATE TABLE "Next" ("id" INTEGER);' });

  await assert.rejects(ensureMigrated(path, next), /was cut off/);
  // Nor does a note about an older migration put its copy over the database.
  await writeFile(`${path}.migrating`, copies[0]);
  await assert.rejects(ensureMigrated(path, next), /was cut off/);
  assert.deepEqual((await readdir(dir)).sort(), copies);
  assert.equal(read(path, 'SELECT id FROM _prisma_migrations WHERE finished_at IS NULL').length, 1);
});

test('a new database whose first deploy fails is left empty, and only databases with state are copied', async () => {
  const path = join(await mkdtemp(join(tmpdir(), 'ah-migrate-new-')), 'ah.db');
  const broken = await schemaWith({ '29990101000000_broken': 'INSERT INTO "Nowhere" VALUES (1);' });
  await assert.rejects(ensureMigrated(path, broken));
  assert.deepEqual(read(path, "SELECT name FROM sqlite_master"), [], 'no tables left behind');
  await assert.rejects(readdir(migrateBackupDir(path)), 'nothing to copy');
  await ensureMigrated(path);
  assert.equal(await upToDate(path, join(import.meta.dirname, '..', 'prisma', 'migrations')), true);
});

test('only the newest copies taken before migrating are kept', async () => {
  const path = join(await mkdtemp(join(tmpdir(), 'ah-migrate-keep-')), 'ah.db');
  await ensureMigrated(path);
  const dir = migrateBackupDir(path);
  await mkdir(dir, { recursive: true });
  for (const stamp of ['20200101T000000Z', '20200102T000000Z', '20200103T000000Z']) await writeFile(join(dir, `ah-${stamp}.db`), '');
  await ensureMigrated(path, await schemaWith({ '29990101000000_next': 'CREATE TABLE "Next" ("id" INTEGER);' }));
  const kept = (await readdir(dir)).sort();
  assert.equal(kept.length, MIGRATE_BACKUPS_KEPT);
  assert.equal(kept[0], 'ah-20200103T000000Z.db');
  assert.match(kept[1], /^ah-\d{8}T\d{6}Z\.db$/, 'the one just taken');
  await rm(dir, { recursive: true });
});

const bytes = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
/** A migrated database with nothing in it, made once: each test starts from a copy. */
let migrated: Promise<string> | undefined;
async function migratedDb(name: string): Promise<string> {
  migrated ??= (async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'ah-migrate-made-')), 'ah.db');
    await ensureMigrated(path);
    return path;
  })();
  const path = join(await mkdtemp(join(tmpdir(), `ah-migrate-${name}-`)), 'ah.db');
  await cp(await migrated, path);
  return path;
}
/** A database of its own with a setting in it, and two copies taken before. */
async function withState(name: string): Promise<{ path: string; dir: string; copies: string[] }> {
  const path = await migratedDb(name);
  const live = new DatabaseSync(path);
  live.exec("INSERT INTO Setting (key, value) VALUES ('kept', 'yes')");
  live.close();
  const dir = migrateBackupDir(path);
  await mkdir(dir, { recursive: true });
  const copies = ['ah-20200101T000000Z.db', 'ah-20200102T000000Z.db'];
  for (const copy of copies) await cp(path, join(dir, copy));
  return { path, dir, copies };
}
const NEXT = { '29990101000000_next': 'CREATE TABLE "Next" ("id" INTEGER);' };

test("a database that isn't empty is never taken for a new one: whatever a failed migration does, it's as it was", async () => {
  const path = join(await mkdtemp(join(tmpdir(), 'ah-migrate-tables-')), 'ah.db');
  // Tables with rows, and no record of a migration: Prisma refuses it (P3005).
  const other = new DatabaseSync(path);
  other.exec("CREATE TABLE Mine (id INTEGER); INSERT INTO Mine VALUES (7)");
  other.close();
  await assert.rejects(ensureMigrated(path), /prisma migrate deploy failed/);
  assert.deepEqual(read(path, 'SELECT id FROM Mine'), [{ id: 7 }]);
  assert.equal((await readdir(migrateBackupDir(path))).length, 1, 'and copied first');
});

test('a note that says the database was new empties none that has rows: an older ah could write it for one it only failed to read', async () => {
  const { path, dir, copies } = await withState('wrong-note');
  const live = new DatabaseSync(path);
  live.exec("INSERT INTO _prisma_migrations (id, checksum, migration_name, started_at) VALUES ('x', 'x', '29990101000000_next', 0)");
  live.close();
  await writeFile(`${path}.migrating`, '');
  const before = bytes(path);
  await assert.rejects(ensureMigrated(path, await schemaWith(NEXT)), (err: Error) => /was cut off/.test(err.message) && err.message.includes(dir));
  assert.equal(bytes(path), before);
  assert.deepEqual((await readdir(dir)).sort(), copies);
});

test("a first install cut off half way has nothing to lose: it starts over", async () => {
  const path = await migratedDb('first');
  const live = new DatabaseSync(path);
  live.exec("INSERT INTO _prisma_migrations (id, checksum, migration_name, started_at) VALUES ('x', 'x', '29990101000000_next', 0)");
  live.close();
  await writeFile(`${path}.migrating`, '');
  await ensureMigrated(path, await schemaWith(NEXT));
  assert.deepEqual(read(path, "SELECT name FROM sqlite_master WHERE name = 'Next'"), [{ name: 'Next' }]);
});

test("a database that can't be read stops the start: why, where its copies are, and nothing changed", async () => {
  const next = await schemaWith(NEXT);
  const ruin: Record<string, (path: string) => Promise<unknown>> = {
    'not a database': (path) => writeFile(path, 'x'.repeat(8192)),
    'cut short': (path) => truncate(path, 5000),
    'no permission': (path) => chmod(path, 0),
  };
  for (const [what, spoil] of Object.entries(ruin)) {
    // Root reads it regardless.
    if (what === 'no permission' && process.getuid!() === 0) continue;
    const { path, dir, copies } = await withState('unreadable');
    await spoil(path);
    const seen = async () => (what === 'no permission' ? (await stat(path)).size : bytes(path));
    const before = await seen();
    await assert.rejects(ensureMigrated(path, next), (err: Error) => {
      assert.match(err.message, /^ah can't read its database at .+ so it didn't start, and changed nothing\. /, what);
      assert.ok(err.message.includes(join(dir, copies[1])), `${what}: the newest copy is named`);
      return true;
    });
    assert.equal(await seen(), before, what);
    assert.deepEqual((await readdir(dir)).sort(), copies, what);
  }
});

test('one that another program holds for a moment is waited for, not failed', async () => {
  const { path } = await withState('busy');
  const other = new DatabaseSync(path);
  other.exec('BEGIN EXCLUSIVE');
  const child = spawn(process.execPath, ['--input-type=module', '-e', `import { ensureMigrated } from ${JSON.stringify(join(import.meta.dirname, 'db.ts'))}; process.send('on'); await ensureMigrated(${JSON.stringify(path)}, ${JSON.stringify(await schemaWith(NEXT))}); process.disconnect();`], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let said = '';
  child.stderr!.on('data', (d) => (said += d));
  const ended = new Promise((done) => child.once('exit', done));
  await new Promise((done) => child.once('message', done));
  await new Promise((done) => setTimeout(done, 700));
  other.exec('COMMIT');
  other.close();
  assert.equal(await ended, 0, said);
  assert.deepEqual(read(path, "SELECT value FROM Setting WHERE key = 'kept'"), [{ value: 'yes' }]);
});

test('no room for the copy: nothing is migrated, no copy goes, and the half-written one is not taken for a good one', async () => {
  const { path, dir, copies } = await withState('full');
  const live = new DatabaseSync(path);
  live.exec("CREATE TABLE Big AS WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 3000) SELECT randomblob(1000) AS b FROM c");
  live.close();
  const before = bytes(path);
  // A file may grow to 1 MB in there: the copy fails half way, as on a full disk.
  const code = `import { ensureMigrated } from ${JSON.stringify(join(import.meta.dirname, 'db.ts'))}; await ensureMigrated(${JSON.stringify(path)}, ${JSON.stringify(await schemaWith(NEXT))});`;
  const child = spawn('bash', ['-c', `trap '' XFSZ; ulimit -f 1024; exec "$0" --input-type=module -e "$1"`, process.execPath, code], { stdio: ['ignore', 'ignore', 'pipe'] });
  let said = '';
  child.stderr.on('data', (d) => (said += d));
  assert.equal(await new Promise((done) => child.once('exit', done)), 1);
  assert.match(said, /ah copies its database before it changes it, and couldn't .+ so it didn't start, and changed nothing\. The copy needs about [3-9] MB in /);
  assert.equal(bytes(path), before);
  assert.deepEqual((await readdir(dir)).sort(), copies);
  assert.equal(existsSync(`${path}.migrating`), false);
});

test("a copy that can't be put back leaves the database its journal", async () => {
  for (const restore of [restoreDb, watchdogRestoreDb]) {
    const { path, dir } = await withState('put-back');
    await writeFile(`${path}-journal`, 'what repairs it');
    const before = bytes(path);
    assert.throws(() => restore(join(dir, 'gone.db'), path));
    assert.equal(readFileSync(`${path}-journal`, 'utf8'), 'what repairs it');
    assert.equal(bytes(path), before);
    assert.equal(existsSync(`${path}.restoring`), false);
  }
});

test('the journal of a killed write goes with the database a copy replaces, never into the copy', async () => {
  const rows = (table: string) => `CREATE TABLE ${table} AS WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 2000) SELECT x, hex(randomblob(200)) AS y FROM c;`;
  for (const restore of [restoreDb, watchdogRestoreDb]) {
    const path = join(await mkdtemp(join(tmpdir(), 'ah-migrate-hot-')), 'ah.db');
    const live = new DatabaseSync(path);
    live.exec(rows('Kept'));
    live.close();
    await cp(path, `${path}.saved`);
    // As a migration that rebuilds a table: another one in its pages, then killed with those half changed and what they were in the journal.
    const code = `import { DatabaseSync } from 'node:sqlite'; new DatabaseSync(${JSON.stringify(path)}).exec("DROP TABLE Kept; ${rows('Other')} PRAGMA cache_size = 5; BEGIN IMMEDIATE; UPDATE Other SET y = hex(randomblob(200))"); process.kill(process.pid, 'SIGKILL');`;
    await new Promise((done) => spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'ignore' }).once('exit', done));
    assert.ok((await stat(`${path}-journal`)).size > 100_000, 'it holds pages');
    restore(`${path}.saved`, path);
    // Opened to write, as a start does: SQLite would put them back now.
    const db = new DatabaseSync(path);
    assert.deepEqual(db.prepare('PRAGMA integrity_check').all().map((r) => ({ ...r })), [{ integrity_check: 'ok' }]);
    assert.deepEqual({ ...db.prepare('SELECT count(*) AS n, min(length(y)) AS y FROM Kept').get() }, { n: 2000, y: 400 });
    db.close();
  }
});
