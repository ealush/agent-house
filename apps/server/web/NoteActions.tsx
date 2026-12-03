// What a note is as words for an agent (docs/spec/15-scratchpads.md SCR-6): the note itself, or,
// too long to type, a Markdown file of it. Small, for the Space portal's Send to Chief as well as
// the note's own sheets (NoteSheets.tsx).
import type { HostApi } from './api.ts';
import { noteTitle, type Note } from './notes.ts';

/** The longest text a hand-off sends as words; past it, the note goes as a file (SCR-6). */
export const HANDOFF_MAX = 32_768;

/** A file name from a note's name: "Release plan" → "release-plan.md". */
export function fileNameFor(title: string): string {
  const slug = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${slug || 'note'}.md`;
}

/** The text a session gets: the note itself, or (too long to type) a file of it and its name. */
export async function handoffText(note: Note, client: HostApi): Promise<string> {
  if (note.markdown.length <= HANDOFF_MAX) return note.markdown;
  const file = new File([note.markdown], fileNameFor(noteTitle(note)), { type: 'text/markdown' });
  const path = await client.upload(file);
  return `${shellQuote(path)} ${noteTitle(note)}`;
}
const shellQuote = (p: string) => (/^[\w./~@%+=:,-]+$/.test(p) ? p : `'${p.replaceAll("'", `'\\''`)}'`);
