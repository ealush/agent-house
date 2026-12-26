import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { calm, DUR, EASE_SHEET as EASE, GO_MS, onComputer, SPRINGS } from './motion.ts';
import { Drag, project, settle } from './gesture.ts';
import { left } from './askGuard.ts';
import { onTheWay, pastes, writes } from './pageChange.ts';
import { letGo } from './letGo.ts';
import { Icon } from './icons.tsx';

/** A phone, portrait or sideways: the same query as App's `narrow` and styles.css. */
export const PHONE = '(max-width: 760px), ((pointer: coarse) and (max-height: 500px) and (max-width: 1000px))';
const phone = () => matchMedia(PHONE).matches;

/** What dims the page under a sheet: an action sheet's scrim (its sibling before it). A dialog's is its ::backdrop. */
const scrimOf = (el: HTMLElement) => {
  const s = el.previousElementSibling;
  return s instanceof HTMLElement && s.classList.contains('sheet-scrim') ? s : null;
};

/** How far down (px) a finger has to go to take the sheet. */
const TOOK = 8;
/** Faster than this (px/ms), a finger let go decides by its direction alone. */
const FLICK = 0.35;

/** A sheet as it's seen this moment, half-way in or out too: what turns it round starts from here, never from where its motion would have ended. */
function seen(el: HTMLElement) {
  const { opacity, transform } = getComputedStyle(el);
  const scrim = scrimOf(el);
  const dim = scrim ? getComputedStyle(scrim).opacity : el instanceof HTMLDialogElement ? getComputedStyle(el, '::backdrop').opacity : '1';
  return { opacity, transform, y: new DOMMatrix(transform).m42, dim: Number(dim || 1) };
}

/** The dim goes with the sheet: faded out from what it was over the same time it slides away. */
function fadeDim(el: HTMLElement, from: number, ms: number) {
  const frames = [{ opacity: from }, { opacity: 0 }];
  const timing = { duration: ms, easing: EASE, fill: 'forwards' } as const;
  scrimOf(el)?.animate(frames, timing);
  if (el instanceof HTMLDialogElement) {
    try {
      el.animate(frames, { ...timing, pseudoElement: '::backdrop' });
    } catch {}
  }
}

/** Stops the sheet's own motion and its dim's, not what moves inside it. */
function stop(el: HTMLElement) {
  for (const a of el.getAnimations({ subtree: true })) {
    const on = a.effect as KeyframeEffect | null;
    if (on?.target === el && (!on.pseudoElement || on.pseudoElement === '::backdrop')) a.cancel();
  }
  scrimOf(el)?.getAnimations().forEach((a) => a.cancel());
}

/**
 * A modal on a phone, the iPhone way: it covers the screen, rises from the
 * bottom (styles.css `sheet-rise`), and goes back down when you drag it down,
 * from its grabber bar anywhere, or from its content once that is scrolled to
 * the top. Short of a quarter of the screen (and not a flick) it settles back.
 * A finger catches it wherever it is, rising, settling or on its way out, and
 * it goes on from there.
 *
 * `dismiss` is the same exit for the close button: down, then `onClose`.
 * On a desktop both are just `onClose`; confirmation dialogs stay centered and
 * don't use this. On a desktop the page is yours again at once, focus and clicks both (letGo.ts);
 * `escape` is it for the key, and does so on a phone too. `goes`: it takes you somewhere, and leaves as quickly (motion.ts GO_MS).
 * `choose`: with something chosen in it, which `onClose` does. Until then the keyboard isn't given back: an Enter
 * would send the message you were in, or a letter land there. A letter has it done at once, and goes where that leads.
 */
