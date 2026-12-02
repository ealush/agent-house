/** The part of the feed a reader sees: the scroller less what its glass bars cover (a phone's scroll-padding). */
export function room(el: HTMLElement) {
  const cs = getComputedStyle(el);
  const box = el.getBoundingClientRect();
  return { top: box.top + (parseFloat(cs.scrollPaddingTop) || 0), bottom: box.bottom - (parseFloat(cs.scrollPaddingBottom) || 0) };
}

/** Your messages and the agent's turns, as the feed draws them: what a place in it is kept by. */
export const MESSAGES = '.gui-feed > .msg[data-seq]';
