// What a session's queue waits for (its window's `queueHeld`, server/queue.ts), as the tray's line
// says it. The app says the same (QueueTrayView.lineDetail).

/** `by`: the program that lies over its agent (an editor opened from it). */
export type QueueHold = { reason: string; since: number; by?: string };

/** How long, in a few characters: "4 min", "2 h", "3 d". Pure. */
export function waited(seconds: number): string {
  const min = Math.floor(seconds / 60);
  if (min < 60) return `${Math.max(1, min)} min`;
  const h = Math.floor(min / 60);
  return h < 48 ? `${h} h` : `${Math.floor(h / 24)} d`;
}

/** It waits for something else than the turn it's behind. */
export const heldBy = (reason: string | undefined): boolean => !!reason && heldLine({ reason, since: Infinity }) !== heldLine(null);

/**
 * The tray's line while nothing is on its way: what the queue waits for, and once its oldest
 * message has waited a minute or more, for how long. A host too old to say: the turn. Pure.
 */
export function heldLine(held: QueueHold | null | undefined, now = Date.now() / 1000): string {
  const why = (() => {
    switch (held?.reason) {
      case 'prompt': return 'Sent once you answer it';
      case 'gate': return 'Sent once you’re past the screen above';
      case 'limit': return 'Sent once its usage limit resets';
      case 'starting': return 'Sent once its agent has started';
      case 'agent-gone': return 'Its agent isn’t running: resume it to send';
      case 'confirming': return 'Sent once the last one shows in its conversation';
      case 'box': return 'Sent once the text in its terminal’s box is sent or cleared';
      case 'covered': return held.by ? `Close ${held.by} in its terminal, then it goes` : 'Close what’s open in its terminal (Esc), then it goes';
      case 'unread': return 'ah can’t read its terminal yet: sent within a minute';
      case 'terminal': return 'Its terminal may be asking something: look there';
      case 'unsaved': return 'ah can’t save right now: sent once it can';
      default: return 'Sent one by one when this turn ends';
    }
  })();
  return held && now - held.since >= 60 ? `Waited ${waited(now - held.since)} · ${why}` : why;
}
