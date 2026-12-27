// A migrated database for a unit test. Migrating one takes seconds on a busy machine, so a file does it once and each test has a copy.
import { copyFileSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureMigrated } from '../server/db.ts';

let empty: Promise<string> | undefined;

/** The path of a new, empty database, in a folder of its own. */
export async function migrated(): Promise<string> {
  const from = await (empty ??= (async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'ah-empty-')), 'ah.db');
    await ensureMigrated(path);
    return path;
  })());
  const path = join(mkdtempSync(join(tmpdir(), 'ah-db-')), 'ah.db');
  for (const part of ['', '-wal', '-shm']) if (existsSync(from + part)) copyFileSync(from + part, path + part);
  return path;
}
