// A start command longer than a terminal keeps for a shell that isn't reading yet (macOS: 1,024
// bytes, Linux: 4,096) arrives whole, however long the shell takes to start.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanup, http, startAh, until } from './helpers.ts';

test('a long start command reaches a shell that is slow to start, whole', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  mkdirSync(join(dir, 'home'), { recursive: true });
  for (const f of ['.bashrc', '.bash_profile', '.zshrc']) writeFileSync(join(dir, 'home', f), "sleep 2\nPS1='$ '\n");
  const out = join(dir, 'said');
  const save = join(dir, 'save.sh');
  writeFileSync(save, `printf %s "$1" > ${out}\n`);
  const said = 'x'.repeat(6000);
  const ah = await startAh({ auth: { mode: 'off' }, presets: [{ id: 'long', name: 'Long', command: `sh ${save} ${said}` }] }, dir);
  try {
    const r = await http(ah, 'POST', '/api/windows', { body: { preset: 'long', cwd: join(dir, 'home') } });
    assert.equal(r.status, 201, r.body);
    await until(() => existsSync(out) && readFileSync(out, 'utf8').length > 0, 10_000, 'it ran');
    assert.equal(readFileSync(out, 'utf8'), said);
  } finally {
    await cleanup(ah);
  }
});
