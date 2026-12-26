// The conversation's outline: one tick per message you sent, on the feed's left
// edge. The bright tick is the turn in view; a tick takes you to its message.
// Past MAX ticks the rail becomes a window that slides with the scroll, its
// edges fading where more messages lie beyond. Like an iPhone's section index,
// the rail is one control: press, slide to the message you want, let go. A finger
// sees which message in a bubble above it; the one you land on lights up.
import { useEffect, useRef, useState, type RefObject } from 'react';
import { calm } from '../motion.ts';
import { haptic } from '../haptic.ts';
import { markJump } from './jumpMark.ts';
import { room } from './room.ts';
import { toFeedEnd } from './feedHeight.ts';

const PITCH = 12; // px per tick: matches .gui-rail-tick's height
const MAX = 15;

/** `key` is the message's data-seq (or data-out, still sending) in the feed. Older
 *  messages may not be drawn yet: `seq` is what to page in to reach them. */
export type RailItem = { key: string; seq?: number; text: string };

/** The feed's drawn messages of yours, by rail key. */
function drawn(scroller: HTMLElement) {
  const els = new Map<string, HTMLElement>();
  for (const el of scroller.querySelectorAll<HTMLElement>('.msg.user')) {
    const key = el.dataset.seq ?? el.dataset.out;
    if (key) els.set(key, el);
  }
  return els;
}

