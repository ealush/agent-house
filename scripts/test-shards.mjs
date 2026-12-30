// The split both CI suites share (scripts/ui-shards.mjs, scripts/server-shards.mjs): files
// balanced across shards by how long each took on CI, every file in exactly one. A file not
// measured yet counts as a minute, so a new file still runs rather than falling out.

export const UNMEASURED = 60;
/** Every file costs its start, however fast its tests: without a floor the near-zero files all pile into one shard. */
export const FLOOR = 5;

/** Longest first, each to the shard with the least so far: every file in exactly one. */
export function shards(files, seconds, count) {
  const out = Array.from({ length: count }, () => ({ files: [], seconds: 0 }));
  const weight = (f) => Math.max(typeof seconds[f] === 'number' ? seconds[f] : UNMEASURED, FLOOR);
  for (const f of [...files].sort((a, b) => weight(b) - weight(a) || a.localeCompare(b))) {
    const lightest = out.reduce((min, s) => (s.seconds < min.seconds ? s : min));
    lightest.files.push(f);
    lightest.seconds += weight(f);
  }
  for (const s of out) s.files.sort();
  return out;
}

/** The longest each file took, from the "took N s  <file>" lines the times reporters write in jobs' logs. */
export function measure(logs) {
  const per = {};
  for (const log of logs) for (const [, seconds, file] of log.matchAll(/\btook (\d+) s  (\S+\.test\.ts)/g)) per[file] = Math.max(per[file] ?? 0, Number(seconds));
  return Object.fromEntries(Object.entries(per).sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * The --check both suites run in CI: say each shard, fail unless the split is a partition of
 * `files` and no shard's estimate is over `most` seconds. `estimate` turns a shard's summed
 * seconds into the minutes its job should take (the server suite runs files side by side,
 * the page suite one at a time); `over` says what to do when one is.
 */
export function check(files, seconds, count, { most, estimate, over }) {
  const split = shards(files, seconds, count);
  const seen = split.flatMap((s) => s.files);
  split.forEach((s, i) => console.log(`shard ${i + 1}/${count}: ~${estimate(s.seconds)} min, ${s.files.length} files: ${s.files.join(' ')}`));
  if (seen.length !== files.length || new Set(seen).size !== files.length) {
    console.error(`not a partition: ${files.length} files, ${seen.length} placed, ${new Set(seen).size} distinct`);
    process.exit(1);
  }
  console.log(`every one of the ${files.length} files in exactly one shard`);
  const long = split.flatMap((s, i) => (s.seconds > most ? [i + 1] : []));
  if (long.length) {
    console.error(over(long));
    process.exit(1);
  }
}
