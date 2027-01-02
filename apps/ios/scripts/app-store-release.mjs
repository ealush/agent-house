#!/usr/bin/env node
// Publish Agent House to the App Store about every three days, hands off.
//
//   node apps/ios/scripts/app-store-release.mjs [--dry-run] [--force]
//
// Run by .github/workflows/app-store-release.yml every six hours, from
// main only. It uses an App Store Connect API key (App Manager role), so
// no sign-in and no two-factor code are involved. The key comes from the
// environment only: ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_P8, or
// ASC_KEY_PATH pointing at the .p8 file for a local run. ASC_KEY_P8 is
// shared with mac-release.yml, which stores it base64-encoded, so both
// the raw .p8 contents and the base64 form are accepted here.
//
// The automation is opt-in: unless AH_AUTO_RELEASE=1, a real run skips.
// The keys are stored already, so that variable is all that stands
// between main and the store. See apps/ios/docs/app-store-auto-release.md.
//
// Apple determines whether a bump is owed. Before resuming an unfinished
// release, match the version, build and submission against our Git note.
// Ambiguous ownership or incomplete history stops the run. See the runbook.
//
// It never pushes to main. The next version goes to a branch of its own,
// for a person to open and merge, and until then nothing is submitted.
// A confirmed submission is tagged `ios/v<version>` on the exact commit
// its Xcode Cloud build came from: Settings → System lists those tags, so
// leaving the tag to a person is how that list went stale at 1.1.2.
//
// Exit 0 on a skip. Non-zero on a real API, auth or state error and while
// a bump waits for its merge: a red run means something needs a human.
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BUNDLE_ID = 'dev.ealush.ah.native';
const API = 'https://api.appstoreconnect.apple.com';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PROJECT_YML = 'apps/ios/project.yml';
const WHATS_NEW = 'apps/ios/store/whats-new';
const INTERVAL_DAYS = Number(process.env.AH_RELEASE_INTERVAL_DAYS ?? 3);
const DRY_RUN = process.argv.includes('--dry-run');
const FORCE = process.argv.includes('--force') || Boolean(process.env.AH_FORCE);

export function bumpPatch(version) {
  const parts = version.split('.').map(Number);
  while (parts.length < 3) parts.push(0);
  parts[2] += 1;
  return parts.join('.');
}

export function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

/** mac-release.yml stores ASC_KEY_P8 base64-encoded; accept that or raw PEM. */
export function decodeKeyP8(value) {
  const trimmed = value.trim();
  if (trimmed.includes('BEGIN PRIVATE KEY')) return trimmed;
  return Buffer.from(trimmed, 'base64').toString('utf8');
}

/**
 * Classify a store version. appVersionState is Apple's current field;
 * appStoreState is the deprecated one with the same values for the
 * states that matter here. READY_FOR_REVIEW is a draft that has not
 * been submitted, never a submission.
 */
export function classifyVersion(version) {
  const state = version.attributes.appVersionState ?? version.attributes.appStoreState;
  if (['READY_FOR_DISTRIBUTION', 'READY_FOR_SALE'].includes(state)) return 'live';
  if (['WAITING_FOR_REVIEW', 'IN_REVIEW', 'PENDING_DEVELOPER_RELEASE',
    'PENDING_APPLE_RELEASE', 'PROCESSING_FOR_DISTRIBUTION', 'PROCESSING_FOR_APP_STORE', 'ACCEPTED'].includes(state)) return 'submitted';
  if (['READY_FOR_REVIEW', 'PREPARE_FOR_SUBMISSION'].includes(state)) return 'draft';
  if (['REJECTED', 'METADATA_REJECTED', 'DEVELOPER_REJECTED', 'INVALID_BINARY',
    'WAITING_FOR_EXPORT_COMPLIANCE'].includes(state)) return 'blocked';
  if (state === 'REPLACED_WITH_NEW_VERSION') return 'past';
  return 'unknown';
}

