// The update's watchdog against a stand-in ah: a small server the restart and start commands
// launch from a disposable checkout, which answers /api/hello unless that checkout's commit
// is "broken". The watchdog runs as the server runs it: a copy of its text, in its own process.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readRecord, writeRecord, type UpdatePlan, type UpdateRecord } from './updateWatchdog.ts';

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

/** A checkout on `good`, with `next` ahead of it; what `next` holds decides how the stand-in starts. */
async function setup(next: { broken?: boolean; failsAtStartup?: boolean; migrates?: boolean }) {
  const base = mkdtempSync(join(tmpdir(), 'ah-watchdog-'));
  const repo = join(base, 'repo');
  mkdirSync(repo);
  execFileSync('git', ['init', '--quiet', '-b', 'main', repo]);
  writeFileSync(join(repo, '.gitignore'), 'built\n');
  writeFileSync(join(repo, 'version'), 'good\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'good');
  const good = git(repo, 'rev-parse', 'HEAD');
  writeFileSync(join(repo, 'version'), 'next\n');
  if (next.broken) writeFileSync(join(repo, 'broken'), '');
  if (next.failsAtStartup) writeFileSync(join(repo, 'fails'), '');
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'next');
  const to = git(repo, 'rev-parse', 'HEAD');

  const port = await freePort();
  const record = join(base, 'update.json');
  const pidFile = join(base, 'pid');
  const starts = join(base, 'starts');
  // The stand-in: serves hello from a checkout that isn't broken; one that "fails" says so in
  // the record, as ah does when its migrations fail, then exits.
  const fake = join(base, 'fake.mjs');
  writeFileSync(
    fake,
    `import { createServer } from 'node:http';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
const repo = ${JSON.stringify(repo)};
appendFileSync(${JSON.stringify(starts)}, readFileSync(repo + '/version', 'utf8'));
if (existsSync(repo + '/fails')) {
  const rec = JSON.parse(readFileSync(${JSON.stringify(record)}, 'utf8'));
  writeFileSync(${JSON.stringify(record)}, JSON.stringify({ ...rec, phase: 'failed', reason: 'prisma migrate deploy failed: P3018' }));
  process.exit(1);
}
if (existsSync(repo + '/broken')) process.exit(1);
createServer((req, res) => res.end(JSON.stringify({ ah: true }))).listen(${port}, '127.0.0.1');
`,
  );
  const launch = `node ${fake} >/dev/null 2>&1 & echo $! > ${pidFile}`;
  const kill = `[ -f ${pidFile} ] && kill $(cat ${pidFile}) 2>/dev/null; rm -f ${pidFile}; true`;
  const db = join(base, 'ah.db');
  writeFileSync(db, next.migrates ? 'migrated by next' : 'as it was');
  let backup: string | null = null;
  if (next.migrates) {
    backup = join(base, 'backup.db');
    writeFileSync(backup, 'as it was');
  }
  const plan: UpdatePlan = {
    repo,
    from: good,
    to,
    db,
    backup,
    host: '127.0.0.1',
    port,
    deadlineMs: 4000,
    settleMs: 600,
    restart: ['/bin/sh', '-c', `${kill}; ${launch}`],
    stop: ['/bin/sh', '-c', kill],
    start: ['/bin/sh', '-c', launch],
    build: ['/bin/sh', '-c', `git rev-parse HEAD >> built`],
    log: ['/bin/sh', '-c', 'echo "ah: the last thing it said"'],
  };
  // The old server ran `good`; the update moved the checkout to `to` and built it.
  git(repo, 'checkout', '--quiet', 'main');
  writeRecord(record, { phase: 'restarting', from: good, to, startedAt: Date.now(), at: Date.now(), plan });
  const stop = () => execFileSync('/bin/sh', ['-c', kill]);
  return { base, repo, good, to, record, plan, starts, stop, db, backup };
}

