// File explorer + transfer: browse the host, pull files to the device you're on,
// push files from it into any folder, so a path can be handed to a shell or agent.
import { constants, createReadStream, existsSync, realpathSync, lstatSync, unlinkSync, type Stats } from 'node:fs';
import { open, readdir, realpath, stat, mkdir, rm, rmdir, lstat, utimes, type FileHandle } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import type { ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { admit, declaredLength, streamToFile, uploadInUse, UploadError, DEFAULT_UPLOAD_LIMITS, type UploadLimits } from './uploads.ts';
import { folderForms, UploadReferences, type UploadOwner, type UploadProtection } from './uploadReferences.ts';
import { DomainError } from './errors.ts';
import { expandHome } from './config.ts';

/** `code`: a stable reason (`upload_too_large`, …) when there is one. */
export class FsError extends DomainError {}

// A signed-in device has a shell anyway, but file APIs are easier to misuse than
// typing, so the browser only reaches configured roots (projects, ah's uploads, /tmp
// by default). Your whole home — keys, tokens, dotfiles — is opt-in via config.
let ROOTS: string[] = [];
// The media viewers also read pictures, video and sound (nothing else) from the media
// folders, read-only: where a screen recording or a render is left for you to watch.
let MEDIA_ROOTS: string[] = [];
// Where the agents keep what they make for you outside the project (Gemini's
// ~/.gemini/antigravity-cli/brain/<conversation>, Claude's ~/.claude/plans): any file there
// opens or downloads when the agent links it, read-only. Not browsed, never written.
let ARTIFACT_ROOTS: string[] = [];

/** Real paths, so containment checks compare like with like. */
const realRoots = (input: string[]) => [...new Set(input.map((r) => resolve(r)).map((r) => (existsSync(r) ? realpathSync(r) : r)))];

/** Resolves a root path through symlinks, even if the leaf directory does not exist yet. */
function resolveRoot(r: string): string {
  const abs = resolve(r);
  if (existsSync(abs)) return realpathSync(abs);
  const parent = dirname(abs);
  if (parent !== abs && existsSync(parent)) return join(realpathSync(parent), basename(abs));
  return abs;
}

/** Sets the browsable roots (resolved through symlinks, so containment checks compare real paths). */
export function setRoots(input: string[]) {
  ROOTS = [...new Set(input.map(resolveRoot))];
}

/**
 * Sets the folders media is also streamed from (config files.media). Resolved through symlinks
 * as each request comes rather than now: ~/Videos may not exist yet when ah starts (or be a link
 * made later), and an unresolved path never matches a file's real one.
 */
export function setMediaRoots(input: string[]) {
  MEDIA_ROOTS = [...new Set(input.map((r) => resolve(r)))];
}

/** Optional hook returning "Removed after …" for a missing upload whose name carries a date past the age setting. */
let removedUploadMessage: ((path: string) => string | null) | null = null;
export function setRemovedUploadMessage(fn: ((path: string) => string | null) | null): void {
  removedUploadMessage = fn;
}

/** Sets the agents' artifact folders (config files.artifacts), resolved per request like the media folders. */
export function setArtifactRoots(input: string[]) {
  ARTIFACT_ROOTS = [...new Set(input.map((r) => resolve(r)))];
}

export function roots(): string[] {
  return ROOTS.filter((r) => existsSync(r));
}

function within(p: string, roots = ROOTS): boolean {
  return roots.some((r) => p === r || p.startsWith(r + sep));
}

/** Resolves `input` (absolute, or ~-relative) to a real path inside the allowed roots. */
export async function safePath(input: string, { mustExist = true } = {}): Promise<string> {
  const expanded = expandHome(input);
  if (!expanded.startsWith('/')) throw new FsError(400, 'path must be absolute');
  const abs = resolve(expanded);
  // Follow symlinks so a link can't point the explorer outside the roots.
  const real = mustExist ? await realpath(abs).catch(() => null) : await realpath(dirname(abs)).then((d) => join(d, basename(abs))).catch(() => null);
  if (!real) throw new FsError(404, `no such file or directory: ${input}`);
  if (!within(real)) throw new FsError(403, 'outside the browsable folders (see "files.roots" in the config)');
  return real;
}

/**
 * Resolves a file to open or download (never to list or write): inside the roots, or inside an
 * agent's artifact folder, where the files it links you to are kept.
 */
export async function readablePath(input: string): Promise<string> {
  const expanded = expandHome(input);
  if (!expanded.startsWith('/')) throw new FsError(400, 'path must be absolute');
  const real = await realpath(resolve(expanded)).catch(() => null);
  if (!real) throw new FsError(404, `no such file or directory: ${input}`);
  if (!within(real) && !within(real, realRoots(ARTIFACT_ROOTS))) throw new FsError(403, 'outside the folders ah serves (see "files.roots" and "files.artifacts" in the config)');
  return real;
}

export type Entry = { name: string; type: 'dir' | 'file' | 'other'; size: number; mtime: number };

export async function list(dir: string, hidden: boolean): Promise<{ path: string; parent: string | null; entries: Entry[] }> {
  const path = await safePath(dir);
  const s = await stat(path);
  if (!s.isDirectory()) throw new FsError(400, 'not a directory');
  const names = await readdir(path).catch(() => {
    throw new FsError(403, 'permission denied');
  });
  const entries = await Promise.all(
    names
      .filter((n) => hidden || !n.startsWith('.'))
      .map(async (name): Promise<Entry | null> => {
        const st = await stat(join(path, name)).catch(() => null); // follows links
        if (!st) return null;
        return { name, type: st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'other', size: st.size, mtime: Math.floor(st.mtimeMs / 1000) };
      }),
  );
  const parent = dirname(path);
  return {
    path,
    parent: parent !== path && within(parent) ? parent : null,
    entries: entries
      .filter((e): e is Entry => !!e)
      .sort((a, b) => (a.type === 'dir') !== (b.type === 'dir') ? (a.type === 'dir' ? -1 : 1) : a.name.localeCompare(b.name, undefined, { numeric: true })),
  };
}

const IMAGE: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
};

