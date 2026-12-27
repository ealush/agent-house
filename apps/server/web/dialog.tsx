import { useEffect, useId, useRef, type DialogHTMLAttributes, type MouseEvent, type PointerEvent, type ReactNode, type RefObject, type SyntheticEvent } from 'react';
import { lettingGo } from './letGo.ts';
import { useSheet } from './sheet.tsx';

// Every modal dialog, one way (A11Y-07, PLT-14, DS-03): a native <dialog> (top layer, focus
// trapped, the page inert) that
// - has a name: its own aria-label or aria-labelledby, else its first heading's;
// - closes on the backdrop only for a press that began and ended there: a text selection
//   dragged out of a field and let go over the backdrop leaves it, and its input, open;
// - goes as it came: Escape, the backdrop and the sheet's × play its exit (a fade on a
//   desktop, down and away on a phone) before `onClose`;
// - on a phone, is a sheet a finger drags down to close (useSheet).
//
//   const ref = useRef<HTMLDialogElement>(null);
//   const { dismiss, props } = useAhDialog(ref, onClose);
//   useEffect(() => ref.current?.showModal(), []);
//   return <dialog ref={ref} className="dialog" {...props}>…<button onClick={dismiss}>Cancel</button></dialog>;
//
// Or the whole of it: <AhDialog label="…" onClose={onClose}>…</AhDialog>.

/** Whether a point is outside the dialog's box: the backdrop, not the dialog's own padding. */
function outside(el: HTMLElement, x: number, y: number) {
  const r = el.getBoundingClientRect();
  return x < r.left || x > r.right || y < r.top || y > r.bottom;
}

/** A dialog's name: what it says of itself, else its first heading (given an id to point at). */
function name(el: HTMLElement, fallbackId: string) {
  if (el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby')) return;
  const heading = el.querySelector<HTMLElement>('h1, h2, h3, legend, .sheet-title');
  if (!heading) return;
  heading.id ||= fallbackId;
  el.setAttribute('aria-labelledby', heading.id);
}

export function useAhDialog<E extends HTMLElement = HTMLDialogElement>(ref: RefObject<E | null>, onClose: () => void, goes = false) {
  const { dismiss, escape, choose } = useSheet(ref, onClose, goes);
  const id = useId();
  const pressed = useRef(false);
  // Named once it's drawn, and again if its heading came later (a dialog that loads first).
  useEffect(() => {
    if (ref.current) name(ref.current, `${id}-title`);
  });
  const props = {
    onPointerDown: (e: PointerEvent<E>) => {
      pressed.current = e.target === e.currentTarget && outside(e.currentTarget, e.clientX, e.clientY);
    },
    onClick: (e: MouseEvent<E>) => {
      const backdrop = pressed.current && e.target === e.currentTarget && outside(e.currentTarget, e.clientX, e.clientY);
      pressed.current = false;
      if (backdrop) dismiss();
    },
    // Escape: the same exit as the rest. Only its own: React carries a dialog opened inside it
    // (a file's preview over a sheet) up to it too, and that one closing leaves this one open.
    onCancel: (e: SyntheticEvent<E>) => {
      if (e.target !== e.currentTarget) return;
      e.preventDefault();
      escape();
    },
    // Closed some other way (a form with method="dialog"): it's gone already. Not one that only let go of the keys.
    onClose: (e: SyntheticEvent<E>) => e.target === e.currentTarget && !lettingGo(e.currentTarget) && onClose(),
  };
  return { dismiss, choose, props };
}

type Props = Omit<DialogHTMLAttributes<HTMLDialogElement>, 'onClose' | 'onCancel'> & {
  onClose: () => void;
  /** Its name, when it has no heading to take it from. */
  label?: string;
  children: ReactNode;
};

/** A modal dialog with all of the above, open while it's mounted. */
export function AhDialog({ onClose, label, className = '', children, ...rest }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const { props } = useAhDialog(ref, onClose);
  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
  }, []);
  return (
    <dialog ref={ref} className={`dialog ${className}`.trim()} aria-label={label} {...rest} {...props}>
      {children}
    </dialog>
  );
}
