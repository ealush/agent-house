import { copyText } from './selection.ts';
import { reviewLink } from './reviewLinks.ts';

/** A review's link on the clipboard (to paste into a session's box), and a word that it's there. */
export function copyReviewLink(stack: string, pr?: number | null): void {
  void copyText(reviewLink(location.origin, stack, pr)).then((ok) => window.dispatchEvent(new CustomEvent('ah:toast', { detail: ok ? 'Copied the link' : "Couldn't copy the link" })));
}
