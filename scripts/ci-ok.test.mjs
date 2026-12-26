// What gates a merge (scripts/ci-ok.mjs), run as CI runs it: `node --test scripts/ci-ok.test.mjs`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JOBS } from './ci-ok.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/** What GitHub hands ci-ok when all went well: a job the changes don't need is skipped. */
function needs({ server = true, ios = true, relay = true } = {}, results = {}) {
  const outputs = { server: String(server), ios: String(ios), relay: String(relay) };
  return Object.fromEntries(Object.entries(JOBS).map(([job, parts]) => {
    const wanted = !parts.length || parts.some((p) => outputs[p] === 'true');
    return [job, { result: results[job] ?? (wanted ? 'success' : 'skipped'), outputs: job === 'changes' ? outputs : {} }];
  }));
}
function ciOk(value) {
  const r = spawnSync(process.execPath, [join(here, 'ci-ok.mjs')], { env: { ...process.env, RESULTS: typeof value === 'string' ? value : JSON.stringify(value) }, encoding: 'utf8' });
  return { passed: r.status === 0, failed: /^failed: (.*)$/m.exec(r.stdout)?.[1] ?? null, out: r.stdout };
}

test('success passes, for every job', () => {
  assert.deepEqual([ciOk(needs()).passed, ciOk(needs()).failed], [true, null]);
});

for (const result of ['failure', 'cancelled', 'abandoned', 'timed_out', 'neutral', 'something new', '']) {
  test(`a job that ended "${result}" fails it, whichever job it is`, () => {
    for (const job of Object.keys(JOBS)) {
      const all = needs();
      all[job].result = result;
      const r = ciOk(all);
      assert.deepEqual([job, r.passed, r.failed], [job, false, job]);
    }
  });
}

test('skipped passes only where the changes don’t need the job', () => {
  for (const [job, parts] of Object.entries(JOBS)) {
    assert.equal(ciOk(needs({}, { [job]: 'skipped' })).failed, job, `${job}, needed`);
    // One part is enough to need it.
    for (const part of parts) {
      const only = { server: false, ios: false, relay: false, [part]: true };
      assert.equal(ciOk(needs(only, { [job]: 'skipped' })).failed, job, `${job}, needed for ${part}`);
    }
  }
  for (const part of [{ server: false }, { ios: false }, { server: false, ios: false }, { server: false, ios: false, relay: false }]) assert.equal(ciOk(needs(part)).passed, true, JSON.stringify(part));
});

test('one that wasn’t needed and still ended badly fails', () => {
  assert.equal(ciOk(needs({ ios: false }, { apple: 'abandoned' })).failed, 'apple');
});

test('nothing said is no pass: no outputs, a job left out, one it doesn’t know, no results at all', () => {
  const silent = needs({ server: false, ios: false, relay: false });
  silent.changes.outputs = {};
  assert.equal(ciOk(silent).failed, 'server, server-ui, security-regression, swift, integration, apple, relay');
  const { apple: _, ...without } = needs();
  assert.equal(ciOk(without).failed, 'apple');
  assert.equal(ciOk({ ...needs(), extra: { result: 'skipped', outputs: {} } }).failed, 'extra');
  for (const nothing of ['', 'null', '{}', 'not json']) assert.equal(ciOk(nothing).passed, false, nothing);
});

