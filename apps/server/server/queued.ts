// "Queued" said to whoever won't say it again (a job's run, another machine's hub) means the queue
// is on disk. Until it is, the message isn't accepted: it's asked for again under the same id,
// which finds it where it is and never puts it in twice (Core.send).
import { DomainError } from './errors.ts';
import type { Registry } from './registry.ts';

export async function queuedForGood<T extends { outcome: string }>(registry: Pick<Registry, 'get' | 'isLocal' | 'written'>, uid: string, out: T): Promise<T> {
  // One on another machine is kept there, which answers for it.
  const rec = out.outcome === 'queued' ? registry.get(uid) : undefined;
  if (rec && registry.isLocal(rec)) {
    await registry.written(rec.id).catch((err) => {
      throw new DomainError(503, `it's queued, and couldn't be saved yet: ${(err as Error).message}`, 'launch_uncertain');
    });
  }
  return out;
}
