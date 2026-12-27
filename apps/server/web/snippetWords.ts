// What a chip or a quote's card says of itself: with the parts that draw them, not the first screen.
import type { SnippetKind } from './snippets.ts';

export const SNIPPET_TITLE: Record<SnippetKind, string> = { quote: 'Quoted reply', reuse: 'Reused prompt', paste: 'Pasted text' };

/** Its first lines as one: what a pill shows. */
export function preview(body: string): string {
  const line = body
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join(' ');
  return line.length > 72 ? `${line.slice(0, 71)}…` : line;
}

/** A quote's card: its lines as read, list marks as bullets, no heading marks, quote marks or fences. */
export function quoted(body: string): string {
  return body
    .split('\n')
    .map((l) =>
      l
        .trim()
        .replace(/^[-*+] \[[ xX]\] /, '• ')
        .replace(/^[-*+] /, '• ')
        .replace(/^#{1,6} /, '')
        .replace(/^>+ ?/, ''),
    )
    .filter((l) => l && !/^(```|~~~)/.test(l))
    .slice(0, 6)
    .join('\n');
}
