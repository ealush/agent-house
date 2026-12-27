import { Suspense, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons.tsx';
import { firstStrong } from './bidi.ts';
import { lazyRetry } from './hostReach.ts';
import { preview, quoted, SNIPPET_TITLE } from './snippetWords.ts';

const SnippetEditor = lazyRetry(() => import('./SnippetEditor.tsx'));

/** A quote's card, over the lines it takes in the box (MentionLayer.tsx): a bar and its first lines. Pressed, it opens to be changed; ✕ takes it out (`onChange` with nothing). */
export function QuoteCard({ body, lines, marked, onChange }: { body: string; lines: number; marked: boolean; onChange: (body: string) => void }) {
  const [open, setOpen] = useState(false);
  const said = quoted(body);
  return (
    // In Hebrew or Arabic it's a card of its direction: its bar and its words on the right (bidi.ts).
    <span className="snippet quote" data-kind="quote" data-marked={marked ? '' : undefined} dir={firstStrong(said) ?? undefined} onMouseDown={(e) => e.preventDefault()}>
      <button type="button" className="snippet-open" aria-label={`${SNIPPET_TITLE.quote}, ${body.length} characters, ${preview(body)}`} title="Open to change it" onClick={() => setOpen(true)}>
        <span className="snippet-quoted" style={{ WebkitLineClamp: lines }}>{said}</span>
      </button>
      <button type="button" className="snippet-remove" aria-label={`Remove ${SNIPPET_TITLE.quote}`} title="Remove" onClick={() => onChange('')}>
        <Icon name="close" size={12} />
      </button>
      {/* On the page itself: in the box's layer its letters would be the layer's, unseen. */}
      {open && createPortal(
        // Not the card's own press: its mouse down would keep the keyboard from the field.
        <div onMouseDown={(e) => e.stopPropagation()}>
          <Suspense fallback={null}>
            <SnippetEditor snippet={{ id: 0, kind: 'quote', body }} onSave={(next) => next.trim() !== body && onChange(next)} onRemove={() => onChange('')} onClose={() => setOpen(false)} />
          </Suspense>
        </div>,
        document.body,
      )}
    </span>
  );
}
