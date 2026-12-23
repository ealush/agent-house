// Update from GitHub (server/update.ts), against real repositories: a bare "GitHub", a clone
// that publishes to it, and the host's checkout. Only a clean main moves, only forward, only
// to a main that serves what the client needs, and a failed build puts it back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyUpdate, checkUpdate, hostVersion, lastUpdate, missingFeatures, parseRequires, updateFailedAtStartup, updateInProgress, updateRecordFile, UpdateError } from '../server/update.ts';
import { readRecord, writeRecord, type UpdatePlan, type UpdateRecord } from '../server/updateWatchdog.ts';

const API = 28;

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
}

/** Commit a versions.json announcing `features` (and `api`) from `dir`, and push it to GitHub's main. */
function publish(dir: string, features: Record<string, number>, message: string, api = API): string {
  mkdirSync(join(dir, 'packages/protocol'), { recursive: true });
  writeFileSync(join(dir, 'packages/protocol/versions.json'), JSON.stringify({ api, features }, null, 2));
  git(dir, 'add', '-A');
  git(dir, 'commit', '--quiet', '--allow-empty', '-m', message);
  git(dir, 'push', '--quiet', 'origin', 'main');
  return git(dir, 'rev-parse', 'HEAD');
}

function world() {
  const base = mkdtempSync(join(tmpdir(), 'ah-update-'));
  const github = join(base, 'github.git');
  execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', github]);
  const dev = join(base, 'dev');
  execFileSync('git', ['clone', '--quiet', github, dev]);
  git(dev, 'checkout', '--quiet', '-b', 'main');
  const first = publish(dev, { capabilities: 1 }, 'first');
  const host = join(base, 'host');
  execFileSync('git', ['clone', '--quiet', github, host]);
  return { base, github, dev, host, first };
}

function recorder(fail?: (n: number) => boolean) {
  const runs: string[] = [];
  const build = async (repo: string) => {
    runs.push(git(repo, 'rev-parse', 'HEAD'));
    if (fail?.(runs.length)) throw Object.assign(new Error('Command failed: pnpm build'), { stderr: 'build-broke' });
  };
  return { runs, build };
}

test('the host says its commit, branch, whether it is clean, and the app releases it contains', async () => {
  const w = world();
  git(w.dev, 'tag', 'ios/v1.9');
  git(w.dev, 'tag', 'ios/v1.10');
  git(w.dev, 'tag', 'ios/v1.0');
  git(w.dev, 'push', '--quiet', 'origin', '--tags');
  const later = publish(w.dev, { capabilities: 1, notes: 1 }, 'later');
  git(w.dev, 'tag', 'ios/v2.0');
  git(w.dev, 'push', '--quiet', 'origin', '--tags');
  git(w.host, 'fetch', '--quiet', '--tags');
  const v = await hostVersion(w.host);
  assert.equal(v.commit, w.first);
  assert.equal(v.branch, 'main');
  assert.equal(v.subject, 'first');
  assert.equal(v.clean, true);
  assert.ok(!Number.isNaN(Date.parse(v.committedAt)));
  // ios/v2.0 is on a commit the host doesn't have yet.
  assert.deepEqual(v.appReleases, ['1.0', '1.9', '1.10']);
  git(w.host, 'merge', '--quiet', '--ff-only', later);
  assert.deepEqual((await hostVersion(w.host)).appReleases, ['1.0', '1.9', '1.10', '2.0']);
  writeFileSync(join(w.host, 'packages/protocol/versions.json'), '{}');
  assert.equal((await hostVersion(w.host)).clean, false);
});

test('a check fetches GitHub and says how far behind, and what the newest main lacks', async () => {
  const w = world();
  const second = publish(w.dev, { capabilities: 1, notes: 2 }, 'notes 2');
  const check = await checkUpdate(w.host, { notes: 2 }, API);
  assert.equal(check.current.commit, w.first);
  assert.equal(check.target.commit, second);
  assert.equal(check.target.subject, 'notes 2');
  assert.equal(check.behind, 1);
  assert.deepEqual(check.missing, []);
  assert.equal(check.blocked, undefined);
  // Moves nothing.
  assert.equal(git(w.host, 'rev-parse', 'HEAD'), w.first);

  const ahead = await checkUpdate(w.host, { notes: 3, spaces: 1 }, API);
  assert.deepEqual(ahead.missing, ['notes 3', 'spaces 1']);
});

