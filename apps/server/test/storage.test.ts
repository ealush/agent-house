import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getDb, disconnectAll } from '../server/db.ts';
import { has, hostRoute } from '../server/hosts/operations.ts';
import { startHouse } from './hosts-bed.ts';
import { cleanup, http, signIn, startAh, until, type Ah } from './helpers.ts';

let ah: Ah;
let cookie: string;
let attachment: string;
let projectId: string;
before(async () => {
  ah = await startAh();
  cookie = await signIn(ah);
  const state = join(ah.dir, 'state', 'ah');
  const uploads = join(ah.dir, 'cache', 'ah', 'uploads');
  mkdirSync(uploads, { recursive: true });
  attachment = join(uploads, 'example-picture.png');
  writeFileSync(attachment, Buffer.alloc(8192, 7));
  const db = getDb(join(state, 'ah.db'));
  await db.checkout.create({ data: { id: 'ck-storage', path: join(ah.dir, 'files', 'old-worktree'), repoRoot: join(ah.dir, 'files', 'Lantern'), kind: 'worktree' } });
  await db.$executeRaw`INSERT INTO transcript_fts (text, title, uid, ref, harness, harness_id, cwd, model, seq, role, at) VALUES (${'An old conversation whose source is no longer on disk.'}, ${'Review the import'}, ${'historic'}, ${'claude:historic'}, ${'claude'}, ${'historic'}, ${join(ah.dir, 'files', 'old-worktree')}, ${''}, ${1}, ${'assistant'}, ${123456789})`;
  await db.conversation.create({ data: { id: 'saved-copy', harness: 'claude', harnessId: 'historic', cwd: join(ah.dir, 'files', 'old-worktree'), title: 'Review the import' } });
  mkdirSync(join(state, 'portable', 'saved-copy'), { recursive: true });
  writeFileSync(join(state, 'portable', 'saved-copy', 'example.json'), JSON.stringify({ example: 'A saved copy.' }));
});
after(async () => { await cleanup(ah); await disconnectAll(); });

test('storage is feature-gated, authenticated and initially returns without waiting for the count', async () => {
  const hello = await http(ah, 'GET', '/api/hello');
  assert.equal(hello.json().features.storage, 2);
  assert.equal((await http(ah, 'GET', '/api/storage')).status, 401);
  const first = await http(ah, 'GET', '/api/storage', { cookie });
  assert.equal(first.status, 200);
  assert.equal(first.json().state, 'counting');
  assert.equal(first.json().automaticCleanup, false);
});

test('the cached count includes the last indexed copy, project generations and attachments without paths or double counting', async () => {
  const summary = await until(async () => {
    const response = await http(ah, 'GET', '/api/storage', { cookie });
    const value = response.json();
    return value.state === 'ready' ? value : null;
  }, 20_000, 'storage snapshot ready');
  assert.equal(summary.parts.reduce((sum: number, p: { bytes: number }) => sum + p.bytes, 0), summary.totalBytes);
  assert.ok(summary.parts.find((p: { kind: string }) => p.kind === 'search').bytes > 0);
  assert.ok(summary.parts.find((p: { kind: string }) => p.kind === 'attachments').bytes >= 8192);
  assert.equal(summary.unreadableCount, 0);
  assert.deepEqual(summary.unreadableParts, []);
  assert.equal(summary.agentPartial, false);
  const response = await http(ah, 'GET', '/api/storage/projects?q=Lantern', { cookie });
  const list = response.json();
  assert.equal(list.total, 1);
  const project = list.items[0];
  projectId = project.id;
  assert.equal(project.name, 'Lantern');
  assert.equal(project.worktrees, 1);
  assert.equal(project.sessionCount, 1);
  assert.ok(project.parts.find((p: { kind: string }) => p.kind === 'copies').bytes > 0);
  assert.ok(!JSON.stringify(summary).includes(ah.dir));
  assert.ok(!JSON.stringify(project).includes(ah.dir));
  assert.equal((await http(ah, 'GET', '/api/storage', { cookie })).json().countedAt, summary.countedAt, 'refresh requests share the cache');
});

