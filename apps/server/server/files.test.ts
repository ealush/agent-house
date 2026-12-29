import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { appendFile, chmod, mkdir, mkdtemp, readFile, symlink, utimes, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable, Writable } from 'node:stream';
import { streamToFile, keepUploads, DEFAULT_UPLOAD_LIMITS } from './uploads.ts';
import { ReadGate } from './readGate.ts';
import { safePath, list, receive, FsError, setRoots, clearUploadDir, dirStatus, byteRange, mediaType, sendFile } from './files.ts';

// Tests browse under the system temp dir; nothing else is a root.
setRoots([tmpdir()]);
const age = (path: string) => utimes(path, new Date(Date.now() - 2 * 86400_000), new Date(Date.now() - 2 * 86400_000));

test('a growing download sends only the length it announced, and unreadable files fail before headers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ah-fs-'));
  const path = join(dir, 'Orbit 🌍 "draft\'s".txt');
  await writeFile(path, 'before');
  const chunks: Buffer[] = [];
  let ready: Promise<void>;
  const res = new Writable({ write(chunk, _encoding, next) { chunks.push(chunk); next(); } }) as Writable & { writeHead: (status: number, headers: Record<string, string>) => void };
  res.writeHead = (_status, headers) => { assert.match(headers['content-disposition'], /%27/); ready = appendFile(path, 'after'); };
  // Hold the first filesystem read until the append is complete, as a busy agent can
  // finish a write after the response's size was announced.
  res.on('pipe', (source) => { source.pause(); void ready.then(() => source.resume()); });
  await sendFile(res as unknown as ServerResponse, path, true);
  assert.equal(Buffer.concat(chunks).toString(), 'before');
  await chmod(path, 0);
  let headers = false;
  const denied = { writeHead() { headers = true; } } as unknown as ServerResponse;
  try { await assert.rejects(sendFile(denied, path, true), (e: FsError) => e.status === 403); }
  finally { await chmod(path, 0o600); }
  assert.equal(headers, false);
});

test('a named pipe is refused at once, not waited on for a writer', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ah-fs-'));
  const pipe = join(dir, 'pipe');
  await promisify(execFile)('mkfifo', [pipe]);
  const denied = { writeHead() { throw new Error('headers sent for a pipe'); } } as unknown as ServerResponse;
  const started = Date.now();
  await assert.rejects(sendFile(denied, pipe, true), (e: FsError) => e.status === 400);
  assert.ok(Date.now() - started < 1000, 'sendFile answered within a second');
});

test('paths are confined to the configured roots, symlinks included', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ah-fs-'));
  await symlink('/etc', join(dir, 'escape'));
  await assert.rejects(safePath('/etc/passwd'), (e: FsError) => e.status === 403);
  await assert.rejects(safePath(join(dir, 'escape/passwd')), (e: FsError) => e.status === 403);
  await assert.rejects(safePath('relative/path'), (e: FsError) => e.status === 400);
  assert.equal(await safePath(dir), dir);
});

test('dirStatus offers a new folder only inside the roots, under an existing parent', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ah-fs-'));
  await writeFile(join(dir, 'notes.txt'), 'n');
  assert.equal(await dirStatus(dir), 'dir');
  assert.equal(await dirStatus(join(dir, 'fresh')), 'new');
  assert.equal(await dirStatus(join(dir, 'a', 'b')), 'missing');
  assert.equal(await dirStatus(join(dir, 'notes.txt')), 'file');
  assert.equal(await dirStatus('/etc/ah-nope'), 'outside');
  assert.equal(await dirStatus('/etc'), 'dir'); // starting in any existing folder stays allowed
  assert.equal(await dirStatus('relative'), 'missing');
});

test('listing hides dotfiles unless asked, folders first', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ah-fs-'));
  await writeFile(join(dir, 'b.txt'), 'b');
  await writeFile(join(dir, '.secret'), 's');
  await import('node:fs/promises').then((f) => f.mkdir(join(dir, 'z-dir')));
  const shown = await list(dir, false);
  assert.deepEqual(shown.entries.map((e) => e.name), ['z-dir', 'b.txt']);
  assert.ok((await list(dir, true)).entries.some((e) => e.name === '.secret'));
});

/** How many went: what these rows count. */
const cleared = async (...a: Parameters<typeof clearUploadDir>) => (await clearUploadDir(...a)).removed;

