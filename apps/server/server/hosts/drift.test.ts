import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FEATURES } from '../features.ts';
import { Commits } from './commits.ts';
import { driftOf, lacksOf, older, summaryOf, type Said, type Standing } from './drift.ts';
import type { HostPreset } from './offers.ts';

const preset = (id: string, name: string, version: string | null, more: Partial<HostPreset> = {}): HostPreset => ({ id, name, command: id, version, available: true, ...more });
const ours = { version: 'aaaaaaaa', features: FEATURES, presets: [preset('shell', 'Shell', null, { command: '' }), preset('claude', 'Claude Code', '2.1.10 (Claude Code)'), preset('codex', 'Codex', 'codex-cli 0.77.0'), preset('pi', 'Pi', null, { hidden: true }), preset('gone', 'Gone', null, { available: false })] };
const mac = (presets: HostPreset[] | undefined, features: Record<string, number> = FEATURES): Said => ({ name: 'mac', version: 'bbbbbbbb', features, updates: true, agents: (presets ?? [preset('claude', '', null)]).map(({ id, available }) => ({ id, available })), ...(presets ? { presets } : {}) });
const texts = (...a: Parameters<typeof driftOf>) => driftOf(...a).map((x) => x.text);

test('a machine that has what this one has is in step', () => {
  const same = [preset('claude', 'Claude Code', '2.1.10 (Claude Code)'), preset('codex', 'Codex', 'codex-cli 0.78.0')];
  assert.deepEqual(texts(mac(same), ours, { is: 'same' }), [], 'a newer CLI there isn’t behind; one hidden here isn’t missed');
  assert.deepEqual(texts(mac([{ ...same[0], version: null }, same[1]]), ours, null), [], 'what isn’t known isn’t said');
});

test('an older ah, a missing agent and an older CLI are each said, with what to do', () => {
  const there = [preset('claude', 'Claude Code', '2.1.9 (Claude Code)'), preset('codex', 'Codex', null, { available: false })];
  assert.deepEqual(driftOf(mac(there), ours, { is: 'behind', by: 12 }), [
    { kind: 'ah', text: 'Its ah is 12 commits behind this one. Update it in Settings → System.' },
    { kind: 'agent', text: 'Claude Code is older there: 2.1.9, and 2.1.10 here.' },
    { kind: 'agent', text: 'Codex isn’t installed there.' },
  ]);
  assert.match(texts({ ...mac(there), updates: false }, ours, { is: 'behind', by: 1 })[0], /1 commit behind this one\. Run “ah update” there\./);
  assert.match(texts(mac(there), ours, { is: 'ahead', by: 2 })[0], /2 commits ahead of this one\. Update this one/);
  assert.match(texts(mac(there), ours, { is: 'apart' })[0], /\(bbbbbbbb\) isn’t the version this one runs \(aaaaaaaa\)/);
  // Kept out of New session there: not missed.
  assert.deepEqual(texts(mac([there[0], { ...there[1], hidden: true }]), ours, null), ['Claude Code is older there: 2.1.9, and 2.1.10 here.']);
});

test('what an older ah doesn’t have is named, and one that said nothing isn’t guessed at', () => {
  const { hostPresets: _, ...before } = FEATURES;
  assert.deepEqual(texts(mac(undefined, before), { ...ours, presets: [] }, null), ['Its ah doesn’t have these yet: saying its own models and modes and checking its agents again.']);
  assert.match(texts(mac(undefined, { ...before, multiHostExecution: 4 }), { ...ours, presets: [] }, null)[0], /: saying its own models and modes, .+, .+, .+ and \d+ more\.$/);
  assert.deepEqual(lacksOf({ ...FEATURES, relaunchInterrupt: 0 }, FEATURES), ['restarting a working session']);
  assert.deepEqual([lacksOf(FEATURES, FEATURES), lacksOf({}, FEATURES)], [[], []]);
  assert.deepEqual(lacksOf(FEATURES, { ...FEATURES, subagents: 9 }), ['subagents'], 'an older form of one counts');
});

test('versions are compared as numbers', () => {
  assert.deepEqual([older('2.1.9', '2.1.10'), older('2.1', '2.1.0'), older('2.2', '2.1.9'), older('codex-cli 0.77.0', '0.78.1'), older(null, '1.0'), older('nightly', '1.0')], [true, false, false, true, false, false]);
});

test('a host too old to send House Briefing turns is named in Settings', () => {
  assert.deepEqual(lacksOf({ ...FEATURES, briefing: 1 }, FEATURES), ['sending turns for the House Briefing']);
});

test('one line for the House: who needs attention, who’s away, and in step only when that’s known', () => {
  const h = (name: string, o: Partial<Standing> = {}): Standing => ({ name, online: true, problem: null, unknown: false, attention: [], ...o });
  const bad = [{ kind: 'agent' as const, text: 'x' }];
  assert.equal(summaryOf([]), null);
  assert.deepEqual(summaryOf([h('mac'), h('attic')]), { attention: 0, text: 'All in step.' });
  assert.deepEqual(summaryOf([h('mac', { attention: bad }), h('attic', { problem: 'no common version' })]), { attention: 2, text: 'mac and attic need attention.' });
  assert.deepEqual(summaryOf([h('mac', { online: false }), h('attic', { attention: bad, online: false }), h('loft', { online: false, unknown: true })]), { attention: 1, text: 'attic needs attention. mac is away: in step when last here. loft hasn’t connected yet.' });
  assert.equal(summaryOf([h('loft', { online: false, unknown: true })])!.text, 'loft hasn’t connected yet.');
});

test('which commit comes first is this checkout’s to say', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-commits-'));
  try {
    const git = (...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    const commit = (m: string) => (git('commit', '-q', '--allow-empty', '-m', m), git('rev-parse', 'HEAD'));
    const [a, , c] = [commit('a'), commit('b'), commit('c')];
    git('checkout', '-q', '-b', 'side', a);
    const side = commit('side');
    const commits = new Commits(dir);
    assert.deepEqual(await commits.order(a, c), { is: 'behind', by: 2 });
    assert.deepEqual(await commits.order(c, a), { is: 'ahead', by: 2 });
    assert.deepEqual(await commits.order(a.slice(0, 8), c), { is: 'behind', by: 2 }, 'an older ah says it short');
    assert.deepEqual(await commits.order(c.slice(0, 8), c), { is: 'same' });
    assert.deepEqual([await commits.order(side, c), await commits.order('f'.repeat(40), c)], [{ is: 'apart' }, { is: 'apart' }]);
    assert.deepEqual([await commits.order(null, c), await commits.order('--output=/tmp/x', c)], [null, null]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