async function looksLikeText(fh: FileHandle): Promise<boolean> {
  const buf = Buffer.alloc(4096);
  const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
  return !buf.subarray(0, bytesRead).includes(0);
}

/** RFC 5987's attr-char set is smaller than encodeURIComponent's (apostrophes too). */
export const encodedFileName = (name: string) => encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

/**
 * Streams a file. Images show inline; anything that looks like text (HTML and SVG
 * included) is shown as text/plain; the rest downloads. Every response is CSP-sandboxed
 * with nosniff, so no file can run script on this origin.
 */
export async function sendFile(res: ServerResponse, input: string, download: boolean) {
  let path: string;
  try {
    path = await readablePath(input);
  } catch (err) {
    if (err instanceof FsError && err.status === 404) {
      const msg = removedUploadMessage?.(expandHome(input));
      if (msg) throw new FsError(404, msg, 'upload_removed');
    }
    throw err;
  }
  // O_NONBLOCK: opening a named pipe for reading otherwise waits for a writer for
  // ever on a libuv file thread; the isFile check below then refuses it at once.
  const fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'EACCES' || e.code === 'EPERM') throw new FsError(403, 'permission denied');
    if (e.code === 'ENOENT') throw new FsError(404, 'no such file');
    throw e;
  });
  try {
    const s = await fh.stat();
    if (!s.isFile()) throw new FsError(400, 'not a file');
    const current = await stat(await readablePath(path));
    if (current.dev !== s.dev || current.ino !== s.ino) throw new FsError(409, 'file changed; download again');
    const image = IMAGE[extname(path).toLowerCase()];
    const text = !image && (await looksLikeText(fh));
    const inline = !download && (image || text);
    // Plain ASCII: a header can't carry the rest, and `filename*` has the real name.
    const name = basename(path).replace(/[^\x20-\x7e]|["\\]/g, '_');
    res.writeHead(200, {
      'content-type': inline ? (image ?? 'text/plain; charset=utf-8') : 'application/octet-stream',
      'content-length': s.size,
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${name}"; filename*=UTF-8''${encodedFileName(basename(path))}`,
      'content-security-policy': "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
    });
    if (!s.size) return void res.end();
    // Read from the descriptor we checked, bounded by the size we announced. An agent
    // appending to its log cannot extend this response into the next HTTP answer.
    await pipeline(fh.createReadStream({ start: 0, end: s.size - 1, autoClose: false }), res);
  } finally {
    await fh.close();
  }
}

const MEDIA: Record<string, string> = {
  ...IMAGE,
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.mp4': 'video/mp4',
  '.m4v': 'video/x-m4v',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
};

/** Every type a file is served as inline, besides plain text. None runs as a page. */
export const MEDIA_TYPES: ReadonlySet<string> = new Set(Object.values(MEDIA));

/** The media type a viewer streams for this path, by its extension; null for anything else. */
export function mediaType(path: string): string | null {
  return MEDIA[extname(path).toLowerCase()] ?? null;
}

/**
 * The one byte range a `Range` header asks of a `size`-byte file: null to send it whole
 * (no header, one this doesn't read, or several ranges, which RFC 9110 lets a server
 * answer in full), 'unsatisfiable' when it starts past the end (416).
 */
export function byteRange(header: string | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | null {
  const m = header?.trim().match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (!m[1] && !m[2])) return null;
  if (!m[1]) {
    const suffix = Number(m[2]);
    return suffix && size ? { start: Math.max(0, size - suffix), end: size - 1 } : 'unsatisfiable';
  }
  const start = Number(m[1]);
  const last = m[2] ? Number(m[2]) : Infinity;
  if (last < start) return null;
  return start < size ? { start, end: Math.min(last, size - 1) } : 'unsatisfiable';
}

/**
 * Streams a picture, video or sound for the media viewers, in byte ranges (video players
 * seek with them; Safari and AVPlayer won't play a video without). Read-only, media types
 * only (by the real path's extension, so a link named .mp4 can't hand out anything else),
 * from the roots, the media folders or the agents' artifact folders. Sandboxed like any download.
 */
export async function sendMedia(res: ServerResponse, input: string, rangeHeader: string | undefined) {
  const expanded = expandHome(input);
  if (!expanded.startsWith('/')) throw new FsError(400, 'path must be absolute');
  const path = await realpath(resolve(expanded)).catch(() => null);
  if (!path) {
    const msg = removedUploadMessage?.(expanded);
    if (msg) throw new FsError(404, msg, 'upload_removed');
    throw new FsError(404, `no such file: ${input}`);
  }
  if (!within(path) && !within(path, realRoots([...MEDIA_ROOTS, ...ARTIFACT_ROOTS]))) throw new FsError(403, 'outside the folders ah serves (see "files.roots", "files.media" and "files.artifacts" in the config)');
  const type = mediaType(path);
  if (!type) throw new FsError(415, 'not a picture, video or sound file', 'not_media');
  const s = await stat(path);
  if (!s.isFile()) throw new FsError(400, 'not a file');
  const range = byteRange(rangeHeader, s.size);
  const common = {
    'accept-ranges': 'bytes',
    'content-security-policy': "sandbox; default-src 'none'",
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  };
  if (range === 'unsatisfiable') {
    res.writeHead(416, { ...common, 'content-range': `bytes */${s.size}`, 'content-length': 0 });
    res.end();
    return;
  }
  const { start, end } = range ?? { start: 0, end: s.size - 1 };
  res.writeHead(range ? 206 : 200, {
    ...common,
    'content-type': type,
    'content-length': end - start + 1,
    ...(range ? { 'content-range': `bytes ${start}-${end}/${s.size}` } : {}),
    'content-disposition': `inline; filename*=UTF-8''${encodedFileName(basename(path))}`,
  });
  if (end < start) return void res.end();
  await pipeline(createReadStream(path, { start, end }), res);
}

/** Writes an upload into `dir` without overwriting: "a.png" becomes "a (1).png". Streamed (server/uploads.ts). */
export async function receive(body: Readable, dirInput: string, rawName: string, limits: UploadLimits | number): Promise<string> {
  const dir = await safePath(dirInput);
  if (!(await stat(dir)).isDirectory()) throw new FsError(400, 'not a directory');
  const name = basename(rawName).replace(/[\x00-\x1f/\\]/g, '_').trim() || 'upload';
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  const lim = typeof limits === 'number' ? { ...DEFAULT_UPLOAD_LIMITS, maxBytes: limits, minFreeBytes: 0 } : limits;
  const declared = declaredLength(body as never);
  try {
    await admit(dir, declared, lim);
    const out = await streamToFile(body, (n) => join(dir, n ? `${stem} (${n})${ext}` : name), lim, { declared });
    return out.path;
  } catch (err) {
    if (err instanceof UploadError) throw new FsError(err.status, err.message, err.code);
    throw err;
  }
}

export async function makeDir(input: string): Promise<string> {
  const path = await safePath(input, { mustExist: false });
  await mkdir(path);
  return path;
}

export type DirState = 'dir' | 'new' | 'file' | 'missing' | 'outside';

/**
 * What starting a session in `input` would mean: an existing folder, a new one
 * ah may create (its parent exists, inside the roots), or something it can't use.
 */
export async function dirStatus(input: string): Promise<DirState> {
  const expanded = expandHome(input);
  if (!expanded.startsWith('/')) return 'missing';
  const found = await stat(resolve(expanded)).catch(() => null);
  if (found) return found.isDirectory() ? 'dir' : 'file';
  try {
    await safePath(input, { mustExist: false });
    return 'new';
  } catch (err) {
    return err instanceof FsError && err.status === 403 ? 'outside' : 'missing';
  }
}

const UPLOADS_SUFFIX = `${sep}ah${sep}uploads`;

/** How a Clear went. `held`: words still to run or be sent are about the whole folder (a job that sorts it, say), so what was left stays; whose they are. */
export type Cleared = { removed: number; held: UploadOwner | null };

export type ClearUploadOptions = {
  /** Extra condition deciding whether a non-directory entry may go (default: Clear's 24 h mtime rule). */
  filter?: (info: Stats, path: string) => boolean;
  /** Count what would go with the exact same scan and filter without unlinking anything. */
  dryRun?: boolean;
  /** Called for each matching file (for counting bytes or auditing). */
  onFile?: (info: Stats, path: string) => void;
};

/**
 * Clear unneeded entries in ah's paste-upload directory (`~/.cache/ah/uploads`).
 * The directory stays. A path that is not that directory is refused, including
 * a symlink that points somewhere else.
 */
export async function clearUploadDir(
  dir: string,
  pending: (keep: (content: unknown[]) => void) => Promise<UploadProtection> = async () => ({ content: [] }),
  current: () => unknown[] = () => [],
  watch: (add: (content: unknown[]) => void) => () => void = () => () => {},
  opts?: ClearUploadOptions,
): Promise<Cleared> {
  // Journal first: even a write already waiting for SQLite must be seen by this Clear.
  let references: UploadReferences | undefined;
  const before: unknown[][] = [];
  const stop = watch((content) => references ? references.add(content) : before.push([...content]));
  const giveWay = () => new Promise<void>((done) => setImmediate(done));
  try {
    const initial = current(); // Refuse unreadable live owners before any candidate can be removed.
    let real: string;
    try { real = await realpath(dir); } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      const resolved = resolve(dir);
      if (!resolved.endsWith(UPLOADS_SUFFIX)) throw new Error(`refusing to clear ${resolved}`);
      if (!opts?.dryRun) await mkdir(resolved, { recursive: true, mode: 0o700 });
      return { removed: 0, held: null };
    }
    if (!real.endsWith(UPLOADS_SUFFIX)) throw new Error(`refusing to clear ${real}`);
    // Only names there when Clear began; receiving uploads and their parts have their own owner.
    const names = await readdir(real);
    const entries = new Map<string, { dir: boolean; dev: number; ino: number }>();
    const collect = async (path: string): Promise<void> => {
      if (basename(path).startsWith('.') && basename(path).includes('.part-')) return;
      const info = await lstat(path).catch((err) => {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw err;
      });
      if (!info) return;
      entries.set(path, { dir: info.isDirectory(), dev: info.dev, ino: info.ino });
      if (info.isDirectory()) for (const name of await readdir(path)) await collect(join(path, name));
    };
    for (const name of names) await collect(join(real, name));
    // The names a text may know the folder by: where it is, what the host calls it, and "~/.cache/ah/uploads" when that leads here.
    const usual = join(homedir(), '.cache', 'ah', 'uploads');
    const leadsHere = await realpath(usual).then((path) => path === real, () => false);
    const aliases = folderForms([...new Set([real, resolve(dir), ...(leadsHere ? [usual] : [])])], homedir());
    references = new UploadReferences(aliases, [...entries.keys()].map((path) => ({ path, relative: relative(real, path) })));
    references.add(initial);
    for (const content of before) { references.add(content); await giveWay(); }
    before.length = 0;
    const found = await pending((content) => references!.add(content, null, false)); // One durable scan. On failure, no file has yet been removed.
    for (const content of found.content) { references.add([content], null, false); await giveWay(); }
    if (found.held) references.held ??= found.held;
    const needed = (path: string): boolean => {
      for (let at = path; at !== real; at = dirname(at)) if (references!.kept.has(at)) return true;
      return false;
    };
    let removed = 0;
    const remove = async (path: string): Promise<boolean> => {
      await giveWay();
      const orig = entries.get(path);
      if (!orig) return false;
      // Journal updates are synchronous at the database boundary. No await between this live look and unlink.
      references!.add(current());
      if (references!.held || uploadInUse(path) || needed(path)) return false;
      const parent = realpathSync(dirname(path));
      if (parent !== real && !parent.startsWith(real + sep)) throw new FsError(403, 'upload directory changed while clearing');
      let info;
      try { info = lstatSync(path); } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return !opts?.dryRun;
        throw err;
      }
      if (!info.isDirectory()) {
        if (orig.dir || info.dev !== orig.dev || info.ino !== orig.ino) return false;
        const eligible = opts?.filter ? opts.filter(info, path) : info.mtimeMs <= Date.now() - 86_400_000;
        if (!eligible) return false;
        if (!opts?.dryRun) unlinkSync(path);
        opts?.onFile?.(info, path);
        return true;
      }
      for (const name of await readdir(path)) await remove(join(path, name));
      if (opts?.dryRun) return false;
      try { await rmdir(path); return true; } catch (err) {
        if (['ENOTEMPTY', 'EEXIST'].includes((err as NodeJS.ErrnoException).code ?? '')) return false;
        throw err;
      }
    };
    for (const name of names) {
      if (references.held) break; // Also when it's found halfway: what's left stays.
      if (await remove(join(real, name))) removed++;
    }
    return { removed, held: references.held };
  } finally { stop(); }
}

