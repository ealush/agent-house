// A reporter for `node --test`, beside the usual one, in CI's server-ui jobs: one line per test file as it
// ends, with the seconds it took. `node scripts/ui-shards.mjs --measure <log>...` reads them back, and a job
// that was cut off has said so of every file it finished.
export default async function* times(events) {
  let from = Date.now();
  for await (const { type, data } of events) {
    // One for each file, and one without a file for the whole run.
    if (type !== 'test:summary' || !data.file) continue;
    const now = Date.now();
    yield `took ${Math.round((now - from) / 1000)} s  ${data.file.split('/').at(-1)}\n`;
    from = now;
  }
}
