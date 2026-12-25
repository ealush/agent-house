// Settings → System → Update the host, through the routes: GET /api/system/version and
// POST /api/system/update move a disposable clone (AH_UPDATE_REPO) of a disposable "GitHub",
// build through AH_UPDATE_BUILD_CMD and restart through AH_RESTART_CMD, as system.test.ts
// stubs the rebuild's. The checkout running these tests is never touched. The restart is the
// update's watchdog's (server/updateWatchdog.ts): this host keeps answering, so an update is
// kept unless the stubbed restart says the new server failed, as a failed migration does.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asOwner, startAh, cleanup, http, signIn, until, type Ah } from './helpers.ts';

let ah: Ah;
let base: string;
let dev: string;
let host: string;
let first: string;
let restarted: string;
let builds: string;
let failFlag: string;
let failStart: string;
let stopped: string;
let started: string;
let dist: string;

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
}

function publish(features: Record<string, number>, message: string, files: Record<string, string> = {}): string {
  mkdirSync(join(dev, 'packages/protocol'), { recursive: true });
  writeFileSync(join(dev, 'packages/protocol/versions.json'), JSON.stringify({ api: 28, features }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dev, path)), { recursive: true });
    writeFileSync(join(dev, path), text);
  }
  git(dev, 'add', '-A');
  git(dev, 'commit', '--quiet', '--allow-empty', '-m', message);
  git(dev, 'push', '--quiet', 'origin', 'main');
  return git(dev, 'rev-parse', 'HEAD');
}

before(async () => {
  base = mkdtempSync(join(tmpdir(), 'ah-system-update-'));
  const github = join(base, 'github.git');
  execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', github]);
  dev = join(base, 'dev');
  execFileSync('git', ['clone', '--quiet', github, dev]);
  git(dev, 'checkout', '--quiet', '-b', 'main');
  first = publish({ capabilities: 1 }, 'first');
  git(dev, 'tag', 'ios/v1.0');
  git(dev, 'push', '--quiet', 'origin', '--tags');
  host = join(base, 'host');
  execFileSync('git', ['clone', '--quiet', github, host]);
  restarted = join(base, 'restarted');
  builds = join(base, 'builds');
  failFlag = join(base, 'fail');
  failStart = join(base, 'fail-start');
  stopped = join(base, 'stopped');
  started = join(base, 'started');
  // The new server's word that its migrations failed, as main.ts writes it (updateFailedAtStartup).
  const sayFailed = join(base, 'say-failed.mjs');
  writeFileSync(
    sayFailed,
    `import { readFileSync, writeFileSync } from 'node:fs';
const file = process.env.XDG_STATE_HOME + '/ah/update.json';
writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), phase: 'failed', reason: 'prisma migrate deploy failed: P3018' }));
`,
  );
  process.env.AH_UPDATE_REPO = host;
  process.env.AH_RESTART_CMD = `touch ${restarted}; if [ -f ${failStart} ]; then node ${sayFailed}; fi`;
  process.env.AH_STOP_CMD = `touch ${stopped}`;
  process.env.AH_START_CMD = `touch ${started}`;
  process.env.AH_UPDATE_LOG_CMD = 'echo the end of the log';
  process.env.AH_UPDATE_SETTLE_MS = '300';
  process.env.AH_UPDATE_DEADLINE_MS = '5000';
  // The page the host serves, as the build leaves it: written by each build that passes.
  dist = join(base, 'dist');
  mkdirSync(dist);
  writeFileSync(join(dist, 'index.html'), '<!doctype html>');
  process.env.AH_DIST = dist;
  process.env.AH_UPDATE_BUILD_CMD = `git rev-parse HEAD >> ${builds}; if [ -f ${failFlag} ]; then echo build-broke >&2; exit 1; fi; touch ${dist}/index.html`;
  ah = await startAh();
});
after(async () => {
  delete process.env.AH_UPDATE_REPO;
  for (const name of ['AH_DIST', 'AH_RESTART_CMD', 'AH_UPDATE_BUILD_CMD', 'AH_STOP_CMD', 'AH_START_CMD', 'AH_UPDATE_LOG_CMD', 'AH_UPDATE_SETTLE_MS', 'AH_UPDATE_DEADLINE_MS']) delete process.env[name];
  await cleanup(ah);
  rmSync(base, { recursive: true, force: true });
});

