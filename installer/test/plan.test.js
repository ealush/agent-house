import assert from 'node:assert/strict';
import { test } from 'node:test';
import { atLeast, dirPlan, parseArgs, planLines, prerequisites } from '../lib/plan.js';

test('parseArgs: defaults, flags, setup word, unknown refused', () => {
  assert.deepEqual(parseArgs([]), { dir: null, yes: false, dryRun: false, tailscale: true, help: false });
  assert.deepEqual(parseArgs(['setup', '--dir', '~/x', '--yes', '--no-tailscale', '--dry-run']), {
    dir: '~/x', yes: true, dryRun: true, tailscale: false, help: false,
  });
  assert.equal(parseArgs(['--dir=/tmp/ah']).dir, '/tmp/ah');
  assert.throws(() => parseArgs(['--dir']), /--dir needs a folder/);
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

test('prerequisites: missing or old pnpm is a shim note, never a blocker', () => {
  for (const pnpm of [null, '10.0.0']) {
    const { blockers, notes } = prerequisites({ platform: 'darwin', node: 'v24.0.0', found: { ...found, pnpm } });
    assert.deepEqual(blockers, []);
    assert.match(notes[0], /temporary copy/);
  }
});

test('dirPlan: clone into nothing, update a checkout, refuse anything else', () => {
  assert.equal(dirPlan({ exists: false, empty: false, isCheckout: false }), 'clone');
  assert.equal(dirPlan({ exists: true, empty: true, isCheckout: false }), 'clone');
  assert.equal(dirPlan({ exists: true, empty: false, isCheckout: true }), 'update');
  assert.equal(dirPlan({ exists: true, empty: false, isCheckout: false }), 'refuse');
});

test('planLines says the download, the shim and the handover', () => {
  const lines = planLines({ dir: '/home/x/code/ah', action: 'clone', tailscale: false, pnpmShim: true });
  assert.match(lines[0], /git clone --single-branch/);
  assert.match(lines[1], /temporary pnpm/);
  assert.match(lines[2], /without Tailscale/);
});