test('project and file details are read-only, paginated and keep original bytes', async () => {
  const project = await http(ah, 'GET', `/api/storage/projects/${projectId}?limit=1`, { cookie });
  assert.equal(project.status, 200, project.body);
  assert.equal(project.json().items[0].title, 'Review the import');
  const files = await http(ah, 'GET', '/api/storage/files/attachments?limit=1', { cookie });
  assert.equal(files.json().items[0].name, 'example-picture.png');
  assert.ok(!JSON.stringify(files.json()).includes(ah.dir));
  assert.equal((await http(ah, 'GET', '/api/storage/projects?q=missing', { cookie })).json().total, 0);
  assert.equal((await http(ah, 'GET', `/api/storage/projects/${'0'.repeat(24)}`, { cookie })).status, 404);
  assert.equal((await http(ah, 'POST', '/api/storage', { cookie, body: {} })).status, 404);
  assert.equal(readFileSync(attachment)[0], 7);
  const db = getDb(join(ah.dir, 'state', 'ah', 'ah.db'));
  assert.equal(await db.$queryRaw`SELECT count(*) AS n FROM transcript_fts WHERE ref = ${'claude:historic'}`.then((r: any) => Number(r[0].n)), 1);
});

test('an unreadable folder on a host reports partial and unreadable categories instead of 0', { skip: process.getuid?.() === 0 }, async () => {
  const lockedAh = await startAh({ auth: { mode: 'off' } }, undefined, { tmux: false });
  const locked = join(lockedAh.dir, 'cache', 'ah', 'uploads', 'restricted');
  try {
    mkdirSync(locked, { recursive: true });
    writeFileSync(join(locked, 'hidden.bin'), Buffer.alloc(16_384, 9));
    chmodSync(locked, 0o000);
    const summary = await until(async () => {
      const r = await http(lockedAh, 'GET', '/api/storage');
      const v = r.json();
      return v.countedAt ? v : null;
    }, 20_000, 'partial storage count');
    assert.equal(summary.state, 'partial');
    assert.equal(summary.partial, true);
    assert.ok(summary.unreadableCount >= 1);
    assert.ok(summary.unreadableParts.includes('attachments'));
  } finally {
    try { chmodSync(locked, 0o700); } catch {}
    await cleanup(lockedAh);
  }
});

test('a joined machine answers with its own storage numbers, refuses when offline, and gates on storage: 1', { timeout: 90_000 }, async () => {
  const route = hostRoute('GET', '/api/storage')!;
  assert.ok(route);
  assert.equal(has({ multiHostExecution: 9 }, route.needs), false, 'older runner without storage feature is refused');
  assert.equal(has({ multiHostExecution: 9, storage: 1 }, route.needs), true);

  const house = await startHouse();
  try {
    const { hub, far, farId, wire } = house;
    const farUploads = join(far.dir, 'cache', 'ah', 'uploads');
    mkdirSync(farUploads, { recursive: true });
    writeFileSync(join(farUploads, 'remote-only.bin'), Buffer.alloc(65_536, 4));
    const hubUploads = join(hub.dir, 'cache', 'ah', 'uploads');
    mkdirSync(hubUploads, { recursive: true });
    writeFileSync(join(hubUploads, 'hub-only.bin'), Buffer.alloc(8192, 2));

    const farSummary = await until(async () => {
      const r = await http(hub, 'GET', `/api/storage?host=${farId}`);
      assert.equal(r.status, 200, r.body);
      const v = r.json();
      return v.countedAt ? v : null;
    }, 20_000, 'joined host storage counted');
    const farFiles = (await http(hub, 'GET', `/api/storage/files/attachments?host=${farId}`)).json();
    assert.ok(farFiles.items.some((f: { name: string }) => f.name === 'remote-only.bin'), 'joined host lists its own files');
    assert.ok(!farFiles.items.some((f: { name: string }) => f.name === 'hub-only.bin'), 'joined host does not return hub files');
    assert.ok(farSummary.parts.find((p: { kind: string }) => p.kind === 'attachments').bytes >= 65_536);

    wire.cut();
    await until(async () => {
      const r = await http(hub, 'GET', `/api/storage?host=${farId}`);
      return r.status === 503 && r.json().code === 'host_unavailable';
    }, 10_000, 'offline joined host reports unavailable');
  } finally {
    await house.close();
  }
});
