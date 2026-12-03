// Chips over a message's words (CMP-04), as the app's ComposerModel.Snippet: a quoted reply, a
// reused prompt, or a long paste kept out of the box's way. They go first in what's sent, in the
// order they were added, then the words:
//
//   > a quoted line          (a quote: each line after "> ")
//   >
//   > another
//
//   the reused or pasted text, as it was
//
//   what you typed
//
// The host keeps a draft's chips as its `parts` (draftParts), and a box puts them back only
// while the draft's text still begins with what they send.

export type SnippetKind = 'quote' | 'reuse' | 'paste';
export type Snippet = { id: number; kind: SnippetKind; body: string; source?: string };
/** What the host keeps of a chip (server/drafts.ts DraftPart). */
export type DraftPart = { kind: SnippetKind; body: string; source?: string };

export const SNIPPET_TITLE: Record<SnippetKind, string> = { quote: 'Quoted reply', reuse: 'Reused prompt', paste: 'Pasted text' };

/** A paste this long (characters or lines) is a chip, not text in the box: the app's thresholds. */
export const LARGE_PASTE_CHARS = 300;
export const LARGE_PASTE_LINES = 8;

export const isLargePaste = (text: string) => !!text.trim() && (text.length >= LARGE_PASTE_CHARS || text.split(/\r\n|\r|\n/).length >= LARGE_PASTE_LINES);

let n = 0;
export const snippet = (kind: SnippetKind, body: string, source?: string): Snippet => ({ id: ++n, kind, body, ...(source ? { source } : {}) });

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

/** What one chip sends. */
export function rendered(s: Pick<Snippet, 'kind' | 'body'>): string {
  const body = s.body.trim();
  return s.kind === 'quote' ? body.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n') : body;
}

/** The chips, then the words (none if only whitespace), a blank line between each. */
export function combine(snippets: Pick<Snippet, 'kind' | 'body'>[], words: string): string {
  return [...snippets.map(rendered), ...(words.trim() ? [words] : [])].join('\n\n');
}

/** Adds a chip; the same quote twice is one. */
export function addSnippet(list: Snippet[], kind: SnippetKind, body: string, source?: string): Snippet[] {
  const trimmed = body.trim();
  if (!trimmed) return list;
  if (kind === 'quote' && list.some((s) => s.kind === 'quote' && s.body.trim() === trimmed)) return list;
  return [...list, snippet(kind, trimmed, source)];
}

export const toParts = (list: Snippet[]): DraftPart[] => list.map(({ kind, body, source }) => ({ kind, body, ...(source ? { source } : {}) }));

/**
 * A draft from the host back as chips and words: its parts, while its text still begins with
 * what they send (else it was changed somewhere that doesn't draw chips, and it's all words).
 */
export function fromDraft(text: string, parts?: DraftPart[] | null): { snippets: Snippet[]; words: string } {
  if (!parts?.length) return { snippets: [], words: text };
  const list = parts.map((p) => snippet(p.kind === 'quote' || p.kind === 'reuse' ? p.kind : 'paste', p.body, p.source));
  const lead = combine(list, '');
  if (text === lead) return { snippets: list, words: '' };
  if (text.startsWith(`${lead}\n\n`)) return { snippets: list, words: text.slice(lead.length + 2) };
  return { snippets: [], words: text };
}