test('an update fast-forwards to GitHub, builds what it moved to, and says so', async () => {
  const w = world();
  const second = publish(w.dev, { capabilities: 1, notes: 2 }, 'notes 2');
  const { runs, build } = recorder();
  const result = await applyUpdate(w.host, { notes: 2 }, API, build);
  assert.deepEqual(result, { updated: true, from: w.first, to: second });
  assert.equal(git(w.host, 'rev-parse', 'HEAD'), second);
  assert.deepEqual(runs, [second]);
});

test('an update to a named commit of main goes there, however far main has moved since', async () => {
  const w = world();
  const second = publish(w.dev, { capabilities: 1 }, 'second');
  const third = publish(w.dev, { capabilities: 1 }, 'third');
  const { runs, build } = recorder();
  const check = await checkUpdate(w.host, {}, API, { to: second });
  assert.equal(check.target.commit, second);
  assert.equal(check.behind, 1);
  assert.deepEqual(await applyUpdate(w.host, {}, API, build, undefined, { to: second }), { updated: true, from: w.first, to: second });
  assert.equal(git(w.host, 'rev-parse', 'HEAD'), second);
  assert.deepEqual(runs, [second]);
  // There already: nothing moves. The newest main is still one more away.
  assert.deepEqual(await applyUpdate(w.host, {}, API, build, undefined, { to: second, running: { commit: second, startedAt: '2026-12-21T12:00:00.000Z' } }), { updated: false, from: second, to: second });
  assert.equal((await checkUpdate(w.host, {}, API, { running: { commit: second, startedAt: '2026-12-21T12:00:00.000Z' } })).target.commit, third);
});

test('a named commit that main as this host fetches it lacks is refused, and nothing moves', async () => {
  const w = world();
  // Only in someone's clone: never pushed to GitHub.
  writeFileSync(join(w.dev, 'only-here.txt'), 'x');
  git(w.dev, 'add', 'only-here.txt');
  git(w.dev, 'commit', '--quiet', '-m', 'unpushed');
  const unpushed = git(w.dev, 'rev-parse', 'HEAD');
  // On a branch of GitHub's, not its main.
  git(w.dev, 'push', '--quiet', 'origin', `HEAD:refs/heads/side`);
  const { runs, build } = recorder();
  for (const to of [unpushed, 'a'.repeat(40), 'main', `${w.first.slice(0, 12)}`, '']) {
    await assert.rejects(applyUpdate(w.host, {}, API, build, undefined, { to }), (err: UpdateError) => err.status === 409 && err.code === 'not_on_main', to);
  }
  assert.equal(git(w.host, 'rev-parse', 'HEAD'), w.first);
  assert.deepEqual(runs, []);
});

test('a checkout already past the named commit on main is refused: an update never goes back', async () => {
  const w = world();
  const second = publish(w.dev, { capabilities: 1 }, 'second');
  git(w.host, 'pull', '--quiet', '--ff-only');
  const running = { commit: second, startedAt: '2026-12-21T12:00:00.000Z' };
  const { runs, build } = recorder();
  assert.equal((await checkUpdate(w.host, {}, API, { to: w.first, running })).blocked?.code, 'newer');
  await assert.rejects(applyUpdate(w.host, {}, API, build, undefined, { to: w.first, running }), (err: UpdateError) => err.code === 'newer' && /1 commit past/.test(err.message));
  assert.equal(git(w.host, 'rev-parse', 'HEAD'), second);
  assert.deepEqual(runs, []);
});

test('already on the newest main: nothing moves and nothing builds', async () => {
  const w = world();
  const { runs, build } = recorder();
  const result = await applyUpdate(w.host, { capabilities: 1 }, API, build);
  assert.deepEqual(result, { updated: false, from: w.first, to: w.first });
  assert.deepEqual(runs, []);
});

test('what runs, not the checkout, is what GitHub is compared with: a checkout moved by hand is built where it is', async () => {
  const w = world();
  const running = { commit: w.first, startedAt: '2026-12-02T12:44:00.000Z' };
  const second = publish(w.dev, { capabilities: 1, notes: 2 }, 'notes 2');
  git(w.host, 'pull', '--quiet', '--ff-only', 'origin', 'main');
  // As the checkout alone tells it: up to date. As the server runs: a commit behind, and stale.
  assert.equal((await checkUpdate(w.host, {}, API)).behind, 0);
  const check = await checkUpdate(w.host, {}, API, { running });
  assert.deepEqual([check.running, check.behind, check.rebuild?.code], [running, 1, 'checkout_moved']);
  const { runs, build } = recorder();
  const moves: Array<[string, string]> = [];
  const result = await applyUpdate(w.host, {}, API, build, async (from, to) => void moves.push([from, to]), { running });
  assert.deepEqual(result, { updated: true, from: w.first, to: second });
  assert.deepEqual(runs, [second], 'built where it is: nothing to fetch into it');
  assert.deepEqual(moves, [[w.first, second]], 'its migrations are counted from what ran');
  // A build of it that fails goes back to what ran, and builds that again.
  const third = publish(w.dev, { capabilities: 1, notes: 2 }, 'third');
  git(w.host, 'pull', '--quiet', '--ff-only', 'origin', 'main');
  const failing = recorder((n) => n === 1);
  await assert.rejects(applyUpdate(w.host, {}, API, failing.build, undefined, { running: { ...running, commit: second } }), /pnpm build/);
  assert.equal(git(w.host, 'rev-parse', 'HEAD'), second);
  assert.deepEqual(failing.runs, [third, second]);
});

