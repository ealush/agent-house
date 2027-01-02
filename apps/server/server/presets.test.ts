import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from './config.ts';

// The composer enables its model/effort pickers from these preset fields, and
// Core.switchLaunch builds the live command with String.replace — so a
// template without its placeholder would silently send a broken command.
const presets = loadConfig().presets;
const byId = (id: string) => presets.find((p) => p.id === id)!;

test('live-switch templates carry their placeholder', () => {
  for (const p of presets) {
    if (p.switchModel !== undefined) assert.ok(p.switchModel.includes('{model}'), `${p.id} switchModel needs {model}`);
    if (p.switchEffort !== undefined) assert.ok(p.switchEffort.includes('{level}'), `${p.id} switchEffort needs {level}`);
  }
});

test('composer can switch model live where the harness supports it', () => {
  assert.equal(byId('claude').switchModel, '/model {model}');
  assert.equal(byId('gemini').switchModel, '/model {model}-{effort}');
  assert.equal(byId('grok').switchModel, '/model {model}');
  assert.equal(byId('hermes').switchModel, '/model {model} --once');
  // codex and muse take no verified direct-switch argument (codex refuses
  // '/model <slug>' in-conversation), so they stay terminal-picker-only;
  // opencode's /models is likewise a picker.
  assert.equal(byId('codex').switchModel, undefined);
  assert.equal(byId('muse').switchModel, undefined);
  assert.equal(byId('opencode').switchModel, undefined);
  assert.equal(byId('opencode').settingsCommands?.model, '/models');
});

test('Gemini runs in agy: every Gemini 4 model it lists, switched live with the effort in its id', () => {
  const gemini = byId('gemini');
  assert.equal(gemini.command, 'agy');
  assert.equal(gemini.catalog, 'agy', 'the live list is `agy models`');
  assert.deepEqual(gemini.models?.map((m) => m.id), ['gemini-4-neon', 'gemini-4-argon', 'gemini-4-hydrogen', 'gemini-3.8-flash']);
  for (const m of gemini.models!) assert.deepEqual(m.args, ['--model', m.id]);
  assert.deepEqual(gemini.effort, { args: ['--effort', '{level}'], levels: ['low', 'medium', 'high', 'xhigh', 'max'] });
  assert.equal(gemini.resumeId, 'agy --conversation {id}');
  // agy's --mode takes accept-edits, auto, plan; Ask has no flag, so it's set for the session only.
  assert.deepEqual(gemini.modes?.map((m) => [m.id, m.args]), [
    ['default', ['--mode', 'auto']],
    ['ask', ['--settings', '{"agentMode":""}']],
    ['accept-edits', ['--mode', 'accept-edits']],
    ['plan', ['--mode', 'plan']],
    ['yolo', ['--dangerously-skip-permissions']],
  ]);
  assert.equal(gemini.modes?.find((m) => m.id === 'yolo')?.dangerous, true);
});

test('composer can switch effort live where the harness supports it', () => {
  assert.equal(byId('claude').switchEffort, '/effort {level}');
  assert.equal(byId('muse').switchEffort, '/effort {level}');
  assert.equal(byId('grok').switchEffort, '/effort {level}');
  // Grok's footer says Ctrl+C cancels a turn. Escape leaves it working, and Send Now then says it did not stop.
  assert.deepEqual(byId('grok').interruptKeys, ['C-c']);
  // Enter during its turn queues until the end, or cancels a turn waiting on a task or subagent.
  assert.equal(byId('grok').midTurnInput, undefined);
  assert.equal(byId('hermes').switchEffort, '/reasoning {level}');
  // codex effort goes through the /model picker; opencode has no effort setting.
  assert.equal(byId('codex').switchEffort, undefined);
  assert.equal(byId('codex').settingsCommands?.effort, '/model');
  assert.equal(byId('gemini').switchEffort, '/effort {level}');
  assert.equal(byId('opencode').effort, undefined);
});

