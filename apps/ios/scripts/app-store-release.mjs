#!/usr/bin/env node
// Publish Agent House to the App Store about every three days, hands off.
//
//   node apps/ios/scripts/app-store-release.mjs [--dry-run] [--force]
//
// Run by .github/workflows/app-store-release.yml every six hours. It uses an
// App Store Connect API key (App Manager role), so no sign-in and no
// two-factor code are involved. The key comes from the environment only:
// ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_P8, or ASC_KEY_PATH pointing at
// the .p8 file for a local run. ASC_KEY_P8 is shared with mac-release.yml,
// which stores it base64-encoded, so both the raw .p8 contents and the
// base64 form are accepted here.
//
// The version in apps/ios/project.yml is always the next release. Each run:
//   1. If that version is already in review or already live, the repo bump
//      is owed: bump MARKETING_VERSION by one patch in project.yml and stop.
//      The workflow commits the bump, so TestFlight builds move to the next
//      patch and never bounce off a closed train.
//   2. If another version is in review, stop. Apple reviews one at a time.
//   3. If the last submission was under AH_RELEASE_INTERVAL_DAYS ago
//      (default 3), stop. --force skips only this check.
//   4. Otherwise submit the latest processed TestFlight build carrying the
//      repo version: create or reuse the store version (automatic release
//      on approval, no phased release), set What's New from commit titles
//      since the last submission, verify screenshots carried over, attach
//      the build, submit for review, then bump project.yml by one patch.
//      The workflow commits that bump in the same run.
//
// A rejection stops the chain on purpose: the next run sees no version in
// review, waits out the interval from the rejected submission, and submits
// the then-current patch version with whatever fixes landed. The workflow
// run that submitted is green either way; Apple's rejection mail is the
// signal, as before.
//
// Exit 0 on every skip. Non-zero only on a real API, auth or state error,
// so a red workflow run always means something needs a human.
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
 * The build to submit must come from main. A branch build can carry the
 * same marketing version and be newer, so candidates (processed builds
 * with the repo version) are intersected with the builds Xcode Cloud
 * produced from the main branch, newest first.
 */
export function selectMainBuild(candidates, runs, refsById) {
  const mainBuildIds = new Set();
  for (const run of runs) {
    if (run.attributes?.isPullRequestBuild) continue;
    const ref = refsById.get(run.relationships?.sourceBranchOrTag?.data?.id);
    if (ref?.attributes?.name !== 'main') continue;
    for (const build of run.relationships?.builds?.data ?? []) mainBuildIds.add(build.id);
  }
  return candidates.find((build) => mainBuildIds.has(build.id)) ?? null;
}

export function decide({ repoVersion, liveVersion, inFlightVersion, lastSubmittedAt, now, intervalDays, force }) {
  if (inFlightVersion === repoVersion || liveVersion === repoVersion) {
    return { action: 'bump', reason: `${repoVersion} is ${inFlightVersion === repoVersion ? 'in review' : 'live'}, so the repo bump is owed` };
  }
  if (inFlightVersion) {
    return { action: 'skip', reason: `${inFlightVersion} is still in review` };
  }
  if (!force && lastSubmittedAt != null && now - lastSubmittedAt < intervalDays * 86400000) {
    const days = ((now - lastSubmittedAt) / 86400000).toFixed(1);
    return { action: 'skip', reason: `last submission was ${days} days ago, under the ${intervalDays} day interval` };
  }
  return { action: 'submit', reason: `nothing in review and the ${intervalDays} day interval has passed` };
}

function repoVersion() {
  const yml = readFileSync(PROJECT_YML, 'utf8');
  const versions = [...yml.matchAll(/MARKETING_VERSION:\s*(\d+\.\d+(?:\.\d+)?)/g)].map((m) => m[1]);
  if (!versions.length) throw new Error(`no MARKETING_VERSION in ${PROJECT_YML}`);
  if (new Set(versions).size !== 1) throw new Error(`MARKETING_VERSION disagrees across targets: ${versions.join(', ')}`);
  return versions[0];
}

