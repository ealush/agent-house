import { onPressOutside } from '../closingPress.ts';
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { Icon } from '../icons.tsx';
import { haptic } from '../haptic.ts';
import { reactionWords, type Reaction } from '../reactions.ts';
import { REACTIONS, react } from '../reactionBar.ts';
import { room } from './room.ts';
import { BLOCKS, reacts, wordsOf } from './swipeQuote.ts';

// Reacting to a reply's block (VIEW-5), as the app's reaction bar: the reactions (reactions.ts) in
// a pill over the block, one tapped sent at once with the block quoted. A finger opens it with a
// swipe left (swipeQuote.ts). A pointer resting on a block shows two buttons at its end, Quote and
// React: Quote puts the block in the box (as a swipe right does), React opens the reactions right
// over itself, and puts them away again.

/** The two buttons' size, for placing them. */
const ACTS = { w: 56, h: 26 };
/** The middle of React, from the buttons' left edge. */
const REACT_AT = 41;
/** The reactions' pill, for placing it. */
const BAR = { w: 5 * 40 + 10, h: 46 };
/** The gap between a pill and the block it's for. */
const GAP = 6;
/** The feed still this long after it moved: the buttons come for the words the pointer is on now. */
const STILL_MS = 400;

/** The block a pointer is on, if it can react: a reply's paragraph, item, code or table's row. */
function blockUnder(target: EventTarget | null, scroller: HTMLElement): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const block = target.closest<HTMLElement>(BLOCKS);
  if (!block || !scroller.contains(block) || !reacts(block)) return null;
  return wordsOf(block) ? block : null;
}

/** Where a block's words end: its last line's right end, or a wide block's bottom right corner. */
function endOf(block: HTMLElement): { x: number; top: number; bottom: number; wide: boolean } {
  const box = block.getBoundingClientRect();
  if (block.matches('pre, table')) return { x: box.right, top: box.bottom - ACTS.h, bottom: box.bottom, wide: true };
  // A row in columns: past its last one, whose words may end anywhere.
  const table = block.closest('.md-table:not(.stacked)');
  if (table) return { x: Math.min(box.right, table.getBoundingClientRect().right), top: box.top, bottom: box.bottom, wide: false };
  const range = document.createRange();
  range.selectNodeContents(block);
  const lines = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
  const last = lines.at(-1) ?? box;
  return { x: last.right, top: last.top, bottom: last.bottom, wide: false };
}

/** The buttons' place: after the block's last word, else over its top right corner. */
function actsAt(block: HTMLElement, scroller: HTMLElement): { left: number; top: number } {
  const room = scroller.getBoundingClientRect().right - 8;
  const end = endOf(block);
  if (end.wide) {
    const at = { left: Math.min(end.x, room) - ACTS.w - GAP, top: end.bottom - ACTS.h - GAP };
    // A line or two of code has its own buttons in that corner (Send to terminal, Copy): beside
    // them, never over them, or a press on one lands on Quote.
    const own = [...(block.closest('.code-snippet')?.querySelectorAll('.code-copy, .code-run') ?? [])].map((b) => b.getBoundingClientRect()).filter((b) => b.width > 0);
    if (own.some((b) => b.bottom > at.top && b.top < at.top + ACTS.h)) at.left = Math.min(at.left, ...own.map((b) => b.left - ACTS.w - GAP));
    return at;
  }
  if (end.x + GAP + ACTS.w <= room) return { left: end.x + GAP, top: (end.top + end.bottom) / 2 - ACTS.h / 2 };
  const box = block.getBoundingClientRect();
  return { left: Math.min(box.right, room) - ACTS.w, top: box.top - ACTS.h / 2 };
}

/**
 * The reactions' place: over what opened them, React in the pointer's buttons (`acts`) or else the
 * block, at its start; under it when there's no room above. `from`: where in the pill it grows from.
 */
