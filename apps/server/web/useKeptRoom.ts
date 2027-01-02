import { useEffect, useLayoutEffect, useRef } from 'react';

/**
 * A page that gets shorter keeps its place. When a card goes, what's left may end above where you've scrolled to, and the
 * browser would pull all of it down, under your finger and over what you were reading. The element with the returned ref,
 * drawn as `.kept-room` in a `.page` (or a side panel's body), reaches as far down as you see, so the page is never shorter than that. It goes back up
 * as you do. `of`: what the page lists; another list begins without it.
 */
export function useKeptRoom(of: string) {
  const room = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    room.current!.style.height = '';
  }, [of]);
  useEffect(() => {
    const el = room.current!;
    const page = el.closest<HTMLElement>('.page, .panel-body')!;
    // (No further than the page goes: Safari's pulls past its end.)
    const on = () => void (el.style.height = page.scrollTop > 0 ? `${Math.min(page.scrollTop + page.clientHeight, page.scrollHeight)}px` : '');
    page.addEventListener('scroll', on, { passive: true });
    return () => page.removeEventListener('scroll', on);
  }, []);
  return room;
}