function bumpRepoVersion(from) {
  const to = bumpPatch(from);
  const yml = readFileSync(PROJECT_YML, 'utf8');
  const next = yml.replaceAll(`MARKETING_VERSION: ${from}`, `MARKETING_VERSION: ${to}`);
  const count = next.split(`MARKETING_VERSION: ${to}`).length - 1;
  if (count < 3) throw new Error(`expected at least 3 targets at ${from}, bumped ${count}`);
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
  for (let next = path; next;) {
    const page = await api('GET', next);
    items.push(...page.data);
    next = page.links?.next;
  }
  return items;
}

const IN_FLIGHT = ['READY_FOR_REVIEW', 'WAITING_FOR_REVIEW', 'IN_REVIEW', 'PENDING_DEVELOPER_RELEASE', 'PENDING_APPLE_RELEASE'];

async function latestBuild(appId, version) {
  const page = await api('GET', `/v1/builds?filter[app]=${appId}&filter[processingState]=VALID&sort=-uploadedDate&limit=30&include=preReleaseVersion`);
  const preRelease = new Map((page.included ?? []).map((i) => [i.id, i.attributes.version]));
  const candidates = page.data.filter((build) => !build.attributes.expired
    && preRelease.get(build.relationships?.preReleaseVersion?.data?.id) === version);
  if (!candidates.length) return null;
  // Provenance: only a build Xcode Cloud produced from main may ship.
  const product = (await api('GET', `/v1/apps/${appId}/ciProduct`)).data;
  const runsPage = await api('GET', `/v1/ciProducts/${product.id}/buildRuns?sort=-number&limit=50&include=sourceBranchOrTag,builds`);
  const refsById = new Map((runsPage.included ?? [])
    .filter((i) => i.type === 'scmGitReferences')
    .map((i) => [i.id, i]));
  const build = selectMainBuild(candidates, runsPage.data, refsById);
  if (!build) {
    console.log(`${candidates.length} processed build(s) carry ${version}, but none came from main; refusing to ship a branch build`);
  }
  return build;
}

function whatsNew(lastSubmittedAt) {
  try {
    const since = lastSubmittedAt ? `--since=${new Date(lastSubmittedAt).toISOString()}` : '-n 50';
    const titles = execSync(`git log ${since} --pretty=format:%s`, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\n').map((l) => l.trim()).filter(Boolean);
    return whatsNewFromTitles(titles);
  } catch {
    return 'Bug fixes and improvements.';
  }
}

async function verifyScreenshots(versionId) {
  const localizations = await all(`/v1/appStoreVersions/${versionId}/appStoreVersionLocalizations`);
  let total = 0;
  for (const localization of localizations) {
    const sets = await all(`/v1/appStoreVersionLocalizations/${localization.id}/appScreenshotSets`);
    for (const set of sets) {
      const shots = await all(`/v1/appScreenshotSets/${set.id}/appScreenshots`);
      total += shots.length;
    }
  }
  if (!total) throw new Error('the new version has no screenshots; refusing to submit a blank listing');
  console.log(`screenshots carried over: ${total} across all sets`);
  return localizations;
}

async function submit(app, version, build, lastSubmittedAt, versions) {
  let storeVersion = versions.find((v) => v.attributes.versionString === version && v.attributes.appStoreState === 'PREPARE_FOR_SUBMISSION');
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
    console.log(`reusing store version ${version} in PREPARE_FOR_SUBMISSION (${storeVersion.id})`);
  }

  const localizations = await verifyScreenshots(storeVersion.id);
  const text = whatsNew(lastSubmittedAt);
  const enUS = localizations.find((l) => l.attributes.locale === 'en-US');
  if (enUS) {
    await api('PATCH', `/v1/appStoreVersionLocalizations/${enUS.id}`, {
      data: { type: 'appStoreVersionLocalizations', id: enUS.id, attributes: { whatsNew: text } },
    });
  } else {
    await api('POST', '/v1/appStoreVersionLocalizations', {
      data: {
        type: 'appStoreVersionLocalizations',
        attributes: { locale: 'en-US', whatsNew: text },
        relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: storeVersion.id } } },
      },
    });
  }
  console.log(`what's new set (${text.length} chars)`);

  await api('PATCH', `/v1/appStoreVersions/${storeVersion.id}/relationships/build`, {
    data: { type: 'builds', id: build.id },
  });
  console.log(`attached build ${build.attributes.version} to version ${version}`);

  const submissions = await all(`/v1/apps/${app.id}/reviewSubmissions?filter[platform]=IOS&limit=50`);
  let submission = submissions.find((s) => !s.attributes.submittedDate && s.attributes.state !== 'COMPLETE');
  if (!submission) {
    const created = await api('POST', '/v1/reviewSubmissions', {
      data: {
        type: 'reviewSubmissions',
        attributes: { platform: 'IOS' },
        relationships: { app: { data: { type: 'apps', id: app.id } } },
      },
    });
    submission = created.data;
  }
  await api('POST', '/v1/reviewSubmissionItems', {
    data: {
      type: 'reviewSubmissionItems',
      relationships: {
        reviewSubmission: { data: { type: 'reviewSubmissions', id: submission.id } },
        appStoreVersion: { data: { type: 'appStoreVersions', id: storeVersion.id } },
      },
    },
  });
  await api('PATCH', `/v1/reviewSubmissions/${submission.id}`, {
    data: { type: 'reviewSubmissions', id: submission.id, attributes: { submitted: true } },
  });
  console.log(`submitted version ${version} build ${build.attributes.version} for review; it releases automatically on approval`);
}

