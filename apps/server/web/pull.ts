import { useEffect, useRef, type RefObject } from 'react';

// Pull to refresh (NAV-12): a list that a finger pulls down from its top asks the host again, as
// the app's lists do. Each list says here what refreshing it means; the gesture itself
// (pullGesture.ts) loads after the page, on a touch screen only.

/** Each list's scroller, and how to refresh it. */
export const refreshers = new WeakMap<Element, () => Promise<unknown>>();

/** The list scrolled by `ref` refreshes with `refresh` when pulled down from its top. */
export function usePullRefresh(ref: RefObject<HTMLElement | null>, refresh: () => Promise<unknown>) {
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    refreshers.set(el, () => latest.current());
    return () => void refreshers.delete(el);
  });
}
