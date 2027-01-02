// A link to a review here: the page's own address with the review's place as its hash
// (`https://desk.tail1234.ts.net/#review/<stack>/<pr>`), what "Copy link" copies from Review and
// what the "#" completion puts in the box. In what an agent said or in the box it's a chip that
// opens that review; the agent reads the link as it is. The app's AppLink and Place read the same.
import type { ReviewState } from './api.ts';
import { reviewHash } from './reviewCalls.ts';
import { shareLink } from './share.ts';

export type ReviewRef = { stack: string; pr: number | null };
export type ReviewLinkAt = ReviewRef & { start: number; end: number; url: string };

/** The link to a review (a layer of it, with `pr`) on the host at `origin`. */
export function reviewLink(origin: string, stack: string, pr?: number | null): string {
  return `${origin.replace(/\/+$/, '')}/#${reviewHash(stack, pr ?? null)}`;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The review a link on the host at `origin` names, or null (another address, or not a review). */
export function reviewOf(url: string, origin: string): ReviewRef | null {
  const m = url.match(new RegExp(`^${escape(origin.replace(/\/+$/, ''))}/?#review/([\\w-]{4,40})(?:/(\\d{1,7}))?/?$`));
  return m ? { stack: m[1], pr: m[2] ? Number(m[2]) : null } : null;
}

/** Every link to a review on the host at `origin` in a text, without the punctuation that ends a sentence. */
export function findReviewLinks(text: string, origin: string): ReviewLinkAt[] {
  const out: ReviewLinkAt[] = [];
  const re = new RegExp(`${escape(origin.replace(/\/+$/, ''))}/?#review/[\\w-]{4,40}(?:/\\d{1,7})?`, 'g');
  for (const m of text.matchAll(re)) {
    const ref = reviewOf(m[0], origin);
    if (ref) out.push({ ...ref, start: m.index, end: m.index + m[0].length, url: m[0] });
  }
  return out;
}

/** What a review's chip says: the stack's title, and the layer's role and number when it names one. */
export function reviewLabel(state: ReviewState | null, ref: ReviewRef): string {
  const layers = state?.branches.filter((b) => b.stackId === ref.stack) ?? [];
  const title = layers[0]?.stackTitle || 'Review';
  if (ref.pr === null) return title;
  const layer = layers.find((b) => b.pr === ref.pr);
  return `${title} · ${layer?.role ? `${layer.role} ` : ''}#${ref.pr}`;
}

/** That link to the device's share sheet (another device, another person). */
export function shareReviewLink(stack: string, title: string, pr?: number | null): void {
  shareLink(reviewLink(location.origin, stack, pr), title);
}