export function decide({ repoVersion, versions, lastSubmittedAt, now, intervalDays, force }) {
  const byClass = (kind) => versions.filter((v) => classifyVersion(v) === kind);
  const blocked = [...byClass('blocked'), ...byClass('unknown')];
  if (blocked.length) {
    const v = blocked[0];
    return { action: 'stop', reason: `version ${v.attributes.versionString} is ${v.attributes.appVersionState ?? v.attributes.appStoreState}; check App Store Connect before continuing` };
  }
  const mine = versions.find((v) => v.attributes.versionString === repoVersion);
  const mineClass = mine ? classifyVersion(mine) : null;
  if (mineClass === 'submitted' || mineClass === 'live') {
    return { action: 'bump', reason: `${repoVersion} is ${mineClass === 'live' ? 'live' : 'submitted'}, so the repo bump is owed` };
  }
  const otherSubmitted = byClass('submitted').find((v) => v.attributes.versionString !== repoVersion);
  if (otherSubmitted) {
    return { action: 'skip', reason: `${otherSubmitted.attributes.versionString} is still in review` };
  }
  const otherDraft = byClass('draft').find((v) => v.attributes.versionString !== repoVersion);
  if (otherDraft) {
    return { action: 'stop', reason: `version ${otherDraft.attributes.versionString} is an unsubmitted draft this automation did not create; leaving it alone` };
  }
  if (!force && lastSubmittedAt != null && now - lastSubmittedAt < intervalDays * 86400000) {
    const days = ((now - lastSubmittedAt) / 86400000).toFixed(1);
    return { action: 'skip', reason: `last submission was ${days} days ago, under the ${intervalDays} day interval` };
  }
  if (mineClass === 'draft') {
    return { action: 'submit', resume: true, reason: `${repoVersion} is a draft; checking ownership before resuming` };
  }
  return { action: 'submit', resume: false, reason: `nothing in review and the ${intervalDays} day interval has passed` };
}

/**
 * The build to submit must come from main. Candidates are processed,
 * unexpired, App-Store-eligible iOS builds with the repo version; they
 * are intersected with builds from successful, completed, non-PR Xcode
 * Cloud runs whose source reference is canonically refs/heads/main.
 * A tag named main, a branch build and a macOS build all fail here.
 */
export function selectMainBuild(candidates, runs, refsById) {
  const sourceByBuildId = new Map();
  for (const run of runs) {
    if (run.attributes?.isPullRequestBuild !== false) continue;
    if (run.attributes?.executionProgress !== 'COMPLETE') continue;
    if (run.attributes?.completionStatus !== 'SUCCEEDED') continue;
    const ref = refsById.get(run.relationships?.sourceBranchOrTag?.data?.id);
    if (ref?.attributes?.canonicalName !== 'refs/heads/main') continue;
    for (const build of run.relationships?.builds?.data ?? []) {
      sourceByBuildId.set(build.id, run.attributes?.sourceCommit?.commitSha ?? null);
    }
  }
  const build = candidates.find((candidate) => sourceByBuildId.has(candidate.id));
  return build ? { ...build, sourceCommitSha: sourceByBuildId.get(build.id) } : null;
}

export function eligibleBuild(build, preReleaseById, version) {
  if (build.attributes.expired !== false) return false;
  if (build.attributes.processingState !== 'VALID') return false;
  if (build.attributes.buildAudienceType !== 'APP_STORE_ELIGIBLE') return false;
  const preRelease = preReleaseById.get(build.relationships?.preReleaseVersion?.data?.id);
  return preRelease?.attributes.version === version && preRelease?.attributes.platform === 'IOS';
}

// Keep a receipt outside main and the working tree. The note key is the
// version string's Git blob ID, so unrelated commits cannot hide it. Only
// fingerprints of Apple IDs go to the remote. No additional secrets.
const notes = 'refs/notes/ah-app-store';
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
const BOT = ['-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com'];
const fingerprint = id => createHash('sha256').update(id).digest('hex');

