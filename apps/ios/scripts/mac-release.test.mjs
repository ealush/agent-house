import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The whole script, called directly as the workflow and mise call it, with every tool of Apple's,
// git and gh played by a stand-in that notes how it was called. Runs on Linux too.
const tools = {
  uname: 'echo Darwin',
  xcodebuild: `while [ $# -gt 0 ]; do case "$1" in
    -exportPath) mkdir -p "$2/AgentHubNative.app";;
    -exportOptionsPlist) cp "$2" "$PLAYED/export.plist";;
  esac; shift; done`,
  codesign: '', ditto: 'cp -R "$1" "$2"', hdiutil: 'for last; do :; done; echo dmg > "$last"', xcrun: '',
  PlistBuddy: 'echo 1.1.7',
  // Not in the same folder on every Linux.
  shasum: 'echo "feedc0de  $3"',
  git: '[ "$1" = rev-parse ] && echo abc123; exit 0',
  // RELEASED: the files the tag's release has, or what gh says when it can't be asked.
  gh: `[ "$2" = view ] || exit 0
    case "\${RELEASED:-}" in
      '') echo 'release not found' >&2; exit 1;;
      error*) echo "$RELEASED" >&2; exit 1;;
      *) printf '%s\\n' $RELEASED;;
    esac`,
};

function mac(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ah-mac-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const folder of ['scripts', 'Config', 'bin', 'AgentHubNative.xcodeproj']) mkdirSync(join(dir, folder));
  const from = new URL('./mac-release.sh', import.meta.url);
  const script = join(dir, 'scripts/mac-release.sh');
  // PlistBuddy is called by its full path, which Linux doesn't have.
  writeFileSync(script, readFileSync(from, 'utf8').replaceAll('/usr/libexec/PlistBuddy', 'PlistBuddy'));
  chmodSync(script, statSync(from).mode);
  writeFileSync(join(dir, 'project.yml'), '        MARKETING_VERSION: 1.1.7\n');
  writeFileSync(join(dir, 'AgentHubNative.xcodeproj/project.pbxproj'), '');
  writeFileSync(join(dir, 'scripts/bootstrap.sh'), '#!/bin/sh\n', { mode: 0o755 });
  writeFileSync(join(dir, 'Config/Base.xcconfig'), 'DEVELOPMENT_TEAM = TEAM\n');
  for (const [name, does] of Object.entries(tools)) {
    writeFileSync(join(dir, 'bin', name), `#!/bin/bash\nprintf '%s\\n' "${name} $*" >> "$PLAYED/calls"\n${does}\n`, { mode: 0o755 });
  }
  return (args, env = {}) => {
    rmSync(join(dir, 'calls'), { force: true });
    const run = spawnSync(script, args, {
      encoding: 'utf8',
      env: { PATH: `${join(dir, 'bin')}:/usr/bin:/bin`, HOME: dir, TMPDIR: dir, PLAYED: dir, NOTARY_PROFILE: 'played', ...env },
    });
    assert.equal(run.error, undefined, String(run.error));
    const calls = existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8').split('\n') : [];
    return {
      status: run.status, log: run.stdout + run.stderr, calls,
      archive: calls.find(call => call.startsWith('xcodebuild archive')),
      export: calls.find(call => call.startsWith('xcodebuild -exportArchive')),
      plist: () => readFileSync(join(dir, 'export.plist'), 'utf8'),
    };
  };
}

const signing = { MAC_SIGN_IDENTITY: 'Developer ID Application: Someone', MAC_PROVISIONING_PROFILE_SPECIFIER: 'A profile' };

