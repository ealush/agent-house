// What merging the whole stack would do, worked out on the page from each
// layer's gates; the host checks it all again (ReviewService.mergeStack).
import type { Layer, MergePlanItem, Stack } from '../reviewApi.ts';

export type Method = Stack['mergeMethod'];
/**
 * A layer in the merge: it lands; it lands and is marked reviewed (when you asked for that);
 * it isn't marked reviewed, so the merge stops there; it's held (and why); it waits behind one
 * that is; or it stays open (above where you chose to stop).
 */
export type MergeRow = { layer: Layer; state: 'ready' | 'review' | 'unreviewed' | 'held' | 'waits' | 'restack' | 'stays'; why: string | null; step: number };
export type MergePlan = {
  rows: MergeRow[];
  /** The last layer that lands, or null when none can. */
  upTo: Layer | null;
  lands: Layer[];
  /** Layers you haven't marked reviewed at their current heads that land: merging marks them (only when asked to). */
  review: Layer[];
  /** Without marking: the layers from the first unreviewed one up that marking them reviewed would let land, each at its head. */
  unreviewed: Layer[];
  /** What stops the merge short of the top, if anything. */
  stop: MergeRow | null;
};

const name = (l: Layer) => l.role || `#${l.pr}`;

/**
 * Bottom up: each open layer's gates, less those the merge itself takes care of
 * (merge order, the layers under it, targeting a layer merged before it) and
 * your review mark. The layers in one GitHub stack, next to each other in the
 * order, land in one step. Squash or rebase on a chain lands one step: what's
 * above it then needs a restack, which is the agent's to do.
 *
 * A layer you haven't marked reviewed at its current head stops the merge, as the app's does,
 * unless `markReviewed` (an explicit choice, naming the heads) marks it as it lands.
 */
export function planStackMerge(stack: Stack, method: Method, opts: { markReviewed?: boolean } = {}): MergePlan {
  const open = stack.layers.filter((l) => l.state === 'open');
  const rows: MergeRow[] = [];
  const heads = new Set<string>();
  let stop: MergeRow | null = null;
  let step = 0;
  for (let i = 0; i < open.length; i++) {
    const l = open[i];
    const prev = open[i - 1];
    if (!prev || l.ghStack === null || l.ghStack !== prev.ghStack || (l.ghPos ?? 0) < (prev.ghPos ?? 0)) step++;
    if (stop) {
      rows.push({ layer: l, state: 'waits', why: `Waits for ${name(stop.layer)}`, step });
      continue;
    }
    // Squash or rebase: a layer that sat on one an earlier step landed now repeats its commits,
    // unless GitHub moves it itself (the same GitHub stack).
    const sat = rows.some((r) => r.step < step && r.layer.headRef === l.baseRef && !(l.ghStack !== null && r.layer.ghStack === l.ghStack));
    if (method !== 'merge' && sat) {
      stop = { layer: l, state: 'restack', why: `Needs a restack once ${name(prev)} lands`, step };
      rows.push(stop);
      continue;
    }
    const bad = l.gates.find((g) => !g.ok && g.key !== 'order' && g.key !== 'below' && g.key !== 'reviewed' && !(g.key === 'base' && heads.has(l.baseRef)));
    if (bad) {
      stop = { layer: l, state: 'held', why: bad.detail ?? bad.label, step };
      rows.push(stop);
      continue;
    }
    const review = l.gates.some((g) => g.key === 'reviewed' && !g.ok);
    if (review && !opts.markReviewed) {
      stop = { layer: l, state: 'unreviewed', why: `Not marked reviewed at ${l.current?.headSha.slice(0, 7) ?? 'its head'}`, step };
      rows.push(stop);
      continue;
    }
    rows.push({ layer: l, state: review ? 'review' : 'ready', why: null, step });
    heads.add(l.headRef);
  }
  const lands = rows.filter((r) => r.state === 'ready' || r.state === 'review').map((r) => r.layer);
  // What marking would let land: the same plan with marking, less what lands without it.
  const unreviewed = stop?.state === 'unreviewed' ? planStackMerge(stack, method, { markReviewed: true }).review.filter((l) => !lands.includes(l)) : [];
  return { rows, upTo: lands.at(-1) ?? null, lands, review: rows.filter((r) => r.state === 'review').map((r) => r.layer), unreviewed, stop };
}

/** The head each of `layers` is shown at: what you agree to mark and merge, and nothing pushed since. */
export const headsOf = (layers: Layer[]): Record<number, string> => Object.fromEntries(layers.map((l) => [l.pr, l.current?.headSha ?? l.headSha]));

/** The merge as it's listed, for the host to hold itself to: what lands, in order, each at the head shown. */
export const planOf = (layers: Layer[]): MergePlanItem[] => layers.map((l) => ({ pr: l.pr, head: l.current?.headSha ?? l.headSha }));

/**
 * The same merge, stopping once `pr` lands: what's above it stays in review.
 * Merging only the next layer is this, at the first layer that lands.
 */
export function mergeUpTo(plan: MergePlan, pr: number): MergePlan {
  const end = plan.lands.findIndex((l) => l.pr === pr);
  if (end < 0) return plan;
  const lands = plan.lands.slice(0, end + 1);
  const at = plan.rows.findIndex((r) => r.layer.pr === pr);
  const rows = plan.rows.map((r, i): MergeRow => (i <= at ? r : { ...r, state: 'stays', why: 'Stays in review' }));
  return { rows, upTo: lands[end], lands, review: plan.review.filter((l) => lands.includes(l)), unreviewed: [], stop: null };
}
