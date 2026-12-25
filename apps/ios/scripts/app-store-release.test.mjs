import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bumpPatch, classifyVersion, compareVersions, decide, decodeKeyP8, eligibleBuild,
  findOwnDraft, sanitizeWhatsNewLine, selectMainBuild, whatsNewFromTitles,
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

test('only our own single-item draft is resumed', () => {
  const draft = (id, itemVersionIds, submittedDate = null) => ({
    submission: { id, attributes: { submittedDate } },
    items: itemVersionIds.map((v) => ({ relationships: { appStoreVersion: { data: { id: v } } } })),
  });
  const submissions = [
    draft('foreign', ['v-other']),
    draft('grouped', ['v-1.1.6', 'v-other']),
    draft('ours', ['v-1.1.6']),
    draft('done', ['v-1.1.6'], '2026-12-25T00:00:00Z'),
  ];
  assert.equal(findOwnDraft(submissions, 'v-1.1.6').id, 'ours');
  assert.equal(findOwnDraft(submissions.slice(0, 2), 'v-1.1.6'), null);
});
