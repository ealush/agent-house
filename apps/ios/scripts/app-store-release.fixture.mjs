// Preload for the child process in app-store-release.test.mjs. The fake
// store records every mutation, including ones whose response was lost.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const path = process.env.MOCK_ASC;
const state = JSON.parse(readFileSync(path, 'utf8'));
const { options } = state;
const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
Object.assign(process.env, {
  ASC_KEY_ID: 'test', ASC_ISSUER_ID: 'test',
  ASC_KEY_P8: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString('base64'),
});
const start = Date.UTC(2026, 11, 29);
Date.now = () => start + state.tick * 6 * 3600000;
const save = () => writeFileSync(path, JSON.stringify(state));
const ok = (data, included = []) => Response.json({ data, included });
const unavailable = () => Response.json({ errors: [{ title: 'simulated', detail: 'unavailable' }] }, { status: 503 });
const ref = id => ({ data: { id } });
const prior = { id: 'prior', attributes: { versionString: '1.1.5', appVersionState: 'READY_FOR_DISTRIBUTION' } };
const previous = { id: 'previous', attributes: { state: 'COMPLETE', submittedDate: '2026-12-25T00:00:00Z' } };
const builds = options.newerBuild ? ['402', '401'] : ['401'];
if (options.first) {
  prior.attributes.versionString = '1.1.6';
  prior.attributes.appVersionState = 'IN_REVIEW';
  previous.attributes.state = 'IN_REVIEW';
  previous.attributes.submittedDate = new Date(start).toISOString();
}
if (options.manual) state.version = { id: 'v', attributes: { versionString: '1.1.6', appVersionState: 'PREPARE_FOR_SUBMISSION' } };
if (options.foreignSubmission) state.review.id = 'manual';

function get(url) {
  const p = url.pathname;
  if (p === '/v1/apps') return ok([{ id: 'app', attributes: { bundleId: 'dev.ealush.ah.native' } }]);
  if (p.endsWith('/appStoreVersions')) return ok(state.version ? [prior, state.version] : [prior]);
  if (p.endsWith('/reviewSubmissions')) return ok(state.review ? [previous, state.review] : [previous]);
  if (p.endsWith('/items')) {
    assert.equal(url.searchParams.get('include'), 'appStoreVersion');
    const old = p.includes('/previous/');
    if (!old && !state.item) return ok([]);
    const version = options.missingLink && (!old || !state.review) ? { links: {} } : ref(old ? 'prior' : 'v');
    const items = [{ relationships: { appStoreVersion: version } }];
    if (!old && options.grouped) items.push({ relationships: { appEvent: ref('event') } });
    return ok(items);
  }
  if (p === '/v1/builds') return ok(builds.map(id => ({
    id, attributes: { version: id, expired: false, processingState: 'VALID', buildAudienceType: 'APP_STORE_ELIGIBLE' },
    relationships: { preReleaseVersion: ref('train') },
  })), [{ id: 'train', attributes: { version: '1.1.6', platform: 'IOS' } }]);
  if (p.endsWith('/ciProduct')) return ok({ id: 'product' });
  if (p.endsWith('/buildRuns')) return ok([{
    attributes: { isPullRequestBuild: false, executionProgress: 'COMPLETE', completionStatus: 'SUCCEEDED',
      sourceCommit: { commitSha: 'buildCommit' in options ? options.buildCommit : execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() } },
    relationships: { sourceBranchOrTag: ref('main'), builds: { data: builds.map(id => ({ id })) } },
  }], [{ type: 'scmGitReferences', id: 'main', attributes: { canonicalName: 'refs/heads/main' } }]);
  if (p.endsWith('/appStoreVersionPhasedRelease')) return ok(state.phased ?? null);
  if (p.endsWith('/appStoreVersionLocalizations')) return ok([{ id: 'en' }]);
  if (p.endsWith('/appScreenshotSets')) return ok(['APP_IPHONE_67', 'APP_IPAD_PRO_3GEN_129']
    .map(id => ({ id, attributes: { screenshotDisplayType: id } })));
  if (p.endsWith('/appScreenshots')) return ok([{ attributes: { assetDeliveryState: { state: 'COMPLETE' } } }]);
  if (p.endsWith('/build')) return ok(state.build ? { id: options.changedBuild ? 'other' : state.build } : null);
  if (p === '/v1/reviewSubmissions/review') {
    if (options.unconfirmed) return ok({ ...state.review, attributes: { submittedDate: null } });
    return ok(state.review);
  }
  throw new Error('unexpected GET ' + p);
}

globalThis.fetch = async (input, { method, body }) => {
  const url = new URL(input);
  state.calls = (state.calls ?? 0) + 1;
  if (method === 'GET') {
    save();
    return get(url);
  }
  const action = method + ' ' + url.pathname;
  state.writes.push(action);
  save();
  const data = body && JSON.parse(body).data;
  switch (action) {
    case 'POST /v1/appStoreVersions':
      assert.ok(!state.version);
      state.version = { id: 'v', attributes: { ...data.attributes, appVersionState: 'PREPARE_FOR_SUBMISSION' } };
      if (options.phased) state.phased = { id: 'plan', attributes: { phasedReleaseState: 'INACTIVE' } };
      save();
      return ok(state.version);
    case 'DELETE /v1/appStoreVersionPhasedReleases/plan':
      delete state.phased;
      break;
    case 'PATCH /v1/appStoreVersionLocalizations/en':
      state.whatsNew = data.attributes.whatsNew;
      save();
      return ok(data);
    case 'PATCH /v1/appStoreVersions/v/relationships/build':
      state.build = data.id;
      break;
    case 'POST /v1/reviewSubmissions':
      assert.ok(!state.review);
      state.review = { id: 'review', attributes: { state: 'READY_FOR_REVIEW', submittedDate: null } };
      save();
      return ok(state.review);
    case 'POST /v1/reviewSubmissionItems':
      if (options.fail === 'item') return unavailable();
      assert.ok(!state.item);
      assert.equal(data.relationships.reviewSubmission.data.id, state.review.id);
      assert.equal(data.relationships.appStoreVersion.data.id, state.version.id);
      state.item = true;
      state.version.attributes.appVersionState = 'READY_FOR_REVIEW';
      save();
      return ok(data);
    case 'PATCH /v1/reviewSubmissions/review':
      assert.ok(state.item && !state.phased && data.attributes.submitted);
      state.attempts.push(data.id);
      save();
      if (options.fail === 'submit' && !options.lostResponse) return unavailable();
      state.accepted++;
      state.review.attributes.submittedDate = new Date(Date.now()).toISOString();
      state.review.attributes.state = state.version.attributes.appVersionState = 'WAITING_FOR_REVIEW';
      save();
      return options.lostResponse ? unavailable() : ok(state.review);
    default: throw new Error('unexpected ' + action);
  }
  save();
  return new Response(null, { status: 204 });
};