/**
 * Sent again = young again: refreshes mtime/atime on any file in `dir` named by `text`.
 * Reuses UploadReferences + folderForms; no-op when `text` contains no upload path. Best effort.
 */
export async function touchMentionedUploads(dir: string, text: string, nowMs = Date.now()): Promise<number> {
  if (!text || !/uploads|\\u|\\\//i.test(text)) return 0;
  const real = await realpath(dir).catch(() => null);
  if (!real || !real.endsWith(UPLOADS_SUFFIX)) return 0;
  const files: Array<{ path: string; relative: string }> = [];
  const walk = async (cur: string): Promise<void> => {
    for (const name of await readdir(cur).catch(() => [] as string[])) {
      if (name.startsWith('.') && name.includes('.part-')) continue;
      const p = join(cur, name);
      const info = await lstat(p).catch(() => null);
      if (!info || info.isSymbolicLink()) continue;
      if (info.isDirectory()) await walk(p);
      else files.push({ path: p, relative: relative(real, p) });
    }
  };
  await walk(real);
  if (!files.length) return 0;
  const usual = join(homedir(), '.cache', 'ah', 'uploads');
  const leadsHere = await realpath(usual).then((p) => p === real, () => false);
  const aliases = folderForms([...new Set([real, resolve(dir), ...(leadsHere ? [usual] : [])])], homedir());
  const refs = new UploadReferences(aliases, files);
  refs.add([text], null, false);
  const now = new Date(nowMs);
  let touched = 0;
  for (const path of refs.kept) {
    if (await utimes(path, now, now).then(() => true, () => false)) touched++;
  }
  return touched;
}
