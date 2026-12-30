import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, writeFile, link, symlink, stat, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storageFiles } from './files.ts';

test('metadata accounting is additive, deduplicates hardlinks, ignores symlinks and keeps agent files outside the total', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ah-storage-'));
  try {
    const state = join(root, 'state', 'ah');
    const uploads = join(root, 'cache', 'ah', 'uploads');
    const agents = join(root, 'agents');
    await mkdir(join(state, 'portable', 'conversation'), { recursive: true });
    await mkdir(uploads, { recursive: true });
    await mkdir(agents);
    const original = join(uploads, 'picture.png');
    await writeFile(original, Buffer.alloc(32_000, 1));
    await link(original, join(uploads, 'same-picture.png'));
    await writeFile(join(agents, 'conversation.jsonl'), Buffer.alloc(16_000, 2));
    await writeFile(join(state, 'portable', 'conversation', 'copy.json'), Buffer.alloc(8000, 3));
    await symlink(agents, join(state, 'do-not-follow'));
    const result = await storageFiles(state, uploads, [agents], [{ id: 'conversation', cwd: '/projects/Lantern', ref: 'claude:a', title: 'Example' }]);
    assert.equal(result.partial, false);
    assert.equal(result.unreadableCount, 0);
    assert.deepEqual(result.unreadableParts, []);
    assert.equal(result.agentPartial, false);
    assert.equal(result.totalBytes, result.parts.reduce((n, p) => n + p.bytes, 0));
    assert.equal(result.files.filter((f) => f.kind === 'attachments').length, 1);
    assert.equal(result.parts.find((p) => p.kind === 'attachments')!.bytes, ((await stat(uploads)).blocks + (await stat(original)).blocks) * 512);
    assert.ok(result.agentBytes >= 16_000);
    assert.equal(result.owned.length, 1);
    assert.equal(result.owned[0].cwd, '/projects/Lantern');
    assert.equal((await readFile(original))[0], 1, 'counting never edits a file');
    assert.ok(!JSON.stringify(result.files).includes(root), 'file rows have identities and names, never paths');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('an unreadable folder is reported as partial and unreadable rather than counted as 0', { skip: process.getuid?.() === 0 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ah-storage-unreadable-'));
  const state = join(root, 'state', 'ah');
  const uploads = join(root, 'cache', 'ah', 'uploads');
  const lockedUploads = join(uploads, 'locked');
  const lockedAgents = join(root, 'agents-locked');
  try {
    await mkdir(state, { recursive: true });
    await mkdir(lockedUploads, { recursive: true });
    await mkdir(lockedAgents, { recursive: true });
    await writeFile(join(lockedUploads, 'secret.png'), Buffer.alloc(16_384, 5));
    await writeFile(join(lockedAgents, 'chat.jsonl'), Buffer.alloc(16_384, 6));
    await chmod(lockedUploads, 0o000);
    await chmod(lockedAgents, 0o000);
    const result = await storageFiles(state, uploads, [lockedAgents]);
    assert.equal(result.partial, true);
    assert.equal(result.unreadableCount, 2);
    assert.deepEqual(result.unreadableParts, ['attachments']);
    assert.equal(result.agentPartial, true);
    assert.equal(result.agentBytes, 0);
  } finally {
    await chmod(lockedUploads, 0o700).catch(() => {});
    await chmod(lockedAgents, 0o700).catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});