test('a version main has left behind is refused in plain words, before anything is built', t => {
  const late = mac(t)(['--tag', 'mac/v1.1.6', '--publish'], signing);
  assert.equal(late.status, 2, late.log);
  assert.match(late.log, /Can't release mac\/v1\.1\.6 from this commit: the app here is 1\.1\.7\./);
  assert.match(late.log, /tag the last commit whose project\.yml says 1\.1\.6/);
  assert.equal(late.archive, undefined);
});

test('signed by hand, no Apple Account is asked for, and only the app is given the profile', t => {
  const run = mac(t)(['--tag', 'mac/v1.1.7', '--publish'], { ...signing, MAC_PUSH: '1' });
  assert.equal(run.status, 0, run.log);
  assert.match(run.archive, / CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=Developer ID Application: Someone AH_MAC_PROFILE=A profile /);
  assert.match(run.archive, / AH_MAC_ENTITLEMENTS=Config\/AgentHubNative-macOS-push\.entitlements/);
  // As build settings of their own these reach the Mac bridge and the packages' bundles too.
  assert.doesNotMatch(run.archive, /-allowProvisioningUpdates|PROVISIONING_PROFILE_SPECIFIER|CODE_SIGN_ENTITLEMENTS/);
  assert.doesNotMatch(run.export, /-allowProvisioningUpdates/);
  assert.match(run.plist(), /<string>manual<\/string>[\s\S]*Developer ID Application: Someone[\s\S]*A profile/);
  assert.ok(run.calls.some(call => call.startsWith('xcrun notarytool submit')), run.calls.join('\n'));
  assert.ok(run.calls.some(call => call.startsWith('gh release create mac/v1.1.7 ') && call.includes('--target abc123')), run.calls.join('\n'));
  assert.ok(run.calls.some(call => call.includes('**SHA-256:** `feedc0de`')), run.calls.join('\n'));
  // The README's and the site's link has no version in it, so each release carries that name too.
  assert.ok(run.calls.some(call => /^gh release create .*\/Agent-House-1\.1\.7\.dmg .*\/Agent-House\.dmg /.test(call)), run.calls.join('\n'));
});

test("without them the export asks Xcode for the signing, and the tag is the app's version", t => {
  // The one the app is signed with is read off it.
  const run = mac(t)(['--publish'], { MAC_SIGN_IDENTITY: signing.MAC_SIGN_IDENTITY });
  assert.equal(run.status, 0, run.log);
  assert.match(run.archive, /-allowProvisioningUpdates/);
  assert.match(run.export, /-allowProvisioningUpdates/);
  assert.match(run.plist(), /<string>automatic<\/string>/);
  assert.ok(run.calls.some(call => call.startsWith('gh release create mac/v1.1.7 ')));
});

test("a release that has its DMG keeps it: its tag builds nothing, and only --replace puts another there", t => {
  const release = mac(t);
  const out = { ...signing, RELEASED: 'Agent-House-1.1.7.dmg Agent-House-1.1.7.dmg.sha256 Agent-House.dmg' };
  const sent = run => run.calls.filter(call => /^gh release (create|upload) /.test(call));
  for (const args of [['--tag', 'mac/v1.1.7', '--publish'], ['--publish']]) {
    const again = release(args, out);
    assert.equal(again.status, 0, again.log);
    assert.match(again.log, /mac\/v1\.1\.7 already has its Agent-House-1\.1\.7\.dmg/);
    assert.equal(again.archive, undefined);
    assert.deepEqual(sent(again), []);
  }
  const replaced = release(['--tag', 'mac/v1.1.7', '--publish', '--replace'], out);
  assert.equal(replaced.status, 0, replaced.log);
  assert.match(sent(replaced).join('\n'), /^gh release upload mac\/v1\.1\.7 .* --clobber$/);
  // One made by hand with nothing in it yet is filled.
  const empty = release(['--publish'], { ...signing, RELEASED: 'notes.txt' });
  assert.equal(empty.status, 0, empty.log);
  assert.match(sent(empty).join('\n'), /^gh release upload mac\/v1\.1\.7 /);
});

test("when GitHub can't say whether the release has its DMG, nothing is built or sent", t => {
  const run = mac(t)(['--publish'], { ...signing, RELEASED: 'error connecting to api.github.com' });
  assert.equal(run.status, 1, run.log);
  assert.match(run.log, /error connecting to api\.github\.com/);
  assert.equal(run.archive, undefined);
});

test('the workflow replaces a DMG only when its box is ticked, never for a tag', t => {
  const workflow = readFileSync(new URL('../../../.github/workflows/mac-release.yml', import.meta.url), 'utf8');
  const step = workflow.match(/- name: Build, sign, notarize, and package DMG[\s\S]*?run: \|\n([\s\S]*?)\n\n/)[1];
  const dir = mkdtempSync(join(tmpdir(), 'ah-mac-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'apps/ios/scripts'), { recursive: true });
  writeFileSync(join(dir, 'apps/ios/scripts/mac-release.sh'), '#!/bin/sh\necho "${*:-called with:}"\n', { mode: 0o755 });
  const asked = env => spawnSync('/bin/bash', ['-c', step], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, GITHUB_REF_NAME: 'mac/v1.1.7', INPUT_TAG: '', INPUT_PUBLISH: '', INPUT_PRERELEASE: '', INPUT_REPLACE: '', ...env } }).stdout.trim();
  assert.equal(asked({ EVENT: 'push' }), '--tag mac/v1.1.7 --publish');
  // With nothing ticked there are no options at all: bash 3.2, a Mac's own, calls an empty list unbound.
  assert.equal(asked({ EVENT: 'workflow_dispatch', INPUT_PUBLISH: 'false' }), 'called with:');
  // Newer ones don't, so on Linux the line itself is read.
  assert.doesNotMatch(step.replaceAll('${args[@]+"${args[@]}"}', ''), /\$\{args\[@\]\}/);
  assert.equal(asked({ EVENT: 'workflow_dispatch', INPUT_PUBLISH: 'true', INPUT_REPLACE: 'false' }), '--publish');
  assert.equal(asked({ EVENT: 'workflow_dispatch', INPUT_PUBLISH: 'true', INPUT_REPLACE: 'true' }), '--publish --replace');
});
