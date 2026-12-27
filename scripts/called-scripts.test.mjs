import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const modes = new Map(execFileSync('git', ['ls-files', '-s'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 })
  .split('\n').filter(Boolean).map(line => { const [meta, path] = line.split('\t'); return [path, meta.split(' ')[0]]; }));

/** The scripts a file starts by their own path: `scripts/check.sh`, not `node scripts/x.mjs`. */
function called(file) {
  const found = [];
  for (const line of readFileSync(root + file, 'utf8').split('\n')) {
    if (/^\s*#/.test(line)) continue;
    const command = line.replace(/^\s*(?:- )?(?:run\s*[:=]\s*)?/, '');
    for (const part of command.split(/&&|\|\||[;|,[\]]/)) {
      const path = part.trim().match(/^["']?(?:\.\/)?((?:[\w.-]+\/)+[\w.-]+\.(?:sh|mjs|js|py))(?=["'\s]|$)/)?.[1];
      if (path) found.push(path);
    }
  }
  return found;
}

// Without the bit it ends in "Permission denied", and only when it's called: a release's script on the day of the release.
test('every script a workflow or mise.toml starts directly is executable', () => {
  const files = [...modes.keys()].filter(path => path === 'mise.toml' || /^\.github\/workflows\/.+\.ya?ml$/.test(path));
  const calls = files.flatMap(file => called(file).map(path => ({ file, path })));
  // They're started from the root or from one of the apps.
  const resolved = calls.map(({ file, path }) => {
    const at = ['', 'apps/ios/', 'apps/server/', 'apps/relay/'].map(dir => dir + path).find(full => modes.has(full));
    assert.ok(at, `${file} starts ${path}, which isn't in the repository`);
    return { file, at };
  });
  for (const file of ['.github/workflows/mac-release.yml', 'mise.toml']) {
    assert.ok(resolved.some(call => call.file === file && call.at === 'apps/ios/scripts/mac-release.sh'), `${file}'s call of mac-release.sh wasn't found: this test no longer reads it`);
  }
  // Xcode Cloud starts this one itself, by its name.
  resolved.push({ file: 'Xcode Cloud', at: 'apps/ios/ci_scripts/ci_post_clone.sh' });
  const not = resolved.filter(({ at }) => modes.get(at) !== '100755').map(({ file, at }) => `${at} (started by ${file})`);
  assert.deepEqual(not, [], 'not executable: git update-index --chmod=+x');
});
