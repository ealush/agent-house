// This page's notes (useNotes.ts), for what stands around them: the palette, New note, a session begun from one.
// Not in the first load: they come once the page is quiet, or with whatever shows notes.
import { loadRetry, untilHere } from './hostReach.ts';
import { whenIdle } from './idle.ts';
import type { NotesBook, noteTitle } from './notes.ts';

type Notes = { notesBook: () => NotesBook; noteTitle: typeof noteTitle };
let here: Notes | null = null;
let waiting: Array<(notes: Notes) => void> | null = null;

/** Said by useNotes.ts as it loads, whoever asked for it. */
export function notesCame(notes: Notes) {
  here = notes;
  for (const run of waiting?.splice(0) ?? []) run(notes);
}
export const notesHere = () => here;

/** Once they're here: at once if they are. `missing`: they can't be had, though the host answers. */
export function withNotes(run: (notes: Notes) => void, missing: () => void = () => {}) {
  if (here) return run(here);
  loadRetry(() => import('./useNotes.ts'), (m) => !!m?.notesBook).then(() => run(here!), missing);
}

/** The same for what nobody waits for: fetched once the page is quiet, and again as you go on when that fails. */
export function withNotesLater(run: (notes: Notes) => void) {
  if (here) return run(here);
  if (!waiting) whenIdle(() => untilHere(() => import('./useNotes.ts')));
  (waiting ??= []).push(run);
}
