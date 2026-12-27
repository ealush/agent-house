// Finding one conversation by its id, also when it began after the last look at the disk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'ah-discover-one-'));
Object.assign(process.env, { HOME: home, CLAUDE_CONFIG_DIR: join(home, 'claude'), CODEX_HOME: join(home, 'codex') });
const { discover, discoverOne } = await import('./discovery.ts');

const begin = (id: string) => {
  const dir = join(home, 'claude', 'projects', '-p');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.jsonl`), JSON.stringify({ type: 'user', cwd: '/p', message: { role: 'user', content: `say ${id}` } }) + '\n');
};

test('a conversation that began after the last look is found at once; one not there yet costs a look now and then, not one an ask', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T08:00:00Z') });
  const later = (ms: number) => t.mock.timers.setTime(Date.now() + ms);
  const one = async (id: string) => (await discoverOne('claude', id))?.harnessId;
  begin('old');
  const list = await discover();
  assert.equal(await one('old'), 'old');
  assert.equal(await discover(), list, 'one it knows costs no look');

  later(1000);
  begin('new');
  assert.deepEqual(await Promise.all([one('new'), one('new')]), ['new', 'new'], 'by both who ask at once');

  // Its agent has written nothing yet.
  later(1000);
  assert.equal(await one('none'), undefined);
  const looked = await discover();
  for (let i = 0; i < 5; i++) assert.equal(await one('none'), undefined);
  assert.equal(await discover(), looked, 'asked again at once, no look of its own');
  begin('none');
  later(3000);
  assert.equal(await one('none'), 'none', 'a few seconds on, it is found');
});

test('a look under way since before the ask isn’t taken for a new one', async () => {
  const under = discover(0);
  await new Promise((r) => setImmediate(r));
  begin('late');
  assert.equal((await discoverOne('claude', 'late'))?.harnessId, 'late');
  await under;
});
