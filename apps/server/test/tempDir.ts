import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

/**
 * Creates a temporary directory under `os.tmpdir()` and registers its removal
 * on `t.after(...)` so it is cleaned up whether the test passes or fails,
 * even when the file is run directly without `--import ./test/scratch.ts`.
 */
export function makeTempDir(t: Pick<TestContext, 'after'>, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

/**
 * Runs `fn` with a fresh temporary directory and removes it in a `finally`
 * block, including on failure.
 */
export async function withTempDir<T>(prefix: string, fn: (dir: string) => T | Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
