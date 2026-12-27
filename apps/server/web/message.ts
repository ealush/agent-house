// A message as you write it: stretches of your words with quotes standing between them, in the order
// they're sent. The app keeps the same rules; both are held to packages/protocol/quotes-in-place-cases.json.
//
//   my first thought            words
//   > a quoted paragraph        a quote, on a line of its own
//   what I say to it            words
//
// Words and quotes take turns, words first and last (either may be empty), so there's always a line to
// write on over, between and under quotes. Its text carries a quote as "> " lines with a blank line on
// either side, and is read back from that alone: no field on the host, and a box that draws no quotes
// still shows every word. Reused prompts and long pastes stay chips in front of all of it (snippets.ts).
import { combine, type DraftPart } from './snippets.ts';

export type Quote = { quote: string };
/** Words at 0, 2, 4 …, quotes at 1, 3, 5 …. */
export type Message = (string | Quote)[];
/** Which stretch of words, and how far into it. */
export type Caret = [piece: number, at: number];
export type Writing = { message: Message; caret: Caret; /** The quote a Backspace has marked: the next one takes it out. */ marked?: number };

export const words = (m: Message, i: number): string => m[i] as string;
export const quoteAt = (m: Message, i: number): string => (m[i] as Quote).quote;
const end = (m: Message): Caret => [m.length - 1, words(m, m.length - 1).length];

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/** The fence of code still open after this line, if `open` was before it. */
const fenced = (open: string, line: string): string => {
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
  const same = (i: number) => i > 0 && i < m.length && quoteAt(m, i) === quote;
  const there = !before.trim() && same(p - 1) ? p - 1 : !after.trim() && same(p + 1) ? p + 1 : 0;
  // An empty line to write on, whatever stands there.
  const line = (text: string) => (text && !text.startsWith('\n') ? `\n${text}` : text);
  if (there) return { message: m.map((x, i) => (i === there + 1 ? line(x as string) : x)), caret: [there + 1, 0] };
  return { message: [...m.slice(0, p), before, { quote }, line(after), ...m.slice(p + 1)], caret: [p + 2, 0] };
}

/** Without the quote at `i`: the words on either side are joined with a line break, and the caret stands between them. */
export function removeQuote({ message: m }: Pick<Writing, 'message'>, i: number): Writing {
  const over = words(m, i - 1).replace(/\n+$/, '');
  const below = words(m, i + 1).replace(/^\n+/, '');
  const joined = over && below ? `${over}\n${below}` : over + below;
  return { message: [...m.slice(0, i - 1), joined, ...m.slice(i + 2)], caret: [i - 1, over.length] };
}

/** Backspace right under a quote: once marks it, twice takes it out. Null: not here, it's the words' own. */
export function backspace(w: Writing): Writing | null {
  const [p, at] = w.caret;
  if (at !== 0 || p === 0) return null;
  return w.marked === p - 1 ? removeQuote(w, p - 1) : { ...w, marked: p - 1 };
}

const lines = (quote: string) => quote.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n');

/** What it sends: what you see, in that order, a blank line round each quote. Your words are as you wrote them, but for empty lines at a quote's edge. */
export function toText(m: Message): string {
  return m
    .map((x, i) => {
      if (typeof x !== 'string') return lines(x.quote);
      const from = i ? x.replace(/^(?:[ \t]*\n)+/, '') : x;
      return i < m.length - 1 ? from.replace(/(?:\n[ \t]*)+$/, '') : from;
    })
    .filter((x) => x.trim() || m.length === 1)
    .join('\n\n');
}

/**
 * Read back from its text. A run of "> " lines is a quote where a blank line or the text's end is on
 * either side of it, and it isn't code. Only if it would be sent as the same text again: else it's all
 * words, so opening a draft never changes it.
 */
export function fromText(text: string): Message {
  const all = text.split('\n');
  const out: Message = [];
  let own: string[] = [];
  let fence = '';
  for (let i = 0; i < all.length; ) {
    const now = fenced(fence, all[i]);
    // Only a fence that something closes: the box puts a quote under one that nothing does.
    if (fence || all.slice(i + 1).some((l) => !fenced(now, l))) fence = now;
    let to = i;
    while (!fence && to < all.length && /^>(?: |$)/.test(all[to])) to++;
    const body = all.slice(i, to).map((l) => l.slice(2)).join('\n');
    if (body.trim() && (i === 0 || !all[i - 1].trim()) && (to === all.length || !all[to].trim())) {
      out.push(own.join('\n').replace(/(?:\n[ \t]*)+$/, ''), { quote: body });
      own = [];
      // The blank line under it is the quote's, not yours.
      i = to + 1;
    } else {
      own.push(...all.slice(i, Math.max(to, i + 1)));
      i = Math.max(to, i + 1);
    }
  }
  out.push(own.join('\n'));
  return toText(out) === text ? out : [text];
}

/** The chips in front and the message, as the host keeps a draft: `parts` names the chips, then the quotes at the very start, which older boxes draw as cards. */
export function toDraft(chips: DraftPart[], m: Message): { text: string; parts: DraftPart[] } {
  const first = m.findIndex((x) => typeof x === 'string' && x.trim());
  const quotes = m.slice(0, first < 0 ? m.length : first).flatMap((x): DraftPart[] => (typeof x === 'string' ? [] : [{ kind: 'quote', body: x.quote }]));
  return { text: combine(chips, toText(m)), parts: [...chips, ...quotes] };
}
