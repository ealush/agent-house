#!/usr/bin/env node
// Whether CI passed: the `ci-ok` job of .github/workflows/ci.yml, the one check a merge is gated on.
//
//   RESULTS='${{ toJSON(needs) }}' node scripts/ci-ok.mjs
//
// A job passes when its result is `success`, or `skipped` where scripts/ci-changes.sh said these
// changes don't need it. Anything else fails, whatever it's called: GitHub gives results its
// documentation doesn't list (`abandoned`, for a job that never got a runner).
import { pathToFileURL } from 'node:url';

/**
 * Every job and the parts of the repository it's for (the outputs of `changes`); none: always.
 * The same as each job's `if:` in ci.yml, which scripts/ci-ok.test.mjs checks.
 */
export const JOBS = {
  changes: [],
  contract: [],
  server: ['server'],
  'server-ui': ['server'],
  'security-regression': ['server'],
  swift: ['ios'],
  integration: ['server', 'ios'],
  apple: ['ios'],
  relay: ['relay'],
};

/** One line per job, and which of them stop a merge. */
export function verdict(needs) {
  const lines = [];
  const bad = [];
  const outputs = needs?.changes?.outputs ?? {};
  for (const job of new Set([...Object.keys(JOBS), ...Object.keys(needs ?? {})])) {
    const result = needs?.[job]?.result || 'no result';
    const parts = JOBS[job] ?? [];
    // Not needed only when `changes` said so of every part it's for: not when it said nothing.
    const notNeeded = parts.length > 0 && parts.every((part) => outputs[part] === 'false');
    const ok = result === 'success' || (result === 'skipped' && notNeeded);
    if (!ok) bad.push(job);
    lines.push(`${ok ? 'ok  ' : 'FAIL'}  ${result}\t${job}${result === 'skipped' ? (notNeeded ? ' (not needed for these changes)' : ' (these changes need it)') : ''}`);
  }
  return { lines, bad };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let needs;
  try {
    needs = JSON.parse(process.env.RESULTS ?? '');
  } catch {
    console.error('RESULTS is not the JSON of the jobs this one needs');
    process.exit(1);
  }
  const { lines, bad } = verdict(needs);
  console.log(lines.join('\n'));
  if (bad.length) {
    console.log(`failed: ${bad.join(', ')}`);
    process.exit(1);
  }
}