test('what scripts/ci-changes.sh says of a real change: docs alone pass with the rest skipped, and code doesn’t', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-ci-ok-'));
  try {
    const git = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
    mkdirSync(join(dir, 'scripts'));
    cpSync(join(here, 'ci-changes.sh'), join(dir, 'scripts', 'ci-changes.sh'));
    git('init', '-q');
    git('add', '-A');
    git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    const said = (file) => {
      git('checkout', '-q', '--detach', base);
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), 'x');
      git('add', '-A');
      git('commit', '-qm', file);
      const output = join(dir, '.git', 'output');
      writeFileSync(output, '');
      execFileSync(join(dir, 'scripts', 'ci-changes.sh'), [base], { env: { ...process.env, GITHUB_OUTPUT: output } });
      return Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map((l) => l.split('=')));
    };
    const allSkipped = Object.fromEntries(Object.entries(JOBS).filter(([, parts]) => parts.length).map(([job]) => [job, 'skipped']));
    const skipping = (file) => {
      const all = needs({}, allSkipped);
      all.changes.outputs = said(file);
      return ciOk(all).failed;
    };
    assert.equal(skipping('docs/spec/x.md'), null);
    assert.equal(skipping('apps/server/x.ts'), 'server, server-ui, security-regression, integration');
    assert.equal(skipping('apps/ios/x.swift'), 'swift, integration, apple');
    assert.equal(skipping('apps/relay/x.ts'), 'relay');
    assert.equal(skipping('apps/server/server/pushRelay.ts'), 'server, server-ui, security-regression, integration, relay');
    assert.equal(skipping('packages/protocol/push.json'), 'server, server-ui, security-regression, swift, integration, apple, relay');
    assert.equal(skipping('.github/workflows/x.yml'), 'server, server-ui, security-regression, swift, integration, apple, relay');
    // An app file the server's tests read runs them too: broken there, it showed up on main alone.
    const tests = join(here, '..', 'apps', 'server', 'test');
    const read = readdirSync(tests).filter((f) => f.endsWith('.test.ts')).flatMap((f) =>
      [...readFileSync(join(tests, f), 'utf8').matchAll(/(?:URL|import)\(\s*'(?:\.\.\/)*(apps\/ios\/[^']+\.\w+)'/g)].map((m) => m[1]));
    assert.ok(read.includes('apps/ios/Sources/Domain/Theme.swift'), read.join(', '));
    for (const file of new Set(read)) assert.equal(skipping(file), 'server, server-ui, security-regression, swift, integration, apple', file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('what main took in after a pull request was opened isn’t the pull request’s', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-ci-ok-'));
  try {
    const git = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
    const commit = (file) => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), 'x');
      git('add', '-A');
      git('commit', '-qm', file);
      return git('rev-parse', 'HEAD');
    };
    mkdirSync(join(dir, 'scripts'));
    cpSync(join(here, 'ci-changes.sh'), join(dir, 'scripts', 'ci-changes.sh'));
    git('init', '-q');
    const opened = commit('README.md');
    const pull = commit('apps/server/web/x.tsx');
    git('checkout', '-q', '--detach', opened);
    commit('packages/protocol/errors.md');
    // As GitHub makes refs/pull/N/merge: main first, the pull request second.
    git('merge', '-q', '--no-ff', '-m', 'merge', pull);
    const yml = readFileSync(join(here, '..', '.github', 'workflows', 'ci.yml'), 'utf8');
    const base = /^ +BASE: \$\{\{ github\.event_name == 'pull_request' && '([^']+)' \|\| '' \}\}$/m.exec(yml)?.[1];
    assert.ok(base, 'ci.yml’s BASE for a pull request');
    const said = execFileSync(join(dir, 'scripts', 'ci-changes.sh'), [base], { env: { ...process.env, GITHUB_OUTPUT: '' }, encoding: 'utf8' });
    assert.match(said, /x\.tsx → server\n/);
    assert.match(said, /^server=true ios=false relay=false$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('JOBS is ci.yml: every job is needed by ci-ok, and is for the parts its `if:` names', () => {
  const yml = readFileSync(join(here, '..', '.github', 'workflows', 'ci.yml'), 'utf8');
  const jobs = yml.slice(yml.indexOf('\njobs:\n') + 7).split(/^(?=  [\w-]+:\n)/m).filter((b) => /^  [\w-]+:\n/.test(b));
  const found = {};
  for (const block of jobs) {
    const name = /^  ([\w-]+):/.exec(block)[1];
    const when = /^    if: (.*)$/m.exec(block)?.[1];
    if (name === 'ci-ok') {
      assert.equal(when, 'always()', 'it runs whatever became of the rest');
      assert.deepEqual(/^    needs: \[(.*)\]$/m.exec(block)[1].split(', ').sort(), Object.keys(JOBS).sort());
      assert.match(block, /RESULTS: \$\{\{ toJSON\(needs\) \}\}/);
      assert.match(block, /run: node scripts\/ci-ok\.mjs$/m);
      continue;
    }
    const parts = [...(when ?? '').matchAll(/needs\.changes\.outputs\.(\w+) == 'true'/g)].map((m) => m[1]);
    // Said exactly so: a condition this can't read isn't one it can vouch for.
    assert.equal(when ?? '', parts.map((p) => `needs.changes.outputs.${p} == 'true'`).join(' || '), name);
    found[name] = parts;
  }
  assert.deepEqual(found, JOBS);
});