export function MessageRail({ items, scroller, onJump, onSeek }: { items: RailItem[]; scroller: RefObject<HTMLDivElement | null>; onJump: () => void; onSeek: (seq: number) => void }) {
  const [active, setActive] = useState(items.length - 1);
  const [focused, setFocused] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const list = useRef(items);
  list.current = items;
  // The tick you clicked stays lit while its message is on screen, even when the
  // feed can't scroll it to the top (it's near the end).
  const chosen = useRef<string | null>(null);
  const windowRef = useRef<HTMLDivElement>(null);
  const scrub = useRef<number | null>(null);
  // A pointer at the edge: the rail shows, saying where you are.
  const [near, setNear] = useState(false);
  // Where a finger scrubbing the rail is (px below the rail's top): the bubble rides above it.
  const [finger, setFinger] = useState<number | null>(null);
  const nav = useRef<HTMLElement>(null);
  // The rail's drag is its own: not the edge's scroll (edges.ts) nor the page's.
  useEffect(() => {
    const el = nav.current;
    if (!el) return;
    const take = (e: TouchEvent) => e.cancelable && e.preventDefault();
    el.addEventListener('touchmove', take, { passive: false });
    return () => el.removeEventListener('touchmove', take);
  }, []);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const all = list.current;
      const els = drawn(el);
      if (!all.length) return;
      const box = el.getBoundingClientRect();
      const pick = chosen.current !== null ? els.get(chosen.current)?.getBoundingClientRect() : undefined;
      if (pick && pick.bottom > box.top && pick.top < box.bottom) return setActive(all.findIndex((it) => it.key === chosen.current));
      // The turn you're reading is the last one that starts above a third of the way down;
      // at the end it's the newest, however low it sits.
      let i = 0;
      if (toFeedEnd(el) < 80) i = all.length - 1;
      else {
        const line = box.top + el.clientHeight / 3;
        for (let j = 0; j < all.length; j++) {
          const msg = els.get(all[j].key);
          // Not drawn: older than everything on screen, so above it.
          if (!msg || msg.getBoundingClientRect().top <= line) i = j;
          else break;
        }
      }
      setActive(i);
    };
    // Under a finger the rail comes with your own scroll, as a scroll bar does, and goes after it.
    let hide = 0;
    let dragged = false;
    const drag = () => {
      dragged = true;
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure);
      if (!dragged || !nav.current) return;
      nav.current.dataset.scrolling = '';
      clearTimeout(hide);
      hide = window.setTimeout(() => {
        dragged = false;
        delete nav.current?.dataset.scrolling;
      }, 1200);
    };
    // Your own scrolling lets go of a clicked tick.
    const release = () => {
      chosen.current = null;
    };
    measure();
    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('touchmove', drag, { passive: true });
    for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const) el.addEventListener(type, release, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(hide);
      delete nav.current?.dataset.scrolling;
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('touchmove', drag);
      for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const) el.removeEventListener(type, release);
    };
  }, [scroller, items]);

  const jump = (i: number) => {
    const el = scroller.current;
    const item = items[i];
    if (!el || !item) return;
    onJump();
    chosen.current = item.key;
    setActive(i);
    const msg = drawn(el).get(item.key);
    if (!msg) {
      if (item.seq !== undefined) onSeek(item.seq);
      return;
    }
    // 12 px under the bar, lit (the app's show(seq, mark: true, light: true)).
    const top = el.scrollTop + msg.getBoundingClientRect().top - room(el).top - 12;
    el.scrollTo({ top, behavior: calm() ? 'auto' : 'smooth' });
    markJump(msg);
  };

  const n = items.length;
  const lit = Math.min(active, n - 1);
  // The window follows the keyboard while you're on the rail, the scroll otherwise.
  const lead = focused ?? lit;
  const first = n > MAX ? Math.max(0, Math.min(n - MAX, lead - Math.floor(MAX / 2))) : 0;
  const tip = hover ?? focused ?? (near ? lit : null);
  const at = (y: number) => {
    const box = windowRef.current?.getBoundingClientRect();
    if (!box) return null;
    return Math.max(0, Math.min(n - 1, first + Math.floor((y - box.top) / PITCH)));
  };
  const follow = (e: React.PointerEvent) => {
    if (e.pointerType !== 'mouse') setFinger(e.clientY - (nav.current?.getBoundingClientRect().top ?? 0));
  };
  const onScrub = (e: React.PointerEvent) => {
    if (scrub.current === null) return;
    follow(e);
    const i = at(e.clientY);
    if (i !== null && i !== scrub.current) {
      scrub.current = i;
      setHover(i);
      haptic('tick');
    }
  };

  return (
    <nav
      ref={nav}
      className={`gui-rail ${scrub.current !== null ? 'scrubbing' : ''}`}
      aria-label="Your messages"
      data-rove
      onPointerDown={(e) => {
        const box = windowRef.current?.getBoundingClientRect();
        if (e.button !== 0 || !box || e.clientY < box.top || e.clientY > box.bottom) return;
        const i = at(e.clientY);
        if (i === null) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        scrub.current = i;
        follow(e);
        setHover(i);
        haptic('tick');
      }}
      onPointerEnter={(e) => e.pointerType === 'mouse' && setNear(true)}
      onPointerLeave={() => setNear(false)}
      onPointerMove={onScrub}
      onPointerUp={() => {
        const i = scrub.current;
        scrub.current = null;
        setHover(null);
        setFinger(null);
        if (i !== null) {
          haptic('tap');
          jump(i);
        }
      }}
      onPointerCancel={() => {
        scrub.current = null;
        setHover(null);
        setFinger(null);
      }}
    >
      <div ref={windowRef} className={`gui-rail-window${first > 0 ? ' more-above' : ''}${first + MAX < n ? ' more-below' : ''}`} style={{ height: Math.min(n, MAX) * PITCH }}>
        <div className="gui-rail-ticks" style={{ transform: `translateY(${-first * PITCH}px)` }}>
          {items.map((it, i) => (
            <button
              key={it.key}
              className={`gui-rail-tick ${scrub.current === i ? 'scrubbed' : ''}`}
              tabIndex={i === lit ? 0 : -1}
              aria-current={i === lit ? 'true' : undefined}
              aria-label={`Message ${i + 1} of ${n}: ${it.text.slice(0, 120)}`}
              // A press is the rail's (above); Enter and Space still take you there. A press leaves
              // focus where it was (the composer, usually); only the keyboard moves onto the rail.
              onClick={(e) => e.detail === 0 && jump(i)}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => scrub.current === null && setHover(i)}
              onMouseLeave={() => scrub.current === null && setHover(null)}
              onFocus={() => setFocused(i)}
              onBlur={() => setFocused(null)}
            />
          ))}
        </div>
      </div>
      {tip !== null && items[tip] && (
        // Beside the tick for a pointer; above the finger for a touch, where the finger would hide it.
        <div className={`gui-rail-tip ${finger !== null ? 'above' : ''}`} style={{ top: finger ?? (tip - first) * PITCH + PITCH / 2 }} dir="auto" aria-hidden>
          <b>{tip + 1} of {n}</b>
          {items[tip].text.replace(/\s+/g, ' ').trim().slice(0, 160) || 'Attachment'}
        </div>
      )}
    </nav>
  );
}
