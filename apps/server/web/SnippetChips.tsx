import { memo, useState } from 'react';
import { lazyRetry } from './hostReach.ts';
import { Icon } from './icons.tsx';
import { type Snippet } from './snippets.ts';
import { preview, SNIPPET_TITLE } from './snippetWords.ts';
import { Suspense } from 'react';

const SnippetEditor = lazyRetry(() => import('./SnippetEditor.tsx'));

const GLYPH = { reuse: 'recall', paste: 'file', quote: 'reply' } as const;

/**
 * A box's chips over its words (snippets.ts): a reused prompt or a long paste as a pill with its size
 * and first words. A chip opens to be changed; ✕ takes it out. (A quote stands in the text: QuoteCard.tsx.)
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
      <div key={s.id} className="snippet pill" data-kind={s.kind}>
        <button type="button" className="snippet-open" aria-label={label} title="Open to change it" onClick={() => setOpen(s.id)}>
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
        </button>
        <button type="button" className="snippet-remove" aria-label={`Remove ${title}`} title="Remove" onClick={() => remove(s.id)}>
          <Icon name="close" size={12} />
        </button>
      </div>
    );
  };
  return (
    <div className="composer-snippets">
      <div className="snippet-pills">{snippets.map(chip)}</div>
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
