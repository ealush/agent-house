import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { PrismaClient } from '../generated/prisma/client.ts';
import { disconnectAll, ensureMigrated, getDb } from './db.ts';
import { sqliteAdapter } from './sqliteAdapter.ts';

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

const HOLDER = fileURLToPath(new URL('../test/fixtures/db-holder.js', import.meta.url));

/** A connection stuck inside a transaction hangs whatever comes next, closing it included. */
const LIMIT = { timeout: 60_000 };
const others = new Set<ChildProcess>();
after(() => others.forEach((o) => o.kill()));

/** Another program that reads the database, or has it to itself, until it's let go. */
async function hold(path: string, how: 'read' | 'write'): Promise<() => Promise<void>> {
  const other = spawn(process.execPath, ['--no-warnings', HOLDER, path, how], { stdio: ['pipe', 'pipe', 'inherit'] });
  others.add(other);
  await once(other.stdout, 'data');
  return async () => {
    const gone = once(other, 'exit');
    other.stdin.write('go\n');
    await gone;
  };
}

/** The keys on disk, as another program finds them. */
async function onDisk(path: string): Promise<string[]> {
  const { stdout } = await promisify(execFile)(process.execPath, ['--no-warnings', HOLDER, path, 'rows', 'SELECT key FROM Setting ORDER BY key']);
  return (JSON.parse(stdout) as Array<{ key: string }>).map((r) => r.key);
}

async function withDb(run: (db: ReturnType<typeof getDb>, path: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'ah-sqlite-adapter-'));
  const path = join(dir, 'ah.db');
  await ensureMigrated(path);
  try {
    await run(getDb(path), path);
  } finally {
    await disconnectAll();
    await rm(dir, { recursive: true, force: true });
  }
}
const put = (db: ReturnType<typeof getDb>, key: string) => Promise.resolve(db.setting.create({ data: { key, value: '1' } }));
const both = (db: ReturnType<typeof getDb>, ...keys: string[]) => Promise.resolve(db.$transaction(keys.map((key) => db.setting.create({ data: { key, value: '1' } }))));
/** What it came to within `ms`: done, its error, or still nothing. */
const within = (what: Promise<unknown>, ms: number) => Promise.race([what.then(() => 'done', (err: Error) => `failed: ${err.message.trim().split('\n').at(-1)}`), sleep(ms, 'still waiting', { ref: false })]);

for (const how of ['read', 'write'] as const) {
  test(`another program that has the database for 7 s (${how}): what is written meanwhile waits and is kept, and what comes after works`, LIMIT, async (t) => {
    await withDb(async (db, path) => {
      const free = await hold(path, how);
      const during = [both(db, 'a1', 'a2'), put(db, 'b')].map((p) => within(p, 20_000));
      // The server goes on with everything else. A busy computer makes one gap or another long, a few percent of the time in
      // all; each try waiting long where it is (better-sqlite3's own way, 5 s) takes most of it.
      const from = performance.now();
      let [still, last] = [0, from];
      const beat = () => {
        const gap = performance.now() - last;
        if (gap > 200) still += gap;
        last += gap;
      };
      const beats = setInterval(beat, 10);
      await sleep(7000);
      clearInterval(beats);
      beat();
      const share = Math.round((100 * still) / (last - from));
      t.diagnostic(`stood still for ${share} % of the time`);
      await free();
      const said = await Promise.all(during);
      const after = await Promise.all([within(put(db, 'c'), 8000), within(both(db, 'd1', 'd2'), 8000), within(put(db, 'e'), 8000)]);
      const disk = await onDisk(path);
      assert.deepEqual([said, after, disk], [['done', 'done'], ['done', 'done', 'done'], ['a1', 'a2', 'b', 'c', 'd1', 'd2', 'e']]);
      assert.ok(share < 40, `the server stood still for ${share} % of the time`);
    });
  });
}

/** With a patience of its own, for a file that's held for good. */
async function withPatience(ms: number, run: (db: PrismaClient, path: string) => Promise<void>) {
  await withDb(async (_, path) => {
    const db = new PrismaClient({ adapter: sqliteAdapter(path, ms) });
    try {
      await run(db, path);
    } finally {
      await db.$disconnect();
    }
  });
}

