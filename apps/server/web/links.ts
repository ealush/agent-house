// The links in what an agent wrote (a question, a notice, the screen in front of its prompt): where they
// are, and what's shown of them. Only http and https. Drawn by Coded.tsx.

const START = /\bhttps?:\/\//gi;
const STOPS = /[\s<>"'`]/;
/** What ends the sentence, not the address. */
const ENDS = '.,;:!?…”“’»*';

/** Every link in the text, in order: up to a bracket it didn't open, without the sentence's end. Read once, however long. */
export function linkSpans(text: string): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  START.lastIndex = 0;
  for (let m = START.exec(text); m; m = START.exec(text)) {
    let to = START.lastIndex;
    for (let round = 0, square = 0; to < text.length; to++) {
      const c = text[to];
      if (c === '(') round++;
      else if (c === '[') square++;
      else if (STOPS.test(c) || (c === ')' && !round--) || (c === ']' && !square--)) break;
    }
    START.lastIndex = to;
    while (ENDS.includes(text[to - 1])) to--;
    if (URL.canParse(text.slice(m.index, to))) out.push({ from: m.index, to });
  }
  return out;
}

/** A link as words: always its whole host, the real one, and the start of its path, never its query. */
export function shortLink(url: string): string {
  const { host, pathname, search, hash } = new URL(url);
  const path = pathname === '/' ? '' : pathname;
  const room = Math.max(0, 40 - host.length);
  return `${host}${path.slice(0, room)}${path.length > room || search || hash ? '…' : ''}`;
}
