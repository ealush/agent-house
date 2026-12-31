import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { announce } from './announce.ts';
import { bring, cameWith } from './askGuard.ts';
import { keepPlaced, outward, place } from './corner.ts';
import { Drag, project, settle } from './gesture.ts';
import { Icon, type IconName } from './icons.tsx';
import { calm } from './motion.ts';
import { Pressable } from './Pressable.tsx';
import { alsoUnsent } from './unsent.ts';

// Toasts: what happened, without stopping you. In the bottom corner of a window wide enough for a
// sidebar, clear of the composer; at the top on a phone, as the app's (corner.ts). Up to four at
// once, newest at the bottom; each with a glyph for its tone, an action or a counted-down Undo, a
// swipe (or ×) to put it away. Gone after four seconds; a failure stays at least ten and has ×;
// nothing goes while the pointer or focus is on it, nor what `stays` until it's put away. Every toast is said through announce() (a
// failure assertively).
//
//   toast('Copied the link')
//   toast({ text: "Couldn't send", detail: reason, tone: 'error' })
//   toast({ text: 'Note deleted', undo: () => restore(note) })

export type ToastTone = 'info' | 'success' | 'error';

export type ToastOptions = {
  text: string;
  /** A second line: the reason something failed. */
  detail?: string;
  tone?: ToastTone;
  icon?: IconName;
  /** One button: it runs, and the toast goes. `keep`: it stays ("Copy details" says "Copied" there, as wide as those words all along). */
  action?: { label: string; run: () => unknown; keep?: boolean };
  /** An Undo button with a countdown ring for as long as the toast stays. */
  undo?: () => void;
  /** Moves the keyboard to Undo: for what a key just deleted, its own row and focus gone with it. */
  focusUndo?: boolean;
  /** It holds the only copy of something: there until it's closed or its button is pressed, and no other takes its place. */
  stays?: boolean;
  /** It has × too, and this runs when it's put away by hand: what it says is coming is called off. */
  onClose?: () => void;
  /** How long it stays (ms); by default four seconds, a failure ten. */
  ms?: number;
};

type Item = ToastOptions & { id: number; ms: number; tone: ToastTone; leaving: boolean };

/** The most shown at once; a fifth pushes the oldest out. */
const MAX = 4;
const SHOWN_MS = 4000;
/** A failure stays at least this long. */
const ERROR_MS = 10_000;
/** Time to read an Undo and reach it. */
const UNDO_MS = 6000;
/** The exit (styles.css .toast.out), before it's removed. */
const OUT_MS = 200;

let items: Item[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
let mounted = 0;

/** Four seconds, whatever it says: short enough to forget, long enough to read. A failure stays. */
function readingTime(t: ToastOptions): number {
  if (t.ms) return t.ms;
  if (t.undo) return UNDO_MS;
  return t.tone === 'error' ? ERROR_MS : SHOWN_MS;
}

/** Show a toast; returns its id (for dismissToast). */
export function toast(t: string | ToastOptions): number {
  const opts = typeof t === 'string' ? { text: t } : t;
  const item: Item = { ...opts, id: nextId++, tone: opts.tone ?? 'info', ms: readingTime(opts), leaving: false };
  const live = items.filter((i) => !i.leaving);
  // The same words already up: that one stays, said again (the same words twice are said twice).
  const same = live.find((i) => i.text === item.text && i.detail === item.detail && i.tone === item.tone && !i.undo && !item.undo && !i.stays && !item.stays);
  if (same) items = items.filter((i) => i !== same);
  items = [...items.filter((i) => !i.leaving), item];
  for (let over = items.length - MAX; over > 0; over--) {
    const oldest = items.find((i) => !i.stays && i !== item);
    if (!oldest) break;
    items = items.filter((i) => i !== oldest);
  }
  emit();
  announce([item.text, item.detail, item.undo && 'You can undo it.'].filter(Boolean).join('. '), item.tone === 'error' ? 'assertive' : 'polite');
  return item.id;
}

/** Change the toasts standing there, from a part that loaded late (CopyDetails.tsx). */
export const updateToasts = (f: (items: Item[]) => Item[]) => {
  items = f(items);
  emit();
};

/** Put a toast away (it rises out first). */
export function dismissToast(id: number) {
  const item = items.find((i) => i.id === id);
  if (!item || item.leaving) return;
  items = items.map((i) => (i === item ? { ...i, leaving: true } : i));
  emit();
  window.setTimeout(
    () => {
      items = items.filter((i) => i.id !== id);
      emit();
    },
    calm() ? 0 : OUT_MS,
  );
}

/** Whether a region is on the page to show toasts (one is, once the app or the lock screen is up). */
export const toastsShown = () => mounted > 0;

/** Whether one of them `stays`: it holds what is nowhere else (unsent.ts). */
alsoUnsent(() => items.some((i) => i.stays && !i.leaving), 'page');

function useToasts() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => items,
  );
}

