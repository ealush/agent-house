import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  bumpPatch, classifyVersion, compareVersions, decide, decodeKeyP8, eligibleBuild, selectMainBuild,
} from './app-store-release.mjs';

const version = (versionString, state) => ({
  id: `v-${versionString}`,
  attributes: { versionString, appVersionState: state },
});

test('bumpPatch always raises the patch', () => {
  assert.equal(bumpPatch('1.1.5'), '1.1.6');
  assert.equal(bumpPatch('1.2'), '1.2.1');
  assert.equal(bumpPatch('2.0.9'), '2.0.10');
});

test('compareVersions orders by major, minor, patch', () => {
  assert.ok(compareVersions('1.1.6', '1.1.5') > 0);
  assert.ok(compareVersions('1.2.0', '1.1.9') > 0);
  assert.equal(compareVersions('1.1.5', '1.1.5'), 0);
});

test('a draft is never a submission', () => {
  assert.equal(classifyVersion(version('1.1.6', 'READY_FOR_REVIEW')), 'draft');
  assert.equal(classifyVersion(version('1.1.6', 'PREPARE_FOR_SUBMISSION')), 'draft');
  assert.equal(classifyVersion(version('1.1.6', 'WAITING_FOR_REVIEW')), 'submitted');
  assert.equal(classifyVersion(version('1.1.6', 'IN_REVIEW')), 'submitted');
  assert.equal(classifyVersion(version('1.1.5', 'READY_FOR_DISTRIBUTION')), 'live');
  assert.equal(classifyVersion(version('1.1.5', 'REJECTED')), 'blocked');
  // Legacy field still works when appVersionState is absent.
  assert.equal(classifyVersion({ attributes: { versionString: '1.1.5', appStoreState: 'READY_FOR_SALE' } }), 'live');
});

test('decide bumps only after a confirmed submission or release', () => {
  const base = { repoVersion: '1.1.6', lastSubmittedAt: null, now: 0, intervalDays: 3, force: false };
  assert.equal(decide({ ...base, versions: [version('1.1.6', 'WAITING_FOR_REVIEW')] }).action, 'bump');
  assert.equal(decide({ ...base, versions: [version('1.1.6', 'READY_FOR_DISTRIBUTION')] }).action, 'bump');
  const resumed = decide({ ...base, versions: [version('1.1.6', 'READY_FOR_REVIEW')] });
  assert.equal(resumed.action, 'submit');
  assert.equal(resumed.resume, true);
});

test('decide waits while another version is submitted, stops on rejection or a foreign draft', () => {
  const base = { repoVersion: '1.1.7', lastSubmittedAt: 0, now: 10 * 86400000, intervalDays: 3, force: true };
  assert.equal(decide({ ...base, versions: [version('1.1.6', 'IN_REVIEW')] }).action, 'skip');
  assert.equal(decide({ ...base, versions: [version('1.1.6', 'REJECTED')] }).action, 'stop');
  assert.equal(decide({ ...base, versions: [version('1.1.6', 'READY_FOR_REVIEW')] }).action, 'stop');
});

test('decide enforces the three day interval unless forced', () => {
  const base = {
    repoVersion: '1.1.7', versions: [version('1.1.6', 'READY_FOR_DISTRIBUTION')],
    lastSubmittedAt: 0, now: 2 * 86400000, intervalDays: 3,
  };
  assert.equal(decide({ ...base, force: false }).action, 'skip');
  assert.equal(decide({ ...base, force: true }).action, 'submit');
  assert.equal(decide({ ...base, force: false, now: 3 * 86400000 }).action, 'submit');
});

test('the shared ASC_KEY_P8 secret may be raw PEM or base64', () => {
  const pem = '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n';
  assert.equal(decodeKeyP8(pem), pem.trim());
  assert.equal(decodeKeyP8(Buffer.from(pem).toString('base64')), pem);
});

const run = (refId, buildIds, extra = {}) => ({
  attributes: { isPullRequestBuild: false, executionProgress: 'COMPLETE', completionStatus: 'SUCCEEDED', ...extra },
  relationships: {
    sourceBranchOrTag: { data: { id: refId } },
    builds: { data: buildIds.map((id) => ({ id })) },
  },
});

