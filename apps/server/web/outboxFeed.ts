// What the conversation (GuiSurface.tsx, loaded after the page) says of the messages on their way (outbox.ts).
import { type Outgoing, items, set, sameText, asSaid } from './outbox.ts';

/**
 * The sent bubbles the conversation has now, by your turns in it (`turns`, oldest first). Each turn
 * answers for one bubble, kept in `answered` (turn → bubble): two pictures sent one after the other
 * read the same, and the first one's turn isn't the second's. A turn can be here before the host has
 * answered the send: it counts for one still `sending` when it's further on than the conversation was as
 * that was first drawn (`from`: bubble → the last turn's place then). Pure but for `answered`.
 */
export function arrived(sent: readonly Outgoing[], turns: ReadonlyArray<{ key: string; at: number; text: string }>, answered: Map<string, string>, from?: ReadonlyMap<string, number>): string[] {
  const done: string[] = [];
  for (const o of [...sent].sort((a, b) => a.at - b.at)) {
    // Only turns from around then on: an older identical message is not this one.
    const t = turns.find((t) => (answered.get(t.key) ?? o.id) === o.id && (o.state === 'sent' || parseInt(t.key, 10) > (from?.get(o.id) ?? Infinity)) && (!t.at || t.at >= o.at - 10_000) && asSaid(t.text, o.text));
    if (!t) continue;
    answered.set(t.key, o.id);
    done.push(o.id);
  }
  return done;
}

/**
 * The message the host says is on its way (`delivering`), when it isn't one this device sent: from
 * another device, from the queue, or from before this page was loaded. It's a bubble like this
 * device's own from here on. `shown`: your last messages in the conversation, which may have it.
 */
export function adopt(uid: string, delivering: { id: string; text: string; at: number }, shown: Array<{ at: number; text: string }>): void {
  const at = delivering.at * 1000;
  if (items.some((o) => o.uid === uid && o.state !== 'queued' && isDelivering(o, delivering))) return;
  if (shown.some((s) => (!s.at || s.at >= at - 10_000) && asSaid(s.text, delivering.text))) return;
  set([...items.filter((o) => !(o.uid === uid && o.id === delivering.id)), { id: delivering.id, uid, text: delivering.text, at, state: 'sent', adopted: true }]);
}

/** Whether the host is still watching for this one in the conversation. Pure. */
export const isDelivering = (o: Pick<Outgoing, 'id' | 'text'>, d: { id: string; text: string } | null) =>
  !!d && (d.id === o.id || sameText(d.text, o.text.slice(0, 2000)));
