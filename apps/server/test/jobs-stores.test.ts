// Scheduled work in a session of an agent that keeps its conversation whole, in a database (Gemini in agy; opencode,
// Hermes and goose are read the same way, server/jobs/stores.test.ts): done once its answer is there, and said once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, http, startAh, until } from './helpers.ts';

const agent = fileURLToPath(new URL('./fixtures/agy-agent.js', import.meta.url));

test('a job in a Gemini session is done with its own answer, and is never said twice', { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const log = join(dir, 'prompts.log');
  const ah = await startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    presets: [{ id: 'gemini', name: 'Test agy', command: `AGENT_LOG=${log} exec ${process.execPath} ${agent}`, match: '^node$', turnFooter: '^esc to cancel\\b', feed: 'gemini' }],
  }, dir);
  try {
    const make = async (body: object) => {
      const r = await http(ah, 'POST', '/api/jobs', { body: { trigger: { kind: 'manual' }, policy: { retries: 2, backoffSeconds: 0, timeoutSeconds: 12 }, ...body } });
      assert.equal(r.status, 201, r.body);
      return r.json().id as string;
    };
    const runs = async (id: string) => (await http(ah, 'GET', `/api/jobs/${id}`)).json().runs;
    const over = async (id: string) => {
      assert.equal((await http(ah, 'POST', `/api/jobs/${id}/run`)).status, 200);
      return until(async () => ((all) => all.some((r: { state: string }) => ['succeeded', 'failed', 'uncertain'].includes(r.state)) && all)(await runs(id)), 45_000, 'over');
    };
    const prompts = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);

    const first = await over(await make({ name: 'Start', action: { kind: 'launch', preset: 'gemini', cwd: `${ah.dir}/files`, prompt: 'Count the boats' } }));
    assert.deepEqual([first.length, first[0].state, first[0].outcome?.reply], [1, 'succeeded', 'Got: Count the boats'], JSON.stringify(first));
    const next = await over(await make({ name: 'Next', action: { kind: 'send', target: first[0].sessionUid, text: 'Run the checks' } }));
    assert.deepEqual([next.length, next[0].state, next[0].outcome?.reply], [1, 'succeeded', 'Got: Run the checks'], JSON.stringify(next));
    assert.deepEqual(prompts(), ['Count the boats', 'Run the checks']);
  } finally {
    await cleanup(ah);
  }
});
