// What the outbox shows of the queue: loaded with the queue's tray (QueueTray.tsx) and the conversation.
import { type Outgoing, sameText } from './outbox.ts';

/** What a message waiting on its uploads says (the app's UploadBar). */
export const uploadWords = (o: Pick<Outgoing, 'upload' | 'uploads'>) =>
  (o.upload ?? 0) >= 0.995 ? 'Finishing the upload' : `Uploading ${(o.uploads ?? 1) === 1 ? 'the attachment' : `${o.uploads} attachments`} · ${Math.round((o.upload ?? 0) * 100)}%`;

/**
 * Bubbles of messages the host's queue lists after all (waiting, or never confirmed): which to take
 * away, so each message is in one place. By its id where the host took ours, else by its words. Pure.
 */
export function misplaced(outbox: readonly Outgoing[], listed: Array<{ id: string; text: string; at: number }>): string[] {
  return outbox.filter((o) => o.state === 'sent' && listed.some((q) => q.id === o.id || (q.at * 1000 >= o.at - 10_000 && sameText(q.text, o.text)))).map((o) => o.id);
}

/** Match each optimistic row at most once. A named send may show in SSE before its POST returns.
 * Identical messages with separate ids are separate sends, even within one clock tick. */
export function pendingQueue(mine: readonly Outgoing[], listed: readonly { id: string; text: string; at: number }[]) {
  const ids = new Set(listed.map((q) => q.id));
  const pending = mine.filter((o) => !ids.delete(o.queueId ?? o.id));
  return pending.filter((o) => {
    if (o.queueId || o.confirmedAt === undefined) return true;
    const match = listed.find((q) => ids.has(q.id) && q.at * 1000 >= o.at - 10_000 && q.text === o.text);
    return !match || !ids.delete(match.id);
  });
}
