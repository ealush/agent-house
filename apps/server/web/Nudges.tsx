import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { kit, nudges, type Nudge } from './attention.ts';
export { attend, observe, showing } from './attention.ts';
export { notifyFromPage } from './pageNotice.ts';
import { keepPlaced, outward, place } from './corner.ts';
import { Icon } from './icons.tsx';

// Nudges, as the app's (Overlays.swift NudgeStack): a card for a session you aren't looking at
// that just started needing you or finished, with Open and ×. Two or three take one card's room:
// the one in front whole (attention.ts says which), the others' edges past it, and what's there in
// words, those past the third counted with them. The mouse on it, the keyboard in it or a tap fans them out: the front one stays where it is,
// the others slide away from the window's edge, each with its own Open and ×, and a line for the
// rest leads to the Inbox. Put away folded, all go: they're in the Inbox still. Said aloud already (attention.ts), so the cards themselves stay
// quiet. The page's own parts come in attention.ts's `kit`, for the reason given there.

/** Finished nudges go together, this long after the last one came; one that needs you stays until it doesn't. */
const FINISHED_MS = 4000;
/** A mouse only passing over it opens nothing; one that slips off comes back to it open. */
const OVER_MS = 80;
const OFF_MS = 300;
/** Another card in a place takes no press on Open for this long: it was meant for the one before (askGuard.ts's SETTLE_MS). */
const SETTLE_MS = 400;
/** One card to the next, fanned out, and the window's edge. */
const GAP = 8;
const EDGE = 16;
/** Moved by less, a finger's press is a tap. */
const TAP_PX = 8;

const OF_A_TAP = ['pointerup', 'touchstart', 'touchend', 'mousedown', 'mouseup', 'click'] as const;
/** This finger's tap is for no one: what it lands on hears nothing of it, and the keyboard stays where it is. Until the next one comes down. */
function noTap(down: PointerEvent) {
  const none = (e: Event) => {
    // A key's click, or a screen reader's.
    if (e.type === 'click' && (e as MouseEvent).detail === 0) return;
    e.stopImmediatePropagation();
    if (e.cancelable && !e.type.startsWith('touch')) e.preventDefault();
  };
  const next = (e: PointerEvent) => {
    if (e === down || !e.isPrimary) return;
    for (const t of OF_A_TAP) window.removeEventListener(t, none, true);
    window.removeEventListener('pointerdown', next, true);
  };
  for (const t of OF_A_TAP) window.addEventListener(t, none, { capture: true, passive: false });
  window.addEventListener('pointerdown', next, true);
  down.stopImmediatePropagation();
}

/** `down`: when the finger or the mouse came down; a key does it now. */
type Put = (of: readonly Nudge[], byKey: boolean, down?: number) => void;

/** What's in the stack, in words: "1 needs you", "2 finished". */
function counts(all: readonly Nudge[]) {
  const needs = all.filter((n) => n.kind === 'needs').length;
  const done = all.length - needs;
  return [
    { kind: 'needs' as const, n: needs, text: needs === 1 ? '1 needs you' : `${needs} need you` },
    { kind: 'finished' as const, n: done, text: `${done} finished` },
  ].filter((c) => c.n);
}

