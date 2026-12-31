import type { Failure, FailureWhere } from './errors.ts';
import { copyable, refusalOf } from './refusal.ts';
import { copyText } from './selection.ts';

// "Copy details" where something failed: the smallest block that tells one failure from
// another and finds it again in the host's log, safe to paste into a public issue. Loaded
// late (the first load has no room for it); the surfaces that offer it fetch it as they
// show, so the copy itself happens in the press. Nothing here is read off the screen: the
// first line is the page's own fixed words for where it happened, never a headline or a
// reason, which can carry a host's name, a file's, a session's title, a path, or a
// command's output. A field ah doesn't know exactly is left out; absence is the statement.

/** The failure worth copying, or null: no answer at all, or 500 and above. A refusal with a reason explains itself. */
export function failureOf(e: unknown, where: FailureWhere, at = Date.now()): Failure | null {
  const kept = refusalOf(e, at);
  return copyable(kept) ? { where, ...kept! } : null;
}

/** The page's own words for each place a failure can stand. Closed: a new surface adds its word here. */
const FIRST: Record<Failure['where'], string> = {
  message: "a message couldn't go",
  notice: "something couldn't be done",
};

/** When, as a person reads it against a log: UTC, to the second. It finds the same line in
 *  a log wherever the reader is, and tells a public issue nothing about where they are. */
export function whenWords(at: number): string {
  return `${new Date(at).toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

/**
 * The commit this page was built from (`ah-commit` in index.html, vite.config.ts), or
 * nothing: it's only written there from a clean checkout, and only a plain commit hash
 * is taken from it, so a page that says anything else says nothing.
 */
export function pageCommit(doc: Pick<Document, 'querySelector'> | undefined = typeof document === 'undefined' ? undefined : document): string | undefined {
  const said = doc?.querySelector<HTMLMetaElement>('meta[name="ah-commit"]')?.content;
  return said && /^[0-9a-f]{7,40}$/.test(said) ? said : undefined;
}

/** The block itself. `commit` is the page's (pageCommit), passed so this stays pure. The
 *  code stands for the host's reason, which is never copied; only a plain-word code and
 *  a plain status are printed for what they claim to be, since a kept refusal crosses
 *  this device's storage to get here. No code but a status: the status alone tells
 *  "refused" from "never answered". Neither: no line at all. */
export function copyDetails(f: Failure, commit?: string): string {
  const lines = [`Agent House: ${FIRST[f.where]}`, `When: ${whenWords(f.at)}`];
  const status = Number.isInteger(f.status) && f.status! >= 100 && f.status! <= 599 ? f.status : undefined;
  const code = f.code && /^[a-z][a-z0-9_]*$/.test(f.code) ? f.code : undefined;
  if (code) lines.push(`Code: ${code}${status ? ` (${status})` : ''}`);
  else if (status) lines.push(`Status: ${status}`);
  if (commit && /^[0-9a-f]{7,40}$/.test(commit)) lines.push(`Web: ${commit}`);
  return lines.join('\n');
}

/** Build it and put it on the clipboard, in the press that asked. Whether it landed. */
export function copyFailure(f: Failure): Promise<boolean> {
  return copyText(copyDetails(f, pageCommit()));
}
