import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { appendFile, chmod, mkdtemp, mkdir, readFile, writeFile, symlink, rm, open, rename } from 'node:fs/promises';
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
  // Names from the central directory bytes: macOS unzip prints emoji as �???.
  const zipBytes = await readFile(zip);
  const ending = zipBytes.length - 98; // ZIP64 end record, then locator, then end record
  assert.equal(zipBytes.readUInt32LE(ending), 0x06064b50);
  const names: string[] = [];
  let at = Number(zipBytes.readBigUInt64LE(ending + 48));
  for (let i = 0, n = Number(zipBytes.readBigUInt64LE(ending + 24)); i < n; i++) {
    assert.equal(zipBytes.readUInt32LE(at), 0x02014b50);
    const nameLength = zipBytes.readUInt16LE(at + 28);
    names.push(zipBytes.subarray(at + 46, at + 46 + nameLength).toString('utf8'));
    at += 46 + nameLength + zipBytes.readUInt16LE(at + 30) + zipBytes.readUInt16LE(at + 32);
  }
  assert.deepEqual(names.sort(), ['Atlas/', 'Atlas/Orbit 🌍 "notes".txt', 'Atlas/empty/']);
  assert.equal((await promisify(execFile)('unzip', ['-p', zip, '*notes*'], { encoding: 'utf8', env: { ...process.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' } })).stdout, 'hello');
  assert.equal((await planArchive(folder, true)).files, 3);
});

test('no outside folder, relative path, or symlink root can broaden access', async () => {
  await assert.rejects(planArchive('/etc'), /outside/);
  await assert.rejects(planArchive('Atlas'), /absolute/);
  await symlink('/etc', join(root, 'outside'));
  await assert.rejects(planArchive(join(root, 'outside')), /outside/);
});

test('a shorter or replaced planned file aborts, without a complete archive', async () => {
  const folder = join(root, 'changing'); await mkdir(folder);
  const file = join(folder, 'notes.txt'); await writeFile(file, 'before');
  const plan = await planArchive(folder);
  await writeFile(file, 'x');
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

test('one unreadable file is left out and counted; the folder itself unreadable refuses', async () => {
  const folder = join(root, 'unreadable'); await mkdir(folder);
  const file = join(folder, 'notes.txt'); await writeFile(file, 'private');
  await writeFile(join(folder, 'good.txt'), 'good');
  await chmod(file, 0);
  try {
    const plan = await planArchive(folder);
    assert.equal(plan.files, 1);
    assert.equal(plan.unreadable, 1);
    assert.equal(plan.skipped, 1);
    const zip = await bytes(plan);
    assert.ok(zip.includes(Buffer.from('good')));
    assert.ok(!zip.includes(Buffer.from('private')));
  } finally { await chmod(file, 0o600); }
  await chmod(folder, 0);
  try { await assert.rejects(planArchive(folder), (e: { status: number }) => e.status === 403); }
  finally { await chmod(folder, 0o700); }
});

test('a file swapped for a named pipe answers 409 at once; a growing log goes in at its announced length', async () => {
  const folder = join(root, 'growing'); await mkdir(folder);
  const log = join(folder, 'log.txt'); await writeFile(log, 'x'.repeat(200_000));
  const plan = await planArchive(folder);
  const chunks: Buffer[] = [];
  let appended = false;
  for await (const chunk of archiveBytes(plan)) {
    chunks.push(chunk);
    if (!appended && chunks.length > 2) { appended = true; await appendFile(log, 'y'.repeat(50_000)); }
  }
  const zip = Buffer.concat(chunks);
  const out = join(root, 'growing.zip'); await writeFile(out, zip);
  const content = (await promisify(execFile)('unzip', ['-p', out, 'growing/log.txt'], { encoding: 'utf8', maxBuffer: 1024 * 1024 })).stdout;
  assert.equal(content, 'x'.repeat(200_000));
  const pipeFolder = join(root, 'pipe-swap'); await mkdir(pipeFolder);
  const swapped = join(pipeFolder, 'notes.txt'); await writeFile(swapped, 'before');
  const pipePlan = await planArchive(pipeFolder);
  await rm(swapped);
  await promisify(execFile)('mkfifo', [swapped]);
  const started = Date.now();
  await assert.rejects(bytes(pipePlan), (e: { status: number }) => e.status === 409);
  assert.ok(Date.now() - started < 1000, 'archive answered within a second');
});

test('an executable file keeps its mark in the zip', async () => {
  const folder = join(root, 'executable'); await mkdir(folder);
  const file = join(folder, 'run.sh'); await writeFile(file, '#!/bin/sh\n');
  await chmod(file, 0o755);
  const zip = await bytes(await planArchive(folder));
  const at = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])); // the file's record, after its folder's
  assert.ok(at > 0, 'central directory present');
  assert.equal(zip.readUInt16LE(at + 4) >> 8, 3, 'made by Unix');
  assert.equal((zip.readUInt32LE(at + 38) >>> 16) & 0o777, 0o755);
});

test('the confirmed revision is required to stay current; joined hosts gate both read-only routes on fileArchives', async () => {
  const folder = join(root, 'revision'); await mkdir(folder);
  const file = join(folder, 'notes.txt'); await writeFile(file, 'before');
  const plan = await planArchive(folder);
  await writeFile(file, 'x');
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