test('only a successful main-branch build is selected', () => {
  const refs = new Map([
    ['ref-main', { attributes: { name: 'main', canonicalName: 'refs/heads/main' } }],
    ['ref-tag-main', { attributes: { name: 'main', canonicalName: 'refs/tags/main' } }],
    ['ref-feature', { attributes: { name: 'feature/x', canonicalName: 'refs/heads/feature/x' } }],
  ]);
  const candidates = [{ id: 'tag-build' }, { id: 'branch-build' }, { id: 'failed-build' }, { id: 'main-build' }];
  const runs = [
    run('ref-tag-main', ['tag-build']),
    run('ref-feature', ['branch-build']),
    run('ref-main', ['failed-build'], { completionStatus: 'FAILED' }),
    run('ref-main', ['main-build'], { sourceCommit: { commitSha: 'a'.repeat(40) } }),
  ];
  assert.equal(selectMainBuild(candidates, runs, refs).id, 'main-build');
  assert.equal(selectMainBuild(candidates, runs, refs).sourceCommitSha, 'a'.repeat(40));
  assert.equal(selectMainBuild(candidates.slice(0, 3), runs, refs), null);
  assert.equal(selectMainBuild([{ id: 'main-build' }], [run('ref-main', ['main-build'], { isPullRequestBuild: true })], refs), null);
});

test('only eligible iOS builds count', () => {
  const preRelease = new Map([
    ['pr-ios', { attributes: { version: '1.1.6', platform: 'IOS' } }],
    ['pr-mac', { attributes: { version: '1.1.6', platform: 'MAC_OS' } }],
  ]);
  const build = (pr, extra = {}) => ({
    attributes: { expired: false, processingState: 'VALID', buildAudienceType: 'APP_STORE_ELIGIBLE', ...extra },
    relationships: { preReleaseVersion: { data: { id: pr } } },
  });
  assert.equal(eligibleBuild(build('pr-ios'), preRelease, '1.1.6'), true);
  assert.equal(eligibleBuild(build('pr-mac'), preRelease, '1.1.6'), false);
  assert.equal(eligibleBuild(build('pr-ios', { buildAudienceType: 'INTERNAL_ONLY' }), preRelease, '1.1.6'), false);
  assert.equal(eligibleBuild(build('pr-ios', { expired: true }), preRelease, '1.1.6'), false);
});

test('a draft respects the same cadence as a new version', () => {
  const input = {
    repoVersion: '1.1.6', versions: [version('1.1.6', 'READY_FOR_REVIEW')],
    lastSubmittedAt: 0, now: 12 * 3600000, intervalDays: 3,
  };
  assert.equal(decide(input).action, 'skip');
  assert.equal(decide({ ...input, force: true }).resume, true);
});

// Each invocation starts a new process and a new checkout of main. Only Apple's state and what's
// on origin survive to the next one. A person's part (a commit, a merge) is played by the test.
const project = version => `MARKETING_VERSION: ${version}\n`.repeat(4);
const BUMP = 'bump-store-version-1.1.7';

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ah-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const remote = join(dir, 'origin.git');
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=person', '-c', 'user.email=person@example.com', ...args],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git(dir, 'init', '--bare', '--quiet', '--initial-branch=main', remote);
  const state = join(dir, 'apple.json');
  const fixture = fileURLToPath(new URL('./app-store-release.fixture.mjs', import.meta.url));
  let tick = 0;
  let folders = 0;
  let apple = { accepted: 0, attempts: [], writes: [] };
  // As shallow as actions/checkout makes it, for the script.
  const clone = (...depth) => {
    const cwd = join(dir, `clone-${folders++}`);
    git(dir, 'clone', '--quiet', ...depth, `file://${remote}`, cwd);
    return cwd;
  };
  const onOrigin = (...args) => { try { return git(remote, ...args); } catch { return null; } };
  const machine = {
    /** A person's commit on a branch of origin. */
    commit(files, title = 'A change', branch = 'main') {
      const cwd = clone();
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(cwd, path)), { recursive: true });
        writeFileSync(join(cwd, path), text);
      }
      git(cwd, 'add', '-A');
      git(cwd, 'commit', '--quiet', '-m', title);
      git(cwd, 'push', '--quiet', 'origin', `HEAD:refs/heads/${branch}`);
    },
    /** A person merges the bump. */
    merge() {
      const cwd = clone();
      git(cwd, 'merge', '--quiet', '--no-ff', '-m', 'Merge the bump', `origin/${BUMP}`);
      git(cwd, 'push', '--quiet', 'origin', 'HEAD:refs/heads/main');
    },
    on: (branch, path = 'apps/ios/project.yml') => onOrigin('show', `${branch}:${path}`),
    sha: branch => onOrigin('rev-parse', '--verify', '--quiet', `refs/heads/${branch}`)?.trim() ?? null,
    tag: name => onOrigin('rev-parse', '--verify', '--quiet', `refs/tags/${name}^{commit}`)?.trim() ?? null,
    tagByHand: (name, commit) => git(remote, 'tag', '-a', name, commit, '-m', name),
    changed: (from, to) => onOrigin('diff', '--name-only', from, to).trim().split('\n'),
    branches: () => onOrigin('for-each-ref', '--format=%(refname:short)', 'refs/heads').trim().split('\n'),
    run(options = {}, args = [], { armed = true, meanwhile, through } = {}) {
      let cwd = clone('--depth', '1');
      const script = 'apps/ios/scripts/app-store-release.mjs';
      mkdirSync(join(cwd, 'apps/ios/scripts'), { recursive: true });
      copyFileSync(new URL('./app-store-release.mjs', import.meta.url), join(cwd, script));
      writeFileSync(state, JSON.stringify({ ...apple, writes: [], tick: tick++, options }));
      meanwhile?.();
      if (through) { symlinkSync(cwd, join(dir, through)); cwd = join(dir, through); }
      const summary = join(dir, `summary-${tick}`);
      const before = machine.sha('main');
      const result = spawnSync(process.execPath, ['--import', fixture, join(cwd, script), ...args], {
        cwd, encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: dir, MOCK_ASC: state, AH_AUTO_RELEASE: armed === true ? '1' : armed || '', GITHUB_STEP_SUMMARY: summary },
      });
      apple = JSON.parse(readFileSync(state, 'utf8'));
      assert.equal(machine.sha('main'), before, 'the script moved main');
      return { ...apple, status: result.status, log: result.stdout + result.stderr, summary: existsSync(summary) ? readFileSync(summary, 'utf8') : '' };
    },
  };
  machine.commit({ 'apps/ios/project.yml': project('1.1.6') }, 'The app');
  return machine;
}

