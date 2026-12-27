// Where a quote in one of your messages is from: the block of an earlier message that says it. A quote
// keeps no source: it's found by its words, so those sent long ago are found too. The rule, in words and as
// cases, is packages/protocol/quote-cases.json; the app follows the same one.

/** A message's paragraph, list item (without the lists in it), heading, code block; or a table, by its rows. `said`: each
 *  as it's quoted by itself (tableRows.ts); a list of cases for the app too has none, it doesn't quote one so. */
export type SourceBlock = string | { rows: string[]; said?: string[] };
export type SourceMessage = { by: 'you' | 'agent'; blocks: SourceBlock[] };
/** Counted from 0; `row` in a table. */
export type Source = { message: number; block: number; row?: number };

/** Shorter than this may stand anywhere by chance. */
const SHORT = 12;

/** A text's words as they're compared: the same for Markdown and for what's drawn of it. */
export function comparable(text: string): string {
  const lines = text.normalize('NFC').split('\n').flatMap((line) => {
    const l = line.replace(/^(?:\s*>)+/, '').trim();
    // A fence, a table's rule, a heading's underline.
    if (/^(?:```|~~~)/.test(l) || /^[|:\s-]+$/.test(l) || /^=+$/.test(l)) return [];
    return [l.replace(/^(?:(?:[-*+•]|\d{1,9}[.)])\s+)+(?:\[[ xX]\]\s+)?/, '')];
  });
  return lines
    .join(' ')
    .replace(/!\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)|\[image(?:: [^\]]*)?\]/g, '')
    .replace(/\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    .replace(/\|/g, ' ')
    .replace(/[*_~`#<>\\\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufe0f\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const uncut = (words: string) => words.replace(/\s*(?:…|\.\.\.)$/, '');
const WORDY = /[\p{L}\p{N}]/u;

/** A message's blocks in a row, a space between them, and where each (and each table's row) begins in it. */
function inARow({ by, blocks }: SourceMessage) {
  let all = '';
  const starts: { at: number; block: number; row?: number }[] = [];
  const whole: { words: string; block: number; row?: number }[] = [];
  const add = (text: string, block: number, row?: number) => {
    const words = comparable(text);
    if (!words) return '';
    if (all) all += ' ';
    starts.push({ at: all.length, block, ...(row === undefined ? {} : { row }) });
    all += words;
    return words;
  };
  blocks.forEach((b, i) => {
    // What you quoted yourself is no source.
    if (by === 'you' && typeof b === 'string' && /^\s*>/.test(b)) return;
    if (typeof b === 'string') return void whole.push({ words: uncut(add(b, i)), block: i });
    whole.push({ words: uncut(b.rows.map((r, row) => add(r, i, row)).filter(Boolean).join(' ')), block: i, row: 0 });
    b.said?.forEach((r, row) => whole.push({ words: uncut(comparable(r)), block: i, row }));
  });
  return { all, starts, whole };
}

/** Where `quote` is from among the messages before its own, oldest first; null when none of them surely says it. */
export function sourceOf(quote: string, before: SourceMessage[]): Source | null {
  const words = uncut(comparable(quote));
  if (!words) return null;
  const messages = before.map(inARow);
  for (let m = messages.length - 1; m >= 0; m--) {
    const is = messages[m].whole.findLast((b) => b.words === words);
    if (is) return { message: m, block: is.block, ...(is.row === undefined ? {} : { row: is.row }) };
  }
  const found = (m: number, at: number): Source => {
    const { at: _, ...place } = messages[m].starts.findLast((s) => s.at <= at)!;
    return { message: m, ...place };
  };
  if (words.length >= SHORT) {
    for (let m = messages.length - 1; m >= 0; m--) {
      const at = messages[m].all.lastIndexOf(words);
      if (at >= 0) return found(m, at);
    }
    return null;
  }
  // Few letters: only as whole words, and only when they stand in one place.
  let only: Source | null = null;
  for (let m = 0; m < messages.length; m++) {
    const { all } = messages[m];
    for (let at = all.indexOf(words); at >= 0; at = all.indexOf(words, at + 1)) {
      if (WORDY.test(all[at - 1] ?? '') || WORDY.test(all[at + words.length] ?? '')) continue;
      if (only) return null;
      only = found(m, at);
    }
  }
  return only;
}
