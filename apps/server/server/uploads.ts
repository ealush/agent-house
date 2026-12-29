// Uploads, streamed: a phone's screen recording runs to hundreds of megabytes, so
// a body is written to disk as it arrives and never held in memory. Each upload
// goes to a hidden `.part` file first and takes its name only once every byte is
// in, so a cut connection, a refused size or a crash never leaves a half file
// under a real name. Limits are explicit and configurable (`uploads` in config):
// one file's size, the total ah's own upload folder may hold, and the free space
// that must stay on the disk.
import { link, open, readdir, rm, stat, statfs } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import type { IncomingMessage } from 'node:http';
import type { Readable } from 'node:stream';
import { DomainError } from './errors.ts';

export type UploadLimits = {
  /** Largest single upload. */
  maxBytes: number;
  /** Most ah's own upload folder may hold (pasted and attached files). Not applied to Files uploads into your folders. */
  maxTotalBytes: number;
  /** Free space an upload must leave on the disk it lands on. */
  minFreeBytes: number;
  /** An upload that sends nothing for this long is dropped (a phone that went away mid-upload). */
  idleMs: number;
};

export const DEFAULT_UPLOAD_LIMITS: UploadLimits = {
  maxBytes: 4 * 1024 ** 3,
  maxTotalBytes: 20 * 1024 ** 3,
  minFreeBytes: 1024 ** 3,
  idleMs: 120_000,
};

/** A refused or failed upload. `code` lets clients tell the cases apart without reading the message. */
export class UploadError extends DomainError {
  declare readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(status, message, code);
  }
}

const PART = /^\.[\w.-]*\.part-[0-9a-f]{8}$/;

const gb = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1).replace(/\.0$/, '')} GB` : `${Math.round(n / 1024 ** 2)} MB`);

/** The size the client says it's sending, when it says (raw bodies always do; chunked ones don't). */
export function declaredLength(req: Partial<Pick<IncomingMessage, 'headers'>>): number | null {
  const raw = req.headers?.['content-length'];
  if (raw === undefined) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/** What one upload takes of the folder's limit: all it will be, from before its first byte. `over`: the last count that had begun when it ended. */
type Claim = { bytes: number; part: string; path: string | null; over: number | null };
/**
 * The uploads under way in ah's own upload folder, by folder: uploads that arrive at once would each find the room free that
 * another is about to fill. One that's over stays for the counts that had begun by then: they may have looked before its file was there.
 */
const underWay = new Map<string, { claims: Set<Claim>; counting: Set<number> }>();
let counts = 0;

const activeFiles = new Map<string, number>();
const justUploaded = new Map<string, number>();
const readers = new Map<string, number>();
/** A portable read can discover attachment names later: keep its input folder readable until copying ends. */
export function keepUploads(dir: string): () => void {
  const path = resolve(dir);
  readers.set(path, (readers.get(path) ?? 0) + 1);
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    const n = readers.get(path)! - 1;
    if (n) readers.set(path, n); else readers.delete(path);
  };
}
/** The composer needs time to save the path an upload returns: Clear must not remove it between those requests. */
const HAND_OVER_MS = 60_000;

export function uploadInUse(path: string): boolean {
  const here = resolve(path);
  const below = here + '/';
  if ([...readers.keys()].some((dir) => here === dir || here.startsWith(dir + '/'))) return true;
  const now = Date.now();
  for (const [file, until] of justUploaded) if (until <= now) justUploaded.delete(file);
  return [...activeFiles.keys(), ...justUploaded.keys()].some((file) => file === here || file.startsWith(below));
}

/**
 * Takes `more` bytes of the folder's limit for this upload, or what is left when that's at least `least`. Refuses when it isn't.
 * Between the count and the claim nothing is awaited, so no two uploads get the same room.
 */
async function claimRoom(dir: string, claim: Claim, more: number, limits: UploadLimits, least = more): Promise<void> {
  const at = underWay.get(dir) ?? { claims: new Set<Claim>(), counting: new Set<number>() };
  underWay.set(dir, at);
  const mine = ++counts;
  at.counting.add(mine);
  try {
    const names = await readdir(dir).catch(() => [] as string[]);
    const sizes = await Promise.all(names.map((n) => stat(join(dir, n)).then((s) => (s.isFile() ? s.size : 0), () => 0)));
    // Theirs count by what they claimed, not by what is written of them so far.
    const claims = [...at.claims].filter((c) => c.over === null || c.over >= mine);
    const theirs = new Set(claims.flatMap((c) => (c.path ? [c.part, c.path] : [c.part])));
    const held = names.reduce((sum, n, i) => (theirs.has(join(dir, n)) ? sum : sum + sizes[i]!), 0);
    let coming = 0;
    for (const c of claims) coming += c.bytes;
    const room = limits.maxTotalBytes - held - coming;
    if (room < least) {
      const others = coming - claim.bytes;
      throw new UploadError(507, 'upload_quota', `ah's upload folder holds ${gb(held)} of its ${gb(limits.maxTotalBytes)}${others > 0 ? `, and ${gb(others)} more are being uploaded` : ''}; clear it in Settings → System, or raise "uploads.maxTotalBytes".`);
    }
    claim.bytes += Math.min(more, room);
    at.claims.add(claim);
  } finally {
    at.counting.delete(mine);
    tidy(dir);
  }
}