const CLI = fileURLToPath(new URL('../bin/ah.js', import.meta.url));

/** `ah …` as the host's owner runs it: its local token, its port. */
function ahCli(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) =>
    execFile(process.execPath, [CLI, ...args], { env: { ...ah.env, AH_PORT: String(ah.port) }, timeout: 60_000 }, (e, out, err) =>
      resolve({ code: e ? ((e as { code?: number }).code ?? 1) : 0, out, err }),
    ),
  );
}

const built = () => (existsSync(builds) ? readFileSync(builds, 'utf8').trim().split('\n') : []);
const stateDir = () => join(ah.dir, 'state', 'ah');

async function lastUpdate(phase: string) {
  const cookie = await signIn(ah);
  let last: { phase: string; from: string; to: string; reason: string | null; log: string | null } | null = null;
  await until(async () => {
    last = (await http(ah, 'GET', '/api/system/version', { cookie })).json().lastUpdate;
    return last?.phase === phase;
  }, 20_000, `lastUpdate ${phase}`);
  return last!;
}

test('anonymous callers are refused: no version, nothing fetched, nothing moves', async () => {
  assert.equal((await http(ah, 'GET', '/api/system/version')).status, 401);
  const res = await http(ah, 'POST', '/api/system/update', { body: {} });
  assert.equal(res.status, 401);
  assert.equal(git(host, 'rev-parse', 'HEAD'), first);
});

test('the host announces serverUpdate', async () => {
  const hello = await http(ah, 'GET', '/api/hello');
  assert.equal(hello.json().features.serverUpdate, 2);
});

test('the version is the checkout’s commit, branch and app releases', async () => {
  const cookie = await signIn(ah);
  const res = await http(ah, 'GET', '/api/system/version', { cookie });
  assert.equal(res.status, 200);
  const v = res.json();
  assert.equal(v.api, 28);
  assert.equal(v.commit, first);
  assert.equal(v.branch, 'main');
  assert.equal(v.subject, 'first');
  assert.equal(v.clean, true);
  assert.deepEqual(v.appReleases, ['1.0']);
  assert.equal(v.lastUpdate, null, 'no update yet');
});

test('a check says what GitHub has and what it lacks, and moves nothing', async () => {
  const second = publish({ capabilities: 1, notes: 2 }, 'notes 2', { 'apps/server/prisma/migrations/29990101000000_notes/migration.sql': 'CREATE TABLE "Next" ("id" INTEGER);' });
  const cookie = await signIn(ah);
  const res = await http(ah, 'POST', '/api/system/update', { body: { check: true, requires: { notes: 2, spaces: 1 } }, cookie });
  assert.equal(res.status, 200);
  const check = res.json();
  assert.equal(check.target.commit, second);
  assert.equal(check.behind, 1);
  assert.deepEqual(check.missing, ['spaces 1']);
  assert.equal(git(host, 'rev-parse', 'HEAD'), first);
  assert.deepEqual(built(), []);
});

test('requires that are not whole versions are refused', async () => {
  const cookie = await signIn(ah);
  const res = await http(ah, 'POST', '/api/system/update', { body: { requires: { notes: 'two' } }, cookie });
  assert.equal(res.status, 400);
});

test('an update GitHub can’t serve is refused with no_matching_server, and nothing restarts', async () => {
  const cookie = await signIn(ah);
  const res = await http(ah, 'POST', '/api/system/update', { body: { requires: { spaces: 1 } }, cookie });
  assert.equal(res.status, 409);
  assert.equal(res.json().code, 'no_matching_server');
  assert.match(res.json().error, /spaces 1/);
  assert.equal(git(host, 'rev-parse', 'HEAD'), first);
  assert.ok(!existsSync(restarted));
});