function barAt(block: HTMLElement, scroller: HTMLElement, acts: { left: number; top: number } | null): CSSProperties {
  const box = block.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  const over = acts ? { top: acts.top, bottom: acts.top + ACTS.h } : box;
  const start = acts ? acts.left + REACT_AT - BAR.w / 2 : box.left - 4;
  const left = Math.max(view.left + 8, Math.min(start, view.right - BAR.w - 8));
  // Never over a phone's header, which lies on the feed.
  const seen = room(scroller);
  const above = over.top - BAR.h - GAP;
  const fits = above >= Math.max(view.top + 4, seen.top - 8);
  const top = fits ? above : Math.min(over.bottom + GAP, seen.bottom - BAR.h - 4);
  // Out of the button (styles.css .opens): a circle there, as high as the bar.
  return { left, top, '--open-x': acts ? Math.max(0, Math.min(1, (acts.left + REACT_AT - left - BAR.h / 2) / (BAR.w - BAR.h))) : 0.5 } as CSSProperties;
}

/**
 * Whether a scroll moved `block`, from when this was called. Older messages filled in above it
 * scroll the feed too, to keep what's on screen where it is.
 */
function movedFrom(block: HTMLElement): () => boolean {
  const at = block.getBoundingClientRect().top;
  return () => Math.abs(block.getBoundingClientRect().top - at) > 2;
}

/** Whether any of `block` is on screen in its feed. */
function seen(block: HTMLElement, scroller: HTMLElement): boolean {
  const [box, view] = [block.getBoundingClientRect(), scroller.getBoundingClientRect()];
  return box.bottom > view.top && box.top < view.bottom;
}

/**
 * The hover buttons and the reactions for a session's feed. `openFor` shows the reactions over a
 * block (a swipe's); `node` is what to draw.
 */
export function useBlockReactions(scroller: RefObject<HTMLElement | null>, uid: string) {
  const [hover, setHover] = useState<HTMLElement | null>(null);
  // The block the reactions are open for, where the pointer's buttons stood if those opened them (they
  // stay, the reactions over them), and whether the keyboard did (the reactions take it).
  const [open, setOpen] = useState<{ block: HTMLElement; at: { left: number; top: number } | null; keys: boolean } | null>(null);
  const uidRef = useRef(uid);
  uidRef.current = uid;
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stay = () => clearTimeout(leaving.current);
  // The conversation goes on by itself, too: where the pointer is, the buttons' place while it's on
  // them (they stay under the hand), and whether they went because the words moved from under it.
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const held = useRef<{ left: number; top: number } | null>(null);
  const lost = useRef(false);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const leave = () => {
    clearTimeout(leaving.current);
    leaving.current = setTimeout(() => setHover(null), 180);
  };

  // A pointer (not a finger) resting on a block: its buttons.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const move = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      pointer.current = { x: e.clientX, y: e.clientY };
      // Pressed: selecting words, not reaching for a button.
      if (e.buttons) {
        lost.current = false;
        return setHover(null);
      }
      if (e.target instanceof Element && e.target.closest('.block-acts')) return stay();
      const block = blockUnder(e.target, el);
      if (block) {
        stay();
        setHover(block);
      } else leave();
    };
    // The buttons are drawn outside the feed: onto them is out of it, but not away from them. Said
    // after their own `onEnter`, a leave here took them away as they were reached.
    const out = (e: PointerEvent) => {
      pointer.current = { x: e.clientX, y: e.clientY };
      if (!(e.relatedTarget instanceof Element && e.relatedTarget.closest('.block-acts'))) leave();
    };
    el.addEventListener('pointermove', move, { passive: true });
    el.addEventListener('pointerleave', out, { passive: true });
    return () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerleave', out);
      clearTimeout(leaving.current);
    };
  }, [scroller]);

  // The feed moves, by a hand or as the agent writes: the buttons stay under a pointer that's on them, go
  // along while it's still on their words, and else go, to come for the words it rests on then.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const under = () => pointer.current && blockUnder(document.elementFromPoint(pointer.current.x, pointer.current.y), el);
    if (!hover) {
      held.current = null;
      if (!lost.current) return;
      let still: ReturnType<typeof setTimeout> | undefined;
      const wait = () => {
        clearTimeout(still);
        still = setTimeout(() => {
          if (lost.current) setHover(under());
          lost.current = false;
        }, STILL_MS);
      };
      wait();
      el.addEventListener('scroll', wait, { passive: true });
      return () => {
        clearTimeout(still);
        el.removeEventListener('scroll', wait);
      };
    }
    lost.current = false;
    const moved = movedFrom(hover);
    const scrolled = () => {
      if (!moved()) return;
      if (held.current && seen(hover, el)) return;
      if (!held.current && under() === hover) return redraw();
      lost.current = true;
      setHover(null);
    };
    el.addEventListener('scroll', scrolled, { passive: true });
    return () => el.removeEventListener('scroll', scrolled);
  }, [hover, scroller]);

  // The reactions open: the block lit under them; a scroll, Esc or a press elsewhere puts them away. Over the
  // pointer's buttons they stay as the conversation goes on by itself: only your own wheel is a scroll there.
  useEffect(() => {
    const el = scroller.current;
    if (!open || !el) return;
    const { block } = open;
    block.classList.add('reacting');
    const close = () => setOpen(null);
    const moved = movedFrom(block);
    const scrolled = () => moved() && !(open.at && seen(block, el)) && close();
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    el.addEventListener('scroll', scrolled, { passive: true });
    el.addEventListener('wheel', close, { passive: true });
    window.addEventListener('keydown', key, true);
    const unpress = onPressOutside((t) => !!t.closest('.reaction-bar, .block-acts'), close);
    return () => {
      block.classList.remove('reacting');
      el.removeEventListener('scroll', scrolled);
      el.removeEventListener('wheel', close);
      window.removeEventListener('keydown', key, true);
      unpress();
    };
  }, [open, scroller]);

  const openFor = useCallback((block: HTMLElement) => {
    setHover(null);
    setOpen({ block, at: null, keys: false });
  }, []);

  const pick = (block: HTMLElement, r: Reaction) => {
    haptic('tap');
    react(uidRef.current, wordsOf(block), r);
    setOpen(null);
    setHover(null);
  };

  const view = scroller.current;
  const by = open ? (open.at ? open.block : null) : hover;
  const acts = view && by?.isConnected ? { block: by, at: open?.at ?? held.current ?? actsAt(by, view) } : null;
  const node = view && (
    <>
      {acts && (
        <BlockActs
          at={acts.at}
          open={!!open}
          onEnter={() => {
            held.current = acts.at;
            stay();
          }}
          onLeave={(e) => {
            held.current = null;
            pointer.current = { x: e.clientX, y: e.clientY };
            leave();
          }}
          onQuote={() => {
            window.dispatchEvent(new CustomEvent('ah:snippet', { detail: { uid: uidRef.current, kind: 'quote', body: wordsOf(acts.block) } }));
            setOpen(null);
            setHover(null);
          }}
          onReact={(keys) => {
            setHover(acts.block);
            setOpen(open ? null : { block: acts.block, at: acts.at, keys });
          }}
        />
      )}
      {open && open.block.isConnected && <ReactionBar at={barAt(open.block, view, acts && acts.at)} keys={open.keys} onPick={(r) => pick(open.block, r)} />}
    </>
  );
  return { openFor, node };
}

