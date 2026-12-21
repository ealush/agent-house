// Settings → Version for the whole House (#763, server/houseUpdate.ts): two real hosts, each
// with its own clone of a disposable "GitHub" (AH_UPDATE_REPO), builds stubbed (AH_UPDATE_BUILD_CMD)
// and restarts stubbed (AH_RESTART_CMD touches a file; the test restarts that server on its port,
// as systemd would). The hub updates first; once its watchdog says it's back, the far host is
// asked for the hub's very commit, updates itself, and says so as it reconnects. A restart that
// fails (simulated: its command exits 1) is undone by that host's own watchdog, and the hub's
// Version says why. The checkout running these tests is never touched.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { http, until } from './helpers.ts';
import { ahAs, ahCli, startHouse, type House } from './hosts-bed.ts';

let house: House;
let base: string;
let dev: string;
const repo = { hub: '', far: '' };
const flag = (name: string) => join(base, name);

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
}

function publish(message: string): string {
  git(dev, 'commit', '--quiet', '--allow-empty', '-m', message);
  git(dev, 'push', '--quiet', 'origin', 'main');
  return git(dev, 'rev-parse', 'HEAD');
}

/** One machine's unit, as far as an update goes: its clone, its build, its restart. */
function unit(side: 'hub' | 'far'): Record<string, string> {
  const dist = join(base, `dist-${side}`);
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, 'index.html'), '<!doctype html>');
  return {
    AH_UPDATE_REPO: repo[side],
    AH_DIST: dist,
    AH_UPDATE_BUILD_CMD: `git rev-parse HEAD >> ${flag(`built-${side}`)}; touch ${dist}/index.html`,
    // A restart that fails, when the test says so: the watchdog undoes the update.
    AH_RESTART_CMD: `touch ${flag(`restarted-${side}`)}; test ! -e ${flag(`fail-${side}`)}`,
    AH_STOP_CMD: 'true',
    AH_START_CMD: `touch ${flag(`started-${side}`)}`,
    AH_UPDATE_LOG_CMD: `echo the end of ${side}'s log`,
    // The far host settles longer: it's back, and reconnected, before its watchdog says how it went.
    AH_UPDATE_SETTLE_MS: side === 'far' ? '3000' : '500',
    AH_UPDATE_DEADLINE_MS: '15000',
  };
}

before(async () => {
  base = mkdtempSync(join(tmpdir(), 'ah-house-update-'));
  const github = join(base, 'github.git');
  execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', github]);
  dev = join(base, 'dev');
  execFileSync('git', ['clone', '--quiet', github, dev]);
  git(dev, 'checkout', '--quiet', '-b', 'main');
  mkdirSync(join(dev, 'packages/protocol'), { recursive: true });
  writeFileSync(join(dev, 'packages/protocol/versions.json'), JSON.stringify({ api: 28, features: {} }));
  git(dev, 'add', '-A');
  publish('first');
  for (const side of ['hub', 'far'] as const) {
    repo[side] = join(base, side);
    execFileSync('git', ['clone', '--quiet', github, repo[side]]);
  }
  house = await startHouse({ env: { hub: unit('hub'), far: unit('far') } });
});

after(async () => {
  await house?.close();
  rmSync(base, { recursive: true, force: true });
});

const version = async () => (await http(house.hub, 'GET', '/api/system/version')).json();
const far = async () => (await version()).hosts.find((h: { id: string }) => h.id === house.farId);

/** A restart its watchdog started: the server comes back where it listened, on what its checkout holds now. */
async function restarted(side: 'hub' | 'far') {
  await until(async () => existsSync(flag(`restarted-${side}`)), 20_000, `${side}'s restart`);
  unlinkSync(flag(`restarted-${side}`));
  return side === 'hub' ? house.restartHub({ samePort: true }) : house.restartFar({ samePort: true });
}

test('Version on the hub lists the joined host and the commit it runs', async () => {
  const v = await version();
  assert.equal((await http(house.hub, 'GET', '/api/hello')).json().features.houseUpdate, 1);
  assert.deepEqual(v.hosts.map((h: { name: string; online: boolean; commit: string; updates: boolean }) => [h.name, h.online, h.commit, h.updates]), [['far', true, git(repo.far, 'rev-parse', 'HEAD'), true]]);
  assert.equal(v.house, null);
});