for (const lostResponse of [false, true]) {
  test(`503 ${lostResponse ? 'after' : 'before'} acceptance converges on one submission and one bump`, t => {
    const machine = sandbox(t);
    const failed = machine.run({ fail: 'submit', lostResponse });
    assert.equal(failed.status, 1);
    assert.match(failed.log, /503/);
    assert.equal(machine.sha(BUMP), null);
    assert.equal(failed.accepted, Number(lostResponse));
    const retry = machine.run({ newerBuild: true });
    assert.equal(retry.accepted, 1, retry.log);
    assert.equal(retry.build, '401');
    assert.deepEqual(retry.attempts, lostResponse ? ['review'] : ['review', 'review']);
    assert.deepEqual(retry.writes, lostResponse ? [] : ['PATCH /v1/reviewSubmissions/review']);
    assert.equal(machine.on(BUMP), project('1.1.7'), retry.log);
    // The confirmed submission is tagged on the commit its build came from,
    // so Settings → System's app releases cannot go stale again.
    assert.equal(machine.tag('ios/v1.1.6'), machine.sha('main'), retry.log);
  });
}

test('a build older than main’s tip is tagged on its own commit, from a checkout without that history', t => {
  const machine = sandbox(t);
  const built = machine.sha('main');
  machine.commit({ 'apps/ios/x': '1' }, 'Merged after the build');
  const result = machine.run({ buildCommit: built });
  assert.equal(result.accepted, 1, result.log);
  assert.notEqual(machine.sha('main'), built);
  assert.equal(machine.tag('ios/v1.1.6'), built, result.log);
  assert.equal(machine.on(BUMP), project('1.1.7'), result.log);
});

test('a build that names no commit waits for a tag made by hand, and that tag lets the bump go on', t => {
  const machine = sandbox(t);
  const failed = machine.run({ buildCommit: null });
  assert.equal(failed.status, 1);
  assert.match(failed.log, /names no source commit; tag it by hand/);
  assert.equal(machine.tag('ios/v1.1.6'), null);
  assert.equal(machine.sha(BUMP), null);
  const by = machine.sha('main');
  machine.tagByHand('ios/v1.1.6', by);
  const next = machine.run({ buildCommit: null });
  assert.equal(next.accepted, 1, next.log);
  assert.equal(machine.tag('ios/v1.1.6'), by);
  assert.equal(machine.on(BUMP), project('1.1.7'), next.log);
});

test('a failure adding the item reuses the empty review submission', t => {
  const machine = sandbox(t);
  assert.match(machine.run({ fail: 'item' }).log, /503/);
  const retry = machine.run();
  assert.equal(retry.accepted, 1, retry.log);
  assert.ok(!retry.writes.includes('POST /v1/reviewSubmissions'));
});

