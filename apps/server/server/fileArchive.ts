// ZIP64 with stored entries: one file descriptor and at most 64 KiB of payload at
// a time. A bounded metadata walk says the size first. No external archiver, shell,
// temporary payload copy or symlink traversal.
import { constants } from 'node:fs';
import { access, lstat, open, opendir, realpath } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { basename, join, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32 } from 'node:zlib';
import { encodedFileName, FsError, safePath } from './files.ts';

type Entry = { path: string; name: string; dir: boolean; size: number; mtimeMs: number; dev: number; ino: number; mode: number };
export type ArchivePlan = { name: string; files: number; bytes: number; skipped: number; links: number; excluded: number; other: number; unreadable: number; revision: string; entries: Entry[] };
const changed = () => new FsError(409, 'a file changed; check the size and download again');
// A file that only grew (a log an agent is writing) still goes in at its announced
// length, as a single download does; replaced or shorter may end the zip.
const stillThere = (e: Entry, s: Stats) => e.dev === s.dev && e.ino === s.ino && s.size >= e.size;

export async function planArchive(input: string, includeDependencies = false): Promise<ArchivePlan> {
  const folder = await safePath(input);
  if (!(await lstat(folder)).isDirectory()) throw new FsError(400, 'not a directory');
  const entries: Entry[] = [];
  let files = 0, bytes = 0, links = 0, excluded = 0, other = 0, unreadable = 0;
  let visited = 0;
  let metadataBytes = 0;
  const rootName = basename(folder) || 'files';
  async function walk(path: string, name: string, depth: number) {
    if (++visited > 100_000 || depth > 128) throw new FsError(413, 'too many files or folders; download a smaller folder');
    metadataBytes += Buffer.byteLength(path) + Buffer.byteLength(name) + 128;
    if (metadataBytes > 16 * 1024 * 1024) throw new FsError(413, 'too many file names; download a smaller folder');
    // One name a zip cannot carry safely is left out and counted, not the whole folder.
    if (/[\\\x00-\x1f]/.test(name)) { if (depth === 0) throw new FsError(400, 'a file name cannot be represented safely in a zip'); other++; return; }
    const s = await lstat(path).catch(() => null);
    if (!s) {
      if (depth === 0) throw new FsError(403, 'a file cannot be read');
      unreadable++; return;
    }
    if (s.isSymbolicLink()) { links++; return; }
    if (!s.isFile() && !s.isDirectory()) { other++; return; }
    // Recheck every directory: an ancestor may have been replaced while walking.
    const real = await realpath(path).catch(() => null);
    if (!real) {
      if (depth === 0) throw new FsError(403, 'a file cannot be read');
      unreadable++; return;
    }
    if (real !== path || (real !== folder && !real.startsWith(folder + sep))) throw changed();
    // One unreadable file is left out, counted and said, like a link; only the
    // folder itself being unreadable refuses the whole download.
    const readable = await access(path, s.isDirectory() ? constants.R_OK | constants.X_OK : constants.R_OK).then(() => true, () => false);
    if (!readable) {
      if (depth === 0) throw new FsError(403, 'a file cannot be read');
      unreadable++; return;
    }
    const dir = s.isDirectory();
    entries.push({ path, name: name + (dir ? '/' : ''), dir, size: dir ? 0 : s.size, mtimeMs: s.mtimeMs, dev: s.dev, ino: s.ino, mode: s.mode });
    if (!dir) { files++; bytes += s.size; return; }
    const children = await opendir(path).catch(() => null);
    if (!children) {
      if (depth === 0) throw new FsError(403, 'a folder cannot be read');
      entries.pop(); unreadable++; return;
    }
    for await (const { name: child } of children) {
      if (!includeDependencies && (child === '.git' || child === 'node_modules')) { excluded++; continue; }
      await walk(join(path, child), `${name}/${child}`, depth + 1);
    }
  }
  await walk(folder, rootName, 0);
  entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const revision = createHash('sha256').update(JSON.stringify(entries)).digest('hex');
  return { name: rootName + '.zip', files, bytes, skipped: links + excluded + other + unreadable, links, excluded, other, unreadable, revision, entries };
}