/** Run the watchdog as the server does: a copy of its source, as a script of its own. */
function runWatchdog(base: string, record: string): Promise<number | null> {
  const copy = join(base, 'update-watchdog.mts');
  copyFileSync(join(import.meta.dirname, 'updateWatchdog.ts'), copy);
  return new Promise((resolve) => spawn(process.execPath, [copy, record], { stdio: 'inherit' }).on('exit', resolve));
}

const lines = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : []);

test('an update that comes up and stays up is kept, migrated', async () => {
  const t = await setup({ migrates: true });
  try {
    assert.equal(await runWatchdog(t.base, t.record), 0);
    const rec = readRecord(t.record) as UpdateRecord;
    assert.equal(rec.phase, 'updated');
    assert.equal(rec.watchdog, undefined);
    assert.equal(git(t.repo, 'rev-parse', 'HEAD'), t.to);
    assert.deepEqual(lines(t.starts), ['next']);
    assert.equal(readFileSync(t.db, 'utf8'), 'migrated by next', 'the database stays migrated');
    assert.equal(readFileSync(t.backup!, 'utf8'), 'as it was', 'the copy taken before stays, for the owner');
  } finally {
    t.stop();
  }
});

test("an update that never answers is undone: the old commit, built again, its database, started", async () => {
  const t = await setup({ broken: true, migrates: true });
  try {
    assert.equal(await runWatchdog(t.base, t.record), 0);
    const rec = readRecord(t.record) as UpdateRecord;
    assert.equal(rec.phase, 'rolled_back');
    assert.match(rec.reason!, /new server: it didn't answer within 4s/);
    assert.match(rec.log!, /the last thing it said/);
    assert.equal(git(t.repo, 'rev-parse', 'HEAD'), t.good);
    assert.deepEqual(lines(join(t.repo, 'built')), [t.good], 'the old commit built again');
    assert.equal(readFileSync(t.db, 'utf8'), 'as it was', 'the database from before the update');
    assert.deepEqual(lines(t.starts), ['next', 'good']);
    assert.equal(git(t.repo, 'status', '--porcelain', '--untracked-files=no'), '', 'a clean checkout, ready for the next update');
  } finally {
    t.stop();
  }
});

test('a server that says it failed at startup is undone at once, not at the deadline', async () => {
  const t = await setup({ failsAtStartup: true });
  t.plan.deadlineMs = 60_000;
  writeRecord(t.record, { ...(readRecord(t.record) as UpdateRecord), plan: t.plan });
  try {
    const began = Date.now();
    await runWatchdog(t.base, t.record);
    assert.ok(Date.now() - began < 20_000, 'well before the deadline');
    const rec = readRecord(t.record) as UpdateRecord;
    assert.equal(rec.phase, 'rolled_back');
    assert.match(rec.reason!, /P3018/);
    assert.equal(git(t.repo, 'rev-parse', 'HEAD'), t.good);
    assert.equal(readFileSync(t.db, 'utf8'), 'as it was', 'an update without migrations leaves the database alone');
  } finally {
    t.stop();
  }
});

test('a rollback that can’t finish says which step failed, and still starts ah', async () => {
  const t = await setup({ broken: true });
  t.plan.build = ['/bin/sh', '-c', 'echo no-pnpm >&2; exit 1'];
  writeRecord(t.record, { ...(readRecord(t.record) as UpdateRecord), plan: t.plan });
  try {
    await runWatchdog(t.base, t.record);
    const rec = readRecord(t.record) as UpdateRecord;
    assert.equal(rec.phase, 'rollback_failed');
    assert.match(rec.reason!, /didn't answer.*building .* again: .*no-pnpm/s);
    assert.equal(git(t.repo, 'rev-parse', 'HEAD'), t.good, 'the steps after it still ran');
    assert.deepEqual(lines(t.starts), ['next', 'good']);
  } finally {
    t.stop();
  }
});

// While its database is marked as half changed, no older ah is started, and it's tried for as long as it takes.
describe('a half-changed database that can’t be put back yet', { concurrency: true }, () => {
  /** An update that doesn't come up, its database marked; `writer`: in the middle of a write in it, so the file may not be read here: closing it would end SQLite's lock. */
  async function half() {
    const t = await setup({ broken: true, migrates: true });
    rmSync(t.db);
    const writer = new DatabaseSync(t.db);
    writer.exec('CREATE TABLE Half (id INTEGER); BEGIN IMMEDIATE');
    writeFileSync(`${t.db}.migrating`, 'copy.db');
    writeFileSync(join(t.base, 'ah.log'), 'ah: before\n');
    return { ...t, writer, log: () => readFileSync(join(t.base, 'ah.log'), 'utf8'), rec: () => readRecord(t.record) as UpdateRecord };
  }
  const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
  async function waits(t: Awaited<ReturnType<typeof half>>, why: RegExp) {
    for (const until = Date.now() + 40_000; !why.test(t.rec().waiting?.why ?? ''); await pause(200)) assert.ok(Date.now() < until, `${JSON.stringify(t.rec())}`);
    return t.rec().waiting!;
  }

  test('a writer that lets go after 45 s: the older ah is up on the whole database by itself, and meanwhile it’s said what it waits for', async () => {
    const t = await half();
    try {
      const from = Date.now();
      const ran = runWatchdog(t.base, t.record);
      const { fix } = await waits(t, process.platform === 'linux' ? new RegExp(`\\(process ${process.pid}\\) is writing in it`) : /has it open|have it open|is writing in it/);
      if (process.platform === 'linux') assert.equal(fix, `kill ${process.pid}`);
      assert.match(t.log(), /^ah: before\nupdate: ah is stopped: .* To end the wait: /);
      await pause(45_000 - (Date.now() - from));
      assert.deepEqual([lines(t.starts), existsSync(`${t.db}.migrating`), t.log().split('\n').length], [['next'], true, 3], 'no older ah yet, and it’s said once');
      t.writer.close();
      assert.equal(await ran, 0);
      assert.deepEqual([t.rec().phase, t.rec().waiting, lines(t.starts)], ['rolled_back', undefined, ['next', 'good']]);
      assert.equal(readFileSync(t.db, 'utf8'), 'as it was');
    } finally {
      t.stop();
    }
  });

  test('its copy is gone: no older ah runs on it until there is one', async () => {
    const t = await half();
    try {
      t.writer.close();
      rmSync(t.backup!);
      const before = readFileSync(t.db);
      const ran = runWatchdog(t.base, t.record);
      assert.match((await waits(t, /can't be put back yet: ENOENT/)).fix, /ah then puts back the copy it took itself/);
      await pause(5000);
      assert.deepEqual([readFileSync(t.db), lines(t.starts)], [before, ['next']]);
      writeFileSync(t.backup!, 'as it was');
      assert.equal(await ran, 0);
      assert.deepEqual([t.rec().phase, lines(t.starts), readFileSync(t.db, 'utf8')], ['rolled_back', ['next', 'good'], 'as it was']);
    } finally {
      t.stop();
    }
  });

  test('an ah started by hand meanwhile: its database is never put back under it', async () => {
    const t = await half();
    const ah = new DatabaseSync(join(t.base, 'server.lock'));
    try {
      const ran = runWatchdog(t.base, t.record);
      await waits(t, /writing in it|it open/);
      for (const until = Date.now() + 10_000; ; await pause(50)) {
        try {
          ah.exec('BEGIN EXCLUSIVE');
          break;
        } catch (err) {
          if (Date.now() > until) throw err;
        }
      }
      // It put the copy back itself, and is at work on it: the mark goes a moment later.
      t.writer.exec('ROLLBACK; CREATE TABLE Newer (id INTEGER)');
      const newer = readFileSync(t.db);
      await pause(6000);
      assert.deepEqual([readFileSync(t.db), lines(t.starts)], [newer, ['next']]);
      rmSync(`${t.db}.migrating`);
      assert.equal(await ran, 0);
      assert.deepEqual([readFileSync(t.db), t.rec().phase], [newer, 'rolled_back']);
    } finally {
      ah.close();
      t.writer.close();
      t.stop();
    }
  });
});