test('a failed build answers with its log, and the checkout goes back to what runs', async () => {
  writeFileSync(failFlag, '1');
  try {
    const cookie = await signIn(ah);
    const res = await http(ah, 'POST', '/api/system/update', { body: { requires: { notes: 2 } }, cookie });
    assert.equal(res.status, 500);
    assert.equal(res.json().code, 'build_failed');
    assert.match(res.json().error, /build-broke/);
    assert.equal(git(host, 'rev-parse', 'HEAD'), first);
    // The new commit, then the old one again.
    assert.deepEqual(built().slice(-2), [git(dev, 'rev-parse', 'HEAD'), first]);
    assert.ok(!existsSync(restarted));
    assert.equal((await http(ah, 'GET', '/api/state', { cookie })).status, 200);
  } finally {
    unlinkSync(failFlag);
  }
});

test('an update moves to GitHub’s main, builds it, answers, then restarts', async () => {
  const target = git(dev, 'rev-parse', 'HEAD');
  const cookie = await signIn(ah);
  const res = await http(ah, 'POST', '/api/system/update', { body: { requires: { notes: 2 } }, cookie });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json(), { ok: true, updated: true, from: first, to: target, restarting: true });
  assert.equal(git(host, 'rev-parse', 'HEAD'), target);
  assert.equal(built().at(-1), target);
  await until(() => existsSync(restarted), 8000, 'restart command');
  // The watchdog restarted ah and saw it answer: the update is kept.
  const last = await lastUpdate('updated');
  assert.equal(last.from, first);
  assert.equal(last.to, target);
  assert.ok(!existsSync(stopped), 'nothing stopped');
  // The update brought migrations: the database was copied before the checkout moved.
  const copies = readdirSync(join(stateDir(), 'backups', 'update'));
  assert.deepEqual(copies, [`ah-before-${first.slice(0, 12)}.db`]);
  // What the restart does, which the stubbed one can't: a server that loaded the update.
  ah = await ah.restart();
});

test('already up to date: nothing builds and nothing restarts', async () => {
  unlinkSync(restarted);
  const before = built().length;
  const cookie = await signIn(ah);
  const res = await http(ah, 'POST', '/api/system/update', { body: { requires: { notes: 2 } }, cookie });
  assert.equal(res.status, 200);
  assert.equal(res.json().updated, false);
  assert.equal(res.json().restarting, false);
  assert.equal(built().length, before);
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(!existsSync(restarted));
});

test('an update whose server fails at startup is rolled back: the commit that ran, built again, started', async () => {
  const running = git(host, 'rev-parse', 'HEAD');
  const third = publish({ capabilities: 1, notes: 2 }, 'third');
  writeFileSync(failStart, '1');
  try {
    const cookie = await signIn(ah);
    const res = await http(ah, 'POST', '/api/system/update', { body: { requires: { notes: 2 } }, cookie });
    assert.equal(res.status, 200);
    assert.equal(res.json().to, third);
    const last = await lastUpdate('rolled_back');
    assert.match(last.reason!, /P3018/);
    assert.match(last.log!, /the end of the log/);
    assert.equal(git(host, 'rev-parse', 'HEAD'), running, 'the checkout is back');
    assert.deepEqual(built().slice(-2), [third, running], 'the update built, then the commit that ran');
    assert.ok(existsSync(stopped) && existsSync(started), 'ah stopped, then started on it');
    const v = (await http(ah, 'GET', '/api/system/version', { cookie })).json();
    assert.equal(v.commit, running);
    assert.equal(v.clean, true, 'ready for the next update');
    assert.deepEqual(readdirSync(join(stateDir(), 'backups', 'update')), [`ah-before-${first.slice(0, 12)}.db`], 'no migrations: no new copy');
  } finally {
    unlinkSync(failStart);
  }
});

test('ah update --check says how far GitHub is ahead, and moves nothing', async () => {
  const running = git(host, 'rev-parse', 'HEAD');
  const r = await ahCli('update', '--check');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, new RegExp(`^${running.slice(0, 8)} on main: `));
  assert.match(r.out, /GitHub's main is 1 commit ahead: [0-9a-f]{8} third/);
  assert.equal(git(host, 'rev-parse', 'HEAD'), running);
});

