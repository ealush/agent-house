import '../test/scratch.ts';
// The update's watchdog against a stand-in ah: a small server the restart and start commands
// launch from a disposable checkout, which answers /api/hello unless that checkout's commit
// is "broken". The watchdog runs as the server runs it: a copy of its text, in its own process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