test('held for good: every write says it failed, soon, reads go on, and nothing of it is there once the file is free', LIMIT, async () => {
  await withPatience(600, async (db, path) => {
    await put(db, 'before');
    const free = await hold(path, 'read');
    // As the scheduler does at every pass: it changes nothing, so it goes through, and says nothing of the file being free.
    const nothing = setInterval(() => void db.setting.updateMany({ where: { key: 'nowhere' }, data: { value: '2' } }).catch(() => {}), 20);
    const at = performance.now();
    const said = await Promise.all([both(db, 'a1', 'a2'), put(db, 'b'), both(db, 'c1', 'c2'), put(db, 'd'), both(db, 'e1', 'e2')].map((p) => within(p, 10_000)));
    const took = performance.now() - at;
    clearInterval(nothing);
    assert.ok(said.every((s) => s.startsWith('failed')), said.join(' · '));
    assert.ok(took < 1500, `all of them together for one time, not each in turn: ${Math.round(took)} ms`);
    assert.equal(await db.setting.count(), 1);
    await free();
    assert.deepEqual([await within(both(db, 'f1', 'f2'), 3000), await within(put(db, 'g'), 3000)], ['done', 'done']);
    assert.deepEqual(await onDisk(path), ['before', 'f1', 'f2', 'g']);
  });
});

test('a transaction SQLite undid itself (no room), or that ran out of time, takes no more, and the next one works', LIMIT, async () => {
  await withPatience(600, async (db, path) => {
    const [{ page_count: pages }] = await db.$queryRawUnsafe<Array<{ page_count: bigint }>>('PRAGMA page_count');
    const room = (n: number) => db.$queryRawUnsafe(`PRAGMA max_page_count = ${n}`);
    await room(Number(pages) + 5);
    const big = 'x'.repeat(200_000);
    const full = db.$transaction(async (tx) => {
      await tx.setting.create({ data: { key: 'first', value: '1' } });
      const refused = await tx.setting.create({ data: { key: 'big', value: big } }).then(() => false, () => true);
      assert.ok(refused);
      await tx.setting.create({ data: { key: 'after it', value: '1' } });
    });
    const outcome = await within(full, 5000);
    await room(100_000);
    // Whether SQLite undid all of it or only the one statement: all that was said, or nothing.
    const kept = await onDisk(path);
    assert.deepEqual(kept, outcome === 'done' ? ['after it', 'first'] : [], outcome);

    let late!: Promise<string>;
    const slow = db.$transaction(async (tx) => {
      await tx.setting.create({ data: { key: 'slow', value: '1' } });
      await sleep(300);
      late = within(Promise.resolve(tx.setting.create({ data: { key: 'late', value: '1' } })), 2000);
      await late;
    }, { timeout: 100 });
    assert.match(await within(slow, 3000), /^failed/);
    assert.match(await late, /^failed/);
    assert.deepEqual([await within(both(db, 'n1', 'n2'), 3000), await within(put(db, 'n3'), 3000)], ['done', 'done']);
    assert.deepEqual(await onDisk(path), [...kept, 'n1', 'n2', 'n3']);
  });
});

test('a disk that fills up as a transaction is written out: it says so, leaves nothing, and the next one works', LIMIT, async (t) => {
  if (process.platform === 'win32') return t.skip('no file size limit there');
  // No file may grow past the size the database has, as with a full disk: a commit is what makes it grow.
  await withDb(async (db, path) => {
    await put(db, 'before');
    await disconnectAll();
    const code = `
      import { getDb } from ${JSON.stringify(new URL('./db.ts', import.meta.url).href)};
      const db = getDb(process.argv[1]);
      const said = (p) => p.then(() => 'done', () => 'failed');
      const row = (key, value = '1') => db.setting.create({ data: { key, value } });
      const out = [await said(db.$transaction([row('a1'), row('a2', 'x'.repeat(300_000))])), await said(db.$transaction([row('b1'), row('b2')])), await said(row('c'))];
      console.log('SAID ' + JSON.stringify(out));
      process.exit(0);`;
    const { stdout } = await promisify(execFile)('bash', ['-c', 'ulimit -f $(( ($(wc -c < "$1") + 1023) / 1024 )); exec "$2" --no-warnings --input-type=module -e "$3" "$1"', 'bash', path, process.execPath, code]);
    assert.deepEqual(JSON.parse(/SAID (.*)/.exec(stdout)![1]), ['failed', 'done', 'done']);
    assert.deepEqual(await onDisk(path), ['b1', 'b2', 'before', 'c']);
  });
});
