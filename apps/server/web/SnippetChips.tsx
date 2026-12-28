import { memo, useState } from 'react';
import { Icon } from './icons.tsx';
import { type Snippet } from './snippets.ts';
import { preview, SNIPPET_TITLE } from './snippetWords.ts';
import { showMissing } from './ask.tsx';
import { partOf } from './part.tsx';

const SnippetEditor = partOf(() => import('./SnippetEditor.tsx').then((m) => m.default), false);

const GLYPH = { reuse: 'recall', paste: 'file', quote: 'reply' } as const;

/**
 * A box's chips over its words (snippets.ts): a reused prompt or a long paste as a pill with its size
 * and first words. A chip opens to be changed; ✕ takes it out. (A quote stands in the text: QuoteCard.tsx.)
 */
export const SnippetChips = memo(function SnippetChips({ snippets, onChange, onWords }: { snippets: Snippet[]; onChange: (edit: (list: Snippet[]) => Snippet[]) => void; /** A long paste pressed: its words in the message instead (a session's box). */ onWords?: (s: Snippet) => void }) {
  const [open, setOpen] = useState<number | null>(null);
  if (!snippets.length) return null;
  const editing = snippets.find((s) => s.id === open);
  const remove = (id: number) => onChange((list) => list.filter((s) => s.id !== id));
  const tile = (s: Snippet, onWords: (s: Snippet) => void) => {
    const lines = s.body.trimEnd().split('\n');
    const size = lines.length > 1 ? `${lines.length} lines` : `${s.body.length} letters`;
    return (
      <div key={s.id} className="snippet tile" data-kind="paste">
        <button type="button" className="snippet-open" aria-label={`Pasted, ${size}: ${preview(s.body)}. Put the words in your message`} title="Put the words in your message" onMouseDown={(e) => e.preventDefault()} onClick={() => onWords(s)}>
          <span className="snippet-lines mono" aria-hidden>{lines.slice(0, 5).map((l) => l.slice(0, 60)).join('\n')}</span>
          <strong>{size}</strong>
        </button>
        <button type="button" className="snippet-remove" aria-label="Remove what you pasted" title="Remove" onClick={() => remove(s.id)}>
          <Icon name="close" size={12} />
        </button>
      </div>
    );
  };
  const chip = (s: Snippet) => {
    // What came from a terminal is a paste with a name ("Last command"): it keeps that, and opens to be changed.
    if (onWords && s.kind === 'paste' && !s.source) return tile(s, onWords);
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
        <SnippetEditor
          onMissing={() => (setOpen(null), showMissing('Couldn’t open it to change'))}
          snippet={editing}
          onSave={(body) => onChange((list) => list.map((s) => (s.id === editing.id ? { ...s, body } : s)))}
          onRemove={() => remove(editing.id)}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
});