test("a session can't update the House", async () => {
  const first = git(repo.hub, 'rev-parse', 'HEAD');
  publish('second');
  const { uid } = (await http(house.hub, 'POST', '/api/windows', { body: { preset: 'shell', cwd: house.project, worktree: false } })).json();
  const r = await ahAs(house.hub, uid, ['update']);
  assert.equal(r.ok, false, r.out);
  assert.match(r.err, /A session can't update the House/);
  assert.deepEqual([git(repo.hub, 'rev-parse', 'HEAD'), git(repo.far, 'rev-parse', 'HEAD')], [first, first], 'nothing moved');
  assert.ok(!existsSync(flag('built-hub')), 'nothing built');
});

test('one update: the hub first, then the far host to the very commit it moved to, though main moved on', async () => {
  const second = git(dev, 'rev-parse', 'HEAD');
  const r = await http(house.hub, 'POST', '/api/system/update', { body: { house: true } });
  assert.equal(r.status, 200, r.body);
  assert.deepEqual([r.json().to, r.json().restarting], [second, true]);
  // Main moves while the hub restarts: the far host still goes to the hub's commit.
  const third = publish('third');
  const v = await version();
  assert.deepEqual([v.house.to, v.house.hub, (await far()).update.phase], [second, 'updating', 'waiting']);
  assert.ok(!existsSync(flag('built-far')), 'no host is asked before the hub is back');

  await restarted('hub');
  await until(async () => (await far())?.update?.phase === 'updating', 20_000, 'the far host asked, and restarting');
  assert.equal(git(repo.far, 'rev-parse', 'HEAD'), second);
  await restarted('far');
  const done = await until(async () => ((await far())?.update?.phase === 'updated' ? await version() : null), 20_000, 'the far host back on the update');
  assert.equal(done.running.commit, second);
  assert.equal(done.lastUpdate.phase, 'updated');
  assert.equal(done.house.hub, 'updated');
  assert.equal(done.hosts[0].commit, second);
  assert.notEqual(second, third);
  // Its own watchdog says so too.
  await until(async () => (await http(house.far, 'GET', '/api/system/version')).json().lastUpdate?.phase === 'updated', 20_000, "the far host's watchdog");
});

test("a host whose new server doesn't start goes back by itself, and the hub's Version says why", async () => {
  const before = git(repo.far, 'rev-parse', 'HEAD');
  const next = publish('fourth');
  writeFileSync(flag('fail-far'), '');
  try {
    assert.equal((await http(house.hub, 'POST', '/api/system/update', { body: { house: true } })).status, 200);
    await restarted('hub');
    // Its restart fails: its watchdog moves it back, builds that, and starts it, as its unit
    // would. It's back and reconnected while that watchdog still waits to see it keep answering.
    await until(async () => existsSync(flag('started-far')), 30_000, "the far host's rollback starting it again");
    assert.equal(git(repo.far, 'rev-parse', 'HEAD'), before);
    unlinkSync(flag('restarted-far'));
    await house.restartFar({ samePort: true });
    assert.equal((await far()).update.phase, 'updating', 'its watchdog still decides');
    const row = await until(async () => ((await far())?.update?.phase === 'rolled_back' ? await far() : null), 20_000, 'the hub hears it went back');
    assert.equal((await http(house.far, 'GET', '/api/system/version')).json().lastUpdate.phase, 'rolled_back');
    assert.equal(row.commit, before);
    assert.match(row.update.reason, /restarting failed/);
    const v = await version();
    assert.deepEqual([v.running.commit, v.house.to], [next, next], 'the hub keeps its own update');
  } finally {
    rmSync(flag('fail-far'), { force: true });
  }
});

test('a host whose config refuses its hub says so on its row, and nothing moves there', async () => {
  const before = git(repo.far, 'rev-parse', 'HEAD');
  await house.restartFar({ samePort: true, config: { updatesFromHub: false } });
  await until(async () => (await far())?.online && (await far()).updates === false, 20_000, 'the far host back, refusing');
  // The hub already runs main's newest: only the far host has anywhere to go.
  const r = await ahCli(house.hub, ['update']);
  assert.match(r.out + r.err, /far: refused: This host's own config keeps its hub from updating it/);
  const row = await far();
  assert.deepEqual([row.update.phase, row.update.code, row.commit], ['refused', 'updates_refused', before]);
  assert.equal(git(repo.far, 'rev-parse', 'HEAD'), before);
});
