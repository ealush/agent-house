import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StorageService } from './service.ts';
import type { FileCount } from './model.ts';

const files = (): FileCount => ({ databaseId: '', databaseBytes: 1000, totalBytes: 1200, availableBytes: 5000, agentBytes: 90, partial: false, unreadableCount: 0, unreadableParts: [], agentPartial: false, parts: [{ kind: 'search', bytes: 0 }, { kind: 'other', bytes: 1200 }], owned: [], files: [] });

test('the first read returns before counting, requests share one count, and the cache expires after five minutes', async () => {
  let release!: (f: FileCount) => void;
  let n = 0;
  let clock = 1000;
  const storage = new StorageService({ host: () => 'Example computer', files: () => { n++; return new Promise((r) => { release = r; }); }, index: async () => ({ searchBytes: 600, freeBytes: 200, sources: [] }), checkouts: async () => [], sessions: () => [], now: () => clock });
  assert.equal(storage.view().state, 'counting');
  storage.view(); storage.view();
  assert.equal(n, 1);
  release(files());
  await new Promise((r) => setImmediate(r));
  const counted = storage.view();
  assert.equal(counted.state, 'ready');
  assert.equal(counted.countedAt, 1000);
  assert.deepEqual(counted.parts, [{ kind: 'search', bytes: 600 }, { kind: 'other', bytes: 600 }]);
  assert.equal(counted.freeDatabaseBytes, 200);
  clock += 299_999;
  storage.view(); assert.equal(n, 1);
  clock++;
  storage.view(); assert.equal(n, 2);
  release(files());
});

test('a failed index count retains known disk sizes and says the count is partial', async () => {
  const storage = new StorageService({ host: () => 'Example computer', files: async () => files(), index: async () => { throw new Error('reader stopped for a save'); }, checkouts: async () => [], sessions: () => [] });
  storage.view();
  await new Promise((r) => setImmediate(r));
  assert.equal(storage.view().state, 'partial');
  assert.equal(storage.view().totalBytes, 1200);
});