function readReceipt(version) {
  if (!git('ls-remote', '--refs', 'origin', notes)) return null;
  git('fetch', '--quiet', 'origin', `+${notes}:${notes}`);
  const oid = execFileSync('git', ['hash-object', '--stdin'], { cwd: ROOT, input: version, encoding: 'utf8' }).trim();
  const row = git('notes', `--ref=${notes}`, 'list').split('\n').find(line => line.endsWith(' ' + oid));
  return row ? JSON.parse(git('cat-file', 'blob', row.split(' ')[0])) : null;
}

function saveReceipt(version, versionId, buildId, submissionId) {
  const receipt = { version: fingerprint(versionId), build: fingerprint(buildId),
    submission: submissionId ? fingerprint(submissionId) : null };
  const oid = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: ROOT, input: version, encoding: 'utf8' }).trim();
  git(...BOT, 'notes', `--ref=${notes}`, 'add', '-f', '-m', JSON.stringify(receipt), oid);
  git('push', 'origin', notes);
}

function itemVersion(item) {
  const link = item.relationships?.appStoreVersion;
  if (link?.data?.id) return link.data.id;
  if (link?.data === null || Object.values(item.relationships ?? {}).some(rel => rel?.data?.id)) return null;
  throw new Error('missing appStoreVersion relationship data; cannot verify submission history');
}

function findOwnDraft(submissions, versionId, receipt) {
  if (receipt?.version !== fingerprint(versionId)) throw new Error('unrecognized store draft; refusing to modify it');
  const matches = submissions.filter(({ submission, items }) =>
    fingerprint(submission.id) === receipt.submission || items.some(item => itemVersion(item) === versionId));
  if (!matches.length && !receipt.submission) return null;
  if (matches.length !== 1) throw new Error('missing or ambiguous review draft');
  const [{ submission, items }] = matches;
  if (fingerprint(submission.id) !== receipt.submission ||
      submission.attributes.submittedDate || submission.attributes.state !== 'READY_FOR_REVIEW' ||
      items.length > 1 || (items.length === 1 && itemVersion(items[0]) !== versionId)) {
    throw new Error('unexpected or grouped review draft; refusing to modify it');
  }
  return matches[0];
}

function repoVersion(yml = readFileSync(join(ROOT, PROJECT_YML), 'utf8')) {
  const versions = [...yml.matchAll(/MARKETING_VERSION:\s*(\d+\.\d+(?:\.\d+)?)/g)].map((m) => m[1]);
  if (!versions.length) throw new Error(`no MARKETING_VERSION in ${PROJECT_YML}`);
  if (new Set(versions).size !== 1) throw new Error(`MARKETING_VERSION disagrees across targets: ${versions.join(', ')}`);
  return versions[0];
}

/** Compute and validate the bump without writing, before any Apple mutation. */
function planBump(from, yml = readFileSync(join(ROOT, PROJECT_YML), 'utf8')) {
  const to = bumpPatch(from);
  const next = yml.replace(/(MARKETING_VERSION:\s*)(\d+\.\d+(?:\.\d+)?)/g, (_, prefix) => prefix + to);
  const versions = [...next.matchAll(/MARKETING_VERSION:\s*(\S+)/g)];
  const count = versions.length;
  if (count < 4 || versions.some(m => m[1] !== to)) throw new Error('could not bump every marketing version');
  return { to, next, count, branch: `bump-store-version-${to}` };
}

/** Origin's branch as it is now: its commit, and its project.yml to the last byte. */
function fetched(branch) {
  git('fetch', '--quiet', 'origin', `refs/heads/${branch}`);
  const commit = git('rev-parse', 'FETCH_HEAD');
  return { commit, yml: execFileSync('git', ['show', `${commit}:${PROJECT_YML}`], { cwd: ROOT, encoding: 'utf8' }) };
}