test('clearUploadDir removes only the uploads directory contents', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ah-fs-'));
  const uploads = join(root, 'ah', 'uploads');
  await mkdir(uploads, { recursive: true });
  await writeFile(join(uploads, 'shot.png'), 'png');
  await age(join(uploads, 'shot.png'));
  await mkdir(join(uploads, 'sub'));
  await writeFile(join(uploads, 'sub', 'inner.txt'), 'in');
  await age(join(uploads, 'sub', 'inner.txt'));
  await writeFile(join(root, 'keep.txt'), 'keep');

  assert.equal(await cleared(uploads), 2);
  assert.equal(existsSync(join(uploads, 'shot.png')), false);
  assert.equal(existsSync(join(uploads, 'sub')), false);
  assert.equal(existsSync(uploads), true);
  assert.equal(await readFile(join(root, 'keep.txt'), 'utf8'), 'keep');
});

test('clearUploadDir creates a missing uploads directory and refuses anything else', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ah-fs-'));
  const uploads = join(root, 'ah', 'uploads');
  await writeFile(join(root, 'keep.txt'), 'keep');
  assert.equal(await cleared(uploads), 0);
  assert.equal(existsSync(uploads), true);

  const evil = await mkdtemp(join(tmpdir(), 'ah-evil-'));
  await writeFile(join(evil, 'precious'), 'no');
  const link = join(root, 'linked-uploads');
  await symlink(evil, link);
  await assert.rejects(() => clearUploadDir(link), /refusing to clear/);
  await assert.rejects(() => clearUploadDir(root), /refusing to clear/);
  assert.equal(await readFile(join(evil, 'precious'), 'utf8'), 'no');
  assert.equal(await readFile(join(root, 'keep.txt'), 'utf8'), 'keep');
});

test('Clear keeps referenced files, referenced folders and upload parts, while removing unrelated files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ah-clear-'));
  const uploads = join(root, 'ah', 'uploads');
  await mkdir(join(uploads, 'folder'), { recursive: true });
  const paths = ['draft.png', 'job with spaces.txt', 'unused.png', '.upload.part-abcd1234', 'folder/keep.txt'].map((name) => join(uploads, name));
  for (const path of paths) { await writeFile(path, 'content'); await age(path); }
  const removed = await cleared(uploads, async () => ({ content: [JSON.stringify({ then: { text: encodeURIComponent(paths[1]) } }), { files: [paths[4]] }] }), () => [{ parts: [{ body: paths[0] }] }]);
  assert.equal(removed, 1);
  assert.equal(existsSync(paths[2]), false);
  for (const index of [0, 1, 3, 4]) assert.equal(await readFile(paths[index], 'utf8'), 'content');
});

test('Clear reads live drafts after the durable lookup, and a failed lookup preserves files', async () => {
  const uploads = join(await mkdtemp(join(tmpdir(), 'ah-clear-')), 'ah', 'uploads');
  await mkdir(uploads, { recursive: true });
  const file = join(uploads, 'keep.png');
  await writeFile(file, 'picture');
  await age(file);
  let live: unknown[] = [];
  assert.equal(await cleared(uploads, async () => {
    await new Promise((r) => setImmediate(r));
    live = [{ text: file }];
    return { content: [] };
  }, () => live), 0);
  await assert.rejects(clearUploadDir(uploads, async () => { throw new Error('cannot read pending work'); }), /cannot read pending work/);
  assert.equal(await readFile(file, 'utf8'), 'picture');
});

test('Clear spares a receiving upload and its handover to the composer', async () => {
  const uploads = join(await mkdtemp(join(tmpdir(), 'ah-clear-')), 'ah', 'uploads');
  await mkdir(uploads, { recursive: true });
  const body = new PassThrough();
  const target = join(uploads, 'arriving.png');
  const receiving = streamToFile(body, target, { ...DEFAULT_UPLOAD_LIMITS, minFreeBytes: 0 });
  body.write('first');
  await writeFile(join(uploads, 'unused.txt'), 'unused');
  await age(join(uploads, 'unused.txt'));
  assert.equal(await cleared(uploads), 1);
  body.end('last');
  await receiving;
  assert.equal(await readFile(target, 'utf8'), 'firstlast');
  assert.equal(await cleared(uploads), 0, 'the path just returned to the composer is still needed');
});

