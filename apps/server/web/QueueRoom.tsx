import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import type { HostApi, QueueItem } from './api.ts';
import { Icon } from './icons.tsx';
import { heldBy, heldLine } from './queueHeld.ts';
import { spring } from './motion.ts';
import { flights, type Outgoing } from './outbox.ts';
import { uploadSummary } from './uploads.ts';

/** Under a message that was typed in and never seen in the conversation. */
export function UnsentNote() {
  return (
    <span className="queue-unsent">
      This may have arrived. Check the conversation before sending it again.
    </span>
  );
}

/** What waits, in one line of the box: the next one's words and how many are behind it; opened, when they go. `line`: what they wait for, when it's not this turn.
 *  `added`: these are the words you've just sent, which go in after others. `mine`: the message they are, when it's one of
 *  yours on its way: they come here from the box, where you wrote them, as one that goes in at once flies to the conversation. */
export function QueueLine({ next, behind, line, open = false, added = false, mine }: { next: ReactNode; behind: number; line?: ReactNode; open?: boolean; added?: boolean; mine?: string }) {
  const words = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const [el, from] = [words.current, flights.get(mine!)];
    if (!el || !from) return;
    flights.delete(mine!);
    const to = el.getBoundingClientRect();
    if (performance.now() - from.at > 600) return;
    // Across first, then up: past the label, not over it. The first of several lines stood higher than this one does,
    // over what's now the conversation: it only comes across.
    el.animate([{ translate: `${from.left + 10 - to.left}px` }, { translate: '0px' }], spring({ duration: 0.18, bounce: 0 }));
    el.animate([{ transform: `translateY(${Math.max(0, from.top - to.top)}px)` }, { transform: 'none' }], spring({ duration: 0.36, bounce: 0.2 }));
  }, [mine]);
  return (
    <>
      {!open && <span className="queue-label">{added ? 'Queued' : 'Next'}</span>}
      <span className="queue-said">
        {!open && <bdi ref={words} className="queue-words">{next || '\u00a0'}</bdi>}
        {line && <span className="queue-line">{line}</span>}
      </span>
      {!open && behind > 0 && <span className="queue-behind">+{behind}<span className="sr-only"> more</span></span>}
      <Icon name="chevron-down" size={14} />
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
  heldOver?: string;
  /** The words you've just sent, one of the `queued` (`added`: behind others): they stand here until the messages do. */
  sent?: Outgoing;
  added?: boolean;
  /** What stands there when it couldn't be read. */
  children?: ReactNode;
};

/**
 * The queue's place while its messages are read: its line, as high as it will be however many wait, and an empty row
 * for each that may not have arrived. The conversation over it hardly moves when they come, or not at all.
 */
export function QueueRoom({ ref, uid, queued, unsent, heldReason, heldSince, heldOver, sent, added, children }: Props) {
  useLayoutEffect(() => {
    if (stands.uid !== uid) stands = { uid, since: performance.now() };
    // Taken away for the messages, or by another page: the next one stands anew.
    return () => queueMicrotask(() => !document.querySelector('.queue-tray.waiting') && (stands = { uid: '', since: 0 }));
  }, [uid]);
  return (
    <div ref={ref} className="queue-tray waiting" role="status" data-behind={Math.min(queued - 1, 2)}>
      <span className="sr-only">{children ? '' : 'Loading the queue…'}</span>
      {Array.from({ length: unsent }, (_, i) => (
        <div key={i} className="queue-row unsent" aria-hidden="true">
          <span className="queue-grip-slot" />
          <span className="queue-body"><span className="queue-text">&nbsp;</span><UnsentNote /></span>
        </div>
      ))}
      {children ? <div className="queue-fold">{children}</div> : queued > 0 && (
        <div className="queue-fold" aria-hidden="true">
          <QueueLine next={sent && uploadSummary(sent.text)} mine={sent?.id} added={added} behind={queued - 1} line={heldBy(heldReason) ? heldLine({ reason: heldReason!, since: heldSince ?? Infinity, by: heldOver }) : ''} />
        </div>
      )}
    </div>
  );
}

/** A session's queue as the host listed it, asked `at` that time. */
export type Listed = { items: QueueItem[]; at: number };
/** The one a stand-in has read, for the tray that takes its place: it begins with that. */
export const handedOn = new Map<string, Listed>();
const has = (items: QueueItem[], o: Outgoing) => items.some((q) => q.id === (o.queueId ?? o.id));
/** Yours that wait, by that list: one the host had before it was asked and doesn't list has gone in already. */
export const waitStill = (mine: Outgoing[], { items, at }: Listed) => mine.filter((o) => has(items, o) || o.confirmedAt === undefined || o.confirmedAt > at);

/**
 * In the queue's place while its own part is still on its way. It reads the list itself: so what you've just sent counts once,
 * by its id, whichever the page hears of first, the host's answer or the session list, and whatever else comes or goes with it.
 */
export function QueueStandIn({ client, mine, ...room }: Pick<Props, 'uid' | 'queued' | 'unsent' | 'heldReason' | 'heldSince' | 'heldOver'> & { client: HostApi; mine: Outgoing[] }) {
  const { uid, queued, unsent } = room;
  const [list, setList] = useState<Listed | null>(null);
  const known = mine.map((o) => o.queueId).join();
  useEffect(() => {
    let gone = false;
    const at = Date.now();
    client.queueAndUnsent(uid).then((items) => gone || (handedOn.set(uid, { items, at }), setList({ items, at })), () => {});
    return () => void (gone = true);
  }, [client, uid, queued, unsent, known]);
  useEffect(() => () => void handedOn.delete(uid), [uid]);
  const items = list?.items.filter((q) => !q.unsent) ?? [];
  const yours = list ? waitStill(mine, list) : mine;
  const waits = list ? items.length + yours.filter((o) => !has(items, o)).length : Math.max(queued, mine.length);
  const last = yours.at(-1);
  if (!waits && !unsent) return null;
  return <QueueRoom {...room} queued={waits} sent={last} added={!!last && waits > 1 && (!items.length || !has(items.slice(0, 1), last))} />;
}
