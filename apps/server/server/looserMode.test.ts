// Which permission mode lets an agent do more unasked than the one it has, in every agent ah knows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PRESETS } from './config.ts';
import { loosens } from './launch.ts';

const agent = (id: string) => DEFAULT_PRESETS.find((p) => p.id === id)!;

test('a looser mode is told from a stricter one, from the mode the session has', () => {
  const claude = agent('claude');
  for (const [from, to, yes] of [
    [null, 'accept-edits', true], ['default', 'auto', true], ['accept-edits', 'auto', true], ['auto', 'dangerous', true], ['plan', 'accept-edits', true],
    [null, 'default', false], [null, 'plan', false], ['plan', 'default', false], [null, 'dont-ask', false], ['auto', 'accept-edits', false], ['dangerous', 'auto', false], ['accept-edits', 'accept-edits', false],
    ['gone', 'accept-edits', true],
  ] as const) assert.equal(loosens(claude, from, to), yes, `${from} → ${to}`);
  // Going on in another agent: by what each lets it do.
  assert.equal(loosens(agent('codex'), 'default', 'auto', claude), true);
  assert.equal(loosens(agent('codex'), 'auto', 'auto', claude), false);
  assert.equal(loosens(agent('shell'), null, 'zsh'), false);
});

test('in every agent, whatever is marked dangerous and whatever ah has no level for is looser than asking', () => {
  for (const p of DEFAULT_PRESETS.filter((x) => x.id !== 'shell')) {
    for (const m of p.modes ?? []) if (m.dangerous) assert.equal(loosens(p, 'default', m.id), true, `${p.id} ${m.id}`);
    assert.equal(loosens({ ...p, modes: [...(p.modes ?? []), { id: 'new', name: 'New' }] }, 'default', 'new'), true, p.id);
  }
});