/**
 * Tag a confirmed submission `ios/v<version>` on the commit its build came
 * from, and push the tag: the pin Settings → System reads (`appReleases`).
 * Idempotent: a tag already on that commit is left alone; a tag on another
 * commit is a person's to sort out, never moved. The commit must be on
 * origin's main and build this version, as scripts/tag-app-release.sh checks.
 */
function tagRelease(version, commit) {
  const tag = `ios/v${version}`;
  const known = /^[0-9a-f]{40}$/.test(commit ?? '');
  const existing = git('ls-remote', '--tags', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`);
  if (existing) {
    const peeled = existing.split('\n').find(line => line.endsWith(`refs/tags/${tag}^{}`)) ?? existing.split('\n')[0];
    const at = peeled.split(/\s+/)[0];
    // With no commit to hold it to, the tag is the one a person was asked to make (below).
    if (!known || at === commit) {
      console.log(`${tag} already tags ${at.slice(0, 8)}`);
      return;
    }
    throw new Error(`${tag} already exists on origin at another commit; a release's tag never moves`);
  }
  if (!known) {
    throw new Error(`the submitted ${version} build names no source commit; tag it by hand: scripts/tag-app-release.sh ${version} <commit> --push`);
  }
  // actions/checkout brings one commit, and the build's is usually older than that one.
  const shallow = git('rev-parse', '--is-shallow-repository') === 'true';
  git('fetch', '--quiet', ...(shallow ? ['--unshallow'] : []), 'origin', 'main');
  try {
    git('merge-base', '--is-ancestor', commit, 'FETCH_HEAD');
  } catch {
    throw new Error(`the submitted ${version} build's commit ${commit.slice(0, 8)} isn't on origin/main; tag it by hand once it is`);
  }
  const built = repoVersion(execFileSync('git', ['show', `${commit}:${PROJECT_YML}`], { cwd: ROOT, encoding: 'utf8' }));
  if (built !== version) throw new Error(`the submitted build's commit builds MARKETING_VERSION ${built}, not ${version}; not tagging`);
  git(...BOT, 'tag', '-a', tag, commit, '-m',
    `Agent House ${version} for iOS, iPadOS and Mac (App Store), with the server it was tested against`);
  git('push', '--quiet', 'origin', `refs/tags/${tag}`);
  console.log(`tagged ${tag} at ${commit.slice(0, 8)}`);
}

/**
 * The version after `from`, as one commit on today's main, on a branch of its own. Main itself is
 * never pushed to: a person opens the pull request and merges it. A branch that's there already
 * stays as it is.
 */
