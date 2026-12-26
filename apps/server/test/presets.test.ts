// What an agent offers is its machine's (docs/spec/20-one-house.md, HSE-3 and HSE-7): web/presets.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ExecutionHost, Preset } from '../web/api.ts';
import { catalogOf } from '../web/presets.ts';
import { fitting } from '../web/presetFitting.ts';

const claude: Preset = { id: 'claude', name: 'Claude Code', command: '/bin/claude', available: true, switchModel: '/model {model}', modelArgs: ['--model', '{model}'], models: [{ id: 'opus', name: 'Opus', args: ['--model', 'opus'] }, { id: 'fable', name: 'Fable', args: ['--model', 'fable'] }], effort: { levels: ['low', 'high', 'max'] }, modes: [{ id: 'default', name: 'Ask' }, { id: 'yolo', name: 'Skip permissions', dangerous: true }] };
const muse: Preset = { id: 'muse', name: 'Muse', command: '/bin/muse', available: true };
const state = { presets: [claude, muse] };
const mac: ExecutionHost = {
  id: 'M', name: 'mac', kind: 'runner', online: true, draining: false, agents: ['claude', 'pi'],
  presets: [
    { id: 'claude', name: 'Claude Code', command: 'claude', version: '2.0.0', available: true, modelArgs: [], models: [{ id: 'opus', name: 'Opus', efforts: ['low'], isDefault: true }], effort: { levels: ['low', 'high'] }, modes: [{ id: 'default', name: 'Ask' }] },
    { id: 'pi', name: 'Pi', command: 'pi', version: null, available: true, hidden: true },
    { id: 'codex', name: 'Codex', command: 'codex', version: null, available: false },
  ],
};

test('each machine has its own agents, models and modes; one too old to say has this ah’s, for the agents it has', () => {
  assert.equal(catalogOf(state, undefined), state.presets);
  assert.equal(catalogOf(state, { ...mac, kind: 'local' }), state.presets);
  const there = catalogOf(state, mac);
  assert.deepEqual(there.map((p) => [p.id, p.available, !!p.hidden]), [['claude', true, false], ['pi', true, true], ['codex', false, false]]);
  assert.deepEqual([there[0].models!.map((m) => m.id), there[0].effort, there[0].switchModel], [['opus'], { levels: ['low', 'high'] }, '/model {model}']);
  assert.equal(catalogOf(state, mac), there, 'the same list until something changes');
  const { presets: _, ...old } = mac;
  assert.deepEqual(catalogOf(state, old).map((p) => [p.id, p.available, p.models?.length]), [['claude', true, 2], ['muse', false, undefined]]);
});

test('what you chose goes along to a machine that has it, and what isn’t there is named', () => {
  const there = catalogOf(state, mac)[0];
  const fit = (c: Parameters<typeof fitting>[1]) => fitting(there, c, claude);
  assert.deepEqual(fit({ model: 'opus', effort: 'low', mode: 'default' }), { choice: { model: 'opus', effort: 'low', mode: undefined }, lacks: [] });
  assert.deepEqual(fit({ model: 'fable', effort: 'max', mode: 'yolo' }), { choice: { model: undefined, effort: undefined, mode: undefined }, lacks: ['Skip permissions', 'Fable', 'max effort'] });
  assert.deepEqual(fit({ model: 'claude-opus-9-exact', effort: 'high' }).choice, { model: 'claude-opus-9-exact', effort: 'high', mode: undefined }, 'an id typed by hand goes as it is');
  assert.deepEqual(fitting({ ...there, modelArgs: undefined }, { model: 'typed' }).lacks, ['typed']);
});
