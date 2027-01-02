import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeTempDir, withTempDir } from './tempDir.ts';

test('makeTempDir removes the directory after a subtest finishes', async (t) => {
  let created = '';
  await t.test('inner', (sub) => {
    created = makeTempDir(sub, 'ah-tempdir-test-');
    writeFileSync(join(created, 'file.txt'), 'hello');
    assert.equal(existsSync(created), true);
  });
  assert.equal(existsSync(created), false);
});

test('withTempDir removes the directory on success and on failure', async () => {
  let okDir = '';
  const result = await withTempDir('ah-tempdir-ok-', (dir) => {
    okDir = dir;
    writeFileSync(join(dir, 'a.txt'), 'ok');
    assert.equal(existsSync(dir), true);
    return 42;
  });
  assert.equal(result, 42);
  assert.equal(existsSync(okDir), false);

  let failDir = '';
  await assert.rejects(
    withTempDir('ah-tempdir-fail-', (dir) => {
      failDir = dir;
      writeFileSync(join(dir, 'b.txt'), 'boom');
      assert.equal(existsSync(dir), true);
      throw new Error('boom');
    }),
    /boom/,
  );
  assert.equal(existsSync(failDir), false);
});
