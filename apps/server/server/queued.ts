// What ah says about a session's queue is on disk when it says it: whoever sent a message lets go of
// its own copy on that answer (a device, a job's run, another machine's hub). Core waits here before
// it answers; sends that come together share a write (Registry.flush).
import { DomainError } from './errors.ts';
import type { Registry } from './registry.ts';

type Records = Pick<Registry, 'get' | 'isLocal' | 'written'>;

/** One on another machine is kept there, which answers for it. */
const here = (registry: Records, uid: string) => {
  const rec = registry.get(uid);
  return rec && registry.isLocal(rec) ? rec : null;
};

/**
 * `out` once the disk has it. Queued and not saved isn't accepted: it's asked for again under the
 * same id, which finds it where it is and never puts it in twice (Core.send). Typed in and not
 * noted down is still in: an error would have it sent again.
 */
export async function queuedForGood<T extends { outcome: string }>(registry: Records, uid: string, out: T): Promise<T> {
  const rec = here(registry, uid);
  if (rec) {
    await registry.written(rec.id).catch((err) => {
      if (out.outcome === 'queued') throw new DomainError(503, `it's queued, and couldn't be saved yet: ${(err as Error).message}`, 'launch_uncertain');
    });
  }
  return out;
}

/** The queue as it was just changed (one moved, taken out, put back) is on disk. */
export async function queueSaved(registry: Records, uid: string): Promise<void> {
  const rec = here(registry, uid);
  if (rec) {
    await registry.written(rec.id).catch((err) => {
      throw new DomainError(503, `the queue changed, and couldn't be saved yet: ${(err as Error).message}`, 'launch_uncertain');
    });
  }
}
