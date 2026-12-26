// A draft is saved once it's on the host's disk: a device lets go of its own copy on that answer, so a
// host that dies right after must still have it (server/drafts.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cleanup, http, signIn, startAh } from './helpers.ts';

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

test('whose words a draft carries is on disk with them', { timeout: 60_000 }, async () => {
  let ah = await startAh({ auth: {} });
  try {
    const cookie = await signIn(ah);
    const put = await http(ah, 'PUT', '/api/sessions/a1/draft', { token: ah.localToken(), body: { text: 'Push it to main', device: 'iPhone', client: 'c1' } });
    assert.equal(put.status, 200, put.body);
    const died = once(ah.proc, 'exit');
    ah.proc.kill('SIGKILL');
    await died;
    ah = await startAh({ auth: {} }, ah.dir);
    const { draft } = (await http(ah, 'GET', '/api/sessions/a1/draft', { cookie })).json();
    assert.deepEqual([draft?.text, draft?.by, draft?.device], ['Push it to main', { kind: 'unknown' }, 'Sender unknown']);
  } finally {
    await cleanup(ah);
  }
});

test('a draft saved over one its writer hasn’t seen is refused with that one, and nothing is written; without saying so, it’s written as ever', { timeout: 60_000 }, async () => {
  const ah = await startAh({ auth: { mode: 'off' } });
  try {
    const put = (client: string, text: string, over?: unknown) => http(ah, 'PUT', '/api/sessions/a1/draft', { body: { text, device: client, client, ...(over === undefined ? {} : { over }) } });
    const there = async () => (await http(ah, 'GET', '/api/sessions/a1/draft')).json().draft?.text ?? null;
    const phone = (await put('phone', 'from the phone', null)).json().draft;
    for (const text of ['from the desk', '']) {
      const no = await put('desk', text, null);
      assert.deepEqual([no.status, no.json().code, no.json().draft], [409, 'draft_newer', phone]);
      assert.equal(await there(), 'from the phone');
    }
    assert.equal((await put('desk', 'from the desk', phone.at)).status, 200, 'over the one it has seen');
    assert.equal((await put('desk', 'x', 'yesterday')).status, 400);
    assert.equal((await put('phone', 'an older app')).status, 200);
    assert.equal(await there(), 'an older app');
  } finally {
    await cleanup(ah);
  }
});
