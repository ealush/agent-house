import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelName } from '../web/usageWords.ts';

test("a model's id reads as its name, and an id of no known shape stays as it is", () => {
  assert.equal(modelName('claude-sonnet-5-5'), 'Claude Sonnet 5.5');
  assert.equal(modelName('claude-opus-5-20260301'), 'Claude Opus 5');
  assert.equal(modelName('anthropic/claude-haiku-5-5'), 'Claude Haiku 5.5');
  assert.equal(modelName('gpt-5.5-codex'), 'GPT-5.5 Codex');
  assert.equal(modelName('gpt-5'), 'GPT-5');
  for (const id of ['claude-on-desk', 'my-local-model', 'qwen3:32b']) assert.equal(modelName(id), id);
});
