import type { ReactNode, Ref } from 'react';
import { Icon } from './icons.tsx';
import { heldLine } from './queueHeld.ts';

const FOLDED = 'ah.queueFolded';
/** Whether the tray's rows are folded away, on this device. */
export function queueFolded(): boolean {
  try {
    return localStorage.getItem(FOLDED) === '1';
  } catch {
    return false;
  }
}
export function keepQueueFolded(to: boolean) {
  try {
    localStorage.setItem(FOLDED, to ? '1' : '0');
  } catch {
    /* Private mode: open again next time. */
  }
}

/** The rows shown before "more", and how many it takes for that. */
export const QUEUE_SHOWN = 2;
export const queueTrimmed = (count: number) => count > 3;

/** Under a message that was typed in and never seen in the conversation. */
export function UnsentNote() {
  return (
    <span className="queue-unsent">
      <Icon name="alert" size={12} /> This may have arrived. Check the conversation before sending it again.
    </span>
  );
}

type Props = {
  ref?: Ref<HTMLDivElement>;
  /** Waiting to go in, and typed in but not seen in the conversation: the session list knows how many of each. */
  queued: number;
  unsent: number;
  heldReason?: string;
  heldSince?: number;
  /** What stands there when it couldn't be read. */
  children?: ReactNode;
};

/**
 * The queue's place while its messages are read: its head, which is known already, and as many empty
 * rows as it will have, on a phone each as tall as it can be. The conversation over it stays where it is when they come.
 */
export function QueueRoom({ ref, queued, unsent, heldReason, heldSince, children }: Props) {
  const folded = queueFolded();
  const trimmed = queueTrimmed(queued);
  const line = folded ? '' : heldLine(heldReason && heldSince !== undefined ? { reason: heldReason, since: heldSince } : null);
  const row = (key: string, words: ReactNode, unseen = false) => (
    <div key={key} className={`queue-row ${unseen ? 'unsent' : ''}`}>
      <span className="queue-grip-slot" />
      {words}
      <span className="queue-acts">
        <span className="queue-steer"><Icon name={unseen ? 'send' : 'reply'} size={14} /> <span className="queue-steer-label">{unseen ? 'Send again' : 'Steer'}</span></span>
        <span className="icon-btn small" />
        <span className="icon-btn small" />
      </span>
    </div>
  );
  return (
    <div ref={ref} className={`queue-tray waiting ${folded ? 'folded' : ''}`} role="status">
      <span className="sr-only">{children ? '' : 'Loading the queue…'}</span>
      {queued > 0 && (
        <div className="queue-head" aria-hidden="true">
          <span className="queue-fold">
            <span className="queue-title">{`Up next · ${queued}`}</span>
            {line && <span className="queue-line">{line}</span>}
            <Icon name={folded ? 'chevron-up' : 'chevron-down'} size={13} />
          </span>
          <span className="queue-now"><Icon name="send" size={12} /> Send now</span>
        </div>
      )}
      {Array.from({ length: unsent }, (_, i) => row(`unsent${i}`, <span className="queue-body"><span className="queue-text">&nbsp;</span><UnsentNote /></span>, true))}
      {!folded && Array.from({ length: trimmed ? QUEUE_SHOWN : queued }, (_, i) => row(`queued${i}`, <span className="queue-text">&nbsp;</span>))}
      {!folded && trimmed && <div className="queue-more"><span className="btn ghost small">&nbsp;</span></div>}
      {children && <div className="queue-unread">{children}</div>}
    </div>
  );
}