for (const change of ['grouped', 'missingLink', 'changedBuild', 'foreignSubmission']) {
  test(`no Apple writes when a draft has changed: ${change}`, t => {
    const machine = sandbox(t);
    assert.match(machine.run({ fail: 'submit' }).log, /503/);
    const retry = machine.run({ [change]: true });
    assert.equal(retry.status, 1, retry.log);
    assert.deepEqual(retry.writes, []);
    assert.equal(retry.accepted, 0);
  });
}

test('a manual draft of the same version is left untouched even when forced', t => {
  const result = sandbox(t).run({ manual: true }, ['--force']);
  assert.equal(result.status, 1);
  assert.match(result.log, /unrecognized store draft/);
  assert.deepEqual(result.writes, []);
});

test('a planned phased release is removed before submission', t => {
  const result = sandbox(t).run({ phased: true });
  assert.equal(result.writes[1], 'DELETE /v1/appStoreVersionPhasedReleases/plan', result.log);
  assert.equal(result.accepted, 1);
});

test('history with an unresolved version relationship cannot bypass cadence', t => {
  const result = sandbox(t).run({ missingLink: true });
  assert.equal(result.status, 1);
  assert.match(result.log, /cannot verify submission history/);
  assert.deepEqual(result.writes, []);
});

test('disarmed force skips and a dry run stays read only', t => {
  const machine = sandbox(t);
  for (const armed of ['', '0', 'true', ' 1', '1\n', '01']) {
    const skip = machine.run({ first: true }, ['--force'], { armed });
    assert.match(skip.log, /AH_AUTO_RELEASE is not 1/);
    assert.equal(skip.calls, undefined, JSON.stringify(armed));
  }
  const dry = machine.run({}, ['--dry-run'], { armed: false });
  assert.equal(dry.status, 0, dry.log);
  assert.match(dry.log, /would submit 1.1.6 build 401/);
  assert.deepEqual(dry.writes, []);
  assert.deepEqual(machine.branches(), ['main']);
});

test('a successful PATCH alone cannot trigger a bump without confirmation', t => {
  const machine = sandbox(t);
  const result = machine.run({ unconfirmed: true });
  assert.equal(result.status, 1);
  assert.match(result.log, /no submittedDate/);
  assert.deepEqual(machine.branches(), ['main']);
});

// What's New

test("the store says what a person wrote for this version, as they wrote it", t => {
  const machine = sandbox(t);
  machine.commit({ 'apps/ios/store/whats-new/1.1.6.txt': '\nReview is calmer.\n- עברית too, “quoted”\n\n', 'apps/ios/store/whats-new/1.1.5.txt': 'The last one' });
  const result = machine.run();
  assert.equal(result.accepted, 1, result.log);
  assert.equal(result.whatsNew, 'Review is calmer.\n- עברית too, “quoted”');
});

for (const [name, files] of [['nothing', {}], ['only an empty file', { 'apps/ios/store/whats-new/1.1.6.txt': ' \n' }],
  ['only another version', { 'apps/ios/store/whats-new/1.1.5.txt': 'The last one' }]]) {
  test(`with ${name} written the store gets the plain sentence, never a commit's title`, t => {
    const machine = sandbox(t);
    machine.commit({ 'apps/ios/x': '1', ...files }, "The conversation's UI tests take an iPad's steps (#1288)");
    const dry = machine.run({}, ['--dry-run']);
    assert.match(dry.log, /Bug fixes and improvements\./);
    assert.doesNotMatch(dry.log, /UI tests/);
    const result = machine.run();
    assert.equal(result.accepted, 1, result.log);
    assert.equal(result.whatsNew, 'Bug fixes and improvements.');
  });
}

test('a text longer than the store takes stops before anything is created there', t => {
  const machine = sandbox(t);
  machine.commit({ 'apps/ios/store/whats-new/1.1.6.txt': 'x'.repeat(4001) });
  const result = machine.run();
  assert.equal(result.status, 1);
  assert.match(result.log, /1\.1\.6\.txt is 4001 characters/);
  assert.deepEqual(result.writes, []);
});

// The bump: a branch of its own, and a person's merge

test('after a submission the bump waits on a branch for a person, and the run says so', t => {
  const machine = sandbox(t);
  const result = machine.run();
  assert.equal(result.accepted, 1, result.log);
  assert.deepEqual(machine.branches(), [BUMP, 'main']);
  assert.equal(machine.on(BUMP), project('1.1.7'));
  assert.deepEqual(machine.changed('main', BUMP), ['apps/ios/project.yml']);
  // Red: by default GitHub writes to the owner only about runs that fail.
  assert.equal(result.status, 1);
  assert.match(result.summary, /A person has to open a pull request from `bump-store-version-1\.1\.7` into `main` and merge it/);
  assert.match(result.summary, /Mac release of 1\.1\.6 comes before that merge/);
});

