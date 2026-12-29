import assert from 'node:assert/strict';
import { test } from 'node:test';
import { limitWarning, modelName, windowName } from '../web/usageWords.ts';

test("a model's id reads as its name, and an id of no known shape stays as it is", () => {
  assert.equal(modelName('claude-sonnet-5-5'), 'Claude Sonnet 5.5');
  assert.equal(modelName('claude-opus-5-20260301'), 'Claude Opus 5');
  assert.equal(modelName('anthropic/claude-haiku-5-5'), 'Claude Haiku 5.5');
  assert.equal(modelName('gpt-5.5-codex'), 'GPT-5.5 Codex');
  assert.equal(modelName('gpt-5'), 'GPT-5');
  for (const id of ['claude-on-desk', 'my-local-model', 'qwen3:32b']) assert.equal(modelName(id), id);
});

test('limits retain model names alongside the shared window, including zero and near-limit readings', () => {
  assert.equal(windowName('claude', 'Weekly (all models)', 10080), 'Weekly (all models)');
  assert.equal(windowName('claude', 'Weekly (Fable)', 10080), 'Weekly (Fable)');
  assert.equal(windowName('codex', 'primary', 300), '5 hours');
  assert.equal(windowName('codex', 'Spark primary', 300), 'Spark · 5 hours');
  assert.equal(windowName('codex', 'Spark secondary', 10080), 'Spark · 7 days');
  assert.deepEqual([null, 0, 79, 80, 99, 100].map(limitWarning), ['', '', '', 'Near limit', 'Near limit', 'Limit reached']);
});
