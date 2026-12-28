// Somebody else's words as they're shown to whoever has to agree to them (docs/spec/18-checkouts.md, CHK-7). Pure, and it
// needs nothing else of ah: the command line draws with it too.

/** A line as it's drawn: what can be read as it is, and in its place what can't be seen, by name. */
export type Drawn = Array<{ text: string } | { mark: string }>;

/** What nobody sees in a line: control characters, line breaks, and what hides or turns the text around it. */
export const UNSEEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
/** And what looks like a space and isn't one: a shell takes it for part of a word. */
const ODD_SPACE = /(?! )\p{Zs}/u;
const NAMED: Record<string, string> = { '\0': 'NUL', '\t': 'TAB', '\n': 'LF', '\r': 'CR', '\x1b': 'ESC', '\x7f': 'DEL', '\b': 'BS', '\x07': 'BEL' };
/** What a mark calls it. */
export const nameOf = (c: string) => NAMED[c] ?? `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;

/** All of `line`, however long: nothing is cut, and nothing in it is out of sight. */
export function drawn(line: string): Drawn {
  const out: Drawn = [];
  for (const c of line) {
    const last = out.at(-1);
    if (UNSEEN.test(c) || ODD_SPACE.test(c)) out.push({ mark: nameOf(c) });
    else if (last && 'text' in last) last.text += c;
    else out.push({ text: c });
  }
  return out;
}
