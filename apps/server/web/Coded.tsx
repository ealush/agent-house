import type { ReactNode } from 'react';
import { codeSpans } from './codeSpans.ts';
import { linkSpans, shortLink } from './links.ts';

/**
 * An agent's words with what it set in `backticks` drawn as code: a question's title, its text and its answers never
 * show the ticks. `links`: its addresses open their page, in words that are only read. Not in a button or a row, which
 * a press answers or opens.
 */
export function Coded({ text, links }: { text: string; links?: boolean }) {
  return codeSpans(text).map((p, i) =>
    typeof p === 'string' ? (
      links ? <Linked key={i} text={p} /> : p
    ) : (
      <code key={i} className={p.block ? 'coded block' : 'coded'} dir="ltr">
        {p.code}
      </code>
    ),
  );
}

/** Words with their links as links. Each says where it goes and nothing else, and opens beside this page. */
export function Linked({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let at = 0;
  for (const { from, to } of linkSpans(text)) {
    const url = text.slice(from, to);
    out.push(
      text.slice(at, from),
      <a key={from} className="said-link" dir="ltr" href={url} target="_blank" rel="noopener noreferrer">
        {shortLink(url)}
      </a>,
    );
    at = to;
  }
  return [...out, text.slice(at)];
}
