import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { chmod, mkdtemp, mkdir, writeFile, symlink, rm, open, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Readable, Writable } from 'node:stream';
import type { ServerResponse } from 'node:http';
import { setRoots } from './files.ts';
import { planArchive, archiveBytes, sendArchive } from './fileArchive.ts';
import { hostRoute, has } from './hosts/operations.ts';

let root: string;
before(async () => { root = await mkdtemp(join(tmpdir(), 'ah-zip-')); setRoots([root]); });
after(() => rm(root, { recursive: true, force: true }));
const bytes = async (plan: Awaited<ReturnType<typeof planArchive>>) => {
  const chunks: Buffer[] = [];
  for await (const chunk of archiveBytes(plan)) chunks.push(chunk);
  return Buffer.concat(chunks);
};

test('a folder is a real ZIP64, including empty folders and Unicode names, without links or dependency folders', async () => {
  const folder = join(root, 'Atlas');
  await mkdir(join(folder, 'empty'), { recursive: true });
  for (const name of ['.git', 'node_modules']) { await mkdir(join(folder, name)); await writeFile(join(folder, name, 'private'), 'left out'); }
  await writeFile(join(folder, 'Orbit 🌍 "notes".txt'), 'hello');
  await symlink('/etc', join(folder, 'escape'));
  await symlink(join(folder, 'Orbit 🌍 "notes".txt'), join(folder, 'inside-link'));
  const plan = await planArchive(folder);
  assert.equal(plan.files, 1);
  assert.equal(plan.bytes, 5);
  assert.equal(plan.skipped, 4);
  assert.equal(plan.links, 2);
  assert.equal(plan.excluded, 2);
  assert.equal(plan.other, 0);
  const zip = join(root, 'test.zip');
  await writeFile(zip, await bytes(plan));
  const names = (await promisify(execFile)('unzip', ['-Z1', zip], { encoding: 'utf8', env: { ...process.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' } })).stdout;
  assert.match(names, /Atlas\/empty\//);
  assert.match(names, /Orbit 🌍 "notes"\.txt/);
  assert.doesNotMatch(names, /private|escape|inside-link/);
  assert.equal((await promisify(execFile)('unzip', ['-p', zip, '*notes*'], { encoding: 'utf8', env: { ...process.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' } })).stdout, 'hello');
  assert.equal((await planArchive(folder, true)).files, 3);
});

test('no outside folder, relative path, or symlink root can broaden access', async () => {
  await assert.rejects(planArchive('/etc'), /outside/);
  await assert.rejects(planArchive('Atlas'), /absolute/);
  await symlink('/etc', join(root, 'outside'));
  await assert.rejects(planArchive(join(root, 'outside')), /outside/);
});

test('changing or replacing a planned file aborts, without a complete archive', async () => {
  const folder = join(root, 'changing'); await mkdir(folder);
  const file = join(folder, 'notes.txt'); await writeFile(file, 'before');
  const plan = await planArchive(folder);
  await writeFile(file, 'after, longer');
  await assert.rejects(bytes(plan), /changed/);
  const again = await planArchive(folder);
  await rename(file, file + '.old'); await symlink('/etc/passwd', file);
  await assert.rejects(bytes(again));
});

test('5 GB is planned exactly and yields bounded chunks; cancel stops the read', async () => {
  const folder = join(root, 'large'); await mkdir(folder);
  const fh = await open(join(folder, 'large.bin'), 'w');
  await fh.truncate(5 * 1024 ** 3); await fh.close();
  const plan = await planArchive(folder);
  assert.equal(plan.bytes, 5 * 1024 ** 3);
  const stream = Readable.from(archiveBytes(plan));
  let seen = 0;
  for await (const chunk of stream) { assert.ok(chunk.length <= 64 * 1024); seen += chunk.length; if (seen > 128 * 1024) break; }
  assert.ok(seen < 256 * 1024);
});

test('an unreadable file refuses the plan before any zip is offered', async () => {
  const folder = join(root, 'unreadable'); await mkdir(folder);
  const file = join(folder, 'notes.txt'); await writeFile(file, 'private');
  await chmod(file, 0);
  try { await assert.rejects(planArchive(folder), (e: { status: number }) => e.status === 403); }
  finally { await chmod(file, 0o600); }
});

test('the confirmed revision is required to stay current; joined hosts gate both read-only routes on fileArchives', async () => {
  const folder = join(root, 'revision'); await mkdir(folder);
  const file = join(folder, 'notes.txt'); await writeFile(file, 'before');
  const plan = await planArchive(folder);
  await writeFile(file, 'after, longer');
  let headers = false;
  const denied = { writeHead() { headers = true; } } as unknown as ServerResponse;
  await assert.rejects(sendArchive(denied, folder, false, plan.revision), (e: { status: number }) => e.status === 409);
  assert.equal(headers, false);
  const chunks: Buffer[] = [];
  const res = new Writable({ write(chunk, _encoding, next) { chunks.push(chunk); next(); } }) as Writable & { writeHead: (status: number, head: Record<string, string>) => void };
  res.writeHead = (status, head) => { assert.equal(status, 200); assert.equal(head['content-type'], 'application/zip'); assert.match(head['content-disposition'], /attachment/); assert.match(head['content-security-policy'], /sandbox/); };
  await sendArchive(res as unknown as ServerResponse, folder, false, null);
  assert.equal(Buffer.concat(chunks).readUInt32LE(), 0x04034b50);
  for (const path of ['/api/fs/archive/plan', '/api/fs/archive']) {
    const route = hostRoute('GET', path)!;
    assert.ok(route);
    assert.equal(route.audit, null);
    assert.equal(has({ fileArchives: 1 }, route.needs), true);
    assert.equal(has({ multiHostExecution: 9 }, route.needs), false);
    assert.equal(hostRoute('POST', path), null);
  }
  assert.equal(hostRoute('GET', '/api/fs/archive')!.stream, 'out');
});

test('one name a zip cannot carry is left out and counted, not the whole folder', async () => {
  const folder = join(root, 'bad-names');
  await mkdir(folder);
  await writeFile(join(folder, 'good.txt'), 'good');
  await writeFile(join(folder, 'bad\\name.txt'), 'bad');
  const plan = await planArchive(folder);
  assert.equal(plan.files, 1);
  assert.equal(plan.other, 1);
  assert.equal(plan.skipped, 1);
  assert.ok(plan.entries.every((e) => !e.name.includes('\\')));
});
