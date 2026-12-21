import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PRESETS } from '../config.ts';
import { offersOf, parseOffers } from './offers.ts';

test('what crosses is what a client chooses from, never how anything is run', () => {
  const mine = [
    ...DEFAULT_PRESETS,
    { id: 'custom-mine', name: 'Mine', command: '/opt/tools/mine --api-key sk-secret', resume: 'TOKEN=sk-secret mine --continue', modes: [{ id: 'yolo', name: 'Yolo', args: ['--key', 'sk-secret'], dangerous: true }], models: [{ id: 'm', name: 'M', args: ['--model', 'sk-secret'], efforts: ['low'] }], modelArgs: ['--key=sk-secret', '{model}'] },
    { id: 'custom-quoted', name: 'Quoted', command: 'AUTH_HEADER="Bearer sk-secret" claude', resume: 'AUTH_HEADER="Bearer sk-secret" claude --continue' },
    { id: 'custom-odd', name: 'Odd', command: 'AUTH=$(printf "%s" sk-secret) claude' },
  ].map((p) => ({ ...p, available: true }));
  const out = offersOf(mine, (p) => (p.id === 'claude' ? '2.1.346 (Claude Code)' : null));
  assert.ok(!JSON.stringify(out).includes('sk-secret'), JSON.stringify(out.at(-1)));
  assert.ok(!JSON.stringify(out).includes('"args"'));
  assert.deepEqual(out.slice(-2).map((p) => [p.command, p.resume]), [['claude', 'claude'], ['custom-odd', undefined]]);
  assert.deepEqual(out.find((p) => p.id === 'custom-mine'), {
    id: 'custom-mine', name: 'Mine', command: 'mine', version: null, available: true, resume: 'mine', modes: [{ id: 'yolo', name: 'Yolo', dangerous: true }], models: [{ id: 'm', name: 'M', efforts: ['low'] }], modelArgs: [],
  });
  const claude = out.find((p) => p.id === 'claude')!;
  const own = DEFAULT_PRESETS.find((p) => p.id === 'claude')!;
  assert.deepEqual([claude.command, claude.version, claude.effort], ['claude', '2.1.346 (Claude Code)', { levels: own.effort!.levels }]);
  assert.deepEqual(claude.modes!.map((m) => m.id), own.modes!.map((m) => m.id));
  assert.equal(out.find((p) => p.id === 'shell')!.command, '');
  assert.deepEqual(parseOffers(JSON.parse(JSON.stringify(out))), out, 'and it arrives as it was said');
});

test('what a host says is checked and bounded; one that says none has none', () => {
  assert.equal(parseOffers(undefined), null);
  assert.equal(parseOffers({ claude: {} }), null);
  assert.deepEqual(parseOffers([null, 7, { name: 'no id' }, { id: 'a' }, { id: 'a', name: 'again' }]), [{ id: 'a', name: 'a', command: '', version: null, available: false }]);
  const [p] = parseOffers([{ id: 'a', name: 'A\u0007', available: 'yes', models: Array.from({ length: 5000 }, (_, i) => ({ id: `m${i}`, name: 'n'.repeat(5000), efforts: ['low', 'low', 7] })), modes: 'all', effort: { levels: 'high' }, extra: { deep: true } }])!;
  assert.deepEqual([p.name, p.available, p.models!.length, p.models![0].name.length, p.models![0].efforts, p.modes, p.effort], ['A', false, 400, 200, ['low'], undefined, { levels: [] }]);
  assert.ok(!('extra' in p));
});
