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
// Merging the workflow therefore arms nothing; set the repository
// variable AH_AUTO_RELEASE to 1 after a dry run looks right.
//
// The version in apps/ios/project.yml is always the next release. Each
// run decides from App Store Connect's own state, and is built to be
// killed at any point and rerun six hours later, converging on exactly
// one submission and exactly one repo patch bump:
//
//   - Repo version submitted or live: the bump is owed. Bump
//     MARKETING_VERSION by one patch in project.yml and stop; the
//     workflow commits it, so TestFlight builds move to the next patch
//     and never bounce off a closed train.
//   - Repo version sitting in an unsubmitted draft (a previous run died
//     after creating it): resume that exact draft, submit it, then bump.
//     A draft is never mistaken for a submission.
//   - Another version submitted: skip. Apple reviews one at a time.
//   - A rejected version anywhere: stop and fail loudly. Rejection
//     recovery is a human decision, not automation.
//   - Last app-version submission under AH_RELEASE_INTERVAL_DAYS ago
//     (default 3): skip. --force skips only this check.
//   - Otherwise submit the latest processed, App-Store-eligible iOS
//     build carrying the repo version that a successful Xcode Cloud run
//     produced from refs/heads/main. Branch, tag, PR, macOS and
//     internal-only builds never ship. Automatic release on approval,
//     no phased release, What's New from apps/ios commit titles since
//     the last submission, screenshots verified per device family.
//     Then bump the patch version in the repo in the same run.
//
// Exit 0 on every skip. Non-zero on a real API, auth or state error, so
// a red workflow run always means something needs a human.
import { createPrivateKey, sign } from 'node:crypto';
import { execSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BUNDLE_ID = 'dev.ealush.ah.native';
const API = 'https://api.appstoreconnect.apple.com';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PROJECT_YML = join(ROOT, 'apps', 'ios', 'project.yml');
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

/** What's New must be plain ASCII: Apple rejects anything else. */
export function sanitizeWhatsNewLine(line) {
  return line
    .replace(/\s*\(#\d+\)\s*$/, '')
    .replace(/…/g, '...')
    .replace(/[—–]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function whatsNewFromTitles(titles, maxLines = 18, maxChars = 3500) {
  const seen = new Set();
  const lines = [];
  for (const title of titles) {
    const clean = sanitizeWhatsNewLine(title);
    if (!clean || seen.has(clean)) continue;
    if (/^bump store version/i.test(clean)) continue;
    seen.add(clean);
    lines.push(`- ${clean}`);
    if (lines.length >= maxLines) break;
  }
  if (!lines.length) return 'Bug fixes and improvements.';
  let text = lines.join('\n');
  while (text.length > maxChars && lines.length > 1) {
    lines.pop();
    text = lines.join('\n');
  }
  return text.slice(0, maxChars);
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
    'PENDING_APPLE_RELEASE', 'PROCESSING_FOR_DISTRIBUTION'].includes(state)) return 'submitted';
  if (['READY_FOR_REVIEW', 'PREPARE_FOR_SUBMISSION'].includes(state)) return 'draft';
  if (['REJECTED', 'METADATA_REJECTED', 'DEVELOPER_REJECTED', 'INVALID_BINARY',
    'WAITING_FOR_EXPORT_COMPLIANCE'].includes(state)) return 'blocked';
  return 'unknown';
}

export function decide({ repoVersion, versions, lastSubmittedAt, now, intervalDays, force }) {
  const byClass = (kind) => versions.filter((v) => classifyVersion(v) === kind);
  const blocked = byClass('blocked');
  if (blocked.length) {
    const v = blocked[0];
    return { action: 'stop', reason: `version ${v.attributes.versionString} is ${v.attributes.appVersionState ?? v.attributes.appStoreState}; rejection recovery is a human decision` };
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
  if (mineClass === 'draft') {
    return { action: 'submit', resume: true, reason: `${repoVersion} is an unsubmitted draft from an earlier run; resuming it` };
  }
  const otherDraft = byClass('draft').find((v) => v.attributes.versionString !== repoVersion);
  if (otherDraft) {
    return { action: 'stop', reason: `version ${otherDraft.attributes.versionString} is an unsubmitted draft this automation did not create; leaving it alone` };
  }
  if (!force && lastSubmittedAt != null && now - lastSubmittedAt < intervalDays * 86400000) {
    const days = ((now - lastSubmittedAt) / 86400000).toFixed(1);
    return { action: 'skip', reason: `last submission was ${days} days ago, under the ${intervalDays} day interval` };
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
  const mainBuildIds = new Set();
  for (const run of runs) {
    if (run.attributes?.isPullRequestBuild) continue;
    if (run.attributes?.executionProgress !== 'COMPLETE') continue;
    if (run.attributes?.completionStatus !== 'SUCCEEDED') continue;
    const ref = refsById.get(run.relationships?.sourceBranchOrTag?.data?.id);
    if (ref?.attributes?.canonicalName !== 'refs/heads/main') continue;
    for (const build of run.relationships?.builds?.data ?? []) mainBuildIds.add(build.id);
  }
  return candidates.find((build) => mainBuildIds.has(build.id)) ?? null;
}

export function eligibleBuild(build, preReleaseById, version) {
  if (build.attributes.expired) return false;
  if (build.attributes.processingState !== 'VALID') return false;
  if (build.attributes.buildAudienceType !== 'APP_STORE_ELIGIBLE') return false;
  const preRelease = preReleaseById.get(build.relationships?.preReleaseVersion?.data?.id);
  return preRelease?.attributes.version === version && preRelease?.attributes.platform === 'IOS';
}

/**
 * Find the unsubmitted review submission that belongs to this version:
 * exactly one item, and that item is this app version. Anything else
 * is somebody else's draft and is never touched.
 */
export function findOwnDraft(submissionsWithItems, versionId) {
  for (const { submission, items } of submissionsWithItems) {
    if (submission.attributes.submittedDate) continue;
    if (items.length !== 1) continue;
    const item = items[0];
    if (item.relationships?.appStoreVersion?.data?.id === versionId) return submission;
  }
  return null;
}

function repoVersion() {
  const yml = readFileSync(PROJECT_YML, 'utf8');
  const versions = [...yml.matchAll(/MARKETING_VERSION:\s*(\d+\.\d+(?:\.\d+)?)/g)].map((m) => m[1]);
  if (!versions.length) throw new Error(`no MARKETING_VERSION in ${PROJECT_YML}`);
  if (new Set(versions).size !== 1) throw new Error(`MARKETING_VERSION disagrees across targets: ${versions.join(', ')}`);
  return versions[0];
}

/** Compute and validate the bump without writing, before any Apple mutation. */
function planBump(from) {
  const to = bumpPatch(from);
  const yml = readFileSync(PROJECT_YML, 'utf8');
  const next = yml.replaceAll(`MARKETING_VERSION: ${from}`, `MARKETING_VERSION: ${to}`);
  const count = next.split(`MARKETING_VERSION: ${to}`).length - 1;
  if (count < 3) throw new Error(`expected at least 3 targets at ${from}, would bump ${count}`);
  return { to, next, count };
}

function bumpRepoVersion(from) {
  const { to, next, count } = planBump(from);
  if (!DRY_RUN) writeFileSync(PROJECT_YML, next);
  console.log(`${DRY_RUN ? 'dry run: would bump' : 'bumped'} project.yml ${from} -> ${to} (${count} targets)`);
  return to;
}

function output(name, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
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
  const response = await fetch(path.startsWith('http') ? path : API + path, {
    method,
    headers: { Authorization: `Bearer ${bearer()}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  const json = text ? JSON.parse(text) : {};
  if (!response.ok) {
    const why = (json.errors ?? []).map((e) => `${e.title}: ${e.detail}`).join('; ') || text;
    throw new Error(`${method} ${path} -> ${response.status} ${why}`);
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

async function latestBuild(appId, version) {
  const buildsPage = await all(`/v1/builds?filter[app]=${appId}&filter[processingState]=VALID&sort=-uploadedDate&limit=200&include=preReleaseVersion`);
  const preReleaseById = new Map(buildsPage.included.map((i) => [i.id, i]));
  const candidates = buildsPage.items.filter((build) => eligibleBuild(build, preReleaseById, version));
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

function whatsNew(lastSubmittedAt) {
  try {
    const since = lastSubmittedAt ? `--since=${new Date(lastSubmittedAt).toISOString()}` : '-n 50';
    const titles = execSync(`git log ${since} --pretty=format:%s -- apps/ios`, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\n').map((l) => l.trim()).filter(Boolean);
    return whatsNewFromTitles(titles);
  } catch {
    return 'Bug fixes and improvements.';
  }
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
  try {
    const phased = (await api('GET', `/v1/appStoreVersions/${storeVersion.id}/appStoreVersionPhasedRelease`)).data;
    if (phased && phased.attributes.phasedReleaseState === 'ACTIVE') {
      await api('PATCH', `/v1/appStoreVersionPhasedReleases/${phased.id}`, {
        data: { type: 'appStoreVersionPhasedReleases', id: phased.id, attributes: { phasedReleaseState: 'INACTIVE' } },
      });
      console.log('phased release deactivated');
    }
  } catch (error) {
    if (!String(error.message).includes('404')) throw error;
  }
}

async function submissionsWithItems(appId) {
  const { items: submissions } = await all(`/v1/apps/${appId}/reviewSubmissions?filter[platform]=IOS&limit=50`);
  const result = [];
  for (const submission of submissions) {
    const { items } = await all(`/v1/reviewSubmissions/${submission.id}/items`);
    result.push({ submission, items });
  }
  return result;
}

/** Cadence counts app-version submissions only, not events or pages. */
function lastAppVersionSubmissionAt(submissionsWithItems) {
  let latest = null;
  for (const { submission, items } of submissionsWithItems) {
    if (!submission.attributes.submittedDate) continue;
    if (!items.some((item) => item.relationships?.appStoreVersion?.data?.id)) continue;
    const at = Date.parse(submission.attributes.submittedDate);
    if (at && (!latest || at > latest)) latest = at;
  }
  return latest;
}

async function submit(app, version, build, lastSubmittedAt, versions, knownSubmissions) {
  planBump(version); // validate the repo bump before mutating anything at Apple
  let storeVersion = versions.find((v) => v.attributes.versionString === version && classifyVersion(v) === 'draft');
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
    console.log(`created store version ${version} (${storeVersion.id}), automatic release on approval`);
  } else {
    console.log(`resuming draft store version ${version} (${storeVersion.id})`);
  }

  await enforceReleaseSettings(storeVersion);
  const localizations = await verifyScreenshots(storeVersion.id);
  const text = whatsNew(lastSubmittedAt);
  for (const localization of localizations) {
    await api('PATCH', `/v1/appStoreVersionLocalizations/${localization.id}`, {
      data: { type: 'appStoreVersionLocalizations', id: localization.id, attributes: { whatsNew: text } },
    });
  }
  if (!localizations.length) {
    await api('POST', '/v1/appStoreVersionLocalizations', {
      data: {
        type: 'appStoreVersionLocalizations',
        attributes: { locale: 'en-US', whatsNew: text },
        relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: storeVersion.id } } },
      },
    });
  }
  console.log(`what's new set on ${Math.max(localizations.length, 1)} localization(s) (${text.length} chars)`);

  await api('PATCH', `/v1/appStoreVersions/${storeVersion.id}/relationships/build`, {
    data: { type: 'builds', id: build.id },
  });
  console.log(`attached build ${build.attributes.version} to version ${version}`);

  let submission = findOwnDraft(knownSubmissions, storeVersion.id);
  if (submission) {
    console.log(`resuming own unsubmitted draft (${submission.id})`);
  } else {
    const created = await api('POST', '/v1/reviewSubmissions', {
      data: {
        type: 'reviewSubmissions',
        attributes: { platform: 'IOS' },
        relationships: { app: { data: { type: 'apps', id: app.id } } },
      },
    });
    submission = created.data;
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
  await api('PATCH', `/v1/reviewSubmissions/${submission.id}`, {
    data: { type: 'reviewSubmissions', id: submission.id, attributes: { submitted: true } },
  });
  // Confirm Apple recorded the submission before the repo bump is owed.
  const confirmed = (await api('GET', `/v1/reviewSubmissions/${submission.id}`)).data;
  if (!confirmed.attributes.submittedDate) {
    throw new Error(`submission ${submission.id} has no submittedDate after submitting; not bumping, next run will resume the draft`);
  }
  console.log(`submitted version ${version} build ${build.attributes.version} for review at ${confirmed.attributes.submittedDate}; it releases automatically on approval`);
}

async function main() {
  if (!DRY_RUN && process.env.AH_AUTO_RELEASE !== '1') {
    console.log('AH_AUTO_RELEASE is not 1, skipping. Set the repository variable AH_AUTO_RELEASE=1 to enable.');
    output('action', 'skip');
    return;
  }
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

  const decision = decide({
    repoVersion: version, versions, lastSubmittedAt,
    now: Date.now(), intervalDays: INTERVAL_DAYS, force: FORCE,
  });
  console.log(`${decision.action}: ${decision.reason}`);
  output('action', decision.action);
  output('version', version);

  if (decision.action === 'skip') return;
  if (decision.action === 'stop') throw new Error(decision.reason);
  if (decision.action === 'bump') {
    output('next_version', bumpRepoVersion(version));
    return;
  }

  const build = await latestBuild(app.id, version);
  if (!build) {
    console.log(`no eligible main-branch build carries ${version} yet; waiting for the next build`);
    output('action', 'skip');
    return;
  }
  console.log(`latest eligible main build for ${version}: ${build.attributes.version}, uploaded ${build.attributes.uploadedDate}`);
  if (DRY_RUN) {
    const existing = versions.find((v) => v.attributes.versionString === version)
      ?? versions.sort((a, b) => compareVersions(b.attributes.versionString, a.attributes.versionString))[0];
    if (existing) await verifyScreenshots(existing.id);
    console.log(`dry run: would ${decision.resume ? 'resume the draft and submit' : 'submit'} ${version} build ${build.attributes.version}, then bump the repo to ${bumpPatch(version)}`);
    console.log(`dry run: what's new would be:\n${whatsNew(lastSubmittedAt)}`);
    return;
  }
  await submit(app, version, build, lastSubmittedAt, versions, knownSubmissions);
  output('next_version', bumpRepoVersion(version));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