function BlockActs({ at, open, onEnter, onLeave, onQuote, onReact }: { at: { left: number; top: number }; open: boolean; onEnter: () => void; onLeave: (e: React.PointerEvent) => void; onQuote: () => void; onReact: (keys: boolean) => void }) {
  return (
    <div className="block-acts" style={{ left: at.left, top: at.top }} onPointerEnter={onEnter} onPointerLeave={onLeave}>
      {/* The words under the pointer stay selected while a button is pressed. */}
      <button className="block-act" aria-label="Quote in Reply" title="Quote in reply" onMouseDown={(e) => e.preventDefault()} onClick={onQuote}>
        <Icon name="reply" size={13} />
      </button>
      <button className="block-act" aria-label="React" title="React" aria-haspopup="true" aria-expanded={open} onMouseDown={(e) => e.preventDefault()} onClick={(e) => onReact(e.detail === 0)}>
        <Icon name="smile" size={13} />
      </button>
    </div>
  );
}

/** The reactions; opened from the keyboard, the first takes it. ← and → move between them. */
function ReactionBar({ at, keys, onPick }: { at: CSSProperties; keys: boolean; onPick: (r: Reaction) => void }) {
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (keys) bar.current?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
  }, [keys]);
  const arrows = (e: React.KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const all = [...(bar.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    all[(i + step + all.length) % all.length]?.focus();
  };
  return (
    <div ref={bar} className="reaction-bar opens" role="toolbar" aria-label="React" style={at} onKeyDown={arrows}>
      <div>
        {REACTIONS.map((r) => (
          <button key={r.label} className="reaction" aria-label={reactionWords(r)} title={r.label} onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(r)}>
            <span aria-hidden>{r.emoji}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
