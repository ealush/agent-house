// How a whole-document conversation (agy, Hermes, opencode, goose) stands on disk, without reading
// it: the search index asks this every few seconds of every one it knows, and reads only those that
// changed. In doubt the answer is "read it": one that seems the same and isn't stays out of search.
import { stat } from 'node:fs/promises';
import { picked } from './picked.ts';

export type StoreVersion = {
  version: string;
  /**
   * False while its last change is so recent that another could still leave the same times and size:
   * what is read now can't be taken for how it stands.
   */
  settled: boolean;
};

/** Longer than the coarsest file times there are (two seconds, on FAT). */
const SETTLED_MS = 3000;

type Mark = { mark: string; changedAt: number };

/** One file: which it is, its size, and when its content and its entry last changed (that one can't be set back). */
export async function fileMark(file: string): Promise<(Mark & { size: bigint }) | null> {
  const s = await stat(file, { bigint: true }).catch(() => null);
  return s ? { mark: `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`, changedAt: Number(s.ctimeNs / 1_000_000n), size: s.size } : null;
}

/**
 * Null for a store with no cheap sign of a change (opencode's older one, a file for each part of a
 * message) and for one that isn't there: those are read.
 */
export async function storeVersion(source: string, adapter: string, now = Date.now()): Promise<StoreVersion | null> {
  const hash = source.lastIndexOf('#');
  if (adapter === 'opencode' && !source.includes('.db#')) return null;
  const store = adapter !== 'gemini' && hash > 0 ? source.slice(0, hash) : source;
  const [db, wal] = await Promise.all([fileMark(store), fileMark(`${store}-wal`)]);
  if (!db) return null;
  // What was just written is in the write-ahead log, and the database's own time stays. An empty log
  // holds nothing, and comes and goes as the database is opened and closed, by ah too.
  const marks: Mark[] = wal?.size ? [db, wal] : [db];
  return {
    // The rows you chose through ah are read into agy's conversation (picked.ts), and aren't in its file.
    version: [...marks.map((m) => m.mark), adapter === 'gemini' ? JSON.stringify(picked.for(source)) : ''].join('|'),
    settled: marks.every((m) => now - m.changedAt >= SETTLED_MS),
  };
}