async function main() {
  if (process.env.AH_AUTO_RELEASE === '0') {
    console.log('AH_AUTO_RELEASE=0, skipping');
    output('action', 'skip');
    return;
  }
  const version = repoVersion();
  const [app] = (await api('GET', `/v1/apps?filter[bundleId]=${BUNDLE_ID}`)).data
    .filter((a) => a.attributes.bundleId === BUNDLE_ID);
  if (!app) throw new Error(`no app with bundle ID ${BUNDLE_ID}`);

  const versions = (await all(`/v1/apps/${app.id}/appStoreVersions?filter[platform]=IOS&limit=200`));
  const live = versions.find((v) => v.attributes.appStoreState === 'READY_FOR_SALE');
  const inFlight = versions.find((v) => IN_FLIGHT.includes(v.attributes.appStoreState));
  const submissions = await all(`/v1/apps/${app.id}/reviewSubmissions?filter[platform]=IOS&limit=50`);
  const lastSubmittedAt = Math.max(0, ...submissions.map((s) => Date.parse(s.attributes.submittedDate ?? '') || 0)) || null;

  console.log(`repo ${version}, live ${live?.attributes.versionString ?? 'none'}, in review ${inFlight?.attributes.versionString ?? 'none'}, last submission ${lastSubmittedAt ? new Date(lastSubmittedAt).toISOString() : 'never'}`);
  const decision = decide({
    repoVersion: version,
    liveVersion: live?.attributes.versionString ?? null,
    inFlightVersion: inFlight?.attributes.versionString ?? null,
    lastSubmittedAt,
    now: Date.now(),
    intervalDays: INTERVAL_DAYS,
    force: FORCE,
  });
  console.log(`${decision.action}: ${decision.reason}`);
  output('action', decision.action);
  output('version', version);

  if (decision.action === 'skip') return;
  if (decision.action === 'bump') {
    output('next_version', bumpRepoVersion(version));
    return;
  }

  const build = await latestBuild(app.id, version);
  if (!build) {
    console.log(`no processed TestFlight build carries ${version} yet; waiting for the next build`);
    output('action', 'skip');
    return;
  }
  console.log(`latest build for ${version}: ${build.attributes.version}, uploaded ${build.attributes.uploadedDate}`);
  if (DRY_RUN) {
    console.log(`dry run: would submit ${version} build ${build.attributes.version}, then bump the repo to ${bumpPatch(version)}`);
    console.log(`dry run: what's new would be:\n${whatsNew(lastSubmittedAt)}`);
    return;
  }
  await submit(app, version, build, lastSubmittedAt, versions);
  output('next_version', bumpRepoVersion(version));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