/** The upload is over: from now on its file counts by itself (`bytes` of it), or nothing does. */
function giveBack(dir: string, claim: Claim, bytes: number): void {
  claim.bytes = bytes;
  claim.over = counts;
  tidy(dir);
}

function tidy(dir: string): void {
  const at = underWay.get(dir);
  if (!at) return;
  const first = Math.min(...at.counting);
  for (const c of at.claims) if (c.over !== null && c.over < first) at.claims.delete(c);
  if (!at.claims.size && !at.counting.size) underWay.delete(dir);
}

/** A write the disk had no more room for. */
export const outOfRoom = (err: unknown): boolean => ['ENOSPC', 'EDQUOT', 'EFBIG'].includes((err as NodeJS.ErrnoException)?.code ?? '');

async function freeBytes(dir: string): Promise<number> {
  const s = await statfs(dir);
  return Number(s.bavail) * Number(s.bsize);
}

/**
 * Refuses an upload before reading it, when its declared size already breaks a
 * limit. What ah's own upload folder may hold is looked at by streamToFile, as it
 * takes its share.
 */
export async function admit(dir: string, declared: number | null, limits: UploadLimits): Promise<void> {
  if (declared !== null && declared > limits.maxBytes) {
    throw new UploadError(413, 'upload_too_large', `That file is ${gb(declared)}; this host takes uploads up to ${gb(limits.maxBytes)} ("uploads.maxBytes" in the config).`);
  }
  const incoming = declared ?? 0;
  const free = await freeBytes(dir).catch(() => Infinity);
  if (free - incoming < limits.minFreeBytes) {
    throw new UploadError(507, 'disk_full', `Not enough free space on the host for that upload (${gb(free)} free, ${gb(limits.minFreeBytes)} kept free).`);
  }
}

/**
 * Streams `body` into a new file at `target` (which must not exist; a function
 * names the n-th candidate instead), up to the limits. Returns where it landed
 * and the bytes written. Nothing is left behind on any failure: the
 * hidden part file is removed, and `target` appears only when the upload is whole.
 * `quotaDir`: ah's own upload folder, which `target` lies in and whose limit holds;
 * uploads into your folders have none.
 */
export async function streamToFile(body: Readable, target: string | ((n: number) => string), limits: UploadLimits, opts: { declared?: number | null; quotaDir?: string | null } = {}): Promise<{ path: string; bytes: number }> {
  for (const [path, until] of justUploaded) if (until <= Date.now()) justUploaded.delete(path);
  const held = new Set<string>();
  const name = typeof target === 'string' ? () => target : target;
  const track = (n: number) => {
    const path = name(n);
    const key = resolve(path);
    if (!held.has(key)) {
      held.add(key);
      activeFiles.set(key, (activeFiles.get(key) ?? 0) + 1);
    }
    return path;
  };
  track(0);
  try {
    const out = await streamTracked(body, typeof target === 'string' ? target : track, limits, opts);
    justUploaded.set(resolve(out.path), Date.now() + HAND_OVER_MS);
    return out;
  } finally {
    for (const path of held) {
      const n = activeFiles.get(path)! - 1;
      if (n) activeFiles.set(path, n);
      else activeFiles.delete(path);
    }
  }
}

