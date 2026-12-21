// One server per state folder (~/.local/state/ah), whatever address each would listen on. The
// hold is SQLite's lock on an empty file of its own, which the kernel keeps for the process: it's
// gone the instant that process is, however it died, so nothing is ever left to clean up, and it
// isn't inherited by the tmux server and agents ah starts (a flock(2) would be, and outlive ah).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** Referenced for as long as the process runs: collected, its lock would go with it. */
export let held: DatabaseSync | null = null;

/** Takes the state folder for this process, or says why not, having changed nothing in it. One shutting down (it still writes after it stops listening) is waited for. */
export async function holdState(dir: string, waitMs = 10_000): Promise<string | null> {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const until = Date.now() + waitMs;
  for (let said = false; ; said = true) {
    const db = new DatabaseSync(join(dir, 'server.lock'), { timeout: 0 });
    try {
      db.exec('BEGIN EXCLUSIVE');
      held = db;
      return null;
    } catch (err) {
      db.close();
      const busy = ((err as { errcode?: number }).errcode ?? 0) % 256 === 5; // SQLITE_BUSY
      if (!busy) return `Can't lock ah's state folder ${dir}: ${(err as Error).message}`;
      if (Date.now() >= until) return `Another ah is running on ${dir}. Nothing was started or changed.`;
      if (!said) console.error(`Another ah is using ${dir}: waiting for it to stop.`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}
