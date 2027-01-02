import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { test } from 'node:test';
import { COMMAND, NAME_PREFERENCE, PACKAGE, PNPM_VERSION, atLeast, dirPlan, isRepoRemote, movePlan, parseArgs, planLines, prerequisites, releaseTag } from '../lib/plan.js';

test('the package name follows the owner preference: ahouse, ai-house, scoped last', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(NAME_PREFERENCE, ['ahouse', 'ai-house', '@ealush/agenthouse']);
  assert.equal(pkg.name, PACKAGE);
  assert.ok(NAME_PREFERENCE.includes(pkg.name));
  // No `./`: npm 12 warns of it at every publish, as if it had removed the command.
  assert.deepEqual(pkg.bin, { ahouse: 'bin/ahouse.js' });
  assert.ok(statSync(new URL('../bin/ahouse.js', import.meta.url)).mode & 0o111, 'bin is executable');
  assert.equal(COMMAND, `npx ${PACKAGE}`);
  // The publish workflow asserts the same list, so a fallback rename cannot drift.
  const workflow = readFileSync(new URL('../../.github/workflows/publish-installer.yml', import.meta.url), 'utf8');
  for (const name of NAME_PREFERENCE) assert.ok(workflow.includes(`"${name}"`), name);
  assert.equal(releaseTag(pkg.version), `installer/v${pkg.version}`);
  assert.match(PNPM_VERSION, /^\d+\.\d+\.\d+$/, 'the pnpm shim is pinned to an exact version');
});

test('isRepoRemote accepts this repository in every git spelling, and nothing else', () => {
  for (const url of [
    'https://github.com/ealush/agent-house.git',
    'https://github.com/ealush/agent-house',
    'https://github.com/ealush/agent-house/',
    'git@github.com:ealush/agent-house.git',
    'ssh://git@github.com/ealush/agent-house.git',
    'git://github.com/ealush/agent-house.git',
  ])
    assert.equal(isRepoRemote(url), true, url);
  for (const url of [
    null,
    '',
    'https://github.com/someone/agent-house.git',
    'https://github.com/ealush/agent-house-2.git',
    'https://github.com.evil.example/ealush/agent-house.git',
    'https://evil.example/github.com/ealush/agent-house.git',
    'git@evil.example:ealush/agent-house.git',
    '/home/someone/agent-house',
    'https://github.com/ealush/agent-house.git/extra',
  ])
    assert.equal(isRepoRemote(url), false, String(url));
});

test('parseArgs: defaults, flags, setup word, unknown refused', () => {
  assert.deepEqual(parseArgs([]), { dir: null, yes: false, dryRun: false, tailscale: true, help: false });
  assert.deepEqual(parseArgs(['setup', '--dir', '~/x', '--yes', '--no-tailscale', '--dry-run']), {
    dir: '~/x', yes: true, dryRun: true, tailscale: false, help: false,
  });
  assert.equal(parseArgs(['--dir=/tmp/ah']).dir, '/tmp/ah');
  assert.throws(() => parseArgs(['--dir']), /--dir needs a folder: npx ahouse/);
  assert.throws(() => parseArgs(['--force']), /doesn't know/);
});

test('atLeast gates Node and pnpm versions', () => {
  assert.equal(atLeast('v23.6.0', [23, 6]), true);
  assert.equal(atLeast('v23.5.0', [23, 6]), false);
  assert.equal(atLeast('v26.1.0', [23, 6]), true);
  assert.equal(atLeast('10.9.0', [11, 0]), false);
});

const found = { git: '2.4.0', tmux: '3.5', curl: '8.0.0', cc: '14.0.0', pnpm: '11.1.0' };

test('prerequisites: a ready machine has no blockers or notes', () => {
  assert.deepEqual(prerequisites({ platform: 'linux', node: 'v26.0.0', found }), { blockers: [], notes: [] });
});

test('prerequisites: old Node, missing tmux and Windows block with fixes', () => {
  const { blockers } = prerequisites({ platform: 'win32', node: 'v20.0.0', found: { ...found, tmux: null } });
  assert.deepEqual(blockers.map((b) => b.name), ['Operating system', 'Node', 'tmux']);
  assert.match(blockers[1].fix, /Node 26/);
});

test('prerequisites: missing or old pnpm is an exact-version shim note, never a blocker', () => {
  for (const pnpm of [null, '10.0.0']) {
    const { blockers, notes } = prerequisites({ platform: 'darwin', node: 'v24.0.0', found: { ...found, pnpm } });
    assert.deepEqual(blockers, []);
    assert.match(notes[0], new RegExp(`temporary copy \\(npx pnpm@${PNPM_VERSION.replaceAll('.', '\\.')}\\)`));
  }
});

test('dirPlan: clone into nothing, update a checkout, refuse anything else', () => {
  assert.equal(dirPlan({ exists: false, empty: false, isCheckout: false }), 'clone');
  assert.equal(dirPlan({ exists: true, empty: true, isCheckout: false }), 'clone');
  assert.equal(dirPlan({ exists: true, empty: false, isCheckout: true }), 'update');
  assert.equal(dirPlan({ exists: true, empty: false, isCheckout: false }), 'refuse');
});

test('movePlan: fast-forward to the pinned release, keep anything newer, refuse divergence', () => {
  assert.equal(movePlan({ headIsTagAncestor: true, tagIsHeadAncestor: false }), 'move');
  assert.equal(movePlan({ headIsTagAncestor: true, tagIsHeadAncestor: true }), 'keep');
  assert.equal(movePlan({ headIsTagAncestor: false, tagIsHeadAncestor: true }), 'keep');
  assert.equal(movePlan({ headIsTagAncestor: false, tagIsHeadAncestor: false }), 'refuse');
});

test('planLines says the pinned release, the exact pnpm and the handover', () => {
  const lines = planLines({ dir: '/home/x/code/ah', action: 'clone', tailscale: false, pnpmShim: true, tag: 'installer/v0.1.0' });
  assert.match(lines[0], /release installer\/v0\.1\.0/);
  assert.match(lines[0], /pinned to that tag/);
  assert.match(lines[1], new RegExp(`temporary pnpm \\(npx pnpm@${PNPM_VERSION.replaceAll('.', '\\.')}\\)`));
  assert.match(lines[2], /without Tailscale/);
  const update = planLines({ dir: '/home/x/code/ah', action: 'update', tailscale: true, pnpmShim: false, tag: 'installer/v0.1.0' });
  assert.match(update[0], /never backwards/);
  assert.match(update[0], /origin is verified/);
});
