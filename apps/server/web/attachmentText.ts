// An attachment in the message's text: its chip's place ("@<token>"), and its path put
// there when the message goes (web/attachments.tsx has the tiles and the uploads).
import { shellQuote } from './api.ts';
import { findMentions, removeMention, type Mention } from './mentions.ts';

/** A file on its way into the message. `path` is set once it is on the host; `token` is its
 *  name in the text ("@<token>"), where it has one. */
export type Attachment = { id: number; name: string; image: boolean; src?: string; path?: string; token?: string; /** Where its chip is, in which text (`follow`). */ at?: number; of?: string; /** The machine its path is on: a joined host's id, '' for the ah itself. */ on?: string; /** The file itself, to send it to another machine. */ file?: File; /** Where it is already, on its way to another machine. */ from?: { on: string; path: string }; /** How far its upload is, 0–1, while it runs. */ progress?: number };

/** Where each attachment's chip is in the text, by attachment. */
export function attachmentChips(files: Attachment[], text: string): Array<Mention & { file: Attachment }> {
  const byToken = new Map(files.filter((f) => f.token).map((f) => [f.token!, f]));
  if (!byToken.size) return [];
  const all = findMentions(text);
  // One each: where it was put (`follow`), should the same name be written by hand; else the first.
  return all.flatMap((m) => {
    const file = byToken.get(m.path);
    const its = file ? all.filter((x) => x.path === m.path) : [];
    return file && m === (its.find((x) => x.start === file.at) ?? its[0]) ? [{ ...m, file }] : [];
  });
}

/** Where each file's chip is, kept as the text around it changes. */
export function follow(files: Attachment[], text: string): void {
  for (const f of files) {
    const { at = -1, of = '', token } = f;
    const now = text.startsWith(of.slice(0, at + 1 + (token?.length ?? 0))) ? at : at + text.length - of.length;
    // Still there while you write right in front of it, and it's no word of its own.
    f.at = at >= 0 && text.startsWith(`@${token}`, now) ? now : findMentions(text).find((m) => m.path === token)?.start;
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

