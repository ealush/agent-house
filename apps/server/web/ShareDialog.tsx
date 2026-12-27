import { useEffect, useRef } from 'react';
import { notesBook } from './useNotes.ts';

/**
 * What another app shared, as the manifest's share target hands it over (`/share?title&text&url`,
 * Android and desktop Chrome): one message, each part once (a link often comes inside the text
 * too, and a page's title as its text).
 */
export function sharedText(params: URLSearchParams): string {
  const parts: string[] = [];
  for (const key of ['title', 'text', 'url']) {
    const v = (params.get(key) ?? '').trim();
    if (v && !parts.some((p) => p.includes(v))) parts.push(v);
  }
  return parts.join('\n\n');
}

type Props = { query: string; notes: boolean; onSession: (text: string) => void; /** Kept as this note. */ onNote: (id: string) => void; onClose: () => void };

/** Shared to ah: start a session with it, or keep it as a note (as the app's share extension sends it into a session). */
export function ShareDialog({ query, notes, onSession, onNote, onClose }: Props) {
  const text = sharedText(new URLSearchParams(query));
  const dialog = useRef<HTMLDialogElement>(null);
  // Nothing in it (a file alone, which this target doesn't take): nothing to ask.
  useEffect(() => (text ? dialog.current?.showModal() : onClose()), []);
  return (
    <dialog ref={dialog} className="dialog ask share-in" aria-labelledby="share-in-title" onClose={onClose}>
      <form method="dialog" onSubmit={(e) => e.preventDefault()}>
        <h2 id="share-in-title">Shared to ah</h2>
        <blockquote className="share-in-text">{text}</blockquote>
        <div className="actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          {notes && (
            <button type="button" className="btn" onClick={() => onNote(notesBook().create({ markdown: text }).id)}>
              Note
            </button>
          )}
          <button type="button" className="btn primary" autoFocus onClick={() => onSession(text)}>
            New session
          </button>
        </div>
      </form>
    </dialog>
  );
}