test('a portable read that has not discovered its attachments yet keeps the folder readable', async () => {
  const uploads = join(await mkdtemp(join(tmpdir(), 'ah-clear-copy-')), 'ah', 'uploads');
  await mkdir(uploads, { recursive: true });
  const file = join(uploads, 'source.png');
  await writeFile(file, 'original bytes');
  await age(file);
  const release = keepUploads(uploads);
  try { assert.equal(await cleared(uploads), 0); }
  finally { release(); }
  assert.equal(await cleared(uploads), 1);
});

test('one durable scan and a journal keep references added during the scan; unrelated writes do not retain files', async () => {
  const uploads = join(await mkdtemp(join(tmpdir(), 'ah-clear-race-')), 'ah', 'uploads');
  await mkdir(uploads, { recursive: true });
  const file = join(uploads, 'new-job.png');
  await writeFile(file, 'still needed');
  await age(file);
  await writeFile(join(uploads, 'unused.png'), 'unneeded');
  await age(join(uploads, 'unused.png'));
  const gate = new ReadGate();
  let scans = 0;
  const removed = await cleared(uploads, async () => {
    scans++;
    const end = await gate.toWrite([JSON.stringify({ text: file })]);
    end();
    const another = await gate.toWrite(['a save without any attachment']);
    another();
    return { content: [] };
  }, () => [], (add) => gate.watchWrites(add));
  assert.equal(scans, 1);
  assert.equal(removed, 1);
  assert.equal(await readFile(file, 'utf8'), 'still needed');
});

test('uploads never overwrite and strip path tricks from names', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ah-fs-'));
  const a = await receive(Readable.from([Buffer.from('one')]), dir, 'shot.png', 1024);
  const b = await receive(Readable.from([Buffer.from('two')]), dir, 'shot.png', 1024);
  const c = await receive(Readable.from([Buffer.from('x')]), dir, '../../evil.sh', 1024);
  assert.equal(a, join(dir, 'shot.png'));
  assert.equal(b, join(dir, 'shot (1).png'));
  assert.equal(c, join(dir, 'evil.sh'));
  assert.equal(await readFile(b, 'utf8'), 'two');
  await assert.rejects(receive(Readable.from([Buffer.alloc(2048)]), dir, 'big.bin', 1024), (e: FsError) => e.status === 413);
});

test('byteRange reads one range of a Range header and answers whole for the rest', () => {
  assert.deepEqual(byteRange('bytes=0-1', 10), { start: 0, end: 1 });
  assert.deepEqual(byteRange('bytes=4-', 10), { start: 4, end: 9 });
  assert.deepEqual(byteRange('bytes=5-100', 10), { start: 5, end: 9 }, 'an end past the file is clipped');
  assert.deepEqual(byteRange('bytes=-3', 10), { start: 7, end: 9 });
  assert.deepEqual(byteRange('bytes=-30', 10), { start: 0, end: 9 });
  assert.equal(byteRange('bytes=10-', 10), 'unsatisfiable');
  assert.equal(byteRange('bytes=-0', 10), 'unsatisfiable');
  assert.equal(byteRange('bytes=0-', 0), 'unsatisfiable');
  for (const header of [undefined, '', 'bytes=-', 'bytes=5-2', 'bytes=0-1,4-5', 'items=0-1', 'bytes=a-b']) {
    assert.equal(byteRange(header, 10), null, String(header));
  }
});

test('mediaType knows pictures, video and sound by extension, nothing else', () => {
  assert.equal(mediaType('/a/b/Clip.MP4'), 'video/mp4');
  assert.equal(mediaType('/a/b.mov'), 'video/quicktime');
  assert.equal(mediaType('/a/b.png'), 'image/png');
  assert.equal(mediaType('/a/b.m4a'), 'audio/mp4');
  for (const path of ['/a/b.svg', '/a/b.html', '/a/b', '/a/.mp4rc']) assert.equal(mediaType(path), null, path);
});

test('a file is served whatever it’s called', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ah-fs-'));
  const name = 'スクリーンショット "1".txt';
  await writeFile(join(dir, name), 'seen');
  const server = createServer((_req, res) => void sendFile(res, join(dir, name), true).catch((err) => res.headersSent || res.writeHead(500).end(String(err))));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    assert.equal(await r.text(), 'seen');
    assert.equal(decodeURIComponent(/filename\*=UTF-8''(\S+)/.exec(r.headers.get('content-disposition')!)![1]), name);
  } finally {
    server.close();
  }
});