test('a running commit the checkout doesn\'t hold, or none, is the checkout: as before', async () => {
  const w = world();
  for (const running of [undefined, null, { commit: '0'.repeat(40), startedAt: '2026-12-02T12:44:00.000Z' }]) {
    const check = await checkUpdate(w.host, {}, API, { running });
    assert.equal(check.running.commit, w.first);
    assert.equal(check.behind, 0);
    assert.equal(check.rebuild, undefined);
  }
});

test('a page older than the checkout\'s last move is built again; one built since is not', async () => {
  const w = world();
  const dist = join(w.base, 'dist');
  mkdirSync(dist);
  writeFileSync(join(dist, 'index.html'), '<!doctype html>');
  const running = { commit: w.first, startedAt: '2026-12-02T12:44:00.000Z' };
  assert.equal((await checkUpdate(w.host, {}, API, { running, dist })).rebuild, undefined, 'built after the clone');
  const old = new Date(Date.now() - 3600_000);
  utimesSync(join(dist, 'index.html'), old, old);
  assert.equal((await checkUpdate(w.host, {}, API, { running, dist })).rebuild?.code, 'build_older');
  const { runs, build } = recorder();
  assert.deepEqual(await applyUpdate(w.host, {}, API, build, undefined, { running, dist }), { updated: true, from: w.first, to: w.first });
  assert.deepEqual(runs, [w.first]);
  assert.equal((await checkUpdate(w.host, {}, API, { running, dist: join(w.base, 'none') })).rebuild, undefined, 'no page to compare: nothing to say');
});

test('a main that would not serve the app is refused, and the checkout stays', async () => {
  const w = world();
  publish(w.dev, { capabilities: 1 }, 'still no notes');
  const { runs, build } = recorder();
  await assert.rejects(applyUpdate(w.host, { notes: 1 }, API, build), (err: UpdateError) => err.status === 409 && err.code === 'no_matching_server' && /notes 1/.test(err.message));
  assert.equal(git(w.host, 'rev-parse', 'HEAD'), w.first);
  assert.deepEqual(runs, []);
});

test('a main whose API differs from what installed apps accept is refused', async () => {
  const w = world();
  publish(w.dev, { capabilities: 1 }, 'api 29', 29);
  const { build } = recorder();
  await assert.rejects(applyUpdate(w.host, {}, API, build), (err: UpdateError) => err.code === 'no_matching_server' && /api 28/.test(err.message));
  assert.equal(git(w.host, 'rev-parse', 'HEAD'), w.first);
});

test('local changes, another branch, or commits GitHub lacks are the owner’s: refused, nothing moves', async () => {
  const w = world();
  publish(w.dev, { capabilities: 1, notes: 1 }, 'second');
  const { runs, build } = recorder();

  writeFileSync(join(w.host, 'packages/protocol/versions.json'), '{"edited": true}');
  await assert.rejects(applyUpdate(w.host, {}, API, build), (err: UpdateError) => err.code === 'local_changes');
  git(w.host, 'checkout', '--quiet', '--', '.');

  git(w.host, 'checkout', '--quiet', '-b', 'mine');
  await assert.rejects(applyUpdate(w.host, {}, API, build), (err: UpdateError) => err.code === 'not_main' && /branch mine/.test(err.message));
  git(w.host, 'checkout', '--quiet', 'main');

  writeFileSync(join(w.host, 'local.txt'), 'mine');
  git(w.host, 'add', 'local.txt');
  git(w.host, 'commit', '--quiet', '-m', 'local only');
  const local = git(w.host, 'rev-parse', 'HEAD');
  await assert.rejects(applyUpdate(w.host, {}, API, build), (err: UpdateError) => err.code === 'diverged' && /1 commit /.test(err.message));
  assert.equal(git(w.host, 'rev-parse', 'HEAD'), local);
  assert.deepEqual(runs, []);
});

