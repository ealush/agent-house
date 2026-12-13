import { memo, useState } from 'react';
import { lazyRetry } from './hostReach.ts';
import { Icon } from './icons.tsx';
import { firstStrong } from './bidi.ts';
import { preview, quoted, SNIPPET_TITLE, type Snippet } from './snippets.ts';
import { Suspense } from 'react';

const SnippetEditor = lazyRetry(() => import('./SnippetEditor.tsx'));

const GLYPH = { reuse: 'recall', paste: 'file', quote: 'reply' } as const;

/**
 * A box's chips over its words (snippets.ts): quotes as cards (a bar, their first lines), a
 * reused prompt or a long paste as a pill with its size and first words. A chip opens to be
 * changed; ✕ takes it out.
 */
export const SnippetChips = memo(function SnippetChips({ snippets, onChange }: { snippets: Snippet[]; onChange: (edit: (list: Snippet[]) => Snippet[]) => void }) {
  const [open, setOpen] = useState<number | null>(null);
  if (!snippets.length) return null;
  const editing = snippets.find((s) => s.id === open);
  const remove = (id: number) => onChange((list) => list.filter((s) => s.id !== id));
  const chip = (s: Snippet) => {
    const title = s.source ?? SNIPPET_TITLE[s.kind];
    const label = `${title}, ${s.body.length} characters, ${preview(s.body)}`;
    return (
      // A quote in Hebrew or Arabic is a card of its direction: its bar and its words on the right (bidi.ts).
      <div key={s.id} className={`snippet ${s.kind === 'quote' ? 'quote' : 'pill'}`} data-kind={s.kind} dir={s.kind === 'quote' ? (firstStrong(quoted(s.body)) ?? undefined) : undefined}>
        <button type="button" className="snippet-open" aria-label={label} title="Open to change it" onClick={() => setOpen(s.id)}>
          {s.kind === 'quote' ? (
            <span className="snippet-quoted">{quoted(s.body)}</span>
          ) : (
            <>
              <span className="snippet-glyph">
                <Icon name={GLYPH[s.kind]} size={13} />
              </span>
              <span className="snippet-text">
                <span className="snippet-head">
                  {title} · {s.body.length} chars
                </span>
                <span className="snippet-preview" dir="auto">{preview(s.body)}</span>
              </span>
              <Icon name="edit" size={13} />
            </>
          )}
        </button>
        <button type="button" className="snippet-remove" aria-label={`Remove ${title}`} title="Remove" onClick={() => remove(s.id)}>
          <Icon name="close" size={12} />
        </button>
      </div>
    );
  };
  const quotes = snippets.filter((s) => s.kind === 'quote');
  const pills = snippets.filter((s) => s.kind !== 'quote');
  return (
    <div className="composer-snippets">
      {quotes.length > 0 && <div className="snippet-quotes">{quotes.map(chip)}</div>}
      {pills.length > 0 && <div className="snippet-pills">{pills.map(chip)}</div>}
      {editing && (
        <Suspense fallback={null}>
          <SnippetEditor
            snippet={editing}
            onSave={(body) => onChange((list) => list.map((s) => (s.id === editing.id ? { ...s, body } : s)))}
            onRemove={() => remove(editing.id)}
            onClose={() => setOpen(null)}
          />
        </Suspense>
      )}
    </div>
  );
});