export const Nudges = memo(function Nudges() {
  const all = useSyncExternalStore(nudges.subscribe, nudges.get);
  const rest = nudges.rest();
  const stack = useRef<HTMLElement | null>(null);
  const cards = useRef<HTMLDivElement | null>(null);
  const [fan, setFan] = useState(false);
  /** A mouse, the keyboard or a finger is on it: nothing goes by itself. */
  const [on, setOn] = useState(false);
  const mouse = useRef(false);
  const many = all.length > 1;
  const open = fan && many;

  const some = all.length > 0;
  // In the top layer, so a card shows over an open sheet as the app's overlay window does; below
  // a session's header, never over its buttons (as toasts sit, toast.tsx). Shown anew only when
  // something has come over it: that takes the keyboard out of it, and its movement with it.
  const every = [...all, ...rest];
  const newest = every.reduce((id, n) => Math.max(id, n.id), 0);
  useLayoutEffect(() => {
    const el = stack.current;
    if (!el || !some) return;
    try {
      if (!el.matches(':popover-open')) el.showPopover?.();
      place(el);
      const r = el.getBoundingClientRect();
      if (el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))) return;
      el.hidePopover?.();
      el.showPopover?.();
    } catch {}
  }, [some, newest]);
  useEffect(() => (some ? keepPlaced(() => stack.current) : undefined), [some]);

  // How tall a card is (they're alike), for the stack's own height and where each one goes; and the room there is.
  const fit = useCallback(() => {
    const el = stack.current;
    const box = cards.current;
    const first = box?.firstElementChild as HTMLElement | null | undefined;
    if (!el || !box || !first) return;
    const h = first.offsetHeight;
    box.style.setProperty('--card', `${h}px`);
    const r = el.getBoundingClientRect();
    const room = (el.hasAttribute('data-corner') ? r.bottom : window.innerHeight - r.top) - EDGE;
    const line = box.querySelector<HTMLElement>('.nudge-more')?.offsetHeight ?? 0;
    box.style.setProperty('--line', `${line && line + GAP}px`);
    const tall = open && all.length * (h + GAP) - GAP + (line && line + GAP) > room;
    el.toggleAttribute('data-scroll', tall);
    el.style.maxHeight = tall ? `${Math.round(room)}px` : '';
  }, [open, all.length, rest.length]);
  useLayoutEffect(() => {
    fit();
    // Folded out past the room there is: the front one is what you see first.
    const el = stack.current;
    if (el?.hasAttribute('data-scroll') && el.hasAttribute('data-corner')) el.scrollTop = el.scrollHeight;
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [fit]);

  // One buzz for each that comes.
  const felt = useRef(0);
  useEffect(() => {
    if (newest <= felt.current) return;
    felt.current = newest;
    kit.haptic(every.find((n) => n.id === newest)!.kind === 'needs' ? 'warning' : 'success');
  }, [all, newest]);

  // Fanned out, each stays where it is (attention.ts `hold`).
  useLayoutEffect(() => nudges.hold(open), [open]);
  useEffect(() => {
    if (many) return;
    setFan(false);
    if (some) return;
    setOn(false);
    // It went from under the mouse: no leave comes of that.
    mouse.current = false;
  }, [many, some]);

  const finished = every.filter((n) => n.kind === 'finished').map((n) => n.id).join(' ');
  useEffect(() => {
    if (!finished || on || open) return;
    const t = window.setTimeout(() => nudges.dismiss(finished.split(' ').map(Number)), FINISHED_MS);
    return () => window.clearTimeout(t);
  }, [finished, on, open]);

  const later = useRef(0);
  const soon = (fn: () => void, ms: number) => {
    window.clearTimeout(later.current);
    later.current = window.setTimeout(fn, ms);
  };
  useEffect(() => () => window.clearTimeout(later.current), []);
  const keys = () => !!stack.current?.querySelector(':focus-visible');
  const leave = () => soon(() => {
    if (mouse.current || keys()) return;
    setOn(false);
    setFan(false);
  }, OFF_MS);

  // Before it's painted: a pointer's timer fans them out, and an Escape an effect missed would reach what's under them.
  useLayoutEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (stack.current?.contains(e.target as Node)) return;
      // A finger's only folds them: under them may be a request, and this isn't its answer. (A mouse has left them before it presses.)
      if (e.pointerType !== 'mouse') noTap(e);
      setOn(false);
      setFan(false);
    };
    // The one on top goes first: this key is for nothing under it.
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setFan(false);
    };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', esc, true);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', esc, true);
    };
  }, [open]);

  // Since when each has had its place: a press on Open is for the card that was there to be read.
  const since = useRef(new Map<string, { at: number; from: number }>());
  useLayoutEffect(() => {
    const was = since.current;
    since.current = new Map(all.map((n, at) => [n.key, was.get(n.key)?.at === at ? was.get(n.key)! : { at, from: performance.now() }]));
  }, [all]);
  const stood = useCallback((n: Nudge) => performance.now() - (since.current.get(n.key)?.from ?? Infinity) >= SETTLE_MS, []);

  // Since when each has been there at all: one that lands as you put the stack away isn't what you put away.
  const came = useRef(new Map<number, number>());
  useLayoutEffect(() => {
    const was = came.current;
    came.current = new Map([...all, ...nudges.rest()].map((n) => [n.id, was.get(n.id) ?? performance.now()]));
  }, [all]);
  const put = useCallback<Put>((of, byKey, down = performance.now()) => {
    const el = stack.current;
    const ids = of.map((n) => n.id).filter((id) => of.length === 1 || down - (came.current.get(id) ?? Infinity) >= SETTLE_MS);
    const next = byKey ? [...(el?.querySelectorAll<HTMLElement>('.nudge-x') ?? [])].find((x) => x !== document.activeElement && !x.closest('[inert]')) : undefined;
    nudges.dismiss(ids);
    next?.focus();
    // Folded, the whole stack was swiped: one that came meanwhile is in its place.
    if (el) el.style.transform = el.style.opacity = '';
  }, []);

  if (!some) return null;
  const what = many ? counts(every) : null;
  return (
    <section
      ref={stack}
      popover="manual"
      className="nudge-stack"
      aria-label="Sessions that need you or finished"
      data-fan={open || undefined}
      onPointerEnter={(e) => {
        if (e.pointerType !== 'mouse') return;
        mouse.current = true;
        setOn(true);
        soon(() => setFan(true), OVER_MS);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType !== 'mouse') return;
        mouse.current = false;
        leave();
      }}
      onFocus={(e) => {
        if (!e.target.matches(':focus-visible')) return;
        window.clearTimeout(later.current);
        setOn(true);
        if (!stack.current?.contains(e.relatedTarget)) setFan(true);
      }}
      onBlur={leave}
    >
      <div ref={cards} className="nudge-cards" role={open ? 'list' : undefined} style={{ '--n': all.length } as React.CSSProperties}>
        {all.map((n, i) => (
          <NudgeCard key={n.key} n={n} i={i} what={i === 0 && !open ? what : null} all={open || !many ? null : every} behind={many && !open && i > 0} listed={open} stood={stood} put={put} fan={setFan} held={setOn} />
        ))}
        {rest.length > 0 && (
          <div className="nudge-more" role={open ? 'listitem' : undefined} inert={!open}>
            <kit.Pressable haptic="tap" onClick={() => nudges.inbox()}>{`${rest.length} more in the Inbox`}</kit.Pressable>
          </div>
        )}
      </div>
    </section>
  );
});

