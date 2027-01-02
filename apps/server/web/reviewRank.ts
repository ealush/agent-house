// The composer's "#" completion: the reviews here, as links to them (reviewLinks.ts).
import type { ReviewState } from './api.ts';
import { reviewLink } from './reviewLinks.ts';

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
