// Where a quote goes in a message (message.ts), and the lines it's sent as: all a box needs of quotes before
// they're loaded (quotesLater.ts).
import type { Message, Quote, Writing } from './message.ts';

const words = (m: Message, i: number): string => m[i] as string;

/** A quote as it's sent. */
export const lines = (quote: string) => quote.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n');

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/** The fence of code still open after this line, if `open` was before it. */
export const fenced = (open: string, line: string): string => {
  const mark = FENCE.exec(line)?.[1];
  return !mark ? open : !open ? mark : mark[0] === open[0] && mark.length >= open.length ? '' : open;
};

/** Where a quote goes in the words: at the caret at a line's start, else under that line. In a fence of code, under the fence. */
function under(text: string, at: number): number {
  let open = '';
  let from = 0;
  for (const line of text.split('\n')) {
    if (from >= at && !open) return from;
    open = fenced(open, line);
    const to = from + line.length;
    if (to >= at && !open) return to;
    from = to + 1;
  }
  return text.length;
}

/** A quote of `body` at the caret, which then stands on an empty line under it. The same one right above or below is that one. */
export function insertQuote({ message: m, caret: [p, at] }: Writing, body: string): Writing {
  const quote = body.trim();
  if (!quote) return { message: m, caret: [p, at] };
  const cut = under(words(m, p), at);
  // Empty lines at its edges go, one of only spaces too; spaces beside your words stay.
  const some = (text: string) => (text.trim() ? text : '');
  const before = some(words(m, p).slice(0, cut).replace(/(?:\n[ \t]*)+$/, ''));
  const after = some(words(m, p).slice(cut).replace(/^(?:[ \t]*\n)+/, ''));
  const same = (i: number) => i > 0 && i < m.length && (m[i] as Quote).quote === quote;
  const there = !before.trim() && same(p - 1) ? p - 1 : !after.trim() && same(p + 1) ? p + 1 : 0;
  // An empty line to write on, whatever stands there.
  const line = (text: string) => (text && !text.startsWith('\n') ? `\n${text}` : text);
  if (there) return { message: m.map((x, i) => (i === there + 1 ? line(x as string) : x)), caret: [there + 1, 0] };
  return { message: [...m.slice(0, p), before, { quote }, line(after), ...m.slice(p + 1)], caret: [p + 2, 0] };
}

/** `insertQuote` in a text whose quotes are words. The same one twice in a row is one here too. */
export function inWords(text: string, at: number, body: string): { text: string; caret: number } {
  const [over, quote, under] = insertQuote({ message: [text], caret: [0, at] }, body).message;
  if (typeof quote !== 'object') return { text, caret: at };
  const said = lines(quote.quote);
  const there = `\n\n${over}`.endsWith(`\n\n${said}`);
  const top = `${over ? `${over}\n\n` : ''}${there ? '' : `${said}\n\n`}`;
  return { text: top + under, caret: top.length };
}
