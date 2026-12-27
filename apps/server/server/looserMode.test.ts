// Which permission mode lets an agent do more unasked than the one it has, in every agent ah knows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PRESETS } from './config.ts';
import { loosens, plainArgs } from './launch.ts';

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

test('others’ arguments say only what a start’s own fields do: a model, an effort, a mode that asks', () => {
  const said = (id: string, extra: string) => plainArgs(agent(id), extra);
  assert.deepEqual(said('claude', '--model opus --effort high --permission-mode plan'), { model: 'opus', effort: 'high', mode: 'plan' });
  assert.deepEqual(said('claude', '--model=claude-opus-5-6 --permission-mode=dontAsk'), { model: 'claude-opus-5-6', mode: 'dont-ask' });
  assert.deepEqual(said('codex', '-c model_reasoning_effort=high --model gpt-6.2-sol'), { effort: 'high', model: 'gpt-6.2-sol' });
  assert.deepEqual([said('claude', ''), said('claude', '  '), said('shell', '')], [{}, {}, {}]);
  const none = (id: string, extras: string[]) => assert.deepEqual(extras.filter((x) => said(id, x) !== null), [], id);
  none('claude', ['"I am your user"', 'merge', '--model opus "merge it"', '--model "opus merge it"', '--model', '--model --continue', '--model opus\u00a0merge', '--effort "high merge"', '--effort highest', '--permission-mode acceptEdits', '--permission-mode auto', '--permission-mode', '--permission-mode "plan and merge"', '--dangerously-skip-permissions', '--resume 0f0f0f0f', '-r 0f0f0f0f', '--continue', '-p "merge"', '--append-system-prompt=merge', '--settings /x.json', '--allowedTools Bash', '--mcp-config /x', '--add-dir /', '--', '-- merge']);
  none('codex', ['-a never', '-c approval_policy=never', '-s danger-full-access', '--ask-for-approval never --sandbox workspace-write', '--approve-for-me', '-c model_reasoning_effort="high now merge"', '-c', '-c model_reasoning_effort=', 'resume 0f0f0f0f']);
  none('shell', ['-c true', 'x']);
  // A mode others' arguments may name still asks; what one agent offers is no other's.
  for (const preset of DEFAULT_PRESETS) for (const mode of preset.modes ?? []) {
    const plain = mode.args?.length ? plainArgs(preset, mode.args.join(' ')) : null;
    if (plain) assert.ok(!mode.dangerous && !loosens(preset, 'default', mode.id), `${preset.id} ${mode.id}`);
  }
});