export function useSheet(ref: RefObject<HTMLElement | null>, onClose: () => void, goes = false) {
  const close = useRef(onClose);
  close.current = onClose;
  const leaving = useRef(false);
  const free = useRef<ReturnType<typeof letGo>>(null);
  /** The way out it's on, while a finger can still take it back. */
  const exit = useRef<Animation | null>(null);
  /** What a letter does while something chosen is still to be done. */
  const hurry = useRef<((e: KeyboardEvent) => unknown) | null>(null);
  const calmDown = () => hurry.current && window.removeEventListener('keydown', hurry.current, true);

  /**
   * Down and away, then `onClose`; `speed` (px/ms, down) is a released drag's, which it goes on
   * at. On a desktop (and under Reduce Motion) it fades out instead, as it faded in.
   */
  const leave = (speed: number, byKey = false, chosen = false) => {
    const el = ref.current;
    if (leaving.current) return;
    if (!el?.isConnected) return close.current();
    leaving.current = true;
    calmDown();
    const from = seen(el);
    const away = off(el, from.y);
    // After where it stands was read, before its motion: the dim that fades is a new one.
    // A phone's keeps the page out of reach while a finger can still take it back.
    if (byKey || !phone()) {
      left();
      free.current = letGo(el, chosen ? null : opener.current);
    }
    if (chosen) window.addEventListener('keydown', (hurry.current = (e) => exit.current && (writes(e) || pastes(e)) && done(el)), true);
    if (!phone() || calm()) {
      const ms = goes && onComputer() ? GO_MS : DUR.fade;
      const { opacity, transform } = from;
      const out = el.animate(calm() ? [{ opacity }, { opacity: 0 }] : [{ opacity, transform }, { opacity: 0, transform: 'scale(0.97)' }], { duration: ms, easing: EASE, fill: 'forwards' });
      fadeDim(el, from.dim, ms);
      ending(el, out);
      return;
    }
    // Without a finger it goes as a sheet does; flicked, a spring at the finger's speed.
    const a = speed > 0 ? settle(el, { transform: `translate3d(0, ${away}px, 0)` }, { speed, distance: away - from.y, spring: SPRINGS.smooth }) : el.animate([{ transform: `translate3d(0, ${from.y}px, 0)` }, { transform: `translate3d(0, ${away}px, 0)` }], { duration: 280, easing: EASE, fill: 'forwards' });
    fadeDim(el, from.dim, Math.min(280, Number(a.effect?.getTiming().duration) || 280));
    el.style.setProperty('--drag', '1');
    ending(el, a);
  };
  /** Gone at the end of `out`, unless a finger took it back meanwhile. */
  const ending = (el: HTMLElement, out: Animation) => {
    exit.current = out;
    const end = () => exit.current === out && done(el);
    out.finished.then(end, end);
  };
  /** Gone: `onClose`. Still here a moment later (its owner kept it: a question first), it comes back. */
  const done = (el: HTMLElement) => {
    exit.current = null;
    calmDown();
    close.current();
    window.setTimeout(() => {
      const held = free.current;
      free.current = null;
      if (!el.isConnected) return held?.gone();
      leaving.current = false;
      stop(el);
      el.style.removeProperty('--drag');
      el.style.transform = '';
      held?.back();
    }, 120);
  };
  const dismiss = () => leave(0);
  const escape = () => leave(0, true);
  const choose = () => leave(0, false, true);
  const out = useRef(leave);
  out.current = leave;

  // A dialog that goes away gives focus back to what had it, as a native one does when
  // closed: React removes the element instead of closing it, which would leave focus on
  // the page. Not when what follows has already taken focus (a command that opened a session).
  // What had it is read as the dialog is first drawn: by its effects, a field's autoFocus has
  // already taken focus into the dialog, and there'd be nothing to give it back to.
  const opener = useRef<Element | null>(typeof document === 'undefined' ? null : document.activeElement);
  useEffect(() => {
    const before = opener.current as HTMLElement | null;
    return () => {
      // Its motion may still end: that's no news of the one opened in its place.
      exit.current = null;
      calmDown();
      free.current?.gone();
      const now = document.activeElement;
      const lost = !now || now === document.body || !now.isConnected || !!ref.current?.contains(now);
      // Nor to the session you're leaving.
      if (lost && before && before !== document.body && before.isConnected && !(onTheWay() && before.closest('.session-body'))) before.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let drag: Drag | null = null;
    let engaged = false;
    let dy = 0;
    let height = 1;
    // Where it was when the finger took it, how much of the finger's way isn't its own, and how dim the page was.
    let base = 0;
    let slop = 0;
    let dim = 1;
    // Taken on its way out.
    let caught = false;

    // Content scrolled down scrolls back up first; only at the top does the sheet move.
    const atTop = (target: Element | null) => {
      for (let n = target; n && n !== el.parentElement; n = n.parentElement) if (n.scrollTop > 0) return false;
      return true;
    };
    const reset = () => {
      stop(el);
      el.style.transform = '';
      el.style.transition = '';
      el.style.removeProperty('--drag');
      const scrim = scrimOf(el);
      if (scrim) {
        scrim.style.opacity = '';
        scrim.style.transition = '';
      }
    };

    /** The finger has it from here: it stops where it's seen, and follows. */
    const take = (gone: number) => {
      const now = seen(el);
      height = el.getBoundingClientRect().height || 1;
      base = Math.max(0, now.y);
      // Its share of what the sheet's place says: rising, the page is less dim than it will be there.
      const says = 1 - base / height;
      dim = says < 0.05 ? 1 : now.dim / says;
      // At rest it goes as far as the finger. Caught as it moves, not the bit that told a drag from a tap: it
      // would leap by it. Never more than that bit: a late frame's one move may be the whole swipe.
      slop = base > 0 ? Math.min(TOOK, gone) : 0;
      engaged = true;
      exit.current = null;
      leaving.current = false;
      stop(el);
      follow(base);
    };
    const follow = (to: number) => {
      dy = Math.max(0, to);
      el.style.transform = `translate3d(0, ${dy}px, 0)`;
      // The dim follows the finger, uncovering what the sheet is over.
      const left = Math.min(1, dim * (1 - Math.min(1, dy / height)));
      el.style.setProperty('--drag', String(1 - left));
      const scrim = scrimOf(el);
      if (scrim) scrim.style.opacity = String(left);
    };

    const onStart = (e: TouchEvent) => {
      drag = null;
      if (e.touches.length !== 1 || !phone()) return;
      // On its way out: any touch on it holds it there.
      caught = leaving.current;
      if (caught) {
        const { clientX, clientY } = e.touches[0];
        if (!exit.current || free.current || calm() || clientY < el.getBoundingClientRect().top) return;
        drag = new Drag(clientX, clientY, e.timeStamp);
        return take(0);
      }
      const target = e.target as Element | null;
      if (target?.closest('.term, input[type="range"], .no-sheet-drag')) return;
      if (!target?.closest('.sheet-bar') && !atTop(target)) return;
      const t = e.touches[0];
      drag = new Drag(t.clientX, t.clientY, e.timeStamp);
      engaged = false;
      dy = 0;
    };

    const onMove = (e: TouchEvent) => {
      if (!drag) return;
      const t = e.touches[0];
      drag.move(t.clientX, t.clientY, e.timeStamp);
      const x = drag.dx;
      const y = drag.dy;
      if (!engaged) {
        // Up, or sideways: a scroll or a swipe of something inside, not this.
        if (y < -4 || Math.abs(x) > Math.abs(y) + 4) {
          drag = null;
          return;
        }
        if (y < TOOK) return;
        take(y);
        (document.activeElement as HTMLElement | null)?.blur?.();
      }
      e.preventDefault();
      follow(base + y - slop);
    };

    const onEnd = (e?: Event) => {
      if (!drag) return;
      const was = drag;
      drag = null;
      if (!engaged) return;
      engaged = false;
      // Held and let go, not moved: it goes on out, and nothing in it was chosen (a double tap on ✕).
      if (caught && e?.cancelable) e.preventDefault();
      if (caught && Math.abs(was.dy) < 8) return out.current(0);
      // Where the finger was taking it, at its speed when it let go: a flick down from
      // anywhere goes, a drag past a quarter goes unless flicked back up.
      const speed = was.velocity(e?.timeStamp).y;
      if (speed > -FLICK && project(dy, speed) > height / 4 && (speed >= 0 || dy > height / 2)) return out.current(Math.max(0, speed));
      // Settling back: the drag let go of the keyboard (blur, above); the sheet takes focus
      // back, not the page under it. Not the field it came from: that would raise the keyboard.
      if (!document.activeElement || document.activeElement === document.body) el.focus({ preventScroll: true });
      if (calm()) return reset();
      const dimmed = seen(el).dim;
      el.style.setProperty('--drag', '0');
      const back = settle(el, { transform: 'translate3d(0, 0, 0)' }, { speed: -speed, distance: dy, commit: false });
      if (el instanceof HTMLDialogElement) {
        try {
          el.animate([{ opacity: dimmed }, { opacity: 1 }], { duration: DUR.move, easing: EASE, pseudoElement: '::backdrop' });
        } catch {}
      }
      const scrim = scrimOf(el);
      if (scrim) settle(scrim, { opacity: '1' }, { commit: false });
      back.finished.then(reset, () => {});
    };

    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('touchcancel', onEnd);
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
    };
  }, [ref]);

  return { dismiss, escape, choose };
}