test('ah update that doesn’t start fails with why, and the host runs what it ran', async () => {
  const running = git(host, 'rev-parse', 'HEAD');
  writeFileSync(failStart, '1');
  try {
    const r = await ahCli('update');
    assert.equal(r.code, 1);
    assert.match(r.out, /Updating [0-9a-f]{8} → [0-9a-f]{8} \(1 commit\): installing and building…\nBuilt\. Restarting into it, and waiting for the new server to start…/);
    assert.match(r.err, /didn't start, so ah went back to [0-9a-f]{8}, which runs again\.\nWhy: the new server: prisma migrate deploy failed: P3018/);
    assert.match(r.err, /the end of the log/);
    assert.equal(git(host, 'rev-parse', 'HEAD'), running);
  } finally {
    unlinkSync(failStart);
  }
});

test('ah update that starts says so', async () => {
  const target = git(dev, 'rev-parse', 'HEAD');
  const r = await ahCli('update');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, new RegExp(`Updated to ${target.slice(0, 8)}; it's running\\.`));
  assert.equal(git(host, 'rev-parse', 'HEAD'), target);
  ah = await ah.restart();
  const again = await ahCli('update');
  assert.match(again.out, /Up to date with GitHub\./);
});

// 2026-12-02: sessions fast-forwarded the host's checkout by hand (git pull) without building
// or restarting, and the host ran 12:44's code with a 03:15 page while `ah update` said "Up to
// date with GitHub.": it compared GitHub with the checkout, not with what the server loaded.
test('a checkout moved on by hand, unbuilt and not restarted: the check says so, and an update builds it and restarts into it', async () => {
  const running = git(host, 'rev-parse', 'HEAD');
  const fourth = publish({ capabilities: 1, notes: 2 }, 'fourth');
  git(host, 'pull', '--quiet', '--ff-only', 'origin', 'main');
  assert.equal(git(host, 'rev-parse', 'HEAD'), fourth);
  const before = built().length;
  const cookie = await signIn(ah);
  const v = (await http(ah, 'GET', '/api/system/version', { cookie })).json();
  assert.equal(v.commit, fourth, 'the checkout');
  assert.equal(v.running.commit, running, 'what the server loaded');
  const check = (await http(ah, 'POST', '/api/system/update', { body: { check: true }, cookie })).json();
  assert.equal(check.running.commit, running);
  assert.equal(check.behind, 1, 'what runs is a commit behind GitHub');
  assert.equal(check.rebuild?.code, 'checkout_moved');
  const r = await ahCli('update', '--check');
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.out, /Up to date with GitHub/);
  assert.match(r.out, new RegExp(`runs ${running.slice(0, 8)}`));
  assert.deepEqual(built().slice(before), [], 'a check builds nothing');
  const u = await ahCli('update');
  assert.equal(u.code, 0, u.err);
  assert.match(u.out, new RegExp(`Updated to ${fourth.slice(0, 8)}; it's running\\.`));
  assert.deepEqual(built().slice(before), [fourth]);
  const last = await lastUpdate('updated');
  assert.equal(last.from, running, 'from what ran: what a rollback goes back to');
  assert.equal(last.to, fourth);
  ah = await ah.restart();
  assert.match((await ahCli('update')).out, /Up to date with GitHub\./);
});

test('a page built before the checkout last moved is built again, and the host restarts into it', async () => {
  const head = git(host, 'rev-parse', 'HEAD');
  // The page as it was before the checkout moved: older than its last move (its reflog).
  const { utimesSync } = await import('node:fs');
  const old = new Date(Date.now() - 3600_000);
  utimesSync(join(dist, 'index.html'), old, old);
  const cookie = await signIn(ah);
  const check = (await http(ah, 'POST', '/api/system/update', { body: { check: true }, cookie })).json();
  assert.equal(check.behind, 0);
  assert.equal(check.rebuild?.code, 'build_older');
  const before = built().length;
  const u = await ahCli('update');
  assert.equal(u.code, 0, u.err);
  assert.deepEqual(built().slice(before), [head], 'the checkout as it is, built');
  const last = await lastUpdate('updated');
  assert.deepEqual([last.from, last.to], [head, head]);
  ah = await ah.restart();
  assert.match((await ahCli('update')).out, /Up to date with GitHub\./);
});

test('the update is audited', async () => {
  const overview = await http(ah, 'GET', '/api/auth/overview', { ...(await asOwner(ah)) });
  assert.ok(overview.json().audit.some((a: { event: string }) => a.event === 'system.update'));
});
