/**
 * How long the conversation is: what's laid out in it. Not the scroller's own `scrollHeight`, which counts what's
 * drawn outside its place as well. A message flying up from the box (SES-10) starts under the conversation's end;
 * following that end took the whole conversation 44 px up as a message left, and back down as it landed, a
 * request's answers with it.
 */
export const feedHeight = (scroller: HTMLElement) => (scroller.firstElementChild as HTMLElement | null)?.offsetHeight ?? scroller.scrollHeight;

/** How far below what's in view the conversation ends. */
export const toFeedEnd = (scroller: HTMLElement) => feedHeight(scroller) - scroller.clientHeight - scroller.scrollTop;
