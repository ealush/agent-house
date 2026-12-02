// A link to a review here: the page's own address with the review's place as its hash
// (`https://desk.tail1234.ts.net/#review/<stack>/<pr>`), what "Copy link" copies from Review and
// what the "#" completion puts in the box. In what an agent said or in the box it's a chip that
// opens that review; the agent reads the link as it is. The app's AppLink and Place read the same.
import type { ReviewState } from './api.ts';
import { reviewHash } from './reviewApi.ts';
import { copyText } from './selection.ts';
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

/** A review's link on the clipboard (to paste into a session's box), and a word that it's there. */
export function copyReviewLink(stack: string, pr?: number | null): void {
  void copyText(reviewLink(location.origin, stack, pr)).then((ok) => window.dispatchEvent(new CustomEvent('ah:toast', { detail: ok ? 'Copied the link' : "Couldn't copy the link" })));
}

/** That link to the device's share sheet (another device, another person). */
export function shareReviewLink(stack: string, title: string, pr?: number | null): void {
  shareLink(reviewLink(location.origin, stack, pr), title);
}

/**
 * The "#" completion's reviews: each open stack, then its layers, matching `q` by the stack's
 * title, a layer's role, its number or "#number", at most 12. Picking one puts its link in the box.
 */
export function rankReviews(state: ReviewState | null, q: string, origin: string): Array<{ value: string; label: string; detail: string }> {
  const query = q.toLowerCase().replace(/^#/, '');
  const stacks = new Map<string, { title: string; repo: string; layers: ReviewState['branches'] }>();
  for (const b of state?.branches ?? []) {
    const s = stacks.get(b.stackId) ?? { title: b.stackTitle, repo: b.repo, layers: [] };
    s.layers.push(b);
    stacks.set(b.stackId, s);
  }
  const out: Array<{ score: number; value: string; label: string; detail: string }> = [];
  for (const [id, s] of stacks) {
    const title = s.title.toLowerCase();
    const stackScore = !query ? 2 : title.startsWith(query) ? 4 : title.includes(query) ? 3 : 0;
    if (stackScore) out.push({ score: stackScore + 0.5, value: `${reviewLink(origin, id)} `, label: s.title, detail: `Review · ${s.repo} · ${s.layers.length} layer${s.layers.length === 1 ? '' : 's'}` });
    for (const l of s.layers) {
      const role = l.role.toLowerCase();
      const score = !query ? 1 : String(l.pr).startsWith(query) ? 4 : role && role === query ? 4 : role.startsWith(query) ? 3 : stackScore ? 1 : 0;
      if (score) out.push({ score, value: `${reviewLink(origin, id, l.pr)} `, label: `${l.role ? `${l.role} ` : ''}#${l.pr}`, detail: `Review · ${s.title}` });
    }
  }
  return out
    .map((x, i) => ({ ...x, i }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, 12)
    .map(({ value, label, detail }) => ({ value, label, detail }));
}
