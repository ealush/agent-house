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
  gh: '[ "$2" != view ]',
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
