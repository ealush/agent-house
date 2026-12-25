// A draft is saved once it's on the host's disk: a device lets go of its own copy on that answer, so a
// host that dies right after must still have it (server/drafts.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cleanup, http, startAh } from './helpers.ts';

test('the host killed right after it said a draft is saved has it when it starts again', { timeout: 60_000 }, async () => {
  let ah = await startAh({ auth: { mode: 'off' } });
  try {
    const put = (text: string) => http(ah, 'PUT', '/api/sessions/a1/draft', { body: { text, device: 'browser', client: 'c1' } });
    assert.equal((await put('finish the')).status, 200);
    assert.equal((await put('finish the migration')).status, 200);
    const died = once(ah.proc, 'exit');
    ah.proc.kill('SIGKILL');
    await died;
    ah = await startAh({ auth: { mode: 'off' } }, ah.dir);
    assert.equal((await http(ah, 'GET', '/api/sessions/a1/draft')).json().draft?.text, 'finish the migration');
  } finally {
    await cleanup(ah);
  }
});
