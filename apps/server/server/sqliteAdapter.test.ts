import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { disconnectAll, ensureMigrated, getDb } from './db.ts';

test('a write outside a transaction is its own: a transaction rolled back meanwhile takes only its own writes with it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ah-sqlite-adapter-'));
  const path = join(dir, 'ah.db');
  await ensureMigrated(path);
  const db = getDb(path);
  try {
    await db.setting.createMany({ data: [{ key: 'claim', value: 'eligible' }, { key: 'raw', value: 'before' }] });
    let opened!: () => void;
    const open = new Promise<void>((resolve) => (opened = resolve));
    // Its outcome is taken now, so a rejection is never unhandled however long the wait.
    const failing = db
      .$transaction(async (tx) => {
        await tx.setting.create({ data: { key: 'inside', value: '1' } });
        opened();
        await new Promise((resolve) => setTimeout(resolve, 50));
        throw new Error('rolled back');
      })
      .then(
        () => 'committed',
        (err: Error) => err.message,
      );
    await open;
    // Single statements, no transaction of their own (a scheduler's claim is one): on one
    // better-sqlite3 connection they ran inside the open transaction, and went with it.
    // (A Prisma query starts when it's awaited: Promise.resolve starts these now.)
    const claimed = Promise.resolve(db.setting.updateMany({ where: { key: 'claim', value: 'eligible' }, data: { value: 'running' } }));
    const raw = Promise.resolve(db.$executeRaw`UPDATE Setting SET value = 'after' WHERE key = 'raw'`);
    assert.equal(await failing, 'rolled back');
    assert.equal((await claimed).count, 1);
    assert.equal(await raw, 1);
    const rows = await db.setting.findMany({ where: { key: { in: ['claim', 'raw', 'inside'] } }, orderBy: { key: 'asc' } });
    assert.deepEqual(rows.map((s) => [s.key, s.value]), [['claim', 'running'], ['raw', 'after']], 'the claim and the raw write stand; the transaction left nothing');
  } finally {
    await disconnectAll();
    await rm(dir, { recursive: true, force: true });
  }
});