/** How far down a sheet, now `at`, has to go to be off the screen: one that floats above the bottom edge has further than its height. */
const off = (el: HTMLElement, at: number) => {
  const { height, top } = el.getBoundingClientRect();
  return Math.max(height, innerHeight - (top - at));
};

/**
 * The top of a phone sheet: a grabber to drag it down by, and a close button.
 * A sheet with levels (the command palette) also gets a back button.
 * Desktop dialogs have their own Cancel, so it shows only on a phone (styles.css).
 *
 * It names the sheet: with `title`, or with the dialog's own first heading, which is then for a
 * screen reader only on a phone (`data-in-bar`), so no sheet has an empty bar over its title.
 */
export function SheetBar({ onClose, title, onBack, backLabel }: { onClose: () => void; title?: string; onBack?: () => void; backLabel?: string }) {
  const bar = useRef<HTMLDivElement>(null);
  const [heading, setHeading] = useState('');
  // After every draw: a dialog's heading may come once it has loaded, or change with its step.
  useLayoutEffect(() => {
    if (title) return;
    const own = bar.current?.closest('dialog, [role="dialog"]')?.querySelector<HTMLElement>('h1, h2, h3');
    // One with something to press in it is more than a name.
    if (!own || own.querySelector('button, input, a')) return setHeading('');
    own.dataset.inBar = '';
    setHeading(own.textContent?.trim() ?? '');
  });
  return (
    <div className="sheet-bar" ref={bar}>
      <span className="grabber" aria-hidden />
      {onBack && (
        <button type="button" className="icon-btn sheet-back" onClick={onBack} aria-label={backLabel ? `Back to ${backLabel}` : 'Back'}>
          <Icon name="back" size={22} />
        </button>
      )}
      {title ? (
        <span className="sheet-title" role="heading" aria-level={2}>{title}</span>
      ) : (
        heading && (
          <span className="sheet-title" dir="auto" aria-hidden>
            {heading}
          </span>
        )
      )}
      <button type="button" className="icon-btn sheet-x" onClick={onClose} aria-label="Close">
        <Icon name="close" size={18} />
      </button>
    </div>
  );
}

