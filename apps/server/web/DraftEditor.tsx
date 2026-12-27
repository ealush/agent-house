import { useEffect, useRef } from 'react';
import { AhDialog } from './AhDialog.tsx';
import { Icon } from './icons.tsx';
import { isMac } from './shortcuts.ts';

// A long draft in a larger editor (CMP-07, the app's DraftSheet "Message"): the box's words at full
// height, the same text (each change is the box's), Close, and Send with ⌘↩. Loaded when first opened.
export default function DraftEditor({ text, onChange, canSend, onSend, onClose }: { text: string; onChange: (text: string) => void; canSend: boolean; onSend: () => void; onClose: () => void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  // After showModal, which would take focus back to the dialog: at the end of the words.
  useEffect(() => {
    requestAnimationFrame(() => {
      const el = field.current;
      el?.focus();
      el?.setSelectionRange(el.value.length, el.value.length);
    });
  }, []);
  return (
    <AhDialog className="draft-editor" label="Message" onClose={onClose}>
      <div className="draft-editor-head">
        <button type="button" className="btn ghost small" onClick={onClose}>
          Close
        </button>
        <h2>Message</h2>
        <button type="button" className="btn primary small" disabled={!canSend} title={`Send (${isMac() ? '⌘' : 'Ctrl+'}↵)`} onClick={onSend}>
          <Icon name="up" size={14} /> Send
        </button>
      </div>
      <textarea
        ref={field}
        aria-label="Message"
        value={text}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && canSend) {
            e.preventDefault();
            onSend();
          }
        }}
      />
    </AhDialog>
  );
}