function stamp(ms: number): [number, number] {
  const d = new Date(ms);
  const year = Math.max(1980, Math.min(2107, d.getFullYear()));
  return [(d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()];
}

function local(e: Entry) {
  const name = Buffer.from(e.name);
  if (name.length > 65535) throw new FsError(400, 'a file name is too long for a zip');
  const b = Buffer.alloc(30 + name.length + 20);
  const [time, date] = stamp(e.mtimeMs);
  b.writeUInt32LE(0x04034b50, 0);
  b.writeUInt16LE(45, 4); b.writeUInt16LE(0x808, 6);
  b.writeUInt16LE(time, 10); b.writeUInt16LE(date, 12);
  b.writeUInt32LE(0xffffffff, 18); b.writeUInt32LE(0xffffffff, 22);
  b.writeUInt16LE(name.length, 26); b.writeUInt16LE(20, 28);
  name.copy(b, 30);
  const p = 30 + name.length;
  b.writeUInt16LE(1, p); b.writeUInt16LE(16, p + 2);
  b.writeBigUInt64LE(BigInt(e.size), p + 4); b.writeBigUInt64LE(BigInt(e.size), p + 12);
  return b;
}

function descriptor(e: Entry, crc: number) {
  const b = Buffer.alloc(24);
  b.writeUInt32LE(0x08074b50, 0); b.writeUInt32LE(crc, 4);
  b.writeBigUInt64LE(BigInt(e.size), 8); b.writeBigUInt64LE(BigInt(e.size), 16);
  return b;
}

function central(e: Entry, crc: number, offset: bigint) {
  const name = Buffer.from(e.name);
  const b = Buffer.alloc(46 + name.length + 28);
  const [time, date] = stamp(e.mtimeMs);
  b.writeUInt32LE(0x02014b50, 0);
  b.writeUInt16LE((3 << 8) | 45, 4); b.writeUInt16LE(45, 6); b.writeUInt16LE(0x808, 8); // made by Unix (3), so the mode below counts
  b.writeUInt16LE(time, 12); b.writeUInt16LE(date, 14); b.writeUInt32LE(crc, 16);
  b.writeUInt32LE(0xffffffff, 20); b.writeUInt32LE(0xffffffff, 24);
  b.writeUInt16LE(name.length, 28); b.writeUInt16LE(28, 30);
  b.writeUInt32LE((((e.mode & 0xffff) << 16) | (e.dir ? 0x10 : 0)) >>> 0, 38); // Unix mode, executable mark included
  b.writeUInt32LE(0xffffffff, 42);
  name.copy(b, 46);
  const p = 46 + name.length;
  b.writeUInt16LE(1, p); b.writeUInt16LE(24, p + 2);
  b.writeBigUInt64LE(BigInt(e.size), p + 4); b.writeBigUInt64LE(BigInt(e.size), p + 12); b.writeBigUInt64LE(offset, p + 20);
  return b;
}

function ending(n: number, start: bigint, size: bigint) {
  const b = Buffer.alloc(98);
  b.writeUInt32LE(0x06064b50, 0); b.writeBigUInt64LE(44n, 4);
  b.writeUInt16LE(45, 12); b.writeUInt16LE(45, 14);
  b.writeBigUInt64LE(BigInt(n), 24); b.writeBigUInt64LE(BigInt(n), 32);
  b.writeBigUInt64LE(size, 40); b.writeBigUInt64LE(start, 48);
  b.writeUInt32LE(0x07064b50, 56); b.writeBigUInt64LE(start + size, 64); b.writeUInt32LE(1, 72);
  b.writeUInt32LE(0x06054b50, 76); b.writeUInt16LE(0xffff, 84); b.writeUInt16LE(0xffff, 86);
  b.writeUInt32LE(0xffffffff, 88); b.writeUInt32LE(0xffffffff, 92);
  return b;
}

/** The generator's next read happens only after its consumer asks: pipeline supplies
 * backpressure and closes it on disconnect. Files that mutate leave an incomplete ZIP. */
export async function* archiveBytes(plan: ArchivePlan): AsyncGenerator<Buffer> {
  let offset = 0n;
  const records: Array<{ crc: number; offset: bigint }> = [];
  for (const e of plan.entries) {
    if (await realpath(e.path) !== e.path) throw changed();
    // O_NONBLOCK: a file swapped for a named pipe between plan and reading must
    // answer 409 at once, not wait for a writer on a libuv file thread.
    const fh = e.dir ? null : await open(e.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => { throw changed(); });
    let crc = 0;
    try {
      const s = fh ? await fh.stat() : await lstat(e.path);
      if (e.dir ? !s.isDirectory() || s.dev !== e.dev || s.ino !== e.ino : !s.isFile() || !stillThere(e, s)) throw changed();
      records.push({ crc: 0, offset });
      const head = local(e); yield head; offset += BigInt(head.length);
      if (fh) {
        let read = 0;
        while (read < e.size) {
          const b = Buffer.allocUnsafe(Math.min(64 * 1024, e.size - read));
          const { bytesRead } = await fh.read(b, 0, b.length, read);
          if (!bytesRead) throw changed();
          const chunk = b.subarray(0, bytesRead);
          crc = crc32(chunk, crc); read += bytesRead;
          yield chunk; offset += BigInt(bytesRead);
        }
        if (!stillThere(e, await fh.stat())) throw changed();
      }
      records[records.length - 1].crc = crc;
      const tail = descriptor(e, crc); yield tail; offset += BigInt(tail.length);
    } finally {
      await fh?.close();
    }
  }
  const start = offset;
  for (let i = 0; i < plan.entries.length; i++) {
    const b = central(plan.entries[i], records[i].crc, records[i].offset);
    yield b; offset += BigInt(b.length);
  }
  yield ending(plan.entries.length, start, offset - start);
}

export async function sendArchive(res: ServerResponse, input: string, includeDependencies: boolean, revision: string | null) {
  const plan = await planArchive(input, includeDependencies);
  if (revision && revision !== plan.revision) throw changed();
  const name = plan.name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  res.writeHead(200, {
    'content-type': 'application/zip',
    'content-disposition': `attachment; filename="${name}"; filename*=UTF-8''${encodedFileName(plan.name)}`,
    // WebKit refuses a framed DENY / frame-ancestors 'none' answer before it
    // sees the attachment; this zip alone may be framed by its own page.
    'x-frame-options': 'SAMEORIGIN',
    'content-security-policy': "sandbox; default-src 'none'; frame-ancestors 'self'",
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  });
  await pipeline(Readable.from(archiveBytes(plan), { objectMode: false, highWaterMark: 64 * 1024 }), res);
}
