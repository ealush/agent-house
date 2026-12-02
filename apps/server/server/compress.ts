// Compressed static files. The page reaches ah over Tailscale from a phone or an iPad, where
// the bytes are what a cold load waits on: the main chunk is ~490 KB as built and ~130 KB
// in brotli. Each file is compressed once per content (a rebuild changes it) and kept.
import { brotliCompress, gzip, constants } from 'node:zlib';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { readFile, stat } from 'node:fs/promises';

const br = promisify(brotliCompress);
const gz = promisify(gzip);

export type Encoding = 'br' | 'gzip';

/** Text, which compresses; fonts (woff2) and images already are. */
const COMPRESSIBLE = /^(?:text\/|application\/(?:json|manifest\+json|javascript)|image\/svg\+xml)/;
/** Below this, the header costs about what compression saves. */
const MIN_BYTES = 1024;

/** What the client takes, best first: brotli, then gzip (or only those in `among`); an explicit q=0 refuses one. */
export function pickEncoding(accept: string | undefined, among: Encoding[] = ['br', 'gzip']): Encoding | null {
  if (!accept) return null;
  const q = new Map<string, number>();
  for (const part of accept.toLowerCase().split(',')) {
    const [name, ...params] = part.trim().split(';');
    const weight = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    q.set(name.trim(), weight ? Number(weight.slice(2)) || 0 : 1);
  }
  const takes = (e: string) => (q.get(e) ?? q.get('*') ?? 0) > 0;
  return among.find(takes) ?? null;
}

export const compressible = (type: string) => COMPRESSIBLE.test(type);

const cache = new Map<string, { hash: string; br?: Promise<Buffer>; gzip?: Promise<Buffer> }>();

const read = new Map<string, { mtime: number; size: number; body: Buffer; hash: string }>();
/** Files kept read, least recently asked for first out: each rebuild names its chunks anew, and
 *  the old ones are never asked for again. Well above one build's files. */
export const STATIC_CACHE = 256;
/** `map` with `key` as its most recent entry, its oldest let go past STATIC_CACHE. */
function remember<V>(map: Map<string, V>, key: string, value: V) {
  map.delete(key);
  map.set(key, value);
  for (const old of map.keys()) {
    if (map.size <= STATIC_CACHE) break;
    map.delete(old);
  }
}
export const staticCacheSize = () => read.size;

/**
 * A file's bytes and their hash, read and hashed again only when it changed (its mtime or
 * size): the page and its icons are asked for on every launch and focus. Null if it's not there.
 */
export async function readStatic(file: string): Promise<{ body: Buffer; hash: string } | null> {
  const st = await stat(file).catch(() => null);
  if (!st?.isFile()) {
    read.delete(file);
    cache.delete(file);
    return null;
  }
  const was = read.get(file);
  if (was && was.mtime === st.mtimeMs && was.size === st.size) {
    remember(read, file, was);
    return was;
  }
  const body = await readFile(file).catch(() => null);
  if (!body) return null;
  const entry = { mtime: st.mtimeMs, size: st.size, body, hash: createHash('sha1').update(body).digest('hex') };
  remember(read, file, entry);
  return entry;
}

/** The body to send for `file` (its bytes `body`, of `type`, hashed `hash`), and its encoding, or the bytes as they are. */
export async function encoded(file: string, body: Buffer, type: string, accept: string | undefined, hash?: string): Promise<{ body: Buffer; encoding: Encoding | null }> {
  const encoding = compressible(type) && body.length >= MIN_BYTES ? pickEncoding(accept) : null;
  if (!encoding) return { body, encoding: null };
  hash ??= createHash('sha1').update(body).digest('hex');
  let entry = cache.get(file);
  if (!entry || entry.hash !== hash) entry = { hash };
  remember(cache, file, entry);
  entry[encoding] ??=
    encoding === 'br'
      ? br(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_SIZE_HINT]: body.length } })
      : gz(body, { level: 9 });
  try {
    return { body: await entry[encoding]!, encoding };
  } catch {
    delete entry[encoding];
    return { body, encoding: null };
  }
}
