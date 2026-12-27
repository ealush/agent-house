import { useEffect, useRef, type DialogHTMLAttributes, type ReactNode } from 'react';
import { useAhDialog } from './dialog.tsx';

type Props = Omit<DialogHTMLAttributes<HTMLDialogElement>, 'onClose' | 'onCancel'> & {
  onClose: () => void;
  /** Its name, when it has no heading to take it from. */
  label?: string;
  children: ReactNode;
};

/** A modal dialog with all of what dialog.tsx says, open while it's mounted. */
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
