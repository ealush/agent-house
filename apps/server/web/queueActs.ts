// What the list of waiting messages and the palette do to one of them. Both load later than the page.
import type { HostApi } from './api.ts';
import { offerUndo } from './ask.tsx';
import type { editQueued } from './editQueued.ts';
import { toast } from './toast.tsx';

const leftQueue = () => toast({ text: 'It had already left the queue, so the agent may have it' });

/** Takes a queued message out to edit it, into its box. False, and said, when it had left the queue. */
export async function takeQueued(...edit: Parameters<typeof editQueued>): Promise<boolean> {
  const out = await (await import('./editQueued.ts')).editQueued(...edit);
  if (!out) leftQueue();
  return out;
}

/**
 * Takes one message out of the queue, with the same Undo. Whether anything was said: an older host
 * says nothing of what it did, and can't put it back. One that had left the queue by then isn't
 * called removed. `after`: the list as it is once it's back.
 */
export async function removeQueued(client: HostApi, undoes: boolean, uid: string, id: string, after: () => unknown): Promise<boolean> {
  const { removed } = await client.clearQueue(uid, id);
  // The session's own machine can be older than the host that passes it on.
  if (!undoes || removed === undefined) return false;
  if (removed) offerUndo('Message removed', () => client.restoreQueued(uid, id).then(after));
  else leftQueue();
  return true;
}