test('effort levels match each CLI', () => {
  assert.deepEqual(byId('claude').effort?.levels, ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode']);
  assert.deepEqual(byId('codex').effort?.levels, ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
  assert.deepEqual(byId('grok').effort?.levels, ['low', 'medium', 'high', 'xhigh']);
  assert.deepEqual(byId('muse').effort?.levels, ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
  assert.deepEqual(byId('hermes').effort?.levels, ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
});

test('latest models, settings, resume commands and newly promoted harnesses are wired', async () => {
  const { opencodeCatalog } = await import('./catalog.ts');
  // Claude: each alias named for the model it runs today, and Don't ask mode.
  assert.deepEqual(byId('claude').models?.map((m) => [m.id, m.name]), [['fable', 'Fable 5.2'], ['opus', 'Opus 5.6'], ['sonnet', 'Sonnet 5.6'], ['haiku', 'Haiku 5.5']]);
  assert.deepEqual(byId('claude').modes?.find((m) => m.id === 'dont-ask')?.args, ['--permission-mode', 'dontAsk']);
  // Codex: GPT-6.3 Astra fallback with persistent effort, plus --approve-for-me mode.
  const astra = byId('codex').models?.find((m) => m.id === 'gpt-6.3-astra');
  assert.equal(astra?.name, 'GPT-6.3 Astra');
  assert.ok(astra?.efforts?.includes('persistent'));
  assert.deepEqual(byId('codex').modes?.find((m) => m.id === 'approve-for-me')?.args, ['--approve-for-me']);
  // Muse: verified resume commands and full lineup.
  assert.equal(byId('muse').resume, 'muse resume --last');
  assert.equal(byId('muse').resumeId, 'muse resume {id}');
  assert.deepEqual(byId('muse').models?.map((m) => m.id), ['muse-wonder', 'muse-spark-1.3', 'muse-ember-1.1']);
  // Copilot, pi, Goose: feed adapters wired; opencode catalog wired.
  assert.equal(byId('copilot').feed, 'copilot');
  // Copilot's own ids: a Claude version takes a dot there.
  assert.deepEqual(byId('copilot').models?.map((m) => m.args), ['auto', 'gpt-6.3-astra', 'claude-opus-5.6', 'claude-sonnet-5.6'].map((id) => ['--model', id]));
  assert.deepEqual(byId('copilot').modes?.find((m) => m.id === 'autopilot')?.args, ['--autopilot']);
  assert.equal(byId('pi').feed, 'pi');
  assert.equal(byId('goose').feed, 'goose');
  assert.equal(byId('opencode').catalog, 'opencode');
  assert.deepEqual(
    opencodeCatalog('openai/gpt-6.3-astra\nanthropic/claude-sonnet-5-5\n').models.map((m) => [m.id, m.name, m.description]),
    [
      ['openai/gpt-6.3-astra', 'GPT-6.3 Astra', 'openai'],
      ['anthropic/claude-sonnet-5-5', 'Claude Sonnet 5.5', 'anthropic'],
    ],
  );
  // Newly promoted built-in presets and newly wired feeds.
  for (const id of ['kimi', 'qwen', 'goose', 'droid', 'vibe']) {
    const p = byId(id);
    assert.ok(p, `${id} preset exists`);
    assert.ok(p.resume && p.resumeId, `${id} has resume commands`);
  }
  for (const id of ['copilot', 'pi', 'goose', 'kimi', 'cursor', 'droid', 'vibe']) {
    assert.equal(byId(id).feed, id, `${id} feed wired`);
  }
});

test('Codex without models_cache.json lists the preset lineup, with your configured model, not that model alone', async (t) => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { withCatalog } = await import('./catalog.ts');
  const home = mkdtempSync(join(tmpdir(), 'ah-codex-catalog-'));
  const saved = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  t.after(() => {
    if (saved === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = saved;
    rmSync(home, { recursive: true, force: true });
  });
  const codex = byId('codex');
  const lineup = codex.models!.map((m) => m.id);

  // A model the preset lists: the lineup as is, that model marked default.
  writeFileSync(join(home, 'config.toml'), 'model = "gpt-6.1-sol"\nmodel_reasoning_effort = "high"\n');
  const listed = await withCatalog({ ...codex, id: 'codex-no-cache-listed' });
  assert.deepEqual(listed.models?.map((m) => m.id), lineup);
  assert.equal(listed.defaultModel, 'gpt-6.1-sol');
  assert.equal(listed.defaultEffort, 'high');
  assert.deepEqual(listed.models?.filter((m) => m.isDefault).map((m) => m.id), ['gpt-6.1-sol']);

  // A model it doesn't: on top of the lineup.
  writeFileSync(join(home, 'config.toml'), 'model = "gpt-9-private"\n');
  const extra = await withCatalog({ ...codex, id: 'codex-no-cache-extra' });
  assert.deepEqual(extra.models?.map((m) => m.id), ['gpt-9-private', ...lineup]);

  // With a cache, Codex's own list wins over the preset's.
  writeFileSync(join(home, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', priority: 1 }] }));
  writeFileSync(join(home, 'config.toml'), 'model = "gpt-6.2-sol"\n');
  const cached = await withCatalog({ ...codex, id: 'codex-with-cache' });
  assert.deepEqual(cached.models?.map((m) => m.id), ['gpt-6.2-sol']);
});