/** The modal dialog on top, if one is open: what's behind it is inert, so toasts show from inside it. */
function topModal(): HTMLDialogElement | null {
  try {
    return [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].filter((d) => d.matches(':modal')).pop() ?? null;
  } catch {
    return null;
  }
}

/** Shows the stack in the top layer: over an open sheet or dialog, which a z-index can't reach. */
function onTop(el: HTMLElement | null) {
  if (!el) return;
  try {
    if (!el.matches(':popover-open')) el.showPopover?.();
  } catch {}
  // Shown first: where it goes depends on how big it is.
  place(el);
}

/**
 * Where toasts show: one, mounted once (App and the lock screen). Under a modal dialog it
 * moves inside it, so its buttons can still be reached.
 */
export function Toasts() {
  const all = useToasts();
  const [host, setHost] = useState<HTMLElement | null>(null);
  // Nothing goes while the pointer rests on a toast or focus is in one.
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  const section = useRef<HTMLElement | null>(null);
  // Left by the pointer: told by where it moves next (a toast swiped away from under it, its
  // pointer captured, never says it was left).
  useEffect(() => {
    if (!hovered) return;
    const away = (e: PointerEvent) => {
      if (!section.current?.contains(e.target as Node)) setHovered(false);
    };
    document.addEventListener('pointermove', away, true);
    document.addEventListener('pointerup', away, true);
    return () => {
      document.removeEventListener('pointermove', away, true);
      document.removeEventListener('pointerup', away, true);
    };
  }, [hovered]);
  useEffect(() => {
    mounted++;
    // The page's older way to ask for one, still taken: window.dispatchEvent(new CustomEvent('ah:toast', { detail: text })).
    const onEvent = (e: Event) => void toast(String((e as CustomEvent).detail));
    window.addEventListener('ah:toast', onEvent);
    return () => {
      mounted--;
      window.removeEventListener('ah:toast', onEvent);
    };
  }, []);
  // A new toast looks for the dialog on top; while it's in one, a dialog closing brings it back.
  const newest = all.at(-1)?.id;
  useLayoutEffect(() => setHost(topModal()), [newest]);
  useEffect(() => {
    if (!host || !all.length) return;
    const t = window.setInterval(() => {
      if (!host.isConnected || !(host as HTMLDialogElement).open) setHost(topModal());
    }, 250);
    return () => window.clearInterval(t);
  }, [host, all.length]);
  const some = all.length > 0;
  useEffect(() => (some ? keepPlaced(() => section.current) : undefined), [some]);
  if (!all.length) return null;
  const stack = (
    <section
      key={host ? 'in-dialog' : 'page'}
      ref={(el) => {
        section.current = el;
        onTop(el);
      }}
      popover="manual"
      className="toast-stack"
      aria-label="Notifications"
      data-paused={paused || undefined}
      // Moved onto it, not just there: one that comes up under a resting pointer goes like any other.
      onPointerMove={(e) => e.pointerType === 'mouse' && setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setFocused(false)}
    >
      {all.map((t) => (
        <ToastView key={t.id} t={t} paused={paused} />
      ))}
    </section>
  );
  return host ? createPortal(stack, host) : stack;
}

