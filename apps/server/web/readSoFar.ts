// How far something that has to be read has been: what a yes counts for (sighted.tsx). No page in here.

type Part = { from: number; to: number; since: number };
/** `to`: read from its beginning down to there, of `tall`. `stands`: what of it is in sight now, from the top down, each part with since when. */
export type ReadSoFar = { to: number; tall: number; stands: Part[] };

/** What's in sight counts once it has stood there this long: not what a scroll flies past, nor where it stood until its page had its shape. */
export const STANDS_MS = 300;

/**
 * Looked at anew: `from` to `to` of it is in sight now, `at`. What has stood there is read, where that goes on from what was read before it.
 * The words that the edge cuts through aren't in sight, until they're whole.
 */
export function readOn(was: ReadSoFar | null, sight: { from: number; to: number; tall: number }, at: number): ReadSoFar {
  const { tall } = sight;
  // As tall as something else: it's laid out anew, and what was where isn't known any more.
  let { to: read, stands } = was && Math.abs(was.tall - tall) <= 1 ? was : { to: 0, stands: [] as Part[] };
  const from = Math.max(0, sight.from);
  const to = sight.to >= tall - 1 ? tall : sight.to - Math.min(24, Math.max(0, sight.to - from) / 4);
  if (to <= from) return { to: read, tall, stands: [] };
  stands = stands.map((p) => ({ ...p, from: Math.max(p.from, from), to: Math.min(p.to, to) })).filter((p) => p.to > p.from);
  const [top, end] = [stands[0]?.from ?? to, stands.at(-1)?.to ?? to];
  // What came into sight since, over it and under it.
  if (from < top) stands.unshift({ from, to: top, since: at });
  if (end < to) stands.push({ from: end, to, since: at });
  for (const p of stands) if (at - p.since >= STANDS_MS && p.from <= read + 1) read = Math.max(read, p.to);
  return { to: read, tall, stands };
}

export const isRead = (r: ReadSoFar): boolean => r.tall > 0 && r.to >= r.tall - 1;
/** More of it is read if this stays in sight: the rest of it, or a part. */
export const goesOn = ({ to, tall, stands }: ReadSoFar): 'all' | 'some' | null => {
  const end = stands.at(-1)?.to ?? 0;
  return !stands.length || stands[0].from > to + 1 || end <= to + 1 ? null : end >= tall - 1 ? 'all' : 'some';
};
