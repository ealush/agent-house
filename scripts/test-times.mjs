// A reporter for `node --test`, beside the usual one, in CI's server jobs (and `pnpm test` by
// hand): one line per test file as it ends, with the seconds it took, by the file's own clock
// (files run side by side, so the gap between endings is not a file's time).
// `node scripts/server-shards.mjs --measure <log>...` reads them back, and a job that was cut
// off has said so of every file it finished.
import { relative } from 'node:path';

export default async function* times(events) {
  for await (const { type, data } of events) {
    // One for each file, and one without a file for the whole run.
    if (type !== 'test:summary' || !data.file) continue;
    yield `took ${Math.round(data.duration_ms / 1000)} s  ${relative(process.cwd(), data.file)}\n`;
  }
}