test('a failed build puts the checkout back and builds what it ran before', async () => {
  const w = world();
  publish(w.dev, { capabilities: 1, notes: 1 }, 'broken build');
  const { runs, build } = recorder((n) => n === 1);
  await assert.rejects(applyUpdate(w.host, {}, API, build), /pnpm build/);
  assert.equal(git(w.host, 'rev-parse', 'HEAD'), w.first);
  assert.equal(git(w.host, 'status', '--porcelain'), '');
  assert.equal(runs.length, 2);
  assert.equal(runs[1], w.first);
});

test('GitHub out of reach is said as such', async () => {
  const w = world();
  git(w.host, 'remote', 'set-url', 'origin', join(w.base, 'gone.git'));
  await assert.rejects(checkUpdate(w.host, {}, API), (err: UpdateError) => err.status === 502 && err.code === 'fetch_failed');
});

test('requires is feature names to whole versions; missing features are listed by name', () => {
  assert.deepEqual(parseRequires(undefined), {});
  assert.deepEqual(parseRequires({ notes: 2, spaces: 3 }), { notes: 2, spaces: 3 });
  for (const bad of [[], 'notes', { notes: 0 }, { notes: 1.5 }, { 'no-dash': 1 }, { notes: '2' }]) {
    assert.throws(() => parseRequires(bad), (err: UpdateError) => err.status === 400, JSON.stringify(bad));
  }
  assert.deepEqual(missingFeatures({ notes: 2, spaces: 1, jobs: 1 }, { features: { notes: 1, jobs: 2 } }), ['notes 2', 'spaces 1']);
  assert.deepEqual(missingFeatures({ notes: 1 }, {}), ['notes 1']);
});

/** An update's record as handOver writes it, watched by `watchdog` (a pid). */
function recordIn(phase: UpdateRecord['phase'], watchdog?: number): string {
  const dir = mkdtempSync(join(tmpdir(), 'ah-update-record-'));
  const plan = { from: 'a'.repeat(40), to: 'b'.repeat(40) } as UpdatePlan;
  writeRecord(updateRecordFile(dir), { phase, from: plan.from, to: plan.to, startedAt: 1, at: 1, watchdog, plan });
  return dir;
}

test('a server that fails at startup says so only to an update still restarting', () => {
  const restarting = recordIn('restarting', process.pid);
  updateFailedAtStartup(restarting, 'prisma migrate deploy failed: P3018');
  assert.equal(readRecord(updateRecordFile(restarting))!.phase, 'failed');
  assert.equal(readRecord(updateRecordFile(restarting))!.reason, 'prisma migrate deploy failed: P3018');
  // One that already ended (the rolled-back server failing too) keeps its word.
  const done = recordIn('rolled_back');
  updateFailedAtStartup(done, 'later');
  assert.equal(readRecord(updateRecordFile(done))!.phase, 'rolled_back');
  // No update at all: nothing is written.
  const none = mkdtempSync(join(tmpdir(), 'ah-update-record-'));
  updateFailedAtStartup(none, 'x');
  assert.equal(lastUpdate(none), null);
});

test('an update whose watchdog says it went well and exits while it is read went well, never interrupted', () => {
  const dir = recordIn('restarting', process.pid);
  const file = updateRecordFile(dir);
  // Between the record's read and the look at its process, the watchdog ends as it does: its word, then gone.
  const last = lastUpdate(dir, () => {
    writeRecord(file, { ...readRecord(file)!, phase: 'updated', watchdog: undefined });
    return false;
  });
  assert.equal(last!.phase, 'updated');
});

test('the last update reads as in progress only while its watchdog runs', () => {
  const watching = recordIn('restarting', process.pid);
  assert.equal(lastUpdate(watching)!.phase, 'restarting');
  assert.equal(updateInProgress(watching), true);
  // A watchdog that's gone before saying how it went (the machine restarted): interrupted, and
  // the next update may go.
  const gone = recordIn('restarting', 2 ** 22 + 12345);
  assert.equal(lastUpdate(gone)!.phase, 'interrupted');
  assert.equal(updateInProgress(gone), false);
  const ended = recordIn('updated');
  assert.equal(lastUpdate(ended)!.phase, 'updated');
  assert.equal(updateInProgress(ended), false);
  assert.deepEqual(Object.keys(lastUpdate(ended)!).sort(), ['at', 'from', 'log', 'phase', 'reason', 'startedAt', 'to'], 'the plan (paths, commands) stays on the host');
});
