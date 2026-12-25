import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  bumpPatch, classifyVersion, compareVersions, decide, decodeKeyP8, eligibleBuild,
  sanitizeWhatsNewLine, selectMainBuild, whatsNewFromTitles,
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

test('whats new lines are plain ASCII without PR numbers', () => {
  assert.equal(sanitizeWhatsNewLine('A press… goes where it was aimed (#1176)'), 'A press... goes where it was aimed');
  assert.equal(sanitizeWhatsNewLine('Hebrew — Arabic “quotes”'), 'Hebrew - Arabic "quotes"');
});

test('whats new dedupes, skips bump commits and caps length', () => {
  const text = whatsNewFromTitles(['Bump store version to 1.1.6', 'Jobs say when a run failed', 'Jobs say when a run failed']);
  assert.equal(text, '- Jobs say when a run failed');
  assert.equal(whatsNewFromTitles([]), 'Bug fixes and improvements.');
  assert.ok(whatsNewFromTitles(Array.from({ length: 40 }, (_, i) => `Change number ${i} with a long title to fill space`)).length <= 3500);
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
    run('ref-main', ['main-build']),
  ];
  assert.equal(selectMainBuild(candidates, runs, refs).id, 'main-build');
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

// Each invocation starts a new process and checkout. Only Apple state, the
// pushed Git notes and successful project.yml changes survive the next tick.
function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ah-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const remote = join(dir, 'origin.git');
  execFileSync('git', ['init', '--bare', '--quiet', remote]);
  const state = join(dir, 'apple.json');
  const fixture = fileURLToPath(new URL('./app-store-release.fixture.mjs', import.meta.url));
  let project = 'MARKETING_VERSION: 1.1.6\n'.repeat(4);
  let tick = 0;
  let apple = { accepted: 0, attempts: [], writes: [] };
  return {
    run(options = {}, args = [], armed = true) {
      const cwd = join(dir, String(tick));
      const scripts = join(cwd, 'apps/ios/scripts');
      mkdirSync(scripts, { recursive: true });
      execFileSync('git', ['init', '--quiet'], { cwd });
      execFileSync('git', ['remote', 'add', 'origin', remote], { cwd });
      const script = join(scripts, 'app-store-release.mjs');
      copyFileSync(new URL('./app-store-release.mjs', import.meta.url), script);
      const yml = join(cwd, 'apps/ios/project.yml');
      writeFileSync(yml, project);
      writeFileSync(state, JSON.stringify({ ...apple, writes: [], tick: tick++, options }));
      const result = spawnSync(process.execPath, ['--import', fixture, script, ...args], {
        cwd, encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: dir, MOCK_ASC: state, AH_AUTO_RELEASE: armed ? '1' : '' },
      });
      project = readFileSync(yml, 'utf8');
      apple = JSON.parse(readFileSync(state, 'utf8'));
      return { ...apple, project, status: result.status, log: result.stdout + result.stderr };
    },
  };
}

for (const lostResponse of [false, true]) {
  test(`503 ${lostResponse ? 'after' : 'before'} acceptance converges on one submission and one bump`, t => {
    const machine = sandbox(t);
    const failed = machine.run({ fail: 'submit', lostResponse });
    assert.equal(failed.status, 1);
    assert.match(failed.log, /503/);
    assert.equal(failed.project, 'MARKETING_VERSION: 1.1.6\n'.repeat(4));
    assert.equal(failed.accepted, Number(lostResponse));
    const retry = machine.run({ newerBuild: true });
    assert.equal(retry.status, 0, retry.log);
    assert.equal(retry.accepted, 1);
    assert.equal(retry.build, '401');
    assert.deepEqual(retry.attempts, lostResponse ? ['review'] : ['review', 'review']);
    assert.deepEqual(retry.writes, lostResponse ? [] : ['PATCH /v1/reviewSubmissions/review']);
    assert.equal(retry.project, 'MARKETING_VERSION: 1.1.7\n'.repeat(4));
    const next = machine.run();
    assert.equal(next.status, 0, next.log);
    assert.deepEqual(next.writes, []);
    assert.equal(next.project, retry.project);
  });
}

test('a failure adding the item reuses the empty review submission', t => {
  const machine = sandbox(t);
  assert.match(machine.run({ fail: 'item' }).log, /503/);
  const retry = machine.run();
  assert.equal(retry.status, 0, retry.log);
  assert.equal(retry.accepted, 1);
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
  assert.equal(result.status, 0, result.log);
  assert.equal(result.writes[1], 'DELETE /v1/appStoreVersionPhasedReleases/plan');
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
  const skip = machine.run({}, ['--force'], false);
  assert.match(skip.log, /AH_AUTO_RELEASE is not 1/);
  assert.equal(skip.calls, undefined);
  const dry = machine.run({}, ['--dry-run'], false);
  assert.equal(dry.status, 0, dry.log);
  assert.match(dry.log, /would submit 1.1.6 build 401/);
  assert.deepEqual(dry.writes, []);
  assert.equal(dry.project, skip.project);
});

test('an in-review version previews, then bumps all four targets without Apple writes', t => {
  const machine = sandbox(t);
  const dry = machine.run({ first: true }, ['--dry-run'], false);
  assert.equal(dry.status, 0, dry.log);
  assert.match(dry.log, /would bump project.yml 1\.1\.6 -> 1\.1\.7 \(4 targets\)/);
  assert.equal(dry.project, 'MARKETING_VERSION: 1.1.6\n'.repeat(4));
  assert.deepEqual(dry.writes, []);
  const real = machine.run({ first: true });
  assert.equal(real.status, 0, real.log);
  assert.deepEqual(real.writes, []);
  assert.equal(real.project, 'MARKETING_VERSION: 1.1.7\n'.repeat(4));
});

test('a successful PATCH alone cannot trigger a bump without confirmation', t => {
  const result = sandbox(t).run({ unconfirmed: true });
  assert.equal(result.status, 1);
  assert.match(result.log, /no submittedDate/);
  assert.equal(result.project, 'MARKETING_VERSION: 1.1.6\n'.repeat(4));
});
