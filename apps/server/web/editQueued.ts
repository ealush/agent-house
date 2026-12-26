// Edit on a queued message: taken out of the queue and put in its session's box, on this device in between
// (words.ts). The answer can be lost, or the page closed before it: the words are then in neither place.
// Loaded as it's needed, not with the page.
import { hostApi, type HostApi } from './api.ts';
import { askedById, refused, sleep } from './outbox.ts';
import { dropWords, keepWords, wordsOf, type Words } from './words.ts';
import { toBox } from './useDraftSync.ts';

/**
 * False when it had left the queue: back in your box it would go twice. `unsent`: one the agent never took.
 * `before`: the one it stood before, for when it's queued again.
 */
export async function editQueued(client: HostApi, uid: string, q: { id: string; text: string; unsent?: boolean }, before?: string, on?: string): Promise<boolean> {
  const kept = keepWords({ kind: 'edit', base: client.base, uid, id: q.id, text: q.text, ...(on ? { on } : {}), data: { unsent: !!q.unsent, before } });
  try {
    const { removed } = await client.clearQueue(uid, q.id);
    if (removed !== 0 || q.unsent) toBox(kept);
    else dropWords('edit', kept.base, kept.uid, kept.id);
    return removed !== 0 || !!q.unsent;
  } catch (e) {
    // Refused, it's in the queue as it was. No answer, or one from in between, isn't no.
    if (refused(e)) {
      dropWords('edit', kept.base, kept.uid, kept.id);
      throw e;
    }
    const now = await settleEdit(kept, toBox);
    if (now === 'queued') throw e;
    return now === 'out';
  }
}

/**
 * Edit on a queued message, the answer never seen (`editQueued`, or a page that closed before it). Still in the
 * queue: there it stays. Gone in to the agent: that's said nowhere, its conversation has it. Else it's out, and
 * its words are for the box, also where the host can't tell: twice in sight, never in no place.
 */
export async function settleEdit(w: Words, box: (w: Words) => void): Promise<'queued' | 'sent' | 'out'> {
  const client = hostApi(w.base);
  const unsent = !!(w.data as { unsent?: boolean } | undefined)?.unsent;
  const done = (how: 'queued' | 'sent') => (dropWords('edit', w.base, w.uid, w.id), how);
  for (let seen = 0, wait = 1000; ; ) {
    try {
      const there = (await (unsent ? client.queueAndUnsent(w.uid) : client.queue(w.uid))).some((q) => q.id === w.id);
      // Asked again before it's believed: the first request may still be on its way there.
      if (there && ++seen === 3) return done('queued');
      if (!there) {
        // The host counts one the agent never took as typed in, too: that says nothing here.
        if (!unsent && (await askedById(client, w.uid, w.id)) === 'sent') return done('sent');
        break;
      }
      wait = 1000;
    } catch (e) {
      if (refused(e)) break;
      wait = Math.min(30_000, wait * 2);
    }
    await sleep(wait);
  }
  // Signed out, or let go, meanwhile.
  if (wordsOf('edit', w.base, w.uid, w.id)) box(w);
  return 'out';
}
