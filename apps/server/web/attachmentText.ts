// An attachment in the message's text: its chip's place ("@<token>"), and its path put
// there when the message goes (web/attachments.tsx has the tiles and the uploads).
import { shellQuote } from './api.ts';
import { findMentions, removeMention, type Mention } from './mentions.ts';

/** A file on its way into the message. `path` is set once it is on the host; `token` is its
 *  name in the text ("@<token>"), where it has one. */
export type Attachment = { id: number; name: string; image: boolean; src?: string; path?: string; token?: string; /** Where its chip is, in which text (`follow`). */ at?: number; of?: string; /** Taken out of the text by hand. */ gone?: boolean; /** The machine its path is on: a joined host's id, '' for the ah itself. */ on?: string; /** The file itself, to send it to another machine. */ file?: File; /** Where it is already, on its way to another machine. */ from?: { on: string; path: string }; /** How far its upload is, 0–1, while it runs. */ progress?: number };

const named = (file: Attachment, text: string) => findMentions(text).filter((m) => m.path === file.token);

/** Each attachment's chip in the text: where `follow` left it; in another text the first of its name. */
export function attachmentChips(files: Attachment[], text: string): Array<Mention & { file: Attachment }> {
  return files.flatMap((file) => {
    const its = file.gone ? [] : named(file, text);
    const m = its.find((m) => m.start === file.at) ?? (text === file.of ? undefined : its[0]);
    return m ? [{ ...m, file }] : [];
  });
}

/** Keeps each file's chip as the text around it changes: the same name written by hand is never it. Before the chips are drawn. */
export function follow(files: Attachment[], text: string): void {
  for (const f of files) {
    const { at, of = '' } = f;
    if (f.gone && text !== of) continue;
    const name = `@${f.token}`;
    const [was, its] = [named(f, of), named(f, text)];
    const there = text.startsWith(of.slice(0, at! + name.length)) ? at : at! + text.length - of.length;
    // Taken out, and the one left is yours. Undone, it's back. With none left, the next put in is the file's.
    f.gone = false;
    // Written right up against, it's still there. Else, with as many of its name as before, the same one in the row.
    if (text.indexOf(name, there) === there) f.at = there;
    else if (its.length && its.length < was.length) {
      f.gone = true;
      continue;
    } else f.at = its[Math.max(0, was.findIndex((m) => m.start === at))]?.start;
    f.of = text;
  }
}

/** The names a new file's can't be: the other files', and what's written in the text already. */
export const namesIn = (files: Attachment[], text: string) => new Set([...files.map((f) => f.token!), ...findMentions(text).map((m) => m.path)]);

/** The text without this file's chip, and where a place in it is then. Null where it has none. */
export function withoutFile(file: Attachment | undefined, text: string): { text: string; still: (at: number) => number } | null {
  const chip = file && attachmentChips([file], text)[0];
  if (!chip) return null;
  const next = removeMention(text, chip);
  return { text: next.text, still: (at) => Math.max(Math.min(at, next.caret), at - (text.length - next.text.length)) };
}

/** The message as sent: each file's path where its chip is, the rest in front of the text. */
export function withAttachments(files: Attachment[], text: string): string {
  const placed = attachmentChips(files, text);
  let out = text;
  // From the end, so each place is still where it was found.
  for (const m of [...placed].sort((a, b) => b.start - a.start)) out = out.slice(0, m.start) + shellQuote(m.file.path!) + out.slice(m.end);
  const front = files.filter((f) => !placed.some((m) => m.file.id === f.id)).map((f) => shellQuote(f.path!));
  return [...front, out.trim() ? out : ''].filter(Boolean).join(' ');
}