async function streamTracked(body: Readable, target: string | ((n: number) => string), limits: UploadLimits, opts: { declared?: number | null; quotaDir?: string | null }): Promise<{ path: string; bytes: number }> {
  const quotaDir = opts.quotaDir ? resolve(opts.quotaDir) : null;
  const name = typeof target === 'string' ? () => target : target;
  const part = partOf(name(0));
  if (!quotaDir) return write(body, name, typeof target === 'string', part, limits, opts.declared ?? null);
  const claim: Claim = { bytes: 0, part: resolve(part), path: null, over: null };
  let bytes = 0;
  try {
    await claimRoom(quotaDir, claim, opts.declared ?? 0, limits);
    const out = await write(body, name, typeof target === 'string', part, limits, opts.declared ?? null, {
      // Of unknown length: more is taken as it comes, a good piece at a time, so that the folder isn't counted for every chunk.
      room: async (size) => {
        if (size > claim.bytes) await claimRoom(quotaDir, claim, Math.max(size - claim.bytes, 1024 ** 2, size >> 2), limits, size - claim.bytes);
      },
      landing: (path) => void (claim.path = path && resolve(path)),
    });
    bytes = out.bytes;
    return out;
  } finally {
    giveBack(quotaDir, claim, bytes);
  }
}

const partOf = (path: string) => join(dirname(path), `.${basename(path).replace(/[^\w.-]/g, '_').slice(-60)}.part-${randomUUID().slice(0, 8)}`);

/** `quota`: makes sure of room for so many bytes, and hears where the file is about to stand (null: not there after all). */
async function write(body: Readable, name: (n: number) => string, only: boolean, part: string, limits: UploadLimits, declared: number | null, quota?: { room: (size: number) => Promise<void>; landing: (path: string | null) => void }): Promise<{ path: string; bytes: number }> {
  // Owner-only: uploads (screenshots, logs, recordings) often hold things you wouldn't share.
  const fh = await open(part, 'wx', 0o600);
  let size = 0;
  // Budget for this upload while it streams: the free space can run out mid-way
  // when the client didn't say how big it is.
  const free = await freeBytes(dirname(part)).catch(() => Infinity);
  const budget = Math.min(limits.maxBytes, free - limits.minFreeBytes);
  const req = body as Partial<IncomingMessage>;
  const socket = req.socket;
  let stalled = false;
  if (socket) {
    socket.setTimeout(limits.idleMs, () => {
      stalled = true;
      body.destroy(new UploadError(408, 'upload_stalled', 'the upload stopped sending'));
    });
  }
  try {
    for await (const chunk of body) {
      size += (chunk as Buffer).length;
      if (size > budget) {
        if (size > limits.maxBytes) throw new UploadError(413, 'upload_too_large', `That file is over ${gb(limits.maxBytes)}, the most this host takes ("uploads.maxBytes" in the config).`);
        throw new UploadError(507, 'disk_full', 'The host ran out of room for that upload.');
      }
      await quota?.room(size);
      // All of it: a plain write can take only a part, on a disk that's nearly full.
      await fh.writeFile(chunk as Buffer);
    }
    // An HTTP body that ended early (the client hung up between chunks) is not an upload.
    if (req.complete === false || (declared !== null && size !== declared)) {
      throw new UploadError(400, 'upload_incomplete', 'the upload ended before the whole file arrived');
    }
    await fh.close();
  } catch (err) {
    await fh.close().catch(() => {});
    await rm(part, { force: true });
    if (err instanceof UploadError) throw err;
    if (stalled) throw new UploadError(408, 'upload_stalled', 'the upload stopped sending');
    if (outOfRoom(err)) throw new UploadError(507, 'disk_full', 'The host ran out of room for that upload.');
    // A client that hung up: nobody is left to read the answer, but say what happened.
    throw new UploadError(400, 'upload_incomplete', 'the upload ended before the whole file arrived');
  } finally {
    socket?.setTimeout(0);
  }
  // link() fails rather than replace a file that took the name meanwhile: the
  // next candidate name is tried ("a.png", then "a (1).png", …).
  try {
    for (let n = 0; ; n++) {
      const path = name(n);
      quota?.landing(path);
      try {
        await link(part, path);
        return { path, bytes: size };
      } catch (err) {
        quota?.landing(null); // that name is somebody else's file, which counts
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || only || n >= 999) throw err;
      }
    }
  } finally {
    await rm(part, { force: true });
  }
}

/** Part files a crash or a kill left behind, older than `olderThanMs`. Returns how many went. */
export async function sweepParts(dir: string, olderThanMs = 3600_000): Promise<number> {
  const names = await readdir(dir).catch(() => [] as string[]);
  let removed = 0;
  for (const name of names) {
    if (!PART.test(name)) continue;
    const s = await stat(join(dir, name)).catch(() => null);
    if (s && Date.now() - s.mtimeMs > olderThanMs) {
      await rm(join(dir, name), { force: true });
      removed++;
    }
  }
  return removed;
}
