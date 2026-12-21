import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PRESETS } from '../config.ts';
import { asksNothing, lacking, offersOf, parseOffers, type HostPreset } from './offers.ts';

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

test('what a host lacks is said before it’s asked: which machine, what, and what to do', () => {
  const claude: HostPreset = {
    id: 'claude', name: 'Claude Code', command: 'claude', version: '2.1.300', available: true, modelArgs: [],
    modes: [{ id: 'default', name: 'Ask' }, { id: 'plan', name: 'Plan' }, { id: 'yolo', name: 'Skip permissions', dangerous: true }],
    models: [{ id: 'opus', name: 'Opus', efforts: ['low', 'high'], isDefault: true }, { id: 'haiku', name: 'Haiku', efforts: [] }],
    effort: { levels: ['low', 'high', 'max'] },
  };
  const pi: HostPreset = { id: 'pi', name: 'Pi', command: 'pi', version: null, available: true };
  const gone: HostPreset = { id: 'codex', name: 'Codex', command: 'codex', version: null, available: false };
  const presets = [claude, pi, gone];
  const mac = { name: 'mac', agents: presets.map(({ id, name, available }) => ({ id, name, available })), presets };
  const here = [{ id: 'claude', name: 'Claude Code', models: [{ id: 'opus', name: 'Opus', args: [] }, { id: 'fable', name: 'Fable', args: [] }] }, { id: 'muse', name: 'Muse' }];
  const why = (ask: Parameters<typeof lacking>[1], host: Parameters<typeof lacking>[0] = mac) => lacking(host, ask, here);

  // What it has, by its own ids or by the levels every agent's modes map to.
  for (const ok of [{}, { mode: 'default', model: 'default', effort: 'default' }, { mode: 'plan', model: 'opus', effort: 'high' }, { mode: 'bypass' }, { effort: 'low' }]) assert.equal(why({ preset: 'claude', ...ok }), null, JSON.stringify(ok));
  // An id typed by hand goes as it is, where the agent takes one; one this ah lists and that machine doesn't was picked here.
  assert.equal(why({ preset: 'claude', model: 'claude-opus-9-exact' }), null);
  assert.equal(why({ preset: 'claude', model: 'fable' }), "Claude Code on mac (2.1.300) doesn't have the model Fable: it has Opus and Haiku. Update Claude Code there, or pick one of those.");
  assert.equal(why({ preset: 'claude', mode: 'dont-ask' }), 'Claude Code on mac (2.1.300) has no mode "dont-ask": it has default, plan and yolo. Update Claude Code there, or pick one of those.');
  // The effort is the model's: the one asked for, else that machine's own default.
  assert.match(why({ preset: 'claude', effort: 'max' })!, /doesn't take effort "max" for Opus: it takes low and high/);
  assert.match(why({ preset: 'claude', model: 'haiku', effort: 'low' })!, /has no effort setting for Haiku: leave "low" out/);
  assert.equal(why({ preset: 'claude', model: 'claude-opus-9-exact', effort: 'max' }), null);
  assert.match(why({ preset: 'pi', model: 'x' })!, /^Pi on mac takes no choice of model/);
  assert.match(why({ preset: 'pi', mode: 'plan' })!, /^Pi on mac has no modes to choose/);
  assert.match(why({ preset: 'codex' })!, /^Codex isn't installed on mac\. Install it there and check that machine's agents again \(Settings → Hosts\)/);
  assert.match(why({ preset: 'muse' })!, /^mac has no agent called Muse/);
  // Going on with its last conversation, a choice that's gone is dropped there.
  assert.equal(why({ preset: 'claude', mode: 'dont-ask', resume: true }), null);
  // One too old to say its presets: which agents it has is all that's known, not whether they're installed.
  const old = { name: 'old', agents: mac.agents };
  assert.deepEqual([why({ preset: 'claude', model: 'fable', mode: 'dont-ask' }, old), why({ preset: 'codex' }, old), why({ preset: 'muse' }, old)?.slice(0, 29)], [null, null, 'old has no agent called Muse:']);
});

test('a mode nobody here knows is taken for one that asks nothing', () => {
  const claude = { id: 'claude', modes: [{ id: 'default', name: 'Ask' }, { id: 'plan', name: 'Plan' }, { id: 'yolo', name: 'Skip permissions', dangerous: true }] };
  assert.deepEqual([undefined, 'default', 'plan', 'yolo', 'bypass', 'whatever'].map((m) => asksNothing(m, claude)), [false, false, false, true, true, true]);
  assert.deepEqual([undefined, 'plan'].map((m) => asksNothing(m, undefined)), [false, true]);
});