test('while the bump is owed nothing is submitted, forced or not, and the branch is left as it is', t => {
  const machine = sandbox(t);
  machine.run();
  const pushed = machine.sha(BUMP);
  for (const args of [[], ['--force'], []]) {
    const waiting = machine.run({}, args);
    assert.deepEqual(waiting.writes, [], waiting.log);
    assert.equal(waiting.accepted, 1);
    assert.equal(waiting.status, 1);
    assert.match(waiting.summary, /merge it/);
    assert.equal(machine.sha(BUMP), pushed);
  }
});

test('once a person has merged the bump the runs are green again', t => {
  const machine = sandbox(t);
  machine.run();
  machine.merge();
  const next = machine.run();
  assert.equal(next.status, 0, next.log);
  assert.match(next.log, /skip: 1\.1\.6 is still in review/);
  assert.deepEqual(next.writes, []);
});

test('an in-review version previews its bump, then only pushes the branch', t => {
  const machine = sandbox(t);
  const dry = machine.run({ first: true }, ['--dry-run'], { armed: false });
  assert.equal(dry.status, 0, dry.log);
  assert.match(dry.log, /would push bump-store-version-1\.1\.7: project\.yml 1\.1\.6 -> 1\.1\.7 \(4 targets\)/);
  assert.deepEqual(machine.branches(), ['main']);
  const real = machine.run({ first: true });
  assert.deepEqual(real.writes, [], real.log);
  assert.equal(machine.on(BUMP), project('1.1.7'));
});

test('the bump stands on main as it is by then, and on nothing else', t => {
  const machine = sandbox(t);
  machine.run({ first: true }, [], { meanwhile: () => machine.commit({ 'apps/ios/later': '1' }) });
  assert.equal(machine.on(BUMP, 'apps/ios/later'), '1');
  assert.deepEqual(machine.changed('main', BUMP), ['apps/ios/project.yml']);
});

test('main raised by a person meanwhile owes no bump', t => {
  const machine = sandbox(t);
  const result = machine.run({ first: true }, [], { meanwhile: () => machine.commit({ 'apps/ios/project.yml': project('1.2.0') }) });
  assert.equal(result.status, 0, result.log);
  assert.match(result.log, /main already says 1\.2\.0/);
  assert.deepEqual(machine.branches(), ['main']);
});

test("a branch of the bump's name that isn't the bump is left alone, and said", t => {
  const machine = sandbox(t);
  machine.commit({ 'apps/ios/other': '1' }, "Someone's work", BUMP);
  const theirs = machine.sha(BUMP);
  const result = machine.run({ first: true });
  assert.equal(result.status, 1);
  assert.match(result.log, /bump-store-version-1\.1\.7 is on origin already and doesn't raise the app to 1\.1\.7/);
  assert.equal(machine.sha(BUMP), theirs);
});

// Doing nothing without a word

test('run through a symlinked folder it does its work', t => {
  const result = sandbox(t).run({}, ['--dry-run'], { through: 'link' });
  assert.equal(result.status, 0);
  assert.match(result.log, /would submit 1\.1\.6 build 401/);
});

test('switched on without a key it fails and asks nobody', () => {
  const nobody = 'data:text/javascript,globalThis.fetch=()=>{console.log("asked");process.exit(9)}';
  const result = spawnSync(process.execPath, ['--import', nobody, fileURLToPath(new URL('./app-store-release.mjs', import.meta.url))],
    { encoding: 'utf8', env: { PATH: process.env.PATH, AH_AUTO_RELEASE: '1' } });
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr, /No App Store Connect key/);
});

// The workflow, by its text: GitHub runs it, nothing here can.
test("the workflow's job checks the switch itself, and can't open, merge or push to main", () => {
  const yml = readFileSync(new URL('../../../.github/workflows/app-store-release.yml', import.meta.url), 'utf8');
  const guard = yml.match(/^ {4}if: (.+)$/m)?.[1];
  assert.equal(guard, "github.ref == 'refs/heads/main' && (vars.AH_AUTO_RELEASE == '1' || inputs.dry_run == true)");
  assert.doesNotMatch(yml, /git push|gh pr|pull-requests:|--auto/);
});
