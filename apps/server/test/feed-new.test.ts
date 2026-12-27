// The chat of a session that has just said its first words, black box: there as soon as its
// conversation is on disk, though ah looked at the disk a moment before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, http, until } from './helpers.ts';
import { launch, startBed, transcriptFile } from './fake-agents.ts';

test('a new conversation’s page and your messages in it are there at once, not up to fifteen seconds later', async () => {
  const ah = await startBed();
  try {
    for (const agent of ['claude', 'codex']) {
      const s = await launch(ah, agent, ah.project);
      const get = (path: string) => http(ah, 'GET', `/api/sessions/${s.uid}/feed${path}`);
      // As a page opened on it does: nothing to read yet, and that look is remembered.
      await get('');
      await new Promise((r) => setTimeout(r, 3100));
      await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'the first words' } });
      await until(() => transcriptFile(ah, s.harnessId), 15_000, 'on disk');
      // Both at once, as ah itself asks for them.
      const [page, prompts] = await Promise.all([get(''), get('/prompts')]);
      assert.deepEqual([page.status, prompts.status], [200, 200], `${agent}: ${page.body.slice(0, 200)}`);
    }
  } finally {
    await cleanup(ah);
  }
});
