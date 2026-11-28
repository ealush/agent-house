import '../test/scratch.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureMigrated, getDb, MIGRATE_BACKUPS_KEPT, migrateBackupDir, upToDate } from './db.ts';
import { importLegacyJson } from './migrate.ts';
import { Registry } from './registry.ts';
import { PromptStore } from './prompts.ts';
import { SideChatStore } from './sidechat.ts';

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
