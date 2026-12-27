// Chips over a message's words (CMP-04), as the app's ComposerModel.Snippet: a reused prompt, or a long
// paste kept out of the box's way. They go first in what's sent, in the order they were added, then the
// message (message.ts), whose quotes stand in it where you put them.
//
// The host keeps a draft's chips as its `parts` (draftParts), and a box puts them back only
// while the draft's text still begins with what they send.

export type SnippetKind = 'quote' | 'reuse' | 'paste';
export type Snippet = { id: number; kind: SnippetKind; body: string; source?: string };
/** What the host keeps of a chip (server/drafts.ts DraftPart). */
export type DraftPart = { kind: SnippetKind; body: string; source?: string };

/** A paste this long (characters or lines) is a chip, not text in the box: the app's thresholds. */
export const LARGE_PASTE_CHARS = 300;
export const LARGE_PASTE_LINES = 8;

export const isLargePaste = (text: string) => !!text.trim() && (text.length >= LARGE_PASTE_CHARS || text.split(/\r\n|\r|\n/).length >= LARGE_PASTE_LINES);

let n = 0;
export const snippet = (kind: SnippetKind, body: string, source?: string): Snippet => ({ id: ++n, kind, body, ...(source ? { source } : {}) });

/** What one chip sends. */
export function rendered(s: Pick<Snippet, 'kind' | 'body'>): string {
  const body = s.body.trim();
  return s.kind === 'quote' ? body.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n') : body;
}

/** The chips, then the words (none if only whitespace), a blank line between each. */
export function combine(snippets: Pick<Snippet, 'kind' | 'body'>[], words: string): string {
  return [...snippets.map(rendered), ...(words.trim() ? [words] : [])].join('\n\n');
}

/** Adds a chip. */
export function addSnippet(list: Snippet[], kind: SnippetKind, body: string, source?: string): Snippet[] {
  const trimmed = body.trim();
  if (!trimmed) return list;
  return [...list, snippet(kind, trimmed, source)];
}

export const toParts = (list: Snippet[]): DraftPart[] => list.map(({ kind, body, source }) => ({ kind, body, ...(source ? { source } : {}) }));

/**
 * A draft from the host: the chips it begins with, while its text still does (else it was changed
 * somewhere that doesn't draw chips, and it's all words), and the rest, quotes among it as they're sent.
 */
export function fromDraft(text: string, parts?: DraftPart[] | null): { snippets: Snippet[]; words: string } {
  const quote = parts?.findIndex((p) => p.kind === 'quote') ?? -1;
  // A kind this version doesn't know is a paste.
  const list = (parts ?? []).slice(0, quote < 0 ? undefined : quote).map((p) => snippet(p.kind === 'reuse' ? p.kind : 'paste', p.body, p.source));
  const lead = combine(list, '');
  if (list.length && text === lead) return { snippets: list, words: '' };
  if (list.length && text.startsWith(`${lead}\n\n`)) return { snippets: list, words: text.slice(lead.length + 2) };
  return { snippets: [], words: text };
}
