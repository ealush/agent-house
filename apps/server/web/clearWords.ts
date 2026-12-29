// What Settings says about clearing the uploads folder: the question before, and what was done.
// On its own, so the words can be read without the page (test/clear-words.test.ts), and beside
// settingsNodes.ts, which only the palette and Settings load.

/** Who keeps the whole folder, as the host says it (`held`, uploads 3): what kind of thing, and its title or its session's name. */
export type ClearHeld = { kind: string; title: string };
export type ClearAnswer = { removed: number; kept?: number; held?: ClearHeld };

/**
 * The question before a Clear. A host with uploads 3 keeps what's still needed and everything from the last
 * day; an older one deletes it all, and is asked as it always was.
 */
export const clearQuestion = (features?: Record<string, number>): string =>
  (features?.uploads ?? 0) >= 3
    ? 'Pasted and dropped files are deleted, also ones your conversations still show. Files a waiting message, draft, job, note or your recent prompts still need stay, and so does everything from the last day.'
    : 'Everything in ~/.cache/ah/uploads is deleted.';

const named = (title: string) => (title ? ` “${title}”` : '');

/** Why nothing (more) went: whose words are about the whole folder. Never the words themselves. */
export function heldWords(held: ClearHeld): string {
  switch (held.kind) {
    case 'job': return held.title ? `the job “${held.title}” works on the whole folder` : 'a job works on the whole folder';
    case 'message': return held.title ? `a message waiting for “${held.title}” is about the whole folder` : 'a waiting message is about the whole folder';
    case 'draft': return held.title ? `a draft for “${held.title}” is about the whole folder` : 'a draft is about the whole folder';
    case 'move': return `the move of${named(held.title) || ' a session'} still needs the whole folder`;
    case 'copy': return 'a conversation is still being copied to another agent, and its attachments aren’t all known yet';
    default: return 'something still to run needs the whole folder';
  }
}

const files = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`;

/** What a Clear did, as the host answered. An older host says only how many went. */
export function clearedWords({ removed, kept, held }: ClearAnswer): string {
  if (held) return removed === 0 ? `Nothing deleted: ${heldWords(held)}.` : `Deleted ${files(removed)}. The rest stay: ${heldWords(held)}.`;
  if (kept === undefined) return removed === 0 ? 'Uploads folder is already empty.' : `Cleared ${files(removed)} from the uploads folder.`;
  if (!kept) return removed === 0 ? 'Uploads folder is already empty.' : `Deleted ${files(removed)}.`;
  const stay = `${kept} ${kept === 1 ? 'stays' : 'stay'}: still needed, or newer than a day.`;
  return removed === 0 ? `Nothing deleted. ${stay}` : `Deleted ${files(removed)}. ${stay}`;
}
