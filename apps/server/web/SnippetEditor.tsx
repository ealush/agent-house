import { useEffect, useRef, useState } from 'react';
import { AhDialog } from './AhDialog.tsx';
import { Icon } from './icons.tsx';
import { type Snippet } from './snippets.ts';
import { SNIPPET_TITLE } from './snippetWords.ts';

// A chip opened to change what it sends (the app's SnippetEditorPopover): its words in a field,
// Delete, Done. Emptied, it goes. Loaded when first opened (SnippetChips).
export default function SnippetEditor({ snippet, onSave, onRemove, onClose }: { snippet: Snippet; onSave: (body: string) => void; onRemove: () => void; onClose: () => void }) {
  const [body, setBody] = useState(snippet.body);
  const field = useRef<HTMLTextAreaElement>(null);
  const title = snippet.source ?? SNIPPET_TITLE[snippet.kind];
  // After showModal, which would take focus back to the dialog itself.
  useEffect(() => {
    requestAnimationFrame(() => field.current?.focus());
  }, []);
  const done = () => {
    if (body.trim()) onSave(body);
    else onRemove();
    onClose();
  };
  return (
    <AhDialog className="snippet-editor" label={title} onClose={done}>
      <div className="snippet-editor-head">
        <h2>{title}</h2>
        <span className="muted">{body.length} chars</span>
        <button type="button" className="icon-btn danger" aria-label={`Remove ${title}`} title="Remove" onClick={() => (onRemove(), onClose())}>
          <Icon name="trash" />
        </button>
        <button type="button" className="btn primary small" onClick={done}>
          Done
        </button>
      </div>
      <textarea
        ref={field}
        aria-label={title}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            done();
          }
        }}
      />
    </AhDialog>
  );
}
