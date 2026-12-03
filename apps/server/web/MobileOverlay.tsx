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
 * stylesheet's --mobile-composer-height stays their value until then. */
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
    const give = (room: HTMLElement) => {
      const [prop, plus] = (room.dataset.overlayRoom ?? '').split(' ');
      if (prop) room.style.setProperty(prop, `${height + Number(plus || 0)}px`);
    };
    const measure = () => {
      const next = Math.ceil(el.getBoundingClientRect().height);
      if (next === height) return;
      height = next;
      if (edge === 'top') host.style.setProperty(property, `${height}px`);
      else rooms().forEach(give);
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
      host.removeEventListener('ah:overlay-room', joined);
      for (const room of rooms()) room.style.removeProperty(room.dataset.overlayRoom?.split(' ')[0] ?? '');
      if (previous) host.style.setProperty(property, previous);
      else host.style.removeProperty(property);
    };
  }, [enabled, edge]);

  if (!enabled) return <>{children}</>;
  return <div ref={ref} className={`mobile-${edge === 'top' ? 'session-chrome' : 'composer-dock'}${floating ? ' floating' : ''}`}>{children}</div>;
}
