import { useLayoutEffect, type ReactNode, type Ref } from 'react';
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

const HEIGHTS = 'ah.queueRows';
type Heights = Array<[uid: string, width: number, rows: number[]]>;
const heights = (): Heights => {
  try {
    return JSON.parse(localStorage.getItem(HEIGHTS) ?? '[]');
  } catch {
    return [];
  }
};
/** How tall each row of a session's queue stood, on this device, for its place the next time. The newest 50. */
export function keepRowHeights(uid: string, rows: number[]) {
  const all = heights();
  const was = all.find(([u]) => u === uid);
  if (was?.[1] === innerWidth && was[2].join() === rows.join()) return;
  try {
    localStorage.setItem(HEIGHTS, JSON.stringify([[uid, innerWidth, rows], ...all.filter(([u]) => u !== uid)].slice(0, 50)));
  } catch {
    /* Private mode: its place is a guess again. */
  }
}

/** Under a message that was typed in and never seen in the conversation. */
export function UnsentNote() {
  return (
    <span className="queue-unsent">
      This may have arrived. Check the conversation before sending it again.
    </span>
  );
}

/** The tray's head: its mark, how many wait with the arrow that folds them, and under that what's said of them. */
export function QueueTitle({ title, line, folded, folds = true }: { title: string; line: string; folded: boolean; folds?: boolean }) {
  return (
    <>
      <span className="queue-mark"><Icon name="up-next" size={18} /></span>
      <span className="queue-said">
        <span className="queue-title">
          <bdi>{title}</bdi>
          {folds && <Icon name="chevron-down" size={12} />}
        </span>
        {(line || folded) && <span className="queue-line">{line || '\u00a0'}</span>}
      </span>
    </>
  );
}

/** Since when the place on the page has stood, and whose it is: also while the tray's own code is on its way. */
let stands = { uid: '', since: 0 };
/** How long a session's queue had its place before its messages came. */
export const roomStood = (uid: string) => (stands.uid === uid ? performance.now() - stands.since : 0);

type Props = {
  ref?: Ref<HTMLDivElement>;
  uid: string;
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
 * rows as it will have, each as tall as it was here last, or of a middling height. The conversation over it
 * hardly moves when they come, or not at all.
 */
export function QueueRoom({ ref, uid, queued, unsent, heldReason, heldSince, children }: Props) {
  useLayoutEffect(() => {
    if (stands.uid !== uid) stands = { uid, since: performance.now() };
    // Taken away for the messages, or by another page: the next one stands anew.
    return () => queueMicrotask(() => !document.querySelector('.queue-tray.waiting') && (stands = { uid: '', since: 0 }));
  }, [uid]);
  const folded = queueFolded();
  const trimmed = queueTrimmed(queued);
  const line = folded ? '' : heldLine(heldReason && heldSince !== undefined ? { reason: heldReason, since: heldSince } : null);
  const count = unsent + (trimmed ? QUEUE_SHOWN : queued);
  const [, width, seen] = heights().find(([u]) => u === uid) ?? [];
  // Of as many rows, on a screen as wide: the queue is most likely the same.
  const known = width === innerWidth && seen?.length === count ? seen : null;
  const row = (at: number, words: ReactNode, unseen = false) => (
    <div key={at} className={`queue-row ${unseen ? 'unsent' : ''}`} style={known ? { height: known[at], minHeight: 0, overflow: 'hidden' } : undefined}>
      <span className="queue-grip-slot"><span className="queue-number" /></span>
      {words}
      <span className="queue-acts">
        <span className="icon-btn small" />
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
            <QueueTitle title={`Up next · ${queued}`} line={line} folded={folded} />
          </span>
          <span className="queue-now"><Icon name="bolt" size={12} /> Send now</span>
        </div>
      )}
      {Array.from({ length: unsent }, (_, i) => row(i, <span className="queue-body"><span className="queue-text">&nbsp;</span><UnsentNote /></span>, true))}
      {!folded && Array.from({ length: count - unsent }, (_, i) => row(unsent + i, <span className="queue-text">&nbsp;</span>))}
      {!folded && trimmed && <div className="queue-more"><span className="queue-all">&nbsp;</span></div>}
      {children && <div className="queue-unread">{children}</div>}
    </div>
  );
}