/**
 * A whole view presented as a phone sheet (Settings): a modal dialog of its
 * own that scrolls inside, with the sheet's bar on top.
 */
export function Sheet({ label, className = '', onClose, title, onBack, backLabel, style, children }: { label: string; className?: string; onClose: () => void; title?: string; onBack?: () => void; backLabel?: string; style?: CSSProperties; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { dismiss, escape } = useSheet(ref, onClose);
  useEffect(() => {
    const d = ref.current;
    if (!d || d.open) return;
    d.showModal();
    // The sheet itself, not its first control: a phone has no keyboard to move focus with.
    d.focus({ preventScroll: true });
  }, []);
  return (
    <dialog
      ref={ref}
      className={`dialog sheet-view ${className}`}
      aria-label={label}
      tabIndex={-1}
      style={style}
      onCancel={(e) => {
        // Its own Escape, not one a dialog opened inside it bubbles up (dialog.tsx).
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        escape();
      }}
    >
      <SheetBar onClose={dismiss} title={title ?? label} onBack={onBack} backLabel={backLabel} />
      {children}
    </dialog>
  );
}

/**
 * A phone's menu as an iPhone action sheet: the choices in one rounded group
 * near the thumb, Cancel apart under them, over a scrim. Drags down to close
 * like any sheet.
 */
export function ActionSheet({ onClose, scrim, label, children }: { onClose: () => void; scrim?: RefObject<HTMLDivElement | null>; /** Its name to a screen reader: it's a modal dialog over the page. */ label?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const { dismiss } = useSheet(ref, onClose);
  // Closed by a choice (its action unmounts the sheet at once): it still goes down, as an
  // iPhone's does, from wherever it had come. A copy of it and its dim leaves in its place; a
  // sheet already slid away (Cancel, a drag, the scrim) has nothing left to show.
  useLayoutEffect(
    () => () => {
      const el = ref.current;
      if (!el?.isConnected || !phone() || calm()) return;
      const from = seen(el);
      const away = off(el, from.y);
      if (from.y > away - 1) return;
      const leaving: Array<[HTMLElement | null, Keyframe[]]> = [
        [el, [{ transform: `translate3d(0, ${from.y}px, 0)` }, { transform: `translate3d(0, ${away}px, 0)` }]],
        [scrimOf(el), [{ opacity: from.dim }, { opacity: 0 }]],
      ];
      for (const [node, frames] of leaving) {
        if (!node) continue;
        const ghost = node.cloneNode(true) as HTMLElement;
        ghost.inert = true;
        ghost.setAttribute('aria-hidden', 'true');
        ghost.style.pointerEvents = 'none';
        node.after(ghost);
        ghost.animate(frames, { duration: 260, easing: EASE, fill: 'forwards' }).finished.then(
          () => ghost.remove(),
          () => ghost.remove(),
        );
      }
    },
    [],
  );
  return (
    <>
      <div ref={scrim} className="sheet-scrim" onClick={dismiss} />
      <div ref={ref} className="action-sheet" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}>
        {children}
        <button type="button" className="sheet-cancel" onClick={dismiss}>
          Cancel
        </button>
      </div>
    </>
  );
}
