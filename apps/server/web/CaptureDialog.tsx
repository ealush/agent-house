import { useEffect, useRef } from 'react';
import { showNotice } from './ask.tsx';
import { useBriefly } from './useBriefly.ts';
import { SheetBar } from './sheet.tsx';
import { useAhDialog } from './dialog.tsx';

export function CaptureDialog({ text, onClose }: { text: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { dismiss, props: dialogProps } = useAhDialog(ref, onClose);
  const pre = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useBriefly<true>(2000);
  useEffect(() => {
    ref.current?.showModal();
    pre.current?.scrollTo(0, pre.current.scrollHeight);
  }, []);
  return (
    <dialog ref={ref} className="dialog capture" {...dialogProps}>
      <SheetBar onClose={dismiss} />
      <div className="capture-head">
        <h2>Scrollback</h2>
        <button
          className="btn small"
          data-room="Copy all"
          onClick={() =>
            navigator.clipboard
              ?.writeText(text.trimEnd())
              .then(() => setCopied(true))
              .catch(() => showNotice('Clipboard needs HTTPS', 'Select the text and copy it yourself.'))
          }
        >
          {copied ? 'Copied' : 'Copy all'}
        </button>
        <button className="btn ghost small desk-close" onClick={dismiss}>
          Close
        </button>
      </div>
      <pre ref={pre}>{text.trimEnd()}</pre>
    </dialog>
  );
}
