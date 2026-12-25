import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bumpPatch, compareVersions, decide, decodeKeyP8, sanitizeWhatsNewLine, selectMainBuild, whatsNewFromTitles } from './app-store-release.mjs';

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

test('decide bumps when the repo version is in review or live', () => {
  const base = { repoVersion: '1.1.6', lastSubmittedAt: null, now: 0, intervalDays: 3, force: false };
  assert.equal(decide({ ...base, liveVersion: '1.1.5', inFlightVersion: '1.1.6' }).action, 'bump');
  assert.equal(decide({ ...base, liveVersion: '1.1.6', inFlightVersion: null }).action, 'bump');
});

test('decide waits while another version is in review', () => {
  const decision = decide({
    repoVersion: '1.1.7', liveVersion: '1.1.5', inFlightVersion: '1.1.6',
    lastSubmittedAt: 0, now: 10 * 86400000, intervalDays: 3, force: true,
  });
  assert.equal(decision.action, 'skip');
});

test('decide enforces the three day interval unless forced', () => {
  const base = {
    repoVersion: '1.1.7', liveVersion: '1.1.6', inFlightVersion: null,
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

test('only a build produced from main is selected', () => {
  const candidates = [{ id: 'branch-build' }, { id: 'main-build' }];
  const refs = new Map([
    ['ref-main', { attributes: { name: 'main' } }],
    ['ref-feature', { attributes: { name: 'feature/x' } }],
  ]);
  const runs = [
    { attributes: { isPullRequestBuild: false }, relationships: { sourceBranchOrTag: { data: { id: 'ref-feature' } }, builds: { data: [{ id: 'branch-build' }] } } },
    { attributes: { isPullRequestBuild: false }, relationships: { sourceBranchOrTag: { data: { id: 'ref-main' } }, builds: { data: [{ id: 'main-build' }] } } },
  ];
  assert.equal(selectMainBuild(candidates, runs, refs).id, 'main-build');
  assert.equal(selectMainBuild([{ id: 'branch-build' }], runs, refs), null);
});