const GLYPH: Record<ToastTone, IconName | null> = { info: null, success: 'check', error: 'alert' };

function ToastView({ t, paused }: { t: Item; paused: boolean }) {
  const el = useRef<HTMLDivElement>(null);
  const undo = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!t.focusUndo || !undo.current) return;
    // The key that deleted it, held or pressed twice, doesn't put it back.
    bring(undo.current);
    undo.current.focus();
  }, [t.focusUndo]);
  // Time left, counted only while it isn't paused.
  const left = useRef(t.ms);
  useEffect(() => {
    if (paused || t.leaving || t.stays) return;
    const from = performance.now();
    const timer = window.setTimeout(() => dismissToast(t.id), left.current);
    return () => {
      window.clearTimeout(timer);
      left.current = Math.max(400, left.current - (performance.now() - from));
    };
  }, [paused, t.leaving, t.stays, t.id]);

  // Swiped away: sideways or off its own edge (corner.ts), from anywhere on it but its buttons.
  const drag = useRef<Drag | null>(null);
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as Element).closest('button, a')) return;
    drag.current = new Drag(e.clientX, e.clientY, e.timeStamp);
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || !el.current) return;
    d.move(e.clientX, e.clientY, e.timeStamp);
    const out = outward(el.current, d.dy);
    el.current.style.transform = `translate3d(${d.dx}px, ${out}px, 0)`;
    el.current.style.opacity = String(1 - Math.min(0.8, Math.max(Math.abs(d.dx) / 240, Math.abs(out) / 80)));
  };
  const onUp = (e?: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    const node = el.current;
    if (!d || !node) return;
    const v = d.velocity(e?.timeStamp);
    const sideways = Math.abs(project(d.dx, v.x)) > node.offsetWidth * 0.4;
    const off = Math.abs(project(outward(node, d.dy), outward(node, v.y))) > 40;
    if (sideways || off) {
      const to = sideways ? `translate3d(${Math.sign(project(d.dx, v.x)) * node.offsetWidth * 1.2}px, 0, 0)` : `translate3d(0, ${outward(node, 1) ? 120 : -120}%, 0)`;
      settle(node, { transform: to, opacity: '0' }, { speed: Math.abs(sideways ? v.x : v.y), distance: node.offsetWidth });
      close();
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

  const close = () => {
    dismissToast(t.id);
    t.onClose?.();
  };
  const glyph = t.icon ?? GLYPH[t.tone];
  const run = (fn: () => void, keep?: boolean) => () => {
    if (!keep) dismissToast(t.id);
    fn();
  };
  const undoes = run(() => t.undo?.());
  return (
    <div
      ref={el}
      className={`toast ${t.tone} ${t.leaving ? 'out' : ''}`}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      {glyph && (
        <span className="toast-glyph" aria-hidden>
          <Icon name={glyph} size={16} />
        </span>
      )}
      <span className="toast-text">
        {t.text}
        {t.detail && <span className="toast-detail">{t.detail}</span>}
      </span>
      {t.undo && (
        <Pressable ref={undo} className="toast-act toast-undo" haptic="tap" style={{ '--ms': `${t.ms}ms`, '--play': paused ? 'paused' : 'running' } as React.CSSProperties} onClick={(e) => (e.detail || !cameWith(e.currentTarget)) && undoes()}>
          Undo
        </Pressable>
      )}
      {t.action && (
        <Pressable className={`toast-act${t.action.keep ? ' copy' : ''}`} haptic="tap" onClick={run(t.action.run, t.action.keep)}>
          {t.action.label}
        </Pressable>
      )}
      {(t.tone === 'error' || t.stays || t.onClose) && (
        <Pressable className="toast-x icon-btn small" aria-label="Dismiss" onClick={close}>
          <Icon name="close" size={14} />
        </Pressable>
      )}
    </div>
  );
}
