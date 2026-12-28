// A session's link pasted into a message to an agent ("look at what we did in <link>"):
// the agent can't open it (it's behind a sign-in), and doesn't know ah. Each one on this
// host gets a line after the message saying which session it is and the command that
// prints its conversation (`ah conversation`). Pure: text in, text out.
import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Session references in a message:
 * - Full web URL ("https://host/#<uid>", optional "?m=…")
 * - `#` mention ("#<uid>", inserted by `#` session autocomplete)
 * - Bare session UID ("ah-xxxxxxxx" or 8-char hex uid — matched ONLY if `known(uid)`: a real session)
 */
const LINK = /\bhttps?:\/\/[^\s#<>()]+\/#([\w-]{4,40})(?:\?[^\s<>()]*)?|(?<=^|\s)#([\w-]{4,40})(?=$|[\s.,;:!?)\]}])|(?<=^|\s)(ah-[0-9a-f]{8}|[0-9a-f]{8})(?=$|[\s.,;:!?)\]}])/g;

/**
 * `text` with a line for each session link or `#<uid>` mention in it that names a session here,
 * unless it says how to read it already. `known`: whether the id is a session of this host's. Its name isn't
 * said: an agent names itself, and this line goes in under your words, where you don't see it.
 * `command`: how to run ah here ("ah", or the full path when it isn't on PATH).
 */
export function linkHints(text: string, known: (uid: string) => boolean, command: string): string {
  const seen = new Set<string>();
  const hints: string[] = [];
  for (const m of text.matchAll(LINK)) {
    const uid = m[1] ?? m[2] ?? m[3];
    if (!uid || seen.has(uid)) continue;
    if (!known(uid)) continue;
    seen.add(uid);
    const read = `${command} conversation ${uid}`;
    if (text.includes(read)) continue;
    hints.push(`[ah: ${m[0]} is a session here. Print its conversation with: ${read}]`);
  }
  return hints.length ? `${text}\n\n${hints.join('\n')}` : text;
}

/** The sessions `text` names that are `known`: said with a message to a joined machine, which doesn't know its hub's by itself. */
export function sessionsNamed(text: string, known: (uid: string) => boolean): string[] {
  return [...new Set([...text.matchAll(LINK)].map((m) => m[1] ?? m[2] ?? m[3]))].filter((uid): uid is string => !!uid && known(uid));
}

/** One of those lines, as a transcript has it back: the link, and how ah is run (`ahCommand`), nothing else. `is`: what it says of the session. */
const hint = (is: string) => new RegExp(String.raw`^\[ah: (?:https?:\/\/\S+\/)?#?([\w-]{4,40})(?:\?\S*)? is ${is}\. Print its conversation with: (?:ah|\S*\/node \S+\/ah\.js) conversation \1\]$`);
const HINT = hint('a session here');
/** As ah wrote it until it left the session's name out. */
const NAMED_HINT = hint(String.raw`the ah session "[^"[\]<>]{1,60}"`);

/** One of them, in either form: no part of what was typed, when a delivery is looked for. */
export const isLinkHint = (line: string) => HINT.test(line.trim()) || NAMED_HINT.test(line.trim());

/**
 * A message as it was typed, without the lines `linkHints` put after it: what every list
 * and bubble shows, and what a device matches its sent message by. A line with a name in it
 * is taken off only what's `yours`: in anyone else's message the name's words are shown.
 */
export function withoutLinkHints(text: string, yours: boolean): string {
  const lines = text.split('\n');
  const ahs = (line: string) => HINT.test(line.trim()) || (yours && NAMED_HINT.test(line.trim()));
  let end = lines.length;
  while (end > 0 && (ahs(lines[end - 1]!) || (!lines[end - 1]!.trim() && end < lines.length))) end--;
  if (end === lines.length) return text;
  return lines.slice(0, end).join('\n').trimEnd();
}

/** The repository's stable entry point (bin/ah.js at its root). */
const ENTRY = fileURLToPath(new URL('../../../bin/ah.js', import.meta.url));

/** "ah" when it's on PATH, else this checkout's entry point run by this Node. */
export function ahCommand(path = process.env.PATH ?? ''): string {
  for (const dir of path.split(delimiter).filter(Boolean)) {
    try {
      accessSync(join(dir, 'ah'), constants.X_OK);
      return 'ah';
    } catch {}
  }
  return `${process.execPath} ${ENTRY}`;
}