type CardProps = {
  n: Nudge;
  i: number;
  /** In front of the others, folded: what's in the stack. */
  what: ReturnType<typeof counts> | null;
  /** Folded: they go together. */
  all: readonly Nudge[] | null;
  behind: boolean;
  listed: boolean;
  stood: (n: Nudge) => boolean;
  put: Put;
  fan: (open: boolean) => void;
  held: (on: boolean) => void;
};

function NudgeCard({ n, i, what, all, behind, listed, stood, put, fan, held }: CardProps) {
  const { AgentLogo, Pressable, gesture } = kit;
  const { Drag, project, settle } = gesture;
  const el = useRef<HTMLDivElement>(null);
  const these = all ?? [n];

  // Swiped away: sideways or off its own edge, from anywhere on it but its buttons (toast.tsx's physics). Folded, the whole stack.
  const drag = useRef<{ d: InstanceType<typeof Drag>; node: HTMLElement; of: readonly Nudge[]; down: number } | null>(null);
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as Element).closest('.nudge-open, .nudge-x')) return;
    drag.current = { d: new Drag(e.clientX, e.clientY, e.timeStamp), node: all ? el.current!.closest<HTMLElement>('.nudge-stack')! : el.current!, of: these, down: performance.now() };
    if (e.pointerType !== 'mouse') held(true);
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const { d, node } = drag.current;
    d.move(e.clientX, e.clientY, e.timeStamp);
    const out = outward(el.current!, d.dy);
    node.style.transform = `translate3d(${d.dx}px, ${out}px, 0)`;
    node.style.opacity = String(1 - Math.min(0.8, Math.max(Math.abs(d.dx) / 240, Math.abs(out) / 80)));
  };
  const onUp = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const { d, node, of, down } = drag.current;
    drag.current = null;
    if (e.pointerType !== 'mouse') held(false);
    // The browser took the finger, to scroll with it.
    const taken = e.type === 'pointercancel';
    if (!taken && e.pointerType !== 'mouse' && all && Math.hypot(d.dx, d.dy) < TAP_PX) fan(true);
    const v = d.velocity(e.timeStamp);
    const sideways = Math.abs(project(d.dx, v.x)) > node.offsetWidth * 0.4;
    const off = Math.abs(project(outward(node, d.dy), outward(node, v.y))) > 40;
    if (!taken && (sideways || off)) {
      const to = sideways ? `translate3d(${Math.sign(project(d.dx, v.x)) * node.offsetWidth * 1.2}px, 0, 0)` : `translate3d(0, ${outward(node, 1) ? 120 : -120}%, 0)`;
      const done = () => put(of, false, down);
      settle(node, { transform: to, opacity: '0' }, { speed: Math.abs(sideways ? v.x : v.y), distance: node.offsetWidth }).finished.then(done, done);
      return;
    }
    settle(node, { transform: 'translate3d(0, 0, 0)', opacity: '1' }, { commit: false }).finished.then(
      () => {
        node.style.transform = '';
        node.style.opacity = '';
      },
      () => {},
    );
  };

  /** The press on Open: whose card it came down on, had that stood there. A key's or a screen reader's comes down nowhere. */
  const press = useRef(false);
  /** When the press on × came down. */
  const away = useRef<number | undefined>(undefined);
  const needs = n.kind === 'needs';
  const says = needs ? 'needs you' : 'finished';
  const text = (
    <>
      <span className="nudge-title">{n.title}</span>
      {what ? (
        <span className="nudge-kind">
          {what.map((c) => (
            <span key={c.kind} className={c.kind}>
              <Icon name={c.kind === 'needs' ? 'bell' : 'check'} size={12} />
              {c.text}
            </span>
          ))}
        </span>
      ) : (
        <span className="nudge-kind">
          <Icon name={needs ? 'bell' : 'check'} size={12} />
          {needs ? 'Needs you' : 'Finished'}
        </span>
      )}
    </>
  );
  return (
    <div
      ref={el}
      className={`nudge ${n.kind}`}
      role={listed ? 'listitem' : 'group'}
      aria-label={what ? `${n.title}. ${what.map((c) => c.text).join(', ')}` : `${n.title}, ${says}`}
      inert={behind}
      style={{ '--i': i } as React.CSSProperties}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      <AgentLogo id={n.agent} size={24} />
      {what ? (
        <button type="button" className="nudge-text" aria-expanded={false} aria-label={`${n.title}. ${what.map((c) => c.text).join(', ')}. Show each`} onClick={(e) => e.detail === 0 && fan(true)}>
          {text}
        </button>
      ) : (
        <span className="nudge-text">{text}</span>
      )}
      <Pressable
        className="nudge-open"
        haptic="tap"
        onPointerDown={() => (press.current = stood(n))}
        onClick={(e: React.MouseEvent) => {
          if (e.detail === 0 || press.current) nudges.open(n);
          press.current = false;
        }}
      >
        Open
      </Pressable>
      <Pressable className="icon-btn small nudge-x" aria-label={all ? `Dismiss all ${all.length}` : 'Dismiss'} onPointerDown={() => (away.current = performance.now())} onClick={(e: React.MouseEvent) => put(these, e.detail === 0, e.detail === 0 ? undefined : away.current)}>
        <Icon name="close" size={14} />
      </Pressable>
    </div>
  );
}
