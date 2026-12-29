// Clear's complete read of Space-owned inputs. No UI truncation, repository walk or writes.
import { createReadStream } from 'node:fs';
import { lstat, readdir, readlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { UploadCollect } from '../uploadScan.ts';

export type SpaceUploadRoots = { plain: string; stored: string; known: string[] };
const missing = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT';
// JSON and code may escape a path. Inspect that interpretation too, without parsing a whole large document.
const unescaped = (s: string) => s.replace(/\\u([a-f\d]{4})|\\(["\\/bfnrt])/gi, (_, hex: string | undefined, char: string) => hex ? String.fromCharCode(parseInt(hex, 16)) : ({ b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }[char] ?? char));

export async function spaceUploadContent(roots: SpaceUploadRoots, keep?: UploadCollect): Promise<unknown[]> {
  const content: unknown[] = [];
  const emit = keep ?? ((values: unknown[]) => { content.push(...values); });
  const dirs = new Set(roots.known);
  const entries = async (dir: string) => {
    const info = await lstat(dir).catch((err) => { if (missing(err)) return null; throw err; });
    if (!info) return [];
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('linked or unreadable context folder');
    return readdir(dir, { withFileTypes: true });
  };
  const read = async (file: string, artifact = false): Promise<void> => {
    const info = await lstat(file).catch((err) => { if (missing(err)) return null; throw err; });
    if (!info) return;
    if (info.isSymbolicLink()) {
      if (artifact) { emit([resolve(file, '..', await readlink(file))]); return; }
      throw new Error('linked context');
    }
    if (!info.isFile()) throw new Error('context is not a file');
    emit([file]);
    if (artifact && !/\.(md|txt|json|html?)$/i.test(file)) return;
    let carry = '';
    for await (const chunk of createReadStream(file, { highWaterMark: 64 * 1024, encoding: 'utf8' })) {
      const text = carry + chunk;
      emit([text, unescaped(text)]);
      // More than a complete encoded POSIX path: a match spanning chunks is still seen.
      carry = text.slice(-16 * 1024);
      await new Promise<void>((done) => setImmediate(done));
    }
  };
  try {
    for (const root of [roots.plain, roots.stored]) {
      for (const entry of await entries(root)) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const dir = join(root, entry.name);
        if (root === roots.plain && await lstat(join(dir, '.git')).then(() => true, (err) => { if (missing(err)) return false; throw err; })) continue;
        dirs.add(dir);
      }
    }
    for (const dir of dirs) {
      const info = await lstat(dir).catch((err) => { if (missing(err)) return null; throw err; });
      if (!info) continue;
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('context folder is not readable');
      emit([dir]);
      await read(join(dir, 'AGENTS.md'));
      for (const entry of await entries(join(dir, 'memory'))) if (entry.name.endsWith('.md')) await read(join(dir, 'memory', entry.name));
      for (const entry of await entries(join(dir, 'artifacts'))) if (!entry.name.startsWith('.') && !entry.isDirectory()) await read(join(dir, 'artifacts', entry.name), true);
    }
    return content;
  } catch {
    throw new Error('Clear stopped: Space preferences, memory or artifacts could not be checked completely. Restore their readability before clearing uploads.');
  }
}
