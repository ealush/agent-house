import { createPortal } from 'react-dom';
import { forwardRef, memo, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type { HostApi, QueueItem } from './api.ts';
import { offerResume, removeQueued, showError, takeQueued } from './ask.tsx';
import { Icon } from './icons.tsx';
import { removeOutgoing, useOutbox } from './outbox.ts';
import { pendingQueue, misplaced, uploadWords } from './outboxQueue.ts';
import { shortcutTitle } from './shortcuts.tsx';
import { uploadSummary } from './uploads.ts';
import { every } from './poll.ts';
import { dropAt, placeOf } from './requeue.ts';
import { ahLabel, fromPeek, fromWhat } from './messageFrom.ts';
import { heldLine } from './queueHeld.ts';
import { calm, DUR, EASE } from './motion.ts';
import { yours } from './stay.ts';
import { keepQueueFolded, QUEUE_SHOWN, queueFolded, QueueRoom, QueueTitle, queueTrimmed, roomStood, UnsentNote } from './QueueRoom.tsx';
import { keepRowHeights } from './queueHeights.ts';

/**
 * Follow-ups waiting for a working agent, stacked on top of the composer (the way
 * Codex shows its queue). Above them, what was typed in and never seen in the conversation
 * (`unsent`), folded or not, since it waits on you: Send again, edit, or let it go. Send now stops the turn and sends one at once; edit takes it
 * back into the box, and queued again it goes back where it was. What you just queued shows here at once, before the server
 * has answered. Enter in an empty composer steers the top row (steerFirst).
 * Each row has its place's number. With two or more queued that's its handle too: drag it
 * (mouse or touch), or focus it and press ↑/↓, to change what goes next.
 */
export type QueueTrayHandle = {
  /** Steer the first queued message. False when there is none to steer yet. */
  steerFirst: () => boolean;
};

/** `queued`: how many wait, by the session list; `notSent`: how many were typed in and not seen in the conversation. */
/** `before`: the message it came out from in front of, to go back before (none for the last). */
/** `canResume`: the host starts an exited agent again on Resume (its `resumeInPlace`). */
/** `undoes`: the host puts a removed message back (its `undoDelete` 2). */
/** `heldReason`, `heldSince`: why the queue isn't going in now, and since when (its window's `queueHeld`). */
/** `asks`: a request is open over it, whose answers its coming, growing or going would move. */
type Props = { asks?: boolean; slot?: HTMLElement | null; client: HostApi; uid: string; queued: number; notSent: number; heldReason?: string; heldSince?: number; canResume?: boolean; undoes: boolean; onEdit: (text: string, before?: string) => void; onChange: () => void };

/** Messages that come sooner than this are part of the page's opening: nothing moves for them. */
const OPENING_MS = 300;

/** Each session's queue as it was when you left it, while this page is open: there at once when you come back. */
const left = new Map<string, QueueItem[]>();

/** Drawn again when its own props change, not with each key typed in the box under it. */
export const QueueTray = memo(forwardRef<QueueTrayHandle, Props>(function QueueTray({ asks, slot, client, uid, queued: waitingThere, notSent, heldReason, heldSince, canResume, undoes, onEdit, onChange }, ref) {
  const queued = waitingThere + notSent;
  // Only while it's still as many: another count is another queue.
  const [listed, setItems] = useState<QueueItem[]>(() => {
    const was = left.get(uid) ?? [];
    return was.filter((q) => !q.unsent).length === waitingThere && was.filter((q) => q.unsent).length === notSent ? was : [];
  });
  useEffect(() => {
    if (listed.length) left.set(uid, listed);
    else left.delete(uid);
  }, [uid, listed]);
  // Not sent ones come first in the list; only the queued ones move, by their own places.
  const unsent = listed.filter((q) => q.unsent);
  // In the order they go in (server/queue.ts): yours, and what ah typed for another session or
  // the host (`from`), which keeps its place but is never yours to edit or move.
  const items = listed.filter((q) => !q.unsent);
  const outbox = useOutbox(uid);
  const outboxNow = useRef(outbox);
  outboxNow.current = outbox;
  const mine = outbox.filter((o) => o.state === 'queued');
  const waiting = mine.length > 0;
  const live = useRef(true);
  // A drag in progress: which row, where it started, how tall each row is, and the slot it would land in.
  const [drag, setDrag] = useState<{ id: string; from: number; to: number; dy: number; rows: number[]; startY: number } | null>(null);
  const dragging = useRef(false);
  dragging.current = !!drag;

  const revision = useRef(0);
  const [readFailed, setReadFailed] = useState(false);
  const load = async () => {
    const request = ++revision.current;
    const started = Date.now();
    try {
      const list = await client.queueAndUnsent(uid);
      // Move both copies together. An old poll or a drag cannot retire an optimistic row.
      if (!live.current || revision.current !== request || dragging.current) return;
      setReadFailed(false);
      setItems(list);
      // The server's list now holds what it confirmed before this fetch began: drop
      // our copies (a message the agent already took went into the transcript).
      removeOutgoing(mine.filter((o) => o.confirmedAt !== undefined && o.confirmedAt <= started).map((o) => o.id));
      // One that's here isn't in the conversation too: its bubble there goes.
      removeOutgoing(misplaced(outboxNow.current, list));
    } catch {
      if (live.current && revision.current === request) setReadFailed(true);
    }
  };

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  // Rows on screen keep the poll going: the session list's count can lag a moment
  // behind the server, and the tray must not blink empty while it catches up.
  const showing = listed.length > 0;
  useEffect(() => {
    if (!queued && !waiting && !showing) return;
    void load();
    return every(3000, load);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, uid, queued, waiting, showing, mine.some((o) => o.confirmedAt)]);

  const act = async (fn: () => Promise<unknown>, what: string) => {
    try {
      await fn();
    } catch (e) {
      if (!(canResume && (await offerResume(e, () => client.resume(uid))))) showError(e, `Couldn't ${what}`);
    }
    await load();
    onChange();
  };

  const remove = (q: QueueItem) => act(() => removeQueued(client, undoes, uid, q.id, () => load().then(onChange)), 'remove it');

  // Messages on their way out. A steer can take seconds (the server stops the turn
  // and waits for it to settle) while the list still shows them, so a second Enter
  // must go to the next row, not resend one the server already took. A ref, so two
  // presses before a render still see each other.
  const sending = useRef(new Set<string>());
  const [, rerender] = useState(0);
  const steer = async (q: QueueItem) => {
    if (sending.current.has(q.id)) return;
    sending.current.add(q.id);
    rerender((n) => n + 1);
    await act(() => client.sendNow(uid, q.id), 'send it now');
    sending.current.delete(q.id);
    rerender((n) => n + 1);
  };
  useImperativeHandle(ref, () => ({
    steerFirst: () => {
      const next = items.find((q) => !sending.current.has(q.id));
      if (!next) return false;
      void steer(next);
      return true;
    },
  }));

  // Reorder: shown at once, then the server's order (a message sent meanwhile is just gone).
  const move = (id: string, to: number) => {
    const from = items.findIndex((q) => q.id === id);
    if (from < 0 || to === from) return;
    const next = [...items];
    next.splice(to, 0, ...next.splice(from, 1));
    setItems(next);
    void act(() => client.moveQueued(uid, id, to), 'reorder the queue');
  };
  const own = items.filter((q) => !q.from).length;
  const canMove = own > 1;
  // While dragging, rows keep their place in the page (moving the node would drop
  // the pointer capture); the dragged one follows the pointer, the ones it passes
  // slide over by its height.
  const offset = (i: number) => {
    if (!drag) return 0;
    if (i === drag.from) return drag.dy;
    if (drag.from < drag.to && i > drag.from && i <= drag.to) return -drag.rows[drag.from];
    if (drag.to < drag.from && i >= drag.to && i < drag.from) return drag.rows[drag.from];
    return 0;
  };

  const pendingRows = pendingQueue(mine, listed);
  // The app's tray: a line that says what's next and folds the rows away (kept for every session),
  // Send Now for the next one, and past three only the first two until you ask for the rest.
  const [collapsed, setFolded] = useState(queueFolded);
  const fold = (to: boolean) => {
    setFolded(to);
    keepQueueFolded(to);
  };
  const [all, setAll] = useState(false);
  // The panel expands the same live tray, preserving its polls, pending sends and actions.
  const folded = !slot && collapsed;
  // From its place (QueueRoom), as tall as this device last saw its rows, to its own height: at once as the page
  // opens, and in one short move when the messages come later than that.
  const room = useRef<HTMLDivElement>(null);
  const place = useRef<HTMLUListElement>(null);
  const kept = useRef(0);
  useLayoutEffect(() => {
    if (room.current) return void (kept.current = room.current.offsetHeight);
    const el = place.current;
    if (!el || slot) return;
    if (!folded && !all && !drag && !pendingRows.length) keepRowHeights(uid, [...el.querySelectorAll<HTMLElement>('.queue-row')].map((row) => Math.round(row.getBoundingClientRect().height * 100) / 100));
    const by = kept.current && kept.current - el.offsetHeight;
    kept.current = 0;
    if (!by || calm() || roomStood(uid) < OPENING_MS) return;
    const over = parseFloat(getComputedStyle(el).marginTop);
    el.animate([{ marginTop: `${over + by}px` }, { marginTop: `${over}px` }], { duration: DUR.move, easing: EASE });
  });
  // While a request is open it keeps the height it had when that came, and none stays none, until you do
  // something here yourself: what's queued or gone meanwhile shows in that room, or once you've answered.
  const height = useRef<number | null>(null);
  if (!asks || slot || pendingRows.length || (height.current !== null && yours())) height.current = null;
  useLayoutEffect(() => {
    if (asks && !slot && height.current === null && !pendingRows.length) height.current = (place.current ?? room.current)?.offsetHeight ?? 0;
  });
  const keeps = height.current;
  if (keeps === 0) return null;
  if (keeps !== null && !listed.length) return <div className="queue-tray" style={{ height: keeps, visibility: 'hidden' }} aria-hidden />;
  if (!listed.length && !pendingRows.length) {
    const retry = readFailed && <button type="button" className="btn" onClick={() => void load()}>Couldn’t load the queue. Retry</button>;
    if (slot) return createPortal(<div className="queue-placeholder" role="status">{!queued ? 'Nothing queued.' : retry || 'Loading queue…'}</div>, slot);
    if (!queued) return null;
    return <QueueRoom ref={room} uid={uid} queued={waitingThere} unsent={notSent} heldReason={heldReason} heldSince={heldSince}>{retry}</QueueRoom>;
  }
  const count = items.length + pendingRows.length;
  const next = items.find((q) => !sending.current.has(q.id));
  const trimmed = !slot && !all && queueTrimmed(items.length);
  const shown = trimmed ? items.slice(0, QUEUE_SHOWN) : items;
  const title = count ? `Up next · ${count}` : '';
  const line = folded ? (next ? (next.from ? fromPeek(next.from, next.text) : uploadSummary(next.text)) : '') : sending.current.size ? 'Sending…' : heldLine(heldReason && heldSince !== undefined ? { reason: heldReason, since: heldSince } : null);
  const tray = (
    <ul ref={place} style={keeps === null ? undefined : { height: keeps }} className={`queue-tray ${folded ? 'folded' : ''}`} aria-label="Queued messages">
      {title && (
        // The tray's head, not one of its messages: its buttons are what a screen reader meets.
        <li className="queue-head" role="none">
          <button type="button" className="queue-fold" aria-expanded={!folded} disabled={!!slot} onClick={() => fold(!folded)}>
            <QueueTitle title={title} line={line} folded={folded} folds={!slot} />
          </button>
          {next ? (
            <button type="button" className="queue-now" title={shortcutTitle('Stop the current turn and send the next one now', 'send-now')} onClick={() => void steer(next)}>
              <Icon name="bolt" size={12} /> Send now
            </button>
          ) : !items.length && pendingRows.length > 0 && (
            <span className="queue-now queue-room" aria-hidden="true"><Icon name="bolt" size={12} /> Send now</span>
          )}
        </li>
      )}
      {unsent.map((q) => (
        <li key={q.id} className="queue-row unsent">
          <span className="queue-grip-slot"><Icon name="alert" size={18} /></span>
          <span className="queue-body">
            <span className="queue-text" dir="auto" title={q.text}>{uploadSummary(q.text)}</span>
            <UnsentNote />
          </span>
          <span className="queue-acts">
            {sending.current.has(q.id) ? (
              <span className="queue-state">Sending…</span>
            ) : (
              <button type="button" className="icon-btn small queue-steer" title="Send again, unless its own turn is in the conversation by now" aria-label="Send again" onClick={() => steer(q)}>
                <Icon name="send" size={15} />
              </button>
            )}
            <button
              type="button"
              className="icon-btn small"
              title="Edit: take it back into the box"
              aria-label="Edit"
              onClick={() =>
                act(async () => {
                  await client.clearQueue(uid, q.id);
                  onEdit(q.text, items[0]?.id);
                }, 'edit it')
              }
            >
              <Icon name="edit" size={15} />
            </button>
            <button type="button" className="icon-btn small" title="Let it go" aria-label="Let it go" onClick={() => act(() => client.clearQueue(uid, q.id), 'let it go')}>
              <Icon name="close" size={15} />
            </button>
          </span>
        </li>
      ))}
      {!folded && <>
      {shown.map((q, i) => q.from ? (
        // Another session's, or the host's: who it's from and its line. Steer or remove it; it
        // isn't yours to edit or move, though yours move past it.
        <li key={q.id} className={`queue-row theirs ${drag ? 'shifting' : ''}`} style={drag ? { transform: `translateY(${offset(i)}px)` } : undefined}>
          <span className="queue-grip-slot"><span className="queue-number">{i + 1}</span></span>
          <span className="queue-body">
            <span className="queue-from">
              {q.from.by ? <><b>{ahLabel(q.from)}</b> {q.from.kind === 'answer' && q.from.question}</> : <><b>{q.from.title || q.from.session}</b> {fromWhat(q.from)}</>}
            </span>
            <span className="queue-text" dir="auto" title={q.text}>{fromPeek(q.from, q.text)}</span>
          </span>
          <span className="queue-acts">
            {sending.current.has(q.id) ? (
              <span className="queue-state">Sending…</span>
            ) : (
              <button type="button" className="icon-btn small queue-steer" title="Stop the current turn and send this now" aria-label="Send this now" onClick={() => steer(q)}>
                <Icon name="bolt" size={15} />
              </button>
            )}
            <button type="button" className="icon-btn small" title="Remove from the queue" aria-label="Remove" onClick={() => remove(q)}>
              <Icon name="close" size={15} />
            </button>
          </span>
        </li>
      ) : (
        <li
          key={q.id}
          className={`queue-row ${drag?.id === q.id ? 'dragging' : drag ? 'shifting' : ''}`}
          style={drag ? { transform: `translateY(${offset(i)}px)` } : undefined}
        >
          {canMove ? (
            <button
              type="button"
              className="queue-grip hit"
              title="Drag to reorder (or ↑/↓)"
              aria-label={`Move “${q.text.slice(0, 40)}”, position ${i + 1} of ${items.length}`}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
                const rows = [...e.currentTarget.closest('ul')!.querySelectorAll('.queue-row:not(.unsent, .pending)')].map((row) => row.getBoundingClientRect().height);
                setDrag({ id: q.id, from: i, to: i, dy: 0, rows, startY: e.clientY });
              }}
              onPointerMove={(e) => {
                if (!drag || drag.id !== q.id) return;
                const dy = e.clientY - drag.startY;
                setDrag({ ...drag, dy, to: dropAt(drag.rows, drag.from, dy) });
              }}
              onPointerUp={() => {
                if (!drag) return;
                setDrag(null);
                move(drag.id, drag.to);
              }}
              onPointerCancel={() => setDrag(null)}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
                e.preventDefault();
                e.stopPropagation();
                const to = Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowUp' ? -1 : 1)));
                move(q.id, to);
                // Keep the keyboard on the row it is carrying.
                const list = e.currentTarget.closest('ul');
                requestAnimationFrame(() => list?.querySelectorAll<HTMLElement>('.queue-grip')[to]?.focus());
              }}
            >
              <span className="queue-number">{i + 1}</span>
              <Icon name="grip" size={15} />
            </button>
          ) : (
            <span className="queue-grip-slot"><span className="queue-number">{i + 1}</span></span>
          )}
          <span className="queue-text" dir="auto" title={q.text}>{uploadSummary(q.text)}</span>
          <span className="queue-acts">
            {sending.current.has(q.id) ? (
              <span className="queue-state">Sending…</span>
            ) : (
              <button type="button" className="icon-btn small queue-steer" title={i ? 'Stop the current turn and send this now' : shortcutTitle('Stop the current turn and send this now', 'send-now')} aria-label="Send this now" onClick={() => steer(q)}>
                <Icon name="bolt" size={15} />
              </button>
            )}
            <button
              type="button"
              className="icon-btn small"
              title="Edit: take it out of the queue and back into the box"
              aria-label="Edit"
              onClick={() =>
                act(async () => {
                  const before = placeOf(items, q.id);
                  if (await takeQueued(client, uid, q.id)) onEdit(q.text, before);
                }, 'edit it')
              }
            >
              <Icon name="edit" size={15} />
            </button>
            <button type="button" className="icon-btn small" title="Remove from the queue" aria-label="Remove" onClick={() => remove(q)}>
              <Icon name="close" size={15} />
            </button>
          </span>
        </li>
      ))}
      {trimmed ? (
        <li className="queue-more" role="none">
          <button type="button" className="queue-all" aria-expanded={false} onClick={() => setAll(true)}>
            <Icon name="chevron-down" size={12} /> {items.length - QUEUE_SHOWN} more
          </button>
        </li>
      ) : (
        !slot && all &&
        items.length > 3 && (
          <li className="queue-more" role="none">
            <button type="button" className="queue-all" aria-expanded onClick={() => setAll(false)}>
              <Icon name="chevron-down" size={12} /> Show less
            </button>
          </li>
        )
      )}
      {pendingRows.map((o, i) => (
        <li key={o.id} className="queue-row pending">
          <span className="queue-grip-slot"><span className="queue-number">{items.length + i + 1}</span></span>
          <span className="queue-text" dir="auto" title={o.text}>{uploadSummary(o.text)}</span>
          {/* In the room its buttons will take: the tray grows once, not again as the host answers. */}
          <span className="queue-acts coming">
            <span className="queue-state">{o.upload !== undefined ? uploadWords(o).replace(/^Uploading (the attachment|\d+ attachments) · /, 'Uploading ') : 'Queuing…'}</span>
            <span className="queue-acts queue-room" aria-hidden="true">
              <span className="icon-btn small" />
              <span className="icon-btn small" />
              <span className="icon-btn small" />
            </span>
          </span>
        </li>
      ))}
      </>}
    </ul>
  );
  return slot ? createPortal(tray, slot) : tray;
}));
