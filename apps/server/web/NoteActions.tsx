// What a note is as words for an agent (docs/spec/15-scratchpads.md SCR-6): the note itself, or,
// too long to type, a Markdown file of it. Small, for the Space portal's Send to Chief as well as
// the note's own sheets (NoteSheets.tsx).
import type { HostApi, RunsOn } from './api.ts';
import { moveUploads } from './attachments.tsx';
import { clientOf, noFilesFor } from './machines.ts';
import { noteTitle, type Note } from './notes.ts';
import { splitUploads } from './uploads.ts';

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

/**
 * The text a session gets: the note itself, or (too long to type) a file of it and its name. What's
 * attached to it is put on the session's machine, whose agent can't read it here.
 */
export async function handoffText(note: Note, client: HostApi, to: { runsOn?: RunsOn | null } | null, features: Record<string, number> | undefined): Promise<string> {
  const files = note.markdown.length > HANDOFF_MAX || splitUploads(note.markdown).uploads.length > 0;
  const cant = files && noFilesFor(to, features);
  if (cant) throw new Error(cant);
  const there = clientOf(client, to, features);
  const text = await moveUploads(note.markdown, client, there);
  if (text.length <= HANDOFF_MAX) return text;
  const file = new File([text], fileNameFor(noteTitle(note)), { type: 'text/markdown' });
  const path = await there.upload(file);
  return `${shellQuote(path)} ${noteTitle(note)}`;
}
const shellQuote = (p: string) => (/^[\w./~@%+=:,-]+$/.test(p) ? p : `'${p.replaceAll("'", `'\\''`)}'`);
