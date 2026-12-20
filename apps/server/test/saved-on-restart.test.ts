// What ah said was done is still done after a restart right behind the answer, on a slow disk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { cleanup, http, startAh } from './helpers.ts';

test('a Space renamed, removed or restored stays so when ah restarts at once', { timeout: 90_000 }, async () => {
  const saved = Object.fromEntries(['NODE_OPTIONS', 'SLOW_FILE', 'SLOW_MS'].map((k) => [k, process.env[k]]));
  process.env.NODE_OPTIONS = `--import ${fileURLToPath(new URL('./fixtures/slow-writes.mjs', import.meta.url))}`;
  process.env.SLOW_FILE = '/spaces.json';
  process.env.SLOW_MS = '1500';
  let ah = await startAh({ auth: { mode: 'off' } });
  try {
    const post = async (path: string, body: object, method = 'POST') => {
      const res = await http(ah, method, path, { body });
      assert.ok(res.status < 300, `${path}: ${res.status} ${res.body}`);
    };
    const spaces = async () => {
      const l = (await http(ah, 'GET', '/api/spaces')).json();
      return { here: l.spaces.filter((s: any) => s.kind === 'space').map((s: any) => s.name).sort(), removed: l.removed.map((s: any) => s.name) };
    };
    await post('/api/spaces', { name: 'Trips' });
    await post('/api/spaces', { name: 'Recipes' });
    ah = await ah.restart();
    await post('/api/spaces/Trips/name', { name: 'Travel' }, 'PUT');
    ah = await ah.restart();
    assert.deepEqual(await spaces(), { here: ['Recipes', 'Travel'], removed: [] }, 'renamed');
    await post('/api/spaces/remove', { name: 'Recipes' });
    ah = await ah.restart();
    assert.deepEqual(await spaces(), { here: ['Travel'], removed: ['Recipes'] }, 'removed');
    await post('/api/spaces/restore', { name: 'Recipes' });
    ah = await ah.restart();
    assert.deepEqual(await spaces(), { here: ['Recipes', 'Travel'], removed: [] }, 'restored');
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    await cleanup(ah);
  }
});
