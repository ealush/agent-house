// Who a message ah typed for another session or the host is from (server/envelope.ts), in
// words: shared by the conversation's cards (gui/) and the queue tray, which loads without them.
import type { MessageFrom } from '../server/feed/schema.ts';
import { SENDER_UNKNOWN } from './senderUnknown.ts';

export const isUnknown = (from: MessageFrom): boolean => from.kind === 'message' && from.event === 'unknown';

/**
 * A registered outside agent (`messageFrom` 6): the host checked its key and set `external`
 * beside its registered name. Anything shaped otherwise is a claimed name with its doubt,
 * exactly as before: a sender can't dress itself up as registered by saying so.
 */
export const isOutsideAgent = (from: MessageFrom): boolean =>
  isUnknown(from) && !!from.claims && /^xa-[\w-]{1,64}$/.test(from.external ?? '');

/** Who a message from another session is, as a line says it: "Mail from Chips padding · Tests". */
export function fromLine(from: MessageFrom): string {
  const who = from.title || from.session;
  if (from.kind === 'answer') return `User, answering “${from.question ?? ''}”`;
  if (isUnknown(from)) return from.claims ? `${from.icon ? `${from.icon} ` : ''}${from.claims} · ${isOutsideAgent(from) ? 'outside agent' : 'name not verified'}` : SENDER_UNKNOWN;
  if (from.by) return `${who}: ${ahLabel(from)}`;
  if (from.kind === 'event') return `${who} ${eventLabel(from.event)}`;
  if (from.kind === 'mail') return `Mail from ${who}${from.subject ? ` · ${from.subject}` : ''}`;
  return `Message from ${who}`;
}

/** What happened to a session, in words: an event's `event`. */
export function eventLabel(event: string | undefined): string {
  if (event === 'idle') return 'finished its turn';
  if (event === 'waiting') return 'is waiting for input';
  return event ? `· ${event}` : '· event';
}

/** What ah says itself (`by`), as its line opens: "You answered", "Question expired". */
export function ahLabel(from: MessageFrom): string {
  if (from.kind === 'answer') return 'You answered';
  switch (from.event) {
    case 'expired': return 'Question expired';
    case 'closed': return 'You closed a question';
    case 'withdrawn': return 'Question withdrawn';
    case 'decided': return 'You decided';
    case 'answered': return 'Answered';
    case 'interrupted': return 'Interrupted, then restarted';
    case 'continue': return 'Told to carry on';
    case 'scheduled': return 'Scheduled';
    case 'mail': return 'Mail';
    default: return 'Agent House';
  }
}

/** What it is, after the session's name: "finished its turn", "mail · Tests", "message". */
export function fromWhat(from: MessageFrom): string {
  if (isUnknown(from)) return '';
  if (from.kind === 'event') return eventLabel(from.event);
  if (from.kind === 'mail') return `mail${from.subject ? ` · ${from.subject}` : ''}`;
  return 'message';
}

/** Its one line, folded: the first. An event's first line says what happened, which its head says already: the next one. */
export function fromPeek(from: MessageFrom, text: string): string {
  if (from.by && from.kind !== 'answer' && from.question) return from.question;
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  return (from.kind === 'event' && !from.by && lines.length > 1 ? lines[1] : lines[0]) ?? '';
}
