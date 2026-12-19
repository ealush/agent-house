import { useLayoutEffect, useRef, type ReactNode } from 'react';

/** A mobile overlay reserves its measured height in the content that scrolls
 * underneath it. The wrapper never filters: each visible plate samples the feed.
 *
 * The composer's height changes as a draft grows, a line at a time. Written on the screen's
 * root as a custom property, it made the browser restyle the whole conversation under it on
 * every line (90 ms a line on a phone at 4× CPU in 120 turns; 25 ms even as a registered,
 * non-inherited property on the feed). So the elements that make room for it say how, in
 * data-overlay-room ("padding-bottom 16": that property, the height plus 16 px), and get just
 * that, written as it changes; they say so when they mount (an `ah:overlay-room` event). The
 * stylesheet's --mobile-composer-height stays their value until then.
 *
 * A scroll-padding waits until the height has been still a moment: the browser styles everything
 * in a scroller again for one (half of a new line's work, in a long conversation), and it only
 * says where a message scrolled into view comes to rest. */
const STILL_MS = 250;

export function MobileOverlay({ enabled, edge, floating, children }: { enabled: boolean; edge: 'top' | 'bottom'; floating: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const host = el?.parentElement;
    if (!enabled || !el || !host) return;
    const property = edge === 'top' ? '--mobile-header-height' : '--mobile-composer-height';
    const previous = host.style.getPropertyValue(property);
    const rooms = () => (edge === 'bottom' ? [...host.querySelectorAll<HTMLElement>('[data-overlay-room]')] : []);
    let height = -1;
    let still: ReturnType<typeof setTimeout> | undefined;
    const waits = (room: HTMLElement) => !!room.dataset.overlayRoom?.startsWith('scroll-padding');
    const give = (room: HTMLElement) => {
      const [prop, plus] = (room.dataset.overlayRoom ?? '').split(' ');
      if (prop) room.style.setProperty(prop, `${height + Number(plus || 0)}px`);
    };
    const measure = () => {
      const next = Math.ceil(el.getBoundingClientRect().height);
      if (next === height) return;
      const first = height < 0;
      height = next;
      if (edge === 'top') return host.style.setProperty(property, `${height}px`);
      const all = rooms();
      all.filter((room) => first || !waits(room)).forEach(give);
      clearTimeout(still);
      if (!first) still = setTimeout(() => rooms().filter(waits).forEach(give), STILL_MS);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    // A reader of the height mounting later (the conversation, its Latest button) is given it.
    const joined = (e: Event) => {
      if (edge === 'bottom' && height >= 0 && e.target instanceof HTMLElement) give(e.target);
    };
    host.addEventListener('ah:overlay-room', joined);
    return () => {
      observer.disconnect();
      clearTimeout(still);
      host.removeEventListener('ah:overlay-room', joined);
      for (const room of rooms()) room.style.removeProperty(room.dataset.overlayRoom?.split(' ')[0] ?? '');
      if (previous) host.style.setProperty(property, previous);
      else host.style.removeProperty(property);
    };
  }, [enabled, edge]);

  if (!enabled) return <>{children}</>;
  return <div ref={ref} className={`mobile-${edge === 'top' ? 'session-chrome' : 'composer-dock'}${floating ? ' floating' : ''}`}>{children}</div>;
}
