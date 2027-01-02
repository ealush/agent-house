import { createPortal, flushSync } from 'react-dom';
import { forwardRef, memo, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type { HostApi, QueueItem } from './api.ts';
import { offerResume, offerTerminal, showError } from './ask.tsx';
import { removeQueued, takeQueued } from './queueActs.ts';
import { Icon } from './icons.tsx';
import { AfterABeat } from './loadingStates.tsx';
import { removeOutgoing, useOutbox, type Outgoing } from './outbox.ts';
import { pendingQueue, misplaced, uploadWords } from './outboxQueue.ts';
import { uploadSummary } from './uploads.ts';
import { every } from './poll.ts';
import { placeOf } from './requeue.ts';
import { dropAt } from './dropAt.ts';
import { ahLabel, fromLine, fromPeek, fromWhat, isOutsideAgent } from './messageFrom.ts';
import { OutsideName } from './outsideAgent.tsx';
import { ClaimedAvatar } from './claimedAvatar.tsx';
import { heldBy, heldLine } from './queueHeld.ts';
import { calm, DUR, EASE } from './motion.ts';
import { yours } from './stay.ts';
import { bring, cameWith } from './askGuard.ts';
import { useStill } from './still.ts';
import { onlyOnce } from './ModelPicker.tsx';
import { handedOn, QueueLine, QueueRoom, roomStood, UnsentNote, waitStill, type Listed } from './QueueRoom.tsx';
import { onPressOutside } from './closingPress.ts';

/**
 * What waits for a working agent, one line in the message box: the next one's words and how many are behind it, as high
 * for one as for ten. Pressed, all of them open over your words, as whatever opens from the box does (`held`: one at a time).
 * There each has its place's number, which with two or more is its handle: drag it (mouse or touch), or focus it and press
 * ↑/↓, to change what goes next. A message pressed goes back into the box; queued again it goes back where it was. The bolt
 * beside it sends that one now, and by its name says that it stops the turn, while one is on.
 * Above the line, what was typed in and never seen in the conversation (`unsent`), since it waits on you: Send again,
 * edit, or let it go. What you just queued shows here at once, before the server has answered.
 * Enter in an empty composer steers the top one (steerFirst).
 */
export type QueueTrayHandle = {
  /** Steer the first queued message. False when there is none to steer yet. */
  steerFirst: () => boolean;
};

/** `queued`: how many wait, by the session list; `notSent`: how many were typed in and not seen in the conversation. */
/** `before`: the message it came out from in front of, to go back before (none for the last). */
/** `canResume`: the host starts an exited agent again on Resume (its `resumeInPlace`). */
/** `undoes`: the host puts a removed message back (its `undoDelete` 2). */
/** `heldReason`, `heldSince`, `heldOver`: why the queue isn't going in now, since when, and the program that covers its agent (its window's `queueHeld`). */
/** `asks`: a request is open over it, whose answers its coming, growing or going would move. */
/** `works`: a turn is on, which sending one now would stop. */
type Props = { held: { open: boolean; set: (open: boolean) => void }; works: boolean; asks?: boolean; slot?: HTMLElement | null; client: HostApi; uid: string; queued: number; notSent: number; heldReason?: string; heldSince?: number; heldOver?: string; canResume?: boolean; undoes: boolean; /** The machine it runs on. */ on?: string; onChange: () => void; /** Its terminal, for a prompt no card shows (`answer_in_terminal`). */ onShowTerminal?: () => void };

/** Between two rows (styles.css .queue-rows). */
const GAP = 4;

/** Messages that come sooner than this are part of the page's opening: nothing moves for them. */
const OPENING_MS = 300;

/** What's in `list`, in the order of `mine`: those not sent first, as ever, and what's new at the end. */
const inOrderOf = (mine: QueueItem[], list: QueueItem[]): QueueItem[] => {
  const place = (q: QueueItem) => (q.unsent ? -1 : ((i) => (i < 0 ? mine.length : i))(mine.findIndex((m) => m.id === q.id && !m.unsent)));
  return [...list].sort((a, b) => place(a) - place(b));
};

/** Each session's queue as it was when you left it, while this page is open: there at once when you come back. */
const left = new Map<string, QueueItem[]>();

/** Drawn again when its own props change, not with each key typed in the box under it. */
export const QueueTray = memo(forwardRef<QueueTrayHandle, Props>(function QueueTray({ held, works, asks, slot, client, uid, queued: waitingThere, notSent, heldReason, heldSince, heldOver, canResume, undoes, on, onChange, onShowTerminal }, ref) {
  const queued = waitingThere + notSent;
  // Only while it's still as many: another count is another queue.
  const [listed, setItems] = useState<QueueItem[]>(() => {
    const read = handedOn.get(uid)?.items;
    if (read) return read;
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
  const outbox = useOutbox(uid);
  // One that has gone in and has its bubble in the conversation (GuiSurface) is there, and no longer here.
  const items = listed.filter((q) => !q.unsent && !outbox.some((o) => o.id === q.id && o.state !== 'queued'));
  const outboxNow = useRef(outbox);
  outboxNow.current = outbox;
  /** The list as the stand-in read it, until it's read here: till neither has, the session list knows better how many wait. */
  const read = useRef<Listed | null | true>(handedOn.get(uid) ?? null);
  const mine = outbox.filter((o) => o.state === 'queued');
  const waiting = mine.length > 0;
  const live = useRef(true);
  // A drag in progress: which row, where it started, how tall each row is, and the slot it would land in.
  const [drag, setDrag] = useState<{ id: string; from: number; to: number; dy: number; rows: number[]; startY: number } | null>(null);
  const dragging = useRef(false);
  dragging.current = !!drag;

  const revision = useRef(0);
  /** Moves the host hasn't answered: a list read meanwhile may say the order from before. It says who is there; the order stays yours, or the rows would go back under a key or a finger. */
  const moving = useRef(0);
  const listedNow = useRef(listed);
  listedNow.current = listed;
  const waitingNow = useRef(waitingThere);
  waitingNow.current = waitingThere;
  /** Taken out here, by you: gone at once. */
  const takenOut = useRef(new Set<string>());
  const [readFailed, setReadFailed] = useState(false);
  const load = async () => {
    const request = ++revision.current;
    const started = Date.now();
    try {
      let list = await client.queueAndUnsent(uid);
      // Move both copies together. An old poll or a drag cannot retire an optimistic row.
      if (!live.current || revision.current !== request || dragging.current) return;
      if (moving.current) list = inOrderOf(listedNow.current, list);
      // One that has left the queue before the session list says so stays till it does: the conversation has its words from then on.
      const here = list.filter((q) => !q.unsent).length;
      const leaving = listedNow.current.filter((q) => !q.unsent && !takenOut.current.has(q.id) && !list.some((x) => x.id === q.id)).slice(0, Math.max(0, waitingNow.current - here));
      // The list and our own copies are drawn together: React draws what a store says before what a state does, and
      // between the two your words would stand nowhere.
      flushSync(() => {
        read.current = true;
        setReadFailed(false);
        setItems([...leaving, ...list]);
        // The server's list now holds what it confirmed before this fetch began: drop
        // our copies (a message the agent already took went into the transcript).
        removeOutgoing(mine.filter((o) => o.confirmedAt !== undefined && o.confirmedAt <= started).map((o) => o.id));
        // One that's here isn't in the conversation too: its bubble there goes.
        removeOutgoing(misplaced(outboxNow.current, list));
      });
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
      if (!offerTerminal(e, `Couldn't ${what}`, onShowTerminal) && !(canResume && (await offerResume(e, () => client.resume(uid))))) showError(e, `Couldn't ${what}`);
    }
    await load();
    onChange();
  };

  const remove = (q: QueueItem) => (takenOut.current.add(q.id), act(() => removeQueued(client, undoes, uid, q.id, () => (takenOut.current.delete(q.id), load().then(onChange))), 'remove it'));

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
    moving.current++;
    void act(() => client.moveQueued(uid, id, to).finally(() => moving.current--), 'reorder the queue');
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

  const pendingRows = pendingQueue(read.current && read.current !== true ? waitStill(mine, read.current) : mine, listed);
  const count = Math.max(items.length + pendingRows.length, read.current || !pendingRows.length ? 0 : waitingThere);
  // What you've just sent goes in after others: folded, the line says that one for a moment, or its words would stand nowhere.
  const sent = useRef<Outgoing | null>(null);
  if (mine.length) sent.current = mine.at(-1)!;
  const last = sent.current;
  const added = last && count > 1 && (pendingRows.includes(last) || (Date.now() - last.at < ADDED_MS && items.findIndex((q) => q.id === (last.queueId ?? last.id) || q.text === last.text) > 0)) ? last : null;
  useEffect(() => {
    if (!added) return;
    const timer = setTimeout(() => rerender((n) => n + 1), Math.max(0, added.at + ADDED_MS - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [added]);
  // Open over your words, till you press beside it, Escape, or go on writing. With nothing left it's closed for the next one.
  const open = held.open && !slot && count > 0;
  const root = useRef<HTMLDivElement>(null);
  /** One comes, or goes, and the others move: a press on its way to one isn't for the one that slid there. */
  const listOf = useRef<HTMLUListElement>(null);
  useStill(listOf);
  const line = useRef<HTMLButtonElement>(null);
  // Removed, its row takes the keyboard with it. The notice's Undo has it then (ask.tsx), and put back, its row again; else
  // the row in its place, the one before, or the line: not the top of the page.
  const going = useRef<{ id: string; at: number; list: HTMLElement; out?: boolean } | null>(null);
  useLayoutEffect(() => {
    const it = going.current;
    const at = items.findIndex((q) => q.id === it?.id);
    if (!it || at < 0 === !!it.out) return;
    it.out = !it.out;
    if (!it.out) going.current = null;
    // (The notice is still on its way out as its Undo has put the message back.)
    const on = document.activeElement;
    if (on !== document.body && (it.out || !on?.closest('.toast'))) return;
    const left = [...it.list.querySelectorAll<HTMLElement>('[aria-label=Remove]')];
    const next = left[Math.min(it.out ? it.at : at, left.length - 1)] ?? line.current;
    if (!next) return;
    // An Enter pressed twice took one out: it isn't for the one in its place.
    bring(next);
    next.focus({ preventScroll: true });
  }, [items]);
  useEffect(() => {
    if (held.open && (slot || !count)) held.set(false);
  }, [held, slot, count]);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Claimed: what holds the box doesn't also close.
      e.preventDefault();
      if (root.current?.contains(document.activeElement)) line.current?.focus({ preventScroll: true });
      held.set(false);
    };
    // "Message removed" and its Undo are about what's here.
    const unpress = onPressOutside((t) => !!root.current?.contains(t) || !!t.closest('.toast'), () => held.set(false));
    document.addEventListener('keydown', esc);
    return () => {
      unpress();
      document.removeEventListener('keydown', esc);
    };
  }, [open, held]);
  // From its place (QueueRoom) to its own height, where one that may not have arrived is longer or shorter than thought:
  // at once as the page opens, and in one short move when the messages come later than that.
  const room = useRef<HTMLDivElement>(null);
  const kept = useRef(0);
  useLayoutEffect(() => {
    if (room.current) return void (kept.current = room.current.offsetHeight);
    const el = root.current;
    if (!el || slot) return;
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
    if (asks && !slot && height.current === null && !pendingRows.length) height.current = (root.current ?? room.current)?.offsetHeight ?? 0;
  });
  const keeps = height.current;
  if (keeps === 0) return null;
  if (keeps !== null && !listed.length) return <div className="queue-tray" style={{ height: keeps, visibility: 'hidden' }} aria-hidden />;
  if (!listed.length && !pendingRows.length) {
    const retry = readFailed && <button type="button" className="btn" onClick={() => void load()}>Couldn’t load the queue. Retry</button>;
    if (slot) return createPortal(<div className="queue-placeholder" role="status">{!queued ? 'Nothing queued.' : retry || 'Loading queue…'}</div>, slot);
    if (!queued) return null;
    return <QueueRoom ref={room} uid={uid} queued={waitingThere} unsent={notSent} heldReason={heldReason} heldSince={heldSince} heldOver={heldOver}>{retry}</QueueRoom>;
  }
  const next = items.find((q) => !sending.current.has(q.id));
  const first = pendingRows[0];
  const why = heldReason && heldSince !== undefined ? { reason: heldReason, since: heldSince, by: heldOver } : null;
  const other = heldBy(heldReason);
  // Something else than the turn, or a turn that takes long: that. Else how they go in, and what a press does.
  const says = sending.current.size ? 'Sending…' : other || (why && Date.now() / 1000 - why.since >= 60) ? heldLine(why) : `${count > 1 ? 'One after each turn. Press one' : 'After this turn. Press it'} to change it`;
  const steerButton = (q: QueueItem) => (
    <button type="button" className="icon-btn small queue-steer" title={works ? 'Stop the current turn and send this now' : 'Send this now'} aria-label={works ? 'Stop and send this now' : 'Send this now'} onClick={() => steer(q)}>
      <Icon name="bolt" size={15} />
    </button>
  );
  const removeButton = (q: QueueItem) => (
    <button
      type="button"
      className="icon-btn small"
      title="Remove from the queue"
      aria-label="Remove"
      onClick={(e) => {
        if (!e.detail && cameWith(e.currentTarget)) return;
        const list = e.currentTarget.closest('ul')!;
        going.current = { id: q.id, list, at: [...list.children].indexOf(e.currentTarget.closest('li')!) };
        void remove(q);
      }}
    >
      <Icon name="close" size={15} />
    </button>
  );
  const maybes = unsent.map((q) => (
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
        <button type="button" className="icon-btn small" title="Edit: take it back into the box" aria-label="Edit" onClick={() => act(() => takeQueued(client, uid, { ...q, unsent: true }, items[0]?.id, on), 'edit it')}>
          <Icon name="edit" size={15} />
        </button>
        <button type="button" className="icon-btn small" title="Let it go" aria-label="Let it go" onClick={() => act(() => client.clearQueue(uid, q.id), 'let it go')}>
          <Icon name="close" size={15} />
        </button>
      </span>
    </li>
  ));
  const rows = (
    <>
      {items.map((q, i) => (
        <li key={q.id} className={`queue-row ${q.from ? 'theirs' : ''} ${drag?.id === q.id ? 'dragging' : drag ? 'shifting' : ''}`} style={drag ? { transform: `translateY(${offset(i)}px)` } : undefined}>
          {canMove && !q.from ? (
            <button
              type="button"
              className="queue-grip hit"
              data-harmless
              title="Drag to reorder (or ↑/↓)"
              aria-label={`Move “${q.text.slice(0, 40)}”, position ${i + 1} of ${items.length}`}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
                const rows = [...e.currentTarget.closest('ul')!.querySelectorAll('.queue-row:not(.unsent, .pending)')].map((row) => row.getBoundingClientRect().height + GAP);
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
                // Keep the keyboard on the row it is carrying: now, as a frame later it may have gone on to that row's other buttons.
                const grip = e.currentTarget;
                flushSync(() => move(q.id, to));
                grip.focus();
              }}
            >
              <span className="queue-number">{i + 1}</span>
              <Icon name="grip" size={15} />
            </button>
          ) : (
            <span className="queue-grip-slot"><span className="queue-number">{i + 1}</span></span>
          )}
          {q.from ? (
            // Another session's, or the host's: who it's from and its line. It isn't yours to change or move, though yours move past it.
            <span className="queue-body">
              <span className="queue-from">
                {q.from.by ? <><b>{ahLabel(q.from)}</b> {q.from.kind === 'answer' && q.from.question}</> : <>{q.from.claims && (q.from.avatar || q.from.icon) ? <><ClaimedAvatar from={q.from} base={client.base} size={18} /> </> : null}{isOutsideAgent(q.from) ? <><OutsideName from={q.from} base={client.base} /> outside agent</> : <><b>{q.from.claims ? q.from.claims : q.from.title || q.from.session}</b> {q.from.claims ? 'name not verified' : fromWhat(q.from)}</>}</>}
              </span>
              <span className="queue-text" dir="auto" title={q.text}>{fromPeek(q.from, q.text)}</span>
            </span>
          ) : (
            <button type="button" className="queue-take" title="Change it: back into the box" onClick={() => (held.set(false), takenOut.current.add(q.id), act(() => takeQueued(client, uid, q, placeOf(items, q.id), on), 'edit it'))}>
              <span className="sr-only">Change: </span>
              <span className="queue-text" dir="auto">{uploadSummary(q.text)}</span>
            </button>
          )}
          <span className="queue-acts">
            {sending.current.has(q.id) ? <span className="queue-state">Sending…</span> : steerButton(q)}
            {removeButton(q)}
          </span>
        </li>
      ))}
      {pendingRows.map((o, i) => (
        <li key={o.id} className="queue-row pending">
          <span className="queue-grip-slot"><span className="queue-number">{items.length + i + 1}</span></span>
          <span className="queue-body"><span className="queue-text" dir="auto" title={o.text}>{uploadSummary(o.text)}</span></span>
          <span className="queue-acts"><span className="queue-state">{!o.queueId && comes(o)}</span></span>
        </li>
      ))}
    </>
  );
  if (slot) return createPortal(<ul ref={listOf} className="queue-rows" aria-label="Queued messages">{maybes}{rows}</ul>, slot);
  return (
    <div ref={root} className="queue-tray" onKeyDown={onlyOnce} style={keeps === null ? undefined : { height: keeps }} data-behind={Math.min(count - 1, 2)}>
      {maybes.length > 0 && <ul className="queue-maybes" aria-label="May not have arrived">{maybes}</ul>}
      {count > 0 && (
        <button ref={line} type="button" className="queue-fold" aria-expanded={open} onMouseDown={(e) => e.preventDefault()} onClick={() => held.set(!open)}>
          <QueueLine
            open={open}
            added={!!added}
            mine={(added ?? (next ? undefined : first))?.id}
            next={added ? uploadSummary(added.text) : next ? (next.from ? fromLine(next.from) : uploadSummary(next.text)) : first && uploadSummary(first.text)}
            behind={count - 1}
            line={open ? says : sending.current.size ? 'Sending…' : added?.upload !== undefined ? comes(added) : !items.length && first && !first.queueId ? <AfterABeat ms={600}>{comes(first)}</AfterABeat> : other ? heldLine(why) : ''}
          />
        </button>
      )}
      {open && <div className="popover opens up"><ul ref={listOf} className="queue-rows" aria-label="Queued messages">{rows}</ul></div>}
    </div>
  );
}));

/** So long the line says what you've just sent, before it says the next one again. */
const ADDED_MS = 5000;

/** Said of one on its way into the queue. */
const comes = (o: Outgoing) => (o.upload !== undefined ? uploadWords(o).replace(/^Uploading (the attachment|\d+ attachments) · /, 'Uploading ') : 'Queuing…');
