// Clear's complete read of Space-owned inputs. No UI truncation, repository walk or writes.
import { createReadStream } from 'node:fs';
import { readdir, readlink, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { UploadCollect } from '../uploadScan.ts';
import { unescaped } from '../uploadReferences.ts';

export type SpaceUploadRoots = { plain: string; stored: string; known: string[] };
/** Not there, or a link that leads nowhere (to nothing, round in a circle, through a file): no words to keep. */
const nowhere = (err: unknown) => ['ENOENT', 'ELOOP', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '');
/** What really couldn't be read, by its path: the one thing a person can act on. Nothing was deleted by then. */
class Unreadable extends Error {
  constructor(path: string, err: unknown) {
    super(`Clear stopped: ${path} could not be read (${(err as NodeJS.ErrnoException).code ?? (err as Error).message}). Nothing was deleted.`);
  }
}

/**
 * Every Space's preferences (AGENTS.md), memory and the files directly in its artifacts folder, handed over in
 * pieces. Links are followed, as a reader of those files follows them: a Spaces folder on another disk, one
 * AGENTS.md shared by several Spaces. Files inside folders under artifacts/ aren't read.
 */
export async function spaceUploadContent(roots: SpaceUploadRoots, keep?: UploadCollect): Promise<unknown[]> {
  const content: unknown[] = [];
  const emit = keep ?? ((values: unknown[]) => { content.push(...values); });
  /** What's at `path`, through any link; null when nothing is. */
  const at = async (path: string) => stat(path).catch((err) => { if (nowhere(err)) return null; throw new Unreadable(path, err); });
  const entries = async (dir: string): Promise<string[]> => {
    if (!(await at(dir))?.isDirectory()) return [];
    return readdir(dir).catch((err) => { if (nowhere(err)) return []; throw new Unreadable(dir, err); });
  };
  const read = async (file: string, artifact = false): Promise<void> => {
    const info = await at(file);
    // A folder, a pipe or a device under a file's name holds no words.
    if (!info?.isFile()) return;
    // A link's target is named too: an artifact that is a link to an upload needs it.
    const target = await readlink(file).catch(() => null);
    emit(target === null ? [file] : [file, resolve(file, '..', target)]);
    if (artifact && !/\.(md|txt|json|html?)$/i.test(file)) return;
    let carry = '';
    try {
      for await (const chunk of createReadStream(file, { highWaterMark: 64 * 1024, encoding: 'utf8' })) {
        const text = carry + chunk;
        emit([text, unescaped(text)]);
        // More than a complete encoded POSIX path: a match spanning chunks is still seen.
        carry = text.slice(-16 * 1024);
        await new Promise<void>((done) => setImmediate(done));
      }
    } catch (err) {
      if (nowhere(err)) return; // gone since it was looked at
      throw new Unreadable(file, err);
    }
  };
  const dirs = new Set(roots.known);
  for (const root of [roots.plain, roots.stored]) {
    for (const name of await entries(root)) {
      if (name.startsWith('.')) continue;
      const dir = join(root, name);
      if (!(await at(dir))?.isDirectory()) continue;
      if (root === roots.plain && (await at(join(dir, '.git')))) continue;
      dirs.add(dir);
    }
  }
  for (const dir of dirs) {
    if (!(await at(dir))?.isDirectory()) continue;
    emit([dir]);
    await read(join(dir, 'AGENTS.md'));
    for (const name of await entries(join(dir, 'memory'))) if (name.endsWith('.md')) await read(join(dir, 'memory', name));
    for (const name of await entries(join(dir, 'artifacts'))) if (!name.startsWith('.')) await read(join(dir, 'artifacts', name), true);
  }
  return content;
}
