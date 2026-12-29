// A durable owner's entire reference list, in short pages. The owner supplies the query and its cursor.
export type UploadCollect = (content: unknown[]) => void;
export async function uploadScan<T, K>(first: K, read: (after: K) => Promise<T[]>, key: (row: T) => K, visit?: (rows: T[]) => void): Promise<T[]> {
  const all: T[] = [];
  for (let after = first; ;) {
    const rows = await read(after);
    if (visit) visit(rows); else all.push(...rows);
    if (rows.length < 100) return all;
    after = key(rows.at(-1)!);
    await new Promise<void>((done) => setImmediate(done));
  }
}