function owedBump(from) {
  if (DRY_RUN) {
    const { to, count, branch } = planBump(from);
    console.log(`dry run: would push ${branch}: project.yml ${from} -> ${to} (${count} targets)`);
    return;
  }
  const main = fetched('main');
  if (repoVersion(main.yml) !== from) {
    console.log(`main already says ${repoVersion(main.yml)}; no bump is owed`);
    return;
  }
  const { to, next, branch } = planBump(from, main.yml);
  if (git('ls-remote', '--heads', 'origin', `refs/heads/${branch}`)) {
    if (repoVersion(fetched(branch).yml) !== to) {
      throw new Error(`${branch} is on origin already and doesn't raise the app to ${to}; look at it before going on`);
    }
  } else {
    // An index of its own: the checkout stays as it was.
    const dir = mkdtempSync(join(tmpdir(), 'ah-bump-'));
    const run = (args, input) => execFileSync('git', args, { cwd: ROOT, input, encoding: 'utf8', env: { ...process.env, GIT_INDEX_FILE: join(dir, 'index') } }).trim();
    try {
      run(['read-tree', main.commit]);
      run(['update-index', '--cacheinfo', `100644,${run(['hash-object', '-w', '--stdin'], next)},${PROJECT_YML}`]);
      const commit = run([...BOT, 'commit-tree', run(['write-tree']), '-p', main.commit, '-m', `Raise the app to ${to}, ${from} was submitted`]);
      git('push', '--quiet', 'origin', `${commit}:refs/heads/${branch}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repository } = process.env;
  report(`## ${from} was submitted. The next step is a person's

A person has to open a pull request from \`${branch}\` into \`main\` and merge it: it raises the app to ${to}.
${server && repository ? `\n${server}/${repository}/compare/main...${branch}?expand=1\n` : ''}
- The Mac release of ${from} comes before that merge, if there's to be one: afterwards main is ${to}, and mac-release refuses ${from} from there.
- Until it's merged nothing more goes to the store, and this run is red every six hours.
`);
  process.exitCode = 1;
}

function report(text) {
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
}

let loaded;
const config = () => (loaded ??= (() => {
  const { ASC_KEY_ID: keyId, ASC_ISSUER_ID: issuerId, ASC_KEY_P8, ASC_KEY_PATH } = process.env;
  if (!keyId || !issuerId || (!ASC_KEY_P8 && !ASC_KEY_PATH)) {
    console.error('No App Store Connect key: set ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_P8 (or ASC_KEY_PATH).');
    process.exit(2);
  }
  const key = createPrivateKey(ASC_KEY_P8 ? decodeKeyP8(ASC_KEY_P8) : readFileSync(ASC_KEY_PATH, 'utf8'));
  return { keyId, issuerId, key };
})());

let token = { value: '', until: 0 };
function bearer() {
  const now = Math.floor(Date.now() / 1000);
  if (token.until - 60 > now) return token.value;
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const body = `${part({ alg: 'ES256', kid: config().keyId, typ: 'JWT' })}.${part({ iss: config().issuerId, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' })}`;
  const signature = sign('sha256', Buffer.from(body), { key: config().key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  token = { value: `${body}.${signature}`, until: now + 900 };
  return token.value;
}

async function api(method, path, body) {
  const url = new URL(path, API);
  if (url.origin !== API || (DRY_RUN && method !== 'GET')) throw new Error('unexpected App Store request');
  const response = await fetch(url.href, {
    method,
    headers: { Authorization: `Bearer ${bearer()}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  const json = text ? JSON.parse(text) : {};
  if (!response.ok) {
    const why = (json.errors ?? []).map((e) => `${e.title}: ${e.detail}`).join('; ') || text;
    throw Object.assign(new Error(`${method} ${path} -> ${response.status} ${why}`), { status: response.status });
  }
  return json;
}

async function all(path) {
  const items = [];
  const included = [];
  for (let next = path; next;) {
    const page = await api('GET', next);
    items.push(...page.data);
    included.push(...(page.included ?? []));
    next = page.links?.next;
  }
  return { items, included };
}

async function latestBuild(appId, version, receipt) {
  const buildsPage = await all(`/v1/builds?filter[app]=${appId}&filter[processingState]=VALID&sort=-uploadedDate&limit=200&include=preReleaseVersion`);
  const preReleaseById = new Map(buildsPage.included.map((i) => [i.id, i]));
  const candidates = buildsPage.items.filter((build) => eligibleBuild(build, preReleaseById, version)
    && (!receipt || fingerprint(build.id) === receipt.build));
  if (!candidates.length) return null;
  const product = (await api('GET', `/v1/apps/${appId}/ciProduct`)).data;
  const runsPage = await all(`/v1/ciProducts/${product.id}/buildRuns?sort=-number&limit=200&include=sourceBranchOrTag,builds`);
  const refsById = new Map(runsPage.included.filter((i) => i.type === 'scmGitReferences').map((i) => [i.id, i]));
  const build = selectMainBuild(candidates, runsPage.items, refsById);
  if (!build) {
    console.log(`${candidates.length} eligible build(s) carry ${version}, but none came from a successful main-branch Xcode Cloud run; refusing to ship another build`);
  }
  return build;
}

/** What a person wrote for this version, as they wrote it. Never commit titles: nobody wrote those for the store. */
function whatsNew(version) {
  const path = `${WHATS_NEW}/${version}.txt`;
  let text = '';
  try {
    text = readFileSync(join(ROOT, path), 'utf8').trim();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (text.length > 4000) throw new Error(`${path} is ${text.length} characters; the store takes 4000`);
  return text || 'Bug fixes and improvements.';
}

async function verifyScreenshots(versionId) {
  const { items: localizations } = await all(`/v1/appStoreVersions/${versionId}/appStoreVersionLocalizations`);
  const families = { iphone: 0, ipad: 0 };
  for (const localization of localizations) {
    const { items: sets } = await all(`/v1/appStoreVersionLocalizations/${localization.id}/appScreenshotSets`);
    for (const set of sets) {
      const type = set.attributes.screenshotDisplayType ?? '';
      const family = type.startsWith('APP_IPHONE') ? 'iphone' : type.startsWith('APP_IPAD') ? 'ipad' : null;
      if (!family) continue;
      const { items: shots } = await all(`/v1/appScreenshotSets/${set.id}/appScreenshots`);
      families[family] += shots.filter((s) => s.attributes.assetDeliveryState?.state === 'COMPLETE').length;
    }
  }
  if (!families.iphone || !families.ipad) {
    throw new Error(`screenshots incomplete (iPhone ${families.iphone}, iPad ${families.ipad} processed); refusing to submit`);
  }
  console.log(`screenshots carried over: iPhone ${families.iphone}, iPad ${families.ipad} processed`);
  return localizations;
}

async function enforceReleaseSettings(storeVersion) {
  if (storeVersion.attributes.releaseType !== 'AFTER_APPROVAL') {
    await api('PATCH', `/v1/appStoreVersions/${storeVersion.id}`, {
      data: { type: 'appStoreVersions', id: storeVersion.id, attributes: { releaseType: 'AFTER_APPROVAL' } },
    });
    console.log('release type set to AFTER_APPROVAL');
  }
  await cancelPlannedRelease(storeVersion.id);
}

async function cancelPlannedRelease(versionId) {
  const phased = await optionalResource(`/v1/appStoreVersions/${versionId}/appStoreVersionPhasedRelease`);
  if (!phased) return;
  if (phased.attributes.phasedReleaseState !== 'INACTIVE') throw new Error('unexpected phased release state');
  await api('DELETE', `/v1/appStoreVersionPhasedReleases/${phased.id}`);
  console.log('cancelled planned phased release');
}

async function optionalResource(path) {
  try {
    return (await api('GET', path)).data;
  } catch (error) {
    if (error.status !== 404) throw error;
    return null;
  }
}

async function reviewItems(id) {
  const { items } = await all(`/v1/reviewSubmissions/${id}/items?include=appStoreVersion`);
  return items;
}

async function submissionsWithItems(appId) {
  const { items: submissions } = await all(`/v1/apps/${appId}/reviewSubmissions?filter[platform]=IOS&limit=50`);
  const result = [];
  for (const submission of submissions) {
    const items = await reviewItems(submission.id);
    if (!submission.attributes.submittedDate && submission.attributes.state !== 'READY_FOR_REVIEW' &&
        items.some(item => itemVersion(item))) {
      throw new Error('app-version review has no submission date; check App Store Connect');
    }
    result.push({ submission, items });
  }
  return result;
}

/** Cadence counts app-version submissions only, not events or pages. */
function lastAppVersionSubmissionAt(submissionsWithItems) {
  let latest = null;
  for (const { submission, items } of submissionsWithItems) {
    if (!submission.attributes.submittedDate) continue;
    if (!items.length) throw new Error('submitted review has no items; cannot establish cadence');
    if (!items.map(itemVersion).some(Boolean)) continue;
    const at = Date.parse(submission.attributes.submittedDate);
    if (!Number.isFinite(at)) throw new Error('invalid app-version submission date');
    if (latest === null || at > latest) latest = at;
  }
  return latest;
}

async function submit(app, version, build, text, versions, storeVersion, draft) {
  if (!storeVersion) {
    const previous = versions
      .filter((v) => v.attributes.copyright)
      .sort((a, b) => compareVersions(b.attributes.versionString, a.attributes.versionString))[0];
    const created = await api('POST', '/v1/appStoreVersions', {
      data: {
        type: 'appStoreVersions',
        attributes: {
          platform: 'IOS',
          versionString: version,
          copyright: previous?.attributes.copyright ?? 'Evyatar Alush',
          releaseType: 'AFTER_APPROVAL',
        },
        relationships: { app: { data: { type: 'apps', id: app.id } } },
      },
    });
    storeVersion = created.data;
    saveReceipt(version, storeVersion.id, build.id);
    console.log(`created store version ${version}`);
  }

  // Once an item exists, retry only the final submission. The build and
  // listing are already staged, even if a newer main build has arrived.
  await enforceReleaseSettings(storeVersion);
  if (!draft?.items.length) {
    const localizations = await verifyScreenshots(storeVersion.id);
    for (const localization of localizations) {
      await api('PATCH', `/v1/appStoreVersionLocalizations/${localization.id}`, {
        data: { type: 'appStoreVersionLocalizations', id: localization.id, attributes: { whatsNew: text } },
      });
    }
    await api('PATCH', `/v1/appStoreVersions/${storeVersion.id}/relationships/build`, {
      data: { type: 'builds', id: build.id },
    });
  }

  let submission = draft?.submission;
  if (!submission) {
    const created = await api('POST', '/v1/reviewSubmissions', {
      data: {
        type: 'reviewSubmissions',
        attributes: { platform: 'IOS' },
        relationships: { app: { data: { type: 'apps', id: app.id } } },
      },
    });
    submission = created.data;
    saveReceipt(version, storeVersion.id, build.id, submission.id);
  }
  if (!draft?.items.length) {
    await api('POST', '/v1/reviewSubmissionItems', {
      data: {
        type: 'reviewSubmissionItems',
        relationships: {
          reviewSubmission: { data: { type: 'reviewSubmissions', id: submission.id } },
          appStoreVersion: { data: { type: 'appStoreVersions', id: storeVersion.id } },
        },
      },
    });
  }
  const items = await reviewItems(submission.id);
  if (items.length !== 1 || itemVersion(items[0]) !== storeVersion.id) throw new Error('review items changed before submission');
  const attached = await optionalResource(`/v1/appStoreVersions/${storeVersion.id}/build`);
  if (attached?.id !== build.id) throw new Error('selected build changed before submission');
  await api('PATCH', `/v1/reviewSubmissions/${submission.id}`, {
    data: { type: 'reviewSubmissions', id: submission.id, attributes: { submitted: true } },
  });
  // Confirm Apple recorded the submission before the repo bump is owed.
  const confirmed = (await api('GET', `/v1/reviewSubmissions/${submission.id}`)).data;
  if (confirmed.id !== submission.id || !Number.isFinite(Date.parse(confirmed.attributes.submittedDate))) {
    throw new Error(`submission ${submission.id} has no submittedDate after submitting; not bumping, next run will resume the draft`);
  }
  console.log(`submitted version ${version} build ${build.attributes.version} for review at ${confirmed.attributes.submittedDate}; it releases automatically on approval`);
}

async function main() {
  if (!DRY_RUN && process.env.AH_AUTO_RELEASE !== '1') {
    console.log('AH_AUTO_RELEASE is not 1, skipping. Set the repository variable AH_AUTO_RELEASE=1 to enable.');
    return;
  }
  if (!Number.isFinite(INTERVAL_DAYS) || INTERVAL_DAYS <= 0) throw new Error('invalid release interval');
  const version = repoVersion();
  planBump(version);
  const [app] = (await api('GET', `/v1/apps?filter[bundleId]=${BUNDLE_ID}`)).data
    .filter((a) => a.attributes.bundleId === BUNDLE_ID);
  if (!app) throw new Error(`no app with bundle ID ${BUNDLE_ID}`);

  const { items: versions } = await all(`/v1/apps/${app.id}/appStoreVersions?filter[platform]=IOS&limit=200`);
  const knownSubmissions = await submissionsWithItems(app.id);
  const lastSubmittedAt = lastAppVersionSubmissionAt(knownSubmissions);
  const summary = versions
    .map((v) => `${v.attributes.versionString}:${v.attributes.appVersionState ?? v.attributes.appStoreState}`)
    .join(' ');
  console.log(`repo ${version}, store versions [${summary}], last app-version submission ${lastSubmittedAt ? new Date(lastSubmittedAt).toISOString() : 'never'}`);

  if (lastSubmittedAt === null && versions.some(v => ['live', 'submitted', 'past'].includes(classifyVersion(v)))) {
    throw new Error('no app-version submission date found for an existing release; verify Apple history');
  }
  const decision = decide({
    repoVersion: version, versions, lastSubmittedAt,
    now: Date.now(), intervalDays: INTERVAL_DAYS, force: FORCE,
  });
  console.log(`${decision.action}: ${decision.reason}`);

  if (decision.action === 'skip') return;
  if (decision.action === 'stop') throw new Error(decision.reason);
  if (decision.action === 'bump') {
    // A submission confirmed on an earlier run whose tagging failed (or
    // predates tagging): the receipt names the build, so its source commit
    // can still be tagged exactly. Without a receipt the submission was a
    // person's, and only they know which build went up.
    const receipt = readReceipt(version);
    if (receipt && !DRY_RUN) {
      const build = await latestBuild(app.id, version, receipt);
      if (build) tagRelease(version, build.sourceCommitSha);
    }
    return owedBump(version);
  }

  const text = whatsNew(version);
  const storeVersion = versions.find(v => v.attributes.versionString === version);
  const receipt = readReceipt(version);
  if (!storeVersion && receipt) throw new Error('recorded store draft is missing');
  const draft = storeVersion ? findOwnDraft(knownSubmissions, storeVersion.id, receipt) : null;
  if (storeVersion) {
    const ready = (storeVersion.attributes.appVersionState ?? storeVersion.attributes.appStoreState) === 'READY_FOR_REVIEW';
    if (ready !== Boolean(draft?.items.length)) throw new Error('inconsistent review draft state');
    const attached = await optionalResource(`/v1/appStoreVersions/${storeVersion.id}/build`);
    if (attached ? fingerprint(attached.id) !== receipt.build : ready) throw new Error('draft build changed');
    if (ready && storeVersion.attributes.releaseType !== 'AFTER_APPROVAL') throw new Error('draft release settings changed');
  }
  const build = await latestBuild(app.id, version, receipt);
  if (!build) {
    if (receipt) throw new Error('the recorded build is no longer eligible');
    console.log(`no eligible main-branch build carries ${version} yet; waiting for the next build`);
    return;
  }
  console.log(`selected eligible main build for ${version}: ${build.attributes.version}, uploaded ${build.attributes.uploadedDate}`);
  if (DRY_RUN) {
    const existing = versions.find((v) => v.attributes.versionString === version)
      ?? versions.sort((a, b) => compareVersions(b.attributes.versionString, a.attributes.versionString))[0];
    if (existing) await verifyScreenshots(existing.id);
    console.log(`dry run: would ${decision.resume ? 'resume the draft and submit' : 'submit'} ${version} build ${build.attributes.version}, tag ios/v${version} at ${build.sourceCommitSha?.slice(0, 8) ?? 'its source commit'}, then push the bump to ${bumpPatch(version)} on a branch`);
    if (!draft?.items.length) console.log(`dry run: what's new would be:\n${text}`);
    return;
  }
  await submit(app, version, build, text, versions, storeVersion, draft);
  tagRelease(version, build.sourceCommitSha);
  owedBump(version);
}

// By the real path of both: through a symlinked folder they differ, and the script did nothing and exited 0.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
