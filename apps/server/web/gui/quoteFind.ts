import { sourceOf, type SourceBlock, type SourceMessage } from '../quoteSource.ts';
import { saidBy } from '../tableRows.ts';

// Reads the conversation as it's drawn for where a quote is from (quoteSource.ts). Loaded with the first tap on one.

/** A block as the feed draws it: what it says, and where to go for it (a table's rows each their own place). */
type Drawn = { says: SourceBlock; el: HTMLElement; rows?: HTMLElement[] };

/** What a list's item holds that is a block of its own. */
const NESTED = 'ul, ol, pre, table, blockquote';

function read(root: Element, mine: boolean, out: Drawn[]) {
  for (const el of root.children as HTMLCollectionOf<HTMLElement>) {
    const block = (says: SourceBlock, rows?: HTMLElement[]) => void out.push({ says, el, rows });
    if (el.matches('p, h1, h2, h3, h4, h5, h6')) block(el.textContent ?? '');
    else if (el.matches('.code-snippet')) block(el.querySelector('pre')?.textContent ?? '');
    else if (el.matches('.md-table')) {
      const rows = [...el.querySelectorAll('tr')];
      block({ rows: rows.map((r) => [...r.children].map((c) => c.textContent).join(' ')), said: rows.map((r) => (r.closest('tbody') ? saidBy(r) : '')) }, rows);
    } else if (el.matches('li')) {
      const own = el.cloneNode(true) as HTMLElement;
      for (const inner of own.querySelectorAll(NESTED)) inner.remove();
      block(own.textContent ?? '');
      for (const inner of el.querySelectorAll(NESTED)) if (inner.parentElement!.closest(`li, ${NESTED}`) === el) read({ children: [inner.closest('.code-snippet, .md-table') ?? inner] } as unknown as Element, mine, out);
    } else if (el.matches('blockquote') && mine) {
      // What you quoted yourself is no source.
    } else read(el, mine, out);
  }
}

/** A message's blocks: what was said, not its steps nor what it thought. */
function blocksOf(msg: Element): { by: SourceMessage['by']; blocks: Drawn[] } {
  const by = msg.classList.contains('user') ? 'you' : 'agent';
  const blocks: Drawn[] = [];
  for (const md of msg.querySelectorAll('.md')) if (!md.closest('.reasoning, .tool-group, .tool')) read(md, by === 'you', blocks);
  return { by, blocks };
}

/** Looks for what `quote` quotes among the messages drawn before its own. Read once: the same words each time more is loaded. */
export function finder(quote: Element): () => HTMLElement | null {
  const drawn: Drawn[] = [];
  read(quote, false, drawn);
  const words = drawn.map(({ says }) => (typeof says === 'string' ? says : says.rows.join('\n'))).join('\n');
  const own = quote.closest('.msg')!;
  return () => {
    const all = [...(own.parentElement?.querySelectorAll(':scope > .msg') ?? [])];
    const before = all.slice(0, Math.max(0, all.indexOf(own))).map(blocksOf);
    const found = sourceOf(words, before.map(({ by, blocks }) => ({ by, blocks: blocks.map((b) => b.says) })));
    if (!found) return null;
    const { el, rows } = before[found.message].blocks[found.block];
    // A table quoted from its first row is all of it.
    return found.row ? rows![found.row] : (rows ? el.querySelector('table')! : el);
  };
}
