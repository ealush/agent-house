import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { calm } from '../motion.ts';
import { Drag, project } from '../gesture.ts';

type Detent = 'half' | 'full';

/**
 * The reviewer on a phone: a sheet that rises to half the screen, so the
 * finding or the lines you asked about stay in view above it, and pulls up to
 * the full height to read a long answer. Drag its top (or tap the grabber) to
 * move between the two; drag it down from half, or tap above it, to put it away.
 * It sits over the keyboard's top edge while you type (viewport.ts --vh).
 *
 * A modal dialog, as the app's sheet is: the page under it is inert to a screen reader and to
 * Tab, the question takes focus when it opens, Escape puts it away, and focus goes back to
 * the button that opened it.
 */
export function ReviewerSheet({ onClose, opener, children }: { onClose: () => void; opener?: HTMLElement | null; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const ref = useRef<HTMLElement>(null);
  const [detent, setDetent] = useState<Detent>('half');
  const [leaving, setLeaving] = useState(false);
  const drag = useRef<Drag | null>(null);

  const close = () => {
    if (calm()) return onClose();
    setLeaving(true);
    setTimeout(onClose, 220);
  };

  useLayoutEffect(() => {
    const d = dialog.current;
    if (!d) return;
    const back = opener ?? (document.activeElement as HTMLElement | null);
    if (!d.open) d.showModal();
    // What sized itself while the dialog was still closed (display: none) measured nothing: the question's field again, now it shows.
    for (const t of d.querySelectorAll<HTMLTextAreaElement>('.sidechat-field textarea')) {
      t.style.height = 'auto';
      t.style.height = `${t.scrollHeight}px`;
    }
    // showModal() takes focus to its first control: the question gets it (the close button when there's no model to ask).
    const field = d.querySelector<HTMLTextAreaElement>('.sidechat-field textarea:not(:disabled)');
    (field ?? d.querySelector<HTMLElement>('.reviewer-head button'))?.focus({ preventScroll: true });
    return () => {
      if (back?.isConnected) requestAnimationFrame(() => back.focus({ preventScroll: true }));
    };
  }, []);

  const start = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // From its top only: the conversation under it scrolls.
    const t = e.target as Element;
    if (!t.closest('.rs-grabber, .reviewer-head') || t.closest('.reviewer-head button, .reviewer-head a')) return;
    drag.current = new Drag(e.clientX, e.clientY, e.timeStamp);
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    const el = ref.current;
    if (!d || !el) return;
    d.move(e.clientX, e.clientY, e.timeStamp);
    // Up past full, or a few px either way, isn't a drag yet.
    const dy = detent === 'full' ? Math.max(0, d.dy) : d.dy;
    if (Math.abs(dy) < 6) return;
    el.style.transition = 'none';
    el.style.transform = `translate3d(0, ${dy}px, 0)`;
  };
  const end = (e?: React.PointerEvent) => {
    const d = drag.current;
    const el = ref.current;
    drag.current = null;
    if (!d || !el) return;
    el.style.transition = '';
    el.style.transform = '';
    if (Math.abs(d.dy) < 6) return;
    // Where the finger was taking it, at its speed when it let go: a flick moves it a detent
    // from anywhere, and one flicked back stays.
    const to = project(d.dy, d.velocity(e?.timeStamp).y);
    if (to < -60) setDetent('full');
    else if (to > 80) detent === 'full' ? setDetent('half') : close();
  };

  return (
    <dialog
      ref={dialog}
      className="rs-dialog"
      aria-label="Reviewer"
      onCancel={(e) => {
        // Escape: the sheet slides away rather than vanishing.
        e.preventDefault();
        close();
      }}
    >
      <div className={`rs-scrim ${detent} ${leaving ? 'leaving' : ''}`} aria-hidden onClick={close} />
      <section
        ref={ref}
        className={`reviewer-sheet ${detent} ${leaving ? 'leaving' : ''}`}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
      >
        <button type="button" className="rs-grabber" aria-label={detent === 'half' ? 'Pull the reviewer up' : 'Lower the reviewer'} onClick={() => setDetent(detent === 'half' ? 'full' : 'half')}>
          <span aria-hidden />
        </button>
        {children}
      </section>
    </dialog>
  );
}
